use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tokio::sync::{mpsc, oneshot};

use crate::state::CropRegion;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub index: i32,
    pub name: String,
    pub primary: bool,
    pub work_x: i32,
    pub work_y: i32,
    pub work_w: i32,
    pub work_h: i32,
    pub dpi_scale: f64,
    pub aspect_class: String,
}

const CREATE_NO_WINDOW: u32 = 0x08000000;
const HELPER_BYTES: &[u8] = include_bytes!("../resources/RobloxNative.exe");

#[derive(Debug, Clone)]
pub enum HelperEvent {
    Ready(bool),
    Duplicate(String),
    Pids(Vec<u32>),
    Afk(u32),
    AfkFail(u32),
    Stderr(String),
    Exited,
}

pub struct NativeHelper {
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<String, String>>>>>,
    next_id: AtomicU64,
    ready: Arc<AtomicBool>,
    mutex_held: Arc<AtomicBool>,
    shutting_down: Arc<AtomicBool>,
}

impl NativeHelper {
    pub fn new() -> Self {
        Self {
            stdin: Mutex::new(None),
            child: Mutex::new(None),
            pending: Arc::new(Mutex::new(HashMap::new())),
            next_id: AtomicU64::new(1),
            ready: Arc::new(AtomicBool::new(false)),
            mutex_held: Arc::new(AtomicBool::new(false)),
            shutting_down: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn is_ready(&self) -> bool {
        self.ready.load(Ordering::Relaxed)
    }

    pub fn is_mutex_held(&self) -> bool {
        self.mutex_held.load(Ordering::Relaxed)
    }

    pub fn is_shutting_down(&self) -> bool {
        self.shutting_down.load(Ordering::SeqCst)
    }

    fn resolve_or_extract_exe() -> Result<PathBuf, String> {
        // Run under FrierenNative.exe (not RobloxNative.exe) so other managers' process sweeps
        // never terminate Frieren Manager's native daemon.
        if let Ok(curr) = std::env::current_exe() {
            if let Some(dir) = curr.parent() {
                for candidate in [
                    dir.join("FrierenNative.exe"),
                    dir.join("resources").join("FrierenNative.exe"),
                ] {
                    if let Ok(meta) = fs::metadata(&candidate) {
                        if meta.len() == HELPER_BYTES.len() as u64 {
                            return Ok(candidate);
                        }
                    }
                }
            }
        }

        let local = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .or_else(|| std::env::temp_dir().into())
            .ok_or_else(|| "Cannot locate LOCALAPPDATA for helper extraction".to_string())?;
        let dir = local.join("FrierenManager");
        fs::create_dir_all(&dir).map_err(|e| format!("Failed to create helper dir: {e}"))?;
        let path = dir.join("FrierenNative.exe");

        let need_write = match fs::metadata(&path) {
            Ok(meta) => meta.len() != HELPER_BYTES.len() as u64,
            Err(_) => true,
        };
        if need_write {
            fs::write(&path, HELPER_BYTES)
                .map_err(|e| format!("Failed to extract FrierenNative.exe: {e}"))?;
        }
        Ok(path)
    }

    pub fn start(&self) -> Result<mpsc::UnboundedReceiver<HelperEvent>, String> {
        self.shutting_down.store(false, Ordering::SeqCst);
        let exe = Self::resolve_or_extract_exe()?;
        let mut child = Command::new(&exe)
            .arg("daemon")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to spawn FrierenNative.exe: {e}"))?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Helper stdin unavailable".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Helper stdout unavailable".to_string())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "Helper stderr unavailable".to_string())?;

        *self.stdin.lock() = Some(stdin);
        *self.child.lock() = Some(child);

        let (tx, rx) = mpsc::unbounded_channel();

        // Stdout reader thread
        let pending = Arc::clone(&self.pending);
        let ready = Arc::clone(&self.ready);
        let mutex_held = Arc::clone(&self.mutex_held);
        let tx_out = tx.clone();
        std::thread::Builder::new()
            .name("helper-stdout".to_string())
            .spawn(move || {
                let reader = BufReader::new(stdout);
                for line_res in reader.lines() {
                    let Ok(line) = line_res else { break };
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    if let Some(rest) = trimmed.strip_prefix("R|") {
                        let mut parts = rest.splitn(3, '|');
                        if let (Some(id_str), Some(status), Some(payload)) =
                            (parts.next(), parts.next(), parts.next())
                        {
                            if let Ok(id) = id_str.parse::<u64>() {
                                if let Some(sender) = pending.lock().remove(&id) {
                                    let res = if status == "OK" {
                                        Ok(payload.to_string())
                                    } else {
                                        Err(payload.to_string())
                                    };
                                    let _ = sender.send(res);
                                }
                            }
                        }
                    } else if let Some(rest) = trimmed.strip_prefix("E|") {
                        let mut parts = rest.splitn(2, '|');
                        let event = parts.next().unwrap_or("");
                        let payload = parts.next().unwrap_or("");
                        match event {
                            "READY" => {
                                let held = payload.trim() == "1";
                                ready.store(true, Ordering::Relaxed);
                                mutex_held.store(held, Ordering::Relaxed);
                                let _ = tx_out.send(HelperEvent::Ready(held));
                            }
                            "DUPLICATE" => {
                                ready.store(false, Ordering::Relaxed);
                                let _ = tx_out.send(HelperEvent::Duplicate(payload.to_string()));
                            }
                            "PIDS" => {
                                let pids = parse_pid_csv(payload);
                                let _ = tx_out.send(HelperEvent::Pids(pids));
                            }
                            "AFK" => {
                                if let Ok(pid) = payload.trim().parse::<u32>() {
                                    let _ = tx_out.send(HelperEvent::Afk(pid));
                                }
                            }
                            "AFKFAIL" => {
                                if let Ok(pid) = payload.trim().parse::<u32>() {
                                    let _ = tx_out.send(HelperEvent::AfkFail(pid));
                                }
                            }
                            _ => {}
                        }
                    }
                }
                ready.store(false, Ordering::Relaxed);
                mutex_held.store(false, Ordering::Relaxed);
                let mut map = pending.lock();
                for (_, sender) in map.drain() {
                    let _ = sender.send(Err("Native helper disconnected".to_string()));
                }
                let _ = tx_out.send(HelperEvent::Exited);
            })
            .map_err(|e| format!("Failed to spawn stdout reader: {e}"))?;

        // Stderr reader thread
        std::thread::Builder::new()
            .name("helper-stderr".to_string())
            .spawn(move || {
                let reader = BufReader::new(stderr);
                for line_res in reader.lines() {
                    let Ok(line) = line_res else { break };
                    let trimmed = line.trim();
                    if !trimmed.is_empty() {
                        let _ = tx.send(HelperEvent::Stderr(trimmed.to_string()));
                    }
                }
            })
            .ok();

        Ok(rx)
    }

    pub async fn send(&self, cmd: &str, timeout: Duration) -> Result<String, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().insert(id, tx);

        let write_result = {
            let mut guard = self.stdin.lock();
            if let Some(stdin) = guard.as_mut() {
                let line = format!("{id}|{cmd}\n");
                stdin
                    .write_all(line.as_bytes())
                    .and_then(|_| stdin.flush())
                    .map_err(|e| format!("Helper write failed: {e}"))
            } else {
                Err("Native helper is not running".to_string())
            }
        };

        if let Err(err) = write_result {
            self.pending.lock().remove(&id);
            return Err(err);
        }

        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err("Native helper channel closed".to_string()),
            Err(_) => {
                self.pending.lock().remove(&id);
                Err(format!("Native helper command timed out: {cmd}"))
            }
        }
    }

    pub async fn pids(&self) -> Result<Vec<u32>, String> {
        let raw = self.send("pids", Duration::from_secs(5)).await?;
        Ok(parse_pid_csv(&raw))
    }

    pub async fn close_handles(&self, exempt_pids: &[u32]) -> Result<usize, String> {
        let cmd = if exempt_pids.is_empty() {
            "closehandles".to_string()
        } else {
            let list: Vec<String> = exempt_pids.iter().map(|p| p.to_string()).collect();
            format!("closehandles|{}", list.join(","))
        };
        let raw = self.send(&cmd, Duration::from_secs(15)).await?;
        Ok(raw.trim().parse().unwrap_or(0))
    }

    pub async fn set_mutex(&self, mode: &str) -> Result<bool, String> {
        let raw = self
            .send(&format!("mutex|{mode}"), Duration::from_secs(16))
            .await?;
        let held = raw.trim() == "1";
        self.mutex_held.store(held, Ordering::Relaxed);
        Ok(held)
    }

    pub async fn set_signin_lock(&self, enabled: bool) -> Result<bool, String> {
        let arg = if enabled { "on" } else { "off" };
        let raw = self
            .send(&format!("signin|{arg}"), Duration::from_secs(6))
            .await?;
        Ok(raw.trim() == "1")
    }

    pub async fn set_volume(&self, percent: u32) -> Result<usize, String> {
        let clamped = percent.min(100);
        let raw = self
            .send(&format!("volume|{clamped}"), Duration::from_secs(5))
            .await?;
        Ok(raw.trim().parse().unwrap_or(0))
    }

    pub async fn watch(&self, interval_ms: u32) -> Result<(), String> {
        let _ = self
            .send(&format!("watch|{interval_ms}"), Duration::from_secs(5))
            .await?;
        Ok(())
    }

    pub async fn set_anti_afk(&self, enabled: bool, interval_min: u32, key_name: &str) -> Result<String, String> {
        let sec = if enabled {
            (interval_min.clamp(1, 18)) * 60
        } else {
            0
        };
        let vk = key_name_to_vk(key_name);
        self.send(&format!("antiafk|{sec}|{vk}"), Duration::from_secs(6))
            .await
    }

    pub async fn window_action(
        &self,
        pid: u32,
        action: &str,
        width: Option<u32>,
        height: Option<u32>,
    ) -> Result<bool, String> {
        let act = match action.trim().to_ascii_lowercase().as_str() {
            "minimized" => "min".to_string(),
            "hidden" => "hide".to_string(),
            other => other.to_string(),
        };
        let cmd = if act == "small" {
            let w = width.unwrap_or(420);
            let h = height.unwrap_or(260);
            format!("winmode|{pid}|small|{w}|{h}")
        } else {
            format!("winmode|{pid}|{act}")
        };
        let raw = self.send(&cmd, Duration::from_secs(6)).await?;
        Ok(raw.trim() == "1")
    }

    pub async fn monitors(&self) -> Result<Vec<MonitorInfo>, String> {
        let raw = self.send("monitors", Duration::from_secs(4)).await?;
        Ok(parse_monitors_payload(&raw))
    }

    pub async fn tile(
        &self,
        pids: &[u32],
        width: u32,
        height: u32,
        corner: u32,
        gap: u32,
        append: bool,
        mode: &str,
        monitor: i32,
    ) -> Result<usize, String> {
        let list: Vec<String> = pids.iter().map(|p| p.to_string()).collect();
        let app_flag = if append { 1 } else { 0 };
        let norm_mode = normalize_tile_mode(mode);
        let cmd = format!(
            "tile|{}|{}|{}|{}|{}|{}|{}|{}",
            list.join(","),
            width,
            height,
            corner,
            gap,
            app_flag,
            norm_mode,
            monitor
        );
        let raw = self.send(&cmd, Duration::from_secs(8)).await?;
        Ok(raw.trim().parse().unwrap_or(0))
    }

    pub async fn untile(&self) -> Result<usize, String> {
        let raw = self.send("untile", Duration::from_secs(6)).await?;
        Ok(raw.trim().parse().unwrap_or(0))
    }

    pub async fn preview(&self, pid: u32, max_w: u32, quality: u32) -> Result<String, String> {
        self.send(
            &format!("preview|{pid}|{max_w}|{quality}"),
            Duration::from_secs(6),
        )
        .await
    }

    pub async fn fgpid(&self) -> Result<u32, String> {
        let raw = self.send("fgpid", Duration::from_secs(3)).await?;
        Ok(raw.trim().parse().unwrap_or(0))
    }

    pub async fn health(&self, pids: &[u32]) -> Result<HashMap<u32, bool>, String> {
        if pids.is_empty() {
            return Ok(HashMap::new());
        }
        let csv: Vec<String> = pids.iter().map(|p| p.to_string()).collect();
        let raw = self
            .send(&format!("health|{}", csv.join(",")), Duration::from_secs(6))
            .await?;
        let mut out = HashMap::new();
        for token in raw.split(',') {
            if let Some((pid_s, state_s)) = token.trim().split_once(':') {
                if let Ok(pid) = pid_s.parse::<u32>() {
                    out.insert(pid, state_s.eq_ignore_ascii_case("hung"));
                }
            }
        }
        Ok(out)
    }

    pub async fn capture(&self, pid: u32, crop: Option<&CropRegion>) -> Result<String, String> {
        let cmd = if let Some(c) = crop {
            format!(
                "capture|{pid}|{:.6}|{:.6}|{:.6}|{:.6}",
                c.x, c.y, c.width, c.height
            )
        } else {
            format!("capture|{pid}")
        };
        self.send(&cmd, Duration::from_secs(12)).await
    }

    pub fn shutdown_sync(&self) {
        self.shutting_down.store(true, Ordering::SeqCst);
        if let Some(mut stdin) = self.stdin.lock().take() {
            let _ = stdin.write_all(b"0|shutdown\n");
            let _ = stdin.flush();
        }
        if let Some(mut child) = self.child.lock().take() {
            let mut exited = false;
            for _ in 0..10 {
                if let Ok(Some(_)) = child.try_wait() {
                    exited = true;
                    break;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            if !exited {
                let _ = child.kill();
            }
        }
        self.ready.store(false, Ordering::Relaxed);
        self.mutex_held.store(false, Ordering::Relaxed);
    }
}

pub fn parse_monitors_payload(raw: &str) -> Vec<MonitorInfo> {
    let mut out = Vec::new();
    for entry in raw.split(';') {
        let trimmed = entry.trim();
        if trimmed.is_empty() {
            continue;
        }
        let parts: Vec<&str> = trimmed.split(',').collect();
        if parts.len() < 9 {
            continue;
        }
        let Ok(index) = parts[0].trim().parse::<i32>() else { continue };
        let name = parts[1].trim().to_string();
        let primary = parts[2].trim() == "1";
        let work_x = parts[3].trim().parse::<i32>().unwrap_or(0);
        let work_y = parts[4].trim().parse::<i32>().unwrap_or(0);
        let work_w = parts[5].trim().parse::<i32>().unwrap_or(1920);
        let work_h = parts[6].trim().parse::<i32>().unwrap_or(1040);
        let dpi_scale = parts[7].trim().parse::<f64>().unwrap_or(1.0);
        let aspect_class = parts[8].trim().to_string();
        out.push(MonitorInfo {
            index,
            name,
            primary,
            work_x,
            work_y,
            work_w,
            work_h,
            dpi_scale,
            aspect_class,
        });
    }
    out
}

pub fn normalize_tile_mode(mode: &str) -> String {
    let m = mode.trim().to_ascii_lowercase();
    match m.as_str() {
        "auto" | "master" | "fixed" => m,
        other if other.starts_with("grid:") => {
            let spec = &other[5..];
            if let Some((cs, rs)) = spec.split_once('x') {
                if let (Ok(c), Ok(r)) = (cs.parse::<u32>(), rs.parse::<u32>()) {
                    let cc = c.clamp(1, 8);
                    let rr = r.clamp(1, 8);
                    return format!("grid:{cc}x{rr}");
                }
            }
            "auto".to_string()
        }
        _ => "auto".to_string(),
    }
}

pub fn parse_pid_csv(raw: &str) -> Vec<u32> {
    raw.split(',')
        .filter_map(|s| s.trim().parse::<u32>().ok())
        .filter(|&pid| pid > 0)
        .collect()
}

pub fn key_name_to_vk(key: &str) -> u8 {
    match key.trim().to_ascii_lowercase().as_str() {
        "shift" | "lshift" => 0x10,
        "ctrl" | "control" => 0x11,
        "alt" => 0x12,
        "space" => 0x20,
        "enter" | "return" => 0x0D,
        "tab" => 0x09,
        "up" => 0x26,
        "down" => 0x28,
        "left" => 0x25,
        "right" => 0x27,
        "w" => 0x57,
        "a" => 0x41,
        "s" => 0x53,
        "d" => 0x44,
        "e" => 0x45,
        "f" => 0x46,
        "f13" => 0x7C,
        "f14" => 0x7D,
        "f15" => 0x7E,
        other => {
            if let Ok(code) = other.parse::<u8>() {
                if code > 0 {
                    return code;
                }
            }
            if other.len() == 1 {
                let b = other.as_bytes()[0].to_ascii_uppercase();
                if b.is_ascii_alphanumeric() {
                    return b;
                }
            }
            0x10
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_pid_csv_cleanly() {
        assert_eq!(parse_pid_csv(""), Vec::<u32>::new());
        assert_eq!(parse_pid_csv("1234, 5678,0,-1,999"), vec![1234, 5678, 999]);
    }

    #[test]
    fn maps_anti_afk_keys() {
        assert_eq!(key_name_to_vk("Shift"), 0x10);
        assert_eq!(key_name_to_vk("Space"), 0x20);
        assert_eq!(key_name_to_vk("W"), 0x57);
        assert_eq!(key_name_to_vk("F15"), 0x7E);
        assert_eq!(key_name_to_vk("unknown"), 0x10);
    }

    #[test]
    fn normalizes_tile_modes() {
        assert_eq!(normalize_tile_mode("auto"), "auto");
        assert_eq!(normalize_tile_mode("MASTER"), "master");
        assert_eq!(normalize_tile_mode("fixed"), "fixed");
        assert_eq!(normalize_tile_mode("grid:2x2"), "grid:2x2");
        assert_eq!(normalize_tile_mode("grid:4x3"), "grid:4x3");
        assert_eq!(normalize_tile_mode("grid:9x0"), "grid:8x1");
        assert_eq!(normalize_tile_mode("grid:bad"), "auto");
        assert_eq!(normalize_tile_mode(""), "auto");
    }

    #[test]
    fn parses_multi_monitor_payload_with_negative_coords() {
        let raw = "0,DISPLAY1,1,0,0,1920,1040,1.25,standard;1,DISPLAY2,0,-1080,-200,1080,1920,1.00,portrait";
        let mons = parse_monitors_payload(raw);
        assert_eq!(mons.len(), 2);
        assert_eq!(mons[0].index, 0);
        assert!(mons[0].primary);
        assert!((mons[0].dpi_scale - 1.25).abs() < 1e-6);
        assert_eq!(mons[1].work_x, -1080);
        assert_eq!(mons[1].work_y, -200);
        assert_eq!(mons[1].aspect_class, "portrait");
    }
}
