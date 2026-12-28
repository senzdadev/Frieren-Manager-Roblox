use std::collections::HashMap;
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
        settings.eco_target_ram_mb = snap.eco_target_ram_mb.clamp(40, 1024);
        settings.eco_ram_trim_sec = snap.eco_ram_trim_sec.clamp(3, 300);
        settings.auto_ram_trim = snap.auto_ram_trim;
        settings.background_cpu_mode = snap.background_cpu_mode;
        settings.cpu_affinity_reserve_cores = snap.cpu_affinity_reserve_cores;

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

pub const RAM_LOCK_BOOT_GRACE_SEC: i64 = 35;
pub const RAM_LOCK_MAX_MB: u32 = 400;

/// Pure RAM ceiling precedence helper:
/// 1. Headless Mode -> ecoTargetRamMb (40..=400 MB) on all tabs
/// 2. Hard RAM Lock -> 2-stage ceiling on ALL tabs including FG:
///    - First 35s boot/map-load window: locked at 400 MB max (prevents 1GB+ spikes & avoids load thrashing)
///    - Steady in-game (>=35s): locked strictly at ramLockMb (200..=400 MB, or tighter per-account limit)
/// 3. Per-account limit on background tabs (80..=400 MB)
/// 4. EcoQoS / Anti-Overload on background tabs -> ecoTargetRamMb (40..=400 MB)
pub fn effective_ram_cap_mb(
    settings: &AppSettings,
    per_account_limit: Option<u32>,
    is_fg: bool,
    uptime_sec: i64,
) -> Option<u32> {
    if settings.headless_mode {
        return Some(settings.eco_target_ram_mb.clamp(40, RAM_LOCK_MAX_MB));
    }
    if settings.ram_lock_enabled {
        let steady = settings.ram_lock_mb.clamp(200, RAM_LOCK_MAX_MB);
        if uptime_sec >= 0 && uptime_sec < RAM_LOCK_BOOT_GRACE_SEC {
            return Some(RAM_LOCK_MAX_MB);
        }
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
        if settings.anti_overload_mode || settings.efficiency_mode {
            return Some(settings.eco_target_ram_mb.clamp(40, RAM_LOCK_MAX_MB));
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

pub fn spawn_performance_governor(state: Arc<AppState>) {
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(3));
        let cores = sysstats::logical_cpu_count();
        let full_mask = sysstats::full_affinity_mask(cores);
        let mut last_active_ts: HashMap<u32, i64> = HashMap::new();
        let mut prev_minimized: HashMap<u32, bool> = HashMap::new();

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

            if instances_snapshot.is_empty() {
                continue;
            }

            let settings = state.settings.read().clone();
            let fg_pid = if state.helper.is_ready() {
                state.helper.fgpid().await.unwrap_or(0)
            } else {
                0
            };

            let bg_mode = if settings.anti_overload_mode || settings.efficiency_mode {
                "efficiency"
            } else {
                settings.background_cpu_mode.as_str()
            };
            let bg_eco = bg_mode == "efficiency";
            let bg_mask = if settings.prefer_e_cores_bg {
                sysstats::e_core_affinity_mask().or_else(|| {
                    sysstats::compute_background_affinity_mask(
                        cores,
                        settings.cpu_affinity_reserve_cores,
                    )
                })
            } else {
                sysstats::compute_background_affinity_mask(cores, settings.cpu_affinity_reserve_cores)
            };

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

                let desired_prio = if !settings.adaptive_cpu && !settings.anti_overload_mode && !settings.efficiency_mode {
                    "normal"
                } else if is_fg {
                    "normal"
                } else {
                    bg_mode
                };

                let keep_ram_lock = settings.ram_lock_enabled || settings.headless_mode;
                if settings.adaptive_cpu || settings.anti_overload_mode || settings.efficiency_mode {
                    let _ = sysstats::set_process_priority(pid, desired_prio);
                    if is_fg {
                        let _ = sysstats::set_process_efficiency_mode(pid, false);
                        let _ = sysstats::set_process_affinity(pid, full_mask);
                        if !keep_ram_lock {
                            let _ = sysstats::clear_working_set_cap(pid);
                        }
                    } else {
                        let _ = sysstats::set_process_efficiency_mode(pid, bg_eco);
                        if let Some(mask) = bg_mask {
                            let _ = sysstats::set_process_affinity(pid, mask);
                        }
                    }
                } else {
                    let _ = sysstats::set_process_efficiency_mode(pid, false);
                    if !keep_ram_lock {
                        let _ = sysstats::clear_working_set_cap(pid);
                    }
                }

                // Per-PID Kernel Job Object CPU Hard Cap (after 35s boot grace; instant uncap on FG)
                let desired_cpu_cap = if is_fg
                    || settings.bg_cpu_cap_percent == 0
                    || uptime < RAM_LOCK_BOOT_GRACE_SEC
                {
                    0
                } else {
                    settings.bg_cpu_cap_percent.clamp(10, 80)
                };
                if let Err(err) = sysstats::apply_process_cpu_cap(pid, desired_cpu_cap) {
                    state.push_log("SYSTEM", "warn", err, format!("pid={pid}"));
                }

                // Background GPU Saver: auto-minimize idle unfocused windows after autoMinimizeBgSec
                if auto_min_sec > 0
                    && !is_fg
                    && !hidden
                    && !minimized
                    && uptime >= RAM_LOCK_BOOT_GRACE_SEC
                    && state.helper.is_ready()
                {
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
                    if inst.is_foreground != is_fg || inst.cpu_priority != desired_prio {
                        inst.is_foreground = is_fg;
                        inst.cpu_priority = desired_prio.to_string();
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
        farm_fps = s.farm_fps_cap.clamp(5, 120);
        target_ram_mb = s.eco_target_ram_mb.clamp(40, 1024);

        if enabled {
            if s.perf_mode_snapshot.is_none() {
                s.perf_mode_snapshot = Some(capture_perf_snapshot(&s, &existing_fflags));
            }
            s.anti_overload_mode = true;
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
        let _ = mixer::apply_fps_xml_and_fflags(false, farm_fps, &custom_path);

        if state.helper.is_ready() {
            let _ = state.helper.set_volume(0).await;
        }

        // Immediately engage Windows 11 Efficiency Mode (EcoQoS) & working-set trim on background tabs
        let cores = sysstats::logical_cpu_count();
        let bg_mask = sysstats::compute_background_affinity_mask(cores, true);
        let running: Vec<(String, u32, bool)> = state
            .instances
            .read()
            .values()
            .map(|i| (i.account_id.clone(), i.pid, i.is_foreground))
            .collect();
        let mut trimmed = 0usize;
        for (aid, pid, is_fg) in running {
            if !is_fg {
                let _ = sysstats::set_process_priority(pid, "efficiency");
                let _ = sysstats::set_process_efficiency_mode(pid, true);
                if let Some(mask) = bg_mask {
                    let _ = sysstats::set_process_affinity(pid, mask);
                }
                if sysstats::trim_and_cap_working_set(pid, Some(target_ram_mb)) {
                    trimmed += 1;
                }
                if let Some(inst) = state.instances.write().get_mut(&aid) {
                    inst.cpu_priority = "efficiency".to_string();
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
            s.anti_overload_mode = true;
            s.efficiency_mode = true;
            s.adaptive_cpu = true;
            s.background_cpu_mode = "efficiency".to_string();
            s.cpu_affinity_reserve_cores = true;
            s.auto_ram_trim = true;
            s.default_window_mode = "hide".to_string();
            s.eco_target_ram_mb = 80;
            s.eco_ram_trim_sec = 4;
            s.farm_fps_cap = 5;
            s.fps_unlimited = false;
            s.fps_cap = 5;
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
        flags.insert("DFFlagDebugPauseVoxelizer".into(), Value::from(true));
        flags.insert("FFlagRenderNoLowVRAMWarning".into(), Value::from(true));
        let _ = mixer::write_fflags_map(&custom_path, &flags);
        let _ = mixer::apply_graphics_xml(false, 1);
        let _ = mixer::apply_fps_xml_and_fflags(false, 5, &custom_path);

        if state.helper.is_ready() {
            let _ = state.helper.set_volume(0).await;
        }

        let cores = sysstats::logical_cpu_count();
        let bg_mask = sysstats::compute_background_affinity_mask(cores, true);
        let running: Vec<(String, u32)> = state
            .instances
            .read()
            .values()
            .map(|i| (i.account_id.clone(), i.pid))
            .collect();

        let mut hidden_count = 0usize;
        for (aid, pid) in running {
            if state.helper.is_ready() {
                if state
                    .helper
                    .window_action(pid, "hide", None, None)
                    .await
                    .unwrap_or(false)
                {
                    hidden_count += 1;
                }
            }
            let _ = sysstats::set_process_priority(pid, "efficiency");
            let _ = sysstats::set_process_efficiency_mode(pid, true);
            if let Some(mask) = bg_mask {
                let _ = sysstats::set_process_affinity(pid, mask);
            }
            let _ = sysstats::trim_and_cap_working_set(pid, Some(80));
            if let Some(inst) = state.instances.write().get_mut(&aid) {
                inst.hidden = true;
                inst.minimized = true;
                inst.is_foreground = false;
                inst.cpu_priority = "efficiency".to_string();
            }
        }
        state.emit_instances();
        state.push_log(
            "SYSTEM",
            "info",
            format!("Headless Mode (<100MB) ENABLED (FPS=5, SoftRAM=80MB/4s, hidden={hidden_count})"),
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

        // EcoQoS only caps background tabs
        s.efficiency_mode = true;
        s.eco_target_ram_mb = 185;
        assert_eq!(effective_ram_cap_mb(&s, None, true, 60), None);
        assert_eq!(effective_ram_cap_mb(&s, None, false, 60), Some(185));

        // Per-account limit on BG overrides EcoQoS
        assert_eq!(effective_ram_cap_mb(&s, Some(150), false, 60), Some(150));

        // Hard RAM Lock: 400 MB during first 35s boot, then clamped 200..=400 on BOTH FG and BG
        s.ram_lock_enabled = true;
        s.ram_lock_mb = 120; // below 200 -> clamped to 200 in steady state
        assert_eq!(effective_ram_cap_mb(&s, None, true, 10), Some(400));
        assert_eq!(effective_ram_cap_mb(&s, None, false, 34), Some(400));
        assert_eq!(effective_ram_cap_mb(&s, None, true, 35), Some(200));
        assert_eq!(effective_ram_cap_mb(&s, None, false, 60), Some(200));

        s.ram_lock_mb = 999; // above 400 -> clamped to 400
        assert_eq!(effective_ram_cap_mb(&s, None, true, 60), Some(400));
        // Tighter per-account limit respected under hard lock after boot grace
        assert_eq!(effective_ram_cap_mb(&s, Some(250), true, 60), Some(250));

        // Headless takes top precedence
        s.headless_mode = true;
        s.eco_target_ram_mb = 80;
        assert_eq!(effective_ram_cap_mb(&s, Some(250), true, 10), Some(80));
        assert_eq!(effective_ram_cap_mb(&s, None, false, 60), Some(80));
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
}
