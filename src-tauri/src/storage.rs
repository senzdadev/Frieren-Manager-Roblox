use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::crypto::{self, VaultEnvelope};
use crate::state::{AccountGroup, AppSettings, AppState, StoredAccount, VaultRuntime};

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
        .or_else(|| std::env::var_os("USERPROFILE").map(|p| PathBuf::from(p).join("AppData").join("Roaming")))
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
    match fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => AppSettings::default(),
    }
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

pub fn read_vault_envelope() -> Result<Option<VaultEnvelope>, String> {
    let dir = data_dir()?;
    let path = dir.join(VAULT_FILE);
    if !path.exists() {
        return Ok(None);
    }
    let raw = fs::read_to_string(&path).map_err(|e| format!("Read vault failed: {e}"))?;
    let env: VaultEnvelope =
        serde_json::from_str(&raw).map_err(|e| format!("Parse vault failed: {e}"))?;
    Ok(Some(env))
}

pub fn write_vault_envelope(env: &VaultEnvelope) -> Result<(), String> {
    let dir = data_dir()?;
    let json = serde_json::to_vec_pretty(env)
        .map_err(|e| format!("Serialize vault failed: {e}"))?;
    write_atomic(&dir.join(VAULT_FILE), &json)
}

pub fn load_initial_vault() -> (Vec<StoredAccount>, VaultRuntime) {
    match read_vault_envelope() {
        Ok(Some(env)) => {
            if env.mode == "password" {
                let runtime = VaultRuntime {
                    locked: true,
                    has_password: true,
                    algorithm: env.algorithm.clone(),
                    key: None,
                    salt_b64: env.salt.clone(),
                    wrapped_key_b64: None,
                };
                (Vec::new(), runtime)
            } else {
                match crypto::open_dpapi(&env) {
                    Ok((plain, key, wrapped)) => {
                        let accounts: Vec<StoredAccount> =
                            serde_json::from_slice(&plain).unwrap_or_default();
                        let runtime = VaultRuntime {
                            locked: false,
                            has_password: false,
                            algorithm: crypto::ALGO_DPAPI.to_string(),
                            key: Some(key),
                            salt_b64: None,
                            wrapped_key_b64: Some(wrapped),
                        };
                        (accounts, runtime)
                    }
                    Err(_) => (Vec::new(), VaultRuntime::default()),
                }
            }
        }
        _ => (Vec::new(), VaultRuntime::default()),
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

    write_vault_envelope(&env)
}

pub fn export_encrypted_backup(state: &AppState) -> Result<String, String> {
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
    let plain = serde_json::to_vec(&payload)
        .map_err(|e| format!("Serialize backup failed: {e}"))?;
    let (env, _, _) = crypto::seal_dpapi(&plain)?;
    serde_json::to_string_pretty(&env).map_err(|e| format!("Encode backup envelope failed: {e}"))
}

pub fn import_encrypted_backup(state: &AppState, raw_payload: &str) -> Result<usize, String> {
    if state.vault.read().locked {
        return Err("Unlock vault before importing backup".to_string());
    }

    let env: VaultEnvelope = serde_json::from_str(raw_payload)
        .map_err(|e| format!("Invalid backup bundle JSON: {e}"))?;
    let plain = if env.mode == "dpapi" {
        crypto::open_dpapi(&env)?.0
    } else {
        return Err("Unsupported backup encryption mode".to_string());
    };

    let backup: BackupPayload = serde_json::from_slice(&plain)
        .map_err(|e| format!("Corrupted backup payload: {e}"))?;

    let mut imported = 0usize;
    {
        let mut accounts = state.accounts.write();
        for acc in backup.accounts {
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
