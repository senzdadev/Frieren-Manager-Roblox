use std::sync::Arc;
use std::time::Duration;

use serde_json::{Map, Value};

use crate::mixer;
use crate::state::{AppSettings, AppState};
use crate::storage;
use crate::sysstats;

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

        loop {
            interval.tick().await;
            let instances_snapshot: Vec<(String, u32, bool)> = state
                .instances
                .read()
                .values()
                .map(|i| (i.account_id.clone(), i.pid, i.hidden))
                .collect();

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
            let bg_mask =
                sysstats::compute_background_affinity_mask(cores, settings.cpu_affinity_reserve_cores);

            let mut changed = false;
            for (aid, pid, hidden) in instances_snapshot {
                let is_fg = fg_pid != 0 && fg_pid == pid && !hidden;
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

                if let Some(inst) = state.instances.write().get_mut(&aid) {
                    if inst.is_foreground != is_fg || inst.cpu_priority != desired_prio {
                        inst.is_foreground = is_fg;
                        inst.cpu_priority = desired_prio.to_string();
                        changed = true;
                    }
                }
            }

            if changed {
                state.emit_instances();
            }
        }
    });
}

pub async fn set_anti_overload_mode(
    state: &Arc<AppState>,
    enabled: bool,
) -> Result<AppSettings, String> {
    let custom_path;
    let farm_fps;
    let target_ram_mb;
    let next_settings = {
        let mut s = state.settings.write();
        s.anti_overload_mode = enabled;
        custom_path = s.custom_install_path.clone();
        farm_fps = s.farm_fps_cap.clamp(5, 120);
        target_ram_mb = s.eco_target_ram_mb.clamp(40, 1024);

        if enabled {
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
        } else {
            s.efficiency_mode = false;
            s.background_cpu_mode = "below_normal".to_string();
            s.fps_cap = 60;
        }
        storage::save_settings(&s)?;
        s.clone()
    };

    if enabled {
        // Apply ultra-light GPU/VRAM FFlags + Graphics=1 + Farm FPS Cap
        let mut flags: Map<String, Value> = mixer::read_fflags_map(&custom_path);
        flags.insert("FFlagDisablePostFx".into(), Value::from(true));
        flags.insert("FIntRenderShadowIntensity".into(), Value::from(0));
        flags.insert("DFFlagTextureQualityOverrideEnabled".into(), Value::from(true));
        flags.insert("DFIntTextureQualityOverride".into(), Value::from(0));
        flags.insert("FIntDebugForceMSAASamples".into(), Value::from(0));
        flags.insert("FFlagDebugSkyGray".into(), Value::from(true));
        flags.insert("FFlagDebugDisableTelemetryEphemeralCounter".into(), Value::from(true));
        flags.insert("FFlagDebugDisableTelemetryPoint".into(), Value::from(true));
        flags.insert("DFIntTaskSchedulerTargetFps".into(), Value::from(farm_fps));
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
        state.emit_instances();
        state.push_log(
            "SYSTEM",
            "info",
            format!("Efficiency & Anti-Overload ENABLED (FPS={farm_fps}, EcoQoS=ON, SoftRAM={target_ram_mb}MB, trimmed={trimmed})"),
            "",
        );
    } else {
        let cores = sysstats::logical_cpu_count();
        let full_mask = sysstats::full_affinity_mask(cores);
        let running: Vec<(String, u32, bool)> = state
            .instances
            .read()
            .values()
            .map(|i| (i.account_id.clone(), i.pid, i.is_foreground))
            .collect();
        for (aid, pid, is_fg) in running {
            let target_prio = if is_fg { "normal" } else { "below_normal" };
            let _ = sysstats::set_process_efficiency_mode(pid, false);
            let _ = sysstats::set_process_priority(pid, target_prio);
            let _ = sysstats::set_process_affinity(pid, full_mask);
            let _ = sysstats::clear_working_set_cap(pid);
            if let Some(inst) = state.instances.write().get_mut(&aid) {
                inst.cpu_priority = target_prio.to_string();
            }
        }
        state.emit_instances();
        let _ = mixer::apply_fps_xml_and_fflags(false, 60, &custom_path);
        state.push_log("SYSTEM", "info", "Anti-Overload Mode disabled (restored 60 FPS / normal power)", "");
    }

    Ok(next_settings)
}

pub async fn set_headless_mode(
    state: &Arc<AppState>,
    enabled: bool,
) -> Result<AppSettings, String> {
    let custom_path;
    let next_settings = {
        let mut s = state.settings.write();
        s.headless_mode = enabled;
        custom_path = s.custom_install_path.clone();

        if enabled {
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
        } else {
            s.default_window_mode = "normal".to_string();
            s.eco_target_ram_mb = 185;
            s.eco_ram_trim_sec = 20;
        }
        storage::save_settings(&s)?;
        s.clone()
    };

    if enabled {
        let mut flags: Map<String, Value> = mixer::read_fflags_map(&custom_path);
        flags.insert("FFlagDisablePostFx".into(), Value::from(true));
        flags.insert("FIntRenderShadowIntensity".into(), Value::from(0));
        flags.insert("DFFlagTextureQualityOverrideEnabled".into(), Value::from(true));
        flags.insert("DFIntTextureQualityOverride".into(), Value::from(0));
        flags.insert("FIntDebugForceMSAASamples".into(), Value::from(0));
        flags.insert("FFlagDebugSkyGray".into(), Value::from(true));
        flags.insert("DFFlagDebugPauseVoxelizer".into(), Value::from(true));
        flags.insert("FFlagRenderNoLowVRAMWarning".into(), Value::from(true));
        flags.insert("FFlagDebugDisableTelemetryEphemeralCounter".into(), Value::from(true));
        flags.insert("FFlagDebugDisableTelemetryPoint".into(), Value::from(true));
        flags.insert("DFIntTaskSchedulerTargetFps".into(), Value::from(5));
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
        let running: Vec<(String, u32, bool)> = state
            .instances
            .read()
            .values()
            .map(|i| (i.account_id.clone(), i.pid, i.hidden))
            .collect();
        let mut unhidden = 0usize;
        for (aid, pid, was_hidden) in running {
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
            }
        }
        state.emit_instances();
        state.push_log(
            "SYSTEM",
            "info",
            format!("Headless Mode disabled (unhidden={unhidden}, restored 185MB/20s)"),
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
}
