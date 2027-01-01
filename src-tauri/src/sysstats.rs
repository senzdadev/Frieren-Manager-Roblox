use std::collections::{HashMap, HashSet};
use std::mem::{size_of, zeroed};
use std::ptr::{null, null_mut};
use std::sync::OnceLock;
use std::time::Instant;

use parking_lot::Mutex;
use serde::Serialize;
use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, HANDLE, INVALID_HANDLE_VALUE, LUID};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Memory::{
    SetProcessWorkingSetSizeEx, QUOTA_LIMITS_HARDWS_MAX_ENABLE, QUOTA_LIMITS_HARDWS_MIN_DISABLE,
};
use windows_sys::Win32::System::Performance::{
    PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData, PdhOpenQueryW,
    PDH_FMT_COUNTERVALUE, PDH_FMT_DOUBLE,
};
use windows_sys::Win32::System::ProcessStatus::{
    K32EmptyWorkingSet, K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS,
};
use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, GetProcessTimes, GetSystemTimes, OpenProcess, ProcessPowerThrottling,
    SetPriorityClass, SetProcessAffinityMask, SetProcessInformation, TerminateProcess,
    ABOVE_NORMAL_PRIORITY_CLASS, BELOW_NORMAL_PRIORITY_CLASS, HIGH_PRIORITY_CLASS,
    IDLE_PRIORITY_CLASS, NORMAL_PRIORITY_CLASS, PROCESS_POWER_THROTTLING_CURRENT_VERSION,
    PROCESS_POWER_THROTTLING_EXECUTION_SPEED, PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION,
    PROCESS_POWER_THROTTLING_STATE, PROCESS_QUERY_INFORMATION, PROCESS_QUERY_LIMITED_INFORMATION,
    PROCESS_SET_INFORMATION, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
};

use crate::state::SystemStats;

#[repr(C)]
struct PdhFmtCounterValueItemW {
    sz_name: *mut u16,
    fmt_value: PDH_FMT_COUNTERVALUE,
}

#[repr(C)]
struct JobObjectCpuRateControlInfo {
    control_flags: u32,
    cpu_rate: u32,
}

#[link(name = "pdh")]
extern "system" {
    fn PdhGetFormattedCounterArrayW(
        h_counter: isize,
        dw_format: u32,
        lpdw_buffer_size: *mut u32,
        lpdw_item_count: *mut u32,
        item_buffer: *mut PdhFmtCounterValueItemW,
    ) -> u32;
}

#[link(name = "kernel32")]
extern "system" {
    fn CreateJobObjectW(lp_job_attributes: *const core::ffi::c_void, lp_name: *const u16) -> HANDLE;
    fn AssignProcessToJobObject(h_job: HANDLE, h_process: HANDLE) -> i32;
    fn SetInformationJobObject(
        h_job: HANDLE,
        job_object_info_class: u32,
        lp_job_object_info: *const core::ffi::c_void,
        cb_job_object_info_length: u32,
    ) -> i32;
    fn GetSystemCpuSetInformation(
        information: *mut u8,
        buffer_length: u32,
        returned_length: *mut u32,
        process: HANDLE,
        flags: u32,
    ) -> i32;
}

const PDH_MORE_DATA: u32 = 0x8000_07D2;
const JOB_OBJECT_CPU_RATE_CONTROL_INFO_CLASS: u32 = 15;
const JOB_OBJECT_CPU_RATE_CONTROL_ENABLE: u32 = 0x0000_0001;
const JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP: u32 = 0x0000_0004;
const WS_EMPTY_COOLDOWN_SECS: u64 = 20;
const WS_SAFE_HARD_ROOF_MB: u32 = 360;

struct WsPidState {
    last_cap_mb: u32,
    last_empty_at: Option<Instant>,
}

struct JobHandle(HANDLE);
unsafe impl Send for JobHandle {}
impl Drop for JobHandle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}

struct CpuJobRegistry {
    jobs: HashMap<u32, (JobHandle, u32)>,
    unassignable: HashSet<u32>,
}

fn ws_cache() -> &'static Mutex<HashMap<u32, WsPidState>> {
    static CACHE: OnceLock<Mutex<HashMap<u32, WsPidState>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn cpu_job_registry() -> &'static Mutex<CpuJobRegistry> {
    static REG: OnceLock<Mutex<CpuJobRegistry>> = OnceLock::new();
    REG.get_or_init(|| {
        Mutex::new(CpuJobRegistry {
            jobs: HashMap::new(),
            unassignable: HashSet::new(),
        })
    })
}

#[link(name = "ntdll")]
extern "system" {
    fn NtSetSystemInformation(
        system_information_class: u32,
        system_information: *mut core::ffi::c_void,
        system_information_length: u32,
    ) -> i32;
}

#[repr(C)]
struct TokenElevationInfo {
    token_is_elevated: u32,
}

#[repr(C)]
struct LuidAndAttributes {
    luid: LUID,
    attributes: u32,
}

#[repr(C)]
struct TokenPrivilegesOne {
    privilege_count: u32,
    privileges: [LuidAndAttributes; 1],
}

#[link(name = "advapi32")]
extern "system" {
    fn OpenProcessToken(
        process_handle: HANDLE,
        desired_access: u32,
        token_handle: *mut HANDLE,
    ) -> i32;
    fn GetTokenInformation(
        token_handle: HANDLE,
        token_information_class: u32,
        token_information: *mut core::ffi::c_void,
        token_information_length: u32,
        return_length: *mut u32,
    ) -> i32;
    fn LookupPrivilegeValueW(
        system_name: *const u16,
        name: *const u16,
        luid: *mut LUID,
    ) -> i32;
    fn AdjustTokenPrivileges(
        token_handle: HANDLE,
        disable_all_privileges: i32,
        new_state: *const TokenPrivilegesOne,
        buffer_length: u32,
        previous_state: *mut core::ffi::c_void,
        return_length: *mut u32,
    ) -> i32;
}

const TOKEN_QUERY: u32 = 0x0008;
const TOKEN_ADJUST_PRIVILEGES: u32 = 0x0020;
const TOKEN_ELEVATION_CLASS: u32 = 20;
const SE_PRIVILEGE_ENABLED: u32 = 0x0000_0002;
const SYSTEM_MEMORY_LIST_INFORMATION: u32 = 80;
const MEMORY_FLUSH_MODIFIED_LIST: i32 = 3;
const MEMORY_PURGE_STANDBY_LIST: i32 = 4;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RamCacheClearResponse {
    pub cleared_standby: bool,
    pub trimmed_instances: usize,
    pub message: String,
}

fn filetime_to_u64(ft: FILETIME) -> u64 {
    ((ft.dwHighDateTime as u64) << 32) | (ft.dwLowDateTime as u64)
}

fn wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

pub struct CpuGpuSampler {
    prev_idle: u64,
    prev_kernel: u64,
    prev_user: u64,
    has_cpu_prev: bool,
    gpu_query: isize,
    gpu_counter: isize,
}

unsafe impl Send for CpuGpuSampler {}

impl CpuGpuSampler {
    pub fn new() -> Self {
        let mut sampler = Self {
            prev_idle: 0,
            prev_kernel: 0,
            prev_user: 0,
            has_cpu_prev: false,
            gpu_query: 0,
            gpu_counter: 0,
        };
        sampler.sample_cpu_percent();
        sampler.init_gpu_pdh();
        sampler
    }

    fn init_gpu_pdh(&mut self) {
        unsafe {
            let mut query: isize = 0;
            if PdhOpenQueryW(null(), 0, &mut query) != 0 {
                return;
            }
            let counter_path = wide_null(r"\GPU Engine(*engtype_3D)\Utilization Percentage");
            let mut counter: isize = 0;
            let status = PdhAddEnglishCounterW(query, counter_path.as_ptr(), 0, &mut counter);
            if status != 0 {
                let fallback_path = wide_null(r"\GPU Engine(*)\Utilization Percentage");
                if PdhAddEnglishCounterW(query, fallback_path.as_ptr(), 0, &mut counter) != 0 {
                    PdhCloseQuery(query);
                    return;
                }
            }
            let _ = PdhCollectQueryData(query);
            self.gpu_query = query;
            self.gpu_counter = counter;
        }
    }

    pub fn sample_cpu_percent(&mut self) -> f64 {
        unsafe {
            let mut idle: FILETIME = zeroed();
            let mut kernel: FILETIME = zeroed();
            let mut user: FILETIME = zeroed();
            if GetSystemTimes(&mut idle, &mut kernel, &mut user) == 0 {
                return 0.0;
            }
            let i = filetime_to_u64(idle);
            let k = filetime_to_u64(kernel);
            let u = filetime_to_u64(user);

            if !self.has_cpu_prev {
                self.prev_idle = i;
                self.prev_kernel = k;
                self.prev_user = u;
                self.has_cpu_prev = true;
                return 0.0;
            }

            let d_idle = i.saturating_sub(self.prev_idle);
            let d_kernel = k.saturating_sub(self.prev_kernel);
            let d_user = u.saturating_sub(self.prev_user);
            self.prev_idle = i;
            self.prev_kernel = k;
            self.prev_user = u;

            let total = d_kernel.saturating_add(d_user);
            if total == 0 {
                return 0.0;
            }
            let busy = total.saturating_sub(d_idle);
            let pct = (busy as f64 / total as f64) * 100.0;
            (pct.clamp(0.0, 100.0) * 10.0).round() / 10.0
        }
    }

    pub fn sample_gpu_percent(&mut self) -> f64 {
        if self.gpu_query == 0 || self.gpu_counter == 0 {
            return 0.0;
        }
        unsafe {
            if PdhCollectQueryData(self.gpu_query) != 0 {
                return 0.0;
            }
            let mut buf_size: u32 = 0;
            let mut item_count: u32 = 0;
            let st1 = PdhGetFormattedCounterArrayW(
                self.gpu_counter,
                PDH_FMT_DOUBLE,
                &mut buf_size,
                &mut item_count,
                null_mut(),
            );
            if st1 != PDH_MORE_DATA || buf_size == 0 || item_count == 0 {
                return 0.0;
            }
            let mut raw = vec![0u64; (buf_size as usize).div_ceil(8)];
            let st2 = PdhGetFormattedCounterArrayW(
                self.gpu_counter,
                PDH_FMT_DOUBLE,
                &mut buf_size,
                &mut item_count,
                raw.as_mut_ptr() as *mut PdhFmtCounterValueItemW,
            );
            if st2 != 0 {
                return 0.0;
            }
            let items = std::slice::from_raw_parts(
                raw.as_ptr() as *const PdhFmtCounterValueItemW,
                item_count as usize,
            );
            let mut per_adapter: HashMap<String, f64> = HashMap::new();
            for item in items {
                // Accept both PDH_CSTATUS_VALID_DATA (0) and PDH_CSTATUS_NEW_DATA (1)
                if item.fmt_value.CStatus != 0 && item.fmt_value.CStatus != 1 {
                    continue;
                }
                let v = item.fmt_value.Anonymous.doubleValue;
                if !v.is_finite() || v <= 0.0 {
                    continue;
                }
                let adapter_key = if !item.sz_name.is_null() {
                    let mut len = 0usize;
                    while *item.sz_name.add(len) != 0 && len < 260 {
                        len += 1;
                    }
                    let name = String::from_utf16_lossy(std::slice::from_raw_parts(item.sz_name, len));
                    if let Some(pos) = name.find("luid_") {
                        let tail = &name[pos..];
                        tail.split("_phys").next().unwrap_or("default").to_string()
                    } else {
                        "default".to_string()
                    }
                } else {
                    "default".to_string()
                };
                *per_adapter.entry(adapter_key).or_insert(0.0) += v;
            }
            let max_pct = per_adapter
                .values()
                .copied()
                .fold(0.0_f64, f64::max)
                .clamp(0.0, 100.0);
            (max_pct * 10.0).round() / 10.0
        }
    }

    pub fn collect(
        &mut self,
        running_count: usize,
        helper_ready: bool,
        mutex_held: bool,
    ) -> SystemStats {
        let cpu_percent = self.sample_cpu_percent();
        let gpu_percent = self.sample_gpu_percent();
        let (ram_percent, ram_used_gb, ram_total_gb) = sample_memory();

        SystemStats {
            cpu_percent,
            ram_percent,
            ram_used_gb,
            ram_total_gb,
            gpu_percent,
            running_count,
            helper_ready,
            mutex_held,
        }
    }
}

impl Drop for CpuGpuSampler {
    fn drop(&mut self) {
        if self.gpu_query != 0 {
            unsafe {
                PdhCloseQuery(self.gpu_query);
            }
        }
    }
}

pub fn sample_memory() -> (f64, f64, f64) {
    unsafe {
        let mut status: MEMORYSTATUSEX = zeroed();
        status.dwLength = size_of::<MEMORYSTATUSEX>() as u32;
        if GlobalMemoryStatusEx(&mut status) == 0 {
            return (0.0, 0.0, 0.0);
        }
        let gb = 1024.0 * 1024.0 * 1024.0;
        let total_gb = status.ullTotalPhys as f64 / gb;
        let avail_gb = status.ullAvailPhys as f64 / gb;
        let used_gb = (total_gb - avail_gb).max(0.0);
        let pct = if total_gb > 0.0 {
            (used_gb / total_gb) * 100.0
        } else {
            0.0
        };
        (
            (pct.clamp(0.0, 100.0) * 10.0).round() / 10.0,
            (used_gb * 10.0).round() / 10.0,
            (total_gb * 10.0).round() / 10.0,
        )
    }
}

pub fn process_ram_mb(pid: u32) -> u64 {
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return 0;
        }
        let mut counters: PROCESS_MEMORY_COUNTERS = zeroed();
        counters.cb = size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
        let ok = K32GetProcessMemoryInfo(h, &mut counters, counters.cb);
        CloseHandle(h);
        if ok == 0 {
            return 0;
        }
        (counters.WorkingSetSize as u64) / (1024 * 1024)
    }
}

/// Returns process creation timestamp in Windows FILETIME 100-nanosecond ticks.
pub fn process_creation_time_100ns(pid: u32) -> Option<u64> {
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return None;
        }
        let mut created: FILETIME = zeroed();
        let mut exited: FILETIME = zeroed();
        let mut kernel: FILETIME = zeroed();
        let mut user: FILETIME = zeroed();
        let ok = GetProcessTimes(h, &mut created, &mut exited, &mut kernel, &mut user);
        CloseHandle(h);
        if ok == 0 {
            return None;
        }
        Some(filetime_to_u64(created))
    }
}

/// Current UTC wall time in Windows FILETIME 100-nanosecond ticks (since 1601-01-01).
pub fn now_filetime_100ns() -> u64 {
    const UNIX_TO_WIN_SECS: u64 = 11_644_473_600;
    match std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH) {
        Ok(d) => (d.as_secs() + UNIX_TO_WIN_SECS) * 10_000_000 + (d.subsec_nanos() as u64) / 100,
        Err(_) => 0,
    }
}

pub fn trim_process_memory(pid: u32) -> bool {
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_SET_QUOTA, 0, pid);
        if h.is_null() {
            return false;
        }
        let ok = K32EmptyWorkingSet(h) != 0;
        CloseHandle(h);
        ok
    }
}

/// Hybrid 2-tier ceiling: always enforces a safe hard anti-balloon roof (`>= 360 MB`)
/// so no single Roblox tab can leak to 900–1400 MB and exhaust 16 GB RAM under 13-tab load,
/// while avoiding `< 350 MB` hard caps that force violent SSD page-fault storms (Error 277).
/// Lower targets (160–350 MB) are achieved smoothly via periodic `K32EmptyWorkingSet` trims.
fn working_set_roof_and_flags(clamped_mb: u32) -> (u32, u32) {
    (
        clamped_mb.max(WS_SAFE_HARD_ROOF_MB),
        QUOTA_LIMITS_HARDWS_MIN_DISABLE | QUOTA_LIMITS_HARDWS_MAX_ENABLE,
    )
}

/// Applies the hybrid working-set roof (`>= 360 MB` hard roof) and empties the active
/// working set for background/headless Roblox instances.
pub fn trim_and_cap_working_set(pid: u32, soft_max_mb: Option<u32>) -> bool {
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_SET_QUOTA, 0, pid);
        if h.is_null() {
            return false;
        }
        if let Some(mb) = soft_max_mb {
            let clamped_mb = mb.clamp(40, 4096);
            let (roof_mb, ws_flags) = working_set_roof_and_flags(clamped_mb);
            let max_bytes = (roof_mb as usize) * 1024 * 1024;
            let min_bytes = (16usize * 1024 * 1024).min(max_bytes / 2);
            let _ = SetProcessWorkingSetSizeEx(h, min_bytes, max_bytes, ws_flags);
        }
        let ok = K32EmptyWorkingSet(h) != 0;
        CloseHandle(h);
        ok
    }
}

/// Pure hysteresis + cooldown predicate to prevent page-fault thrash storms.
pub fn should_empty_working_set(
    current_ws_mb: u64,
    cap_mb: u32,
    secs_since_last_empty: Option<u64>,
) -> bool {
    let hysteresis = if cap_mb <= 180 { 25u64 } else { 35u64 };
    if current_ws_mb <= (cap_mb as u64).saturating_add(hysteresis) {
        return false;
    }
    match secs_since_last_empty {
        Some(secs) => secs >= WS_EMPTY_COOLDOWN_SECS,
        None => true,
    }
}

/// Enforces a hybrid 2-tier physical working-set cap without SSD page-fault thrashing:
/// - Keeps a safe hard anti-balloon roof of `max(clamped_mb, 360) MB` so tabs cannot leak
///   to 900–1400 MB during 10–13+ tab launches, while never hard-capping below 360 MB.
/// - Targets `< 360 MB` (e.g. 200 MB RAM Lock, 160 MB Headless 2.0) are enforced gently via
///   `K32EmptyWorkingSet` when `should_empty_working_set(...)` is true (+25/+35 MB hysteresis
///   and 20s cooldown) so active RakNet/Lua pages stay responsive.
/// Returns `(cap_applied, emptied)`.
pub fn enforce_working_set_hard_lock(pid: u32, max_mb: u32) -> (bool, bool) {
    let clamped_mb = max_mb.clamp(40, 4096);
    let (roof_mb, ws_flags) = working_set_roof_and_flags(clamped_mb);
    let max_bytes = (roof_mb as usize) * 1024 * 1024;
    let min_bytes = if clamped_mb >= 200 {
        (32usize * 1024 * 1024).min(max_bytes / 2)
    } else {
        (16usize * 1024 * 1024).min(max_bytes / 2)
    };

    let (need_cap_syscall, secs_since_empty) = {
        let map = ws_cache().lock();
        match map.get(&pid) {
            Some(st) => (
                st.last_cap_mb != clamped_mb,
                st.last_empty_at.map(|t| t.elapsed().as_secs()),
            ),
            None => (true, None),
        }
    };

    let current_ws_mb = process_ram_mb(pid);
    let need_empty = should_empty_working_set(current_ws_mb, clamped_mb, secs_since_empty);
    if !need_cap_syscall && !need_empty {
        return (true, false);
    }

    unsafe {
        let h = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_SET_QUOTA, 0, pid);
        if h.is_null() {
            return (false, false);
        }
        let emptied = if need_empty {
            K32EmptyWorkingSet(h) != 0
        } else {
            false
        };
        let cap_applied = if need_cap_syscall {
            SetProcessWorkingSetSizeEx(h, min_bytes, max_bytes, ws_flags) != 0
        } else {
            true
        };
        CloseHandle(h);

        if cap_applied || emptied {
            let mut map = ws_cache().lock();
            let entry = map.entry(pid).or_insert(WsPidState {
                last_cap_mb: if cap_applied { clamped_mb } else { 0 },
                last_empty_at: None,
            });
            if cap_applied {
                entry.last_cap_mb = clamped_mb;
            }
            if emptied {
                entry.last_empty_at = Some(Instant::now());
            }
        }
        (cap_applied, emptied)
    }
}

pub fn prune_working_set_cache(live_pids: &[u32]) {
    let live: HashSet<u32> = live_pids.iter().copied().collect();
    ws_cache().lock().retain(|pid, _| live.contains(pid));
}

/// Applies or clears a per-PID Windows Job Object hard CPU rate cap.
/// `cap_percent == 0` uncaps the process (`ControlFlags = 0`); `8..=80` enforces
/// `JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | HARD_CAP`. Never sets `KILL_ON_JOB_CLOSE`.
/// Returns `Ok(true)` if updated, `Ok(false)` if unchanged or unassignable (cached).
pub fn apply_process_cpu_cap(pid: u32, cap_percent: u32) -> Result<bool, String> {
    let norm_cap = if cap_percent == 0 {
        0
    } else {
        cap_percent.clamp(8, 80)
    };

    let mut reg = cpu_job_registry().lock();
    if reg.unassignable.contains(&pid) {
        return Ok(false);
    }

    if let Some((job, last_cap)) = reg.jobs.get_mut(&pid) {
        if *last_cap == norm_cap {
            return Ok(false);
        }
        let info = build_cpu_rate_info(norm_cap);
        let ok = unsafe {
            SetInformationJobObject(
                job.0,
                JOB_OBJECT_CPU_RATE_CONTROL_INFO_CLASS,
                &info as *const _ as *const core::ffi::c_void,
                size_of::<JobObjectCpuRateControlInfo>() as u32,
            ) != 0
        };
        if ok {
            *last_cap = norm_cap;
            return Ok(true);
        }
        return Err(format!("SetInformationJobObject failed for PID {pid}"));
    }

    if norm_cap == 0 {
        return Ok(false);
    }

    unsafe {
        let h_proc = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
        if h_proc.is_null() {
            reg.unassignable.insert(pid);
            return Err(format!("OpenProcess denied for Job CPU cap on PID {pid}"));
        }
        let h_job = CreateJobObjectW(null(), null());
        if h_job.is_null() {
            CloseHandle(h_proc);
            reg.unassignable.insert(pid);
            return Err(format!("CreateJobObjectW failed for PID {pid}"));
        }
        let job = JobHandle(h_job);
        let assigned = AssignProcessToJobObject(job.0, h_proc) != 0;
        CloseHandle(h_proc);
        if !assigned {
            reg.unassignable.insert(pid);
            return Err(format!("AssignProcessToJobObject refused for PID {pid}"));
        }
        let info = build_cpu_rate_info(norm_cap);
        let ok = SetInformationJobObject(
            job.0,
            JOB_OBJECT_CPU_RATE_CONTROL_INFO_CLASS,
            &info as *const _ as *const core::ffi::c_void,
            size_of::<JobObjectCpuRateControlInfo>() as u32,
        ) != 0;
        if !ok {
            reg.unassignable.insert(pid);
            return Err(format!("Initial JobObjectCpuRateControl failed for PID {pid}"));
        }
        reg.jobs.insert(pid, (job, norm_cap));
        Ok(true)
    }
}

fn build_cpu_rate_info(cap_percent: u32) -> JobObjectCpuRateControlInfo {
    if cap_percent == 0 {
        JobObjectCpuRateControlInfo {
            control_flags: 0,
            cpu_rate: 0,
        }
    } else {
        let clamped = cap_percent.clamp(8, 80);
        JobObjectCpuRateControlInfo {
            control_flags: JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP,
            cpu_rate: clamped * 100,
        }
    }
}

pub fn prune_cpu_jobs(live_pids: &[u32]) {
    let live: HashSet<u32> = live_pids.iter().copied().collect();
    let mut reg = cpu_job_registry().lock();
    reg.jobs.retain(|pid, _| live.contains(pid));
    reg.unassignable.retain(|pid| live.contains(pid));
}

/// Pure hybrid E-core bitmask builder from `(logical_processor_index, efficiency_class)` pairs.
/// Returns `Some(mask)` only when `>= 2` distinct efficiency classes exist and `>= 2` logical
/// processors belong to the minimum efficiency class (E-cores).
pub fn compute_e_core_mask(entries: &[(u8, u8)]) -> Option<usize> {
    if entries.len() < 4 {
        return None;
    }
    let min_class = entries.iter().map(|&(_, ec)| ec).min()?;
    let max_class = entries.iter().map(|&(_, ec)| ec).max()?;
    if min_class == max_class {
        return None;
    }
    let mut mask = 0usize;
    let mut count = 0usize;
    for &(lp_idx, ec) in entries {
        if ec == min_class && (lp_idx as u32) < usize::BITS {
            mask |= 1usize << (lp_idx as usize);
            count += 1;
        }
    }
    if count >= 2 && mask != 0 {
        Some(mask)
    } else {
        None
    }
}

/// Cached Windows hybrid E-core affinity mask via `GetSystemCpuSetInformation`.
pub fn e_core_affinity_mask() -> Option<usize> {
    static E_MASK: OnceLock<Option<usize>> = OnceLock::new();
    *E_MASK.get_or_init(|| unsafe {
        let mut needed: u32 = 0;
        let _ = GetSystemCpuSetInformation(null_mut(), 0, &mut needed, null_mut(), 0);
        if needed == 0 || needed > 1024 * 1024 {
            return None;
        }
        let mut buf = vec![0u8; needed as usize];
        if GetSystemCpuSetInformation(buf.as_mut_ptr(), needed, &mut needed, null_mut(), 0) == 0 {
            return None;
        }
        let mut entries: Vec<(u8, u8)> = Vec::new();
        let mut offset = 0usize;
        let limit = needed as usize;
        while offset + 20 <= limit {
            let size = u32::from_le_bytes([
                buf[offset],
                buf[offset + 1],
                buf[offset + 2],
                buf[offset + 3],
            ]) as usize;
            if size < 20 || offset + size > limit {
                break;
            }
            let info_type = u32::from_le_bytes([
                buf[offset + 4],
                buf[offset + 5],
                buf[offset + 6],
                buf[offset + 7],
            ]);
            if info_type == 0 {
                let lp_idx = buf[offset + 14];
                let eff_class = buf[offset + 18];
                entries.push((lp_idx, eff_class));
            }
            offset += size;
        }
        compute_e_core_mask(&entries)
    })
}

/// Number of hybrid E-core logical processors detected via `e_core_affinity_mask()`.
pub fn e_core_count() -> usize {
    e_core_affinity_mask()
        .map(|m| m.count_ones() as usize)
        .unwrap_or(0)
}

pub fn is_elevated() -> bool {
    unsafe {
        let mut token: HANDLE = null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return false;
        }
        let mut elevation = TokenElevationInfo {
            token_is_elevated: 0,
        };
        let mut ret_len: u32 = 0;
        let ok = GetTokenInformation(
            token,
            TOKEN_ELEVATION_CLASS,
            &mut elevation as *mut TokenElevationInfo as *mut core::ffi::c_void,
            size_of::<TokenElevationInfo>() as u32,
            &mut ret_len,
        ) != 0;
        CloseHandle(token);
        ok && elevation.token_is_elevated != 0
    }
}

fn enable_profile_single_process_privilege() -> bool {
    unsafe {
        let mut token: HANDLE = null_mut();
        if OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY,
            &mut token,
        ) == 0
        {
            return false;
        }
        let priv_name = wide_null("SeProfileSingleProcessPrivilege");
        let mut luid: LUID = zeroed();
        if LookupPrivilegeValueW(null(), priv_name.as_ptr(), &mut luid) == 0 {
            CloseHandle(token);
            return false;
        }
        let tp = TokenPrivilegesOne {
            privilege_count: 1,
            privileges: [LuidAndAttributes {
                luid,
                attributes: SE_PRIVILEGE_ENABLED,
            }],
        };
        let ok = AdjustTokenPrivileges(token, 0, &tp, 0, null_mut(), null_mut()) != 0;
        CloseHandle(token);
        ok
    }
}

/// Clears Windows Standby & Modified RAM cache when elevated, and trims/caps running
/// Roblox instances safely even when running without Administrator privileges.
pub fn clear_system_ram_cache(pid_caps: &[(u32, u32)]) -> RamCacheClearResponse {
    let mut seen = HashSet::new();
    let mut trimmed_instances = 0usize;
    for &(pid, cap_mb) in pid_caps {
        if !seen.insert(pid) {
            continue;
        }
        let (capped, emptied) = enforce_working_set_hard_lock(pid, cap_mb);
        if capped || emptied {
            trimmed_instances += 1;
        }
    }

    if !is_elevated() {
        unsafe {
            let _ = K32EmptyWorkingSet(GetCurrentProcess());
        }
        return RamCacheClearResponse {
            cleared_standby: false,
            trimmed_instances,
            message: format!(
                "Trimmed {trimmed_instances} Roblox instance(s). Run as Administrator to purge Windows Standby RAM Cache."
            ),
        };
    }

    if !enable_profile_single_process_privilege() {
        return RamCacheClearResponse {
            cleared_standby: false,
            trimmed_instances,
            message: "Failed to acquire SeProfileSingleProcessPrivilege for Standby cache purge."
                .to_string(),
        };
    }

    unsafe {
        let mut cmd_flush = MEMORY_FLUSH_MODIFIED_LIST;
        let _ = NtSetSystemInformation(
            SYSTEM_MEMORY_LIST_INFORMATION,
            &mut cmd_flush as *mut i32 as *mut core::ffi::c_void,
            size_of::<i32>() as u32,
        );

        let mut cmd_purge = MEMORY_PURGE_STANDBY_LIST;
        let status = NtSetSystemInformation(
            SYSTEM_MEMORY_LIST_INFORMATION,
            &mut cmd_purge as *mut i32 as *mut core::ffi::c_void,
            size_of::<i32>() as u32,
        );

        if status == 0 {
            RamCacheClearResponse {
                cleared_standby: true,
                trimmed_instances,
                message: format!(
                    "Cleared Windows Standby & Modified RAM Cache (locked/trimmed {trimmed_instances} instance(s))."
                ),
            }
        } else {
            RamCacheClearResponse {
                cleared_standby: false,
                trimmed_instances,
                message: format!("NtSetSystemInformation returned status 0x{status:08X}."),
            }
        }
    }
}

/// Restores default OS working-set sizing when an instance becomes foreground/active.
pub fn clear_working_set_cap(pid: u32) -> bool {
    ws_cache().lock().remove(&pid);
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_SET_QUOTA, 0, pid);
        if h.is_null() {
            return false;
        }
        let ok = SetProcessWorkingSetSizeEx(h, usize::MAX, usize::MAX, 0) != 0;
        CloseHandle(h);
        ok
    }
}

/// Enables or disables Windows 11 Efficiency Mode (EcoQoS ExecutionSpeed + Timer Resolution
/// throttling). Combined with IDLE_PRIORITY_CLASS, Windows 11 Task Manager shows the green
/// Efficiency leaf and schedules the process on efficiency cores / lowest P-state clocks.
pub fn set_process_efficiency_mode(pid: u32, enable: bool) -> bool {
    unsafe {
        let h = OpenProcess(PROCESS_SET_INFORMATION, 0, pid);
        if h.is_null() {
            return false;
        }
        let mask =
            PROCESS_POWER_THROTTLING_EXECUTION_SPEED | PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION;
        let state = PROCESS_POWER_THROTTLING_STATE {
            Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
            ControlMask: mask,
            StateMask: if enable { mask } else { 0 },
        };
        let ok = SetProcessInformation(
            h,
            ProcessPowerThrottling,
            &state as *const _ as *const core::ffi::c_void,
            size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32,
        ) != 0;
        CloseHandle(h);
        ok
    }
}

pub fn set_process_priority(pid: u32, priority: &str) -> bool {
    let norm = priority.trim().to_ascii_lowercase();
    let class = match norm.as_str() {
        "idle" | "low" | "efficiency" | "eco" => IDLE_PRIORITY_CLASS,
        "below_normal" | "belownormal" => BELOW_NORMAL_PRIORITY_CLASS,
        "normal" => NORMAL_PRIORITY_CLASS,
        "above_normal" | "abovenormal" => ABOVE_NORMAL_PRIORITY_CLASS,
        "high" => HIGH_PRIORITY_CLASS,
        _ => NORMAL_PRIORITY_CLASS,
    };
    unsafe {
        let h = OpenProcess(PROCESS_SET_INFORMATION, 0, pid);
        if h.is_null() {
            return false;
        }
        let ok = SetPriorityClass(h, class) != 0;
        CloseHandle(h);
        ok
    }
}

pub fn terminate_process(pid: u32) -> bool {
    unsafe {
        let h = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if h.is_null() {
            return false;
        }
        let ok = TerminateProcess(h, 0) != 0;
        CloseHandle(h);
        ok
    }
}

pub fn logical_cpu_count() -> usize {
    std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
}

pub fn full_affinity_mask(logical_cores: usize) -> usize {
    let clamped = logical_cores.clamp(1, usize::BITS as usize);
    if clamped >= usize::BITS as usize {
        usize::MAX
    } else {
        (1usize << clamped) - 1
    }
}

pub fn compute_background_affinity_mask(
    logical_cores: usize,
    reserve_cores: bool,
) -> Option<usize> {
    if !reserve_cores || logical_cores < 4 {
        return None;
    }
    let full = full_affinity_mask(logical_cores);
    let mask = if logical_cores >= 8 {
        full & !0b11usize // reserve Cores 0 & 1 for OS + active game
    } else {
        full & !0b1usize // reserve Core 0 for OS + active game
    };
    if mask == 0 {
        None
    } else {
        Some(mask)
    }
}

pub fn set_process_affinity(pid: u32, mask: usize) -> bool {
    if mask == 0 {
        return false;
    }
    unsafe {
        let h = OpenProcess(PROCESS_SET_INFORMATION, 0, pid);
        if h.is_null() {
            return false;
        }
        let ok = SetProcessAffinityMask(h, mask) != 0;
        CloseHandle(h);
        ok
    }
}

pub fn kill_processes_by_name(target_exe: &str) -> usize {
    let target_lower = target_exe.to_ascii_lowercase();
    let mut killed = 0usize;
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE || snap.is_null() {
            return 0;
        }
        let mut entry: PROCESSENTRY32W = zeroed();
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(snap, &mut entry) != 0 {
            loop {
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..len]).to_ascii_lowercase();
                if name == target_lower && terminate_process(entry.th32ProcessID) {
                    killed += 1;
                }
                if Process32NextW(snap, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snap);
    }
    killed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn calculates_background_affinity_masks() {
        assert_eq!(compute_background_affinity_mask(2, true), None);
        assert_eq!(compute_background_affinity_mask(4, false), None);
        assert_eq!(compute_background_affinity_mask(4, true), Some(0b1110));
        assert_eq!(compute_background_affinity_mask(6, true), Some(0b111110));
        assert_eq!(compute_background_affinity_mask(8, true), Some(0b11111100));
        assert_eq!(compute_background_affinity_mask(16, true), Some(0xFFFC));
        assert_eq!(full_affinity_mask(8), 0xFF);
    }

    #[test]
    fn windows_efficiency_mode_and_working_set_roundtrip() {
        let pid = std::process::id();
        // Verify ProcessPowerThrottling EcoQoS toggle succeeds on Windows and cleanly restores
        assert!(set_process_efficiency_mode(pid, true));
        assert!(set_process_efficiency_mode(pid, false));
        let (cap_applied, _emptied) = enforce_working_set_hard_lock(pid, 400);
        assert!(cap_applied);
        assert!(trim_and_cap_working_set(pid, Some(128)));
        assert!(clear_working_set_cap(pid));
    }

    #[test]
    fn working_set_hysteresis_and_cooldown_prevent_thrashing() {
        // cap > 180 uses +35 MB hysteresis
        assert!(!should_empty_working_set(201, 200, None));
        assert!(!should_empty_working_set(235, 200, None));
        assert!(should_empty_working_set(236, 200, None));
        // 20s cooldown prevents SSD page-fault thrashing while keeping multi-tab RAM trimmed
        assert!(!should_empty_working_set(260, 200, Some(12)));
        assert!(!should_empty_working_set(260, 200, Some(19)));
        assert!(should_empty_working_set(260, 200, Some(20)));
        // cap <= 180 uses +25 MB hysteresis
        assert!(!should_empty_working_set(185, 160, None));
        assert!(should_empty_working_set(186, 160, None));
        assert!(!should_empty_working_set(205, 180, None));
        assert!(should_empty_working_set(206, 180, None));
        // Hybrid 2-tier roof: always >= 360 MB safe hard ceiling so tabs cannot leak to 1 GB+
        let hard_flags = QUOTA_LIMITS_HARDWS_MIN_DISABLE | QUOTA_LIMITS_HARDWS_MAX_ENABLE;
        assert_eq!(working_set_roof_and_flags(160), (360, hard_flags));
        assert_eq!(working_set_roof_and_flags(200), (360, hard_flags));
        assert_eq!(working_set_roof_and_flags(359), (360, hard_flags));
        assert_eq!(working_set_roof_and_flags(400), (400, hard_flags));
    }

    #[test]
    fn computes_hybrid_e_core_mask_and_job_cpu_rate() {
        let mut hybrid = Vec::new();
        for lp in 0..12u8 {
            hybrid.push((lp, 1));
        }
        for lp in 12..16u8 {
            hybrid.push((lp, 0));
        }
        assert_eq!(compute_e_core_mask(&hybrid), Some(0xF000));
        assert_eq!(
            e_core_count(),
            e_core_affinity_mask()
                .map(|m| m.count_ones() as usize)
                .unwrap_or(0)
        );

        let homo: Vec<(u8, u8)> = (0..8u8).map(|lp| (lp, 0)).collect();
        assert_eq!(compute_e_core_mask(&homo), None);

        let capped = build_cpu_rate_info(15);
        assert_eq!(
            capped.control_flags,
            JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP
        );
        assert_eq!(capped.cpu_rate, 1500);
        let fair_high_tab = build_cpu_rate_info(8);
        assert_eq!(fair_high_tab.cpu_rate, 800);
        let uncapped = build_cpu_rate_info(0);
        assert_eq!(uncapped.control_flags, 0);
        assert_eq!(uncapped.cpu_rate, 0);
    }
}
