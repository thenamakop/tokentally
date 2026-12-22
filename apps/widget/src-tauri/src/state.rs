use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_creation_tokens: u64,
    pub cache_read_tokens: u64,
}

impl Usage {
    pub fn total(&self) -> u64 {
        self.input_tokens
            + self.output_tokens
            + self.cache_creation_tokens
            + self.cache_read_tokens
    }
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Cost {
    pub total_cost: f64,
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Totals {
    pub usage: Usage,
    pub cost: Cost,
    pub agent_time_seconds: u64,
    pub time_source: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WidgetSnapshot {
    pub updated_at: String,
    pub reading_updated_at: Option<String>,
    pub today: Totals,
    pub this_week: Totals,
    pub session_percentage: Option<f64>,
    pub session_resets_at: Option<i64>,
    pub week_percentage: Option<f64>,
    pub week_resets_at: Option<i64>,
    pub top_projects: Vec<(String, u64)>,
    pub gateway_sessions: u32,
    pub stale: bool,
    pub error: Option<String>,
}

impl Default for WidgetSnapshot {
    fn default() -> Self {
        Self {
            updated_at: chrono::Utc::now().to_rfc3339(),
            reading_updated_at: None,
            today: Totals {
                time_source: "none".to_string(),
                ..Default::default()
            },
            this_week: Totals {
                time_source: "none".to_string(),
                ..Default::default()
            },
            session_percentage: None,
            session_resets_at: None,
            week_percentage: None,
            week_resets_at: None,
            top_projects: vec![],
            gateway_sessions: 0,
            stale: false,
            error: None,
        }
    }
}
