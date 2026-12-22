use crate::settings::Settings;
use crate::state::WidgetSnapshot;
use chrono::Utc;
use std::sync::Mutex;
use tauri::AppHandle;
use tauri_plugin_notification::NotificationExt;

#[derive(Default)]
struct WindowAlertState {
    resets_at: Option<i64>,
    notified_crit: bool,
    notified_95: bool,
}

#[derive(Default)]
pub struct AlertTracker {
    five_hour: Mutex<WindowAlertState>,
    seven_day: Mutex<WindowAlertState>,
}

/// Decides which notifications one reading of a window should raise, and records them.
/// The first alert fires at the user's critical threshold, a second at 95%, and one on reset.
/// A critical threshold of 95 or more leaves only the 95% alert.
fn evaluate(
    st: &mut WindowAlertState,
    label: &str,
    pct: Option<f64>,
    resets_at: Option<i64>,
    now_sec: i64,
    crit: f64,
) -> Vec<String> {
    let mut out = Vec::new();
    let (Some(p), Some(r)) = (pct, resets_at) else {
        return out;
    };

    if let Some(prev_r) = st.resets_at {
        if r != prev_r && (prev_r <= now_sec || p < 50.0) {
            out.push(format!("{label} has reset."));
            st.resets_at = Some(r);
            st.notified_crit = false;
            st.notified_95 = false;
        }
    } else {
        st.resets_at = Some(r);
    }

    if r <= now_sec {
        return out;
    }

    if p >= 95.0 && !st.notified_95 {
        st.notified_crit = true;
        st.notified_95 = true;
        out.push(format!("{label} reached {}%", p.floor() as i64));
    } else if crit < 95.0 && p >= crit && !st.notified_crit {
        st.notified_crit = true;
        out.push(format!("{label} reached {}%", p.floor() as i64));
    }
    out
}

impl AlertTracker {
    pub fn check(&self, app: &AppHandle, snap: &WidgetSnapshot, settings: &Settings) {
        if !settings.enable_notifications {
            return;
        }
        let now_sec = Utc::now().timestamp();
        let windows = [
            (&self.five_hour, "5-hour session limit", snap.session_percentage, snap.session_resets_at),
            (&self.seven_day, "7-day weekly limit", snap.week_percentage, snap.week_resets_at),
        ];
        for (slot, label, pct, resets_at) in windows {
            let Ok(mut st) = slot.lock() else {
                continue;
            };
            for body in evaluate(&mut st, label, pct, resets_at, now_sec, settings.crit_threshold) {
                let _ = app.notification().builder().title("TokenTally").body(body).show();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_800_000_000;
    const RESET: i64 = NOW + 3600;

    fn run(st: &mut WindowAlertState, pct: f64, crit: f64) -> Vec<String> {
        evaluate(st, "5h", Some(pct), Some(RESET), NOW, crit)
    }

    #[test]
    fn crit_70_alerts_at_70_then_95() {
        let mut st = WindowAlertState::default();
        assert!(run(&mut st, 65.0, 70.0).is_empty());
        assert_eq!(run(&mut st, 72.4, 70.0), vec!["5h reached 72%"]);
        assert!(run(&mut st, 80.0, 70.0).is_empty(), "no repeat between 70 and 95");
        assert_eq!(run(&mut st, 96.0, 70.0), vec!["5h reached 96%"]);
        assert!(run(&mut st, 99.0, 70.0).is_empty());
    }

    #[test]
    fn crit_80_alerts_at_80_then_95() {
        let mut st = WindowAlertState::default();
        assert!(run(&mut st, 72.0, 80.0).is_empty(), "72% is under the red threshold");
        assert_eq!(run(&mut st, 81.0, 80.0), vec!["5h reached 81%"]);
        assert_eq!(run(&mut st, 95.0, 80.0), vec!["5h reached 95%"]);
    }

    #[test]
    fn crit_96_skips_critical_keeps_95() {
        let mut st = WindowAlertState::default();
        assert!(run(&mut st, 90.0, 96.0).is_empty());
        assert_eq!(run(&mut st, 95.5, 96.0), vec!["5h reached 95%"]);
        assert!(run(&mut st, 97.0, 96.0).is_empty(), "no separate critical alert at 96+");
    }

    #[test]
    fn reset_notifies_and_rearms_the_threshold_alert() {
        let mut st = WindowAlertState::default();
        assert_eq!(run(&mut st, 82.0, 80.0), vec!["5h reached 82%"]);
        let next = evaluate(&mut st, "5h", Some(10.0), Some(RESET + 5 * 3600), NOW, 80.0);
        assert_eq!(next, vec!["5h has reset."]);
        let again = evaluate(&mut st, "5h", Some(85.0), Some(RESET + 5 * 3600), NOW, 80.0);
        assert_eq!(again, vec!["5h reached 85%"]);
    }
}
