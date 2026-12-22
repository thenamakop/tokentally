use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub warn_threshold: f64,
    pub crit_threshold: f64,
    pub show_pill: bool,
    pub pill_x: Option<i32>,
    pub pill_y: Option<i32>,
    pub theme: String,
    #[serde(rename = "notificationsEnabled")]
    pub enable_notifications: bool,
    pub launch_at_login: bool,
    pub include_gateway_in_cost: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            warn_threshold: 50.0,
            crit_threshold: 80.0,
            show_pill: false,
            pill_x: None,
            pill_y: None,
            theme: "system".to_string(),
            enable_notifications: true,
            launch_at_login: false,
            include_gateway_in_cost: false,
        }
    }
}

pub fn default_data_dir() -> PathBuf {
    if let Ok(custom) = std::env::var("TOKENTALLY_DATA_DIR") {
        if !custom.trim().is_empty() {
            return PathBuf::from(custom);
        }
    }
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".tokentally")
}

pub fn default_transcripts_dir() -> PathBuf {
    if let Ok(custom) = std::env::var("CLAUDE_PROJECTS_DIR") {
        if !custom.trim().is_empty() {
            return PathBuf::from(custom);
        }
    }
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".claude")
        .join("projects")
}

impl Settings {
    /// Only dragging moves the pill, so a settings save keeps the current position over the caller's.
    pub fn with_pill_position_of(self, current: &Settings) -> Self {
        Self { pill_x: current.pill_x, pill_y: current.pill_y, ..self }
    }

    pub fn load_from(data_dir: &Path) -> Self {
        let path = data_dir.join("widget-settings.json");
        match fs::read_to_string(path) {
            Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
            Err(_) => Self::default(),
        }
    }

    pub fn save_to(&self, data_dir: &Path) -> Result<(), String> {
        fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
        let target = data_dir.join("widget-settings.json");
        let tmp = data_dir.join(format!(
            "widget-settings.{}.{}.tmp",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let payload = serde_json::to_string_pretty(self).map_err(|e| e.to_string())?;
        fs::write(&tmp, payload).map_err(|e| e.to_string())?;

        let mut last_err = None;
        for attempt in 0..5 {
            match fs::rename(&tmp, &target) {
                Ok(()) => return Ok(()),
                Err(e) => {
                    last_err = Some(e.to_string());
                    std::thread::sleep(std::time::Duration::from_millis(15 * (attempt + 1)));
                }
            }
        }
        let _ = fs::remove_file(&tmp);
        Err(last_err.unwrap_or_else(|| "Failed to save settings".to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saving_settings_keeps_the_dragged_pill_position() {
        let current = Settings { pill_x: Some(900), pill_y: Some(40), ..Settings::default() };
        // what the popover sends: a new theme, with the position it loaded at startup
        let sent = Settings { theme: "light".into(), pill_x: Some(10), pill_y: None, ..Settings::default() };
        let saved = sent.with_pill_position_of(&current);
        assert_eq!((saved.pill_x, saved.pill_y), (Some(900), Some(40)));
        assert_eq!(saved.theme, "light");
    }
}
