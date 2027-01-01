use std::fs;
use std::path::PathBuf;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::launcher::find_active_roblox_dir;
use crate::state::AppSettings;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FFlagPreset {
    pub key: String,
    pub label: String,
    pub description: String,
    pub category: String,
    pub value_type: String,
    pub default_value: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MixerSnapshot {
    pub graphics_auto: bool,
    pub graphics_level: u32,
    pub fps_unlimited: bool,
    pub fps_cap: u32,
    pub fps_lock_guard: bool,
    pub master_volume: u32,
    pub fflags: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FFlagsResponse {
    pub active: Map<String, Value>,
    pub presets: Vec<FFlagPreset>,
}

pub fn global_basic_settings_path() -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA")?;
    Some(
        PathBuf::from(local)
            .join("Roblox")
            .join("GlobalBasicSettings_13.xml"),
    )
}

/// Returns GlobalBasicSettings_13.xml plus any variant (e.g. GlobalBasicSettings_13_VNG.xml)
/// present in %LOCALAPPDATA%\Roblox so both Global and VNG clients receive FPS/graphics caps.
pub fn global_basic_settings_paths() -> Vec<PathBuf> {
    let Some(primary) = global_basic_settings_path() else {
        return Vec::new();
    };
    let mut paths = vec![primary.clone()];
    if let Some(dir) = primary.parent() {
        if let Ok(entries) = fs::read_dir(dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p == primary || !p.is_file() {
                    continue;
                }
                let name = p
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                if name.starts_with("globalbasicsettings_13") && name.ends_with(".xml") {
                    paths.push(p);
                }
            }
        }
    }
    paths
}

/// Clears Windows Read-Only attribute (if set by Bloxstrap/other tools) before writing XML.
pub fn write_xml_writable(path: &std::path::Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Create Roblox dir failed: {e}"))?;
    }
    if let Ok(meta) = fs::metadata(path) {
        let mut perms = meta.permissions();
        if perms.readonly() {
            perms.set_readonly(false);
            let _ = fs::set_permissions(path, perms);
        }
    }
    fs::write(path, content).map_err(|e| format!("Write Roblox XML failed: {e}"))
}

pub fn client_app_settings_path(custom_install_path: &str) -> Option<PathBuf> {
    let dir = find_active_roblox_dir(custom_install_path)?;
    Some(dir.join("ClientSettings").join("ClientAppSettings.json"))
}

pub fn fflag_presets() -> Vec<FFlagPreset> {
    vec![
        FFlagPreset {
            key: "DFIntTaskSchedulerTargetFps".into(),
            label: "FPS Target Unlock".into(),
            description: "Override Roblox engine frame rate target (e.g. 60, 144, 240, 999)".into(),
            category: "Performance".into(),
            value_type: "number".into(),
            default_value: Value::from(60),
        },
        FFlagPreset {
            key: "FFlagDebugGraphicsPreferD3D11".into(),
            label: "Prefer Direct3D 11".into(),
            description: "Force stable DirectX 11 rendering pipeline for multi-instance".into(),
            category: "Graphics".into(),
            value_type: "boolean".into(),
            default_value: Value::from(true),
        },
        FFlagPreset {
            key: "FFlagDebugGraphicsPreferVulkan".into(),
            label: "Prefer Vulkan Renderer".into(),
            description: "Use Vulkan renderer for lower CPU draw overhead on supported GPUs".into(),
            category: "Graphics".into(),
            value_type: "boolean".into(),
            default_value: Value::from(false),
        },
        FFlagPreset {
            key: "FFlagDisablePostFx".into(),
            label: "Disable Post-Processing".into(),
            description: "Turns off bloom, blur, and sun rays to reduce GPU load".into(),
            category: "Performance".into(),
            value_type: "boolean".into(),
            default_value: Value::from(true),
        },
        FFlagPreset {
            key: "FIntRenderShadowIntensity".into(),
            label: "Shadow Intensity".into(),
            description: "0 disables shadows completely; 75 is Roblox default".into(),
            category: "Graphics".into(),
            value_type: "number".into(),
            default_value: Value::from(0),
        },
        FFlagPreset {
            key: "DFFlagTextureQualityOverrideEnabled".into(),
            label: "Enable Texture Quality Override".into(),
            description: "Allows forcing lower texture mip levels across instances".into(),
            category: "Performance".into(),
            value_type: "boolean".into(),
            default_value: Value::from(true),
        },
        FFlagPreset {
            key: "DFIntTextureQualityOverride".into(),
            label: "Texture Quality Level (0-3)".into(),
            description: "0 = lowest VRAM usage for AFK farming, 3 = crisp textures".into(),
            category: "Performance".into(),
            value_type: "number".into(),
            default_value: Value::from(0),
        },
        FFlagPreset {
            key: "FFlagDebugSkyGray".into(),
            label: "Minimal Gray Skybox".into(),
            description: "Replaces skybox rendering with solid gray for lighter GPU usage".into(),
            category: "Performance".into(),
            value_type: "boolean".into(),
            default_value: Value::from(false),
        },
        FFlagPreset {
            key: "DFFlagDisableDPIScale".into(),
            label: "Disable Windows DPI Scaling".into(),
            description: "Keeps crisp 1:1 pixel rendering on HiDPI displays".into(),
            category: "Display".into(),
            value_type: "boolean".into(),
            default_value: Value::from(true),
        },
        FFlagPreset {
            key: "FIntDebugForceMSAASamples".into(),
            label: "Anti-Aliasing MSAA (0-4)".into(),
            description: "0 disables MSAA for max FPS; 4 enables smoother edges".into(),
            category: "Graphics".into(),
            value_type: "number".into(),
            default_value: Value::from(0),
        },
        FFlagPreset {
            key: "FFlagDebugDisableTelemetryEphemeralCounter".into(),
            label: "Disable Telemetry Counters".into(),
            description: "Reduces background telemetry traffic per Roblox instance".into(),
            category: "Privacy".into(),
            value_type: "boolean".into(),
            default_value: Value::from(true),
        },
        FFlagPreset {
            key: "FFlagDebugDisableTelemetryPoint".into(),
            label: "Disable Telemetry Points".into(),
            description: "Suppresses periodic analytics point pings".into(),
            category: "Privacy".into(),
            value_type: "boolean".into(),
            default_value: Value::from(true),
        },
    ]
}

pub fn patch_xml_tag(xml: &str, tag_type: &str, name: &str, new_value: &str) -> String {
    let pattern = format!(
        r#"<{}\s+name="{}">[^<]*</{}>"#,
        regex::escape(tag_type),
        regex::escape(name),
        regex::escape(tag_type)
    );
    let replacement = format!(r#"<{tag_type} name="{name}">{new_value}</{tag_type}>"#);
    if let Ok(re) = Regex::new(&pattern) {
        if re.is_match(xml) {
            return re.replace_all(xml, replacement.as_str()).to_string();
        }
    }

    // Insert cleanly before </Properties> if missing
    if let Some(pos) = xml.find("</Properties>") {
        let mut out = String::with_capacity(xml.len() + replacement.len() + 8);
        out.push_str(&xml[..pos]);
        out.push_str("      ");
        out.push_str(&replacement);
        out.push('\n');
        out.push_str(&xml[pos..]);
        out
    } else {
        xml.to_string()
    }
}

pub fn read_xml_tag_u32(xml: &str, tag_type: &str, name: &str) -> Option<u32> {
    let pattern = format!(
        r#"<{}\s+name="{}">([^<]*)</{}>"#,
        regex::escape(tag_type),
        regex::escape(name),
        regex::escape(tag_type)
    );
    let re = Regex::new(&pattern).ok()?;
    let caps = re.captures(xml)?;
    caps.get(1)?.as_str().trim().parse::<u32>().ok()
}

pub fn apply_graphics_xml(auto: bool, level: u32) -> Result<(), String> {
    let paths = global_basic_settings_paths();
    if paths.is_empty() {
        return Err("LOCALAPPDATA not available".to_string());
    }
    let clamped = level.clamp(1, 21);
    let saved_quality = if auto { 0 } else { clamped };
    for path in paths {
        let existed = path.exists();
        let xml = if existed {
            fs::read_to_string(&path).map_err(|e| format!("Read Roblox XML failed: {e}"))?
        } else {
            default_global_settings_xml()
        };

        let patched = patch_xml_tag(&xml, "token", "SavedQualityLevel", &saved_quality.to_string());
        let patched = patch_xml_tag(
            &patched,
            "int",
            "GraphicsQualityLevel",
            &clamped.to_string(),
        );
        if existed && patched == xml {
            continue;
        }
        write_xml_writable(&path, &patched)?;
    }
    Ok(())
}

pub fn apply_fps_xml_and_fflags(
    unlimited: bool,
    cap: u32,
    custom_install_path: &str,
) -> Result<(), String> {
    let target = if unlimited { 9999 } else { cap.clamp(5, 240) };

    for path in global_basic_settings_paths() {
        let existing_xml = if path.exists() {
            fs::read_to_string(&path).ok()
        } else {
            None
        };
        let xml = existing_xml
            .clone()
            .unwrap_or_else(default_global_settings_xml);
        let patched = patch_xml_tag(&xml, "int", "FramerateCap", &target.to_string());
        if existing_xml.as_deref() == Some(patched.as_str()) {
            continue;
        }
        write_xml_writable(&path, &patched)?;
    }

    // Mirror target FPS into ClientAppSettings.json if an active Roblox install exists
    if let Some(fflags_path) = client_app_settings_path(custom_install_path) {
        let mut flags = read_fflags_map(custom_install_path);
        flags.insert("DFIntTaskSchedulerTargetFps".to_string(), Value::from(target));
        flags.insert(
            "FFlagTaskSchedulerLimitTargetFpsTo2402".to_string(),
            Value::from(false),
        );
        write_fflags_to_path(&fflags_path, &flags)?;
    }

    Ok(())
}

pub fn enforce_fps_lock_guard_target(enabled: bool, unlimited: bool, cap: u32) -> bool {
    if !enabled {
        return false;
    }
    let desired = if unlimited { 9999 } else { cap.clamp(5, 240) };
    let mut restored_any = false;
    for path in global_basic_settings_paths() {
        let Ok(xml) = fs::read_to_string(&path) else {
            continue;
        };
        if read_xml_tag_u32(&xml, "int", "FramerateCap") == Some(desired) {
            continue;
        }
        let patched = patch_xml_tag(&xml, "int", "FramerateCap", &desired.to_string());
        if write_xml_writable(&path, &patched).is_ok() {
            restored_any = true;
        }
    }
    restored_any
}

pub fn enforce_fps_lock_guard(settings: &AppSettings) -> bool {
    enforce_fps_lock_guard_target(settings.fps_lock_guard, settings.fps_unlimited, settings.fps_cap)
}

pub fn read_fflags_map(custom_install_path: &str) -> Map<String, Value> {
    let Some(path) = client_app_settings_path(custom_install_path) else {
        return Map::new();
    };
    let Ok(raw) = fs::read_to_string(path) else {
        return Map::new();
    };
    match serde_json::from_str::<Value>(&raw) {
        Ok(Value::Object(map)) => map,
        _ => Map::new(),
    }
}

pub fn write_fflags_map(
    custom_install_path: &str,
    flags: &Map<String, Value>,
) -> Result<(), String> {
    let path = client_app_settings_path(custom_install_path).ok_or_else(|| {
        "No Roblox installation detected to write ClientAppSettings.json".to_string()
    })?;
    write_fflags_to_path(&path, flags)
}

fn write_fflags_to_path(path: &PathBuf, flags: &Map<String, Value>) -> Result<(), String> {
    let sanitized = sanitize_fflags_map(flags);
    let json = serde_json::to_string_pretty(&Value::Object(sanitized))
        .map_err(|e| format!("Serialize ClientAppSettings.json failed: {e}"))?;
    if let Ok(existing) = fs::read_to_string(path) {
        if existing == json {
            return Ok(());
        }
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Create ClientSettings dir failed: {e}"))?;
    }
    fs::write(path, json).map_err(|e| format!("Write ClientAppSettings.json failed: {e}"))
}

pub fn sanitize_fflags_map(flags: &Map<String, Value>) -> Map<String, Value> {
    let mut out = Map::new();
    for (k, v) in flags {
        let key = k.trim();
        if key.is_empty() || key.len() > 128 {
            continue;
        }
        if !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            continue;
        }
        match v {
            Value::Bool(_) | Value::Number(_) | Value::String(_) => {
                out.insert(key.to_string(), v.clone());
            }
            _ => {}
        }
    }
    // Enforce strict renderer mutual exclusion: D3D11 and Vulkan must never both be true
    let d3d11_on = out
        .get("FFlagDebugGraphicsPreferD3D11")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let vulkan_on = out
        .get("FFlagDebugGraphicsPreferVulkan")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if d3d11_on && vulkan_on {
        out.remove("FFlagDebugGraphicsPreferVulkan");
    }
    out
}

pub fn read_mixer_snapshot(settings: &AppSettings) -> MixerSnapshot {
    let mut graphics_auto = settings.graphics_auto;
    let mut graphics_level = settings.graphics_level;
    let mut fps_cap = settings.fps_cap;
    let mut fps_unlimited = settings.fps_unlimited;

    if let Some(path) = global_basic_settings_path() {
        if let Ok(xml) = fs::read_to_string(path) {
            if let Some(q) = read_xml_tag_u32(&xml, "token", "SavedQualityLevel") {
                if q == 0 {
                    graphics_auto = true;
                } else {
                    graphics_auto = false;
                    graphics_level = q.clamp(1, 21);
                }
            }
            if let Some(fps) = read_xml_tag_u32(&xml, "int", "FramerateCap") {
                if fps >= 999 {
                    fps_unlimited = true;
                } else if fps >= 5 {
                    fps_unlimited = false;
                    fps_cap = fps.clamp(5, 240);
                }
            }
        }
    }

    MixerSnapshot {
        graphics_auto,
        graphics_level,
        fps_unlimited,
        fps_cap,
        fps_lock_guard: settings.fps_lock_guard,
        master_volume: settings.master_volume,
        fflags: read_fflags_map(&settings.custom_install_path),
    }
}

fn default_global_settings_xml() -> String {
    r#"<roblox xmlns:xmime="http://www.w3.org/2005/05/xmlmime" version="4">
  <Item class="UserGameSettings" referent="RBX0">
    <Properties>
      <int name="FramerateCap">60</int>
      <token name="SavedQualityLevel">0</token>
      <int name="GraphicsQualityLevel">3</int>
    </Properties>
  </Item>
</roblox>
"#
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn patches_existing_and_missing_xml_tags() {
        let xml = default_global_settings_xml();
        let updated = patch_xml_tag(&xml, "int", "FramerateCap", "144");
        assert_eq!(read_xml_tag_u32(&updated, "int", "FramerateCap"), Some(144));

        let updated = patch_xml_tag(&updated, "token", "SavedQualityLevel", "5");
        assert_eq!(
            read_xml_tag_u32(&updated, "token", "SavedQualityLevel"),
            Some(5)
        );

        let inserted = patch_xml_tag(&updated, "int", "CustomTestTag", "42");
        assert_eq!(read_xml_tag_u32(&inserted, "int", "CustomTestTag"), Some(42));
    }

    #[test]
    fn sanitizes_fflags_json_map() {
        let mut raw = Map::new();
        raw.insert("DFIntTaskSchedulerTargetFps".into(), Value::from(144));
        raw.insert("FFlagDisablePostFx".into(), Value::from(true));
        raw.insert("bad key with spaces".into(), Value::from(1));
        raw.insert("NestedObj".into(), serde_json::json!({"a": 1}));

        let clean = sanitize_fflags_map(&raw);
        assert_eq!(clean.len(), 2);
        assert_eq!(clean["DFIntTaskSchedulerTargetFps"], Value::from(144));
        assert_eq!(clean["FFlagDisablePostFx"], Value::from(true));

        // Renderer mutual exclusion: D3D11 + Vulkan both true -> keeps D3D11, drops Vulkan
        let mut conflict = Map::new();
        conflict.insert("FFlagDebugGraphicsPreferD3D11".into(), Value::from(true));
        conflict.insert("FFlagDebugGraphicsPreferVulkan".into(), Value::from(true));
        let resolved = sanitize_fflags_map(&conflict);
        assert_eq!(
            resolved.get("FFlagDebugGraphicsPreferD3D11"),
            Some(&Value::from(true))
        );
        assert!(!resolved.contains_key("FFlagDebugGraphicsPreferVulkan"));
    }

    #[test]
    fn write_xml_writable_clears_readonly_attribute() {
        let tmp = std::env::temp_dir().join(format!(
            "frieren_ro_xml_test_{}.xml",
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let xml = default_global_settings_xml();
        fs::write(&tmp, &xml).expect("seed xml");
        let mut perms = fs::metadata(&tmp).expect("meta").permissions();
        perms.set_readonly(true);
        fs::set_permissions(&tmp, perms).expect("set readonly");

        let patched = patch_xml_tag(&xml, "int", "FramerateCap", "60");
        write_xml_writable(&tmp, &patched).expect("write clears readonly");
        let after = fs::read_to_string(&tmp).expect("read back");
        assert_eq!(read_xml_tag_u32(&after, "int", "FramerateCap"), Some(60));
        let _ = fs::remove_file(&tmp);
    }
}
