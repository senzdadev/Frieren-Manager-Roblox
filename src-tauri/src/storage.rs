use std::fs;
use std::path::{Path, PathBuf};

use chrono::Utc;
use serde::{Deserialize, Serialize};

use crate::crypto::{self, VaultEnvelope};
use crate::state::{
    normalize_window_mode, AccountGroup, AppSettings, AppState, StoredAccount, VaultRuntime,
};

const APP_FOLDER_NAME: &str = "FrierenManager";
const VAULT_FILE: &str = "accounts.vault";
const GROUPS_FILE: &str = "groups.json";
const SETTINGS_FILE: &str = "settings.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupPayload {
    pub version: u32,
    pub accounts: Vec<StoredAccount>,
    pub groups: Vec<AccountGroup>,
    pub settings: AppSettings,
}

pub fn data_dir() -> Result<PathBuf, String> {
    let base = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("USERPROFILE")
                .map(|p| PathBuf::from(p).join("AppData").join("Roaming"))
        })
        .ok_or_else(|| "Could not resolve APPDATA directory".to_string())?;
    let dir = base.join(APP_FOLDER_NAME);
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|e| format!("Failed to create app data dir: {e}"))?;
    }
    Ok(dir)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Create dir failed: {e}"))?;
    }
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, bytes).map_err(|e| format!("Write temp file failed: {e}"))?;
    if fs::rename(&tmp, path).is_err() {
        fs::write(path, bytes).map_err(|e| format!("Write file failed: {e}"))?;
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

pub fn load_settings() -> AppSettings {
    let Ok(dir) = data_dir() else {
        return AppSettings::default();
    };
    let path = dir.join(SETTINGS_FILE);
    let mut settings: AppSettings = match fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => AppSettings::default(),
    };
    settings.default_window_mode = normalize_window_mode(&settings.default_window_mode).to_string();
    settings.ram_lock_mb = settings.ram_lock_mb.clamp(200, 400);
    settings
}

pub fn save_settings(settings: &AppSettings) -> Result<(), String> {
    let dir = data_dir()?;
    let json = serde_json::to_vec_pretty(settings)
        .map_err(|e| format!("Serialize settings failed: {e}"))?;
    write_atomic(&dir.join(SETTINGS_FILE), &json)
}

pub fn load_groups() -> Vec<AccountGroup> {
    let Ok(dir) = data_dir() else {
        return Vec::new();
    };
    let path = dir.join(GROUPS_FILE);
    match fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

pub fn save_groups(groups: &[AccountGroup]) -> Result<(), String> {
    let dir = data_dir()?;
    let json = serde_json::to_vec_pretty(groups)
        .map_err(|e| format!("Serialize groups failed: {e}"))?;
    write_atomic(&dir.join(GROUPS_FILE), &json)
}

fn read_vault_envelope_at(path: &Path) -> Result<Option<VaultEnvelope>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let raw = fs::read_to_string(path).map_err(|e| format!("Read vault failed: {e}"))?;
    let env: VaultEnvelope =
        serde_json::from_str(&raw).map_err(|e| format!("Parse vault failed: {e}"))?;
    Ok(Some(env))
}

pub fn read_vault_envelope() -> Result<Option<VaultEnvelope>, String> {
    let dir = data_dir()?;
    read_vault_envelope_at(&dir.join(VAULT_FILE))
}

pub fn write_vault_envelope(env: &VaultEnvelope) -> Result<(), String> {
    let dir = data_dir()?;
    let json = serde_json::to_vec_pretty(env)
        .map_err(|e| format!("Serialize vault failed: {e}"))?;
    write_atomic(&dir.join(VAULT_FILE), &json)
}

/// Copies a corrupt or unreadable vault file to `accounts.vault.corrupt.<unix_ts>`
/// so user cookies are never silently overwritten.
pub fn backup_corrupt_vault_at(vault_path: &Path) -> Option<PathBuf> {
    if !vault_path.exists() {
        return None;
    }
    let ts = Utc::now().timestamp();
    let backup_name = format!("{VAULT_FILE}.corrupt.{ts}");
    let backup_path = vault_path.with_file_name(backup_name);
    if fs::copy(vault_path, &backup_path).is_ok() {
        Some(backup_path)
    } else {
        None
    }
}

pub fn load_initial_vault_from_dir(dir: &Path) -> (Vec<StoredAccount>, VaultRuntime) {
    let vault_path = dir.join(VAULT_FILE);
    if !vault_path.exists() {
        return (Vec::new(), VaultRuntime::default());
    }

    match read_vault_envelope_at(&vault_path) {
        Ok(Some(env)) => {
            if env.mode == "password" {
                let runtime = VaultRuntime {
                    locked: true,
                    has_password: true,
                    algorithm: env.algorithm.clone(),
                    key: None,
                    salt_b64: env.salt.clone(),
                    wrapped_key_b64: None,
                    load_error: None,
                };
                (Vec::new(), runtime)
            } else {
                match crypto::open_dpapi(&env) {
                    Ok((plain, key, wrapped)) => {
                        match serde_json::from_slice::<Vec<StoredAccount>>(&plain) {
                            Ok(mut accounts) => {
                                for acc in accounts.iter_mut() {
                                    acc.window_mode =
                                        normalize_window_mode(&acc.window_mode).to_string();
                                }
                                let runtime = VaultRuntime {
                                    locked: false,
                                    has_password: false,
                                    algorithm: crypto::ALGO_DPAPI.to_string(),
                                    key: Some(key),
                                    salt_b64: None,
                                    wrapped_key_b64: Some(wrapped),
                                    load_error: None,
                                };
                                (accounts, runtime)
                            }
                            Err(err) => {
                                let backup = backup_corrupt_vault_at(&vault_path);
                                let msg = format!(
                                    "Vault JSON corrupted ({err}). Backed up to {}",
                                    backup
                                        .as_ref()
                                        .and_then(|p| p.file_name())
                                        .and_then(|n| n.to_str())
                                        .unwrap_or("accounts.vault.corrupt")
                                );
                                let mut runtime = VaultRuntime::default();
                                runtime.load_error = Some(msg);
                                (Vec::new(), runtime)
                            }
                        }
                    }
                    Err(err) => {
                        let backup = backup_corrupt_vault_at(&vault_path);
                        let msg = format!(
                            "Could not decrypt DPAPI vault ({err}). Backed up to {}",
                            backup
                                .as_ref()
                                .and_then(|p| p.file_name())
                                .and_then(|n| n.to_str())
                                .unwrap_or("accounts.vault.corrupt")
                        );
                        let mut runtime = VaultRuntime::default();
                        runtime.load_error = Some(msg);
                        (Vec::new(), runtime)
                    }
                }
            }
        }
        Ok(None) => (Vec::new(), VaultRuntime::default()),
        Err(err) => {
            let backup = backup_corrupt_vault_at(&vault_path);
            let msg = format!(
                "Could not parse accounts.vault ({err}). Backed up to {}",
                backup
                    .as_ref()
                    .and_then(|p| p.file_name())
                    .and_then(|n| n.to_str())
                    .unwrap_or("accounts.vault.corrupt")
            );
            let mut runtime = VaultRuntime::default();
            runtime.load_error = Some(msg);
            (Vec::new(), runtime)
        }
    }
}

pub fn load_initial_vault() -> (Vec<StoredAccount>, VaultRuntime) {
    match data_dir() {
        Ok(dir) => load_initial_vault_from_dir(&dir),
        Err(_) => (Vec::new(), VaultRuntime::default()),
    }
}

pub fn persist_accounts(state: &AppState) -> Result<(), String> {
    let accounts = state.accounts.read().clone();
    let plain = serde_json::to_vec(&accounts)
        .map_err(|e| format!("Serialize accounts failed: {e}"))?;

    let mut vault = state.vault.write();
    if vault.locked {
        return Err("Vault is locked; unlock before saving accounts".to_string());
    }

    // Defensive guard: if vault had a load_error and accounts.vault still exists,
    // ensure a corrupt backup copy exists before overwriting.
    if vault.load_error.is_some() {
        if let Ok(dir) = data_dir() {
            let vp = dir.join(VAULT_FILE);
            if vp.exists() {
                let has_backup = fs::read_dir(&dir)
                    .ok()
                    .map(|entries| {
                        entries.flatten().any(|e| {
                            e.file_name()
                                .to_str()
                                .map(|n| n.starts_with("accounts.vault.corrupt."))
                                .unwrap_or(false)
                        })
                    })
                    .unwrap_or(false);
                if !has_backup {
                    let _ = backup_corrupt_vault_at(&vp);
                }
            }
        }
    }

    let env = if let Some(key) = vault.key {
        crypto::seal_with_cached_key(
            &plain,
            vault.has_password,
            &key,
            vault.salt_b64.clone(),
            vault.wrapped_key_b64.clone(),
        )?
    } else {
        let (env, key, wrapped) = crypto::seal_dpapi(&plain)?;
        vault.has_password = false;
        vault.algorithm = crypto::ALGO_DPAPI.to_string();
        vault.key = Some(key);
        vault.wrapped_key_b64 = Some(wrapped);
        vault.salt_b64 = None;
        env
    };

    write_vault_envelope(&env)?;
    vault.load_error = None;
    Ok(())
}

pub fn encode_backup_bundle(
    payload: &BackupPayload,
    password: Option<&str>,
) -> Result<String, String> {
    let plain = serde_json::to_vec(payload)
        .map_err(|e| format!("Serialize backup failed: {e}"))?;
    let clean_pw = password.map(|s| s.trim()).filter(|s| !s.is_empty());
    let env = if let Some(pw) = clean_pw {
        crypto::seal_password(&plain, pw)?.0
    } else {
        crypto::seal_dpapi(&plain)?.0
    };
    serde_json::to_string_pretty(&env).map_err(|e| format!("Encode backup envelope failed: {e}"))
}

pub fn decode_backup_bundle(
    raw_payload: &str,
    password: Option<&str>,
) -> Result<BackupPayload, String> {
    let env: VaultEnvelope = serde_json::from_str(raw_payload)
        .map_err(|e| format!("Invalid backup bundle JSON: {e}"))?;
    let plain = if env.mode == "password" {
        let pw = password
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "BACKUP_PASSWORD_REQUIRED".to_string())?;
        crypto::open_password(&env, pw)?.0
    } else if env.mode == "dpapi" {
        crypto::open_dpapi(&env)?.0
    } else {
        return Err("Unsupported backup encryption mode".to_string());
    };

    serde_json::from_slice(&plain).map_err(|e| format!("Corrupted backup payload: {e}"))
}

pub fn export_encrypted_backup(
    state: &AppState,
    password: Option<&str>,
) -> Result<String, String> {
    let vault = state.vault.read();
    if vault.locked {
        return Err("Unlock vault before exporting backup".to_string());
    }
    let payload = BackupPayload {
        version: 1,
        accounts: state.accounts.read().clone(),
        groups: state.groups.read().clone(),
        settings: state.settings.read().clone(),
    };
    encode_backup_bundle(&payload, password)
}

pub fn import_encrypted_backup(
    state: &AppState,
    raw_payload: &str,
    password: Option<&str>,
) -> Result<usize, String> {
    if state.vault.read().locked {
        return Err("Unlock vault before importing backup".to_string());
    }

    let mut backup = decode_backup_bundle(raw_payload, password)?;

    let mut imported = 0usize;
    {
        let mut accounts = state.accounts.write();
        for mut acc in backup.accounts {
            acc.window_mode = normalize_window_mode(&acc.window_mode).to_string();
            if let Some(existing) = accounts.iter_mut().find(|a| a.user_id == acc.user_id) {
                *existing = acc;
            } else {
                accounts.push(acc);
            }
            imported += 1;
        }
    }
    persist_accounts(state)?;

    if !backup.groups.is_empty() {
        let mut groups = state.groups.write();
        for grp in backup.groups {
            if let Some(existing) = groups.iter_mut().find(|g| g.id == grp.id) {
                *existing = grp;
            } else {
                groups.push(grp);
            }
        }
        save_groups(&groups)?;
    }

    // Restore settings cleanly with normalized window mode & clamped RAM lock
    backup.settings.default_window_mode =
        normalize_window_mode(&backup.settings.default_window_mode).to_string();
    backup.settings.ram_lock_mb = backup.settings.ram_lock_mb.clamp(200, 400);
    save_settings(&backup.settings)?;
    *state.settings.write() = backup.settings;

    Ok(imported)
}

pub fn clear_all_data(state: &AppState) -> Result<(), String> {
    let dir = data_dir()?;
    for name in [VAULT_FILE, GROUPS_FILE, SETTINGS_FILE] {
        let p = dir.join(name);
        if p.exists() {
            let _ = fs::remove_file(p);
        }
    }
    state.accounts.write().clear();
    state.groups.write().clear();
    *state.settings.write() = AppSettings::default();
    *state.vault.write() = VaultRuntime::default();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn password_backup_roundtrip_preserves_accounts_groups_and_settings() {
        let mut settings = AppSettings::default();
        settings.theme_preset = "zoltraak-void".to_string();
        settings.fps_cap = 144;
        settings.default_window_mode = "minimized".to_string();

        let payload = BackupPayload {
            version: 1,
            accounts: vec![StoredAccount {
                id: "acc-1".into(),
                user_id: 42,
                username: "frieren".into(),
                display_name: "Frieren".into(),
                avatar_url: String::new(),
                cookie: "secret_cookie".into(),
                place_id: "2753915549".into(),
                server_link: String::new(),
                job_id: String::new(),
                note: String::new(),
                fps_cap: Some(60),
                graphics_level: Some(2),
                window_mode: "hidden".into(),
                cpu_priority: "normal".into(),
                ram_limit_mb: None,
                auto_relaunch: true,
                track_auto: false,
                crop_region: None,
                created_at: 1700000000,
            }],
            groups: vec![AccountGroup {
                id: "grp-1".into(),
                name: "Farm".into(),
                color: "#67B8FF".into(),
                account_ids: vec!["acc-1".into()],
                place_id: "2753915549".into(),
                server_link: String::new(),
                stagger_ms: 3000,
            }],
            settings,
        };

        let bundle = encode_backup_bundle(&payload, Some("aureole-secret-99")).expect("encode");
        assert!(bundle.contains("\"mode\": \"password\""));

        // Missing password must return BACKUP_PASSWORD_REQUIRED
        let missing = decode_backup_bundle(&bundle, None);
        assert_eq!(missing.unwrap_err(), "BACKUP_PASSWORD_REQUIRED");

        // Wrong password must fail
        assert!(decode_backup_bundle(&bundle, Some("wrong-pw")).is_err());

        // Correct password restores accounts, groups, and settings
        let decoded = decode_backup_bundle(&bundle, Some("aureole-secret-99")).expect("decode");
        assert_eq!(decoded.accounts.len(), 1);
        assert_eq!(decoded.accounts[0].username, "frieren");
        assert_eq!(decoded.groups.len(), 1);
        assert_eq!(decoded.settings.theme_preset, "zoltraak-void");
        assert_eq!(decoded.settings.fps_cap, 144);
    }

    #[test]
    fn corrupt_vault_is_backed_up_and_reports_load_error() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "frieren_corrupt_vault_test_{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&tmp_dir).expect("create temp dir");
        let vault_path = tmp_dir.join(VAULT_FILE);
        fs::write(&vault_path, b"{ not valid json vault").expect("write corrupt vault");

        let (accounts, runtime) = load_initial_vault_from_dir(&tmp_dir);
        assert!(accounts.is_empty());
        assert!(runtime.load_error.is_some());

        let has_backup = fs::read_dir(&tmp_dir)
            .expect("read temp dir")
            .flatten()
            .any(|e| {
                e.file_name()
                    .to_str()
                    .map(|n| n.starts_with("accounts.vault.corrupt."))
                    .unwrap_or(false)
            });
        assert!(has_backup, "corrupt vault must be backed up before any overwrite");

        let _ = fs::remove_dir_all(&tmp_dir);
    }
}
