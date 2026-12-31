use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use chrono::Utc;
use reqwest::header::SET_COOKIE;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, Size, WebviewUrl, WebviewWindowBuilder};
use uuid::Uuid;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2CookieList, ICoreWebView2_2,
};
use webview2_com::{take_pwstr, GetCookiesCompletedHandler};
use windows_core::{Interface, HSTRING, PWSTR};

use crate::roblox_api;
use crate::state::{AccountPublic, AppState, StoredAccount};
use crate::storage;

const CONFIRM_URL: &str = "https://www.roblox.com/crossdevicelogin/ConfirmCode";
const LOGIN_WINDOW_LABEL: &str = "roblox-login";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickLoginCreateResponse {
    pub code: String,
    pub private_key: String,
    pub qr_data_url: String,
    pub expiration_time: String,
    pub confirm_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickLoginPollResponse {
    pub status: String,
    pub account_name: Option<String>,
    pub account_picture_url: Option<String>,
    pub account: Option<AccountPublic>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserLoginStartResponse {
    pub started: bool,
    pub label: String,
}

#[derive(Debug, Clone, Default)]
pub struct BrowserLoginOptions {
    pub prefill_username: Option<String>,
    pub prefill_password: Option<String>,
    pub window_title: Option<String>,
    pub place_id: Option<String>,
    pub server_link: Option<String>,
    pub note: Option<String>,
}

/// Generates a minimal, host-restricted initialization script for Roblox's official visible
/// login page (`/login`) that pre-fills the user's username and password into React inputs
/// and focuses the Login button so the user can complete sign-in (and any FunCaptcha/2FA)
/// directly in the visible Roblox window. Clears credential strings immediately after filling.
pub fn build_login_prefill_script(username: &str, password: &str) -> String {
    let u_json = serde_json::to_string(username).unwrap_or_else(|_| "\"\"".to_string());
    let p_json = serde_json::to_string(password).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        r#"(function() {{
  try {{
    var host = (location.hostname || '').toLowerCase();
    var path = (location.pathname || '').toLowerCase();
    if (!(host === 'www.roblox.com' || host === 'roblox.com') || !path.startsWith('/login')) return;
    var u = {u_json};
    var p = {p_json};
    if (!u || !p) return;
    var filled = false;
    var attempts = 0;
    function setReactVal(el, val) {{
      var proto = window.HTMLInputElement && window.HTMLInputElement.prototype;
      var setter = proto && Object.getOwnPropertyDescriptor(proto, 'value');
      if (setter && setter.set) setter.set.call(el, val);
      else el.value = val;
      el.dispatchEvent(new Event('input', {{ bubbles: true }}));
      el.dispatchEvent(new Event('change', {{ bubbles: true }}));
    }}
    var iv = setInterval(function() {{
      attempts++;
      if (filled || attempts > 80) {{
        clearInterval(iv);
        u = '';
        p = '';
        return;
      }}
      var uEl = document.querySelector('#login-username, input[name="username"], input[autocomplete="username"]');
      var pEl = document.querySelector('#login-password, input[name="password"], input[type="password"]');
      if (uEl && pEl) {{
        setReactVal(uEl, u);
        setReactVal(pEl, p);
        filled = true;
        u = '';
        p = '';
        clearInterval(iv);
        var btn = document.querySelector('#login-button, button[type="submit"]');
        if (btn && typeof btn.focus === 'function') btn.focus();
      }}
    }}, 150);
  }} catch (_) {{}}
}})();"#
    )
}

async fn post_with_csrf(
    http: &Client,
    url: &str,
    body: &Value,
) -> Result<reqwest::Response, String> {
    let first = http
        .post(url)
        .header("Referer", "https://www.roblox.com/")
        .header("Origin", "https://www.roblox.com")
        .header("Content-Type", "application/json")
        .json(body)
        .send()
        .await
        .map_err(|e| format!("Network error contacting Roblox auth: {e}"))?;

    if first.status().as_u16() == 403 {
        if let Some(csrf) = first
            .headers()
            .get("x-csrf-token")
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string())
        {
            return http
                .post(url)
                .header("Referer", "https://www.roblox.com/")
                .header("Origin", "https://www.roblox.com")
                .header("Content-Type", "application/json")
                .header("x-csrf-token", csrf)
                .json(body)
                .send()
                .await
                .map_err(|e| format!("CSRF retry failed: {e}"));
        }
    }
    Ok(first)
}

pub fn parse_quick_login_create(body: &Value) -> Result<(String, String, String, String), String> {
    let code = body
        .get("code")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Missing Quick Login code in Roblox response".to_string())?
        .to_string();
    let private_key = body
        .get("privateKey")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Missing Quick Login privateKey in Roblox response".to_string())?
        .to_string();
    let image_path = body
        .get("imagePath")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let raw_exp = body
        .get("expirationTime")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    // Roblox returns UTC ISO timestamps without a trailing 'Z' (e.g. "2026-12-26T04:51:14.3347551").
    // Normalize to explicit UTC so frontends never parse it in local time.
    let expiration_time = if raw_exp.is_empty()
        || raw_exp.ends_with('Z')
        || raw_exp.ends_with('z')
        || raw_exp[raw_exp.len().saturating_sub(6)..].contains('+')
        || (raw_exp.len() > 19 && raw_exp[19..].contains('-'))
    {
        raw_exp.to_string()
    } else {
        format!("{raw_exp}Z")
    };
    Ok((code, private_key, image_path, expiration_time))
}

pub fn extract_roblosecurity_from_headers(headers: &reqwest::header::HeaderMap) -> Option<String> {
    for val in headers.get_all(SET_COOKIE) {
        if let Ok(raw) = val.to_str() {
            if let Some(rest) = raw.strip_prefix(".ROBLOSECURITY=") {
                let cookie = rest.split(';').next().unwrap_or("").trim();
                if !cookie.is_empty() {
                    return Some(cookie.to_string());
                }
            }
        }
    }
    None
}

pub async fn upsert_account_from_cookie(
    state: &Arc<AppState>,
    raw_cookie: &str,
    source_label: &str,
) -> Result<AccountPublic, String> {
    upsert_account_from_cookie_with_meta(state, raw_cookie, source_label, None, None, None).await
}

pub async fn upsert_account_from_cookie_with_meta(
    state: &Arc<AppState>,
    raw_cookie: &str,
    source_label: &str,
    place_id: Option<String>,
    server_link: Option<String>,
    note: Option<String>,
) -> Result<AccountPublic, String> {
    if state.vault.read().locked {
        return Err("Vault is locked — unlock Frieren Manager first".to_string());
    }
    let clean = roblox_api::clean_cookie(raw_cookie);
    let validated = roblox_api::validate_cookie(&state.http, &clean).await?;

    let mut eff_place = place_id.unwrap_or_default().trim().to_string();
    let mut eff_link = server_link.unwrap_or_default().trim().to_string();
    if !eff_place.is_empty() && !eff_place.chars().all(|c| c.is_ascii_digit()) {
        let parsed = roblox_api::parse_target_input(&eff_place);
        eff_place = parsed.place_id;
        if eff_link.is_empty() {
            eff_link = parsed.server_link;
        }
    } else if eff_place.is_empty() && !eff_link.is_empty() {
        eff_place = roblox_api::parse_target_input(&eff_link).place_id;
    }
    let eff_note = note.unwrap_or_default().trim().to_string();

    let pub_acc = {
        let mut accounts = state.accounts.write();
        if let Some(existing) = accounts.iter_mut().find(|a| a.user_id == validated.user_id) {
            existing.username = validated.username.clone();
            existing.display_name = validated.display_name.clone();
            existing.avatar_url = validated.avatar_url.clone();
            existing.cookie = clean;
            if !eff_place.is_empty() {
                existing.place_id = eff_place;
            }
            if !eff_link.is_empty() {
                existing.server_link = eff_link;
            }
            if !eff_note.is_empty() {
                existing.note = eff_note;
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
                place_id: eff_place,
                server_link: eff_link,
                job_id: String::new(),
                note: eff_note,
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

    storage::persist_accounts(state)?;
    state.push_log(
        "SYSTEM",
        "info",
        format!("Logged in & saved {} via {}", pub_acc.username, source_label),
        format!("userId={}", pub_acc.user_id),
    );
    Ok(pub_acc)
}

pub async fn quick_login_create(state: &Arc<AppState>) -> Result<QuickLoginCreateResponse, String> {
    let resp = post_with_csrf(
        &state.http,
        "https://apis.roblox.com/auth-token-service/v1/login/create",
        &json!({}),
    )
    .await?;

    if !resp.status().is_success() {
        return Err(format!(
            "Roblox Quick Login create failed (HTTP {})",
            resp.status().as_u16()
        ));
    }

    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Quick Login JSON: {e}"))?;
    let (code, private_key, image_path, expiration_time) = parse_quick_login_create(&body)?;

    let mut qr_data_url = String::new();
    if !image_path.is_empty() {
        let qr_url = if image_path.starts_with("http") {
            image_path
        } else {
            format!("https://apis.roblox.com/auth-token-service{image_path}")
        };
        if let Ok(qr_resp) = state.http.get(&qr_url).send().await {
            if qr_resp.status().is_success() {
                if let Ok(bytes) = qr_resp.bytes().await {
                    if !bytes.is_empty() {
                        qr_data_url = format!("data:image/png;base64,{}", B64.encode(&bytes));
                    }
                }
            }
        }
    }

    Ok(QuickLoginCreateResponse {
        code,
        private_key,
        qr_data_url,
        expiration_time,
        confirm_url: CONFIRM_URL.to_string(),
    })
}

pub async fn quick_login_poll(
    state: &Arc<AppState>,
    code: &str,
    private_key: &str,
) -> Result<QuickLoginPollResponse, String> {
    let resp = post_with_csrf(
        &state.http,
        "https://apis.roblox.com/auth-token-service/v1/login/status",
        &json!({ "code": code, "privateKey": private_key }),
    )
    .await?;

    if !resp.status().is_success() {
        return Ok(QuickLoginPollResponse {
            status: "Error".to_string(),
            account_name: None,
            account_picture_url: None,
            account: None,
            message: Some(format!("HTTP {}", resp.status().as_u16())),
        });
    }

    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Quick Login status JSON: {e}"))?;

    let status = body
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("Error")
        .to_string();
    let account_name = body
        .get("accountName")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    let account_picture_url = body
        .get("accountPictureUrl")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

    if status == "Validated" {
        let redeem = post_with_csrf(
            &state.http,
            "https://auth.roblox.com/v2/login",
            &json!({
                "ctype": "AuthToken",
                "cvalue": code,
                "password": private_key
            }),
        )
        .await?;

        if !redeem.status().is_success() {
            return Ok(QuickLoginPollResponse {
                status: "Error".to_string(),
                account_name,
                account_picture_url,
                account: None,
                message: Some(format!(
                    "Token redeem failed (HTTP {})",
                    redeem.status().as_u16()
                )),
            });
        }

        let Some(cookie) = extract_roblosecurity_from_headers(redeem.headers()) else {
            return Ok(QuickLoginPollResponse {
                status: "Error".to_string(),
                account_name,
                account_picture_url,
                account: None,
                message: Some("Roblox did not return .ROBLOSECURITY cookie".to_string()),
            });
        };

        let acc = upsert_account_from_cookie(state, &cookie, "Quick Login").await?;
        return Ok(QuickLoginPollResponse {
            status: "Completed".to_string(),
            account_name: Some(acc.username.clone()),
            account_picture_url: Some(acc.avatar_url.clone()),
            account: Some(acc),
            message: None,
        });
    }

    Ok(QuickLoginPollResponse {
        status,
        account_name,
        account_picture_url,
        account: None,
        message: None,
    })
}

pub async fn quick_login_cancel(
    state: &Arc<AppState>,
    code: &str,
    private_key: &str,
) -> Result<(), String> {
    let _ = post_with_csrf(
        &state.http,
        "https://apis.roblox.com/auth-token-service/v1/login/cancel",
        &json!({ "code": code, "privateKey": private_key }),
    )
    .await;
    Ok(())
}

// ── Native Embedded WebView2 Browser Login ──────────────────────────────────

fn next_login_window_label(state: &AppState) -> String {
    let seq = state.login_window_seq.fetch_add(1, Ordering::SeqCst) + 1;
    format!("{LOGIN_WINDOW_LABEL}-{seq}")
}

pub async fn browser_login_start(
    app: AppHandle,
    state: Arc<AppState>,
    opts: BrowserLoginOptions,
) -> Result<BrowserLoginStartResponse, String> {
    if state.vault.read().locked {
        return Err("Vault is locked — unlock Frieren Manager first".to_string());
    }

    // Cancel any previous poller and destroy any lingering login webview window cleanly
    state.browser_login_cancel.store(true, Ordering::SeqCst);
    let prev_label = state.active_login_label.lock().take();
    for old_label in prev_label
        .into_iter()
        .chain(std::iter::once(LOGIN_WINDOW_LABEL.to_string()))
    {
        if let Some(existing) = app.get_webview_window(&old_label) {
            let _ = existing.destroy();
            for _ in 0..10 {
                tokio::time::sleep(Duration::from_millis(60)).await;
                if app.get_webview_window(&old_label).is_none() {
                    break;
                }
            }
        }
    }

    let label = next_login_window_label(&state);
    *state.active_login_label.lock() = Some(label.clone());
    state.browser_login_cancel.store(false, Ordering::SeqCst);

    let login_url: tauri::Url = "https://www.roblox.com/login"
        .parse()
        .map_err(|e| format!("Invalid login URL: {e}"))?;

    let title = opts
        .window_title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Frieren Manager — Đăng nhập Roblox")
        .to_string();

    // Running build() inside an async command avoids Windows main-thread WebView2 deadlock,
    // and incognito(true) isolates cookies cleanly without spinning up a conflicting UserDataFolder.
    let mut builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(login_url))
        .title(&title)
        .inner_size(520.0, 680.0)
        .min_inner_size(420.0, 540.0)
        .maximized(false)
        .center()
        .incognito(true);

    let is_cred_prefill = match (
        opts.prefill_username.as_deref().map(str::trim),
        opts.prefill_password.as_deref(),
    ) {
        (Some(u), Some(p)) if !u.is_empty() && !p.is_empty() => {
            builder = builder.initialization_script(&build_login_prefill_script(u, p));
            true
        }
        _ => false,
    };

    let win = builder
        .build()
        .map_err(|e| format!("Failed to open Roblox login window: {e}"))?;

    let _ = win.unmaximize();
    let _ = win.set_size(Size::Logical(LogicalSize::new(520.0, 680.0)));
    let _ = win.center();
    let _ = win.set_focus();

    let _ = app.emit(
        "browser-login-status",
        json!({ "status": "open", "label": label }),
    );

    let app_clone = app.clone();
    let st = Arc::clone(&state);
    let poll_label = label.clone();
    let place_id = opts.place_id;
    let server_link = opts.server_link;
    let note = opts.note;
    let source_label = if is_cred_prefill {
        "TK:MK Login Queue"
    } else {
        "Browser Login"
    };
    tauri::async_runtime::spawn(async move {
        poll_browser_login_cookie(
            app_clone,
            st,
            poll_label,
            source_label,
            place_id,
            server_link,
            note,
        )
        .await;
    });

    Ok(BrowserLoginStartResponse {
        started: true,
        label,
    })
}

pub fn browser_login_cancel(app: &AppHandle, state: &Arc<AppState>) {
    state.browser_login_cancel.store(true, Ordering::SeqCst);
    if let Some(label) = state.active_login_label.lock().take() {
        close_login_window(app, &label);
    }
    close_login_window(app, LOGIN_WINDOW_LABEL);
}

async fn poll_browser_login_cookie(
    app: AppHandle,
    state: Arc<AppState>,
    label: String,
    source_label: &'static str,
    place_id: Option<String>,
    server_link: Option<String>,
    note: Option<String>,
) {
    let mut interval = tokio::time::interval(Duration::from_secs(1));

    loop {
        interval.tick().await;

        // Abort quietly if a newer login window superseded this poller
        let is_current = state
            .active_login_label
            .lock()
            .as_deref()
            == Some(label.as_str());
        if !is_current {
            close_login_window(&app, &label);
            return;
        }

        if state.browser_login_cancel.load(Ordering::SeqCst) {
            close_login_window(&app, &label);
            let mut active = state.active_login_label.lock();
            if active.as_deref() == Some(label.as_str()) {
                *active = None;
            }
            let _ = app.emit(
                "browser-login-status",
                json!({ "status": "cancelled", "label": label }),
            );
            return;
        }

        let Some(win) = app.get_webview_window(&label) else {
            let mut active = state.active_login_label.lock();
            if active.as_deref() == Some(label.as_str()) {
                *active = None;
            }
            let _ = app.emit(
                "browser-login-status",
                json!({ "status": "cancelled", "label": label }),
            );
            return;
        };

        let (tx, rx) = tokio::sync::oneshot::channel::<Option<String>>();
        let tx_cell = Arc::new(parking_lot::Mutex::new(Some(tx)));

        let invoke_ok = win.with_webview(move |webview| {
            let tx_cb = Arc::clone(&tx_cell);
            let res: Result<(), String> = (|| unsafe {
                let controller = webview.controller();
                let core = controller.CoreWebView2().map_err(|e| e.to_string())?;
                let wv2: ICoreWebView2_2 = core.cast().map_err(|e| e.to_string())?;
                let manager = wv2.CookieManager().map_err(|e| e.to_string())?;
                let handler = GetCookiesCompletedHandler::create(Box::new(
                    move |_hr, list_opt: Option<ICoreWebView2CookieList>| {
                        let mut found: Option<String> = None;
                        if let Some(list) = list_opt {
                            let mut count = 0u32;
                            if list.Count(&mut count).is_ok() {
                                for i in 0..count {
                                    if let Ok(cookie) = list.GetValueAtIndex(i) {
                                        let mut name_ptr = PWSTR::null();
                                        let mut val_ptr = PWSTR::null();
                                        if cookie.Name(&mut name_ptr).is_ok()
                                            && cookie.Value(&mut val_ptr).is_ok()
                                        {
                                            let name = take_pwstr(name_ptr);
                                            let value = take_pwstr(val_ptr);
                                            if name == ".ROBLOSECURITY" && !value.trim().is_empty()
                                            {
                                                found = Some(value);
                                                break;
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        if let Some(sender) = tx_cb.lock().take() {
                            let _ = sender.send(found);
                        }
                        Ok(())
                    },
                ));
                let uri = HSTRING::from("https://www.roblox.com");
                manager
                    .GetCookies(&uri, &handler)
                    .map_err(|e| e.to_string())?;
                Ok(())
            })();

            if res.is_err() {
                if let Some(sender) = tx_cell.lock().take() {
                    let _ = sender.send(None);
                }
            }
        });

        if invoke_ok.is_err() {
            continue;
        }

        if let Ok(Ok(Some(cookie))) = tokio::time::timeout(Duration::from_secs(3), rx).await {
            close_login_window(&app, &label);
            {
                let mut active = state.active_login_label.lock();
                if active.as_deref() == Some(label.as_str()) {
                    *active = None;
                }
            }
            match upsert_account_from_cookie_with_meta(
                &state,
                &cookie,
                source_label,
                place_id,
                server_link,
                note,
            )
            .await
            {
                Ok(acc) => {
                    let _ = app.emit(
                        "browser-login-status",
                        json!({ "status": "success", "label": label, "account": acc }),
                    );
                }
                Err(err) => {
                    let _ = app.emit(
                        "browser-login-status",
                        json!({ "status": "error", "label": label, "message": err }),
                    );
                }
            }
            return;
        }
    }
}

fn close_login_window(app: &AppHandle, label: &str) {
    if let Some(win) = app.get_webview_window(label) {
        let _ = win.destroy();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::header::{HeaderMap, HeaderValue};

    #[test]
    fn parses_quick_login_create_response() {
        let sample = json!({
            "code": "GHF3GG",
            "privateKey": "priv-key-xyz",
            "imagePath": "/v1/login/qr?code=GHF3GG",
            "expirationTime": "2026-12-26T00:20:00.1234567"
        });
        let (code, pk, img, exp) = parse_quick_login_create(&sample).expect("parse ok");
        assert_eq!(code, "GHF3GG");
        assert_eq!(pk, "priv-key-xyz");
        assert_eq!(img, "/v1/login/qr?code=GHF3GG");
        assert_eq!(exp, "2026-12-26T00:20:00.1234567Z");

        assert!(parse_quick_login_create(&json!({})).is_err());
    }

    #[test]
    fn extracts_roblosecurity_from_set_cookie_headers() {
        let mut headers = HeaderMap::new();
        headers.append(SET_COOKIE, HeaderValue::from_static("GuestData=123; path=/"));
        headers.append(
            SET_COOKIE,
            HeaderValue::from_static(".ROBLOSECURITY=_|WARNING:-DEMO_COOKIE_VAL; domain=.roblox.com; HttpOnly"),
        );
        let found = extract_roblosecurity_from_headers(&headers);
        assert_eq!(found.as_deref(), Some("_|WARNING:-DEMO_COOKIE_VAL"));
    }

    #[test]
    fn generates_unique_sequential_login_window_labels() {
        let state = AppState::new(
            Vec::new(),
            Vec::new(),
            crate::state::AppSettings::default(),
            crate::state::VaultRuntime::default(),
        );
        assert_eq!(next_login_window_label(&state), "roblox-login-1");
        assert_eq!(next_login_window_label(&state), "roblox-login-2");
        assert_eq!(next_login_window_label(&state), "roblox-login-3");
    }

    #[test]
    fn builds_safe_login_prefill_script_escaping_special_chars() {
        let script = build_login_prefill_script("my_user", "p\"a's\\s:123\n");
        assert!(script.contains("host === 'www.roblox.com'"));
        assert!(script.contains("path.startsWith('/login')"));
        assert!(script.contains(r#"var u = "my_user";"#));
        assert!(script.contains(r#"var p = "p\"a's\\s:123\n";"#));
        assert!(script.contains("u = '';"));
        assert!(script.contains("p = '';"));
    }
}
