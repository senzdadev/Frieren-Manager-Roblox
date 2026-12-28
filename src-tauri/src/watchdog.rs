use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use chrono::Utc;
use serde_json::json;
use tauri::Emitter;

use crate::launcher;
use crate::state::AppState;
use crate::sysstats;
use crate::tracking;

const RETRY_WINDOW_SECS: i64 = 600; // 10 minutes

/// Pure disconnect/kick pattern detector for Roblox Player log tails.
/// Deliberately excludes normal in-game teleport messages like `Client:Disconnect`.
pub fn detect_disconnect_in_log(tail: &str) -> Option<String> {
    let patterns: &[(&str, &str)] = &[
        ("Error Code: 277", "Roblox Error 277 (Lost connection)"),
        ("Error Code: 279", "Roblox Error 279 (Failed to connect)"),
        ("Error Code: 267", "Roblox Error 267 (Kicked from experience)"),
        ("Error Code: 268", "Roblox Error 268 (Unexpected client behavior)"),
        ("Error Code: 278", "Roblox Error 278 (Idle timeout disconnect)"),
        ("Error Code: 266", "Roblox Error 266 (Connection timed out)"),
        ("Error Code: 272", "Roblox Error 272 (Lost connection due to game error)"),
        ("Lost connection to the game server", "Lost connection to game server"),
        ("You were kicked", "Kicked from game server"),
        ("Connection failed", "Connection to Roblox server failed"),
    ];

    for (needle, reason) in patterns {
        if tail.contains(needle) {
            return Some((*reason).to_string());
        }
    }
    None
}

/// Match a Roblox Player log file to the running instance it belongs to,
/// enforcing that the log belongs to the current session (`log_modified_sec >= started_at`
/// and `log_created_sec >= started_at - 15`) before checking `userid:` or closest launch time.
pub fn match_log_instance(
    running: &[(String, u32, i64, u64)], // (account_id, pid, started_at, user_id)
    log_head: &str,
    log_created_sec: i64,
    log_modified_sec: i64,
) -> Option<(String, u32)> {
    for (aid, pid, started, uid) in running {
        if log_modified_sec < *started || log_created_sec < *started - 15 {
            continue;
        }
        if *uid > 0 {
            let needle_a = format!("userid:{uid}");
            let needle_b = format!("UserId%22%3a{uid}");
            if log_head.contains(&needle_a) || log_head.contains(&needle_b) {
                return Some((aid.clone(), *pid));
            }
        }
    }

    running
        .iter()
        .filter(|(_, _, started, _)| log_modified_sec >= *started && log_created_sec >= *started - 15)
        .min_by_key(|(_, _, started, _)| (log_created_sec - *started).abs())
        .map(|(aid, pid, _, _)| (aid.clone(), *pid))
}

/// Pure exponential backoff + 10-minute sliding retry cap calculator.
/// Returns `Some((attempt_number, delay_secs))` if allowed, or `None` if capped.
pub fn plan_relaunch_backoff(
    history: &mut Vec<i64>,
    now_secs: i64,
    base_delay_sec: u32,
    max_retries: u32,
) -> Option<(u32, u64)> {
    history.retain(|&ts| now_secs - ts <= RETRY_WINDOW_SECS);
    if max_retries == 0 || (history.len() as u32) >= max_retries {
        return None;
    }
    let attempt = (history.len() as u32) + 1;
    history.push(now_secs);
    let base = (base_delay_sec.max(1)) as u64;
    let shift = (attempt.saturating_sub(1)).min(5);
    let delay = (base.saturating_mul(1u64 << shift)).min(60);
    Some((attempt, delay))
}

pub fn spawn_watchdog_services(state: Arc<AppState>) {
    // Layer 2: Hung Window Freeze Watchdog (every 10s)
    {
        let st = Arc::clone(&state);
        tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(10));
            let mut hung_secs: HashMap<u32, u32> = HashMap::new();

            loop {
                interval.tick().await;
                let settings = st.settings.read().clone();
                if !settings.crash_watchdog_enabled {
                    hung_secs.clear();
                    continue;
                }

                if !settings.freeze_detection_enabled || !st.helper.is_ready() {
                    hung_secs.clear();
                    continue;
                }

                let running: Vec<(String, u32)> = st
                    .instances
                    .read()
                    .values()
                    .filter(|i| !i.minimized && !i.hidden)
                    .map(|i| (i.account_id.clone(), i.pid))
                    .collect();
                if running.is_empty() {
                    hung_secs.clear();
                    continue;
                }

                let pids: Vec<u32> = running.iter().map(|(_, p)| *p).collect();
                hung_secs.retain(|p, _| pids.contains(p));

                let Ok(health_map) = st.helper.health(&pids).await else {
                    continue;
                };

                let timeout = settings.freeze_timeout_sec.max(15);
                for (aid, pid) in running {
                    let is_hung = health_map.get(&pid).copied().unwrap_or(false);
                    if is_hung {
                        let elapsed_val = {
                            let elapsed = hung_secs.entry(pid).or_insert(0);
                            *elapsed += 10;
                            *elapsed
                        };
                        if elapsed_val >= timeout {
                            hung_secs.remove(&pid);
                            let reason = format!("Window unresponsive for {}s", elapsed_val);
                            if let Some(inst) = st.instances.write().get_mut(&aid) {
                                inst.health = "hung".to_string();
                                inst.last_crash_reason = reason.clone();
                            }
                            st.emit_instances();
                            let _ = sysstats::terminate_process(pid);
                            st.instances.write().remove(&aid);
                            st.emit_instances();
                            handle_incident(&st, &aid, "freeze", &reason).await;
                        }
                    } else {
                        hung_secs.remove(&pid);
                    }
                }
            }
        });
    }

    // Layer 3: Roblox Log Disconnect / Kick Watcher (every 8s)
    {
        let st = Arc::clone(&state);
        tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(8));
            let mut seen_offsets: HashMap<PathBuf, u64> = HashMap::new();

            loop {
                interval.tick().await;
                let settings = st.settings.read().clone();
                if !settings.crash_watchdog_enabled || !settings.disconnect_detection_enabled {
                    continue;
                }

                let running: Vec<(String, u32, i64, u64)> = {
                    let accounts = st.accounts.read();
                    st.instances
                        .read()
                        .values()
                        .map(|i| {
                            let uid = accounts
                                .iter()
                                .find(|a| a.id == i.account_id)
                                .map(|a| a.user_id)
                                .unwrap_or(0);
                            (i.account_id.clone(), i.pid, i.started_at, uid)
                        })
                        .collect()
                };
                if running.is_empty() {
                    continue;
                }

                let Some(earliest_started) = running.iter().map(|(_, _, s, _)| *s).min() else {
                    continue;
                };

                let Some(logs_dir) = roblox_logs_dir() else {
                    continue;
                };
                let Ok(entries) = fs::read_dir(&logs_dir) else {
                    continue;
                };

                for entry in entries.flatten() {
                    let path = entry.path();
                    let Some(fname) = path.file_name().and_then(|n| n.to_str()) else {
                        continue;
                    };
                    if !fname.contains("_Player_")
                        || !fname.ends_with("_last.log")
                        || fname.contains("CrashHandler")
                    {
                        continue;
                    }
                    let Ok(meta) = entry.metadata() else { continue };
                    let file_len = meta.len();
                    let modified_sec = meta
                        .modified()
                        .ok()
                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                        .map(|d| d.as_secs() as i64)
                        .unwrap_or(0);
                    if modified_sec < earliest_started {
                        continue;
                    }
                    let created_sec = meta
                        .created()
                        .ok()
                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                        .map(|d| d.as_secs() as i64)
                        .unwrap_or(modified_sec);
                    if created_sec < earliest_started - 15 {
                        continue;
                    }

                    let prev_offset = seen_offsets.get(&path).copied().unwrap_or(0);
                    if file_len <= prev_offset {
                        continue;
                    }

                    let head = read_log_head(&path, 48 * 1024);
                    let Some((aid, pid)) =
                        match_log_instance(&running, &head, created_sec, modified_sec)
                    else {
                        continue;
                    };

                    if let Some(tail) = read_log_tail(&path, prev_offset, 8192) {
                        seen_offsets.insert(path.clone(), file_len);
                        if let Some(reason) = detect_disconnect_in_log(&tail) {
                            if let Some(inst) = st.instances.write().get_mut(&aid) {
                                inst.health = "disconnected".to_string();
                                inst.last_crash_reason = reason.clone();
                            }
                            st.emit_instances();
                            let _ = sysstats::terminate_process(pid);
                            st.instances.write().remove(&aid);
                            st.emit_instances();
                            handle_incident(&st, &aid, "disconnect", &reason).await;
                        }
                    }
                }
            }
        });
    }
}

pub async fn handle_incident(state: &Arc<AppState>, account_id: &str, kind: &str, reason: &str) {
    // Dismiss any crash handler dialog only when an actual incident occurs
    let _ = sysstats::kill_processes_by_name("RobloxCrashHandler.exe");

    let settings = state.settings.read().clone();
    let acc_opt = state
        .accounts
        .read()
        .iter()
        .find(|a| a.id == account_id)
        .cloned();
    let Some(acc) = acc_opt else { return };

    let should_relaunch = settings.auto_relaunch || acc.auto_relaunch;
    let now = Utc::now().timestamp();

    let plan = if should_relaunch {
        let mut hist = state.relaunch_history.lock();
        let list = hist.entry(account_id.to_string()).or_default();
        plan_relaunch_backoff(
            list,
            now,
            settings.relaunch_delay_sec,
            settings.relaunch_max_retries,
        )
    } else {
        None
    };

    let (relaunching, attempt, delay_secs) = match plan {
        Some((att, delay)) => (true, att, delay),
        None => (false, 0, 0),
    };

    // Update persistent crash/relaunch counters for this account
    {
        let mut stats = state.crash_stats.lock();
        let entry = stats
            .entry(account_id.to_string())
            .or_insert_with(|| (0, 0, String::new()));
        entry.0 += 1;
        if relaunching {
            entry.1 += 1;
        }
        entry.2 = reason.to_string();
    }

    state.push_log(
        "LAUNCH",
        "warn",
        format!(
            "{} detected for {}: {} ({})",
            kind.to_uppercase(),
            acc.username,
            reason,
            if relaunching {
                format!("relaunching in {delay_secs}s, attempt #{attempt}")
            } else {
                "auto-relaunch off or retry cap reached".to_string()
            }
        ),
        format!("accountId={account_id}"),
    );

    if let Some(handle) = state.app_handle.read().as_ref() {
        let _ = handle.emit(
            "crash-detected",
            json!({
                "accountId": account_id,
                "username": acc.username,
                "reason": reason,
                "kind": kind,
                "relaunching": relaunching,
                "attempt": attempt,
            }),
        );
    }

    if settings.crash_webhook_alert && !settings.webhook_url.trim().is_empty() {
        let http = state.http.clone();
        let url = settings.webhook_url.clone();
        let uname = acc.username.clone();
        let kind_s = kind.to_string();
        let reason_s = reason.to_string();
        tauri::async_runtime::spawn(async move {
            if let Ok(parsed) = tracking::validate_webhook_url(&url) {
                let payload = json!({
                    "username": "Frieren Manager",
                    "embeds": [{
                        "title": format!("Watchdog Alert — {} ({})", uname, kind_s.to_uppercase()),
                        "description": reason_s,
                        "color": 0xF59E0B,
                        "fields": [
                            { "name": "Auto-Relaunch", "value": if relaunching { format!("Scheduled in {delay_secs}s (Attempt #{attempt})") } else { "Disabled / Capped".to_string() }, "inline": true }
                        ],
                        "timestamp": Utc::now().to_rfc3339(),
                        "footer": { "text": "Frieren Manager • Crash Watchdog" }
                    }]
                });
                let _ = http.post(parsed.as_str()).json(&payload).send().await;
            }
        });
    }

    if relaunching {
        let st = Arc::clone(state);
        let aid = account_id.to_string();
        let scheduled_gen = state.account_generation(&aid);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(delay_secs)).await;
            if st.account_generation(&aid) != scheduled_gen {
                return;
            }
            if let Err(err) = launcher::launch_account(&st, &aid, None, None, None).await {
                st.push_log(
                    "ERR",
                    "error",
                    format!("Auto-relaunch failed: {err}"),
                    format!("accountId={aid}"),
                );
            }
        });
    }
}

fn roblox_logs_dir() -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA")?;
    let p = PathBuf::from(local).join("Roblox").join("logs");
    if p.exists() {
        Some(p)
    } else {
        None
    }
}

fn read_log_head(path: &PathBuf, max_bytes: usize) -> String {
    let Ok(mut file) = File::open(path) else {
        return String::new();
    };
    let mut buf = vec![0u8; max_bytes];
    let Ok(n) = file.read(&mut buf) else {
        return String::new();
    };
    buf.truncate(n);
    String::from_utf8_lossy(&buf).to_string()
}

fn read_log_tail(path: &PathBuf, prev_offset: u64, max_bytes: u64) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let start = if prev_offset > 0 && len > prev_offset {
        prev_offset.max(len.saturating_sub(max_bytes))
    } else {
        len.saturating_sub(max_bytes)
    };
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = Vec::new();
    file.read_to_end(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).to_string())
}

#[allow(dead_code)]
fn _now_unix_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_roblox_disconnect_and_kick_log_patterns() {
        // Normal teleport disconnect must NOT trigger false crash detection
        assert!(detect_disconnect_in_log("2026-12-25 [DFLog::NetworkClient] Client:Disconnect").is_none());
        assert!(detect_disconnect_in_log("Disconnected: Error Code: 277").is_some());
        assert!(detect_disconnect_in_log("Connection lost: Error Code: 279").is_some());
        assert!(detect_disconnect_in_log("You were kicked from this experience: AFK").is_some());
        assert!(detect_disconnect_in_log("Normal heartbeat frame ok 60fps").is_none());
    }

    #[test]
    fn matches_player_log_by_userid_or_closest_launch_time() {
        let running = vec![
            ("acc-1".to_string(), 101, 1000, 3926472421),
            ("acc-2".to_string(), 102, 1015, 8499388634),
        ];
        // Matches acc-1 even when acc-2 started later
        let head = "Report game_join_loadtime: placeid:2753915549, userid:3926472421";
        assert_eq!(match_log_instance(&running, head, 1002, 1200), Some(("acc-1".to_string(), 101)));
        // Falls back to closest creation time if userid hasn't been logged yet
        assert_eq!(match_log_instance(&running, "no userid", 1001, 1200), Some(("acc-1".to_string(), 101)));
        assert_eq!(match_log_instance(&running, "no userid", 1016, 1200), Some(("acc-2".to_string(), 102)));
        // Regression: 12-hour-old log with matching userid MUST NOT match a freshly launched instance
        assert_eq!(match_log_instance(&running, head, 1000 - 43200, 1000 - 43100), None);
        assert_eq!(match_log_instance(&running, head, 1000 - 120, 1005), None);
    }

    #[test]
    fn enforces_exponential_backoff_and_retry_cap() {
        let mut hist = Vec::new();
        let t0 = 10_000;
        assert_eq!(plan_relaunch_backoff(&mut hist, t0, 5, 3), Some((1, 5)));
        assert_eq!(plan_relaunch_backoff(&mut hist, t0 + 10, 5, 3), Some((2, 10)));
        assert_eq!(plan_relaunch_backoff(&mut hist, t0 + 20, 5, 3), Some((3, 20)));
        // 4th attempt within 10 min window must be capped
        assert_eq!(plan_relaunch_backoff(&mut hist, t0 + 30, 5, 3), None);
        // After 10 min window expires, retries reset cleanly
        assert_eq!(plan_relaunch_backoff(&mut hist, t0 + 700, 5, 3), Some((1, 5)));
    }

    #[test]
    fn account_generation_cancels_stale_relaunch_without_blocking_next_crash() {
        let state = AppState::new(
            Vec::new(),
            Vec::new(),
            crate::state::AppSettings::default(),
            crate::state::VaultRuntime::default(),
        );
        let gen1 = state.bump_account_generation("acc-1");
        // User manually stops while delayed relaunch is sleeping -> bumps generation
        let gen2 = state.bump_account_generation("acc-1");
        assert_ne!(gen1, gen2, "pending relaunch captured gen1 must abort");
        // Next launch bumps generation again; subsequent crash captures gen3 cleanly
        let gen3 = state.bump_account_generation("acc-1");
        assert_eq!(state.account_generation("acc-1"), gen3);
        assert!(!state.intentional_stops.lock().contains("acc-1"));
    }
}
