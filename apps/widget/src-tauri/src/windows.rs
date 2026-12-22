//! The popover and pill windows, created when needed and destroyed when not: a hidden webview still
//! holds its renderer, and on Windows the last one keeps WebView2's whole process tree alive.
//!
//! Every step runs on one worker thread. On Windows, creating a webview from a tray handler or a
//! synchronous command deadlocks, and a single queue also keeps quick repeated clicks in order.

use crate::settings::Settings;
use crate::tray;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, PhysicalPosition, WebviewWindow, WebviewWindowBuilder};

/// How long a closed popover stays loaded, so opening it again straight away is instant.
const POPOVER_KEEP: Duration = Duration::from_secs(30);
/// A click on the tray or pill takes focus from an open popover, which closes it, and only then asks to
/// toggle it. A toggle this soon after such a close is that same click, so the popover stays closed.
const SAME_CLICK: Duration = Duration::from_millis(300);
/// Longest wait for a new window's page before showing it anyway.
const READY_WAIT: Duration = Duration::from_secs(2);
/// Longest wait for a destroyed window to be gone.
const DESTROY_WAIT: Duration = Duration::from_secs(2);

pub enum Job {
    TogglePopover,
    /// The popover was hidden: start the countdown to destroying it.
    PopoverHidden,
    /// The same, when it was losing focus that hid it.
    PopoverBlurred,
    /// Show or remove the pill to match these settings.
    Pill(Settings),
}

struct Jobs {
    /// Each job with the time it was sent; the worker may be busy when it arrives.
    jobs: Sender<(Instant, Job)>,
    /// Labels of windows whose page has rendered.
    ready: Sender<String>,
}

/// Queues a job and returns at once, so it's safe from tray handlers and commands.
pub fn send(app: &AppHandle, job: Job) {
    if let Some(jobs) = app.try_state::<Jobs>() {
        let _ = jobs.jobs.send((Instant::now(), job));
    }
}

/// Called by a window's page once it has rendered.
pub fn page_ready(app: &AppHandle, label: &str) {
    if let Some(jobs) = app.try_state::<Jobs>() {
        let _ = jobs.ready.send(label.to_string());
    }
}

pub fn start_worker(app: &AppHandle) {
    let (jobs, rx) = mpsc::channel();
    let (ready, ready_rx) = mpsc::channel();
    app.manage(Jobs { jobs, ready });
    let app = app.clone();
    std::thread::spawn(move || {
        let mut destroy_at: Option<Instant> = None;
        let mut blurred_at: Option<Instant> = None;
        loop {
            let job = match destroy_at {
                Some(at) => rx.recv_timeout(at.saturating_duration_since(Instant::now())),
                None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
            };
            match job {
                Ok((sent, Job::TogglePopover)) => {
                    if blurred_at.take().is_some_and(|b| sent.saturating_duration_since(b) < SAME_CLICK) {
                        continue;
                    }
                    if let Some(win) = get_or_create(&app, "popover", &ready_rx) {
                        tray::toggle_popover(&win);
                    }
                }
                Ok((sent, Job::PopoverHidden)) => destroy_at = Some(sent + POPOVER_KEEP),
                Ok((sent, Job::PopoverBlurred)) => {
                    blurred_at = Some(sent);
                    destroy_at = Some(sent + POPOVER_KEEP);
                }
                Ok((_, Job::Pill(settings))) => apply_pill(&app, &settings, &ready_rx),
                Err(RecvTimeoutError::Timeout) => {
                    destroy_at = None;
                    if let Some(win) = app.get_webview_window("popover") {
                        // it may have been opened again since
                        if !win.is_visible().unwrap_or(false) {
                            destroy(&app, &win);
                        }
                    }
                }
                Err(RecvTimeoutError::Disconnected) => return,
            }
        }
    });
}

fn apply_pill(app: &AppHandle, settings: &Settings, ready: &Receiver<String>) {
    if !settings.show_pill {
        if let Some(pill) = app.get_webview_window("pill") {
            destroy(app, &pill);
        }
        return;
    }
    if let Some(pill) = get_or_create(app, "pill", ready) {
        if let (Some(x), Some(y)) = (settings.pill_x, settings.pill_y) {
            let _ = pill.set_position(PhysicalPosition::new(x, y));
        }
        let _ = pill.show();
    }
}

fn wait_until_ready(ready: &Receiver<String>, label: &str) {
    let give_up = Instant::now() + READY_WAIT;
    while let Ok(from) = ready.recv_timeout(give_up.saturating_duration_since(Instant::now())) {
        if from == label {
            return;
        }
    }
}

/// Destroys a window and waits until it's gone. `destroy()` only queues the request, so without the wait
/// the next job could find the closing window under its label and show that one.
fn destroy(app: &AppHandle, win: &WebviewWindow) {
    let _ = win.destroy();
    let give_up = Instant::now() + DESTROY_WAIT;
    while app.get_webview_window(win.label()).is_some() && Instant::now() < give_up {
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// The window with this label, built from its entry in tauri.conf.json (`create: false`) if it isn't open.
/// A new one is returned, still hidden, once its page has rendered: shown earlier it would flash see-through.
fn get_or_create(app: &AppHandle, label: &str, ready: &Receiver<String>) -> Option<WebviewWindow> {
    if let Some(win) = app.get_webview_window(label) {
        return Some(win);
    }
    let config = app.config().app.windows.iter().find(|w| w.label == label)?;
    while ready.try_recv().is_ok() {} // signals from windows already gone
    let built = WebviewWindowBuilder::from_config(app, config).and_then(|b| b.build());
    match built {
        Ok(win) => {
            #[cfg(windows)]
            hide_system_border(&win);
            wait_until_ready(ready, label);
            Some(win)
        }
        Err(e) => {
            log::error!("could not create the {label} window: {e}");
            None
        }
    }
}

/// Windows 11 outlines every top-level window along its rectangle, in the accent colour when
/// "show accent colour on title bars and window borders" is on. Both windows draw their own edge.
#[cfg(windows)]
fn hide_system_border(win: &tauri::WebviewWindow) {
    use std::ffi::c_void;
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(hwnd: *mut c_void, attr: u32, value: *const c_void, size: u32) -> i32;
    }
    const DWMWA_BORDER_COLOR: u32 = 34;
    const DWMWA_COLOR_NONE: u32 = 0xFFFF_FFFE;
    if let Ok(hwnd) = win.hwnd() {
        // Windows 10 has no such attribute and returns an error, which is fine: it draws no outline
        unsafe {
            DwmSetWindowAttribute(
                hwnd.0,
                DWMWA_BORDER_COLOR,
                &DWMWA_COLOR_NONE as *const u32 as *const c_void,
                std::mem::size_of::<u32>() as u32,
            );
        }
    }
}
