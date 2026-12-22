use crate::settings::Settings;
use crate::state::{Cost, Totals, Usage, WidgetSnapshot};
use chrono::{DateTime, Datelike, Local, NaiveDate, Utc};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::Path;
use walkdir::WalkDir;

#[derive(Debug, Deserialize)]
struct TranscriptEntry {
    id: Option<String>,
    uuid: Option<String>,
    #[serde(rename = "requestId")]
    request_id: Option<String>,
    message: Option<TranscriptMessage>,
    timestamp: Option<String>,
    #[serde(rename = "sessionId")]
    session_id: Option<String>,
    cwd: Option<String>,
    #[serde(rename = "durationMs")]
    duration_ms: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct TranscriptMessage {
    id: Option<String>,
    model: Option<String>,
    usage: Option<TranscriptUsage>,
}

#[derive(Debug, Deserialize)]
struct CacheCreationDetail {
    ephemeral_5m_input_tokens: Option<u64>,
    ephemeral_1h_input_tokens: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct TranscriptUsage {
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    cache_creation_input_tokens: Option<u64>,
    cache_read_input_tokens: Option<u64>,
    cache_creation: Option<CacheCreationDetail>,
    inference_geo: Option<String>,
    speed: Option<String>,
}

#[derive(Debug, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct TierPrice {
    input: Option<f64>,
    output: Option<f64>,
    cache_write5m: Option<f64>,
    cache_write1h: Option<f64>,
    cache_read: Option<f64>,
}

#[derive(Debug, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ModelPrice {
    input: Option<f64>,
    output: Option<f64>,
    cache_write5m: Option<f64>,
    cache_write1h: Option<f64>,
    cache_read: Option<f64>,
    us_geo_multiplier: Option<f64>,
    tier_threshold_tokens: Option<u64>,
    over_tier: Option<TierPrice>,
    #[serde(default)]
    fast: Option<TierPrice>,
    #[serde(default)]
    cache_read_multiplier: Option<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pricing {
    models: HashMap<String, Option<ModelPrice>>,
    #[serde(default)]
    aliases: HashMap<String, String>,
    #[serde(default)]
    family_fallbacks: HashMap<String, String>,
}

#[derive(Debug, Deserialize)]
struct LiveRateWindow {
    used_percentage: f64,
    resets_at: i64,
}

#[derive(Debug, Deserialize)]
struct LiveRateLimits {
    five_hour: Option<LiveRateWindow>,
    seven_day: Option<LiveRateWindow>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LiveFile {
    updated_at: Option<String>,
    #[serde(rename = "rate_limits")]
    rate_limits: Option<LiveRateLimits>,
}

#[derive(Debug, Deserialize)]
struct TurnFileRecord {
    timestamp: Option<String>,
    #[serde(rename = "durationMs")]
    duration_ms: Option<u64>,
}

#[derive(Clone, Default)]
pub struct BucketAccum {
    pub usage: Usage,
    pub cost: f64,
    pub duration_ms: u64,
    pub day: String,
    pub week: String,
    pub project: String,
    pub session_id: String,
    pub gateway: bool,
    pub latest_ts: Option<DateTime<Utc>>,
}

#[derive(Default)]
pub struct FileCache {
    pub offset: u64,
    pub size: u64,
    pub mtime_secs: u64,
    pub seen_keys: HashSet<String>,
    pub rows: Vec<BucketAccum>,
}

#[derive(Default)]
pub struct ScannerState {
    pub files: HashMap<String, FileCache>,
    pub last_transcript_scan: Option<std::time::Instant>,
    pub cached_today: Totals,
    pub cached_week: Totals,
    pub cached_top_projects: Vec<(String, u64)>,
    pub cached_gateway_sessions: u32,
    pub cached_error: Option<String>,
}

fn load_pricing() -> Option<Pricing> {
    let raw = include_str!("../../../../packages/core/prices.json");
    serde_json::from_str(raw).ok()
}

fn classify_model(model: &str) -> &'static str {
    if model == "<synthetic>" {
        "synthetic"
    } else if model.starts_with("claude-") {
        "anthropic"
    } else {
        "gateway"
    }
}

/// `claude-opus-5-5` -> ("opus", [5, 5]); mirrors `parseFamilyVersion` in packages/core/src/pricing.ts.
fn parse_family_version(id: &str) -> Option<(&str, Vec<u64>)> {
    let (family, version) = id.strip_prefix("claude-")?.split_once('-')?;
    if family.is_empty() || !family.bytes().all(|b| b.is_ascii_lowercase()) {
        return None;
    }
    let nums = version
        .split('-')
        .map(|p| {
            if !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()) {
                p.parse::<u64>().ok()
            } else {
                None
            }
        })
        .collect::<Option<Vec<u64>>>()?;
    Some((family, nums))
}

/// Numeric compare with zero padding, so [5] == [5, 0] < [5, 2].
fn compare_versions(a: &[u64], b: &[u64]) -> std::cmp::Ordering {
    for i in 0..a.len().max(b.len()) {
        let ord = a.get(i).copied().unwrap_or(0).cmp(&b.get(i).copied().unwrap_or(0));
        if ord != std::cmp::Ordering::Equal {
            return ord;
        }
    }
    std::cmp::Ordering::Equal
}

/// Same order as `priceForModel` in core: exact, alias, date-stripped exact, then the family rule.
/// Returns the price (None when unpriced) and the tag core reports as `priceStatus`.
fn resolve_price<'a>(pricing: &'a Pricing, model: &str) -> (Option<&'a ModelPrice>, &'static str) {
    let priced = |id: &str, tag: &'static str| match pricing.models.get(id) {
        Some(Some(p)) if p.input.is_some() && p.output.is_some() => (Some(p), tag),
        _ => (None, "unpriced"),
    };

    let lower = model.to_lowercase();
    let mut id = lower.as_str();
    // Same span as the TS regex /\[[^\]]*\]$/: the first `[` after the last inner `]`.
    if let Some(body) = id.strip_suffix(']') {
        let after = body.rfind(']').map_or(0, |p| p + 1);
        if let Some(open) = body[after..].find('[') {
            id = &id[..after + open];
        }
    }
    if pricing.models.contains_key(id) {
        return priced(id, "exact");
    }
    if let Some(alias) = pricing.aliases.get(id) {
        return priced(alias, "exact");
    }
    let b = id.as_bytes();
    let undated = if b.len() >= 9
        && b[b.len() - 8..].iter().all(|c| c.is_ascii_digit())
        && matches!(b[b.len() - 9], b'-' | b'@')
    {
        &id[..id.len() - 9]
    } else {
        id
    };
    if undated != id && pricing.models.contains_key(undated) {
        return priced(undated, "exact");
    }

    let Some((family, version)) = parse_family_version(undated) else {
        return (None, "unpriced");
    };
    let Some(target) = pricing.family_fallbacks.get(family) else {
        return (None, "unpriced");
    };
    let is_newest = pricing.models.keys().all(|known| match parse_family_version(known) {
        Some((f, v)) if f == family => compare_versions(&version, &v) == std::cmp::Ordering::Greater,
        _ => true,
    });
    if is_newest {
        priced(target, "estimated")
    } else {
        (None, "unpriced")
    }
}

/// API-equivalent value in USD plus the core `priceStatus` tag for one transcript row.
fn compute_cost_usd(
    pricing: &Pricing,
    model: &str,
    u: &TranscriptUsage,
    include_gateway: bool,
) -> (f64, &'static str) {
    let kind = classify_model(model);
    if kind == "synthetic" {
        return (0.0, "synthetic");
    }
    let (price, tag) = if kind == "gateway" {
        if !include_gateway {
            return (0.0, "gateway");
        }
        (pricing.models.get(model).and_then(|p| p.as_ref()), "gateway")
    } else {
        resolve_price(pricing, model)
    };
    let Some(price) = price else {
        return (0.0, tag);
    };
    let (Some(base_in), Some(base_out)) = (price.input, price.output) else {
        return (0.0, tag);
    };

    let inp = u.input_tokens.unwrap_or(0);
    let out = u.output_tokens.unwrap_or(0);
    let c5m_detail = u
        .cache_creation
        .as_ref()
        .and_then(|d| d.ephemeral_5m_input_tokens)
        .unwrap_or(0);
    let c1h_detail = u
        .cache_creation
        .as_ref()
        .and_then(|d| d.ephemeral_1h_input_tokens)
        .unwrap_or(0);
    let cc_total = u
        .cache_creation_input_tokens
        .unwrap_or(c5m_detail + c1h_detail);
    let cr = u.cache_read_input_tokens.unwrap_or(0);

    let prompt_tokens = inp + cc_total + cr;
    let fast = u.speed.as_deref() == Some("fast") && price.fast.is_some();
    let use_over = price
        .tier_threshold_tokens
        .map(|t| prompt_tokens > t)
        .unwrap_or(false)
        && price.over_tier.is_some();

    // Active tier (fast, then Haiku over/under), as optional per-category rates.
    let tier = if fast {
        price.fast.as_ref()
    } else if use_over {
        price.over_tier.as_ref()
    } else {
        None
    };
    let (t_in, t_out, t_w5, t_w1, t_r) = match tier {
        Some(t) => (t.input, t.output, t.cache_write5m, t.cache_write1h, t.cache_read),
        None => (
            price.input,
            price.output,
            price.cache_write5m,
            price.cache_write1h,
            price.cache_read,
        ),
    };

    // Fallbacks use the un-multiplied input rate; the US multiplier is applied once per category.
    let geo_mult = if u.inference_geo.as_deref() == Some("us") {
        price.us_geo_multiplier.filter(|m| *m != 0.0).unwrap_or(1.0)
    } else {
        1.0
    };
    let base_input = t_in.unwrap_or(base_in);
    let in_rate = base_input * geo_mult;
    let out_rate = t_out.unwrap_or(base_out) * geo_mult;
    let w5_rate = t_w5.unwrap_or(base_input * 1.25) * geo_mult;
    let w1_rate = t_w1.unwrap_or(base_input * 2.0) * geo_mult;
    let r_rate = t_r.unwrap_or(base_input * price.cache_read_multiplier.unwrap_or(0.1)) * geo_mult;

    let has_split = c5m_detail > 0 || c1h_detail > 0;
    let c5m = if has_split { c5m_detail } else { cc_total };
    let c1h = if has_split { c1h_detail } else { 0 };

    let per_m = 1_000_000.0;
    let input_cost = (inp as f64 / per_m) * in_rate;
    let output_cost = (out as f64 / per_m) * out_rate;
    let cache_creation_cost = (c5m as f64 / per_m) * w5_rate + (c1h as f64 / per_m) * w1_rate;
    let cache_read_cost = (cr as f64 / per_m) * r_rate;
    (input_cost + output_cost + cache_creation_cost + cache_read_cost, tag)
}

/// Exact ISO 8601 week label using the Thursday-of-week rule.
pub fn iso_week(date: NaiveDate) -> String {
    let iso_day = date.weekday().number_from_monday() as i64;
    let thu = date + chrono::Duration::days(4 - iso_day);
    let week_year = thu.year();
    let jan1 = NaiveDate::from_ymd_opt(week_year, 1, 1).unwrap();
    let week_no = ((thu - jan1).num_days() / 7) + 1;
    format!("{week_year}-W{week_no:02}")
}

fn project_from_paths(source: &Path, cwd: Option<&str>) -> String {
    if let Some(c) = cwd {
        let norm = c.replace('\\', "/");
        if let Some(last) = norm.split('/').filter(|s| !s.is_empty()).last() {
            return last.to_string();
        }
    }
    source
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .unwrap_or("unknown")
        .to_string()
}

/// The session a transcript file belongs to: Claude Code names the file after its session, and keeps
/// subagents' files under `<session>/subagents/`. Same rule as sessionFromPath in tokentally-core.
fn session_from_path(source: &Path) -> Option<String> {
    let parts: Vec<&str> = source.iter().filter_map(|p| p.to_str()).collect();
    if let Some(i) = parts.iter().rposition(|p| *p == "subagents") {
        if i > 0 {
            return Some(parts[i - 1].to_string());
        }
    }
    source.file_stem().and_then(|s| s.to_str()).map(str::to_string)
}

fn dedupe_key(entry: &TranscriptEntry) -> Option<String> {
    let msg_id = entry
        .message
        .as_ref()
        .and_then(|m| m.id.as_deref())
        .or(entry.id.as_deref())
        .or(entry.uuid.as_deref())?;
    let req = entry.request_id.as_deref().unwrap_or("");
    Some(format!("{msg_id}\u{0}{req}"))
}

fn read_turns_durations(data_dir: &Path, today_str: &str, week_str: &str) -> (u64, u64, bool, bool) {
    let path = data_dir.join("turns.jsonl");
    let Ok(file) = File::open(path) else {
        return (0, 0, false, false);
    };
    let reader = BufReader::new(file);
    let mut today_ms = 0u64;
    let mut week_ms = 0u64;
    let mut has_today = false;
    let mut has_week = false;

    for line in reader.lines().map_while(Result::ok) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(rec) = serde_json::from_str::<TurnFileRecord>(trimmed) else {
            continue;
        };
        let dur = rec.duration_ms.unwrap_or(0);
        if let Some(ts) = rec.timestamp.as_deref() {
            if let Ok(dt) = DateTime::parse_from_rfc3339(ts) {
                let local_date = dt.with_timezone(&Local).date_naive();
                if local_date.format("%Y-%m-%d").to_string() == today_str {
                    today_ms += dur;
                    has_today = true;
                }
                if iso_week(local_date) == week_str {
                    week_ms += dur;
                    has_week = true;
                }
            }
        }
    }
    (today_ms / 1000, week_ms / 1000, has_today, has_week)
}

fn read_live_limits(data_dir: &Path) -> (Option<String>, Option<f64>, Option<i64>, Option<f64>, Option<i64>, bool) {
    let path = data_dir.join("live.json");
    let Ok(raw) = fs::read_to_string(path) else {
        return (None, None, None, None, None, false);
    };
    let Ok(live) = serde_json::from_str::<LiveFile>(&raw) else {
        return (None, None, None, None, None, false);
    };
    let now_utc = Utc::now();
    let stale = live
        .updated_at
        .as_deref()
        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map(|dt| (now_utc - dt.with_timezone(&Utc)).num_minutes() >= 15)
        .unwrap_or(false);

    let (s_pct, s_res) = match live.rate_limits.as_ref().and_then(|r| r.five_hour.as_ref()) {
        Some(w) => (Some(w.used_percentage), Some(w.resets_at)),
        None => (None, None),
    };
    let (w_pct, w_res) = match live.rate_limits.as_ref().and_then(|r| r.seven_day.as_ref()) {
        Some(w) => (Some(w.used_percentage), Some(w.resets_at)),
        None => (None, None),
    };

    (live.updated_at, s_pct, s_res, w_pct, w_res, stale)
}

pub fn refresh_snapshot(
    data_dir: &Path,
    transcripts_dir: &Path,
    settings: &Settings,
    scanner: &mut ScannerState,
    force_rescan: bool,
) -> WidgetSnapshot {
    let should_scan = force_rescan
        || scanner
            .last_transcript_scan
            .map(|t| t.elapsed() >= std::time::Duration::from_secs(60))
            .unwrap_or(true);

    let now_local = Local::now();
    let today_date = now_local.date_naive();
    let today_str = today_date.format("%Y-%m-%d").to_string();
    let week_str = iso_week(today_date);

    if should_scan {
        scan_transcripts_incremental(transcripts_dir, settings, scanner, &today_str, &week_str);
        scanner.last_transcript_scan = Some(std::time::Instant::now());
    }

    let (turn_today_s, turn_week_s, has_turn_today, has_turn_week) =
        read_turns_durations(data_dir, &today_str, &week_str);

    let mut today = scanner.cached_today.clone();
    if has_turn_today {
        today.agent_time_seconds = turn_today_s;
        today.time_source = "turns".to_string();
    }
    let mut this_week = scanner.cached_week.clone();
    if has_turn_week {
        this_week.agent_time_seconds = turn_week_s;
        this_week.time_source = "turns".to_string();
    }

    let (reading_updated_at, s_pct, s_res, w_pct, w_res, stale) = read_live_limits(data_dir);

    WidgetSnapshot {
        updated_at: Utc::now().to_rfc3339(),
        reading_updated_at,
        today,
        this_week,
        session_percentage: s_pct,
        session_resets_at: s_res,
        week_percentage: w_pct,
        week_resets_at: w_res,
        top_projects: scanner.cached_top_projects.clone(),
        gateway_sessions: scanner.cached_gateway_sessions,
        stale,
        error: scanner.cached_error.clone(),
    }
}

fn scan_transcripts_incremental(
    root: &Path,
    settings: &Settings,
    scanner: &mut ScannerState,
    today_str: &str,
    week_str: &str,
) {
    let Some(pricing) = load_pricing() else {
        scanner.cached_error = Some("Failed to parse bundled prices.json".to_string());
        return;
    };
    if !root.exists() {
        scanner.cached_error = Some(format!("Transcript directory not found: {}", root.display()));
        return;
    }
    scanner.cached_error = None;

    let mut active = HashSet::new();
    for entry in WalkDir::new(root).into_iter().filter_map(Result::ok) {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("jsonl") {
            continue;
        }
        let key = path.to_string_lossy().to_string();
        active.insert(key.clone());

        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let size = meta.len();
        let mtime_secs = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);

        let unchanged = scanner
            .files
            .get(&key)
            .map(|c| c.size == size && c.mtime_secs == mtime_secs)
            .unwrap_or(false);
        if unchanged {
            continue;
        }

        let cache = scanner.files.entry(key).or_default();
        if size < cache.size {
            *cache = FileCache::default();
        }
        let Ok(mut file) = File::open(path) else {
            continue;
        };
        if file.seek(SeekFrom::Start(cache.offset)).is_err() {
            continue;
        }

        let mut reader = BufReader::new(file);
        let mut line = String::new();
        while let Ok(bytes) = reader.read_line(&mut line) {
            if bytes == 0 {
                break;
            }
            if !line.ends_with('\n') {
                // Hold back partial trailing line until writer completes newline
                break;
            }
            cache.offset += bytes as u64;
            let trimmed = line.trim();
            if !trimmed.is_empty() {
                if let Ok(parsed) = serde_json::from_str::<TranscriptEntry>(trimmed) {
                    if let Some(usage) = parsed
                        .message
                        .as_ref()
                        .and_then(|m| m.usage.as_ref())
                    {
                        let dk = dedupe_key(&parsed);
                        let is_dup = dk
                            .as_ref()
                            .map(|k| !cache.seen_keys.insert(k.clone()))
                            .unwrap_or(false);
                        if !is_dup {
                            let model = parsed
                                .message
                                .as_ref()
                                .and_then(|m| m.model.as_deref())
                                .unwrap_or("unknown");
                            let kind = classify_model(model);
                            let (cost, _tag) =
                                compute_cost_usd(&pricing, model, usage, settings.include_gateway_in_cost);
                            let c5m = usage
                                .cache_creation
                                .as_ref()
                                .and_then(|d| d.ephemeral_5m_input_tokens)
                                .unwrap_or(0);
                            let c1h = usage
                                .cache_creation
                                .as_ref()
                                .and_then(|d| d.ephemeral_1h_input_tokens)
                                .unwrap_or(0);
                            let (day, week, parsed_ts) = parsed
                                .timestamp
                                .as_deref()
                                .and_then(|ts| DateTime::parse_from_rfc3339(ts).ok())
                                .map(|dt| {
                                    let ld = dt.with_timezone(&Local).date_naive();
                                    (
                                        ld.format("%Y-%m-%d").to_string(),
                                        iso_week(ld),
                                        Some(dt.with_timezone(&Utc)),
                                    )
                                })
                                .unwrap_or_else(|| ("unknown".to_string(), "unknown".to_string(), None));

                            // never the row's own id: that would count one session once per message
                            let session_id = parsed
                                .session_id
                                .or_else(|| session_from_path(path))
                                .unwrap_or_else(|| "unknown".to_string());
                            let project = project_from_paths(path, parsed.cwd.as_deref());

                            cache.rows.push(BucketAccum {
                                usage: Usage {
                                    input_tokens: usage.input_tokens.unwrap_or(0),
                                    output_tokens: usage.output_tokens.unwrap_or(0),
                                    cache_creation_tokens: usage
                                        .cache_creation_input_tokens
                                        .unwrap_or(c5m + c1h),
                                    cache_read_tokens: usage.cache_read_input_tokens.unwrap_or(0),
                                },
                                cost,
                                duration_ms: parsed.duration_ms.unwrap_or(0),
                                day,
                                week,
                                project,
                                session_id,
                                gateway: kind == "gateway",
                                latest_ts: parsed_ts,
                            });
                        }
                    }
                }
            }
            line.clear();
        }
        cache.size = size;
        cache.mtime_secs = mtime_secs;
    }

    scanner.files.retain(|k, _| active.contains(k));

    let mut today_u = Usage::default();
    let mut today_c = 0.0f64;
    let mut today_ms = 0u64;
    let mut week_u = Usage::default();
    let mut week_c = 0.0f64;
    let mut week_ms = 0u64;
    let mut proj_map: HashMap<String, u64> = HashMap::new();
    let mut gw_sessions: HashSet<String> = HashSet::new();

    for fc in scanner.files.values() {
        for r in &fc.rows {
            if r.gateway {
                gw_sessions.insert(r.session_id.clone());
            }
            if r.day == today_str {
                today_u.input_tokens += r.usage.input_tokens;
                today_u.output_tokens += r.usage.output_tokens;
                today_u.cache_creation_tokens += r.usage.cache_creation_tokens;
                today_u.cache_read_tokens += r.usage.cache_read_tokens;
                today_c += r.cost;
                today_ms += r.duration_ms;
            }
            if r.week == week_str {
                week_u.input_tokens += r.usage.input_tokens;
                week_u.output_tokens += r.usage.output_tokens;
                week_u.cache_creation_tokens += r.usage.cache_creation_tokens;
                week_u.cache_read_tokens += r.usage.cache_read_tokens;
                week_c += r.cost;
                week_ms += r.duration_ms;
            }
            *proj_map.entry(r.project.clone()).or_insert(0) += r.usage.total();
        }
    }

    let mut top: Vec<(String, u64)> = proj_map.into_iter().collect();
    top.sort_by(|a, b| b.1.cmp(&a.1));
    top.truncate(5);

    scanner.cached_today = Totals {
        usage: today_u,
        cost: Cost { total_cost: today_c },
        agent_time_seconds: today_ms / 1000,
        time_source: if today_ms > 0 { "api" } else { "none" }.to_string(),
    };
    scanner.cached_week = Totals {
        usage: week_u,
        cost: Cost { total_cost: week_c },
        agent_time_seconds: week_ms / 1000,
        time_source: if week_ms > 0 { "api" } else { "none" }.to_string(),
    };
    scanner.cached_top_projects = top;
    scanner.cached_gateway_sessions = gw_sessions.len() as u32;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn iso_week_handles_year_boundaries() {
        assert_eq!(iso_week(NaiveDate::from_ymd_opt(2024, 12, 30).unwrap()), "2025-W01");
        assert_eq!(iso_week(NaiveDate::from_ymd_opt(2025, 1, 1).unwrap()), "2025-W01");
        assert_eq!(iso_week(NaiveDate::from_ymd_opt(2025, 12, 29).unwrap()), "2026-W01");
        assert_eq!(iso_week(NaiveDate::from_ymd_opt(2026, 1, 1).unwrap()), "2026-W01");
        assert_eq!(iso_week(NaiveDate::from_ymd_opt(2026, 12, 31).unwrap()), "2026-W53");
    }

    #[test]
    fn pricing_parity_with_core() {
        let pricing = load_pricing().expect("bundled prices.json");
        let usage = TranscriptUsage {
            input_tokens: Some(1_000_000),
            output_tokens: Some(100_000),
            cache_creation_input_tokens: Some(200_000),
            cache_read_input_tokens: Some(1_000_000),
            cache_creation: Some(CacheCreationDetail {
                ephemeral_5m_input_tokens: Some(100_000),
                ephemeral_1h_input_tokens: Some(100_000),
            }),
            inference_geo: None,
            speed: None,
        };
        let (opus_cost, opus_tag) = compute_cost_usd(&pricing, "claude-opus-5-5", &usage, false);
        assert!((opus_cost - 7.5).abs() < 1e-6);
        assert_eq!(opus_tag, "exact");
        let (gw_cost, gw_tag) = compute_cost_usd(&pricing, "gemini-3-flash-preview", &usage, false);
        assert_eq!(gw_cost, 0.0);
        assert_eq!(gw_tag, "gateway");
        let (syn_cost, syn_tag) = compute_cost_usd(&pricing, "<synthetic>", &usage, true);
        assert_eq!(syn_cost, 0.0);
        assert_eq!(syn_tag, "synthetic");

        // Shared cases: the same file packages/core/src/pricing-cases.test.ts runs in Vitest.
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct PricingCase {
            name: String,
            model: String,
            usage: TranscriptUsage,
            include_gateway: bool,
            expected_value: f64,
            expected_tag: String,
        }
        #[derive(Deserialize)]
        struct PricingCases {
            cases: Vec<PricingCase>,
        }
        let shared: PricingCases = serde_json::from_str(include_str!(
            "../../../../packages/core/test-fixtures/pricing-cases.json"
        ))
        .expect("pricing-cases.json parses");
        assert!(!shared.cases.is_empty());
        for c in &shared.cases {
            let (value, tag) = compute_cost_usd(&pricing, &c.model, &c.usage, c.include_gateway);
            println!("shared case: {} -> {value:.6} {tag}", c.name);
            assert_eq!(tag, c.expected_tag, "tag for case: {}", c.name);
            assert!(
                (value - c.expected_value).abs() < 5e-7,
                "value for case {}: got {value}, expected {}",
                c.name,
                c.expected_value
            );
        }
        println!("shared cases asserted: {}", shared.cases.len());
    }

    #[test]
    fn rows_without_a_session_id_count_once_per_session() {
        let tmp = std::env::temp_dir().join(format!("tt-gateway-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let proj = tmp.join("projects").join("app");
        fs::create_dir_all(proj.join("s1").join("subagents")).unwrap();
        let row = |n: u32| {
            format!(
                r#"{{"uuid":"u{n}","timestamp":"2026-12-22T10:00:00Z","message":{{"id":"m{n}","model":"gemini-3-flash-preview","usage":{{"input_tokens":10,"output_tokens":1}}}}}}"#
            ) + "\n"
        };
        fs::write(proj.join("s1.jsonl"), row(1) + &row(2) + &row(3)).unwrap();
        fs::write(proj.join("s1").join("subagents").join("agent-a.jsonl"), row(4)).unwrap();
        fs::write(proj.join("s2.jsonl"), row(5)).unwrap();

        let mut scanner = ScannerState::default();
        let snap = refresh_snapshot(&tmp, &tmp.join("projects"), &Settings::default(), &mut scanner, true);
        let _ = fs::remove_dir_all(&tmp);
        assert_eq!(snap.gateway_sessions, 2);
    }

    #[test]
    fn live_json_absent_returns_none_not_fake_limits() {
        let tmp = std::env::temp_dir().join(format!("tt-rust-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        let proj = tmp.join("projects");
        fs::create_dir_all(&proj).unwrap();

        let mut scanner = ScannerState::default();
        let snap = refresh_snapshot(&tmp, &proj, &Settings::default(), &mut scanner, true);
        assert!(snap.session_percentage.is_none());
        assert!(snap.week_percentage.is_none());

        let _ = fs::remove_dir_all(&tmp);
    }
}
