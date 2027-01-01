use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::Arc;

use chrono::Local;
use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::helper::NativeHelper;
use crate::sysstats::CpuGpuSampler;

pub const APP_VERSION: &str = "1.0.5";
pub const APP_NAME: &str = "Frieren Manager";
const MAX_LOGS: usize = 1000;

/// Canonicalize window mode strings across Frontend, Rust, and C# Helper.
/// Maps legacy aliases ("minimized" -> "min", "hidden" -> "hide").
pub fn normalize_window_mode(mode: &str) -> &'static str {
    match mode.trim().to_ascii_lowercase().as_str() {
        "min" | "minimized" => "min",
        "hide" | "hidden" => "hide",
        "small" => "small",
        _ => "normal",
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PerfModeSnapshot {
    pub anti_overload_mode: bool,
    pub efficiency_mode: bool,
    pub fps_unlimited: bool,
    pub fps_cap: u32,
    pub graphics_auto: bool,
    pub graphics_level: u32,
    pub master_volume: u32,
    pub default_window_mode: String,
    pub eco_target_ram_mb: u32,
    pub eco_ram_trim_sec: u32,
    pub auto_ram_trim: bool,
    pub background_cpu_mode: String,
    pub cpu_affinity_reserve_cores: bool,
    #[serde(default = "default_true")]
    pub equal_tab_mode: bool,
    #[serde(default)]
    pub prior_fflags: HashMap<String, Option<serde_json::Value>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstanceMetricDelta {
    pub account_id: String,
    pub pid: u32,
    pub ram_mb: u64,
    pub is_foreground: bool,
    pub cpu_priority: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CropRegion {
    pub x: f64,
    pub y: f64,
    #[serde(alias = "w")]
    pub width: f64,
    #[serde(alias = "h")]
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredAccount {
    pub id: String,
    pub user_id: u64,
    pub username: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub avatar_url: String,
    #[serde(default)]
    pub cookie: String,
    #[serde(default)]
    pub place_id: String,
    #[serde(default)]
    pub server_link: String,
    #[serde(default)]
    pub job_id: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub fps_cap: Option<u32>,
    #[serde(default)]
    pub graphics_level: Option<u32>,
    #[serde(default = "default_window_mode")]
    pub window_mode: String,
    #[serde(default = "default_cpu_priority")]
    pub cpu_priority: String,
    #[serde(default)]
    pub ram_limit_mb: Option<u32>,
    #[serde(default)]
    pub auto_relaunch: bool,
    #[serde(default)]
    pub track_auto: bool,
    #[serde(default)]
    pub crop_region: Option<CropRegion>,
    #[serde(default)]
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountPublic {
    pub id: String,
    pub user_id: u64,
    pub username: String,
    pub display_name: String,
    pub avatar_url: String,
    pub place_id: String,
    pub server_link: String,
    pub job_id: String,
    pub note: String,
    pub fps_cap: Option<u32>,
    pub graphics_level: Option<u32>,
    pub window_mode: String,
    pub cpu_priority: String,
    pub ram_limit_mb: Option<u32>,
    pub auto_relaunch: bool,
    pub track_auto: bool,
    pub crop_region: Option<CropRegion>,
    pub created_at: i64,
    pub has_cookie: bool,
}

impl From<&StoredAccount> for AccountPublic {
    fn from(a: &StoredAccount) -> Self {
        Self {
            id: a.id.clone(),
            user_id: a.user_id,
            username: a.username.clone(),
            display_name: a.display_name.clone(),
            avatar_url: a.avatar_url.clone(),
            place_id: a.place_id.clone(),
            server_link: a.server_link.clone(),
            job_id: a.job_id.clone(),
            note: a.note.clone(),
            fps_cap: a.fps_cap,
            graphics_level: a.graphics_level,
            window_mode: a.window_mode.clone(),
            cpu_priority: a.cpu_priority.clone(),
            ram_limit_mb: a.ram_limit_mb,
            auto_relaunch: a.auto_relaunch,
            track_auto: a.track_auto,
            crop_region: a.crop_region.clone(),
            created_at: a.created_at,
            has_cookie: !a.cookie.trim().is_empty(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountGroup {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default = "default_group_color")]
    pub color: String,
    #[serde(default)]
    pub account_ids: Vec<String>,
    #[serde(default)]
    pub place_id: String,
    #[serde(default)]
    pub server_link: String,
    #[serde(default = "default_group_stagger")]
    pub stagger_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default = "default_language")]
    pub language: String,
    #[serde(default = "default_true")]
    pub hide_to_tray: bool,
    #[serde(default = "default_true")]
    pub multi_instance: bool,
    #[serde(default = "default_true")]
    pub sign_in_lock: bool,
    #[serde(default = "default_true")]
    pub anti_afk_enabled: bool,
    #[serde(default = "default_anti_afk_interval")]
    pub anti_afk_interval_min: u32,
    #[serde(default = "default_anti_afk_key")]
    pub anti_afk_key: String,
    #[serde(default)]
    pub auto_relaunch: bool,
    #[serde(default = "default_launch_stagger")]
    pub launch_stagger_ms: u64,
    #[serde(default = "default_true")]
    pub adaptive_cpu: bool,
    #[serde(default)]
    pub auto_ram_trim: bool,
    #[serde(default = "default_ram_trim_interval")]
    pub ram_trim_interval_min: u32,
    #[serde(default)]
    pub auto_tile_on_launch: bool,
    #[serde(default = "default_window_mode")]
    pub default_window_mode: String,
    #[serde(default = "default_tile_width")]
    pub tile_width: u32,
    #[serde(default = "default_tile_height")]
    pub tile_height: u32,
    #[serde(default)]
    pub tile_corner: u32,
    #[serde(default = "default_tile_gap")]
    pub tile_gap: u32,
    #[serde(default = "default_tile_mode")]
    pub tile_mode: String,
    #[serde(default = "default_tile_monitor")]
    pub tile_monitor: i32,
    #[serde(default = "default_true")]
    pub graphics_auto: bool,
    #[serde(default = "default_graphics_level")]
    pub graphics_level: u32,
    #[serde(default)]
    pub fps_unlimited: bool,
    #[serde(default = "default_fps_cap")]
    pub fps_cap: u32,
    #[serde(default = "default_true")]
    pub fps_lock_guard: bool,
    #[serde(default)]
    pub master_volume: u32,
    #[serde(default)]
    pub webhook_url: String,
    #[serde(default = "default_tracking_interval")]
    pub tracking_interval_min: u32,
    #[serde(default = "default_theme_preset")]
    pub theme_preset: String,
    #[serde(default = "default_wallpaper")]
    pub wallpaper: String,
    #[serde(default = "default_backdrop_blur")]
    pub backdrop_blur: u32,
    #[serde(default = "default_backdrop_dim")]
    pub backdrop_dim: f64,
    #[serde(default = "default_motion_style")]
    pub motion_style: String,
    #[serde(default = "default_motion_speed")]
    pub motion_speed: f64,
    #[serde(default = "default_true")]
    pub mana_particles: bool,
    #[serde(default = "default_true")]
    pub cursor_spotlight: bool,
    #[serde(default)]
    pub reduced_motion: bool,
    #[serde(default)]
    pub custom_install_path: String,
    // V2 Performance Governor & Anti-Overload
    #[serde(default)]
    pub anti_overload_mode: bool,
    #[serde(default = "default_true")]
    pub efficiency_mode: bool,
    #[serde(default = "default_bg_cpu_mode")]
    pub background_cpu_mode: String,
    #[serde(default = "default_true")]
    pub cpu_affinity_reserve_cores: bool,
    #[serde(default = "default_farm_fps_cap")]
    pub farm_fps_cap: u32,
    #[serde(default = "default_eco_ram_trim_sec")]
    pub eco_ram_trim_sec: u32,
    #[serde(default = "default_eco_target_ram_mb")]
    pub eco_target_ram_mb: u32,
    #[serde(default = "default_launch_cpu_guard")]
    pub launch_cpu_guard_percent: u32,
    // V2 3-Layer Crash/Freeze/Disconnect Watchdog
    #[serde(default = "default_true")]
    pub crash_watchdog_enabled: bool,
    #[serde(default = "default_true")]
    pub freeze_detection_enabled: bool,
    #[serde(default = "default_freeze_timeout")]
    pub freeze_timeout_sec: u32,
    #[serde(default = "default_true")]
    pub disconnect_detection_enabled: bool,
    #[serde(default = "default_relaunch_delay")]
    pub relaunch_delay_sec: u32,
    #[serde(default = "default_relaunch_max_retries")]
    pub relaunch_max_retries: u32,
    #[serde(default)]
    pub crash_webhook_alert: bool,
    // V4 Headless (<100MB) & Personal GUI Customizer
    #[serde(default)]
    pub headless_mode: bool,
    #[serde(default)]
    pub custom_accent_hex: String,
    #[serde(default = "default_glass_opacity")]
    pub glass_opacity: f64,
    #[serde(default = "default_card_radius")]
    pub card_radius: u32,
    #[serde(default = "default_ui_scale")]
    pub ui_scale: f64,
    #[serde(default)]
    pub custom_brand_title: String,
    #[serde(default)]
    pub custom_wallpaper_data: String,
    // V5 Hard RAM Lock (200-400 MB)
    #[serde(default)]
    pub ram_lock_enabled: bool,
    #[serde(default = "default_ram_lock_mb")]
    pub ram_lock_mb: u32,
    // V9 CPU Hard Cap, Hybrid E-Cores & Background GPU Saver
    #[serde(default = "default_bg_cpu_cap_percent")]
    pub bg_cpu_cap_percent: u32,
    #[serde(default = "default_true")]
    pub prefer_e_cores_bg: bool,
    #[serde(default)]
    pub auto_minimize_bg_sec: u32,
    // V9.1 Equal Multi-Tab Parity Mode (uniform FPS across all visible tabs)
    #[serde(default = "default_true")]
    pub equal_tab_mode: bool,
    // V6 Snapshot for clean restore when toggling Headless / Anti-Overload OFF
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub perf_mode_snapshot: Option<PerfModeSnapshot>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            language: default_language(),
            hide_to_tray: true,
            multi_instance: true,
            sign_in_lock: true,
            anti_afk_enabled: true,
            anti_afk_interval_min: default_anti_afk_interval(),
            anti_afk_key: default_anti_afk_key(),
            auto_relaunch: false,
            launch_stagger_ms: default_launch_stagger(),
            adaptive_cpu: true,
            auto_ram_trim: false,
            ram_trim_interval_min: default_ram_trim_interval(),
            auto_tile_on_launch: false,
            default_window_mode: default_window_mode(),
            tile_width: default_tile_width(),
            tile_height: default_tile_height(),
            tile_corner: 0,
            tile_gap: default_tile_gap(),
            tile_mode: default_tile_mode(),
            tile_monitor: default_tile_monitor(),
            graphics_auto: true,
            graphics_level: default_graphics_level(),
            fps_unlimited: false,
            fps_cap: default_fps_cap(),
            fps_lock_guard: true,
            master_volume: 0,
            webhook_url: String::new(),
            tracking_interval_min: default_tracking_interval(),
            theme_preset: default_theme_preset(),
            wallpaper: default_wallpaper(),
            backdrop_blur: default_backdrop_blur(),
            backdrop_dim: default_backdrop_dim(),
            motion_style: default_motion_style(),
            motion_speed: default_motion_speed(),
            mana_particles: true,
            cursor_spotlight: true,
            reduced_motion: false,
            custom_install_path: String::new(),
            anti_overload_mode: false,
            efficiency_mode: true,
            background_cpu_mode: default_bg_cpu_mode(),
            cpu_affinity_reserve_cores: true,
            farm_fps_cap: default_farm_fps_cap(),
            eco_ram_trim_sec: default_eco_ram_trim_sec(),
            eco_target_ram_mb: default_eco_target_ram_mb(),
            launch_cpu_guard_percent: default_launch_cpu_guard(),
            crash_watchdog_enabled: true,
            freeze_detection_enabled: true,
            freeze_timeout_sec: default_freeze_timeout(),
            disconnect_detection_enabled: true,
            relaunch_delay_sec: default_relaunch_delay(),
            relaunch_max_retries: default_relaunch_max_retries(),
            crash_webhook_alert: false,
            headless_mode: false,
            custom_accent_hex: String::new(),
            glass_opacity: default_glass_opacity(),
            card_radius: default_card_radius(),
            ui_scale: default_ui_scale(),
            custom_brand_title: String::new(),
            custom_wallpaper_data: String::new(),
            ram_lock_enabled: false,
            ram_lock_mb: default_ram_lock_mb(),
            bg_cpu_cap_percent: default_bg_cpu_cap_percent(),
            prefer_e_cores_bg: true,
            auto_minimize_bg_sec: 0,
            equal_tab_mode: true,
            perf_mode_snapshot: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunningInstance {
    pub account_id: String,
    pub pid: u32,
    pub started_at: i64,
    pub hidden: bool,
    pub minimized: bool,
    pub ram_mb: u64,
    pub status: String,
    #[serde(default = "default_health")]
    pub health: String,
    #[serde(default)]
    pub crash_count: u32,
    #[serde(default)]
    pub relaunch_count: u32,
    #[serde(default)]
    pub last_crash_reason: String,
    #[serde(default)]
    pub is_foreground: bool,
    #[serde(default = "default_cpu_priority")]
    pub cpu_priority: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemStats {
    pub cpu_percent: f64,
    pub ram_percent: f64,
    pub ram_used_gb: f64,
    pub ram_total_gb: f64,
    pub gpu_percent: f64,
    pub running_count: usize,
    pub helper_ready: bool,
    pub mutex_held: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub id: u64,
    pub timestamp: String,
    pub category: String,
    pub level: String,
    pub message: String,
    pub meta: String,
}

#[derive(Debug, Clone)]
pub struct VaultRuntime {
    pub locked: bool,
    pub has_password: bool,
    pub algorithm: String,
    pub key: Option<[u8; 32]>,
    pub salt_b64: Option<String>,
    pub wrapped_key_b64: Option<String>,
    pub load_error: Option<String>,
}

impl Default for VaultRuntime {
    fn default() -> Self {
        Self {
            locked: false,
            has_password: false,
            algorithm: "AES-256-GCM+DPAPI".to_string(),
            key: None,
            salt_b64: None,
            wrapped_key_b64: None,
            load_error: None,
        }
    }
}

pub struct AppState {
    pub accounts: RwLock<Vec<StoredAccount>>,
    pub groups: RwLock<Vec<AccountGroup>>,
    pub settings: RwLock<AppSettings>,
    pub instances: RwLock<HashMap<String, RunningInstance>>,
    pub logs: Mutex<VecDeque<LogEntry>>,
    pub log_seq: AtomicU64,
    pub vault: RwLock<VaultRuntime>,
    pub helper: Arc<NativeHelper>,
    pub http: reqwest::Client,
    pub sampler: Mutex<CpuGpuSampler>,
    pub app_handle: RwLock<Option<AppHandle>>,
    pub intentional_stops: Mutex<HashSet<String>>,
    pub account_generations: Mutex<HashMap<String, u64>>,
    pub relaunch_history: Mutex<HashMap<String, Vec<i64>>>,
    pub crash_stats: Mutex<HashMap<String, (u32, u32, String)>>,
    pub browser_login_cancel: Arc<AtomicBool>,
    pub login_window_seq: AtomicU64,
    pub active_login_label: Mutex<Option<String>>,
    pub last_launched_fps: Mutex<Option<(bool, u32)>>,
    pub launch_mutex: tokio::sync::Mutex<()>,
    pub batch_launch_gen: AtomicU64,
    pub last_kill_all_ts: AtomicI64,
    pub relaunch_semaphore: Arc<tokio::sync::Semaphore>,
    pub recent_incident_ts: Mutex<Vec<i64>>,
}

impl AppState {
    pub fn new(
        accounts: Vec<StoredAccount>,
        groups: Vec<AccountGroup>,
        settings: AppSettings,
        vault: VaultRuntime,
    ) -> Self {
        let http = reqwest::Client::builder()
            .user_agent("FrierenManager/1.0 (+https://roblox.com)")
            .timeout(std::time::Duration::from_secs(20))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            accounts: RwLock::new(accounts),
            groups: RwLock::new(groups),
            settings: RwLock::new(settings),
            instances: RwLock::new(HashMap::new()),
            logs: Mutex::new(VecDeque::with_capacity(MAX_LOGS)),
            log_seq: AtomicU64::new(1),
            vault: RwLock::new(vault),
            helper: Arc::new(NativeHelper::new()),
            http,
            sampler: Mutex::new(CpuGpuSampler::new()),
            app_handle: RwLock::new(None),
            intentional_stops: Mutex::new(HashSet::new()),
            account_generations: Mutex::new(HashMap::new()),
            relaunch_history: Mutex::new(HashMap::new()),
            crash_stats: Mutex::new(HashMap::new()),
            browser_login_cancel: Arc::new(AtomicBool::new(false)),
            login_window_seq: AtomicU64::new(0),
            active_login_label: Mutex::new(None),
            last_launched_fps: Mutex::new(None),
            launch_mutex: tokio::sync::Mutex::new(()),
            batch_launch_gen: AtomicU64::new(0),
            last_kill_all_ts: AtomicI64::new(0),
            relaunch_semaphore: Arc::new(tokio::sync::Semaphore::new(1)),
            recent_incident_ts: Mutex::new(Vec::new()),
        }
    }

    pub fn bump_batch_generation(&self) -> u64 {
        self.batch_launch_gen
            .fetch_add(1, Ordering::SeqCst)
            .wrapping_add(1)
    }

    pub fn batch_generation(&self) -> u64 {
        self.batch_launch_gen.load(Ordering::SeqCst)
    }

    pub fn bump_account_generation(&self, account_id: &str) -> u64 {
        let mut map = self.account_generations.lock();
        let next = map.get(account_id).copied().unwrap_or(0).wrapping_add(1);
        map.insert(account_id.to_string(), next);
        next
    }

    pub fn account_generation(&self, account_id: &str) -> u64 {
        self.account_generations
            .lock()
            .get(account_id)
            .copied()
            .unwrap_or(0)
    }

    pub fn set_app_handle(&self, handle: AppHandle) {
        *self.app_handle.write() = Some(handle);
    }

    pub fn push_log(
        &self,
        category: &str,
        level: &str,
        message: impl Into<String>,
        meta: impl Into<String>,
    ) {
        let entry = LogEntry {
            id: self.log_seq.fetch_add(1, Ordering::Relaxed),
            timestamp: Local::now().format("%H:%M:%S%.3f").to_string(),
            category: category.to_string(),
            level: level.to_string(),
            message: message.into(),
            meta: meta.into(),
        };

        {
            let mut logs = self.logs.lock();
            if logs.len() >= MAX_LOGS {
                logs.pop_front();
            }
            logs.push_back(entry.clone());
        }

        if let Some(handle) = self.app_handle.read().as_ref() {
            let _ = handle.emit("log-entry", &entry);
        }
    }

    pub fn emit_instances(&self) {
        let list: Vec<RunningInstance> = self.instances.read().values().cloned().collect();
        if let Some(handle) = self.app_handle.read().as_ref() {
            let _ = handle.emit("instances-updated", &list);
        }
    }

    pub fn emit_instance_metrics(&self) {
        let deltas: Vec<InstanceMetricDelta> = self
            .instances
            .read()
            .values()
            .map(|i| InstanceMetricDelta {
                account_id: i.account_id.clone(),
                pid: i.pid,
                ram_mb: i.ram_mb,
                is_foreground: i.is_foreground,
                cpu_priority: i.cpu_priority.clone(),
            })
            .collect();
        if let Some(handle) = self.app_handle.read().as_ref() {
            let _ = handle.emit("instances-metrics", &deltas);
        }
    }

    pub fn emit_helper_status(&self, message: impl Into<String>) {
        let payload = serde_json::json!({
            "ready": self.helper.is_ready(),
            "mutexHeld": self.helper.is_mutex_held(),
            "message": message.into(),
        });
        if let Some(handle) = self.app_handle.read().as_ref() {
            let _ = handle.emit("helper-status", payload);
        }
    }
}

fn default_true() -> bool {
    true
}
fn default_language() -> String {
    "vi".to_string()
}
fn default_window_mode() -> String {
    "normal".to_string()
}
fn default_cpu_priority() -> String {
    "normal".to_string()
}
fn default_group_color() -> String {
    "#67B8FF".to_string()
}
fn default_group_stagger() -> u64 {
    3500
}
fn default_anti_afk_interval() -> u32 {
    17
}
fn default_anti_afk_key() -> String {
    "Shift".to_string()
}
fn default_launch_stagger() -> u64 {
    3000
}
fn default_ram_trim_interval() -> u32 {
    15
}
fn default_tile_width() -> u32 {
    420
}
fn default_tile_height() -> u32 {
    260
}
fn default_tile_gap() -> u32 {
    6
}
fn default_tile_mode() -> String {
    "auto".to_string()
}
fn default_tile_monitor() -> i32 {
    -1
}
fn default_bg_cpu_cap_percent() -> u32 {
    15
}
fn default_graphics_level() -> u32 {
    3
}
fn default_fps_cap() -> u32 {
    60
}
fn default_tracking_interval() -> u32 {
    5
}
fn default_theme_preset() -> String {
    "aureole-twilight".to_string()
}
fn default_wallpaper() -> String {
    "frieren-meadow.jpg".to_string()
}
fn default_backdrop_blur() -> u32 {
    4
}
fn default_backdrop_dim() -> f64 {
    0.48
}
fn default_motion_style() -> String {
    "liquid-slide".to_string()
}
fn default_motion_speed() -> f64 {
    1.0
}
fn default_bg_cpu_mode() -> String {
    "efficiency".to_string()
}
fn default_farm_fps_cap() -> u32 {
    15
}
fn default_eco_ram_trim_sec() -> u32 {
    20
}
fn default_eco_target_ram_mb() -> u32 {
    185
}
fn default_launch_cpu_guard() -> u32 {
    88
}
fn default_freeze_timeout() -> u32 {
    45
}
fn default_relaunch_delay() -> u32 {
    5
}
fn default_relaunch_max_retries() -> u32 {
    5
}
fn default_health() -> String {
    "healthy".to_string()
}
fn default_glass_opacity() -> f64 {
    0.64
}
fn default_card_radius() -> u32 {
    14
}
fn default_ui_scale() -> f64 {
    1.0
}
fn default_ram_lock_mb() -> u32 {
    200
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_deserializes_legacy_json_without_v4_fields() {
        let legacy_json = r#"{"language":"vi","fpsCap":60,"themePreset":"aureole-twilight"}"#;
        let s: AppSettings = serde_json::from_str(legacy_json).expect("legacy json should parse");
        assert!(!s.headless_mode);
        assert_eq!(s.custom_accent_hex, "");
        assert!((s.glass_opacity - 0.64).abs() < 1e-6);
        assert_eq!(s.card_radius, 14);
        assert!((s.ui_scale - 1.0).abs() < 1e-6);
        assert_eq!(s.custom_brand_title, "");
        assert_eq!(s.custom_wallpaper_data, "");
        assert!(!s.ram_lock_enabled);
        assert_eq!(s.ram_lock_mb, 200);
        assert_eq!(s.tile_mode, "auto");
        assert_eq!(s.tile_monitor, -1);
        assert_eq!(s.bg_cpu_cap_percent, 15);
        assert!(s.prefer_e_cores_bg);
        assert_eq!(s.auto_minimize_bg_sec, 0);
        assert!(s.equal_tab_mode);
    }

    #[test]
    fn normalizes_window_mode_aliases() {
        assert_eq!(normalize_window_mode("normal"), "normal");
        assert_eq!(normalize_window_mode("small"), "small");
        assert_eq!(normalize_window_mode("min"), "min");
        assert_eq!(normalize_window_mode("minimized"), "min");
        assert_eq!(normalize_window_mode("MINIMIZED"), "min");
        assert_eq!(normalize_window_mode("hide"), "hide");
        assert_eq!(normalize_window_mode("hidden"), "hide");
        assert_eq!(normalize_window_mode("unknown"), "normal");
    }
}
