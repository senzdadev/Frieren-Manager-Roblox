# Frieren Manager (Roblox Multi-Instance)

Ứng dụng quản lý nhiều tài khoản Roblox cùng lúc trên Windows (xây dựng bằng **Tauri 2 + Rust + WebView2**), thiết kế theo chủ đề **Sousou no Frieren** kèm hiệu ứng chuyển tab **LiquidBounce Nextgen**, tối ưu cực mạnh RAM/CPU cho máy yếu và treo nhiều tab ổn định.

---

## Tính năng chính

- **Multi-Instance an toàn**: Tự động giữ `ROBLOX_singletonEvent` mutex qua native helper tách biệt (`FrierenNative.exe`), không xung đột với các phần mềm khác.
- **Đăng nhập nhanh & linh hoạt**: Hỗ trợ đăng nhập qua **Trình duyệt (Browser)**, **Mã đăng nhập nhanh (Quick Login Code)**, hoặc dán `.ROBLOSECURITY` (mã hóa lưu cục bộ bằng Windows DPAPI / AES-GCM).
- **Hard RAM Lock (`200–400 MB`) 2 giai đoạn**:
  - Giữ trần cứng `400 MB` trong **35 giây đầu nạp map** để tránh đứng/chậm tải game nặng.
  - Tự động ép khóa cứng xuống ngưỡng bạn chọn (**mặc định `200 MB`**, tùy chỉnh `200–400 MB`) cho **mọi tab kể cả tab chính**, không xả trang nóng khi đã dưới ngưỡng.
- **Chế độ Headless (`<100 MB`) & Anti-Overload**: Ẩn cửa sổ, khóa `5 FPS`, bật **Windows 11 Efficiency Mode (EcoQoS)**, tách lõi CPU nền, và nút **Dọn Standby RAM Cache** (`NtSetSystemInformation` khi chạy quyền Administrator).
- **Auto-Relaunch & Watchdog 3 lớp**: Tự phát hiện crash, treo cửa sổ (freeze), hoặc mất kết nối (disconnect/kick) và tự mở lại tài khoản theo độ trễ thông minh.
- **Game hot Roblox**: Khám phá game đang chơi nhiều, xu hướng, mới nổi có đầy đủ ảnh bìa, duyệt server công khai và đặt Place ID / link VIP Server hàng loạt.
- **Mixer & Tiện ích**: Chỉnh FPS Cap / FPS Lock Guard, đồ họa, FastFlags preset, Anti-AFK tự động, xếp lưới cửa sổ (Window Tiling), gửi ảnh theo dõi định kỳ qua Discord Webhook.
- **Tùy chỉnh GUI cá nhân**: Tự chọn ảnh nền từ máy, màu nhấn (Accent), độ đục kính mờ, bo góc thẻ, tỉ lệ giao diện và tên hiển thị ứng dụng.

---

## Cách tải và sử dụng

### 1. Tải bản chạy ngay (khuyên dùng)
1. Vào mục **[Releases](https://github.com/senzdadev/Frieren-Manager-Roblox/releases/latest)** ở cột bên phải.
2. Tải tệp **`FrierenManager.exe`** (bản portable độc lập, không cần cài đặt thêm).
3. Chạy **`FrierenManager.exe`** *(nếu Windows SmartScreen cảnh báo, chọn **More info → Run anyway**; muốn dùng nút **Dọn Standby RAM** dọn bộ nhớ đệm hệ thống thì chạy bằng **Run as Administrator**)*.

### 2. Hướng dẫn sử dụng nhanh
1. **Thêm tài khoản**: Mở tab **Tài khoản** → bấm **Thêm tài khoản** → chọn đăng nhập bằng **Trình duyệt**, **Mã nhanh**, hoặc dán cookie `.ROBLOSECURITY`.
2. **Chọn game**:
   - Dán **Place ID**, **link game**, hoặc **link VIP/Share Server** vào ô trên cùng rồi bấm **Đặt tất cả**, **hoặc**
   - Mở tab **Game hot** để chọn game có ảnh bìa và danh sách server công khai.
3. **Bật tối ưu trước khi chạy nhiều tab**:
   - Bật **`RAM Lock (200MB)`** để khóa cứng RAM mỗi tab (kéo thanh trượt **`200–400 MB`** trong popover **Hiệu năng** hoặc **Cài đặt → Hiệu năng**).
   - Nếu treo AFK trên máy yếu, bật **`Headless (<100MB)`** để ẩn cửa sổ và giảm RAM xuống dưới `100 MB/tab`.
   - Bật **`Auto-Relaunch`** và **`Anti-AFK`** để tự mở lại khi crash/văng game.
4. **Khởi chạy**: Bấm **Chạy** từng tài khoản hoặc **Chạy tất cả**; dùng **Xếp cửa sổ** để tự động sắp xếp gọn các tab Roblox trên màn hình.
5. **Tùy chỉnh giao diện**: Vào **Cài đặt → Giao diện → Tùy chỉnh GUI cá nhân** để đổi ảnh nền riêng, màu sắc, độ mờ kính và tên app.

### 3. Yêu cầu hệ thống
- **Windows 10 / Windows 11 (64-bit)** (khuyên dùng Windows 11 để tận dụng Efficiency Mode / EcoQoS).
- **Microsoft Edge WebView2 Runtime** (có sẵn trên Windows 11 và đa số máy Windows 10).
- Đã cài sẵn **Roblox Player** chính chủ.

---

## Build từ mã nguồn

Yêu cầu đã cài [Rust toolchain](https://rustup.rs/) (MSVC):

```powershell
cd src-tauri
cargo test
cargo build --release
```

File thực thi sau khi build nằm tại `src-tauri/target/release/FrierenManager.exe`.

---

## Hỗ trợ & Báo cáo lỗi

Nếu bạn gặp lỗi, cần hỗ trợ cài đặt, hoặc muốn góp ý tính năng mới, vui lòng liên hệ trực tiếp qua Discord:

- **Discord**: `wn7j`
- Hoặc mở ticket tại mục **[Issues](https://github.com/senzdadev/Frieren-Manager-Roblox/issues)** của repository này (kèm ảnh chụp lỗi hoặc log trong tab **Nhật ký** để được xử lý nhanh nhất).
