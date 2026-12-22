#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tokentally_widget::{notify_alerts, settings, state, transcripts, tray, watcher};

struct SharedState {
    data_dir: PathBuf,
    transcripts_dir: PathBuf,
    settings: settings::Settings,
    scanner: transcripts::ScannerState,
    last_snapshot: state::WidgetSnapshot,
    alerts: notify_alerts::AlertTracker,
}

#[derive(Clone)]
struct AppState(Arc<Mutex<SharedState>>);

fn perform_refresh(app: &AppHandle, shared: &AppState, force_rescan: bool) -> state::WidgetSnapshot {
    let (snap, warn, crit) = {
        let Ok(mut st) = shared.0.lock() else {
            return state::WidgetSnapshot::default();
        };
        let data_dir = st.data_dir.clone();
        let transcripts_dir = st.transcripts_dir.clone();
        let settings_clone = st.settings.clone();
        let snap = transcripts::refresh_snapshot(
            &data_dir,
            &transcripts_dir,
            &settings_clone,
            &mut st.scanner,
            force_rescan,
        );
        st.alerts.check(app, &snap, &settings_clone);
        st.last_snapshot = snap.clone();
        (snap, settings_clone.warn_threshold, settings_clone.crit_threshold)
    };
    tray::update_tray(app, &snap, warn, crit);
    let _ = app.emit("tokentally://updated", &snap);
    snap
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

fn apply_pill_visibility(app: &AppHandle, st: &settings::Settings) {
    if let Some(pill) = app.get_webview_window("pill") {
        if st.show_pill {
            if let (Some(x), Some(y)) = (st.pill_x, st.pill_y) {
                let _ = pill.set_position(PhysicalPosition::new(x, y));
            }
            let _ = pill.show();
        } else {
            let _ = pill.hide();
        }
    }
}

/// The one way to change a setting: saves it, then updates the pill, the tray ticks and both windows,
/// so none of them keeps an old copy and saves it back later.
fn change_settings(
    app: &AppHandle,
    shared: &AppState,
    change: impl FnOnce(&mut settings::Settings),
) -> Result<settings::Settings, String> {
    // the lock must be free before touching windows: moving the pill fires Moved, which takes it
    let updated = {
        let mut st = shared.0.lock().map_err(|e| e.to_string())?;
        let mut next = st.settings.clone();
        change(&mut next);
        next.save_to(&st.data_dir)?;
        st.settings = next.clone();
        next
    };
    apply_pill_visibility(app, &updated);
    tray::sync_checks(app, &updated);
    let _ = app.emit("tokentally://settings", &updated);
    Ok(updated)
}

fn apply_autostart(app: &AppHandle, st: &settings::Settings) {
    if st.launch_at_login {
        let _ = app.autolaunch().enable();
    } else {
        let _ = app.autolaunch().disable();
    }
}

#[tauri::command]
fn get_snapshot(state: tauri::State<'_, AppState>) -> Result<state::WidgetSnapshot, String> {
    let st = state.0.lock().map_err(|e| e.to_string())?;
    Ok(st.last_snapshot.clone())
}

#[tauri::command]
fn refresh_now(app: AppHandle, state: tauri::State<'_, AppState>) -> Result<state::WidgetSnapshot, String> {
    Ok(perform_refresh(&app, state.inner(), true))
}

#[tauri::command]
fn get_settings(state: tauri::State<'_, AppState>) -> Result<settings::Settings, String> {
    let st = state.0.lock().map_err(|e| e.to_string())?;
    Ok(st.settings.clone())
}

#[tauri::command]
fn update_settings(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    settings: settings::Settings,
) -> Result<(), String> {
    let updated = change_settings(&app, state.inner(), |current| {
        *current = settings.with_pill_position_of(current);
    })?;
    apply_autostart(&app, &updated);
    let _ = perform_refresh(&app, state.inner(), true);
    Ok(())
}

#[tauri::command]
fn toggle_pill(app: AppHandle, state: tauri::State<'_, AppState>) -> Result<bool, String> {
    let updated = change_settings(&app, state.inner(), |st| st.show_pill = !st.show_pill)?;
    Ok(updated.show_pill)
}

#[tauri::command]
fn show_popover(app: AppHandle) -> Result<(), String> {
    tray::toggle_popover(&app);
    Ok(())
}

#[tauri::command]
fn hide_popover(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("popover") {
        let _ = win.hide();
    }
    Ok(())
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

fn main() {
    // Wayland lets no app place its own windows, so run through XWayland unless told otherwise
    #[cfg(target_os = "linux")]
    if std::env::var_os("GDK_BACKEND").is_none() {
        std::env::set_var("GDK_BACKEND", "x11,*");
    }

    let data_dir = settings::default_data_dir();
    let transcripts_dir = settings::default_transcripts_dir();
    let loaded_settings = settings::Settings::load_from(&data_dir);

    let shared = AppState(Arc::new(Mutex::new(SharedState {
        data_dir: data_dir.clone(),
        transcripts_dir,
        settings: loaded_settings.clone(),
        scanner: transcripts::ScannerState::default(),
        last_snapshot: state::WidgetSnapshot::default(),
        alerts: notify_alerts::AlertTracker::default(),
    })));

    let setup_shared = shared.clone();

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            tray::toggle_popover(app);
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec![]),
        ))
        .plugin(tauri_plugin_positioner::init())
        .manage(shared)
        .setup(move |app| {
            let handle = app.handle().clone();
            #[cfg(windows)]
            for win in handle.webview_windows().values() {
                hide_system_border(win);
            }
            apply_pill_visibility(&handle, &loaded_settings);

            let pill_shared = setup_shared.clone();
            let refresh_shared = setup_shared.clone();
            let auto_shared = setup_shared.clone();

            tray::setup_tray(
                &handle,
                loaded_settings.show_pill,
                loaded_settings.launch_at_login,
                move |app| {
                    let _ = change_settings(app, &pill_shared, |st| st.show_pill = !st.show_pill);
                },
                move |app| {
                    let _ = perform_refresh(app, &refresh_shared, true);
                },
                move |app| {
                    if let Ok(updated) = change_settings(app, &auto_shared, |st| {
                        st.launch_at_login = !st.launch_at_login;
                    }) {
                        apply_autostart(app, &updated);
                    }
                },
            )?;

            let _ = perform_refresh(&handle, &setup_shared, true);

            let watcher_handle = handle.clone();
            let watcher_shared = setup_shared.clone();
            watcher::start_watcher(handle, data_dir, move |force| {
                let _ = perform_refresh(&watcher_handle, &watcher_shared, force);
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "popover" {
                if let WindowEvent::Focused(false) = event {
                    let _ = window.hide();
                }
            }
            if window.label() == "pill" {
                if let WindowEvent::Moved(pos) = event {
                    let app = window.app_handle();
                    if let Some(shared) = app.try_state::<AppState>() {
                        if let Ok(mut st) = shared.0.lock() {
                            st.settings.pill_x = Some(pos.x);
                            st.settings.pill_y = Some(pos.y);
                            let _ = st.settings.save_to(&st.data_dir);
                        }
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_snapshot,
            refresh_now,
            get_settings,
            update_settings,
            toggle_pill,
            show_popover,
            hide_popover,
            quit_app
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
