use crate::settings::Settings;
use crate::state::WidgetSnapshot;
use crate::windows;
use chrono::{DateTime, Local, Utc};
use tauri::{
    image::Image,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, LogicalSize, Manager, PhysicalPosition, WebviewWindow, Wry,
};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_positioner::{Position, WindowExt};

const ACCENT: [u8; 3] = [0xD4, 0xF5, 0x42];
const WARN: [u8; 3] = [0xFF, 0xB2, 0x38];
const CRIT: [u8; 3] = [0xFF, 0x6A, 0x4D];
const INK: [u8; 3] = [0x16, 0x14, 0x0F];
const PAPER: [u8; 3] = [0xF2, 0xED, 0xE3];

/// Slash colour for the higher of the two windows; no reading yet keeps the accent.
fn slash_color(session_pct: Option<f64>, week_pct: Option<f64>, warn: f64, crit: f64) -> [u8; 3] {
    match session_pct.into_iter().chain(week_pct).reduce(f64::max) {
        Some(p) if p >= crit => CRIT,
        Some(p) if p >= warn => WARN,
        _ => ACCENT,
    }
}

/// Distance from point p to segment a-b.
fn seg_dist(p: (f64, f64), a: (f64, f64), b: (f64, f64)) -> f64 {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let t = (((p.0 - a.0) * dx + (p.1 - a.1) * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
    ((p.0 - a.0 - t * dx).powi(2) + (p.1 - a.1 - t * dy).powi(2)).sqrt()
}

/// Inside a rounded square of side `s` and corner radius `r`.
fn in_rounded_square(p: (f64, f64), s: f64, r: f64) -> bool {
    let cx = p.0.clamp(r, s - r);
    let cy = p.1.clamp(r, s - r);
    (p.0 - cx).powi(2) + (p.1 - cy).powi(2) <= r * r
}

/// Renders the 32x32 RGBA tray icon: the 3-stroke small mark (icons/source/tokentally-small.svg)
/// with its slash in the status colour of the higher of 5h and wk.
pub fn render_tray_rgba(session_pct: Option<f64>, week_pct: Option<f64>, warn: f64, crit: f64) -> Vec<u8> {
    const SIZE: usize = 32;
    const SUB: usize = 4; // 4x4 supersampling for anti-aliased edges
    let k = SIZE as f64 / 1024.0; // svg units -> pixels
    let slash = slash_color(session_pct, week_pct, warn, crit);
    let strokes = [300.0, 512.0, 724.0].map(|x| ((x * k, 250.0 * k), (x * k, 774.0 * k)));
    let slash_seg = ((180.0 * k, 700.0 * k), (844.0 * k, 340.0 * k));
    let (stroke_r, slash_r) = (64.0 * k, 68.0 * k);

    let mut px = vec![0u8; SIZE * SIZE * 4];
    for y in 0..SIZE {
        for x in 0..SIZE {
            // average colour of the topmost shape at each covered subsample, alpha = coverage
            let mut acc = [0f64; 4];
            for sy in 0..SUB {
                for sx in 0..SUB {
                    let p = (
                        x as f64 + (sx as f64 + 0.5) / SUB as f64,
                        y as f64 + (sy as f64 + 0.5) / SUB as f64,
                    );
                    if !in_rounded_square(p, SIZE as f64, 200.0 * k) {
                        continue;
                    }
                    let c = if seg_dist(p, slash_seg.0, slash_seg.1) <= slash_r {
                        slash
                    } else if strokes.iter().any(|s| seg_dist(p, s.0, s.1) <= stroke_r) {
                        PAPER
                    } else {
                        INK
                    };
                    for i in 0..3 {
                        acc[i] += c[i] as f64;
                    }
                    acc[3] += 1.0;
                }
            }
            if acc[3] > 0.0 {
                let idx = (y * SIZE + x) * 4;
                for i in 0..3 {
                    px[idx + i] = (acc[i] / acc[3]).round() as u8;
                }
                px[idx + 3] = (acc[3] / (SUB * SUB) as f64 * 255.0).round() as u8;
            }
        }
    }
    px
}

fn fmt_countdown(r: i64, now_sec: i64) -> String {
    let diff = r - now_sec;
    if diff < 86_400 {
        let h = diff / 3600;
        let m = (diff % 3600) / 60;
        if h > 0 {
            return format!("resets in {h}h{m:02}m");
        }
        return format!("resets in {}m", m.max(1));
    }
    DateTime::<Utc>::from_timestamp(r, 0)
        .map(|dt| format!("resets {}", dt.with_timezone(&Local).format("%a %H:%M")).to_lowercase())
        .unwrap_or_else(|| "resets --".to_string())
}

fn tooltip_window(label: &str, pct: Option<f64>, resets_at: Option<i64>, now_sec: i64) -> String {
    match (pct, resets_at) {
        (None, _) => format!("{label}  --"),
        (Some(_), Some(r)) if r <= now_sec => format!("{label}  0%  · reset"),
        (Some(p), Some(r)) => format!("{label}  {}%  · {}", p.floor() as i64, fmt_countdown(r, now_sec)),
        (Some(p), None) => format!("{label}  {}%", p.floor() as i64),
    }
}

/// Same wording as the popover chip: "synced 12m ago", "stale · 45m ago", "no reading yet".
fn tooltip_age(iso: Option<&str>, stale: bool, now_sec: i64) -> String {
    let Some(dt) = iso.and_then(|s| DateTime::parse_from_rfc3339(s).ok()) else {
        return "no reading yet".to_string();
    };
    let mins = (now_sec - dt.timestamp()).max(0) / 60;
    let age = match mins {
        0 => "just now".to_string(),
        1..=59 => format!("{mins}m ago"),
        60..=1439 => format!("{}h ago", mins / 60),
        _ => format!("{}d ago", mins / 1440),
    };
    if stale || mins >= 15 {
        format!("stale · {age}")
    } else {
        format!("synced {age}")
    }
}

/// Four lines: name, 5h, wk, reading age. Windows caps tray tooltips at 127 characters.
pub fn build_tooltip(snap: &WidgetSnapshot, now_sec: i64) -> String {
    [
        "tokentally".to_string(),
        tooltip_window("5h", snap.session_percentage, snap.session_resets_at, now_sec),
        tooltip_window("wk", snap.week_percentage, snap.week_resets_at, now_sec),
        tooltip_age(snap.reading_updated_at.as_deref(), snap.stale, now_sec),
    ]
    .join("\n")
}

const POPOVER_WIDTH: f64 = 380.0;
const POPOVER_MAX_HEIGHT: f64 = 720.0;
const POPOVER_MIN_HEIGHT: f64 = 480.0;

/// Popover height (logical px) and top-left (physical px) that keep the window inside the work area:
/// height = min(720, work height - 16), never below 480; then x and y are clamped into the work area.
pub fn popover_fit(
    work_pos: (i32, i32),
    work_size: (u32, u32),
    scale: f64,
    proposed: (i32, i32),
) -> (f64, i32, i32) {
    let height = (work_size.1 as f64 / scale - 16.0)
        .floor()
        .min(POPOVER_MAX_HEIGHT)
        .max(POPOVER_MIN_HEIGHT);
    let w = (POPOVER_WIDTH * scale).round() as i32;
    let h = (height * scale).round() as i32;
    let clamp = |v: i32, start: i32, len: u32, size: i32| {
        let max = start + len as i32 - size;
        // too big to fit: pin to the start so the header stays reachable
        if max < start {
            start
        } else {
            v.clamp(start, max)
        }
    };
    (
        height,
        clamp(proposed.0, work_pos.0, work_size.0, w),
        clamp(proposed.1, work_pos.1, work_size.1, h),
    )
}

/// Runs on the window worker (windows.rs), never straight from a tray handler or command.
pub fn toggle_popover(win: &WebviewWindow) {
    if win.is_visible().unwrap_or(false) {
        let _ = win.hide();
        windows::send(win.app_handle(), windows::Job::PopoverHidden);
        return;
    }
    // the positioner anchors above the tray but never clamps: size to the tray's monitor, then clamp
    // it fails until the tray has reported its position, which on Linux is never
    let anchored = win.move_window(Position::TrayCenter).is_ok();
    let monitor = win
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| win.primary_monitor().ok().flatten());
    if let Some(m) = monitor {
        let wa = m.work_area();
        let work_pos = (wa.position.x, wa.position.y);
        let work_size = (wa.size.width, wa.size.height);
        let (height, _, _) = popover_fit(work_pos, work_size, m.scale_factor(), (0, 0));
        let _ = win.set_size(LogicalSize::new(POPOVER_WIDTH, height));
        let proposed = if anchored {
            let _ = win.move_window(Position::TrayCenter);
            win.outer_position().ok().map(|p| (p.x, p.y))
        } else {
            // the tray's usual corner: bottom right on Windows, top right elsewhere; popover_fit clamps it
            Some((i32::MAX, if cfg!(windows) { i32::MAX } else { work_pos.1 }))
        };
        if let Some(proposed) = proposed {
            let (_, x, y) = popover_fit(work_pos, work_size, m.scale_factor(), proposed);
            let _ = win.set_position(PhysicalPosition::new(x, y));
        }
    }
    let _ = win.show();
    let _ = win.set_focus();
}

/// The two tickable tray items, kept so a change made in a window shows in the menu too.
struct TrayChecks {
    show_pill: CheckMenuItem<Wry>,
    launch: CheckMenuItem<Wry>,
}

pub fn sync_checks(app: &AppHandle, settings: &Settings) {
    if let Some(checks) = app.try_state::<TrayChecks>() {
        let _ = checks.show_pill.set_checked(settings.show_pill);
        let _ = checks.launch.set_checked(settings.launch_at_login);
    }
}

pub fn setup_tray(
    app: &AppHandle,
    show_pill_checked: bool,
    launch_checked: bool,
    on_toggle_pill: impl Fn(&AppHandle) + Send + Sync + 'static,
    on_refresh: impl Fn(&AppHandle) + Send + Sync + 'static,
    on_toggle_autostart: impl Fn(&AppHandle) + Send + Sync + 'static,
) -> tauri::Result<()> {
    // Linux trays report no clicks (AppIndicator), so there this item is the only way in
    let open = MenuItem::with_id(app, "open", "Open", true, None::<&str>)?;
    let show_pill = CheckMenuItem::with_id(app, "show_pill", "Show pill", true, show_pill_checked, None::<&str>)?;
    let refresh = MenuItem::with_id(app, "refresh", "Refresh", true, None::<&str>)?;
    let launch = CheckMenuItem::with_id(app, "launch", "Launch at login", true, launch_checked, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;

    let menu = Menu::with_items(app, &[&open, &show_pill, &refresh, &launch, &sep, &quit])?;
    app.manage(TrayChecks { show_pill, launch });
    let icon = Image::new_owned(render_tray_rgba(None, None, 50.0, 80.0), 32, 32);

    TrayIconBuilder::with_id("main-tray")
        .icon(icon)
        .tooltip("tokentally\nloading…")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "open" => {
                windows::send(app, windows::Job::TogglePopover);
            }
            "show_pill" => {
                on_toggle_pill(app);
            }
            "refresh" => {
                on_refresh(app);
            }
            "launch" => {
                let _ = app.autolaunch();
                on_toggle_autostart(app);
            }
            "quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            tauri_plugin_positioner::on_tray_event(tray.app_handle(), &event);
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                windows::send(tray.app_handle(), windows::Job::TogglePopover);
            }
        })
        .build(app)?;

    Ok(())
}

pub fn update_tray(app: &AppHandle, snap: &WidgetSnapshot, warn: f64, crit: f64) {
    let now_sec = Utc::now().timestamp();
    let s_pct = snap.session_percentage.map(|p| {
        if snap.session_resets_at.map(|r| r <= now_sec).unwrap_or(false) {
            0.0
        } else {
            p
        }
    });
    let w_pct = snap.week_percentage.map(|p| {
        if snap.week_resets_at.map(|r| r <= now_sec).unwrap_or(false) {
            0.0
        } else {
            p
        }
    });

    if let Some(tray) = app.tray_by_id("main-tray") {
        let rgba = render_tray_rgba(s_pct, w_pct, warn, crit);
        let _ = tray.set_icon(Some(Image::new_owned(rgba, 32, 32)));
        let _ = tray.set_tooltip(Some(build_tooltip(snap, now_sec)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pixel(rgba: &[u8], x: usize, y: usize) -> [u8; 4] {
        let i = (y * 32 + x) * 4;
        [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
    }

    // (12,17) sits fully on the slash and clear of the strokes at x = 9.4 +/- 2 and 16 +/- 2
    #[test]
    fn tray_slash_takes_status_colour_at_40_60_90() {
        for (pct, want) in [(40.0, ACCENT), (60.0, WARN), (90.0, CRIT)] {
            let rgba = render_tray_rgba(Some(pct), Some(10.0), 50.0, 80.0);
            assert_eq!(pixel(&rgba, 12, 17), [want[0], want[1], want[2], 255], "slash at {pct}%");
            assert_eq!(pixel(&rgba, 16, 10), [PAPER[0], PAPER[1], PAPER[2], 255], "stroke at {pct}%");
            assert_eq!(pixel(&rgba, 3, 3), [INK[0], INK[1], INK[2], 255], "square at {pct}%");
            assert_eq!(pixel(&rgba, 0, 0)[3], 0, "rounded corner is transparent");
        }
    }

    #[test]
    fn tray_slash_uses_higher_window_and_accent_without_reading() {
        let rgba = render_tray_rgba(Some(10.0), Some(85.0), 50.0, 80.0);
        assert_eq!(pixel(&rgba, 12, 17), [CRIT[0], CRIT[1], CRIT[2], 255]);
        let rgba = render_tray_rgba(None, None, 50.0, 80.0);
        assert_eq!(pixel(&rgba, 12, 17), [ACCENT[0], ACCENT[1], ACCENT[2], 255]);
    }

    fn snap(now: i64) -> WidgetSnapshot {
        WidgetSnapshot {
            session_percentage: Some(49.6),
            session_resets_at: Some(now + 3 * 3600 + 8 * 60 + 30),
            week_percentage: Some(46.2),
            week_resets_at: Some(now + 5 * 86_400),
            reading_updated_at: Some(
                DateTime::<Utc>::from_timestamp(now - 12 * 60, 0).unwrap().to_rfc3339(),
            ),
            ..WidgetSnapshot::default()
        }
    }

    #[test]
    fn tooltip_is_four_lines_in_the_design_format() {
        let now = 1_800_000_000;
        let week = DateTime::<Utc>::from_timestamp(now + 5 * 86_400, 0)
            .unwrap()
            .with_timezone(&Local)
            .format("%a %H:%M")
            .to_string()
            .to_lowercase();
        let tip = build_tooltip(&snap(now), now);
        assert_eq!(
            tip.lines().collect::<Vec<_>>(),
            vec![
                "tokentally".to_string(),
                "5h  49%  · resets in 3h08m".to_string(),
                format!("wk  46%  · resets {week}"),
                "synced 12m ago".to_string(),
            ]
        );
        assert!(tip.chars().count() < 128, "Windows tooltip limit");
    }

    #[test]
    fn tooltip_handles_reset_missing_and_stale() {
        let now = 1_800_000_000;
        let mut s = snap(now);
        s.session_resets_at = Some(now - 60);
        s.week_percentage = None;
        s.reading_updated_at =
            Some(DateTime::<Utc>::from_timestamp(now - 45 * 60, 0).unwrap().to_rfc3339());
        let lines: Vec<String> = build_tooltip(&s, now).lines().map(String::from).collect();
        assert_eq!(lines[1], "5h  0%  · reset");
        assert_eq!(lines[2], "wk  --");
        assert_eq!(lines[3], "stale · 45m ago");
        s.reading_updated_at = None;
        assert_eq!(build_tooltip(&s, now).lines().last(), Some("no reading yet"));
    }

    #[test]
    fn popover_fit_2560x1600_at_150() {
        // 48 px taskbar = 72 physical: work area 2560x1528. 720 fits (1080 physical);
        // tray near the right edge pushes x past the work area, and y onto the taskbar
        assert_eq!(popover_fit((0, 0), (2560, 1528), 1.5, (2027, 460)), (720.0, 1990, 448));
    }

    #[test]
    fn popover_fit_1920x1080_at_150() {
        // 672 logical work height -> 656 tall; the positioner fell back below the tray (y 1068)
        assert_eq!(popover_fit((0, 0), (1920, 1008), 1.5, (1700, 1068)), (656.0, 1350, 24));
    }

    #[test]
    fn popover_fit_1366x768_at_100() {
        assert_eq!(popover_fit((0, 0), (1366, 720), 1.0, (1200, -10)), (704.0, 986, 0));
    }

    #[test]
    fn popover_fit_never_below_480_and_respects_work_origin() {
        // a 400 px work area: height stays 480 and pins to the work area's top
        assert_eq!(popover_fit((100, 50), (800, 400), 1.0, (700, 300)), (480.0, 520, 50));
    }
}
