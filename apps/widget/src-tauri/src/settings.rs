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

/// The data folder as the settings page shows it, with `~` for the home folder.
pub fn display_dir(dir: &Path) -> String {
    match dirs::home_dir().and_then(|home| dir.strip_prefix(home).ok().map(Path::to_path_buf)) {
        Some(rest) if rest.as_os_str().is_empty() => "~".to_string(),
        Some(rest) => format!("~/{}", rest.display().to_string().replace('\\', "/")),
        None => dir.display().to_string(),
    }
}

impl Settings {
    /// A threshold outside 1-100 would alert on every reading or never.
    pub fn with_valid_thresholds(self) -> Self {
        Self {
            warn_threshold: self.warn_threshold.clamp(1.0, 100.0),
            crit_threshold: self.crit_threshold.clamp(1.0, 100.0),
            ..self
        }
    }

    /// Only dragging moves the pill, so a settings save keeps the current position over the caller's.
    pub fn with_pill_position_of(self, current: &Settings) -> Self {
        Self { pill_x: current.pill_x, pill_y: current.pill_y, ..self }
    }

    pub fn load_from(data_dir: &Path) -> Self {
        let path = data_dir.join("widget-settings.json");
        match fs::read_to_string(path) {
            Ok(text) => serde_json::from_str::<Self>(&text).unwrap_or_default().with_valid_thresholds(),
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

    #[test]
    fn thresholds_outside_1_to_100_are_pulled_back_on_load() {
        let tmp = std::env::temp_dir().join(format!("tt-settings-test-{}", std::process::id()));
        let odd = Settings { warn_threshold: -5.0, crit_threshold: 400.0, ..Settings::default() };
        odd.save_to(&tmp).unwrap();
        let loaded = Settings::load_from(&tmp);
        let _ = fs::remove_dir_all(&tmp);
        assert_eq!((loaded.warn_threshold, loaded.crit_threshold), (1.0, 100.0));
        let fine = Settings::default().with_valid_thresholds();
        assert_eq!((fine.warn_threshold, fine.crit_threshold), (50.0, 80.0));
    }

    #[test]
    fn data_folder_is_shown_with_a_tilde_only_inside_home() {
        let home = dirs::home_dir().unwrap();
        assert_eq!(display_dir(&home.join(".tokentally")), "~/.tokentally");
        assert_eq!(display_dir(&home.join("data").join("tally")), "~/data/tally");
        let outside = Path::new(if cfg!(windows) { r"Q:\tally" } else { "/srv/tally" });
        assert_eq!(display_dir(outside), outside.display().to_string());
    }
}
