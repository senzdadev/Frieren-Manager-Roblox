# Frieren Manager — Canonical IPC & Asset Contract

Project root: `C:\Users\Admin\.gemini\antigravity\scratch\FrierenManager`

All Tauri 2 commands live in `src-tauri/src/commands.rs` and are invoked from `src/api.js` via `window.__TAURI__.core.invoke(cmd, args)`.
**Tauri 2 parameter rule**: Rust `snake_case` parameters are called from JS using `camelCase` (e.g., Rust `place_id` -> JS `{ placeId }`). Struct JSON fields use `#[serde(rename_all = "camelCase")]`.

---

## 1. Core Data Models (JSON / camelCase)

### `Account`
```json
{
  "id": "uuid-v4",
  "userId": 8499388634,
  "username": "senbietbay",
  "displayName": "Sen",
  "avatarUrl": "https://tr.rbxcdn.com/...",
  "placeId": "2753915549",
  "serverLink": "",
  "jobId": "",
  "note": "",
  "fpsCap": null,
  "graphicsLevel": null,
  "windowMode": "normal",
  "cpuPriority": "normal",
  "ramLimitMb": null,
  "autoRelaunch": false,
  "trackAuto": false,
  "cropRegion": null,
  "createdAt": 1735100000
}
```
Note: `.ROBLOSECURITY` cookie is encrypted at rest (AES-256-GCM + DPAPI / optional app password) and NEVER returned in `accounts_load`! Only `hasCookie: true` is exposed to the UI.

### `AccountGroup`
```json
{
  "id": "uuid-v4",
  "name": "Blox Fruits Farm",
  "color": "#67B8FF",
  "accountIds": ["acc-1", "acc-2"],
  "placeId": "2753915549",
  "serverLink": "",
  "staggerMs": 3500
}
```

### `AppSettings`
```json
{
  "language": "vi",
  "hideToTray": true,
  "multiInstance": true,
  "signInLock": true,
  "antiAfkEnabled": true,
  "antiAfkIntervalMin": 17,
  "antiAfkKey": "Shift",
  "autoRelaunch": false,
  "launchStaggerMs": 3000,
  "adaptiveCpu": true,
  "autoRamTrim": false,
  "ramTrimIntervalMin": 15,
  "autoTileOnLaunch": false,
  "defaultWindowMode": "normal",
  "tileWidth": 420,
  "tileHeight": 260,
  "tileCorner": 0,
  "tileGap": 6,
  "graphicsAuto": true,
  "graphicsLevel": 3,
  "fpsUnlimited": false,
  "fpsCap": 60,
  "fpsLockGuard": true,
  "masterVolume": 0,
  "webhookUrl": "",
  "trackingIntervalMin": 5,
  "themePreset": "aureole-twilight",
  "wallpaper": "frieren-meadow.jpg",
  "backdropBlur": 18,
  "backdropDim": 0.62,
  "motionStyle": "liquid-slide",
  "motionSpeed": 1.0,
  "manaParticles": true,
  "cursorSpotlight": true,
  "reducedMotion": false,
  "customInstallPath": ""
}
```

### `RunningInstance`
```json
{
  "accountId": "uuid-v4",
  "pid": 14820,
  "startedAt": 1735100500,
  "hidden": false,
  "minimized": false,
  "ramMb": 412,
  "status": "running"
}
```

### `SystemStats`
```json
{
  "cpuPercent": 16.4,
  "ramPercent": 52.1,
  "ramUsedGb": 8.3,
  "ramTotalGb": 16.0,
  "gpuPercent": 24.0,
  "runningCount": 2,
  "helperReady": true,
  "mutexHeld": true
}
```

### `LogEntry`
```json
{
  "id": 1,
  "timestamp": "23:01:35.353",
  "category": "SYSTEM",
  "level": "info",
  "message": "Frieren Manager started",
  "meta": "version=1.0.0 accounts=0"
}
```
Categories: `ENC`, `SYSTEM`, `AFK`, `LAUNCH`, `NATIVE`, `WEBHOOK`, `ERR`.

---

## 2. Tauri Commands (`invoke`)

### Window, App & Logs
- `app_info()` -> `{ version, name, platform, helperReady, mutexHeld }`
- `window_minimize()`, `window_toggle_maximize()`, `window_close()` -> `()`
- `quit_app()` -> `()`
- `logs_list()` -> `Vec<LogEntry>`
- `logs_clear()` -> `()`
- `open_external({ url })` -> `()`

### Encryption & Security
- `enc_status()` -> `{ locked: bool, hasPassword: bool, algorithm: String }`
- `enc_unlock({ password })` -> `{ ok: bool }`
- `enc_set_password({ password: Option<String> })` -> `{ ok: bool }`
- `backup_export()` -> `String` (encrypted JSON bundle)
- `backup_import({ payload })` -> `{ imported: usize }`
- `clear_app_data()` -> `()`

### Settings
- `settings_load()` -> `AppSettings`
- `settings_save({ patch: Value })` -> `AppSettings`

### Accounts
- `accounts_load()` -> `Vec<Account>`
- `accounts_validate_cookie({ cookie })` -> `{ userId, username, displayName, avatarUrl }`
- `accounts_add({ cookie, placeId, serverLink, note })` -> `Account`
- `accounts_bulk_import({ cookiesText, placeId })` -> `{ added: Vec<Account>, failed: Vec<String> }`
- `accounts_update({ id, patch: Value })` -> `Account`
- `accounts_remove({ id })` -> `()`
- `accounts_reorder({ ids: Vec<String> })` -> `()`
- `accounts_set_all_target({ placeId, serverLink })` -> `Vec<Account>`

### Groups (Nhóm)
- `groups_load()` -> `Vec<AccountGroup>`
- `groups_save({ group: AccountGroup })` -> `Vec<AccountGroup>`
- `groups_remove({ id })` -> `Vec<AccountGroup>`
- `groups_launch({ id })` -> `{ launched: usize }`
- `groups_stop({ id })` -> `{ stopped: usize }`

### Multi-Instance & Native Control
- `instances_status()` -> `Vec<RunningInstance>`
- `roblox_launch({ accountId, placeId, serverLink, jobId })` -> `RunningInstance`
- `roblox_launch_many({ accountIds, placeId, serverLink })` -> `{ queued: usize }`
- `roblox_stop_one({ accountId })` -> `()`
- `roblox_kill_all()` -> `{ killed: usize }`
- `roblox_window_action({ accountId, action, width, height })` (`action`: `"focus" | "min" | "small" | "hide" | "show" | "unhide"`) -> `bool`
- `roblox_tile({ accountIds, width, height, corner, gap, append })` -> `{ placed: usize }`
- `roblox_untile()` -> `{ restored: usize }`
- `roblox_previews()` -> `HashMap<String, String>` (`accountId -> "data:image/jpeg;base64,..." | "MIN" | "BLANK"`)
- `roblox_set_volume({ percent })` -> `{ changed: usize }`
- `roblox_trim_memory({ accountId: Option<String> })` -> `{ trimmed: usize }`
- `roblox_set_priority({ accountId, priority })` -> `bool`
- `roblox_list_installs()` -> `Vec<{ name, path, version, active }>`
- `roblox_clear_cache()` -> `{ freedMb: f64 }`

### Mixer (FPS, Graphics & FastFlags)
- `mixer_read()` -> `{ graphicsAuto, graphicsLevel, fpsUnlimited, fpsCap, fpsLockGuard, masterVolume, fflags: Map<String, Value> }`
- `mixer_apply_graphics({ auto, level })` -> `()`
- `mixer_apply_fps({ unlimited, cap, lockGuard })` -> `()`
- `fflags_read()` -> `{ active: Map<String, Value>, presets: Vec<{ key, label, description, category, valueType, defaultValue }> }`
- `fflags_write({ flags: Map<String, Value> })` -> `()`

### Games Explorer & Server Browser (Game Hot)
- `games_charts({ sort, query })` (`sort`: `"popular" | "top_rated" | "top_grossing"`) -> `Vec<GameItem>`
  - `GameItem`: `{ universeId, placeId, name, creator, playing, visits, upVotes, downVotes, thumbnailUrl, description }`
- `games_servers({ placeId, cursor })` -> `{ servers: Vec<{ id, playing, maxPlayers, ping, fps }>, nextCursor: Option<String> }`
- `games_resolve_target({ input })` -> `{ placeId, serverLink, name, thumbnailUrl }`

### Tracking (Discord Webhook)
- `tracking_test_webhook({ url })` -> `{ ok: bool, message: String }`
- `tracking_capture_preview({ accountId })` -> `String` (`data:image/png;base64,...`)
- `tracking_capture_and_send({ accountId, webhookUrl, cropRegion })` -> `{ ok: bool, message: String }`

### Telemetry
- `system_stats()` -> `SystemStats`

---

## 3. Tauri Backend Events (`listen`)
- `sys-stats` -> `SystemStats` (every 2s)
- `instances-updated` -> `Vec<RunningInstance>` (on PID change)
- `log-entry` -> `LogEntry` (real-time log push)
- `afk-tapped` -> `{ accountId, pid, timestamp }`
- `helper-status` -> `{ ready: bool, mutexHeld: bool, message: String }`

---

## 4. Visual Asset Manifest (`src/assets/`)
`assets-designer` will create and verify these files in `src/assets/` (and post exact filenames on the board):
- `frieren-meadow.jpg` (or `.png` — main Aureole Twilight / Blue Moon Weed Frieren atmospheric wallpaper, 16:9 high-res)
- `frieren-starlight.jpg` (or `.png` — alternate twilight/grimoire Frieren wallpaper, 16:9)
- `frieren-snow.jpg` (or `.png` — crisp winter alpine Frieren wallpaper, 16:9)
- `frieren-emblem.png` (or `.svg` — Frieren brand mark for top-left titlebar & empty states)
- `src-tauri/icons/icon.ico`, `32x32.png`, `128x128.png`, `128x128@2x.png`, `icon.png` (app icons)


---

## 5. V2 Upgrades Contract (Browser & Quick Code Login, Enhanced Charts, Anti-Overload, Crash Watchdog)

### New `AppSettings` fields (all have `#[serde(default)]` backwards-compatible defaults):
- `antiOverloadMode: bool` (default `false`) — one-click multi-tab anti-overload profile (EcoQoS + working-set trim + FPS cap + FFlags)
- `efficiencyMode: bool` (default `true`) — enable Windows 11 Efficiency Mode (EcoQoS + IDLE priority) on background Roblox instances
- `backgroundCpuMode: String` (`"efficiency" | "normal" | "below_normal" | "idle"`, default `"efficiency"`)
- `cpuAffinityReserveCores: bool` (default `true`) — reserve 1-2 cores for Windows & active window on >=4-core CPUs
- `farmFpsCap: u32` (default `15`) — FPS cap applied when Anti-Overload Mode is enabled (range 5–120)
- `ecoRamTrimSec: u32` (default `20`) — background working-set trim interval in seconds (range 10–120)
- `ecoTargetRamMb: u32` (default `185`) — soft working-set ceiling in MB for trimmed background Roblox clients (range 80–512)
- `launchCpuGuardPercent: u32` (default `88`) — pause batch launch pacing when CPU > threshold
- `crashWatchdogEnabled: bool` (default `true`) — detect crashes, frozen windows, and Roblox log disconnects
- `freezeDetectionEnabled: bool` (default `true`) — `IsHungAppWindow` / `SendMessageTimeout` watchdog
- `freezeTimeoutSec: u32` (default `45`) — consecutive seconds frozen before killing & relaunching
- `disconnectDetectionEnabled: bool` (default `true`) — watch `%LOCALAPPDATA%\Roblox\logs\*.log` for Error 277/279/267/268/278/disconnect
- `relaunchDelaySec: u32` (default `5`) — base delay before auto-relaunch
- `relaunchMaxRetries: u32` (default `5`) — max retries per 10 minutes per account
- `crashWebhookAlert: bool` (default `false`) — send Discord webhook embed on crash/relaunch if webhook configured

### Extended `RunningInstance` fields:
- `health: String` (`"healthy" | "hung" | "disconnected" | "relaunching"`, default `"healthy"`)
- `crashCount: u32` (default `0`)
- `relaunchCount: u32` (default `0`)
- `lastCrashReason: String` (default `""`)
- `isForeground: bool` (default `false`)
- `cpuPriority: String` (effective runtime priority, e.g. `"normal" | "below_normal" | "idle"`)

### New Tauri Commands (`invoke`):
1. **Roblox Quick Login (Code + QR Code)**:
   - `auth_quick_login_create()` -> `{ code: String, privateKey: String, qrDataUrl: String, expirationTime: String, confirmUrl: String }`
   - `auth_quick_login_poll({ code, privateKey })` -> `{ status: String, accountName: Option<String>, accountPictureUrl: Option<String>, account: Option<Account>, message: Option<String> }`
     - `status`: `"Created" | "UserLinked" | "Validated" | "Completed" | "Cancelled" | "Expired" | "Error"`
     - When Roblox returns `"Validated"`, backend automatically redeems via `POST https://auth.roblox.com/v2/login` (`ctype: "AuthToken"`, `cvalue: code`, `password: privateKey`), extracts `.ROBLOSECURITY`, saves the encrypted account, and returns `status: "Completed"` with `account` populated!
   - `auth_quick_login_cancel({ code, privateKey })` -> `()`
2. **Roblox Browser Login (Embedded Tauri WebView2 Window)**:
   - `auth_browser_login_start()` -> `{ started: bool }`
     - Opens isolated Tauri `WebviewWindow` (`roblox-login`) to `https://www.roblox.com/login` with temp `data_directory`, polls `.ROBLOSECURITY` via `webview2-com` `ICoreWebView2_2::CookieManager()`, auto-validates & adds account, closes login window, wipes temp dir, and emits `browser-login-status`!
   - `auth_browser_login_cancel()` -> `()`
3. **Enhanced Game Hot (`games_charts`)**:
   - `games_charts({ sort, query })` now supports sorts: `"popular"` (`top-playing-now`), `"trending"` (`top-trending`), `"up_and_coming"` (`up-and-coming`), `"top_rated"` (`fun-with-friends` + rating sort), `"top_grossing"` (`top-revisited` + visits/playing)
   - Returns **48–60+ live games** with **100% populated `thumbnailUrl`** (batched `multiget/thumbnails` 768x432 + automatic fallback to `games/icons` 256x256!).
4. **Anti-Overload & Manual Relaunch**:
   - `perf_set_anti_overload({ enabled: bool })` -> `AppSettings` (applies/restores low-GPU FFlags, farm FPS cap, graphics=1, mute=0%, adaptive CPU & RAM trim, saves settings)
   - `roblox_relaunch({ accountId: String })` -> `RunningInstance` (stops current PID cleanly if running and relaunches immediately!)

### New Tauri Events (`listen`):
- `browser-login-status` -> `{ status: "open" | "success" | "cancelled" | "error", account?: Account, message?: String }`
- `crash-detected` -> `{ accountId: String, username: String, reason: String, kind: "crash" | "freeze" | "disconnect", relaunching: bool, attempt: u32 }`
