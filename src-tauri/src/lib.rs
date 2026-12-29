pub mod auth;
pub mod commands;
pub mod crypto;
pub mod governor;
pub mod helper;
pub mod launcher;
pub mod mixer;
pub mod roblox_api;
pub mod state;
pub mod storage;
pub mod sysstats;
pub mod tracking;
pub mod watchdog;

use std::collections::HashSet;
use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::Utc;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, WindowEvent};

use crate::helper::HelperEvent;
use crate::state::{AppState, APP_VERSION};

fn setup_tray(app: &tauri::App, state: Arc<AppState>) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "show_hide", "Show / Hide Frieren Manager", true, None::<&str>)?;
    let launch_all_item = MenuItem::with_id(app, "launch_all", "Launch All Accounts", true, None::<&str>)?;
    let kill_all_item = MenuItem::with_id(app, "kill_all", "Kill All Instances", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit Frieren Manager", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[&show_item, &launch_all_item, &kill_all_item, &sep, &quit_item],
    )?;

    let mut builder = TrayIconBuilder::with_id("frieren-tray")
        .menu(&menu)
        .tooltip("Frieren Manager")
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(w) = app.get_webview_window("main") {
                    if w.is_visible().unwrap_or(false) {
                        let _ = w.hide();
                    } else {
                        let _ = w.show();
                        let _ = w.unminimize();
                        let _ = w.set_focus();
                    }
                }
            }
        })
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "show_hide" => {
                if let Some(w) = app.get_webview_window("main") {
                    if w.is_visible().unwrap_or(false) {
                        let _ = w.hide();
                    } else {
                        let _ = w.show();
                        let _ = w.unminimize();
                        let _ = w.set_focus();
                    }
                }
            }
            "launch_all" => {
                let st = Arc::clone(&state);
                tauri::async_runtime::spawn(async move {
                    if st.vault.read().locked {
                        return;
                    }
                    let ids: Vec<String> = st.accounts.read().iter().map(|a| a.id.clone()).collect();
                    let stagger = st.settings.read().launch_stagger_ms.max(500);
                    for (idx, aid) in ids.iter().enumerate() {
                        if idx > 0 {
                            tokio::time::sleep(Duration::from_millis(stagger)).await;
                        }
                        let _ = launcher::launch_account(&st, aid, None, None, None).await;
                    }
                });
            }
            "kill_all" => {
                let st = Arc::clone(&state);
                tauri::async_runtime::spawn(async move {
                    {
                        let mut instances = st.instances.write();
                        let mut stops = st.intentional_stops.lock();
                        for (aid, inst) in instances.drain() {
                            st.bump_account_generation(&aid);
                            stops.insert(aid);
                            let _ = sysstats::terminate_process(inst.pid);
                        }
                    }
                    st.emit_instances();
                    if st.helper.is_ready() {
                        if let Ok(pids) = st.helper.pids().await {
                            for pid in pids {
                                let _ = sysstats::terminate_process(pid);
                            }
                        }
                        let _ = st.helper.set_signin_lock(false).await;
                    }
                });
            }
            "quit" => {
                state.helper.shutdown_sync();
                app.exit(0);
            }
            _ => {}
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    builder.build(app)?;
    Ok(())
}

fn spawn_background_services(state: Arc<AppState>) {
    // 1. Start Native Helper daemon with supervised auto-restart on unexpected exit
    {
        let st = Arc::clone(&state);
        tauri::async_runtime::spawn(async move {
            let mut restarts = 0u32;
            loop {
                let rx_res = st.helper.start();
                let mut rx = match rx_res {
                    Ok(r) => r,
                    Err(err) => {
                        st.push_log(
                            "ERR",
                            "error",
                            format!("FrierenNative helper failed to start: {err}"),
                            "",
                        );
                        st.emit_helper_status("Native helper failed to start");
                        return;
                    }
                };

                let mut duplicate = false;
                while let Some(ev) = rx.recv().await {
                    match ev {
                        HelperEvent::Ready(mutex_held) => {
                            restarts = 0;
                            st.push_log(
                                "NATIVE",
                                "info",
                                "FrierenNative daemon ready",
                                format!("mutexHeld={mutex_held}"),
                            );
                            st.emit_helper_status("Native helper online");

                            let s = st.settings.read().clone();
                            let _ = st.helper.watch(2000).await;
                            if !s.multi_instance {
                                let _ = st.helper.set_mutex("off").await;
                            }
                            if s.anti_afk_enabled {
                                let _ = st
                                    .helper
                                    .set_anti_afk(true, s.anti_afk_interval_min, &s.anti_afk_key)
                                    .await;
                            }
                            if s.sign_in_lock && !st.instances.read().is_empty() {
                                let _ = st.helper.set_signin_lock(true).await;
                            }
                        }
                        HelperEvent::Duplicate(msg) => {
                            duplicate = true;
                            st.push_log("NATIVE", "warn", format!("Helper duplicate: {msg}"), "");
                            st.emit_helper_status(msg);
                        }
                        HelperEvent::Pids(live_pids) => {
                            handle_pid_reconciliation(&st, &live_pids);
                        }
                        HelperEvent::Afk(pid) => {
                            let acc_id = st
                                .instances
                                .read()
                                .values()
                                .find(|i| i.pid == pid)
                                .map(|i| i.account_id.clone())
                                .unwrap_or_default();
                            st.push_log(
                                "AFK",
                                "info",
                                format!("Anti-AFK tapped PID {pid}"),
                                format!("accountId={acc_id}"),
                            );
                            if let Some(handle) = st.app_handle.read().as_ref() {
                                let _ = handle.emit(
                                    "afk-tapped",
                                    serde_json::json!({
                                        "accountId": acc_id,
                                        "pid": pid,
                                        "timestamp": Utc::now().timestamp()
                                    }),
                                );
                            }
                        }
                        HelperEvent::AfkFail(pid) => {
                            st.push_log(
                                "AFK",
                                "warn",
                                format!("Anti-AFK repeatedly failed to focus PID {pid}"),
                                "",
                            );
                        }
                        HelperEvent::Stderr(msg) => {
                            st.push_log("NATIVE", "warn", msg, "");
                        }
                        HelperEvent::Exited => {
                            st.push_log("NATIVE", "warn", "FrierenNative daemon exited", "");
                            st.emit_helper_status("Native helper disconnected");
                        }
                    }
                }

                if st.helper.is_shutting_down() || duplicate || restarts >= 5 {
                    break;
                }
                restarts += 1;
                st.push_log(
                    "NATIVE",
                    "warn",
                    format!("Restarting FrierenNative daemon (attempt {restarts}/5)..."),
                    "",
                );
                st.emit_helper_status(format!("Restarting native helper ({restarts}/5)..."));
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        });
    }

    // 2. 2-second system telemetry + per-instance RAM updater
    {
        let st = Arc::clone(&state);
        tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(2));
            loop {
                interval.tick().await;
                let mut instances_changed = false;
                {
                    let mut instances = st.instances.write();
                    for inst in instances.values_mut() {
                        let mb = sysstats::process_ram_mb(inst.pid);
                        if mb != inst.ram_mb {
                            inst.ram_mb = mb;
                            instances_changed = true;
                        }
                    }
                }
                if instances_changed {
                    st.emit_instance_metrics();
                }

                let running_count = st.instances.read().len();
                let stats = st.sampler.lock().collect(
                    running_count,
                    st.helper.is_ready(),
                    st.helper.is_mutex_held(),
                );
                if let Some(handle) = st.app_handle.read().as_ref() {
                    let _ = handle.emit("sys-stats", &stats);
                }
            }
        });
    }

    // 3. FPS Lock Guard loop (every 15s, active only while managed instances are running, log rate-limited)
    {
        let st = Arc::clone(&state);
        tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(15));
            let mut last_logged: Option<Instant> = None;
            loop {
                interval.tick().await;
                if st.instances.read().is_empty() {
                    continue;
                }
                let settings = st.settings.read().clone();
                let (desired_unlimited, desired_fps) = st
                    .last_launched_fps
                    .lock()
                    .unwrap_or((settings.fps_unlimited, settings.fps_cap));
                if mixer::enforce_fps_lock_guard_target(
                    settings.fps_lock_guard,
                    desired_unlimited,
                    desired_fps,
                ) {
                    let should_log = last_logged
                        .map(|t| t.elapsed() >= Duration::from_secs(300))
                        .unwrap_or(true);
                    if should_log {
                        last_logged = Some(Instant::now());
                        st.push_log(
                            "SYSTEM",
                            "info",
                            "FPS Lock Guard restored FramerateCap in GlobalBasicSettings_13.xml",
                            "",
                        );
                    }
                }
            }
        });
    }

    // 4. Hard RAM Lock (2-stage 400MB boot -> 200-400MB steady), Headless & EcoQoS RAM Watcher (2s cadence)
    {
        let st = Arc::clone(&state);
        tauri::async_runtime::spawn(async move {
            let mut last_global_trim = Instant::now();
            let mut interval = tokio::time::interval(Duration::from_secs(2));
            loop {
                interval.tick().await;
                let settings = st.settings.read().clone();
                let now_ts = chrono::Utc::now().timestamp();
                let instances: Vec<(String, u32, bool, i64)> = st
                    .instances
                    .read()
                    .values()
                    .map(|i| (i.account_id.clone(), i.pid, i.is_foreground, (now_ts - i.started_at).max(0)))
                    .collect();

                if instances.is_empty() {
                    continue;
                }

                let accounts = st.accounts.read().clone();
                let mut any_uncapped_bg = false;
                for (aid, pid, is_fg, uptime_sec) in &instances {
                    let per_acc_limit = accounts
                        .iter()
                        .find(|a| &a.id == aid)
                        .and_then(|a| a.ram_limit_mb);
                    if let Some(cap_mb) =
                        governor::effective_ram_cap_mb(&settings, per_acc_limit, *is_fg, *uptime_sec)
                    {
                        let _ = sysstats::enforce_working_set_hard_lock(*pid, cap_mb);
                    } else if !*is_fg {
                        any_uncapped_bg = true;
                    }
                }

                if any_uncapped_bg && settings.auto_ram_trim {
                    let due_secs = (settings.ram_trim_interval_min.max(1) as u64) * 60;
                    if last_global_trim.elapsed() >= Duration::from_secs(due_secs) {
                        last_global_trim = Instant::now();
                        let mut trimmed = 0usize;
                        for (aid, pid, is_fg, uptime_sec) in &instances {
                            let per_acc_limit = accounts
                                .iter()
                                .find(|a| &a.id == aid)
                                .and_then(|a| a.ram_limit_mb);
                            if !*is_fg
                                && governor::effective_ram_cap_mb(&settings, per_acc_limit, false, *uptime_sec)
                                    .is_none()
                                && sysstats::trim_process_memory(*pid)
                            {
                                trimmed += 1;
                            }
                        }
                        if trimmed > 0 {
                            st.push_log(
                                "SYSTEM",
                                "info",
                                format!("Auto-RAM trimmed {trimmed} Roblox instance(s)"),
                                "",
                            );
                        }
                    }
                }
            }
        });
    }

    // 5. Auto-Tracking Discord webhook capture scheduler (checks every 30s)
    {
        let st = Arc::clone(&state);
        tauri::async_runtime::spawn(async move {
            let mut last_run = Instant::now();
            let mut interval = tokio::time::interval(Duration::from_secs(30));
            loop {
                interval.tick().await;
                let settings = st.settings.read().clone();
                if settings.webhook_url.trim().is_empty() {
                    continue;
                }
                let due_secs = (settings.tracking_interval_min.max(1) as u64) * 60;
                if last_run.elapsed() < Duration::from_secs(due_secs) {
                    continue;
                }

                let auto_targets: Vec<String> = {
                    let instances = st.instances.read();
                    let accounts = st.accounts.read();
                    accounts
                        .iter()
                        .filter(|a| a.track_auto && instances.contains_key(&a.id))
                        .map(|a| a.id.clone())
                        .collect()
                };

                if auto_targets.is_empty() {
                    continue;
                }

                last_run = Instant::now();
                for aid in auto_targets {
                    let _ = tracking::capture_and_send(&st, &aid, None, None).await;
                    tokio::time::sleep(Duration::from_millis(800)).await;
                }
            }
        });
    }

    // 6. V2 Multi-Tab Performance Governor (foreground/background CPU & affinity)
    governor::spawn_performance_governor(Arc::clone(&state));

    // 7. V2 3-Layer Crash / Freeze / Disconnect Watchdog
    watchdog::spawn_watchdog_services(Arc::clone(&state));
}

fn handle_pid_reconciliation(state: &Arc<AppState>, live_pids: &[u32]) {
    let live_set: HashSet<u32> = live_pids.iter().copied().collect();
    let mut exited_accounts: Vec<String> = Vec::new();
    let now = Utc::now().timestamp();

    {
        let mut instances = state.instances.write();
        instances.retain(|aid, inst| {
            // Give freshly launched processes a 5-second grace window before declaring gone
            if !live_set.contains(&inst.pid) && now - inst.started_at > 5 {
                exited_accounts.push(aid.clone());
                false
            } else {
                true
            }
        });
    }

    if exited_accounts.is_empty() {
        return;
    }

    state.emit_instances();

    // Release RobloxCookies.dat lock once all managed instances exit
    if state.instances.read().is_empty() && state.helper.is_ready() {
        let helper = Arc::clone(&state.helper);
        tauri::async_runtime::spawn(async move {
            let _ = helper.set_signin_lock(false).await;
        });
    }

    for aid in exited_accounts {
        let was_intentional = state.intentional_stops.lock().remove(&aid);
        if was_intentional {
            continue;
        }
        let st = Arc::clone(state);
        let acc_id = aid.clone();
        tauri::async_runtime::spawn(async move {
            watchdog::handle_incident(&st, &acc_id, "crash", "Process exited unexpectedly").await;
        });
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let settings = storage::load_settings();
    let groups = storage::load_groups();
    let (accounts, vault) = storage::load_initial_vault();
    let account_count = accounts.len();
    let vault_load_err = vault.load_error.clone();

    let state = Arc::new(AppState::new(accounts, groups, settings, vault));
    state.push_log(
        "SYSTEM",
        "info",
        "Frieren Manager started",
        format!("version={APP_VERSION} accounts={account_count}"),
    );
    if let Some(err_msg) = vault_load_err {
        state.push_log("ERR", "error", err_msg, "vault_backup=true");
    }

    let setup_state = Arc::clone(&state);
    let close_state = Arc::clone(&state);

    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(state)
        .setup(move |app| {
            setup_state.set_app_handle(app.handle().clone());
            let _ = setup_tray(app, Arc::clone(&setup_state));
            spawn_background_services(Arc::clone(&setup_state));
            Ok(())
        })
        .on_window_event(move |window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    if close_state.settings.read().hide_to_tray {
                        api.prevent_close();
                        let _ = window.hide();
                    } else {
                        close_state.helper.shutdown_sync();
                    }
                } else if window.label().starts_with("roblox-login") {
                    close_state
                        .browser_login_cancel
                        .store(true, std::sync::atomic::Ordering::SeqCst);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            // Window, App & Logs
            commands::app_info,
            commands::app_check_update,
            commands::app_install_update,
            commands::window_minimize,
            commands::window_toggle_maximize,
            commands::window_close,
            commands::quit_app,
            commands::logs_list,
            commands::logs_clear,
            commands::open_external,
            // Encryption & Security
            commands::enc_status,
            commands::enc_unlock,
            commands::enc_set_password,
            commands::backup_export,
            commands::backup_import,
            commands::clear_app_data,
            // Settings
            commands::settings_load,
            commands::settings_save,
            // Accounts
            commands::accounts_load,
            commands::accounts_validate_cookie,
            commands::accounts_add,
            commands::accounts_bulk_import,
            commands::accounts_update,
            commands::accounts_remove,
            commands::accounts_reorder,
            commands::accounts_set_all_target,
            // Groups
            commands::groups_load,
            commands::groups_save,
            commands::groups_remove,
            commands::groups_launch,
            commands::groups_stop,
            // Multi-Instance & Native Control
            commands::instances_status,
            commands::roblox_launch,
            commands::roblox_launch_many,
            commands::roblox_stop_one,
            commands::roblox_kill_all,
            commands::roblox_window_action,
            commands::roblox_tile,
            commands::roblox_untile,
            commands::roblox_list_monitors,
            commands::roblox_minimize_inactive,
            commands::roblox_previews,
            commands::roblox_set_volume,
            commands::roblox_trim_memory,
            commands::roblox_set_priority,
            commands::roblox_list_installs,
            commands::roblox_clear_cache,
            // Mixer
            commands::mixer_read,
            commands::mixer_apply_graphics,
            commands::mixer_apply_fps,
            commands::fflags_read,
            commands::fflags_write,
            // Games Explorer & Server Browser
            commands::games_charts,
            commands::games_servers,
            commands::games_resolve_target,
            // Tracking
            commands::tracking_test_webhook,
            commands::tracking_capture_preview,
            commands::tracking_capture_and_send,
            // Telemetry
            commands::system_stats,
            // V2 Auth, Anti-Overload & Relaunch
            commands::auth_quick_login_create,
            commands::auth_quick_login_poll,
            commands::auth_quick_login_cancel,
            commands::auth_browser_login_start,
            commands::auth_browser_login_cancel,
            commands::perf_set_anti_overload,
            commands::perf_set_headless,
            commands::perf_set_ram_lock,
            commands::perf_clear_ram_cache,
            commands::roblox_relaunch,
            commands::roblox_hop_server,
            commands::roblox_hop_squad,
            commands::roblox_resolve_user,
            commands::roblox_follow_user,
            commands::roblox_hop_target,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Frieren Manager");
}
