#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tokentally_widget::{notify_alerts, settings, state, transcripts, tray, watcher, windows};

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

/// The one way to change a setting: saves it, then updates the pill, the tray ticks and both windows,
/// so none of them keeps an old copy and saves it back later.
fn change_settings(
    app: &AppHandle,
    shared: &AppState,
    change: impl FnOnce(&mut settings::Settings),
) -> Result<settings::Settings, String> {
    let updated = {
        let mut st = shared.0.lock().map_err(|e| e.to_string())?;
        let mut next = st.settings.clone();
        change(&mut next);
        next = next.with_valid_thresholds();
        next.save_to(&st.data_dir)?;
        st.settings = next.clone();
        next
    };
    windows::send(app, windows::Job::Pill(updated.clone()));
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

/// Where the data lives, for the settings page; TOKENTALLY_DATA_DIR can move it.
#[tauri::command]
fn get_data_dir(state: tauri::State<'_, AppState>) -> Result<String, String> {
    let st = state.0.lock().map_err(|e| e.to_string())?;
    Ok(settings::display_dir(&st.data_dir))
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
    windows::send(&app, windows::Job::TogglePopover);
    Ok(())
}

#[tauri::command]
fn hide_popover(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("popover") {
        let _ = win.hide();
        windows::send(&app, windows::Job::PopoverHidden);
    }
    Ok(())
}

#[tauri::command]
fn window_ready(window: tauri::WebviewWindow) {
    windows::page_ready(window.app_handle(), window.label());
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
            windows::send(app, windows::Job::TogglePopover);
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
            windows::start_worker(&handle);
            windows::send(&handle, windows::Job::Pill(loaded_settings.clone()));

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
                    // hiding it another way also takes its focus; that isn't a click elsewhere
                    if window.is_visible().unwrap_or(false) {
                        let _ = window.hide();
                        windows::send(window.app_handle(), windows::Job::PopoverBlurred);
                    }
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
            get_data_dir,
            update_settings,
            toggle_pill,
            show_popover,
            hide_popover,
            window_ready,
            quit_app
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|_app, event| {
            // no window open is this app's normal state; only Quit, which passes a code, ends it
            if let RunEvent::ExitRequested { code: None, api, .. } = event {
                api.prevent_exit();
            }
        });
}
