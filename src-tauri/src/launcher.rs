use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use chrono::Utc;
use rand::Rng;
use serde::{Deserialize, Serialize};

use crate::governor;
use crate::mixer;
use crate::roblox_api::{self, urlencoding_simple};
use crate::state::{normalize_window_mode, AppState, RunningInstance};
use crate::sysstats;

/// Selects the newly spawned Roblox PID cleanly by excluding already-known/tracked PIDs
/// and preferring the candidate whose creation time is closest to `spawn_time_100ns`
/// (within a 2-second grace window prior to spawn).
pub fn select_spawned_pid(
    direct_pid: u32,
    after_pids: &[u32],
    excluded_pids: &HashSet<u32>,
    spawn_time_100ns: u64,
    creation_times: &[(u32, u64)],
) -> u32 {
    if after_pids.contains(&direct_pid) && !excluded_pids.contains(&direct_pid) {
        return direct_pid;
    }

    let new_candidates: Vec<u32> = after_pids
        .iter()
        .copied()
        .filter(|p| !excluded_pids.contains(p))
        .collect();
    if new_candidates.is_empty() {
        return direct_pid;
    }

    let min_creation = spawn_time_100ns.saturating_sub(20_000_000); // 2 seconds in 100ns ticks
    let best_by_time = new_candidates
        .iter()
        .filter_map(|&pid| {
            creation_times
                .iter()
                .find(|&&(p, _)| p == pid)
                .map(|&(_, ct)| (pid, ct))
        })
        .filter(|&(_, ct)| ct >= min_creation)
        .min_by_key(|&(_, ct)| ct.abs_diff(spawn_time_100ns))
        .map(|(pid, _)| pid);

    best_by_time.unwrap_or(new_candidates[0])
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RobloxInstall {
    pub name: String,
    pub path: String,
    pub version: String,
    pub active: bool,
}

pub fn detect_roblox_installs(custom_install_path: &str) -> Vec<RobloxInstall> {
    let mut found: Vec<(RobloxInstall, SystemTime)> = Vec::new();
    let mut seen_paths = HashSet::<String>::new();

    // Check explicit custom path first
    let custom = custom_install_path.trim();
    if !custom.is_empty() {
        let p = PathBuf::from(custom);
        let exe = if p.is_file() {
            p
        } else {
            p.join("RobloxPlayerBeta.exe")
        };
        if exe.exists() {
            let version = exe
                .parent()
                .and_then(|d| d.file_name())
                .and_then(|n| n.to_str())
                .unwrap_or("custom")
                .to_string();
            let exe_str = exe.to_string_lossy().to_string();
            seen_paths.insert(exe_str.to_ascii_lowercase());
            found.push((
                RobloxInstall {
                    name: "Custom Roblox".to_string(),
                    path: exe_str,
                    version,
                    active: true,
                },
                SystemTime::now(),
            ));
        }
    }

    if let Some(local) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
        let roots = [
            ("Roblox Official", local.join("Roblox").join("Versions")),
            ("Bloxstrap", local.join("Bloxstrap").join("Versions")),
            ("Fishstrap", local.join("Fishstrap").join("Versions")),
        ];

        for (label, versions_dir) in roots {
            if let Ok(entries) = fs::read_dir(&versions_dir) {
                for entry in entries.flatten() {
                    let dir_path = entry.path();
                    if !dir_path.is_dir() {
                        continue;
                    }
                    let exe = dir_path.join("RobloxPlayerBeta.exe");
                    if !exe.exists() {
                        continue;
                    }
                    let exe_str = exe.to_string_lossy().to_string();
                    if !seen_paths.insert(exe_str.to_ascii_lowercase()) {
                        continue;
                    }
                    let version = dir_path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("unknown")
                        .to_string();
                    let modified = fs::metadata(&exe)
                        .and_then(|m| m.modified())
                        .unwrap_or(UNIX_EPOCH);
                    found.push((
                        RobloxInstall {
                            name: label.to_string(),
                            path: exe_str,
                            version,
                            active: false,
                        },
                        modified,
                    ));
                }
            }
        }
    }

    // Sort custom first, then newest modified
    found.sort_by(|a, b| {
        b.0.active
            .cmp(&a.0.active)
            .then_with(|| b.1.cmp(&a.1))
    });

    let mut installs: Vec<RobloxInstall> = found.into_iter().map(|(i, _)| i).collect();
    if !installs.is_empty() && !installs.iter().any(|i| i.active) {
        installs[0].active = true;
    }
    installs
}

pub fn find_active_roblox_exe(custom_install_path: &str) -> Option<PathBuf> {
    detect_roblox_installs(custom_install_path)
        .into_iter()
        .find(|i| i.active)
        .map(|i| PathBuf::from(i.path))
}

pub fn find_active_roblox_dir(custom_install_path: &str) -> Option<PathBuf> {
    find_active_roblox_exe(custom_install_path)?
        .parent()
        .map(|p| p.to_path_buf())
}

pub fn build_launch_uri(
    ticket: &str,
    place_id: &str,
    server_link: &str,
    job_id: &str,
    launch_time_ms: i64,
    browser_tracker_id: u64,
) -> String {
    let parsed = roblox_api::parse_target_input(server_link);
    let effective_place = if !place_id.trim().is_empty() {
        place_id.trim().to_string()
    } else {
        parsed.place_id.clone()
    };
    let effective_job = if !job_id.trim().is_empty() {
        Some(job_id.trim().to_string())
    } else {
        parsed.job_id.clone()
    };

    let place_launcher_url = if let Some(ref job) = effective_job {
        format!(
            "https://assetgame.roblox.com/game/PlaceLauncher.ashx?request=RequestGameJob&browserTrackerId={browser_tracker_id}&placeId={effective_place}&gameId={job}&isPlayTogetherGame=false"
        )
    } else if let Some(ref vip) = parsed.private_server_code {
        format!(
            "https://assetgame.roblox.com/game/PlaceLauncher.ashx?request=RequestPrivateGame&browserTrackerId={browser_tracker_id}&placeId={effective_place}&linkCode={vip}"
        )
    } else if let Some(ref share) = parsed.share_code {
        if effective_place.is_empty() {
            format!("https://www.roblox.com/games/start?code={share}&type=Server")
        } else {
            format!(
                "https://www.roblox.com/games/start?placeId={effective_place}&launchData=&code={share}&type=Server"
            )
        }
    } else {
        format!(
            "https://assetgame.roblox.com/game/PlaceLauncher.ashx?request=RequestGame&browserTrackerId={browser_tracker_id}&placeId={effective_place}&isPlayTogetherGame=false"
        )
    };

    format!(
        "roblox-player:1+launchmode:play+gameinfo:{ticket}+launchtime:{launch_time_ms}+placelauncherurl:{}+browsertrackerid:{browser_tracker_id}+robloxLocale:en_us+gameLocale:en_us+channel:+LaunchExp:InApp",
        urlencoding_simple(&place_launcher_url)
    )
}

pub fn effective_batch_stagger_ms(configured_ms: u64, batch_size: usize) -> u64 {
    let base = configured_ms.max(1000);
    if batch_size >= 10 {
        base.max(4500)
    } else if batch_size >= 6 {
        base.max(3500)
    } else {
        base
    }
}

pub fn spawn_batch_launch(
    state: Arc<AppState>,
    account_ids: Vec<String>,
    place_id: Option<String>,
    server_link: Option<String>,
    configured_stagger_ms: u64,
    err_prefix: &'static str,
) {
    if account_ids.is_empty() {
        return;
    }
    let batch_gen = state.bump_batch_generation();
    let eff_stagger = effective_batch_stagger_ms(configured_stagger_ms, account_ids.len());

    tauri::async_runtime::spawn(async move {
        if state.batch_generation() != batch_gen {
            return;
        }

        // Post-Kill Network Cooldown: let previous Roblox UDP sessions/handles settle
        let last_kill = state.last_kill_all_ts.load(Ordering::SeqCst);
        if last_kill > 0 {
            let since_kill = Utc::now().timestamp() - last_kill;
            if (0..7).contains(&since_kill) {
                let wait_secs = (7 - since_kill) as u64;
                state.push_log(
                    "LAUNCH",
                    "info",
                    "Waiting for previous Roblox sessions to clear after Kill All...",
                    format!("cooldownSecs={wait_secs}"),
                );
                tokio::time::sleep(Duration::from_secs(wait_secs)).await;
                if state.batch_generation() != batch_gen {
                    return;
                }
            }
        }

        for (idx, aid) in account_ids.iter().enumerate() {
            if state.batch_generation() != batch_gen {
                return;
            }
            if idx > 0 {
                tokio::time::sleep(Duration::from_millis(eff_stagger)).await;
                if state.batch_generation() != batch_gen {
                    return;
                }
                wait_for_launch_cpu_guard(&state).await;
                if state.batch_generation() != batch_gen {
                    return;
                }
            }
            if let Err(err) = launch_account_batch_item(
                &state,
                aid,
                place_id.clone(),
                server_link.clone(),
                None,
                true,
            )
            .await
            {
                state.push_log(
                    "ERR",
                    "error",
                    format!("{err_prefix}: {err}"),
                    format!("accountId={aid}"),
                );
            }
        }

        if state.batch_generation() != batch_gen {
            return;
        }
        let s = state.settings.read().clone();
        let def_mode = normalize_window_mode(&s.default_window_mode);
        if s.auto_tile_on_launch
            && !s.headless_mode
            && def_mode != "hide"
            && def_mode != "min"
            && state.helper.is_ready()
        {
            tokio::time::sleep(Duration::from_secs(2)).await;
            if state.batch_generation() != batch_gen {
                return;
            }
            let tile_pids: Vec<u32> = state.instances.read().values().map(|i| i.pid).collect();
            if !tile_pids.is_empty() {
                let _ = state
                    .helper
                    .tile(
                        &tile_pids,
                        s.tile_width,
                        s.tile_height,
                        s.tile_corner,
                        s.tile_gap,
                        false,
                        &s.tile_mode,
                        s.tile_monitor,
                    )
                    .await;
            }
        }
    });
}

pub async fn launch_account(
    state: &Arc<AppState>,
    account_id: &str,
    place_id_override: Option<String>,
    server_link_override: Option<String>,
    job_id_override: Option<String>,
) -> Result<RunningInstance, String> {
    launch_account_batch_item(
        state,
        account_id,
        place_id_override,
        server_link_override,
        job_id_override,
        false,
    )
    .await
}

pub async fn launch_account_batch_item(
    state: &Arc<AppState>,
    account_id: &str,
    place_id_override: Option<String>,
    server_link_override: Option<String>,
    job_id_override: Option<String>,
    defer_tile: bool,
) -> Result<RunningInstance, String> {
    if state.vault.read().locked {
        return Err("Vault is locked — unlock Frieren Manager first".to_string());
    }

    // Prevent accidental double-spawn of the exact same account
    if let Some(existing) = state.instances.read().get(account_id).cloned() {
        return Ok(existing);
    }

    let account = state
        .accounts
        .read()
        .iter()
        .find(|a| a.id == account_id)
        .cloned()
        .ok_or_else(|| "Account not found".to_string())?;

    let settings = state.settings.read().clone();
    let exe_path = find_active_roblox_exe(&settings.custom_install_path).ok_or_else(|| {
        "RobloxPlayerBeta.exe not found. Please install Roblox or set Custom Install Path in Settings.".to_string()
    })?;

    let mut server_link = server_link_override
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| account.server_link.clone());
    let mut place_id = place_id_override
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| account.place_id.clone());
    let mut job_id = job_id_override
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| account.job_id.clone());

    if !server_link.is_empty() {
        let parsed = roblox_api::parse_target_input(&server_link);
        if place_id.is_empty() {
            place_id = parsed.place_id.clone();
        }
        // Resolve Roblox /share?code=... invite links using authenticated account cookie
        if let Some(ref share_code) = parsed.share_code {
            if let Some(resolved) =
                roblox_api::resolve_share_link(&state.http, &account.cookie, share_code).await
            {
                if place_id.is_empty() && !resolved.place_id.is_empty() {
                    place_id = resolved.place_id;
                }
                if let Some(vip_code) = resolved.private_server_code {
                    if !place_id.is_empty() {
                        server_link = format!(
                            "https://www.roblox.com/games/{place_id}?privateServerLinkCode={vip_code}"
                        );
                    }
                } else if let Some(inst_id) = resolved.job_id {
                    if job_id.is_empty() {
                        job_id = inst_id;
                    }
                }
            }
        }
    }
    if place_id.is_empty() && server_link.is_empty() {
        return Err("No Place ID or Server Link configured for this account".to_string());
    }

    state.push_log(
        "LAUNCH",
        "info",
        format!("Requesting auth ticket for {}", account.username),
        format!("placeId={place_id}"),
    );

    let ticket = roblox_api::get_auth_ticket(&state.http, &account.cookie).await?;
    let now_ms = Utc::now().timestamp_millis();
    let tracker_id: u64 = rand::thread_rng().gen_range(100_000_000_000..999_999_999_999);
    let uri = build_launch_uri(&ticket, &place_id, &server_link, &job_id, now_ms, tracker_id);

    // Serialize global Roblox config writes + spawn + PID discovery to prevent batch race conditions
    let pid = {
        let _launch_guard = state.launch_mutex.lock().await;

        if let Some(existing) = state.instances.read().get(account_id).cloned() {
            return Ok(existing);
        }

        // Apply effective graphics & FPS right before spawning (per-account override or global setting)
        if let Some(gfx) = account.graphics_level {
            let _ = mixer::apply_graphics_xml(false, gfx);
        } else {
            let _ = mixer::apply_graphics_xml(settings.graphics_auto, settings.graphics_level);
        }
        let (eff_unlimited, eff_fps) = match account.fps_cap {
            Some(fps) => (false, fps.clamp(5, 240)),
            None => (settings.fps_unlimited, settings.fps_cap.clamp(5, 240)),
        };
        *state.last_launched_fps.lock() = Some((eff_unlimited, eff_fps));
        if let Err(err) =
            mixer::apply_fps_xml_and_fflags(eff_unlimited, eff_fps, &settings.custom_install_path)
        {
            state.push_log(
                "MIXER",
                "warn",
                format!("Failed to write FPS cap ({eff_fps}): {err}"),
                "",
            );
        }

        // Prepare multi-instance mutex, singleton handle cleanup & sign-in lock
        let tracked_pids: Vec<u32> = state.instances.read().values().map(|i| i.pid).collect();
        if state.helper.is_ready() {
            if settings.multi_instance {
                let _ = state.helper.set_mutex("on").await;
                let _ = state.helper.close_handles(&tracked_pids).await;
            }
            if settings.sign_in_lock {
                let _ = state.helper.set_signin_lock(true).await;
            }
        }

        let mut excluded_pids: HashSet<u32> = tracked_pids.into_iter().collect();
        if state.helper.is_ready() {
            if let Ok(before) = state.helper.pids().await {
                excluded_pids.extend(before);
            }
        }

        let spawn_time_100ns = sysstats::now_filetime_100ns();
        let child = Command::new(&exe_path)
            .arg(&uri)
            .spawn()
            .map_err(|e| format!("Failed to launch RobloxPlayerBeta.exe: {e}"))?;

        let direct_pid = child.id();
        let mut resolved_pid = direct_pid;

        // Wait briefly in case Roblox spawns a secondary client process
        if state.helper.is_ready() {
            for _ in 0..12 {
                tokio::time::sleep(Duration::from_millis(400)).await;
                if let Ok(after) = state.helper.pids().await {
                    if after.contains(&direct_pid) && !excluded_pids.contains(&direct_pid) {
                        resolved_pid = direct_pid;
                        break;
                    }
                    if after.iter().any(|p| !excluded_pids.contains(p)) {
                        let creation_times: Vec<(u32, u64)> = after
                            .iter()
                            .filter(|p| !excluded_pids.contains(p))
                            .filter_map(|&p| {
                                sysstats::process_creation_time_100ns(p).map(|ct| (p, ct))
                            })
                            .collect();
                        resolved_pid = select_spawned_pid(
                            direct_pid,
                            &after,
                            &excluded_pids,
                            spawn_time_100ns,
                            &creation_times,
                        );
                        break;
                    }
                }
            }
        }

        resolved_pid
    };

    // Immediately apply the 400 MB safe boot roof for RAM Lock / Headless 2.0 to stop 2 GB boot spikes
    if settings.ram_lock_enabled || settings.headless_mode {
        if let Some(cap_mb) =
            governor::effective_ram_cap_mb(&settings, account.ram_limit_mb, false, 0)
        {
            let _ = sysstats::enforce_working_set_hard_lock(pid, cap_mb);
        }
    }

    let (crash_count, relaunch_count, last_crash_reason) = state
        .crash_stats
        .lock()
        .get(&account.id)
        .cloned()
        .unwrap_or((0, 0, String::new()));

    let instance = RunningInstance {
        account_id: account.id.clone(),
        pid,
        started_at: Utc::now().timestamp(),
        hidden: false,
        minimized: false,
        ram_mb: sysstats::process_ram_mb(pid),
        status: "running".to_string(),
        health: "healthy".to_string(),
        crash_count,
        relaunch_count,
        last_crash_reason,
        is_foreground: false,
        cpu_priority: account.cpu_priority.clone(),
    };

    state.bump_account_generation(&account.id);
    state.intentional_stops.lock().remove(&account.id);
    state
        .instances
        .write()
        .insert(account.id.clone(), instance.clone());
    state.emit_instances();

    state.push_log(
        "LAUNCH",
        "info",
        format!("Launched {} (PID {pid})", account.username),
        format!("placeId={place_id}"),
    );

    // Post-launch task: apply CPU priority, master volume, window mode, and auto-tile
    let st = Arc::clone(state);
    let acc_id = account.id.clone();
    let cpu_prio = account.cpu_priority.clone();
    let headless_at_launch = settings.headless_mode;
    let acc_mode = normalize_window_mode(&account.window_mode);
    let win_mode = if headless_at_launch {
        "small".to_string()
    } else if acc_mode != "normal" {
        acc_mode.to_string()
    } else {
        normalize_window_mode(&settings.default_window_mode).to_string()
    };
    let acc_ram_limit = account.ram_limit_mb;
    tokio::spawn(async move {
        if cpu_prio != "normal" {
            sysstats::set_process_priority(pid, &cpu_prio);
        }

        // Wait for Roblox window to appear (up to 16 seconds) while guarding launch-time RAM spikes
        if st.helper.is_ready() {
            let mut applied_mode = win_mode == "normal";
            for _ in 0..24 {
                tokio::time::sleep(Duration::from_millis(700)).await;
                let still_alive = st
                    .instances
                    .read()
                    .get(&acc_id)
                    .map(|i| i.pid == pid)
                    .unwrap_or(false);
                if !still_alive {
                    return;
                }

                let s_now = st.settings.read().clone();
                if s_now.ram_lock_enabled || s_now.headless_mode {
                    let uptime_sec = st
                        .instances
                        .read()
                        .get(&acc_id)
                        .map(|i| (Utc::now().timestamp() - i.started_at).max(0))
                        .unwrap_or(0);
                    if let Some(cap_mb) =
                        governor::effective_ram_cap_mb(&s_now, acc_ram_limit, false, uptime_sec)
                    {
                        let _ = sysstats::enforce_working_set_hard_lock(pid, cap_mb);
                    }
                }

                if !applied_mode {
                    // In Headless mode, shrink to 240x160 immediately so D3D11/game join finishes
                    // cleanly without occluded-window freezes; governor minimizes after 45s boot grace.
                    let (target_mode, req_w, req_h) = if s_now.headless_mode || headless_at_launch {
                        ("small", 240, 160)
                    } else {
                        (win_mode.as_str(), s_now.tile_width, s_now.tile_height)
                    };
                    let ok = st
                        .helper
                        .window_action(pid, target_mode, Some(req_w), Some(req_h))
                        .await
                        .unwrap_or(false);
                    if ok {
                        applied_mode = true;
                        if let Some(inst) = st.instances.write().get_mut(&acc_id) {
                            inst.hidden = target_mode == "hide";
                            inst.minimized = target_mode == "min" || target_mode == "hide";
                        }
                        st.emit_instances();
                    }
                } else if !(s_now.ram_lock_enabled || s_now.headless_mode) {
                    break;
                }
            }

            let s = st.settings.read().clone();
            let _ = st.helper.set_volume(s.master_volume).await;
            if !defer_tile
                && s.auto_tile_on_launch
                && !s.headless_mode
                && win_mode != "hide"
                && win_mode != "min"
            {
                let tile_pids: Vec<u32> = if s.tile_mode.eq_ignore_ascii_case("fixed") {
                    vec![pid]
                } else {
                    st.instances.read().values().map(|i| i.pid).collect()
                };
                let _ = st
                    .helper
                    .tile(
                        &tile_pids,
                        s.tile_width,
                        s.tile_height,
                        s.tile_corner,
                        s.tile_gap,
                        s.tile_mode.eq_ignore_ascii_case("fixed"),
                        &s.tile_mode,
                        s.tile_monitor,
                    )
                    .await;
            }
        }
    });

    Ok(instance)
}

pub async fn wait_for_launch_cpu_guard(state: &Arc<AppState>) {
    let guard_pct = state.settings.read().launch_cpu_guard_percent.clamp(50, 99) as f64;
    let initial_kill_ts = state.last_kill_all_ts.load(Ordering::SeqCst);
    let mut waited_ms = 0u64;
    while waited_ms < 35_000 {
        if state.last_kill_all_ts.load(Ordering::SeqCst) != initial_kill_ts {
            return;
        }
        let cpu = state.sampler.lock().sample_cpu_percent();
        let (ram_pct, _, _) = sysstats::sample_memory();
        if cpu <= guard_pct && ram_pct <= 88.0 {
            return;
        }
        if waited_ms == 0 {
            state.push_log(
                "SYSTEM",
                "info",
                format!("Smart launch pacing: pausing next launch (CPU {cpu:.0}%, RAM {ram_pct:.0}%)"),
                format!("threshold=CPU<={guard_pct:.0}% RAM<=88%"),
            );
        }
        tokio::time::sleep(Duration::from_millis(2000)).await;
        waited_ms += 2000;
    }
}

pub async fn relaunch_account(
    state: &Arc<AppState>,
    account_id: &str,
) -> Result<RunningInstance, String> {
    let removed = state.instances.write().remove(account_id);
    if let Some(inst) = removed {
        state.intentional_stops.lock().insert(account_id.to_string());
        let _ = sysstats::terminate_process(inst.pid);
        state.emit_instances();
        tokio::time::sleep(Duration::from_millis(600)).await;
    }
    launch_account(state, account_id, None, None, None).await
}

pub fn clear_roblox_cache() -> Result<f64, String> {
    let local = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .ok_or_else(|| "LOCALAPPDATA not set".to_string())?;

    let targets = [
        local.join("Temp").join("Roblox"),
        local.join("Roblox").join("logs"),
        local.join("Roblox").join("Downloads"),
    ];

    let mut freed_bytes: u64 = 0;
    for dir in targets {
        if dir.exists() {
            freed_bytes = freed_bytes.saturating_add(remove_dir_contents(&dir));
        }
    }
    let mb = freed_bytes as f64 / (1024.0 * 1024.0);
    Ok((mb * 100.0).round() / 100.0)
}

fn remove_dir_contents(dir: &Path) -> u64 {
    let mut freed = 0u64;
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            freed = freed.saturating_add(remove_dir_contents(&path));
            let _ = fs::remove_dir(&path);
        } else if let Ok(meta) = entry.metadata() {
            let len = meta.len();
            if fs::remove_file(&path).is_ok() {
                freed = freed.saturating_add(len);
            }
        }
    }
    freed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_standard_game_launch_uri() {
        let uri = build_launch_uri("TICKET123", "2753915549", "", "", 1735100000000, 123456);
        assert!(uri.starts_with("roblox-player:1+launchmode:play+gameinfo:TICKET123+launchtime:1735100000000+placelauncherurl:"));
        assert!(uri.contains("RequestGame"));
        assert!(uri.contains("2753915549"));
    }

    #[test]
    fn builds_job_and_vip_launch_uris() {
        let job_uri = build_launch_uri("T1", "2753915549", "", "abc-job-99", 1000, 42);
        assert!(job_uri.contains("RequestGameJob"));
        assert!(job_uri.contains("abc-job-99"));

        let vip_uri = build_launch_uri(
            "T2",
            "2753915549",
            "https://www.roblox.com/games/2753915549/Blox-Fruits?privateServerLinkCode=777888",
            "",
            1000,
            42,
        );
        assert!(vip_uri.contains("RequestPrivateGame"));
        assert!(vip_uri.contains("777888"));
    }

    #[test]
    fn builds_share_link_uri_without_empty_place_id() {
        let unresolved = build_launch_uri(
            "T3",
            "",
            "https://www.roblox.com/share?code=abc123def&type=Server",
            "",
            1000,
            42,
        );
        assert!(unresolved.contains("code%3Dabc123def"));
        assert!(!unresolved.contains("placeId%3D%26"));

        let resolved = build_launch_uri(
            "T4",
            "2753915549",
            "https://www.roblox.com/share?code=abc123def&type=Server",
            "",
            1000,
            42,
        );
        assert!(resolved.contains("placeId%3D2753915549"));
        assert!(resolved.contains("code%3Dabc123def"));
    }

    #[test]
    fn selects_spawned_pid_excluding_tracked_and_matching_creation_time() {
        let excluded: HashSet<u32> = [100, 200].into_iter().collect();
        let spawn_t = 1_000_000_000u64;
        // Direct PID not in after_pids; PID 300 is old (external), PID 400 was spawned right at spawn_t
        let after = [100, 200, 300, 400];
        let times = [(300, spawn_t - 500_000_000), (400, spawn_t + 2_000_000)];
        let picked = select_spawned_pid(999, &after, &excluded, spawn_t, &times);
        assert_eq!(picked, 400);

        // When direct PID is present and not excluded, prefer it directly
        let picked_direct = select_spawned_pid(400, &after, &excluded, spawn_t, &times);
        assert_eq!(picked_direct, 400);
    }

    #[test]
    fn enforces_safe_batch_stagger_floors_by_batch_size() {
        assert_eq!(effective_batch_stagger_ms(500, 3), 1000);
        assert_eq!(effective_batch_stagger_ms(2000, 5), 2000);
        assert_eq!(effective_batch_stagger_ms(2000, 6), 3500);
        assert_eq!(effective_batch_stagger_ms(4000, 6), 4000);
        assert_eq!(effective_batch_stagger_ms(3000, 10), 4500);
        assert_eq!(effective_batch_stagger_ms(3000, 13), 4500);
        assert_eq!(effective_batch_stagger_ms(6000, 13), 6000);
    }
}
