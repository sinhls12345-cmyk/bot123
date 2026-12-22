# DINO CHILL OFFICIAL — Web Thanh Toán SePay (IslePilot Player API + Discord OAuth2)

Web thanh toán gọn nhẹ (chỉ dùng `express` + `dotenv`, **không cần Bot Discord**):
- Khách nhập **SteamID64** hoặc **Tên nhân vật trong game** → backend gọi **IslePilot Player API** (`/api/v1/players` & `/api/v1/discord-links`) để tự động lấy **ID Discord** đã liên kết trên IslePilot.
- Tự động sinh mã **VietQR SePay BIDV (`8900395849` · `LUONG KHANH SINH`)** cho 3 gói:
  - **VIP 1:** `150.000đ` → `VIP1 <ID Discord>`
  - **VIP 2:** `300.000đ` → `VIP2 <ID Discord>`
  - **VIP 3:** `450.000đ` → `VIP3 <ID Discord>`
- Hỗ trợ tùy chọn thêm nút **Đăng nhập Discord OAuth2** nếu điền `DISCORD_CLIENT_ID` trong `.env`.

## 1. Tạo IslePilot API Key (khuyên dùng key chỉ đọc)
1. Vào **IslePilot Dashboard** → **Server & Tech** → **Integrations** → **API** → tab **Keys**.
2. Tạo 1 API key mới **chỉ chọn 2 quyền đọc**:
   - `players:read`
   - `discordlinks:read`
   *(Không cần bật quyền ghi/cộng tiền cho web để bảo mật tối đa.)*
3. Copy key (`ipa_...`) dán vào `ISLEPILOT_API_KEY` trong file `.env`.

## 2. Cài đặt & Chạy
```bash
cd dino-chill-sepay
copy .env.example .env
# Mở .env điền ISLEPILOT_API_KEY
npm install
npm start
```

Truy cập `http://localhost:3000`, gõ thử `76561198637811163` hoặc tên nhân vật rồi bấm **Tìm** — hệ thống sẽ tự động lấy ID Discord và tạo mã QR SePay kèm sẵn `VIP1 <ID Discord>`!
