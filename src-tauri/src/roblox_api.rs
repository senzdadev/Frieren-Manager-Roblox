use std::collections::HashSet;

use regex::Regex;
use reqwest::header::HeaderValue;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use url::Url;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidatedAccount {
    pub user_id: u64,
    pub username: String,
    pub display_name: String,
    pub avatar_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameItem {
    pub universe_id: u64,
    pub place_id: String,
    pub name: String,
    pub creator: String,
    pub playing: u64,
    pub visits: u64,
    pub up_votes: u64,
    pub down_votes: u64,
    pub thumbnail_url: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
    pub id: String,
    pub playing: u32,
    pub max_players: u32,
    pub ping: u32,
    pub fps: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerListResponse {
    pub servers: Vec<ServerInfo>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedTarget {
    pub place_id: String,
    pub server_link: String,
    pub name: String,
    pub thumbnail_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedTarget {
    pub place_id: String,
    pub server_link: String,
    pub private_server_code: Option<String>,
    pub share_code: Option<String>,
    pub job_id: Option<String>,
}

fn strip_invisible_chars(input: &str) -> String {
    input
        .chars()
        .filter(|&c| !matches!(c, '\u{FEFF}' | '\u{200B}' | '\u{200C}' | '\u{200D}' | '\u{2060}' | '\u{00A0}'))
        .collect()
}

fn extract_cookie_from_json(raw: &str) -> Vec<String> {
    let trimmed = raw.trim();
    if !(trimmed.starts_with('[') || trimmed.starts_with('{')) {
        return Vec::new();
    }
    let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    fn visit(v: &Value, out: &mut Vec<String>) {
        match v {
            Value::Array(arr) => {
                for item in arr {
                    visit(item, out);
                }
            }
            Value::Object(map) => {
                let is_roblo = map
                    .get("name")
                    .and_then(|n| n.as_str())
                    .map(|n| n.trim().eq_ignore_ascii_case(".ROBLOSECURITY"))
                    .unwrap_or(false);
                if is_roblo {
                    if let Some(val_str) = map.get("value").and_then(|x| x.as_str()) {
                        let c = clean_cookie_token(val_str);
                        if !c.is_empty() {
                            out.push(c);
                        }
                    }
                    return;
                }
                if let Some(val_str) = map.get(".ROBLOSECURITY").and_then(|x| x.as_str()) {
                    let c = clean_cookie_token(val_str);
                    if !c.is_empty() {
                        out.push(c);
                    }
                }
                for child in map.values() {
                    if child.is_array() || child.is_object() {
                        visit(child, out);
                    }
                }
            }
            _ => {}
        }
    }
    visit(&val, &mut out);
    out
}

fn is_wrapped_cookie_continuation(line: &str) -> bool {
    let t = line
        .trim()
        .trim_end_matches([';', '"', '\'', '`', ',', '}', ']', '\u{201C}', '\u{201D}']);
    !t.is_empty()
        && !t.contains("_|WARNING:")
        && !t.to_ascii_lowercase().contains(".roblosecurity=")
        && t.bytes().all(|b| {
            b.is_ascii_alphanumeric() || matches!(b, b'_' | b'|' | b'-' | b'.' | b'+' | b'/' | b'=' | b'!')
        })
}

fn clean_cookie_token(raw: &str) -> String {
    let stripped = strip_invisible_chars(raw);
    let mut s = stripped.trim().to_string();
    if s.is_empty() {
        return String::new();
    }

    let mut has_marker = false;
    // 1. Prefer slicing directly from Roblox's standard `_|WARNING:` marker (handles `user:pass:cookie`,
    //    `user|pass|cookie`, `Cookie: ...; .ROBLOSECURITY=...`, Discord notes, etc.)
    if let Some(pos) = s.find("_|WARNING:") {
        has_marker = true;
        let after = &s[pos..];
        // Stop before a second cookie if multiple were pasted into a single box
        let single = if let Some(next_pos) = after[10..].find("_|WARNING:") {
            &after[..10 + next_pos]
        } else {
            after
        };
        s = single.to_string();
    } else {
        // 2. Otherwise look for `.ROBLOSECURITY=` anywhere (case-insensitive)
        let lower = s.to_ascii_lowercase();
        if let Some(pos) = lower.find(".roblosecurity=") {
            has_marker = true;
            s = s[pos + ".roblosecurity=".len()..].to_string();
        } else if let Some(rest) = s
            .strip_prefix("Cookie:")
            .or_else(|| s.strip_prefix("cookie:"))
        {
            s = rest.trim().to_string();
        }
    }

    // Join hard-wrapped lines belonging to the same cookie, stopping before notes/other lines
    let mut joined = String::with_capacity(s.len());
    for (idx, line) in s.lines().enumerate() {
        let part = line.trim();
        if part.is_empty() {
            if !joined.is_empty() {
                break;
            }
            continue;
        }
        if idx == 0 {
            joined.push_str(part);
        } else if is_wrapped_cookie_continuation(part) {
            joined.push_str(part);
        } else {
            break;
        }
    }

    // Cut off trailing cookie attributes/delimiters; only split on whitespace when a cookie marker was found
    let cut = if has_marker {
        joined
            .split([';', '"', '\'', '`', ',', '}', ']', '\u{201C}', '\u{201D}', '\t', ' '])
            .next()
            .unwrap_or("")
    } else {
        joined
            .split([';', '"', '\'', '`', ',', '}', ']', '\u{201C}', '\u{201D}'])
            .next()
            .unwrap_or("")
    };

    cut.trim().to_string()
}

pub fn clean_cookie(raw: &str) -> String {
    let from_json = extract_cookie_from_json(raw);
    if let Some(first) = from_json.into_iter().next() {
        return first;
    }
    clean_cookie_token(raw)
}

/// Validates and builds a safe HTTP `Cookie: .ROBLOSECURITY=<value>` header so reqwest
/// can never fail with an opaque `builder error` on non-ASCII, CRLF, or malformed input.
pub fn build_cookie_header(raw_cookie: &str) -> Result<(String, HeaderValue), String> {
    let cookie = clean_cookie(raw_cookie);
    if cookie.is_empty() {
        return Err("Cookie không được để trống.".to_string());
    }
    if cookie.len() < 12 || !cookie.bytes().all(|b| b.is_ascii_graphic() && b != b';') {
        return Err(
            "Cookie .ROBLOSECURITY không hợp lệ (quá ngắn, chứa ký tự lạ hoặc không phải ASCII). Hãy dán đúng chuỗi bắt đầu bằng _|WARNING:-DO-NOT-SHARE-THIS..."
                .to_string(),
        );
    }
    let header_str = format!(".ROBLOSECURITY={cookie}");
    let header_val = HeaderValue::from_str(&header_str).map_err(|_| {
        "Cookie .ROBLOSECURITY không hợp lệ (sai định dạng HTTP header). Hãy kiểm tra lại chuỗi đã dán."
            .to_string()
    })?;
    Ok((cookie, header_val))
}

/// Extract and deduplicate all `.ROBLOSECURITY` cookies from bulk text, `.txt`/`.csv` combo lists
/// (`user:pass:cookie`, `user|pass|cookie`, raw lines), or Cookie-Editor JSON exports.
/// Returns `(Vec<(1-based line number, cleaned_cookie)>, skipped_duplicates_count)`.
pub fn extract_cookies_from_bulk_text(raw: &str) -> (Vec<(usize, String)>, usize) {
    let stripped = strip_invisible_chars(raw);
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut skipped_dups = 0usize;

    let mut push_candidate = |line_no: usize, cand: String| {
        if cand.is_empty() {
            return;
        }
        if seen.insert(cand.clone()) {
            out.push((line_no, cand));
        } else {
            skipped_dups += 1;
        }
    };

    // 1. Cookie-Editor / EditThisCookie JSON array or object
    let from_json = extract_cookie_from_json(&stripped);
    if !from_json.is_empty() {
        for (i, c) in from_json.into_iter().enumerate() {
            push_candidate(i + 1, c);
        }
        return (out, skipped_dups);
    }

    // 2. Line-by-line (also handles multiple `_|WARNING:` cookies pasted on the same line)
    for (idx, line) in stripped.lines().enumerate() {
        let t = line.trim();
        if t.is_empty() || t.starts_with('#') || t.starts_with("//") {
            continue;
        }
        let line_no = idx + 1;
        let warning_positions: Vec<usize> = t.match_indices("_|WARNING:").map(|(p, _)| p).collect();
        if warning_positions.len() > 1 {
            for w_idx in 0..warning_positions.len() {
                let start = warning_positions[w_idx];
                let end = warning_positions
                    .get(w_idx + 1)
                    .copied()
                    .unwrap_or(t.len());
                let slice = &t[start..end];
                push_candidate(line_no, clean_cookie_token(slice));
            }
        } else {
            push_candidate(line_no, clean_cookie_token(t));
        }
    }

    (out, skipped_dups)
}

pub fn parse_target_input(input: &str) -> ParsedTarget {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return ParsedTarget {
            place_id: String::new(),
            server_link: String::new(),
            private_server_code: None,
            share_code: None,
            job_id: None,
        };
    }

    if trimmed.chars().all(|c| c.is_ascii_digit()) {
        return ParsedTarget {
            place_id: trimmed.to_string(),
            server_link: String::new(),
            private_server_code: None,
            share_code: None,
            job_id: None,
        };
    }

    let mut place_id = String::new();
    let mut server_link = String::new();
    let mut private_server_code = None;
    let mut share_code = None;
    let mut job_id = None;

    if let Ok(url) = Url::parse(trimmed) {
        let path = url.path();
        if let Ok(re) = Regex::new(r"(?i)/(?:games|places)/(\d+)") {
            if let Some(caps) = re.captures(path) {
                place_id = caps[1].to_string();
            }
        }
        for (k, v) in url.query_pairs() {
            let kl = k.to_ascii_lowercase();
            if kl == "placeid" && place_id.is_empty() && v.chars().all(|c| c.is_ascii_digit()) {
                place_id = v.to_string();
            } else if kl == "privateserverlinkcode" || kl == "linkcode" {
                private_server_code = Some(v.to_string());
                server_link = trimmed.to_string();
            } else if kl == "code" && path.to_ascii_lowercase().contains("/share") {
                share_code = Some(v.to_string());
                server_link = trimmed.to_string();
            } else if kl == "gameinstanceid" || kl == "jobid" {
                job_id = Some(v.to_string());
            }
        }
        if server_link.is_empty() && (path.to_ascii_lowercase().contains("/share")) {
            server_link = trimmed.to_string();
        }
    } else if let Ok(re) = Regex::new(r"\b(\d{5,})\b") {
        if let Some(caps) = re.captures(trimmed) {
            place_id = caps[1].to_string();
        }
    }

    ParsedTarget {
        place_id,
        server_link,
        private_server_code,
        share_code,
        job_id,
    }
}

pub async fn validate_cookie(http: &Client, raw_cookie: &str) -> Result<ValidatedAccount, String> {
    let (_cookie, cookie_header) = build_cookie_header(raw_cookie)?;

    let mut attempt = 0u8;
    let resp = loop {
        let r = http
            .get("https://users.roblox.com/v1/users/authenticated")
            .header(reqwest::header::COOKIE, cookie_header.clone())
            .send()
            .await
            .map_err(|e| format!("Không kết nối được tới máy chủ Roblox: {e}"))?;
        if r.status().as_u16() == 429 && attempt == 0 {
            attempt += 1;
            tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
            continue;
        }
        break r;
    };

    if resp.status().as_u16() == 401 {
        return Err("Cookie không hợp lệ hoặc đã hết hạn (HTTP 401)".to_string());
    }
    if !resp.status().is_success() {
        return Err(format!(
            "Cookie không hợp lệ hoặc Roblox từ chối (HTTP {})",
            resp.status().as_u16()
        ));
    }

    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid JSON from Roblox users API: {e}"))?;

    let user_id = body
        .get("id")
        .and_then(|v| v.as_u64())
        .ok_or_else(|| "Missing userId in Roblox response".to_string())?;
    let username = body
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("Unknown")
        .to_string();
    let display_name = body
        .get("displayName")
        .and_then(|v| v.as_str())
        .unwrap_or(&username)
        .to_string();

    let avatar_url = fetch_avatar_headshot(http, user_id).await.unwrap_or_default();

    Ok(ValidatedAccount {
        user_id,
        username,
        display_name,
        avatar_url,
    })
}

pub async fn fetch_avatar_headshot(http: &Client, user_id: u64) -> Option<String> {
    let url = format!(
        "https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds={user_id}&size=150x150&format=Png&isCircular=false"
    );
    let resp = http.get(&url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body: Value = resp.json().await.ok()?;
    body.get("data")?
        .as_array()?
        .first()?
        .get("imageUrl")?
        .as_str()
        .map(|s| s.to_string())
}

fn is_retryable_auth_status(code: u16) -> bool {
    matches!(code, 429 | 500 | 502 | 503 | 504)
}

fn auth_retry_delay_ms(attempt: usize, retry_after_header: Option<&str>) -> u64 {
    if let Some(secs) = retry_after_header.and_then(|s| s.trim().parse::<u64>().ok()) {
        return secs.clamp(1, 10) * 1000;
    }
    match attempt {
        0 => 1500,
        _ => 3000,
    }
}

pub async fn get_auth_ticket(http: &Client, raw_cookie: &str) -> Result<String, String> {
    let (_cookie, cookie_header) = build_cookie_header(raw_cookie)
        .map_err(|e| format!("Cookie tài khoản không hợp lệ: {e}"))?;
    let endpoint = "https://auth.roblox.com/v1/authentication-ticket";
    let mut csrf_token: Option<String> = None;

    for attempt in 0..3usize {
        let mut req = http
            .post(endpoint)
            .header(reqwest::header::COOKIE, cookie_header.clone())
            .header("Referer", "https://www.roblox.com/")
            .header("Content-Type", "application/json");
        if let Some(ref token) = csrf_token {
            req = req.header("x-csrf-token", token.as_str());
        }

        let first = match req.body("{}").send().await {
            Ok(r) => r,
            Err(e) => {
                if attempt < 2 {
                    let delay_ms = auth_retry_delay_ms(attempt, None);
                    tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
                    continue;
                }
                return Err(format!("Auth ticket request failed: {e}"));
            }
        };

        let resp = if first.status().as_u16() == 403 {
            let Some(csrf) = first
                .headers()
                .get("x-csrf-token")
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string())
            else {
                return Err("Roblox did not return x-csrf-token".to_string());
            };
            csrf_token = Some(csrf.clone());

            match http
                .post(endpoint)
                .header(reqwest::header::COOKIE, cookie_header.clone())
                .header("Referer", "https://www.roblox.com/")
                .header("Content-Type", "application/json")
                .header("x-csrf-token", csrf)
                .body("{}")
                .send()
                .await
            {
                Ok(r) => r,
                Err(e) => {
                    if attempt < 2 {
                        let delay_ms = auth_retry_delay_ms(attempt, None);
                        tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
                        continue;
                    }
                    return Err(format!("Auth ticket retry failed: {e}"));
                }
            }
        } else {
            first
        };

        let status = resp.status().as_u16();
        if is_retryable_auth_status(status) && attempt < 2 {
            let retry_after = resp
                .headers()
                .get(reqwest::header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok());
            let delay_ms = auth_retry_delay_ms(attempt, retry_after);
            tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
            continue;
        }

        if !resp.status().is_success() {
            return Err(format!(
                "Failed to acquire Roblox auth ticket (HTTP {}) — cookie may be expired",
                status
            ));
        }

        return resp
            .headers()
            .get("rbx-authentication-ticket")
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string())
            .ok_or_else(|| "Missing rbx-authentication-ticket header".to_string());
    }

    Err("Failed to acquire Roblox auth ticket after retries".to_string())
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ResolvedShareLink {
    pub place_id: String,
    pub private_server_code: Option<String>,
    pub job_id: Option<String>,
}

pub fn parse_share_link_response(body: &Value) -> ResolvedShareLink {
    let mut out = ResolvedShareLink::default();
    let sources = [
        body.get("privateServerInviteData"),
        body.get("experienceInviteData"),
        body.get("serverInviteData"),
        Some(body),
    ];
    for src in sources.into_iter().flatten() {
        if out.place_id.is_empty() {
            if let Some(pid) = src
                .get("placeId")
                .and_then(|v| v.as_u64().map(|n| n.to_string()).or_else(|| v.as_str().map(|s| s.to_string())))
                .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit()))
            {
                out.place_id = pid;
            }
        }
        if out.private_server_code.is_none() {
            if let Some(code) = src
                .get("linkCode")
                .or_else(|| src.get("privateServerLinkCode"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
            {
                out.private_server_code = Some(code.trim().to_string());
            }
        }
        if out.job_id.is_none() {
            if let Some(inst) = src
                .get("instanceId")
                .or_else(|| src.get("gameInstanceId"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
            {
                out.job_id = Some(inst.trim().to_string());
            }
        }
    }
    out
}

pub async fn resolve_share_link(
    http: &Client,
    raw_cookie: &str,
    code: &str,
) -> Option<ResolvedShareLink> {
    if code.trim().is_empty() {
        return None;
    }
    let (_cookie, cookie_header) = build_cookie_header(raw_cookie).ok()?;
    let endpoint = "https://apis.roblox.com/sharelinks/v1/resolve-link";
    let payload = serde_json::json!({
        "linkId": code.trim(),
        "linkType": "Server"
    });

    let first = http
        .post(endpoint)
        .header(reqwest::header::COOKIE, cookie_header.clone())
        .header("Referer", "https://www.roblox.com/")
        .header("Origin", "https://www.roblox.com")
        .header("Content-Type", "application/json")
        .json(&payload)
        .send()
        .await
        .ok()?;

    let resp = if first.status().as_u16() == 403 {
        let csrf = first
            .headers()
            .get("x-csrf-token")
            .and_then(|v| v.to_str().ok())?
            .to_string();
        http.post(endpoint)
            .header(reqwest::header::COOKIE, cookie_header)
            .header("Referer", "https://www.roblox.com/")
            .header("Origin", "https://www.roblox.com")
            .header("Content-Type", "application/json")
            .header("x-csrf-token", csrf)
            .json(&payload)
            .send()
            .await
            .ok()?
    } else {
        first
    };

    if !resp.status().is_success() {
        return None;
    }
    let body: Value = resp.json().await.ok()?;
    let resolved = parse_share_link_response(&body);
    if resolved.place_id.is_empty()
        && resolved.private_server_code.is_none()
        && resolved.job_id.is_none()
    {
        None
    } else {
        Some(resolved)
    }
}

pub async fn resolve_target(
    http: &Client,
    input: &str,
    auth_cookie: Option<&str>,
) -> Result<ResolvedTarget, String> {
    let mut parsed = parse_target_input(input);

    // If share link has no placeId in URL, try authenticated Roblox sharelinks API first
    if parsed.place_id.is_empty() {
        if let (Some(share_code), Some(cookie)) = (parsed.share_code.as_deref(), auth_cookie) {
            if let Some(resolved) = resolve_share_link(http, cookie, share_code).await {
                if !resolved.place_id.is_empty() {
                    parsed.place_id = resolved.place_id;
                }
            }
        }
    }

    // Fallback: follow HTTP redirect to try extracting /games/<id>
    if parsed.place_id.is_empty() && !parsed.server_link.is_empty() {
        if let Ok(resp) = http.get(&parsed.server_link).send().await {
            let final_url = resp.url().as_str().to_string();
            let redir = parse_target_input(&final_url);
            if !redir.place_id.is_empty() {
                parsed.place_id = redir.place_id;
            }
        }
    }

    let mut name = String::new();
    let mut thumbnail_url = String::new();

    if !parsed.place_id.is_empty() {
        if let Some(universe_id) = place_to_universe(http, &parsed.place_id).await {
            let mut games = fetch_games_by_universes(http, &[universe_id]).await;
            if games.is_empty() {
                if let Some(curated) = offline_curated_fallback()
                    .into_iter()
                    .find(|g| g.universe_id == universe_id || g.place_id == parsed.place_id)
                {
                    games.push(curated);
                } else {
                    games.push(GameItem {
                        universe_id,
                        place_id: parsed.place_id.clone(),
                        name: format!("Place {}", parsed.place_id),
                        creator: "Roblox".into(),
                        playing: 0,
                        visits: 0,
                        up_votes: 0,
                        down_votes: 0,
                        thumbnail_url: String::new(),
                        description: String::new(),
                    });
                }
                hydrate_thumbnails(http, &mut games).await;
            }
            if let Some(first) = games.into_iter().next() {
                name = first.name;
                thumbnail_url = first.thumbnail_url;
            }
        }
    }

    if parsed.place_id.is_empty() && parsed.server_link.is_empty() {
        return Err("Could not recognize a valid Roblox Place ID or Server Link".to_string());
    }

    Ok(ResolvedTarget {
        place_id: parsed.place_id,
        server_link: parsed.server_link,
        name,
        thumbnail_url,
    })
}

async fn place_to_universe(http: &Client, place_id: &str) -> Option<u64> {
    let url = format!("https://apis.roblox.com/universes/v1/places/{place_id}/universe");
    let resp = http.get(&url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body: Value = resp.json().await.ok()?;
    body.get("universeId")?.as_u64()
}

pub async fn fetch_public_servers(
    http: &Client,
    place_id: &str,
    cursor: Option<&str>,
) -> Result<ServerListResponse, String> {
    let clean_place = place_id.trim();
    if clean_place.is_empty() || !clean_place.chars().all(|c| c.is_ascii_digit()) {
        return Err("Place ID must be numeric".to_string());
    }
    let mut url = format!(
        "https://games.roblox.com/v1/games/{clean_place}/servers/Public?sortOrder=Asc&limit=50"
    );
    if let Some(c) = cursor {
        if !c.trim().is_empty() {
            url.push_str("&cursor=");
            url.push_str(&urlencoding_simple(c.trim()));
        }
    }

    let resp = http
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Failed to fetch public servers: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!(
            "Roblox servers API returned HTTP {}",
            resp.status().as_u16()
        ));
    }

    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid servers JSON: {e}"))?;

    let next_cursor = body
        .get("nextPageCursor")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let mut servers = Vec::new();
    if let Some(arr) = body.get("data").and_then(|v| v.as_array()) {
        for item in arr {
            let id = item
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string();
            if id.is_empty() {
                continue;
            }
            servers.push(ServerInfo {
                id,
                playing: item.get("playing").and_then(|v| v.as_u64()).unwrap_or(0) as u32,
                max_players: item.get("maxPlayers").and_then(|v| v.as_u64()).unwrap_or(0) as u32,
                ping: item.get("ping").and_then(|v| v.as_u64()).unwrap_or(0) as u32,
                fps: ((item.get("fps").and_then(|v| v.as_f64()).unwrap_or(60.0)) * 10.0).round()
                    / 10.0,
            });
        }
    }

    Ok(ServerListResponse {
        servers,
        next_cursor,
    })
}

pub async fn fetch_games_charts(
    http: &Client,
    sort: &str,
    query: Option<&str>,
) -> Vec<GameItem> {
    let q = query.map(|s| s.trim()).unwrap_or("");
    if !q.is_empty() {
        if q.chars().all(|c| c.is_ascii_digit()) {
            if let Some(uid) = place_to_universe(http, q).await {
                let live = fetch_games_by_universes(http, &[uid]).await;
                if !live.is_empty() {
                    return live;
                }
                if let Some(curated) = offline_curated_fallback()
                    .into_iter()
                    .find(|g| g.universe_id == uid || g.place_id == q)
                {
                    let mut one = vec![curated];
                    hydrate_thumbnails(http, &mut one).await;
                    return one;
                }
            }
        }
        if let Some(found) = try_omni_search(http, q).await {
            if !found.is_empty() {
                return found;
            }
        }
    } else {
        // 1. Primary: Roblox Explore API (works globally / when unmasked)
        let mut universe_ids: Vec<u64> = Vec::new();
        let sort_ids: &[&str] = match sort {
            "trending" => &["top-trending", "top-playing-now"],
            "up_and_coming" => &["up-and-coming", "top-trending"],
            "top_rated" => &["fun-with-friends", "top-playing-now"],
            "top_grossing" => &["top-revisited", "top-playing-now"],
            _ => &["top-playing-now", "top-trending"],
        };
        for sid in sort_ids {
            if let Some(ids) = fetch_explore_universe_ids(http, sid, 60).await {
                for uid in ids {
                    if !universe_ids.contains(&uid) {
                        universe_ids.push(uid);
                    }
                    if universe_ids.len() >= 60 {
                        break;
                    }
                }
            }
            if universe_ids.len() >= 60 {
                break;
            }
        }
        if !universe_ids.is_empty() {
            let mut games = fetch_games_by_universes(http, &universe_ids).await;
            sort_games_list(&mut games, sort);
            if !games.is_empty() {
                return games;
            }
        }

        // 2. Live multi-seed Omni-Search discovery (works unauthenticated even in regions where explore-api/v1/games are masked)
        let discovered = fetch_omni_discovery(http, sort).await;
        if !discovered.is_empty() {
            return discovered;
        }
    }

    // 3. Curated catalog (30 verified popular games), hydrated with live thumbnails & unmasked metadata when reachable
    let mut games = offline_curated_fallback();
    let curated_uids: Vec<u64> = games.iter().map(|g| g.universe_id).collect();
    let live = fetch_games_by_universes(http, &curated_uids).await;
    if !live.is_empty() {
        games = live;
    } else {
        hydrate_thumbnails(http, &mut games).await;
    }

    if !q.is_empty() {
        let ql = q.to_ascii_lowercase();
        games.retain(|g| {
            g.name.to_ascii_lowercase().contains(&ql)
                || g.creator.to_ascii_lowercase().contains(&ql)
                || g.place_id.contains(&ql)
        });
    }

    sort_games_list(&mut games, sort);
    games
}

fn sort_games_list(games: &mut [GameItem], sort: &str) {
    match sort {
        "top_rated" => games.sort_by(|a, b| {
            let ta = a.up_votes + a.down_votes;
            let tb = b.up_votes + b.down_votes;
            let qual_a = ta >= 1_000 && a.playing >= 100;
            let qual_b = tb >= 1_000 && b.playing >= 100;
            let ra = a.up_votes as f64 / ta.max(1) as f64;
            let rb = b.up_votes as f64 / tb.max(1) as f64;
            qual_b
                .cmp(&qual_a)
                .then_with(|| {
                    rb.partial_cmp(&ra)
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
                .then_with(|| b.playing.cmp(&a.playing))
        }),
        "top_grossing" => games.sort_by(|a, b| {
            let ea = a.visits.max((a.up_votes + a.down_votes) * 2500);
            let eb = b.visits.max((b.up_votes + b.down_votes) * 2500);
            eb.cmp(&ea).then_with(|| b.playing.cmp(&a.playing))
        }),
        "up_and_coming" => games.sort_by(|a, b| {
            // Highlight rising mid-sized hits before saturated mega-hits while still sorting cleanly by rating & players
            let rising_a = (300..=120_000).contains(&a.playing);
            let rising_b = (300..=120_000).contains(&b.playing);
            let ra = a.up_votes as f64 / (a.up_votes + a.down_votes).max(1) as f64;
            let rb = b.up_votes as f64 / (b.up_votes + b.down_votes).max(1) as f64;
            rising_b
                .cmp(&rising_a)
                .then_with(|| b.playing.cmp(&a.playing))
                .then_with(|| {
                    rb.partial_cmp(&ra)
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
        }),
        "trending" => games.sort_by(|a, b| {
            let score = |g: &GameItem| -> u64 {
                let lower = g.name.to_ascii_lowercase();
                let boost = if lower.contains("upd")
                    || lower.contains("new")
                    || lower.contains("event")
                    || lower.contains("christmas")
                    || lower.contains("winter")
                    || lower.contains("x2")
                    || lower.contains("2x")
                {
                    250_000
                } else {
                    0
                };
                g.playing.saturating_add(boost)
            };
            score(b).cmp(&score(a))
        }),
        _ => games.sort_by(|a, b| b.playing.cmp(&a.playing)),
    }
}

fn parse_omni_search_items(body: &Value) -> Vec<GameItem> {
    let curated_meta: std::collections::HashMap<u64, GameItem> = offline_curated_fallback()
        .into_iter()
        .map(|g| (g.universe_id, g))
        .collect();
    let mut out = Vec::new();
    let Some(groups) = body.get("searchResults").and_then(|v| v.as_array()) else {
        return out;
    };
    for grp in groups {
        let Some(contents) = grp.get("contents").and_then(|v| v.as_array()) else {
            continue;
        };
        for item in contents {
            let universe_id = item.get("universeId").and_then(|v| v.as_u64()).unwrap_or(0);
            let root_place = item
                .get("rootPlaceId")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            let name = item
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if universe_id == 0
                || root_place == 0
                || name.is_empty()
                || name == "[TITLE UNAVAILABLE]"
            {
                continue;
            }
            let raw_creator = item
                .get("creatorName")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let fallback_ref = curated_meta.get(&universe_id);
            let creator = if !raw_creator.is_empty() {
                raw_creator.to_string()
            } else if let Some(c) = fallback_ref {
                c.creator.clone()
            } else {
                "Roblox".to_string()
            };
            let desc = item
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let up_votes = item
                .get("totalUpVotes")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            let down_votes = item
                .get("totalDownVotes")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            let playing = item
                .get("playerCount")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            let visits = fallback_ref.map(|c| c.visits).unwrap_or(0);
            out.push(GameItem {
                universe_id,
                place_id: root_place.to_string(),
                name: name.to_string(),
                creator,
                playing,
                visits,
                up_votes,
                down_votes,
                thumbnail_url: String::new(),
                description: desc.chars().take(280).collect(),
            });
        }
    }
    out
}

async fn fetch_omni_query(http: &Client, query: &str) -> Vec<GameItem> {
    let session_id = uuid::Uuid::new_v4().to_string();
    let url = format!(
        "https://apis.roblox.com/search-api/omni-search?searchQuery={}&pageToken=&sessionId={session_id}&pageType=all",
        urlencoding_simple(query)
    );
    let Ok(resp) = http.get(&url).send().await else {
        return Vec::new();
    };
    if !resp.status().is_success() {
        return Vec::new();
    }
    let Ok(body) = resp.json::<Value>().await else {
        return Vec::new();
    };
    parse_omni_search_items(&body)
}

async fn try_omni_search(http: &Client, query: &str) -> Option<Vec<GameItem>> {
    let mut items = fetch_omni_query(http, query).await;
    if items.is_empty() {
        return None;
    }
    items.truncate(48);
    // Enrich creator & visits if v1/games is unmasked, otherwise keep omni-search items intact
    let uids: Vec<u64> = items.iter().map(|g| g.universe_id).collect();
    let detailed = fetch_games_by_universes(http, &uids).await;
    if !detailed.is_empty() {
        let mut by_uid: std::collections::HashMap<u64, GameItem> =
            detailed.into_iter().map(|g| (g.universe_id, g)).collect();
        for item in &mut items {
            if let Some(d) = by_uid.remove(&item.universe_id) {
                *item = d;
            }
        }
    }
    hydrate_thumbnails(http, &mut items).await;
    Some(items)
}

async fn fetch_omni_discovery(http: &Client, sort: &str) -> Vec<GameItem> {
    let seeds: [&str; 6] = match sort {
        "trending" => ["upd", "new", "christmas", "anime", "steal", "rng"],
        "up_and_coming" => ["obby", "tower", "dungeon", "rpg", "survival", "doors"],
        "top_rated" => ["tycoon", "horror", "anime", "blox", "fisch", "bee"],
        "top_grossing" => ["simulator", "pets", "fruits", "tycoon", "roleplay", "rivals"],
        _ => ["a", "blox", "simulator", "anime", "brookhaven", "adopt"],
    };

    let (r0, r1, r2, r3, r4, r5) = tokio::join!(
        fetch_omni_query(http, seeds[0]),
        fetch_omni_query(http, seeds[1]),
        fetch_omni_query(http, seeds[2]),
        fetch_omni_query(http, seeds[3]),
        fetch_omni_query(http, seeds[4]),
        fetch_omni_query(http, seeds[5]),
    );

    let mut seen = std::collections::HashSet::new();
    let mut merged = Vec::with_capacity(180);
    for batch in [r0, r1, r2, r3, r4, r5] {
        for item in batch {
            if seen.insert(item.universe_id) {
                merged.push(item);
            }
        }
    }
    if merged.is_empty() {
        return Vec::new();
    }

    sort_games_list(&mut merged, sort);
    merged.truncate(60);
    hydrate_thumbnails(http, &mut merged).await;
    merged
}

async fn fetch_explore_universe_ids(http: &Client, sort_id: &str, max_count: usize) -> Option<Vec<u64>> {
    let session_id = uuid::Uuid::new_v4().to_string();
    let url = format!(
        "https://apis.roblox.com/explore-api/v1/get-sort-content?sessionId={session_id}&sortId={sort_id}"
    );
    let resp = http.get(&url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body: Value = resp.json().await.ok()?;
    let mut universe_ids = Vec::new();
    if let Some(arr) = body.get("games").and_then(|v| v.as_array()) {
        for item in arr.iter().take(max_count) {
            if let Some(uid) = item.get("universeId").and_then(|v| v.as_u64()) {
                if uid > 0 && !universe_ids.contains(&uid) {
                    universe_ids.push(uid);
                }
            }
        }
    }
    if universe_ids.is_empty() {
        None
    } else {
        Some(universe_ids)
    }
}

async fn fetch_games_by_universes(http: &Client, universe_ids: &[u64]) -> Vec<GameItem> {
    if universe_ids.is_empty() {
        return Vec::new();
    }

    let mut by_uid: std::collections::HashMap<u64, GameItem> = std::collections::HashMap::new();

    for chunk in universe_ids.chunks(40) {
        let csv: Vec<String> = chunk.iter().map(|u| u.to_string()).collect();
        let joined = csv.join(",");

        let games_url = format!("https://games.roblox.com/v1/games?universeIds={joined}");
        let votes_url = format!("https://games.roblox.com/v1/games/votes?universeIds={joined}");

        let (games_res, votes_res) = tokio::join!(
            http.get(&games_url).send(),
            http.get(&votes_url).send(),
        );

        let games_json: Value = match games_res {
            Ok(r) if r.status().is_success() => r.json().await.unwrap_or(Value::Null),
            _ => continue,
        };

        let mut votes_map = std::collections::HashMap::<u64, (u64, u64)>::new();
        if let Ok(r) = votes_res {
            if r.status().is_success() {
                if let Ok(vj) = r.json::<Value>().await {
                    if let Some(arr) = vj.get("data").and_then(|v| v.as_array()) {
                        for v in arr {
                            if let Some(id) = v.get("id").and_then(|x| x.as_u64()) {
                                if id == 0 {
                                    continue;
                                }
                                let up = v.get("upVotes").and_then(|x| x.as_u64()).unwrap_or(0);
                                let down = v.get("downVotes").and_then(|x| x.as_u64()).unwrap_or(0);
                                votes_map.insert(id, (up, down));
                            }
                        }
                    }
                }
            }
        }

        for item in parse_games_v1_data(&games_json, &votes_map) {
            by_uid.insert(item.universe_id, item);
        }
    }

    if by_uid.is_empty() {
        return Vec::new();
    }

    // Preserve requested universe order
    let mut out = Vec::with_capacity(by_uid.len());
    for uid in universe_ids {
        if let Some(item) = by_uid.remove(uid) {
            out.push(item);
        }
    }
    hydrate_thumbnails(http, &mut out).await;
    out
}

fn parse_games_v1_data(
    games_json: &Value,
    votes_map: &std::collections::HashMap<u64, (u64, u64)>,
) -> Vec<GameItem> {
    let mut out = Vec::new();
    let Some(arr) = games_json.get("data").and_then(|v| v.as_array()) else {
        return out;
    };
    for g in arr {
        let universe_id = g.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
        let root_place = g.get("rootPlaceId").and_then(|v| v.as_u64()).unwrap_or(0);
        let name = g.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
        if universe_id == 0
            || root_place == 0
            || name.is_empty()
            || name == "[TITLE UNAVAILABLE]"
        {
            continue;
        }
        let (up_votes, down_votes) = votes_map.get(&universe_id).copied().unwrap_or((0, 0));
        out.push(GameItem {
            universe_id,
            place_id: root_place.to_string(),
            name: name.to_string(),
            creator: g
                .get("creator")
                .and_then(|c| c.get("name"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or("Roblox Creator")
                .to_string(),
            playing: g.get("playing").and_then(|v| v.as_u64()).unwrap_or(0),
            visits: g.get("visits").and_then(|v| v.as_u64()).unwrap_or(0),
            up_votes,
            down_votes,
            thumbnail_url: String::new(),
            description: g
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .chars()
                .take(280)
                .collect(),
        });
    }
    out
}

async fn hydrate_thumbnails(http: &Client, games: &mut [GameItem]) {
    let need_thumbs: Vec<u64> = games
        .iter()
        .filter(|g| g.universe_id > 0 && g.thumbnail_url.is_empty())
        .map(|g| g.universe_id)
        .collect();
    if need_thumbs.is_empty() {
        return;
    }

    let mut url_map = std::collections::HashMap::<u64, String>::new();
    for chunk in need_thumbs.chunks(40) {
        let joined = chunk
            .iter()
            .map(|u| u.to_string())
            .collect::<Vec<_>>()
            .join(",");
        let thumbs_url = format!(
            "https://thumbnails.roblox.com/v1/games/multiget/thumbnails?universeIds={joined}&countPerUniverse=1&defaults=true&size=768x432&format=Webp&isCircular=false"
        );
        if let Ok(resp) = http.get(&thumbs_url).send().await {
            if resp.status().is_success() {
                if let Ok(tj) = resp.json::<Value>().await {
                    if let Some(arr) = tj.get("data").and_then(|v| v.as_array()) {
                        for entry in arr {
                            if let Some(uid) = entry.get("universeId").and_then(|x| x.as_u64()) {
                                if let Some(img) = entry
                                    .get("thumbnails")
                                    .and_then(|x| x.as_array())
                                    .and_then(|a| a.first())
                                    .and_then(|t| t.get("imageUrl"))
                                    .and_then(|s| s.as_str())
                                    .filter(|s| !s.is_empty())
                                {
                                    url_map.insert(uid, img.to_string());
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Fallback: batch-fetch 256x256 icons for any universe missing a 16:9 thumbnail
    let still_missing: Vec<u64> = need_thumbs
        .iter()
        .copied()
        .filter(|uid| !url_map.contains_key(uid))
        .collect();
    if !still_missing.is_empty() {
        for chunk in still_missing.chunks(40) {
            let joined = chunk
                .iter()
                .map(|u| u.to_string())
                .collect::<Vec<_>>()
                .join(",");
            let icons_url = format!(
                "https://thumbnails.roblox.com/v1/games/icons?universeIds={joined}&size=256x256&format=Webp&isCircular=false"
            );
            if let Ok(resp) = http.get(&icons_url).send().await {
                if resp.status().is_success() {
                    if let Ok(ij) = resp.json::<Value>().await {
                        if let Some(arr) = ij.get("data").and_then(|v| v.as_array()) {
                            for entry in arr {
                                if let (Some(uid), Some(img)) = (
                                    entry.get("targetId").and_then(|x| x.as_u64()),
                                    entry
                                        .get("imageUrl")
                                        .and_then(|x| x.as_str())
                                        .filter(|s| !s.is_empty()),
                                ) {
                                    url_map.entry(uid).or_insert_with(|| img.to_string());
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    for g in games.iter_mut() {
        if g.thumbnail_url.is_empty() {
            if let Some(url) = url_map.get(&g.universe_id) {
                g.thumbnail_url = url.clone();
            }
        }
    }
}

fn offline_curated_fallback() -> Vec<GameItem> {
    const CURATED: &[(u64, &str, &str, &str, u64, u64, u64, u64)] = &[
        (994732206, "2753915549", "Blox Fruits", "Gamer Robot Inc", 962542, 42000000000, 13084183, 1078212),
        (10563114921, "107778070777162", "Steal An Egg", "Roblox Creator", 883543, 4500000000, 4559866, 444206),
        (1686885941, "4924922222", "Brookhaven RP", "Wolfpaq", 319122, 55000000000, 8916565, 1460275),
        (5750914919, "16732694052", "Fisch", "Fisching", 313725, 3200000000, 3232244, 313353),
        (383310974, "920587237", "Adopt Me!", "DreamCraft", 274676, 38000000000, 9724163, 1519989),
        (7326934954, "79546208627805", "99 Nights in the Forest", "Grandma's Favourite Games", 224179, 2800000000, 5693154, 594389),
        (6035872082, "17625359962", "RIVALS", "Nosniy Games", 201523, 3900000000, 11178264, 773893),
        (601130232, "1537690962", "Bee Swarm Simulator", "Onett", 182155, 3600000000, 3102166, 140428),
        (5569032992, "16116270224", "Dandy's World", "BlushCrunch Studio", 129414, 2400000000, 1936031, 225196),
        (3808081382, "10449761463", "The Strongest Battlegrounds", "Yielding Arts", 112451, 9500000000, 5433915, 1055896),
        (7436755782, "126884695634066", "Grow a Garden", "The Garden Game", 89447, 8500000000, 9460170, 1058378),
        (3183403065, "8304191830", "Anime Adventures", "Gomu", 69114, 3400000000, 785363, 67949),
        (3647333358, "9872472334", "Evade", "Hexagon Development Community", 67199, 4800000000, 3370750, 218043),
        (10774954920, "122110802796804", "Horror Stories", "Roblox Creator", 60218, 450000000, 574154, 17911),
        (5361032378, "15532962292", "Sol's RNG", "sol's studio", 49022, 1600000000, 1472379, 136259),
        (5203828273, "15101393044", "Dress To Impress", "Dress To Impress Group", 42306, 5100000000, 4131146, 432020),
        (2619619496, "6872265039", "BedWars", "Easy.gg", 28504, 8900000000, 2510389, 538817),
        (10773435967, "134359460940511", "Shinobi Origins", "Roblox Creator", 22438, 120000000, 74172, 3296),
        (3310460039, "8712817601", "BARRY'S PRISON RUN!", "PlatinumFalls", 16468, 2200000000, 421049, 268211),
        (65241, "189707", "Natural Disaster Survival", "Stickmasterluke", 15713, 3500000000, 4461570, 453023),
        (4777817887, "13772394625", "Blade Ball", "Wiggity.", 14867, 5600000000, 8561125, 600665),
        (703124385, "1962086868", "Tower of Hell", "YXCeptional Studios", 13511, 24000000000, 4432105, 1583351),
        (3317771874, "8737899170", "Pet Simulator 99!", "BIG Games Pets", 12000, 4500000000, 1800000, 150000),
        (6325068386, "18668065416", "Blue Lock: Rivals", "Blue Lock Rivals", 10530, 3200000000, 10361260, 360711),
        (10778517716, "121405506891190", "Build Your WaterPark", "Roblox Creator", 10544, 90000000, 8052, 2713),
        (9534705677, "122446657157717", "Sniper Arena", "Roblox Creator", 10103, 180000000, 372177, 33650),
        (210851291, "537413528", "Build A Boat For Treasure", "Chillz Studios", 8414, 4100000000, 3693150, 261231),
        (1516533665, "4623386862", "Piggy", "MiniToon", 6374, 13000000000, 4103160, 437524),
        (1008451066, "2788229376", "Da Hood", "Da Hood Entertainment", 4288, 3900000000, 1302275, 544616),
        (47545, "192800", "Work at a Pizza Place", "Dued1", 4113, 5200000000, 3491300, 265454),
    ];

    CURATED
        .iter()
        .map(
            |&(universe_id, place_id, name, creator, playing, visits, up_votes, down_votes)| {
                GameItem {
                    universe_id,
                    place_id: place_id.into(),
                    name: name.into(),
                    creator: creator.into(),
                    playing,
                    visits,
                    up_votes,
                    down_votes,
                    thumbnail_url: String::new(),
                    description: format!("Popular Roblox experience by {creator}"),
                }
            },
        )
        .collect()
}

pub fn urlencoding_simple(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_raw_place_id() {
        let p = parse_target_input("2753915549");
        assert_eq!(p.place_id, "2753915549");
        assert_eq!(p.server_link, "");
        assert!(p.private_server_code.is_none());
    }

    #[test]
    fn parses_roblox_game_url_and_vip_link() {
        let p = parse_target_input(
            "https://www.roblox.com/games/2753915549/Blox-Fruits?privateServerLinkCode=9988776655",
        );
        assert_eq!(p.place_id, "2753915549");
        assert_eq!(p.private_server_code.as_deref(), Some("9988776655"));
        assert!(p.server_link.contains("privateServerLinkCode=9988776655"));
    }

    #[test]
    fn parses_roblox_share_link() {
        let p = parse_target_input("https://www.roblox.com/share?code=a1b2c3d4e5f6&type=Server");
        assert_eq!(p.share_code.as_deref(), Some("a1b2c3d4e5f6"));
        assert!(p.server_link.contains("roblox.com/share"));
    }

    #[test]
    fn cleans_cookie_prefix_and_sanitizes_headers() {
        assert_eq!(
            clean_cookie("  .ROBLOSECURITY=_|WARNING:-TEST; path=/  "),
            "_|WARNING:-TEST"
        );
        // Combo user:pass:cookie with BOM, zero-width spaces, smart quotes and line wrap
        assert_eq!(
            clean_cookie("\u{FEFF}myuser:mypass:\u{201C}_|WARNING:-DO-NOT-SHARE\r\n-PAYLOAD123\u{201D}\u{200B}"),
            "_|WARNING:-DO-NOT-SHARE-PAYLOAD123"
        );
        // Cookie header with multiple cookies
        assert_eq!(
            clean_cookie("Cookie: GuestData=1; .ROBLOSECURITY=_|WARNING:-ABC_123; Path=/"),
            "_|WARNING:-ABC_123"
        );
        // Cookie-Editor JSON array export
        let json_export = r#"[{"name":"Other","value":"x"},{"name":".ROBLOSECURITY","value":"_|WARNING:-JSON999"}]"#;
        assert_eq!(clean_cookie(json_export), "_|WARNING:-JSON999");

        // Header builder succeeds on cleaned cookie and rejects pure non-ASCII without reqwest builder error
        let (c, hv) = build_cookie_header("user:pass:_|WARNING:-OK_1\r\n").unwrap();
        assert_eq!(c, "_|WARNING:-OK_1");
        assert_eq!(hv.to_str().unwrap(), ".ROBLOSECURITY=_|WARNING:-OK_1");
        assert!(build_cookie_header("xin chào tiếng việt").is_err());
        assert!(build_cookie_header("   \r\n\t  ").is_err());
    }

    #[test]
    fn extracts_and_deduplicates_bulk_cookies_across_formats() {
        let bulk = "\
# comment line
user1:pass1:_|WARNING:-COOKIE_ONE
user2|pass2|_|WARNING:-COOKIE_TWO; Path=/
user1_dup:pass1:_|WARNING:-COOKIE_ONE
Cookie: foo=bar; .ROBLOSECURITY=_|WARNING:-COOKIE_THREE; HttpOnly
_|WARNING:-COOKIE_FOUR _|WARNING:-COOKIE_FIVE
";
        let (items, dups) = extract_cookies_from_bulk_text(bulk);
        assert_eq!(dups, 1);
        let values: Vec<&str> = items.iter().map(|(_, c)| c.as_str()).collect();
        assert_eq!(
            values,
            vec![
                "_|WARNING:-COOKIE_ONE",
                "_|WARNING:-COOKIE_TWO",
                "_|WARNING:-COOKIE_THREE",
                "_|WARNING:-COOKIE_FOUR",
                "_|WARNING:-COOKIE_FIVE",
            ]
        );

        let json_bulk = r#"[{"name":".ROBLOSECURITY","value":"_|WARNING:-J1"},{"name":".ROBLOSECURITY","value":"_|WARNING:-J2"},{"name":".ROBLOSECURITY","value":"_|WARNING:-J1"}]"#;
        let (jitems, jdups) = extract_cookies_from_bulk_text(json_bulk);
        assert_eq!(jdups, 1);
        assert_eq!(jitems.len(), 2);
    }

    #[test]
    fn parses_omni_search_and_skips_masked_zero_entries() {
        let payload = serde_json::json!({
            "searchResults": [{
                "contentGroupType": "Game",
                "contents": [
                    {
                        "universeId": 0,
                        "rootPlaceId": 0,
                        "name": "[TITLE UNAVAILABLE]",
                        "playerCount": 0
                    },
                    {
                        "universeId": 994732206u64,
                        "rootPlaceId": 2753915549u64,
                        "name": "[FREE] Blox Fruits",
                        "description": "Adventure game",
                        "playerCount": 950000u64,
                        "totalUpVotes": 13000000u64,
                        "totalDownVotes": 1000000u64,
                        "creatorName": ""
                    }
                ]
            }]
        });
        let items = parse_omni_search_items(&payload);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].universe_id, 994732206);
        assert_eq!(items[0].place_id, "2753915549");
        assert_eq!(items[0].playing, 950_000);
        assert_eq!(items[0].creator, "Gamer Robot Inc");
    }

    #[test]
    fn rejects_masked_v1_games_entries_and_provides_full_curated_list() {
        let masked = serde_json::json!({
            "data": [{ "id": 0, "rootPlaceId": 0, "name": "[TITLE UNAVAILABLE]" }]
        });
        assert!(parse_games_v1_data(&masked, &Default::default()).is_empty());

        let curated = offline_curated_fallback();
        assert!(curated.len() >= 30);
        assert!(curated.iter().all(|g| g.universe_id > 0 && !g.place_id.is_empty()));
    }

    #[test]
    fn parses_share_link_resolve_payloads() {
        let vip = serde_json::json!({
            "privateServerInviteData": {
                "placeId": 2753915549u64,
                "linkCode": "9988776655"
            }
        });
        let r1 = parse_share_link_response(&vip);
        assert_eq!(r1.place_id, "2753915549");
        assert_eq!(r1.private_server_code.as_deref(), Some("9988776655"));

        let exp = serde_json::json!({
            "experienceInviteData": {
                "placeId": "4924922222",
                "instanceId": "job-uuid-42"
            }
        });
        let r2 = parse_share_link_response(&exp);
        assert_eq!(r2.place_id, "4924922222");
        assert_eq!(r2.job_id.as_deref(), Some("job-uuid-42"));
    }

    #[test]
    fn computes_auth_ticket_retry_delays_and_retryable_statuses() {
        assert!(is_retryable_auth_status(429));
        assert!(is_retryable_auth_status(503));
        assert!(!is_retryable_auth_status(401));
        assert!(!is_retryable_auth_status(403));

        assert_eq!(auth_retry_delay_ms(0, None), 1500);
        assert_eq!(auth_retry_delay_ms(1, None), 3000);
        assert_eq!(auth_retry_delay_ms(0, Some("4")), 4000);
        assert_eq!(auth_retry_delay_ms(0, Some("0")), 1000);
        assert_eq!(auth_retry_delay_ms(0, Some("60")), 10_000);
        assert_eq!(auth_retry_delay_ms(0, Some("invalid")), 1500);
    }
}
