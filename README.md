# Frieren Manager (Roblox Multi-Instance)

Ứng dụng quản lý nhiều tài khoản Roblox cùng lúc trên Windows (xây dựng bằng **Tauri 2 + Rust + WebView2**), thiết kế theo chủ đề **Sousou no Frieren** kèm hiệu ứng chuyển tab **LiquidBounce Nextgen**, tối ưu cực mạnh RAM/CPU cho máy yếu và treo nhiều tab ổn định.

---

## Tính năng chính

- **Cài đặt 1 lần & Tự động cập nhật (Auto-Update)**: Bộ cài đặt Windows NSIS (`x64-setup.exe`) tạo sẵn Desktop / Start Menu Shortcut và tự động kiểm tra + cài đặt bản cập nhật mới ký số từ GitHub Releases ngay trong ứng dụng (**Cài đặt → Chung → Kiểm tra cập nhật**), không cần tải đi tải lại file `.exe`.
- **Multi-Instance an toàn**: Tự động giữ `ROBLOX_singletonEvent` mutex qua native helper tách biệt (`FrierenNative.exe`), không xung đột với các phần mềm khác.
- **Đăng nhập nhanh & linh hoạt**: Hỗ trợ đăng nhập qua **Trình duyệt (Browser)**, **Mã đăng nhập nhanh (Quick Login Code)**, hoặc dán `.ROBLOSECURITY` (mã hóa cục bộ DPAPI / AES-GCM, sao lưu đa máy bằng mật khẩu Argon2id).
- **Hard RAM Lock (`200–400 MB`) 2 giai đoạn**:
  - Giữ trần cứng `400 MB` trong **35 giây đầu nạp map** để tránh đứng/chậm tải game nặng.
  - Tự động ép khóa cứng xuống ngưỡng bạn chọn (**mặc định `200 MB`**, tùy chỉnh `200–400 MB`) cho **mọi tab kể cả tab chính**, không xả trang nóng khi đã dưới ngưỡng.
- **Chế độ Headless (`<100 MB`) & Anti-Overload**: Ẩn cửa sổ, khóa `5 FPS`, bật **Windows 11 Efficiency Mode (EcoQoS)**, tách lõi CPU nền, nút **Dọn Standby RAM Cache**, và tự khôi phục toàn bộ cấu hình FPS/đồ họa/FFlags khi tắt chế độ.
- **Auto-Relaunch & Watchdog 3 lớp**: Tự phát hiện crash, treo cửa sổ (freeze), hoặc mất kết nối (disconnect/kick) và tự mở lại tài khoản theo độ trễ thông minh.
- **Game hot Roblox**: Khám phá 60+ game đang chơi nhiều, xu hướng, mới nổi có đầy đủ ảnh bìa, duyệt server công khai và đặt Place ID / link VIP Server hàng loạt.
- **Tab riêng Săn Sea 3 (Blox Fruits — Full Moon, Race V4 & Leviathan)**: Trung tâm săn Sea 3 hợp lệ 100% qua Roblox Public API (`Place 7449423635`) với hẹn giờ chu kỳ Full Moon (`~10 phút/pha`), lọc server theo số chỗ trống (`Solo ≥1`, `Đội V4 ≥3`, `Đội Leviathan ≥5`), hop nhanh không trùng phòng (`roblox_hop_server` / `roblox_hop_squad` đưa cả đội vào chung 1 server), dán nhanh JobId từ Discord, tự kiểm tra trùng tộc Trial Race V4 (kèm lộ trình Draco Trial of Flames), và điều phối săn Leviathan 5 người (đếm cooldown 20 Sea Events, theo dõi hối lộ Spy 4 lần, chủ thuyền Beast Hunter & đích trả Tim Tiki/Hydra).
- **Mixer & Tiện ích**: Chỉnh FPS Cap / FPS Lock Guard (hỗ trợ cả Global & VNG XML), đồ họa, FastFlags preset, Anti-AFK tự động, xếp lưới cửa sổ (Window Tiling), gửi ảnh theo dõi định kỳ qua Discord Webhook.
- **Đồng đều tất cả tab hiển thị (Cày thuê) + Khóa trần CPU nền + GPU Saver**: Mọi tab đang hiện trên màn hình chia đều cụm lõi P+E Core, tắt EcoQoS (hết giật timer 15.6ms) và nhận trần Job CPU công bằng để giữ FPS mượt đồng đều giữa các tab; tab thu nhỏ/ẩn tự hạ về EcoQoS + E-Core + GPU ~0%, chống bão Page-Fault dưới khóa RAM 200–400 MB, và đồng hồ đo GPU thực đa adapter.
- **Smart Multi-Screen Window Grid**: Hỗ trợ nhiều màn hình (`Tự động`, chọn từng màn kèm độ phân giải & DPI%, hoặc `Trải đều tất cả màn hình`), tự thích nghi màn hình dọc (Portrait), Ultrawide `21:9` / `32:9`, laptop `1366×768` và Mixed-DPI.
- **6 hình nền Frieren, Hiệu ứng LiquidBounce siêu nhẹ & Frieren Glass Dropdown**: Tích hợp 6 hình nền Frieren động, hạt Mana dùng offscreen-sprite (~0% GPU WebView2), banner 1-click khôi phục hiệu ứng, menu chọn Glass Dropdown vẽ trong DOM mượt mà trên WebView2, và tùy chỉnh GUI cá nhân.

---

## Cách tải và cài đặt

### 1. Bộ cài đặt Windows (Khuyên dùng — có Tự động cập nhật)
1. Vào mục **[Releases](https://github.com/senzdadev/Frieren-Manager-Roblox/releases/latest)**.
2. Tải tệp **`FrierenManager_1.0.7_x64-setup.exe`** và mở cài đặt (không cần quyền Administrator, tự tạo lối tắt trên Desktop & Start Menu).
3. Từ các phiên bản sau, mở app và bấm **Cài đặt → Chung → Kiểm tra cập nhật** (hoặc chờ thông báo tự hiện) để nâng cấp ngay trong app.

### 2. Bản chạy ngay (Portable)
- Nếu không muốn cài đặt, tải tệp **`FrierenManager.exe`** trong cùng trang Releases và chạy trực tiếp *(nếu Windows SmartScreen cảnh báo, chọn **More info → Run anyway**)*.

### 3. Hướng dẫn sử dụng nhanh
1. **Thêm tài khoản**: Mở tab **Tài khoản** → bấm **Thêm tài khoản** → chọn đăng nhập bằng **Trình duyệt**, **Mã nhanh**, hoặc dán cookie `.ROBLOSECURITY`.
2. **Chọn game**: Dán **Place ID / link game / link VIP Server** vào ô trên cùng rồi bấm **Đặt tất cả**, hoặc chọn trực tiếp tại tab **Game hot**.
3. **Bật tối ưu trước khi chạy nhiều tab**:
   - Bật **`RAM Lock (200MB)`** (tùy chỉnh `200–400 MB` trong **Hiệu năng**).
   - Bật **`Headless (<100MB)`** khi treo AFK trên máy yếu.
   - Chỉnh FPS ở tab **Mixer** hoặc từng tài khoản *(lưu ý: Roblox chỉ đọc `FramerateCap` lúc khởi động, nên sau khi đổi FPS cần Relaunch tab đang mở; ưu tiên các mốc chuẩn `60 / 120 / 144 / 240` trên Roblox 0.751+)*.
4. **Sao lưu đa máy**: Vào **Cài đặt → Dữ liệu & Bảo mật → Sao lưu**, đặt **Mật khẩu sao lưu** để mang file `.frieren-backup` sang máy Windows khác.

### 4. Yêu cầu hệ thống
- **Windows 10 / Windows 11 (64-bit)** (khuyên dùng Windows 11 để tận dụng Efficiency Mode / EcoQoS).
- **Microsoft Edge WebView2 Runtime** (có sẵn trên Windows 11 và đa số máy Windows 10).
- Đã cài sẵn **Roblox Player** chính chủ.

---

## Build từ mã nguồn

Yêu cầu [Rust toolchain](https://rustup.rs/) (MSVC) và `tauri-cli` (`cargo install tauri-cli --version "^2"`):

```powershell
# Chạy unit tests
cd src-tauri
cargo test

# Build bộ cài đặt Windows NSIS (.exe setup)
cd ..
cargo tauri build --bundles nsis
```

Bộ cài đặt xuất ra nằm tại `src-tauri/target/release/bundle/nsis/`.

---

## Hỗ trợ & Báo cáo lỗi

Nếu bạn gặp lỗi, cần hỗ trợ cài đặt, hoặc muốn góp ý tính năng mới, vui lòng liên hệ trực tiếp qua Discord:

- **Discord**: `wn7j`
- Hoặc mở ticket tại mục **[Issues](https://github.com/senzdadev/Frieren-Manager-Roblox/issues)** của repository này (kèm ảnh chụp lỗi hoặc log trong tab **Nhật ký** để được xử lý nhanh nhất).
