use std::sync::Arc;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use chrono::Utc;
use reqwest::multipart::{Form, Part};
use serde_json::json;
use url::Url;

use crate::state::{AppState, CropRegion};

pub fn validate_webhook_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Webhook URL is empty".to_string());
    }
    let parsed = Url::parse(trimmed).map_err(|_| "Invalid URL format".to_string())?;
    if parsed.scheme() != "https" {
        return Err("Discord webhook URL must use https://".to_string());
    }
    let host = parsed
        .host_str()
        .map(|h| h.to_ascii_lowercase())
        .unwrap_or_default();
    let allowed_host = matches!(
        host.as_str(),
        "discord.com"
            | "www.discord.com"
            | "discordapp.com"
            | "www.discordapp.com"
            | "ptb.discord.com"
            | "canary.discord.com"
    );
    if !allowed_host {
        return Err("Webhook URL must point to discord.com or discordapp.com".to_string());
    }

    let segments: Vec<&str> = parsed
        .path_segments()
        .map(|s| s.filter(|p| !p.is_empty()).collect())
        .unwrap_or_default();

    let webhook_tail = if segments.len() >= 4 && segments[0] == "api" && segments[1] == "webhooks" {
        &segments[2..]
    } else if segments.len() >= 5
        && segments[0] == "api"
        && segments[1].starts_with('v')
        && segments[2] == "webhooks"
    {
        &segments[3..]
    } else {
        return Err("URL path must match /api/webhooks/<id>/<token>".to_string());
    };

    let id = webhook_tail.first().copied().unwrap_or("");
    let token = webhook_tail.get(1).copied().unwrap_or("");
    if id.len() < 10 || !id.chars().all(|c| c.is_ascii_digit()) {
        return Err("Invalid Discord webhook ID".to_string());
    }
    if token.len() < 20 {
        return Err("Invalid Discord webhook token".to_string());
    }

    Ok(parsed)
}

pub async fn test_webhook(http: &reqwest::Client, url: &str) -> Result<(bool, String), String> {
    let parsed = validate_webhook_url(url)?;
    let payload = json!({
        "username": "Frieren Manager",
        "embeds": [{
            "title": "Frieren Manager — Webhook Connected",
            "description": "Tracking telemetry is active. Automated instance captures will appear in this channel.",
            "color": 0x67B8FF,
            "timestamp": Utc::now().to_rfc3339(),
            "footer": { "text": "Frieren Manager • Aureole Telemetry" }
        }]
    });

    let resp = http
        .post(parsed.as_str())
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("Webhook network error: {e}"))?;

    if resp.status().is_success() {
        Ok((true, "Webhook verified & test message delivered".to_string()))
    } else {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        Ok((false, format!("Discord returned HTTP {status}: {body}")))
    }
}

pub async fn capture_and_send(
    state: &Arc<AppState>,
    account_id: &str,
    webhook_url_override: Option<String>,
    crop_override: Option<CropRegion>,
) -> Result<(bool, String), String> {
    let url = webhook_url_override
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| state.settings.read().webhook_url.clone());
    let parsed = validate_webhook_url(&url)?;

    let (pid, ram_mb) = {
        let instances = state.instances.read();
        let inst = instances
            .get(account_id)
            .ok_or_else(|| "Account instance is not currently running".to_string())?;
        (inst.pid, inst.ram_mb)
    };

    let (username, place_id, stored_crop) = {
        let accounts = state.accounts.read();
        let acc = accounts
            .iter()
            .find(|a| a.id == account_id)
            .ok_or_else(|| "Account not found".to_string())?;
        (acc.username.clone(), acc.place_id.clone(), acc.crop_region.clone())
    };

    let crop = crop_override.or(stored_crop);
    let b64 = state.helper.capture(pid, crop.as_ref()).await?;
    let png_bytes = B64
        .decode(b64.trim())
        .map_err(|e| format!("Invalid capture base64: {e}"))?;

    let payload_json = json!({
        "username": "Frieren Manager",
        "embeds": [{
            "title": format!("Instance Snapshot — {username}"),
            "color": 0x67B8FF,
            "fields": [
                { "name": "Account", "value": format!("`{username}`"), "inline": true },
                { "name": "PID", "value": format!("`{pid}`"), "inline": true },
                { "name": "RAM", "value": format!("`{ram_mb} MB`"), "inline": true },
                { "name": "Place ID", "value": if place_id.is_empty() { "`—`".to_string() } else { format!("`{place_id}`") }, "inline": true }
            ],
            "image": { "url": "attachment://capture.png" },
            "timestamp": Utc::now().to_rfc3339(),
            "footer": { "text": "Frieren Manager • Auto-Tracking" }
        }]
    });

    let file_part = Part::bytes(png_bytes)
        .file_name("capture.png")
        .mime_str("image/png")
        .map_err(|e| format!("Multipart image error: {e}"))?;

    let form = Form::new()
        .text("payload_json", payload_json.to_string())
        .part("files[0]", file_part);

    let resp = state
        .http
        .post(parsed.as_str())
        .multipart(form)
        .send()
        .await
        .map_err(|e| format!("Webhook upload error: {e}"))?;

    if resp.status().is_success() {
        state.push_log(
            "WEBHOOK",
            "info",
            format!("Sent capture for {username}"),
            format!("pid={pid} cropped={}", crop.is_some()),
        );
        Ok((true, format!("Snapshot sent for {username}")))
    } else {
        let status = resp.status();
        let err_msg = format!("Discord webhook HTTP {status}");
        state.push_log("ERR", "error", err_msg.clone(), format!("account={username}"));
        Ok((false, err_msg))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_discord_webhook_urls() {
        assert!(validate_webhook_url(
            "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz1234567890"
        )
        .is_ok());
        assert!(validate_webhook_url(
            "https://discordapp.com/api/v10/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz1234567890"
        )
        .is_ok());
        assert!(validate_webhook_url(
            "https://canary.discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz1234567890"
        )
        .is_ok());

        // Reject insecure, wrong host, or malformed path
        assert!(validate_webhook_url("http://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz1234567890").is_err());
        assert!(validate_webhook_url("https://evil.example.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz1234567890").is_err());
        assert!(validate_webhook_url("https://discord.com/api/webhooks/notanumber/short").is_err());
        assert!(validate_webhook_url("").is_err());
    }
}
