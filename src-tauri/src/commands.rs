use std::collections::HashMap;
use std::ptr::null;
use std::sync::Arc;
use std::time::Duration;

use chrono::Utc;
use serde::Serialize;
use serde_json::{Map, Value};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_updater::UpdaterExt;
use url::Url;
use uuid::Uuid;
use windows_sys::Win32::UI::Shell::ShellExecuteW;
use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

use crate::auth::{self, BrowserLoginStartResponse, QuickLoginCreateResponse, QuickLoginPollResponse};
use crate::crypto;
use crate::governor;
use crate::helper::MonitorInfo;
use crate::launcher::{self, RobloxInstall};
use crate::mixer::{self, FFlagsResponse, MixerSnapshot};
use crate::roblox_api::{self, GameItem, ResolvedTarget, ServerListResponse, ValidatedAccount};
use crate::state::{
    normalize_window_mode, AccountGroup, AccountPublic, AppSettings, AppState, CropRegion,
    LogEntry, RunningInstance, StoredAccount, SystemStats, APP_NAME, APP_VERSION,
};
use crate::storage;
use crate::sysstats::{self, RamCacheClearResponse};
use crate::tracking;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfoResponse {
    pub version: String,
    pub name: String,
    pub platform: String,
    pub helper_ready: bool,
    pub mutex_held: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EncStatusResponse {
    pub locked: bool,
    pub has_password: bool,
    pub algorithm: String,
    pub load_error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OkResponse {
    pub ok: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OkMessageResponse {
    pub ok: bool,
    pub message: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkImportResponse {
    pub added: Vec<AccountPublic>,
    pub failed: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedResponse {
    pub imported: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchedResponse {
    pub launched: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoppedResponse {
    pub stopped: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueuedResponse {
    pub queued: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KilledResponse {
    pub killed: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlacedResponse {
    pub placed: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoredResponse {
    pub restored: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MinimizedResponse {
    pub minimized: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedResponse {
    pub changed: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrimmedResponse {
    pub trimmed: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FreedMbResponse {
    pub freed_mb: f64,
}

// ── Window, App & Logs ──────────────────────────────────────────────────────

#[tauri::command]
pub fn app_info(state: State<'_, Arc<AppState>>) -> AppInfoResponse {
    AppInfoResponse {
        version: APP_VERSION.to_string(),
        name: APP_NAME.to_string(),
        platform: std::env::consts::OS.to_string(),
        helper_ready: state.helper.is_ready(),
        mutex_held: state.helper.is_mutex_held(),
    }
}

#[tauri::command]
pub fn window_minimize(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("main") {
        w.minimize().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn window_toggle_maximize(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("main") {
        if w.is_maximized().unwrap_or(false) {
            w.unmaximize().map_err(|e| e.to_string())?;
        } else {
            w.maximize().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn window_close(app: AppHandle, state: State<'_, Arc<AppState>>) -> Result<(), String> {
    let hide_to_tray = state.settings.read().hide_to_tray;
    if hide_to_tray {
        if let Some(w) = app.get_webview_window("main") {
            w.hide().map_err(|e| e.to_string())?;
        }
    } else {
        state.helper.shutdown_sync();
        app.exit(0);
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResponse {
    pub available: bool,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub notes: Option<String>,
}

#[tauri::command]
pub async fn app_check_update(app: AppHandle) -> Result<UpdateCheckResponse, String> {
    let updater = app
        .updater()
        .map_err(|e| format!("Updater unavailable: {e}"))?;
    match updater.check().await {
        Ok(Some(update)) => Ok(UpdateCheckResponse {
            available: true,
            current_version: APP_VERSION.to_string(),
            latest_version: Some(update.version),
            notes: update.body,
        }),
        Ok(None) => Ok(UpdateCheckResponse {
            available: false,
            current_version: APP_VERSION.to_string(),
            latest_version: None,
            notes: None,
        }),
        Err(e) => Err(format!("Update check failed: {e}")),
    }
}

#[tauri::command]
pub async fn app_install_update(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let updater = app
        .updater()
        .map_err(|e| format!("Updater unavailable: {e}"))?;
    let Some(update) = updater
        .check()
        .await
        .map_err(|e| format!("Update check failed: {e}"))?
    else {
        return Err("Already on the latest version".to_string());
    };

    state.push_log(
        "SYSTEM",
        "info",
        format!("Downloading & installing update v{}", update.version),
        "",
    );
    state.helper.shutdown_sync();
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| format!("Install update failed: {e}"))?;
    app.restart();
}

#[tauri::command]
pub fn quit_app(app: AppHandle, state: State<'_, Arc<AppState>>) {
    state.push_log("SYSTEM", "info", "Shutting down Frieren Manager", "");
    state.helper.shutdown_sync();
    app.exit(0);
}

#[tauri::command]
pub fn logs_list(state: State<'_, Arc<AppState>>) -> Vec<LogEntry> {
    state.logs.lock().iter().cloned().collect()
}

#[tauri::command]
pub fn logs_clear(state: State<'_, Arc<AppState>>) {
    state.logs.lock().clear();
}

#[tauri::command]
pub fn open_external(url: String) -> Result<(), String> {
    let parsed = Url::parse(url.trim()).map_err(|_| "Invalid external URL".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Only http:// and https:// URLs are permitted".to_string());
    }
    let op: Vec<u16> = "open\0".encode_utf16().collect();
    let target: Vec<u16> = parsed.as_str().encode_utf16().chain(std::iter::once(0)).collect();
    let rc = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            op.as_ptr(),
            target.as_ptr(),
            null(),
            null(),
            SW_SHOWNORMAL,
        )
    };
    if (rc as isize) <= 32 {
        return Err("Failed to open external browser".to_string());
    }
    Ok(())
}

// ── Encryption & Security ───────────────────────────────────────────────────

#[tauri::command]
pub fn enc_status(state: State<'_, Arc<AppState>>) -> EncStatusResponse {
    let v = state.vault.read();
    EncStatusResponse {
        locked: v.locked,
        has_password: v.has_password,
        algorithm: v.algorithm.clone(),
        load_error: v.load_error.clone(),
    }
}

#[tauri::command]
pub fn enc_unlock(state: State<'_, Arc<AppState>>, password: String) -> Result<OkResponse, String> {
    let Some(env) = storage::read_vault_envelope()? else {
        let mut v = state.vault.write();
        v.locked = false;
        return Ok(OkResponse { ok: true });
    };

    if env.mode != "password" {
        let mut v = state.vault.write();
        v.locked = false;
        return Ok(OkResponse { ok: true });
    }

    match crypto::open_password(&env, &password) {
        Ok((plain, key, salt_b64)) => {
            let accounts: Vec<StoredAccount> =
                serde_json::from_slice(&plain).map_err(|e| format!("Corrupted vault data: {e}"))?;
            let count = accounts.len();
            *state.accounts.write() = accounts;
            {
                let mut v = state.vault.write();
                v.locked = false;
                v.has_password = true;
                v.algorithm = crypto::ALGO_PASSWORD.to_string();
                v.key = Some(key);
                v.salt_b64 = Some(salt_b64);
                v.wrapped_key_b64 = None;
            }
            state.push_log(
                "ENC",
                "info",
                "Vault unlocked successfully",
                format!("accounts={count}"),
            );
            Ok(OkResponse { ok: true })
        }
        Err(_) => {
            state.push_log("ENC", "warn", "Vault unlock failed (wrong password)", "");
            Ok(OkResponse { ok: false })
        }
    }
}

#[tauri::command]
pub fn enc_set_password(
    state: State<'_, Arc<AppState>>,
    password: Option<String>,
) -> Result<OkResponse, String> {
    if state.vault.read().locked {
        return Err("Unlock vault before changing password".to_string());
    }

    let accounts = state.accounts.read().clone();
    let plain = serde_json::to_vec(&accounts).map_err(|e| e.to_string())?;

    let clean_pw = password.filter(|p| !p.is_empty());
    if let Some(pw) = clean_pw {
        let (env, key, salt_b64) = crypto::seal_password(&plain, &pw)?;
        storage::write_vault_envelope(&env)?;
        let mut v = state.vault.write();
        v.locked = false;
        v.has_password = true;
        v.algorithm = crypto::ALGO_PASSWORD.to_string();
        v.key = Some(key);
        v.salt_b64 = Some(salt_b64);
        v.wrapped_key_b64 = None;
        state.push_log("ENC", "info", "App password protection enabled", "algo=AES-256-GCM+Argon2id");
    } else {
        let (env, key, wrapped_b64) = crypto::seal_dpapi(&plain)?;
        storage::write_vault_envelope(&env)?;
        let mut v = state.vault.write();
        v.locked = false;
        v.has_password = false;
        v.algorithm = crypto::ALGO_DPAPI.to_string();
        v.key = Some(key);
        v.salt_b64 = None;
        v.wrapped_key_b64 = Some(wrapped_b64);
        state.push_log("ENC", "info", "Switched vault back to Windows DPAPI", "algo=AES-256-GCM+DPAPI");
    }

    Ok(OkResponse { ok: true })
}

#[tauri::command]
pub fn backup_export(
    state: State<'_, Arc<AppState>>,
    password: Option<String>,
) -> Result<String, String> {
    let has_pw = password
        .as_deref()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    let bundle = storage::export_encrypted_backup(&state, password.as_deref())?;
    state.push_log(
        "ENC",
        "info",
        if has_pw {
            "Exported portable password-encrypted backup bundle"
        } else {
            "Exported DPAPI-encrypted backup bundle"
        },
        "",
    );
    Ok(bundle)
}

#[tauri::command]
pub fn backup_import(
    state: State<'_, Arc<AppState>>,
    payload: String,
    password: Option<String>,
) -> Result<ImportedResponse, String> {
    let imported = storage::import_encrypted_backup(&state, &payload, password.as_deref())?;
    state.push_log(
        "ENC",
        "info",
        format!("Imported {imported} account(s) + settings from backup"),
        "",
    );
    Ok(ImportedResponse { imported })
}

#[tauri::command]
pub fn clear_app_data(state: State<'_, Arc<AppState>>) -> Result<(), String> {
    storage::clear_all_data(&state)?;
    state.push_log("SYSTEM", "warn", "Cleared all Frieren Manager app data", "");
    Ok(())
}

// ── Settings ────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn settings_load(state: State<'_, Arc<AppState>>) -> AppSettings {
    state.settings.read().clone()
}

#[tauri::command]
pub async fn settings_save(
    state: State<'_, Arc<AppState>>,
    patch: Value,
) -> Result<AppSettings, String> {
    let prev = state.settings.read().clone();
    let mut current_val = serde_json::to_value(&prev).map_err(|e| e.to_string())?;
    if let (Value::Object(base), Value::Object(updates)) = (&mut current_val, patch) {
        for (k, v) in updates {
            base.insert(k, v);
        }
    }
    let mut next: AppSettings = serde_json::from_value(current_val)
        .map_err(|e| format!("Invalid settings patch: {e}"))?;
    next.default_window_mode = normalize_window_mode(&next.default_window_mode).to_string();
    next.ram_lock_mb = next.ram_lock_mb.clamp(200, 400);
    if next.bg_cpu_cap_percent > 0 {
        next.bg_cpu_cap_percent = next.bg_cpu_cap_percent.clamp(10, 80);
    }
    if next.auto_minimize_bg_sec > 0 {
        next.auto_minimize_bg_sec = next.auto_minimize_bg_sec.clamp(30, 300);
    }

    storage::save_settings(&next)?;
    *state.settings.write() = next.clone();

    // Apply live helper side-effects if relevant keys changed
    if state.helper.is_ready() {
        if prev.multi_instance != next.multi_instance {
            let mode = if next.multi_instance { "on" } else { "off" };
            let _ = state.helper.set_mutex(mode).await;
            state.emit_helper_status(format!("Multi-instance mutex set to {mode}"));
        }
        if prev.sign_in_lock != next.sign_in_lock {
            let _ = state.helper.set_signin_lock(next.sign_in_lock).await;
        }
        if prev.anti_afk_enabled != next.anti_afk_enabled
            || prev.anti_afk_interval_min != next.anti_afk_interval_min
            || prev.anti_afk_key != next.anti_afk_key
        {
            let _ = state
                .helper
                .set_anti_afk(next.anti_afk_enabled, next.anti_afk_interval_min, &next.anti_afk_key)
                .await;
            state.push_log(
                "AFK",
                "info",
                if next.anti_afk_enabled {
                    format!(
                        "Anti-AFK active ({}m, key={})",
                        next.anti_afk_interval_min, next.anti_afk_key
                    )
                } else {
                    "Anti-AFK disabled".to_string()
                },
                "",
            );
        }
        if prev.master_volume != next.master_volume {
            let _ = state.helper.set_volume(next.master_volume).await;
        }
    }

    if prev.ram_lock_enabled != next.ram_lock_enabled
        || prev.ram_lock_mb != next.ram_lock_mb
        || prev.eco_target_ram_mb != next.eco_target_ram_mb
    {
        if next.ram_lock_mb < 200 || next.ram_lock_mb > 400 {
            let mut s = state.settings.write();
            s.ram_lock_mb = s.ram_lock_mb.clamp(200, 400);
            let _ = storage::save_settings(&s);
        }
        let _ = governor::apply_ram_caps_now(&state);
    }

    Ok(state.settings.read().clone())
}

// ── Accounts ────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn accounts_load(state: State<'_, Arc<AppState>>) -> Vec<AccountPublic> {
    if state.vault.read().locked {
        return Vec::new();
    }
    state
        .accounts
        .read()
        .iter()
        .map(AccountPublic::from)
        .collect()
}

#[tauri::command]
pub async fn accounts_validate_cookie(
    state: State<'_, Arc<AppState>>,
    cookie: String,
) -> Result<ValidatedAccount, String> {
    roblox_api::validate_cookie(&state.http, &cookie).await
}

#[tauri::command]
pub async fn accounts_add(
    state: State<'_, Arc<AppState>>,
    cookie: String,
    place_id: Option<String>,
    server_link: Option<String>,
    note: Option<String>,
) -> Result<AccountPublic, String> {
    if state.vault.read().locked {
        return Err("Vault is locked — unlock first".to_string());
    }
    let clean = roblox_api::clean_cookie(&cookie);
    let validated = roblox_api::validate_cookie(&state.http, &clean).await?;

    let mut effective_place = place_id.unwrap_or_default().trim().to_string();
    let effective_link = server_link.unwrap_or_default().trim().to_string();
    if effective_place.is_empty() && !effective_link.is_empty() {
        effective_place = roblox_api::parse_target_input(&effective_link).place_id;
    }

    let public = {
        let mut accounts = state.accounts.write();
        if let Some(existing) = accounts.iter_mut().find(|a| a.user_id == validated.user_id) {
            existing.username = validated.username.clone();
            existing.display_name = validated.display_name.clone();
            existing.avatar_url = validated.avatar_url.clone();
            existing.cookie = clean;
            if !effective_place.is_empty() {
                existing.place_id = effective_place;
            }
            if !effective_link.is_empty() {
                existing.server_link = effective_link;
            }
            if let Some(n) = note.filter(|s| !s.is_empty()) {
                existing.note = n;
            }
            AccountPublic::from(&*existing)
        } else {
            let acc = StoredAccount {
                id: Uuid::new_v4().to_string(),
                user_id: validated.user_id,
                username: validated.username.clone(),
                display_name: validated.display_name.clone(),
                avatar_url: validated.avatar_url.clone(),
                cookie: clean,
                place_id: effective_place,
                server_link: effective_link,
                job_id: String::new(),
                note: note.unwrap_or_default(),
                fps_cap: None,
                graphics_level: None,
                window_mode: "normal".to_string(),
                cpu_priority: "normal".to_string(),
                ram_limit_mb: None,
                auto_relaunch: false,
                track_auto: false,
                crop_region: None,
                created_at: Utc::now().timestamp(),
            };
            let pub_acc = AccountPublic::from(&acc);
            accounts.push(acc);
            pub_acc
        }
    };

    storage::persist_accounts(&state)?;
    state.push_log(
        "SYSTEM",
        "info",
        format!("Saved account {}", public.username),
        format!("userId={}", public.user_id),
    );
    Ok(public)
}

#[tauri::command]
pub async fn accounts_bulk_import(
    state: State<'_, Arc<AppState>>,
    cookies_text: String,
    place_id: Option<String>,
) -> Result<BulkImportResponse, String> {
    if state.vault.read().locked {
        return Err("Vault is locked — unlock first".to_string());
    }
    let default_place = place_id.unwrap_or_default().trim().to_string();
    let mut added = Vec::new();
    let mut failed = Vec::new();

    for (idx, line) in cookies_text.lines().enumerate() {
        let raw = line.trim();
        if raw.is_empty() || raw.starts_with('#') {
            continue;
        }
        // Support `user:pass:cookie` or raw cookie lines
        let cookie_candidate = if let Some(pos) = raw.find("_|WARNING:") {
            &raw[pos..]
        } else {
            raw
        };
        let clean = roblox_api::clean_cookie(cookie_candidate);
        match roblox_api::validate_cookie(&state.http, &clean).await {
            Ok(val) => {
                let pub_acc = {
                    let mut accounts = state.accounts.write();
                    if let Some(existing) = accounts.iter_mut().find(|a| a.user_id == val.user_id) {
                        existing.username = val.username;
                        existing.display_name = val.display_name;
                        existing.avatar_url = val.avatar_url;
                        existing.cookie = clean;
                        if !default_place.is_empty() {
                            existing.place_id = default_place.clone();
                        }
                        AccountPublic::from(&*existing)
                    } else {
                        let acc = StoredAccount {
                            id: Uuid::new_v4().to_string(),
                            user_id: val.user_id,
                            username: val.username,
                            display_name: val.display_name,
                            avatar_url: val.avatar_url,
                            cookie: clean,
                            place_id: default_place.clone(),
                            server_link: String::new(),
                            job_id: String::new(),
                            note: String::new(),
                            fps_cap: None,
                            graphics_level: None,
                            window_mode: "normal".to_string(),
                            cpu_priority: "normal".to_string(),
                            ram_limit_mb: None,
                            auto_relaunch: false,
                            track_auto: false,
                            crop_region: None,
                            created_at: Utc::now().timestamp(),
                        };
                        let p = AccountPublic::from(&acc);
                        accounts.push(acc);
                        p
                    }
                };
                added.push(pub_acc);
            }
            Err(err) => {
                failed.push(format!("Line {}: {}", idx + 1, err));
            }
        }
    }

    if !added.is_empty() {
        storage::persist_accounts(&state)?;
    }
    state.push_log(
        "SYSTEM",
        "info",
        format!("Bulk import complete: {} added, {} failed", added.len(), failed.len()),
        "",
    );
    Ok(BulkImportResponse { added, failed })
}

#[tauri::command]
pub fn accounts_update(
    state: State<'_, Arc<AppState>>,
    id: String,
    patch: Value,
) -> Result<AccountPublic, String> {
    if state.vault.read().locked {
        return Err("Vault is locked".to_string());
    }

    let updated_pub = {
        let mut accounts = state.accounts.write();
        let acc = accounts
            .iter_mut()
            .find(|a| a.id == id)
            .ok_or_else(|| "Account not found".to_string())?;

        let orig_id = acc.id.clone();
        let orig_user_id = acc.user_id;
        let orig_cookie = acc.cookie.clone();
        let orig_created = acc.created_at;

        let mut val = serde_json::to_value(&*acc).map_err(|e| e.to_string())?;
        if let (Value::Object(base), Value::Object(updates)) = (&mut val, patch) {
            for (k, v) in updates {
                if k == "cookie" {
                    if let Some(s) = v.as_str() {
                        if !s.trim().is_empty() {
                            base.insert(k, Value::String(roblox_api::clean_cookie(s)));
                        }
                    }
                    continue;
                }
                base.insert(k, v);
            }
        }
        let mut next: StoredAccount =
            serde_json::from_value(val).map_err(|e| format!("Invalid account patch: {e}"))?;
        next.id = orig_id;
        next.user_id = orig_user_id;
        next.created_at = orig_created;
        next.window_mode = normalize_window_mode(&next.window_mode).to_string();
        if next.cookie.trim().is_empty() {
            next.cookie = orig_cookie;
        }
        let pub_acc = AccountPublic::from(&next);
        *acc = next;
        pub_acc
    };

    storage::persist_accounts(&state)?;
    if let Some(fps) = updated_pub.fps_cap {
        let clamped = fps.clamp(5, 240);
        let custom = state.settings.read().custom_install_path.clone();
        *state.last_launched_fps.lock() = Some((false, clamped));
        let _ = mixer::apply_fps_xml_and_fflags(false, clamped, &custom);
    }
    Ok(updated_pub)
}

#[tauri::command]
pub fn accounts_remove(state: State<'_, Arc<AppState>>, id: String) -> Result<(), String> {
    if state.vault.read().locked {
        return Err("Vault is locked".to_string());
    }
    state.accounts.write().retain(|a| a.id != id);
    storage::persist_accounts(&state)?;
    // Clean account id from groups
    {
        let mut groups = state.groups.write();
        for g in groups.iter_mut() {
            g.account_ids.retain(|aid| aid != &id);
        }
        let _ = storage::save_groups(&groups);
    }
    Ok(())
}

#[tauri::command]
pub fn accounts_reorder(state: State<'_, Arc<AppState>>, ids: Vec<String>) -> Result<(), String> {
    if state.vault.read().locked {
        return Err("Vault is locked".to_string());
    }
    {
        let mut accounts = state.accounts.write();
        let mut ordered = Vec::with_capacity(accounts.len());
        for target_id in ids {
            if let Some(pos) = accounts.iter().position(|a| a.id == target_id) {
                ordered.push(accounts.remove(pos));
            }
        }
        ordered.append(&mut accounts);
        *accounts = ordered;
    }
    storage::persist_accounts(&state)?;
    Ok(())
}

#[tauri::command]
pub fn accounts_set_all_target(
    state: State<'_, Arc<AppState>>,
    place_id: Option<String>,
    server_link: Option<String>,
) -> Result<Vec<AccountPublic>, String> {
    if state.vault.read().locked {
        return Err("Vault is locked".to_string());
    }
    let link = server_link.unwrap_or_default().trim().to_string();
    let mut place = place_id.unwrap_or_default().trim().to_string();
    if place.is_empty() && !link.is_empty() {
        place = roblox_api::parse_target_input(&link).place_id;
    }

    let result = {
        let mut accounts = state.accounts.write();
        for acc in accounts.iter_mut() {
            acc.place_id = place.clone();
            acc.server_link = link.clone();
            acc.job_id.clear();
        }
        accounts.iter().map(AccountPublic::from).collect()
    };

    storage::persist_accounts(&state)?;
    state.push_log(
        "SYSTEM",
        "info",
        "Updated game target for all accounts",
        format!("placeId={place}"),
    );
    Ok(result)
}

// ── Groups ──────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn groups_load(state: State<'_, Arc<AppState>>) -> Vec<AccountGroup> {
    state.groups.read().clone()
}

#[tauri::command]
pub fn groups_save(
    state: State<'_, Arc<AppState>>,
    mut group: AccountGroup,
) -> Result<Vec<AccountGroup>, String> {
    if group.id.trim().is_empty() {
        group.id = Uuid::new_v4().to_string();
    }
    let list = {
        let mut groups = state.groups.write();
        if let Some(existing) = groups.iter_mut().find(|g| g.id == group.id) {
            *existing = group;
        } else {
            groups.push(group);
        }
        groups.clone()
    };
    storage::save_groups(&list)?;
    Ok(list)
}

#[tauri::command]
pub fn groups_remove(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<Vec<AccountGroup>, String> {
    let list = {
        let mut groups = state.groups.write();
        groups.retain(|g| g.id != id);
        groups.clone()
    };
    storage::save_groups(&list)?;
    Ok(list)
}

#[tauri::command]
pub async fn groups_launch(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<LaunchedResponse, String> {
    let group = state
        .groups
        .read()
        .iter()
        .find(|g| g.id == id)
        .cloned()
        .ok_or_else(|| "Group not found".to_string())?;

    let count = group.account_ids.len();
    let st = Arc::clone(&*state);
    let place = if group.place_id.trim().is_empty() {
        None
    } else {
        Some(group.place_id.clone())
    };
    let link = if group.server_link.trim().is_empty() {
        None
    } else {
        Some(group.server_link.clone())
    };
    let stagger = group.stagger_ms.max(500);

    tokio::spawn(async move {
        for (idx, aid) in group.account_ids.iter().enumerate() {
            if idx > 0 {
                tokio::time::sleep(Duration::from_millis(stagger)).await;
                launcher::wait_for_launch_cpu_guard(&st).await;
            }
            if let Err(err) =
                launcher::launch_account(&st, aid, place.clone(), link.clone(), None).await
            {
                st.push_log("ERR", "error", format!("Group launch failed: {err}"), format!("accountId={aid}"));
            }
        }
    });

    Ok(LaunchedResponse { launched: count })
}

#[tauri::command]
pub fn groups_stop(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<StoppedResponse, String> {
    let group = state
        .groups
        .read()
        .iter()
        .find(|g| g.id == id)
        .cloned()
        .ok_or_else(|| "Group not found".to_string())?;

    let mut stopped = 0usize;
    for aid in &group.account_ids {
        state.bump_account_generation(aid);
        state.intentional_stops.lock().insert(aid.clone());
        let removed = state.instances.write().remove(aid);
        if let Some(inst) = removed {
            if sysstats::terminate_process(inst.pid) {
                stopped += 1;
            }
        }
    }
    state.emit_instances();
    Ok(StoppedResponse { stopped })
}

// ── Multi-Instance & Native Control ─────────────────────────────────────────

#[tauri::command]
pub fn instances_status(state: State<'_, Arc<AppState>>) -> Vec<RunningInstance> {
    state.instances.read().values().cloned().collect()
}

#[tauri::command]
pub async fn roblox_launch(
    state: State<'_, Arc<AppState>>,
    account_id: String,
    place_id: Option<String>,
    server_link: Option<String>,
    job_id: Option<String>,
) -> Result<RunningInstance, String> {
    launcher::launch_account(&state, &account_id, place_id, server_link, job_id).await
}

#[tauri::command]
pub async fn roblox_launch_many(
    state: State<'_, Arc<AppState>>,
    account_ids: Vec<String>,
    place_id: Option<String>,
    server_link: Option<String>,
) -> Result<QueuedResponse, String> {
    let queued = account_ids.len();
    let stagger = state.settings.read().launch_stagger_ms.max(500);
    let st = Arc::clone(&*state);

    tokio::spawn(async move {
        for (idx, aid) in account_ids.iter().enumerate() {
            if idx > 0 {
                tokio::time::sleep(Duration::from_millis(stagger)).await;
                launcher::wait_for_launch_cpu_guard(&st).await;
            }
            if let Err(err) =
                launcher::launch_account(&st, aid, place_id.clone(), server_link.clone(), None)
                    .await
            {
                st.push_log("ERR", "error", format!("Batch launch failed: {err}"), format!("accountId={aid}"));
            }
        }
    });

    Ok(QueuedResponse { queued })
}

pub fn stop_one_instance(state: &Arc<AppState>, account_id: &str) -> Option<u32> {
    state.bump_account_generation(account_id);
    state.intentional_stops.lock().insert(account_id.to_string());
    // Drop the instances write guard BEFORE emitting/logging — emit_instances() acquires instances.read()!
    let removed = state.instances.write().remove(account_id);
    if let Some(inst) = removed {
        let _ = sysstats::terminate_process(inst.pid);
        state.push_log(
            "LAUNCH",
            "info",
            format!("Stopped instance PID {}", inst.pid),
            format!("accountId={account_id}"),
        );
        state.emit_instances();
        return Some(inst.pid);
    }
    None
}

#[tauri::command]
pub fn roblox_stop_one(state: State<'_, Arc<AppState>>, account_id: String) -> Result<(), String> {
    let _ = stop_one_instance(&state, &account_id);
    Ok(())
}

#[tauri::command]
pub async fn roblox_kill_all(state: State<'_, Arc<AppState>>) -> Result<KilledResponse, String> {
    let mut killed = 0usize;
    let mut killed_pids = std::collections::HashSet::new();

    {
        let mut instances = state.instances.write();
        let mut stops = state.intentional_stops.lock();
        for (aid, inst) in instances.drain() {
            state.bump_account_generation(&aid);
            stops.insert(aid);
            if sysstats::terminate_process(inst.pid) {
                killed += 1;
            }
            killed_pids.insert(inst.pid);
        }
    }

    if state.helper.is_ready() {
        if let Ok(all_pids) = state.helper.pids().await {
            for pid in all_pids {
                if !killed_pids.contains(&pid) && sysstats::terminate_process(pid) {
                    killed += 1;
                }
            }
        }
        let _ = state.helper.set_signin_lock(false).await;
    }

    state.emit_instances();
    state.push_log("LAUNCH", "warn", format!("Killed {killed} Roblox instance(s)"), "");
    Ok(KilledResponse { killed })
}

#[tauri::command]
pub async fn roblox_window_action(
    state: State<'_, Arc<AppState>>,
    account_id: String,
    action: String,
    width: Option<u32>,
    height: Option<u32>,
) -> Result<bool, String> {
    let pid = state
        .instances
        .read()
        .get(&account_id)
        .map(|i| i.pid)
        .ok_or_else(|| "Instance is not running".to_string())?;

    let ok = state
        .helper
        .window_action(pid, &action, width, height)
        .await?;

    if ok {
        let act = match action.trim().to_ascii_lowercase().as_str() {
            "minimized" => "min",
            "hidden" => "hide",
            other => other,
        }
        .to_string();
        if let Some(inst) = state.instances.write().get_mut(&account_id) {
            match act.as_str() {
                "hide" => {
                    inst.hidden = true;
                    inst.minimized = true;
                }
                "show" | "focus" => {
                    inst.hidden = false;
                    inst.minimized = false;
                }
                "unhide" => {
                    inst.hidden = false;
                    inst.minimized = true;
                }
                "min" => {
                    inst.minimized = true;
                }
                _ => {}
            }
        }
        state.emit_instances();
    }
    Ok(ok)
}

#[tauri::command]
pub async fn roblox_tile(
    state: State<'_, Arc<AppState>>,
    account_ids: Option<Vec<String>>,
    width: Option<u32>,
    height: Option<u32>,
    corner: Option<u32>,
    gap: Option<u32>,
    append: Option<bool>,
    mode: Option<String>,
    monitor: Option<i32>,
) -> Result<PlacedResponse, String> {
    let settings = state.settings.read().clone();
    let w = width.unwrap_or(settings.tile_width);
    let h = height.unwrap_or(settings.tile_height);
    let c = corner.unwrap_or(settings.tile_corner);
    let g = gap.unwrap_or(settings.tile_gap);
    let app_flag = append.unwrap_or(false);
    let tile_mode = crate::helper::normalize_tile_mode(
        mode.as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&settings.tile_mode),
    );
    let tile_monitor = monitor.unwrap_or(settings.tile_monitor);

    let (pids, tiled_ids): (Vec<u32>, Vec<String>) = {
        let map = state.instances.read();
        match account_ids {
            Some(ids) if !ids.is_empty() => {
                let mut p = Vec::new();
                let mut a = Vec::new();
                for id in ids {
                    if let Some(i) = map.get(&id) {
                        p.push(i.pid);
                        a.push(id);
                    }
                }
                (p, a)
            }
            _ => (
                map.values().map(|i| i.pid).collect(),
                map.keys().cloned().collect(),
            ),
        }
    };

    let target_pids = if pids.is_empty() && state.helper.is_ready() {
        state.helper.pids().await.unwrap_or_default()
    } else {
        pids
    };

    if target_pids.is_empty() {
        return Ok(PlacedResponse { placed: 0 });
    }

    let placed = state
        .helper
        .tile(&target_pids, w, h, c, g, app_flag, &tile_mode, tile_monitor)
        .await?;

    if placed > 0 && !tiled_ids.is_empty() {
        let mut changed = false;
        {
            let mut map = state.instances.write();
            for aid in &tiled_ids {
                if let Some(inst) = map.get_mut(aid) {
                    if inst.hidden || inst.minimized {
                        inst.hidden = false;
                        inst.minimized = false;
                        changed = true;
                    }
                }
            }
        }
        if changed {
            state.emit_instances();
        }
    }

    state.push_log(
        "NATIVE",
        "info",
        format!("Tiled {placed} window(s) [{tile_mode} mon={tile_monitor}]"),
        format!("{w}x{h} corner={c} gap={g}"),
    );
    Ok(PlacedResponse { placed })
}

#[tauri::command]
pub async fn roblox_list_monitors(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<MonitorInfo>, String> {
    if !state.helper.is_ready() {
        return Ok(vec![MonitorInfo {
            index: 0,
            name: "DISPLAY1".to_string(),
            primary: true,
            work_x: 0,
            work_y: 0,
            work_w: 1920,
            work_h: 1040,
            dpi_scale: 1.0,
            aspect_class: "standard".to_string(),
        }]);
    }
    state.helper.monitors().await
}

#[tauri::command]
pub async fn roblox_minimize_inactive(
    state: State<'_, Arc<AppState>>,
) -> Result<MinimizedResponse, String> {
    if !state.helper.is_ready() {
        return Ok(MinimizedResponse { minimized: 0 });
    }
    let targets: Vec<(String, u32)> = state
        .instances
        .read()
        .values()
        .filter(|i| !i.is_foreground && !i.hidden && !i.minimized)
        .map(|i| (i.account_id.clone(), i.pid))
        .collect();

    let mut minimized = 0usize;
    let mut minimized_ids = Vec::new();
    for (aid, pid) in targets {
        if state
            .helper
            .window_action(pid, "min", None, None)
            .await
            .unwrap_or(false)
        {
            minimized += 1;
            minimized_ids.push(aid);
        }
    }

    if !minimized_ids.is_empty() {
        {
            let mut map = state.instances.write();
            for aid in &minimized_ids {
                if let Some(inst) = map.get_mut(aid) {
                    inst.minimized = true;
                }
            }
        }
        state.emit_instances();
        state.push_log(
            "NATIVE",
            "info",
            format!("Minimized {minimized} inactive background instance(s)"),
            "",
        );
    }

    Ok(MinimizedResponse { minimized })
}

#[tauri::command]
pub async fn roblox_untile(state: State<'_, Arc<AppState>>) -> Result<RestoredResponse, String> {
    let restored = state.helper.untile().await?;
    state.push_log("NATIVE", "info", format!("Untiled {restored} window(s)"), "");
    Ok(RestoredResponse { restored })
}

#[tauri::command]
pub async fn roblox_previews(
    state: State<'_, Arc<AppState>>,
) -> Result<HashMap<String, String>, String> {
    let pairs: Vec<(String, u32)> = state
        .instances
        .read()
        .iter()
        .map(|(aid, inst)| (aid.clone(), inst.pid))
        .collect();

    let mut out = HashMap::new();
    if !state.helper.is_ready() {
        return Ok(out);
    }

    for (aid, pid) in pairs {
        if let Ok(res) = state.helper.preview(pid, 240, 48).await {
            if res == "MIN" || res == "BLANK" {
                out.insert(aid, res);
            } else if !res.is_empty() {
                out.insert(aid, format!("data:image/jpeg;base64,{res}"));
            }
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn roblox_set_volume(
    state: State<'_, Arc<AppState>>,
    percent: u32,
) -> Result<ChangedResponse, String> {
    let clamped = percent.min(100);
    {
        let mut s = state.settings.write();
        s.master_volume = clamped;
        let _ = storage::save_settings(&s);
    }
    let changed = if state.helper.is_ready() {
        state.helper.set_volume(clamped).await.unwrap_or(0)
    } else {
        0
    };
    Ok(ChangedResponse { changed })
}

#[tauri::command]
pub fn roblox_trim_memory(
    state: State<'_, Arc<AppState>>,
    account_id: Option<String>,
) -> TrimmedResponse {
    let pids: Vec<u32> = {
        let map = state.instances.read();
        match account_id {
            Some(ref id) if !id.is_empty() => map.get(id).map(|i| vec![i.pid]).unwrap_or_default(),
            _ => map.values().map(|i| i.pid).collect(),
        }
    };
    let mut trimmed = 0usize;
    for pid in pids {
        if sysstats::trim_process_memory(pid) {
            trimmed += 1;
        }
    }
    if trimmed > 0 {
        state.push_log("SYSTEM", "info", format!("Trimmed working set RAM on {trimmed} instance(s)"), "");
    }
    TrimmedResponse { trimmed }
}

#[tauri::command]
pub fn roblox_set_priority(
    state: State<'_, Arc<AppState>>,
    account_id: String,
    priority: String,
) -> bool {
    let pid = state.instances.read().get(&account_id).map(|i| i.pid);
    if let Some(p) = pid {
        let is_eco = priority.trim().eq_ignore_ascii_case("efficiency");
        let ok = sysstats::set_process_priority(p, &priority);
        let _ = sysstats::set_process_efficiency_mode(p, is_eco);
        if ok {
            if let Some(inst) = state.instances.write().get_mut(&account_id) {
                inst.cpu_priority = priority.clone();
            }
            state.emit_instances();
            state.push_log("SYSTEM", "info", format!("Set PID {p} priority to {priority}"), "");
        }
        ok
    } else {
        false
    }
}

#[tauri::command]
pub fn roblox_list_installs(state: State<'_, Arc<AppState>>) -> Vec<RobloxInstall> {
    let custom = state.settings.read().custom_install_path.clone();
    launcher::detect_roblox_installs(&custom)
}

#[tauri::command]
pub fn roblox_clear_cache(state: State<'_, Arc<AppState>>) -> Result<FreedMbResponse, String> {
    let freed_mb = launcher::clear_roblox_cache()?;
    state.push_log("SYSTEM", "info", format!("Cleared Roblox cache ({freed_mb:.2} MB freed)"), "");
    Ok(FreedMbResponse { freed_mb })
}

// ── Mixer (FPS, Graphics & FastFlags) ───────────────────────────────────────

#[tauri::command]
pub fn mixer_read(state: State<'_, Arc<AppState>>) -> MixerSnapshot {
    let settings = state.settings.read();
    mixer::read_mixer_snapshot(&settings)
}

#[tauri::command]
pub fn mixer_apply_graphics(
    state: State<'_, Arc<AppState>>,
    auto: bool,
    level: u32,
) -> Result<(), String> {
    let clamped = level.clamp(1, 21);
    mixer::apply_graphics_xml(auto, clamped)?;
    {
        let mut s = state.settings.write();
        s.graphics_auto = auto;
        s.graphics_level = clamped;
        let _ = storage::save_settings(&s);
    }
    state.push_log(
        "SYSTEM",
        "info",
        if auto {
            "Applied Roblox graphics: Auto".to_string()
        } else {
            format!("Applied Roblox graphics quality level {clamped}")
        },
        "",
    );
    Ok(())
}

#[tauri::command]
pub fn mixer_apply_fps(
    state: State<'_, Arc<AppState>>,
    unlimited: bool,
    cap: u32,
    lock_guard: bool,
) -> Result<(), String> {
    let clamped = cap.clamp(5, 240);
    let custom = state.settings.read().custom_install_path.clone();
    mixer::apply_fps_xml_and_fflags(unlimited, clamped, &custom)?;
    *state.last_launched_fps.lock() = Some((unlimited, clamped));
    {
        let mut s = state.settings.write();
        s.fps_unlimited = unlimited;
        s.fps_cap = clamped;
        s.fps_lock_guard = lock_guard;
        let _ = storage::save_settings(&s);
    }
    state.push_log(
        "SYSTEM",
        "info",
        if unlimited {
            "Applied FPS target: Unlimited".to_string()
        } else {
            format!("Applied FPS cap: {clamped} (guard={lock_guard})")
        },
        "",
    );
    Ok(())
}

#[tauri::command]
pub fn fflags_read(state: State<'_, Arc<AppState>>) -> FFlagsResponse {
    let custom = state.settings.read().custom_install_path.clone();
    FFlagsResponse {
        active: mixer::read_fflags_map(&custom),
        presets: mixer::fflag_presets(),
    }
}

#[tauri::command]
pub fn fflags_write(
    state: State<'_, Arc<AppState>>,
    flags: Map<String, Value>,
) -> Result<(), String> {
    let custom = state.settings.read().custom_install_path.clone();
    mixer::write_fflags_map(&custom, &flags)?;
    state.push_log(
        "SYSTEM",
        "info",
        format!("Wrote {} FastFlag(s) to ClientAppSettings.json", flags.len()),
        "",
    );
    Ok(())
}

// ── Games Explorer & Server Browser ─────────────────────────────────────────

#[tauri::command]
pub async fn games_charts(
    state: State<'_, Arc<AppState>>,
    sort: Option<String>,
    query: Option<String>,
) -> Result<Vec<GameItem>, String> {
    let s = sort.unwrap_or_else(|| "popular".to_string());
    Ok(roblox_api::fetch_games_charts(&state.http, &s, query.as_deref()).await)
}

#[tauri::command]
pub async fn games_servers(
    state: State<'_, Arc<AppState>>,
    place_id: String,
    cursor: Option<String>,
    sort_order: Option<String>,
    exclude_full: Option<bool>,
    limit: Option<u32>,
) -> Result<ServerListResponse, String> {
    roblox_api::fetch_public_servers(
        &state.http,
        &place_id,
        cursor.as_deref(),
        sort_order.as_deref(),
        exclude_full,
        limit,
    )
    .await
}

#[tauri::command]
pub async fn games_resolve_target(
    state: State<'_, Arc<AppState>>,
    input: String,
) -> Result<ResolvedTarget, String> {
    let auth_cookie = if !state.vault.read().locked {
        state
            .accounts
            .read()
            .iter()
            .find(|a| !a.cookie.trim().is_empty())
            .map(|a| a.cookie.clone())
    } else {
        None
    };
    roblox_api::resolve_target(&state.http, &input, auth_cookie.as_deref()).await
}

// ── Tracking (Discord Webhook) ──────────────────────────────────────────────

#[tauri::command]
pub async fn tracking_test_webhook(
    state: State<'_, Arc<AppState>>,
    url: String,
) -> Result<OkMessageResponse, String> {
    let (ok, message) = tracking::test_webhook(&state.http, &url).await?;
    state.push_log(
        "WEBHOOK",
        if ok { "info" } else { "warn" },
        message.clone(),
        "",
    );
    Ok(OkMessageResponse { ok, message })
}

#[tauri::command]
pub async fn tracking_capture_preview(
    state: State<'_, Arc<AppState>>,
    account_id: String,
) -> Result<String, String> {
    let pid = state
        .instances
        .read()
        .get(&account_id)
        .map(|i| i.pid)
        .ok_or_else(|| "Instance is not running".to_string())?;

    let b64 = state.helper.capture(pid, None).await?;
    Ok(format!("data:image/png;base64,{b64}"))
}

#[tauri::command]
pub async fn tracking_capture_and_send(
    state: State<'_, Arc<AppState>>,
    account_id: String,
    webhook_url: Option<String>,
    crop_region: Option<CropRegion>,
) -> Result<OkMessageResponse, String> {
    let (ok, message) =
        tracking::capture_and_send(&state, &account_id, webhook_url, crop_region).await?;
    Ok(OkMessageResponse { ok, message })
}

// ── Telemetry ───────────────────────────────────────────────────────────────

#[tauri::command]
pub fn system_stats(state: State<'_, Arc<AppState>>) -> SystemStats {
    let running_count = state.instances.read().len();
    let helper_ready = state.helper.is_ready();
    let mutex_held = state.helper.is_mutex_held();
    state
        .sampler
        .lock()
        .collect(running_count, helper_ready, mutex_held)
}

// ── V2 Auth: Quick Login (Code/QR) & Native Browser Login ───────────────────

#[tauri::command]
pub async fn auth_quick_login_create(
    state: State<'_, Arc<AppState>>,
) -> Result<QuickLoginCreateResponse, String> {
    auth::quick_login_create(&state).await
}

#[tauri::command]
pub async fn auth_quick_login_poll(
    state: State<'_, Arc<AppState>>,
    code: String,
    private_key: String,
) -> Result<QuickLoginPollResponse, String> {
    auth::quick_login_poll(&state, &code, &private_key).await
}

#[tauri::command]
pub async fn auth_quick_login_cancel(
    state: State<'_, Arc<AppState>>,
    code: String,
    private_key: String,
) -> Result<(), String> {
    auth::quick_login_cancel(&state, &code, &private_key).await
}

#[tauri::command]
pub async fn auth_browser_login_start(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<BrowserLoginStartResponse, String> {
    auth::browser_login_start(app, Arc::clone(&*state)).await
}

#[tauri::command]
pub fn auth_browser_login_cancel(app: AppHandle, state: State<'_, Arc<AppState>>) {
    auth::browser_login_cancel(&app, &state);
}

// ── V2 Anti-Overload & Manual Relaunch ──────────────────────────────────────

#[tauri::command]
pub async fn perf_set_anti_overload(
    state: State<'_, Arc<AppState>>,
    enabled: bool,
) -> Result<AppSettings, String> {
    governor::set_anti_overload_mode(&state, enabled).await
}

#[tauri::command]
pub async fn perf_set_headless(
    state: State<'_, Arc<AppState>>,
    enabled: bool,
) -> Result<AppSettings, String> {
    governor::set_headless_mode(&state, enabled).await
}

#[tauri::command]
pub async fn perf_set_ram_lock(
    state: State<'_, Arc<AppState>>,
    enabled: bool,
    target_mb: Option<u32>,
) -> Result<AppSettings, String> {
    governor::set_ram_lock(&state, enabled, target_mb).await
}

#[tauri::command]
pub fn perf_clear_ram_cache(
    state: State<'_, Arc<AppState>>,
) -> Result<RamCacheClearResponse, String> {
    let settings = state.settings.read().clone();
    let accounts = state.accounts.read().clone();
    let fallback_cap = settings.ram_lock_mb.clamp(200, 400);
    let now_ts = chrono::Utc::now().timestamp();
    let pid_caps: Vec<(u32, u32)> = state
        .instances
        .read()
        .values()
        .map(|i| {
            let per_acc = accounts
                .iter()
                .find(|a| a.id == i.account_id)
                .and_then(|a| a.ram_limit_mb);
            let uptime_sec = (now_ts - i.started_at).max(0);
            let cap = governor::effective_ram_cap_mb(&settings, per_acc, i.is_foreground, uptime_sec)
                .unwrap_or(fallback_cap);
            (i.pid, cap)
        })
        .collect();

    let res = sysstats::clear_system_ram_cache(&pid_caps);
    state.push_log(
        "SYSTEM",
        if res.cleared_standby { "info" } else { "warn" },
        res.message.clone(),
        format!("trimmed={}", res.trimmed_instances),
    );
    Ok(res)
}

#[tauri::command]
pub async fn roblox_relaunch(
    state: State<'_, Arc<AppState>>,
    account_id: String,
) -> Result<RunningInstance, String> {
    launcher::relaunch_account(&state, &account_id).await
}

#[tauri::command]
pub async fn roblox_hop_server(
    state: State<'_, Arc<AppState>>,
    account_id: String,
    place_id: String,
    job_id: String,
) -> Result<RunningInstance, String> {
    launcher::hop_account(&state, &account_id, place_id, job_id).await
}

#[tauri::command]
pub async fn roblox_hop_squad(
    state: State<'_, Arc<AppState>>,
    account_ids: Vec<String>,
    place_id: String,
    job_id: String,
) -> Result<QueuedResponse, String> {
    if state.vault.read().locked {
        return Err("Vault is locked — unlock Frieren Manager first".to_string());
    }
    if account_ids.is_empty() {
        return Err("Hãy chọn ít nhất 1 tài khoản trong đội hình.".to_string());
    }
    let (clean_place, clean_job) = launcher::validate_hop_target(&place_id, &job_id)?;
    let mut unique_ids = Vec::new();
    for id in account_ids {
        if !unique_ids.contains(&id) {
            unique_ids.push(id);
        }
    }
    let queued = unique_ids.len();
    let stagger = state.settings.read().launch_stagger_ms.max(800);
    let st = Arc::clone(&*state);

    st.push_log(
        "LAUNCH",
        "info",
        format!("Squad hop queued for {queued} account(s) -> Place {clean_place}"),
        format!("jobId={clean_job}"),
    );

    tokio::spawn(async move {
        for (idx, aid) in unique_ids.iter().enumerate() {
            if idx > 0 {
                tokio::time::sleep(Duration::from_millis(stagger)).await;
                launcher::wait_for_launch_cpu_guard(&st).await;
            }
            if let Err(err) =
                launcher::hop_account(&st, aid, clean_place.clone(), clean_job.clone()).await
            {
                st.push_log(
                    "ERR",
                    "error",
                    format!("Squad hop failed: {err}"),
                    format!("accountId={aid}"),
                );
            }
        }
    });

    Ok(QueuedResponse { queued })
}

#[tauri::command]
pub async fn roblox_resolve_user(
    state: State<'_, Arc<AppState>>,
    input: String,
) -> Result<roblox_api::ResolvedUser, String> {
    roblox_api::resolve_user_identifier(&state.http, &input).await
}

#[tauri::command]
pub async fn roblox_follow_user(
    state: State<'_, Arc<AppState>>,
    account_ids: Vec<String>,
    target_user_id: u64,
) -> Result<QueuedResponse, String> {
    if state.vault.read().locked {
        return Err("Vault is locked — unlock Frieren Manager first".to_string());
    }
    if target_user_id == 0 {
        return Err("Target UserId không hợp lệ.".to_string());
    }
    // Automatically skip the target leader account itself so we never close/self-follow it
    let accounts_snapshot = state.accounts.read().clone();
    let mut follower_ids = Vec::new();
    for id in account_ids {
        if follower_ids.contains(&id) {
            continue;
        }
        let is_self = accounts_snapshot
            .iter()
            .find(|a| a.id == id)
            .map(|a| a.user_id == target_user_id)
            .unwrap_or(false);
        if !is_self {
            follower_ids.push(id);
        }
    }
    if follower_ids.is_empty() {
        return Err(
            "Không có tài khoản phụ nào khác Acc chính để Follow. Hãy chọn thêm tài khoản trong đội hình.".to_string(),
        );
    }

    let queued = follower_ids.len();
    let stagger = state.settings.read().launch_stagger_ms.max(800);
    let st = Arc::clone(&*state);

    st.push_log(
        "LAUNCH",
        "info",
        format!("Follow User queued: {queued} account(s) -> User #{target_user_id}"),
        format!("targetUserId={target_user_id}"),
    );

    tokio::spawn(async move {
        for (idx, aid) in follower_ids.iter().enumerate() {
            if idx > 0 {
                tokio::time::sleep(Duration::from_millis(stagger)).await;
                launcher::wait_for_launch_cpu_guard(&st).await;
            }
            if let Err(err) = launcher::follow_user_account(&st, aid, target_user_id).await {
                st.push_log(
                    "ERR",
                    "error",
                    format!("Follow User failed: {err}"),
                    format!("accountId={aid}"),
                );
            }
        }
    });

    Ok(QueuedResponse { queued })
}

#[tauri::command]
pub async fn roblox_hop_target(
    state: State<'_, Arc<AppState>>,
    account_ids: Vec<String>,
    place_id: Option<String>,
    server_link: Option<String>,
) -> Result<QueuedResponse, String> {
    if state.vault.read().locked {
        return Err("Vault is locked — unlock Frieren Manager first".to_string());
    }
    if account_ids.is_empty() {
        return Err("Hãy chọn ít nhất 1 tài khoản.".to_string());
    }
    if let Some(ref p) = place_id {
        if launcher::is_restricted_subplace(p) {
            return Err(
                "Roblox chặn vào trực tiếp subplace Sea 2/Sea 3 (Error Code 524). Hãy dùng Root Place 2753915549 hoặc Follow Acc chính.".to_string(),
            );
        }
    }
    let mut unique_ids = Vec::new();
    for id in account_ids {
        if !unique_ids.contains(&id) {
            unique_ids.push(id);
        }
    }
    let queued = unique_ids.len();
    let stagger = state.settings.read().launch_stagger_ms.max(800);
    let st = Arc::clone(&*state);

    tokio::spawn(async move {
        for (idx, aid) in unique_ids.iter().enumerate() {
            if idx > 0 {
                tokio::time::sleep(Duration::from_millis(stagger)).await;
                launcher::wait_for_launch_cpu_guard(&st).await;
            }
            if let Err(err) =
                launcher::hop_account_target(&st, aid, place_id.clone(), server_link.clone()).await
            {
                st.push_log(
                    "ERR",
                    "error",
                    format!("Hop target failed: {err}"),
                    format!("accountId={aid}"),
                );
            }
        }
    });

    Ok(QueuedResponse { queued })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{AppSettings, VaultRuntime};

    #[test]
    fn stop_one_instance_does_not_deadlock_on_emit() {
        let state = Arc::new(AppState::new(
            Vec::new(),
            Vec::new(),
            AppSettings::default(),
            VaultRuntime::default(),
        ));
        state.instances.write().insert(
            "acc-1".to_string(),
            RunningInstance {
                account_id: "acc-1".to_string(),
                pid: 0, // non-existent PID, terminate_process returns false safely
                started_at: 0,
                hidden: false,
                minimized: false,
                ram_mb: 120,
                status: "running".to_string(),
                health: "healthy".to_string(),
                crash_count: 0,
                relaunch_count: 0,
                last_crash_reason: String::new(),
                is_foreground: true,
                cpu_priority: "normal".to_string(),
            },
        );

        let stopped_pid = stop_one_instance(&state, "acc-1");
        assert_eq!(stopped_pid, Some(0));
        assert!(state.instances.read().is_empty());
        assert_eq!(state.account_generation("acc-1"), 1);
    }
}
