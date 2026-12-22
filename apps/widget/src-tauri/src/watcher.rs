use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use tauri::AppHandle;
use tokio::sync::mpsc;
use tokio::time::{interval, sleep};

fn dir_stamp(dir: &Path) -> (u64, SystemTime) {
    let live = dir.join("live.json");
    let turns = dir.join("turns.jsonl");
    let meta = |p: &Path| {
        fs::metadata(p)
            .ok()
            .map(|m| (m.len(), m.modified().unwrap_or(SystemTime::UNIX_EPOCH)))
            .unwrap_or((0, SystemTime::UNIX_EPOCH))
    };
    let (l_sz, l_mt) = meta(&live);
    let (t_sz, t_mt) = meta(&turns);
    (l_sz + t_sz, l_mt.max(t_mt))
}

/// Watches `~/.tokentally/` with a 500 ms debounce, runs a 5 s fallback poll for Windows
/// missed events, and triggers an incremental transcript rescan every 60 s.
pub fn start_watcher(
    _app: AppHandle,
    data_dir: PathBuf,
    on_change: impl Fn(bool) + Send + Sync + 'static,
) {
    let _ = fs::create_dir_all(&data_dir);
    std::thread::spawn(move || {
        let Ok(rt) = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
        else {
            return;
        };
        rt.block_on(async move {
            let (tx, mut rx) = mpsc::channel::<()>(32);
            let mut watcher = RecommendedWatcher::new(
                move |res: Result<notify::Event, notify::Error>| {
                    if res.is_ok() {
                        let _ = tx.try_send(());
                    }
                },
                notify::Config::default(),
            )
            .ok();

            if let Some(w) = watcher.as_mut() {
                let _ = w.watch(&data_dir, RecursiveMode::NonRecursive);
            }

            let mut last_stamp = dir_stamp(&data_dir);
            let mut poll_tick = interval(Duration::from_secs(5));
            let mut rescan_tick = interval(Duration::from_secs(60));
            // Consume immediate first ticks
            poll_tick.tick().await;
            rescan_tick.tick().await;

            loop {
                tokio::select! {
                    Some(()) = rx.recv() => {
                        sleep(Duration::from_millis(500)).await;
                        while rx.try_recv().is_ok() {}
                        last_stamp = dir_stamp(&data_dir);
                        on_change(false);
                    }
                    _ = poll_tick.tick() => {
                        let stamp = dir_stamp(&data_dir);
                        if stamp != last_stamp {
                            last_stamp = stamp;
                            on_change(false);
                        }
                    }
                    _ = rescan_tick.tick() => {
                        on_change(true);
                    }
                }
            }
        });
    });
}
