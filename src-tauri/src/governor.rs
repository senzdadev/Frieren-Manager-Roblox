use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{Map, Value};

use crate::mixer;
use crate::state::{normalize_window_mode, AppSettings, AppState, PerfModeSnapshot};
use crate::storage;
use crate::sysstats;

const MANAGED_FFLAG_KEYS: &[&str] = &[
    "DFIntDebugFRMQualityLevelOverride",
    "DFFlagTextureQualityOverrideEnabled",
    "DFIntTextureQualityOverride",
    "FIntDebugForceMSAASamples",
    "FIntFRMMaxGrassDistance",
    "FIntFRMMinGrassDistance",
    "DFIntCSGLevelOfDetailSwitchingDistance",
    "FFlagDebugSkyGray",
    "DFFlagDisableDPIScale",
    "FFlagDebugGraphicsPreferD3D11",
    "FFlagDebugGraphicsPreferVulkan",
    "DFFlagDebugPauseVoxelizer",
    "FFlagRenderNoLowVRAMWarning",
];

pub fn capture_perf_snapshot(
    settings: &AppSettings,
    current_fflags: &Map<String, Value>,
) -> PerfModeSnapshot {
    let mut prior_fflags = HashMap::new();
    for &key in MANAGED_FFLAG_KEYS {
        prior_fflags.insert(key.to_string(), current_fflags.get(key).cloned());
    }
    PerfModeSnapshot {
        anti_overload_mode: settings.anti_overload_mode,
        efficiency_mode: settings.efficiency_mode,
        fps_unlimited: settings.fps_unlimited,
        fps_cap: settings.fps_cap,
        graphics_auto: settings.graphics_auto,
        graphics_level: settings.graphics_level,
        master_volume: settings.master_volume,
        default_window_mode: normalize_window_mode(&settings.default_window_mode).to_string(),
        eco_target_ram_mb: settings.eco_target_ram_mb,
        eco_ram_trim_sec: settings.eco_ram_trim_sec,
        auto_ram_trim: settings.auto_ram_trim,
        background_cpu_mode: settings.background_cpu_mode.clone(),
        cpu_affinity_reserve_cores: settings.cpu_affinity_reserve_cores,
        equal_tab_mode: settings.equal_tab_mode,
        prior_fflags,
    }
}

pub fn restore_perf_snapshot(
    settings: &mut AppSettings,
    fflags: &mut Map<String, Value>,
    snapshot: Option<PerfModeSnapshot>,
) {
    if let Some(snap) = snapshot {
        settings.anti_overload_mode = snap.anti_overload_mode;
        settings.efficiency_mode = snap.efficiency_mode;
        settings.fps_unlimited = snap.fps_unlimited;
        settings.fps_cap = snap.fps_cap.clamp(5, 240);
        settings.graphics_auto = snap.graphics_auto;
        settings.graphics_level = snap.graphics_level.clamp(1, 21);
        settings.master_volume = snap.master_volume.min(100);
        settings.default_window_mode = normalize_window_mode(&snap.default_window_mode).to_string();
        settings.eco_target_ram_mb = snap.eco_target_ram_mb.clamp(120, 1024);
        settings.eco_ram_trim_sec = snap.eco_ram_trim_sec.clamp(3, 300);
        settings.auto_ram_trim = snap.auto_ram_trim;
        settings.background_cpu_mode = snap.background_cpu_mode;
        settings.cpu_affinity_reserve_cores = snap.cpu_affinity_reserve_cores;
        settings.equal_tab_mode = snap.equal_tab_mode;

        for &key in MANAGED_FFLAG_KEYS {
            match snap.prior_fflags.get(key).and_then(|v| v.as_ref()) {
                Some(prev_val) => {
                    fflags.insert(key.to_string(), prev_val.clone());
                }
                None => {
                    fflags.remove(key);
                }
            }
        }
    } else {
        settings.anti_overload_mode = false;
        settings.efficiency_mode = false;
        settings.fps_unlimited = false;
        settings.fps_cap = 60;
        settings.graphics_auto = true;
        settings.graphics_level = 3;
        settings.default_window_mode = "normal".to_string();
        settings.eco_target_ram_mb = 185;
        settings.eco_ram_trim_sec = 20;
        settings.background_cpu_mode = "below_normal".to_string();
        for &key in MANAGED_FFLAG_KEYS {
            fflags.remove(key);
        }
    }
    settings.headless_mode = false;
}

pub const RAM_LOCK_BOOT_GRACE_SEC: i64 = 45;
pub const RAM_LOCK_MAX_MB: u32 = 400;

/// Pure RAM ceiling precedence helper:
/// 0. Boot Grace FIRST for ALL modes (`0 <= uptime < 45s`):
///    - RAM Lock or Headless 2.0: 400 MB safe boot roof (prevents 2+ GB boot spikes without choking join)
///    - Normal / EcoQoS: `None`
/// 1. Headless 2.0 (>=45s) -> ecoTargetRamMb clamped `120..=400 MB` on all tabs
/// 2. RAM Lock (>=45s) -> `ramLockMb` (`200..=400 MB`, or tighter per-account limit) on ALL tabs
/// 3. Per-account limit on background tabs (`80..=400 MB`)
/// 4. EcoQoS / Anti-Overload on background tabs -> ecoTargetRamMb (`120..=400 MB`)
pub fn effective_ram_cap_mb(
    settings: &AppSettings,
    per_account_limit: Option<u32>,
    is_fg: bool,
    uptime_sec: i64,
) -> Option<u32> {
    if uptime_sec >= 0 && uptime_sec < RAM_LOCK_BOOT_GRACE_SEC {
        if settings.ram_lock_enabled || settings.headless_mode {
            return Some(RAM_LOCK_MAX_MB);
        }
        return None;
    }
    if settings.headless_mode {
        return Some(settings.eco_target_ram_mb.clamp(120, RAM_LOCK_MAX_MB));
    }
    if settings.ram_lock_enabled {
        let steady = settings.ram_lock_mb.clamp(200, RAM_LOCK_MAX_MB);
        return match per_account_limit {
            Some(l) if l > 0 => Some(l.clamp(80, RAM_LOCK_MAX_MB).min(steady)),
            _ => Some(steady),
        };
    }
    if !is_fg {
        if let Some(l) = per_account_limit {
            if l > 0 {
                return Some(l.clamp(80, RAM_LOCK_MAX_MB));
            }
        }
        if (settings.anti_overload_mode || settings.efficiency_mode) && !settings.equal_tab_mode {
            return Some(settings.eco_target_ram_mb.clamp(120, RAM_LOCK_MAX_MB));
        }
    }
    None
}

pub fn apply_ram_caps_now(state: &Arc<AppState>) -> usize {
    let settings = state.settings.read().clone();
    let accounts = state.accounts.read().clone();
    let now_ts = chrono::Utc::now().timestamp();
    let instances: Vec<(String, u32, bool, i64)> = state
        .instances
        .read()
        .values()
        .map(|i| (i.account_id.clone(), i.pid, i.is_foreground, (now_ts - i.started_at).max(0)))
        .collect();

    let mut applied = 0usize;
    for (aid, pid, is_fg, uptime_sec) in instances {
        let per_acc = accounts
            .iter()
            .find(|a| a.id == aid)
            .and_then(|a| a.ram_limit_mb);
        if let Some(cap_mb) = effective_ram_cap_mb(&settings, per_acc, is_fg, uptime_sec) {
            let (ok, _) = sysstats::enforce_working_set_hard_lock(pid, cap_mb);
            if ok {
                applied += 1;
            }
        } else if sysstats::clear_working_set_cap(pid) {
            applied += 1;
        }
    }
    applied
}

pub async fn set_ram_lock(
    state: &Arc<AppState>,
    enabled: bool,
    target_mb: Option<u32>,
) -> Result<AppSettings, String> {
    let next_settings = {
        let mut s = state.settings.write();
        s.ram_lock_enabled = enabled;
        if let Some(mb) = target_mb {
            s.ram_lock_mb = mb.clamp(200, 400);
        } else {
            s.ram_lock_mb = s.ram_lock_mb.clamp(200, 400);
        }
        storage::save_settings(&s)?;
        s.clone()
    };

    let affected = apply_ram_caps_now(state);
    state.push_log(
        "SYSTEM",
        "info",
        if enabled {
            format!(
                "Hard RAM Lock ENABLED (ceiling={} MB, applied to {} instance(s))",
                next_settings.ram_lock_mb, affected
            )
        } else {
            format!("Hard RAM Lock disabled (updated {} instance(s))", affected)
        },
        "",
    );
    Ok(next_settings)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstanceSchedule {
    pub os_priority: &'static str,
    pub display_label: &'static str,
    pub eco_qos: bool,
    pub affinity_mask: Option<usize>,
    pub cpu_cap_percent: u32,
}

/// Computes an equal per-tab Job CPU hard cap so every tab gets a fair CPU share
/// (max ~85% total across all tabs, min 8% per tab) without oversubscribing or starving
/// RakNet heartbeats under high tab concurrency.
pub fn compute_equal_tab_cpu_cap(visible_count: usize, bg_cpu_cap_percent: u32) -> u32 {
    if bg_cpu_cap_percent == 0 || visible_count <= 1 {
        return 0;
    }
    let fair_share = (85u32 / visible_count as u32).clamp(8, 60);
    bg_cpu_cap_percent.clamp(8, 80).min(fair_share)
}

/// Pure scheduling decision per instance:
/// 0. Boot Grace (<45s) -> always `normal`, `eco_qos=false`, `full_mask`, uncapped so shaders & RakNet finish cleanly.
/// 1. Hidden/Minimized tabs -> EcoQoS/E-core throttling, guarded by E-core overflow (`bg_count > e_core_count.max(2)`)
///    and high-tab RakNet heartbeat protection (`bg_count >= 6` -> `below_normal`, `eco_qos=false`, fair Job CPU cap).
/// 2. Visible tabs with `equal_tab_mode` ON -> identical priority (`below_normal`), `EcoQoS OFF`,
///    shared P+E cores (reserving Core 0/1 for Windows), and equal fair-share Job CPU cap.
/// 3. Classic asymmetric mode -> Foreground gets `normal` + all cores + uncapped; BG gets guarded throttling.
#[allow(clippy::too_many_arguments)]
pub fn plan_instance_scheduling(
    settings: &AppSettings,
    is_fg: bool,
    hidden: bool,
    minimized: bool,
    uptime: i64,
    visible_count: usize,
    bg_count: usize,
    e_core_count: usize,
    full_mask: usize,
    shared_mask: Option<usize>,
    bg_mask: Option<usize>,
) -> InstanceSchedule {
    // 0. Boot Grace Protection: never starve a booting tab during shader compile / RakNet handshake
    if uptime < RAM_LOCK_BOOT_GRACE_SEC {
        return InstanceSchedule {
            os_priority: "normal",
            display_label: "normal",
            eco_qos: false,
            affinity_mask: Some(full_mask),
            cpu_cap_percent: 0,
        };
    }

    let bg_mode: &'static str = if settings.anti_overload_mode || settings.efficiency_mode {
        "efficiency"
    } else {
        match settings.background_cpu_mode.as_str() {
            "efficiency" => "efficiency",
            "idle" => "idle",
            "below_normal" => "below_normal",
            _ => "normal",
        }
    };
    let bg_eco = bg_mode == "efficiency";
    let cap_after_boot = |pct: u32| -> u32 {
        if uptime < RAM_LOCK_BOOT_GRACE_SEC || pct == 0 {
            0
        } else {
            pct.clamp(8, 80)
        }
    };

    // Multi-Tab E-Core Overflow Guard: never cram > e_core_count.max(2) tabs onto E-cores alone
    let effective_bg_mask = if bg_count > e_core_count.max(2) {
        shared_mask.or(Some(full_mask))
    } else {
        bg_mask
    };

    // High-Tab RakNet Heartbeat Protection: at >= 6 bg tabs, never drop active tabs to IDLE/EcoQoS
    let high_concurrency = bg_count >= 6;
    let effective_bg_prio: &'static str =
        if high_concurrency && matches!(bg_mode, "efficiency" | "idle") {
            "below_normal"
        } else {
            bg_mode
        };
    let effective_bg_display: &'static str =
        if high_concurrency && matches!(bg_mode, "efficiency" | "idle") {
            "balanced"
        } else {
            bg_mode
        };
    let effective_bg_eco = !high_concurrency && bg_eco;
    let effective_bg_cap = if high_concurrency {
        cap_after_boot(compute_equal_tab_cpu_cap(
            bg_count,
            settings.bg_cpu_cap_percent,
        ))
    } else {
        cap_after_boot(settings.bg_cpu_cap_percent)
    };

    // 1. Minimized or Hidden tabs (including Headless 2.0) use guarded power-saving throttling
    if hidden || minimized {
        let active_throttle =
            settings.adaptive_cpu || settings.anti_overload_mode || settings.efficiency_mode;
        return InstanceSchedule {
            os_priority: if active_throttle {
                effective_bg_prio
            } else {
                "normal"
            },
            display_label: if active_throttle {
                effective_bg_display
            } else {
                "normal"
            },
            eco_qos: active_throttle && effective_bg_eco,
            affinity_mask: if active_throttle {
                effective_bg_mask
            } else {
                Some(full_mask)
            },
            cpu_cap_percent: effective_bg_cap,
        };
    }

    // 2. Equal Multi-Tab Mode (uniform FPS across all visible tabs for active monitoring/boosting)
    if settings.equal_tab_mode && !settings.headless_mode {
        if visible_count <= 1 {
            return InstanceSchedule {
                os_priority: "normal",
                display_label: "balanced",
                eco_qos: false,
                affinity_mask: Some(full_mask),
                cpu_cap_percent: 0,
            };
        }
        let equal_cap = compute_equal_tab_cpu_cap(visible_count, settings.bg_cpu_cap_percent);
        return InstanceSchedule {
            os_priority: "below_normal",
            display_label: "balanced",
            eco_qos: false,
            affinity_mask: Some(shared_mask.unwrap_or(full_mask)),
            cpu_cap_percent: cap_after_boot(equal_cap),
        };
    }

    // 3. Classic asymmetric Focus-Main / Eco-BG mode
    let active_throttle =
        settings.adaptive_cpu || settings.anti_overload_mode || settings.efficiency_mode;
    if !active_throttle {
        return InstanceSchedule {
            os_priority: "normal",
            display_label: "normal",
            eco_qos: false,
            affinity_mask: Some(full_mask),
            cpu_cap_percent: if is_fg { 0 } else { effective_bg_cap },
        };
    }
    if is_fg {
        InstanceSchedule {
            os_priority: "normal",
            display_label: "normal",
            eco_qos: false,
            affinity_mask: Some(full_mask),
            cpu_cap_percent: 0,
        }
    } else {
        InstanceSchedule {
            os_priority: effective_bg_prio,
            display_label: effective_bg_display,
            eco_qos: effective_bg_eco,
            affinity_mask: effective_bg_mask,
            cpu_cap_percent: effective_bg_cap,
        }
    }
}

pub fn spawn_performance_governor(state: Arc<AppState>) {
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(3));
        let cores = sysstats::logical_cpu_count();
        let full_mask = sysstats::full_affinity_mask(cores);
        let e_core_count = sysstats::e_core_count();
        let mut last_active_ts: HashMap<u32, i64> = HashMap::new();
        let mut prev_minimized: HashMap<u32, bool> = HashMap::new();
        let mut headless_settled: HashSet<u32> = HashSet::new();

        loop {
            interval.tick().await;
            let instances_snapshot: Vec<(String, u32, bool, bool, i64)> = state
                .instances
                .read()
                .values()
                .map(|i| (i.account_id.clone(), i.pid, i.hidden, i.minimized, i.started_at))
                .collect();

            let live_pids: Vec<u32> = instances_snapshot.iter().map(|(_, p, _, _, _)| *p).collect();
            sysstats::prune_cpu_jobs(&live_pids);
            sysstats::prune_working_set_cache(&live_pids);
            last_active_ts.retain(|p, _| live_pids.contains(p));
            prev_minimized.retain(|p, _| live_pids.contains(p));
            headless_settled.retain(|p| live_pids.contains(p));

            if instances_snapshot.is_empty() {
                continue;
            }

            let settings = state.settings.read().clone();
            if !settings.headless_mode {
                headless_settled.clear();
            }
            let fg_pid = if state.helper.is_ready() {
                state.helper.fgpid().await.unwrap_or(0)
            } else {
                0
            };

            let shared_mask =
                sysstats::compute_background_affinity_mask(cores, settings.cpu_affinity_reserve_cores);
            let bg_mask = if settings.prefer_e_cores_bg {
                sysstats::e_core_affinity_mask().or(shared_mask)
            } else {
                shared_mask
            };
            let visible_count = instances_snapshot
                .iter()
                .filter(|(_, _, hidden, minimized, _)| !*hidden && !*minimized)
                .count();
            let bg_count = instances_snapshot
                .iter()
                .filter(|(_, pid, hidden, _, _)| !(fg_pid != 0 && fg_pid == *pid && !*hidden))
                .count();

            let now = chrono::Utc::now().timestamp();
            let auto_min_sec = if settings.auto_minimize_bg_sec >= 30 {
                settings.auto_minimize_bg_sec.clamp(30, 300) as i64
            } else {
                0
            };

            let mut metrics_changed = false;
            let mut structural_changed = false;
            for (aid, pid, hidden, minimized, started_at) in instances_snapshot {
                let is_fg = fg_pid != 0 && fg_pid == pid && !hidden;
                let uptime = (now - started_at).max(0);
                let was_min = prev_minimized.insert(pid, minimized).unwrap_or(false);
                if is_fg || (was_min && !minimized) {
                    last_active_ts.insert(pid, now);
                } else {
                    last_active_ts.entry(pid).or_insert(now);
                }

                let sched = plan_instance_scheduling(
                    &settings,
                    is_fg,
                    hidden,
                    minimized,
                    uptime,
                    visible_count,
                    bg_count,
                    e_core_count,
                    full_mask,
                    shared_mask,
                    bg_mask,
                );

                let _ = sysstats::set_process_priority(pid, sched.os_priority);
                let _ = sysstats::set_process_efficiency_mode(pid, sched.eco_qos);
                if let Some(mask) = sched.affinity_mask {
                    let _ = sysstats::set_process_affinity(pid, mask);
                }

                let keep_ram_lock = settings.ram_lock_enabled || settings.headless_mode;
                if (is_fg || (settings.equal_tab_mode && !hidden && !minimized)) && !keep_ram_lock {
                    let _ = sysstats::clear_working_set_cap(pid);
                }

                if let Err(err) = sysstats::apply_process_cpu_cap(pid, sched.cpu_cap_percent) {
                    state.push_log("SYSTEM", "warn", err, format!("pid={pid}"));
                }

                // Headless 2.0: after 45s boot grace, shrink to 240x160 + minimize.
                // On initial settle, minimize even if Windows auto-focused the newly spawned window;
                // once settled, respect user focus (!is_fg) if they manually restore a tab to inspect it.
                let first_headless_settle = !headless_settled.contains(&pid);
                if settings.headless_mode
                    && (first_headless_settle || !is_fg)
                    && !hidden
                    && !minimized
                    && uptime >= RAM_LOCK_BOOT_GRACE_SEC
                    && state.helper.is_ready()
                {
                    let _ = state
                        .helper
                        .window_action(pid, "small", Some(240), Some(160))
                        .await;
                    if state
                        .helper
                        .window_action(pid, "min", None, None)
                        .await
                        .unwrap_or(false)
                    {
                        if let Some(inst) = state.instances.write().get_mut(&aid) {
                            inst.minimized = true;
                            inst.hidden = false;
                            inst.is_foreground = false;
                        }
                        prev_minimized.insert(pid, true);
                        headless_settled.insert(pid);
                        structural_changed = true;
                    }
                } else if auto_min_sec > 0
                    && !is_fg
                    && !hidden
                    && !minimized
                    && uptime >= RAM_LOCK_BOOT_GRACE_SEC
                    && state.helper.is_ready()
                {
                    // Background GPU Saver: auto-minimize idle unfocused windows after autoMinimizeBgSec
                    let idle = now - last_active_ts.get(&pid).copied().unwrap_or(now);
                    if idle >= auto_min_sec
                        && state
                            .helper
                            .window_action(pid, "min", None, None)
                            .await
                            .unwrap_or(false)
                    {
                        if let Some(inst) = state.instances.write().get_mut(&aid) {
                            inst.minimized = true;
                        }
                        prev_minimized.insert(pid, true);
                        structural_changed = true;
                    }
                }

                if let Some(inst) = state.instances.write().get_mut(&aid) {
                    if inst.is_foreground != is_fg || inst.cpu_priority != sched.display_label {
                        inst.is_foreground = is_fg;
                        inst.cpu_priority = sched.display_label.to_string();
                        metrics_changed = true;
                    }
                }
            }

            if structural_changed {
                state.emit_instances();
            } else if metrics_changed {
                state.emit_instance_metrics();
            }
        }
    });
}

pub async fn set_anti_overload_mode(
    state: &Arc<AppState>,
    enabled: bool,
) -> Result<AppSettings, String> {
    let custom_path = state.settings.read().custom_install_path.clone();
    let existing_fflags = mixer::read_fflags_map(&custom_path);
    let farm_fps;
    let target_ram_mb;
    let restored_fflags;
    let next_settings = {
        let mut s = state.settings.write();
        farm_fps = s.farm_fps_cap.clamp(8, 120);
        target_ram_mb = s.eco_target_ram_mb.clamp(120, 1024);

        if enabled {
            if s.perf_mode_snapshot.is_none() {
                s.perf_mode_snapshot = Some(capture_perf_snapshot(&s, &existing_fflags));
            }
            s.anti_overload_mode = true;
            s.equal_tab_mode = false;
            s.graphics_auto = false;
            s.graphics_level = 1;
            s.fps_unlimited = false;
            s.fps_cap = farm_fps;
            s.fps_lock_guard = true;
            s.master_volume = 0;
            s.adaptive_cpu = true;
            s.efficiency_mode = true;
            s.auto_ram_trim = true;
            s.background_cpu_mode = "efficiency".to_string();
            s.cpu_affinity_reserve_cores = true;
            restored_fflags = None;
        } else {
            let snap = s.perf_mode_snapshot.take();
            let mut fflags = existing_fflags.clone();
            restore_perf_snapshot(&mut s, &mut fflags, snap);
            s.anti_overload_mode = false;
            restored_fflags = Some(fflags);
        }
        storage::save_settings(&s)?;
        s.clone()
    };

    if enabled {
        // Apply verified-allowed Roblox 0.751 GPU-saving FFlags + Graphics=1 + Farm FPS Cap
        let mut flags = existing_fflags;
        flags.insert("DFIntDebugFRMQualityLevelOverride".into(), Value::from(1));
        flags.insert("DFFlagTextureQualityOverrideEnabled".into(), Value::from(true));
        flags.insert("DFIntTextureQualityOverride".into(), Value::from(0));
        flags.insert("FIntDebugForceMSAASamples".into(), Value::from(0));
        flags.insert("FIntFRMMaxGrassDistance".into(), Value::from(0));
        flags.insert("FIntFRMMinGrassDistance".into(), Value::from(0));
        flags.insert("DFIntCSGLevelOfDetailSwitchingDistance".into(), Value::from(0));
        flags.insert("FFlagDebugSkyGray".into(), Value::from(true));
        flags.insert("DFFlagDisableDPIScale".into(), Value::from(true));
        flags.insert("FFlagDebugGraphicsPreferD3D11".into(), Value::from(true));
        flags.remove("FFlagDebugGraphicsPreferVulkan");
        let _ = mixer::write_fflags_map(&custom_path, &flags);
        let _ = mixer::apply_graphics_xml(false, 1);
        *state.last_launched_fps.lock() = Some((false, farm_fps));
        let _ = mixer::apply_fps_xml_and_fflags(false, farm_fps, &custom_path);

        if state.helper.is_ready() {
            let _ = state.helper.set_volume(0).await;
        }

        // Immediately engage guarded CPU throttling & soft working-set trim on settled background tabs
        let cores = sysstats::logical_cpu_count();
        let full_mask = sysstats::full_affinity_mask(cores);
        let e_core_count = sysstats::e_core_count();
        let shared_mask = sysstats::compute_background_affinity_mask(cores, true);
        let bg_mask = if next_settings.prefer_e_cores_bg {
            sysstats::e_core_affinity_mask().or(shared_mask)
        } else {
            shared_mask
        };
        let running: Vec<(String, u32, bool, bool, bool, i64)> = state
            .instances
            .read()
            .values()
            .map(|i| {
                (
                    i.account_id.clone(),
                    i.pid,
                    i.is_foreground,
                    i.hidden,
                    i.minimized,
                    i.started_at,
                )
            })
            .collect();
        let now = chrono::Utc::now().timestamp();
        let visible_count = running
            .iter()
            .filter(|(_, _, _, hidden, minimized, _)| !*hidden && !*minimized)
            .count();
        let bg_count = running
            .iter()
            .filter(|(_, _, is_fg, _, _, _)| !*is_fg)
            .count();
        let mut trimmed = 0usize;
        for (aid, pid, is_fg, hidden, minimized, started_at) in running {
            if !is_fg {
                let uptime = (now - started_at).max(0);
                let sched = plan_instance_scheduling(
                    &next_settings,
                    false,
                    hidden,
                    minimized,
                    uptime,
                    visible_count,
                    bg_count,
                    e_core_count,
                    full_mask,
                    shared_mask,
                    bg_mask,
                );
                let _ = sysstats::set_process_priority(pid, sched.os_priority);
                let _ = sysstats::set_process_efficiency_mode(pid, sched.eco_qos);
                if let Some(mask) = sched.affinity_mask {
                    let _ = sysstats::set_process_affinity(pid, mask);
                }
                if uptime >= RAM_LOCK_BOOT_GRACE_SEC
                    && sysstats::trim_and_cap_working_set(pid, Some(target_ram_mb))
                {
                    trimmed += 1;
                }
                if let Some(inst) = state.instances.write().get_mut(&aid) {
                    inst.cpu_priority = sched.display_label.to_string();
                }
            }
        }
        state.emit_instance_metrics();
        state.push_log(
            "SYSTEM",
            "info",
            format!("Efficiency & Anti-Overload ENABLED (FPS={farm_fps}, EcoQoS=ON, SoftRAM={target_ram_mb}MB, trimmed={trimmed})"),
            "",
        );
    } else {
        let cores = sysstats::logical_cpu_count();
        let full_mask = sysstats::full_affinity_mask(cores);
        let running: Vec<(String, u32, bool, bool)> = state
            .instances
            .read()
            .values()
            .map(|i| (i.account_id.clone(), i.pid, i.is_foreground, i.hidden))
            .collect();
        let mut unhidden_any = false;
        for (aid, pid, is_fg, was_hidden) in running {
            if was_hidden && !next_settings.headless_mode && state.helper.is_ready() {
                if state
                    .helper
                    .window_action(pid, "unhide", None, None)
                    .await
                    .unwrap_or(false)
                {
                    unhidden_any = true;
                }
            }
            let target_prio = if is_fg {
                "normal"
            } else {
                next_settings.background_cpu_mode.as_str()
            };
            let _ = sysstats::set_process_efficiency_mode(pid, false);
            let _ = sysstats::set_process_priority(pid, target_prio);
            let _ = sysstats::set_process_affinity(pid, full_mask);
            if !next_settings.ram_lock_enabled {
                let _ = sysstats::clear_working_set_cap(pid);
            }
            if let Some(inst) = state.instances.write().get_mut(&aid) {
                inst.cpu_priority = target_prio.to_string();
                if was_hidden && !next_settings.headless_mode {
                    inst.hidden = false;
                    inst.minimized = true;
                }
            }
        }
        if next_settings.ram_lock_enabled {
            let _ = apply_ram_caps_now(state);
        }
        if unhidden_any {
            state.emit_instances();
        } else {
            state.emit_instance_metrics();
        }
        if let Some(fflags) = restored_fflags {
            let _ = mixer::write_fflags_map(&custom_path, &fflags);
        }
        let _ = mixer::apply_graphics_xml(next_settings.graphics_auto, next_settings.graphics_level);
        *state.last_launched_fps.lock() =
            Some((next_settings.fps_unlimited, next_settings.fps_cap));
        let _ = mixer::apply_fps_xml_and_fflags(
            next_settings.fps_unlimited,
            next_settings.fps_cap,
            &custom_path,
        );
        if state.helper.is_ready() {
            let _ = state.helper.set_volume(next_settings.master_volume).await;
        }
        state.push_log(
            "SYSTEM",
            "info",
            format!(
                "Anti-Overload Mode disabled (restored FPS={}, Graphics={})",
                next_settings.fps_cap,
                if next_settings.graphics_auto {
                    "Auto".to_string()
                } else {
                    next_settings.graphics_level.to_string()
                }
            ),
            "",
        );
    }

    Ok(next_settings)
}

pub async fn set_headless_mode(
    state: &Arc<AppState>,
    enabled: bool,
) -> Result<AppSettings, String> {
    let custom_path = state.settings.read().custom_install_path.clone();
    let existing_fflags = mixer::read_fflags_map(&custom_path);
    let restored_fflags;
    let next_settings = {
        let mut s = state.settings.write();

        if enabled {
            if s.perf_mode_snapshot.is_none() {
                s.perf_mode_snapshot = Some(capture_perf_snapshot(&s, &existing_fflags));
            }
            s.headless_mode = true;
            s.equal_tab_mode = false;
            s.anti_overload_mode = true;
            s.efficiency_mode = true;
            s.adaptive_cpu = true;
            s.background_cpu_mode = "efficiency".to_string();
            s.cpu_affinity_reserve_cores = true;
            s.auto_ram_trim = true;
            s.default_window_mode = "min".to_string();
            s.eco_target_ram_mb = 160;
            s.eco_ram_trim_sec = 30;
            s.farm_fps_cap = 12;
            s.fps_unlimited = false;
            s.fps_cap = 12;
            s.fps_lock_guard = true;
            s.graphics_auto = false;
            s.graphics_level = 1;
            s.master_volume = 0;
            restored_fflags = None;
        } else {
            let snap = s.perf_mode_snapshot.take();
            let mut fflags = existing_fflags.clone();
            restore_perf_snapshot(&mut s, &mut fflags, snap);
            restored_fflags = Some(fflags);
        }
        storage::save_settings(&s)?;
        s.clone()
    };

    if enabled {
        let mut flags = existing_fflags;
        flags.insert("DFIntDebugFRMQualityLevelOverride".into(), Value::from(1));
        flags.insert("DFFlagTextureQualityOverrideEnabled".into(), Value::from(true));
        flags.insert("DFIntTextureQualityOverride".into(), Value::from(0));
        flags.insert("FIntDebugForceMSAASamples".into(), Value::from(0));
        flags.insert("FIntFRMMaxGrassDistance".into(), Value::from(0));
        flags.insert("FIntFRMMinGrassDistance".into(), Value::from(0));
        flags.insert("DFIntCSGLevelOfDetailSwitchingDistance".into(), Value::from(0));
        flags.insert("FFlagDebugSkyGray".into(), Value::from(true));
        flags.insert("DFFlagDisableDPIScale".into(), Value::from(true));
        flags.insert("FFlagDebugGraphicsPreferD3D11".into(), Value::from(true));
        flags.remove("FFlagDebugGraphicsPreferVulkan");
        // Never set DFFlagDebugPauseVoxelizer — it stalls Blox Fruits map streaming
        flags.remove("DFFlagDebugPauseVoxelizer");
        flags.insert("FFlagRenderNoLowVRAMWarning".into(), Value::from(true));
        let _ = mixer::write_fflags_map(&custom_path, &flags);
        let _ = mixer::apply_graphics_xml(false, 1);
        *state.last_launched_fps.lock() = Some((false, 12));
        let _ = mixer::apply_fps_xml_and_fflags(false, 12, &custom_path);

        if state.helper.is_ready() {
            let _ = state.helper.set_volume(0).await;
        }

        let cores = sysstats::logical_cpu_count();
        let full_mask = sysstats::full_affinity_mask(cores);
        let e_core_count = sysstats::e_core_count();
        let shared_mask = sysstats::compute_background_affinity_mask(cores, true);
        let bg_mask = if next_settings.prefer_e_cores_bg {
            sysstats::e_core_affinity_mask().or(shared_mask)
        } else {
            shared_mask
        };
        let running: Vec<(String, u32, i64)> = state
            .instances
            .read()
            .values()
            .map(|i| (i.account_id.clone(), i.pid, i.started_at))
            .collect();
        let now = chrono::Utc::now().timestamp();
        let bg_count = running.len();

        let mut minimized_count = 0usize;
        for (aid, pid, started_at) in running {
            let uptime = (now - started_at).max(0);
            if state.helper.is_ready() {
                let _ = state
                    .helper
                    .window_action(pid, "small", Some(240), Some(160))
                    .await;
                if state
                    .helper
                    .window_action(pid, "min", None, None)
                    .await
                    .unwrap_or(false)
                {
                    minimized_count += 1;
                }
            }
            let sched = plan_instance_scheduling(
                &next_settings,
                false,
                false,
                true,
                uptime,
                0,
                bg_count,
                e_core_count,
                full_mask,
                shared_mask,
                bg_mask,
            );
            let _ = sysstats::set_process_priority(pid, sched.os_priority);
            let _ = sysstats::set_process_efficiency_mode(pid, sched.eco_qos);
            if let Some(mask) = sched.affinity_mask {
                let _ = sysstats::set_process_affinity(pid, mask);
            }
            if uptime >= RAM_LOCK_BOOT_GRACE_SEC {
                let _ = sysstats::trim_and_cap_working_set(pid, Some(160));
            }
            if let Some(inst) = state.instances.write().get_mut(&aid) {
                inst.hidden = false;
                inst.minimized = true;
                inst.is_foreground = false;
                inst.cpu_priority = sched.display_label.to_string();
            }
        }
        state.emit_instances();
        state.push_log(
            "SYSTEM",
            "info",
            format!(
                "Headless 2.0 ENABLED (FPS=12, SoftRAM=160MB/30s, minimized={minimized_count})"
            ),
            "",
        );
    } else {
        let cores = sysstats::logical_cpu_count();
        let full_mask = sysstats::full_affinity_mask(cores);
        let running: Vec<(String, u32, bool, bool)> = state
            .instances
            .read()
            .values()
            .map(|i| (i.account_id.clone(), i.pid, i.hidden, i.is_foreground))
            .collect();
        let mut unhidden = 0usize;
        for (aid, pid, was_hidden, is_fg) in running {
            if was_hidden && state.helper.is_ready() {
                if state
                    .helper
                    .window_action(pid, "unhide", None, None)
                    .await
                    .unwrap_or(false)
                {
                    unhidden += 1;
                }
            }
            let target_prio = if is_fg {
                "normal"
            } else {
                next_settings.background_cpu_mode.as_str()
            };
            let _ = sysstats::set_process_efficiency_mode(pid, next_settings.efficiency_mode && !is_fg);
            let _ = sysstats::set_process_priority(pid, target_prio);
            if is_fg || !next_settings.cpu_affinity_reserve_cores {
                let _ = sysstats::set_process_affinity(pid, full_mask);
            }
            if !next_settings.ram_lock_enabled {
                let _ = sysstats::clear_working_set_cap(pid);
            } else {
                let _ = sysstats::enforce_working_set_hard_lock(
                    pid,
                    next_settings.ram_lock_mb.clamp(200, 400),
                );
            }
            if let Some(inst) = state.instances.write().get_mut(&aid) {
                inst.hidden = false;
                inst.cpu_priority = target_prio.to_string();
            }
        }
        state.emit_instances();
        if let Some(fflags) = restored_fflags {
            let _ = mixer::write_fflags_map(&custom_path, &fflags);
        }
        let _ = mixer::apply_graphics_xml(next_settings.graphics_auto, next_settings.graphics_level);
        *state.last_launched_fps.lock() =
            Some((next_settings.fps_unlimited, next_settings.fps_cap));
        let _ = mixer::apply_fps_xml_and_fflags(
            next_settings.fps_unlimited,
            next_settings.fps_cap,
            &custom_path,
        );
        if state.helper.is_ready() {
            let _ = state.helper.set_volume(next_settings.master_volume).await;
        }
        state.push_log(
            "SYSTEM",
            "info",
            format!(
                "Headless Mode disabled (unhidden={unhidden}, restored FPS={}, Graphics={})",
                next_settings.fps_cap,
                if next_settings.graphics_auto {
                    "Auto".to_string()
                } else {
                    next_settings.graphics_level.to_string()
                }
            ),
            "",
        );
    }

    Ok(next_settings)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_effective_ram_cap_precedence_and_clamps() {
        let mut s = AppSettings::default();
        s.anti_overload_mode = false;
        s.efficiency_mode = false;
        s.headless_mode = false;
        s.ram_lock_enabled = false;
        assert_eq!(effective_ram_cap_mb(&s, None, true, 60), None);
        assert_eq!(effective_ram_cap_mb(&s, None, false, 60), None);

        // EcoQoS only caps background tabs after 45s boot grace when equal_tab_mode is OFF
        s.equal_tab_mode = false;
        s.efficiency_mode = true;
        s.eco_target_ram_mb = 185;
        assert_eq!(effective_ram_cap_mb(&s, None, true, 60), None);
        assert_eq!(effective_ram_cap_mb(&s, None, false, 10), None);
        assert_eq!(effective_ram_cap_mb(&s, None, false, 60), Some(185));
        // EcoQoS enforces 120 MB safe floor
        s.eco_target_ram_mb = 80;
        assert_eq!(effective_ram_cap_mb(&s, None, false, 60), Some(120));
        s.eco_target_ram_mb = 185;

        // When equal_tab_mode is ON (and RAM lock / Anti-Overload OFF), BG is not asymmetrically trimmed
        s.equal_tab_mode = true;
        assert_eq!(effective_ram_cap_mb(&s, None, false, 60), None);
        s.equal_tab_mode = false;

        // Per-account limit on BG overrides EcoQoS after boot grace
        assert_eq!(effective_ram_cap_mb(&s, Some(150), false, 60), Some(150));

        // RAM Lock: 400 MB during first 45s boot, then clamped 200..=400 on BOTH FG and BG
        s.ram_lock_enabled = true;
        s.ram_lock_mb = 120; // below 200 -> clamped to 200 in steady state
        assert_eq!(effective_ram_cap_mb(&s, None, true, 10), Some(400));
        assert_eq!(effective_ram_cap_mb(&s, None, false, 44), Some(400));
        assert_eq!(effective_ram_cap_mb(&s, None, true, 45), Some(200));
        assert_eq!(effective_ram_cap_mb(&s, None, false, 60), Some(200));

        s.ram_lock_mb = 999; // above 400 -> clamped to 400
        assert_eq!(effective_ram_cap_mb(&s, None, true, 60), Some(400));
        // Tighter per-account limit respected under RAM lock after boot grace
        assert_eq!(effective_ram_cap_mb(&s, Some(250), true, 60), Some(250));

        // Headless 2.0: Boot grace FIRST (400 MB safe boot roof during <45s to avoid 2GB boot spikes),
        // then eco_target_ram_mb clamped to 120..=400 MB
        s.headless_mode = true;
        s.eco_target_ram_mb = 80;
        assert_eq!(effective_ram_cap_mb(&s, Some(250), true, 10), Some(400));
        assert_eq!(effective_ram_cap_mb(&s, None, false, 60), Some(120));
    }

    #[test]
    fn headless_2_0_respects_boot_grace_and_safe_ram_floor() {
        let mut s = AppSettings::default();
        s.headless_mode = true;
        s.eco_target_ram_mb = 160;
        s.ram_lock_enabled = true;

        // Booting tabs get the safe 400 MB boot roof (never choked at 80-160 MB, never allowed to spike to 2.6 GB)
        assert_eq!(effective_ram_cap_mb(&s, None, false, 0), Some(400));
        assert_eq!(effective_ram_cap_mb(&s, None, false, 44), Some(400));
        // After 45s boot grace, applies Headless 2.0 soft 160 MB target
        assert_eq!(effective_ram_cap_mb(&s, None, false, 50), Some(160));
        // Values below 120 MB are clamped to the safe 120 MB floor
        s.eco_target_ram_mb = 60;
        assert_eq!(effective_ram_cap_mb(&s, None, false, 50), Some(120));
    }

    #[test]
    fn perf_snapshot_restores_settings_and_removes_injected_fflags() {
        let mut s = AppSettings::default();
        s.fps_cap = 144;
        s.graphics_auto = false;
        s.graphics_level = 7;
        s.master_volume = 65;
        s.default_window_mode = "small".to_string();

        let mut flags = Map::new();
        flags.insert("UserCustomFlag".into(), Value::from(true));
        flags.insert("DFIntDebugFRMQualityLevelOverride".into(), Value::from(10));

        let snap = capture_perf_snapshot(&s, &flags);

        // Simulate Headless / Anti-Overload mutations
        s.headless_mode = true;
        s.anti_overload_mode = true;
        s.fps_cap = 5;
        s.graphics_level = 1;
        s.master_volume = 0;
        s.default_window_mode = "hide".to_string();
        flags.insert("FFlagDebugSkyGray".into(), Value::from(true));
        flags.insert("DFFlagDebugPauseVoxelizer".into(), Value::from(true));
        flags.insert("DFIntDebugFRMQualityLevelOverride".into(), Value::from(1));

        restore_perf_snapshot(&mut s, &mut flags, Some(snap));

        assert!(!s.headless_mode);
        assert!(!s.anti_overload_mode);
        assert_eq!(s.fps_cap, 144);
        assert_eq!(s.graphics_level, 7);
        assert_eq!(s.master_volume, 65);
        assert_eq!(s.default_window_mode, "small");
        assert_eq!(flags.get("UserCustomFlag"), Some(&Value::from(true)));
        assert_eq!(flags.get("DFIntDebugFRMQualityLevelOverride"), Some(&Value::from(10)));
        assert!(!flags.contains_key("FFlagDebugSkyGray"));
        assert!(!flags.contains_key("DFFlagDebugPauseVoxelizer"));
    }

    #[test]
    fn equal_tab_mode_schedules_all_visible_tabs_identically_without_e_core_starvation() {
        let mut s = AppSettings::default();
        s.equal_tab_mode = true;
        s.efficiency_mode = true;
        s.prefer_e_cores_bg = true;
        s.bg_cpu_cap_percent = 50;

        let full_mask = 0xFFFFusize;
        let shared_mask = Some(0xFFFCusize); // 10 P-core threads + 4 E-cores (Core 0/1 reserved)
        let e_core_mask = Some(0xF000usize); // 4 E-cores only

        // 5 visible tabs: FG and BG MUST receive identical priority, EcoQoS=false, shared P+E mask & equal 17% cap
        let fg = plan_instance_scheduling(&s, true, false, false, 60, 5, 4, 4, full_mask, shared_mask, e_core_mask);
        let bg = plan_instance_scheduling(&s, false, false, false, 60, 5, 4, 4, full_mask, shared_mask, e_core_mask);
        assert_eq!(fg, bg);
        assert_eq!(fg.os_priority, "below_normal");
        assert_eq!(fg.display_label, "balanced");
        assert!(!fg.eco_qos);
        assert_eq!(fg.affinity_mask, shared_mask);
        assert_eq!(fg.cpu_cap_percent, 17);

        // Low-concurrency minimized tab STILL drops to EcoQoS + E-cores + bgCpuCapPercent
        let min_tab = plan_instance_scheduling(&s, false, false, true, 60, 4, 2, 4, full_mask, shared_mask, e_core_mask);
        assert_eq!(min_tab.os_priority, "efficiency");
        assert!(min_tab.eco_qos);
        assert_eq!(min_tab.affinity_mask, e_core_mask);
        assert_eq!(min_tab.cpu_cap_percent, 50);

        // Classic asymmetric mode when equal_tab_mode is OFF (low bg_count <= 4 fits on 4 E-cores)
        s.equal_tab_mode = false;
        let fg_classic = plan_instance_scheduling(&s, true, false, false, 60, 5, 4, 4, full_mask, shared_mask, e_core_mask);
        let bg_classic = plan_instance_scheduling(&s, false, false, false, 60, 5, 4, 4, full_mask, shared_mask, e_core_mask);
        assert_eq!(fg_classic.os_priority, "normal");
        assert!(!fg_classic.eco_qos);
        assert_eq!(fg_classic.cpu_cap_percent, 0);
        assert_eq!(bg_classic.os_priority, "efficiency");
        assert!(bg_classic.eco_qos);
        assert_eq!(bg_classic.affinity_mask, e_core_mask);
        assert_eq!(bg_classic.cpu_cap_percent, 50);

        // Equal cap helper edge cases (85 / count clamped to 8..=60)
        assert_eq!(compute_equal_tab_cpu_cap(1, 50), 0);
        assert_eq!(compute_equal_tab_cpu_cap(5, 0), 0);
        assert_eq!(compute_equal_tab_cpu_cap(4, 50), 21);
        assert_eq!(compute_equal_tab_cpu_cap(5, 50), 17);
        assert_eq!(compute_equal_tab_cpu_cap(5, 15), 15);
        assert_eq!(compute_equal_tab_cpu_cap(8, 50), 10);
        assert_eq!(compute_equal_tab_cpu_cap(12, 50), 8);
        assert_eq!(compute_equal_tab_cpu_cap(13, 50), 8);
    }

    #[test]
    fn thirteen_tab_scheduling_prevents_ecore_starvation_and_idle_priority() {
        let mut s = AppSettings::default();
        s.equal_tab_mode = false;
        s.efficiency_mode = true;
        s.prefer_e_cores_bg = true;
        s.bg_cpu_cap_percent = 15;

        let full_mask = 0xFFFFusize;
        let shared_mask = Some(0xFFFCusize);
        let e_core_mask = Some(0xF000usize);

        // 13 tabs (bg_count=12 on 4 E-cores): MUST NOT pin to E-cores or apply IDLE/EcoQoS
        let bg_visible = plan_instance_scheduling(&s, false, false, false, 60, 13, 12, 4, full_mask, shared_mask, e_core_mask);
        assert_eq!(bg_visible.affinity_mask, shared_mask);
        assert_eq!(bg_visible.os_priority, "below_normal");
        assert_eq!(bg_visible.display_label, "balanced");
        assert!(!bg_visible.eco_qos);
        assert_eq!(bg_visible.cpu_cap_percent, 8);

        // Minimized Headless 2.0 tab under 13-tab load gets the exact same RakNet protection
        s.headless_mode = true;
        let bg_headless = plan_instance_scheduling(&s, false, false, true, 60, 0, 12, 4, full_mask, shared_mask, e_core_mask);
        assert_eq!(bg_headless.affinity_mask, shared_mask);
        assert_eq!(bg_headless.os_priority, "below_normal");
        assert_eq!(bg_headless.display_label, "balanced");
        assert!(!bg_headless.eco_qos);
        assert_eq!(bg_headless.cpu_cap_percent, 8);

        // E-core overflow guard triggers as soon as bg_count > e_core_count.max(2) (5 > 4)
        let overflow_5 = plan_instance_scheduling(&s, false, false, false, 60, 6, 5, 4, full_mask, shared_mask, e_core_mask);
        assert_eq!(overflow_5.affinity_mask, shared_mask);
    }

    #[test]
    fn booting_tab_gets_full_priority_and_no_throttling_during_grace_window() {
        let mut s = AppSettings::default();
        s.headless_mode = true;
        s.efficiency_mode = true;
        s.anti_overload_mode = true;
        s.prefer_e_cores_bg = true;
        s.bg_cpu_cap_percent = 15;

        let full_mask = 0xFFFFusize;
        let shared_mask = Some(0xFFFCusize);
        let e_core_mask = Some(0xF000usize);

        let booting = plan_instance_scheduling(&s, false, false, true, 10, 0, 12, 4, full_mask, shared_mask, e_core_mask);
        assert_eq!(booting.os_priority, "normal");
        assert_eq!(booting.display_label, "normal");
        assert!(!booting.eco_qos);
        assert_eq!(booting.affinity_mask, Some(full_mask));
        assert_eq!(booting.cpu_cap_percent, 0);
    }
}
