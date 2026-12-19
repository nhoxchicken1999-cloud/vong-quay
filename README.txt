VÒNG QUAY PHÂN KHÁCH LOCAL — V3 PREMIUM
1. Giải nén ZIP. Cần Python 3.9+ (chỉ thư viện chuẩn, không cần cài gì thêm).
2. Mở Terminal tại thư mục giải nén, chạy: python3 start.py (Windows: py start.py).
3. Trình chiếu (Display): http://localhost:8080/
4. Quản trị (Admin): http://localhost:8080/admin

ĐĂNG NHẬP ADMIN: lần đầu chạy, máy chủ in ra terminal dòng
"[vq] token quản trị: ..." — dán token đó vào ô đăng nhập của Admin
(token cũng nằm trong file data/.admin-token; có thể mở thẳng
http://localhost:8080/admin?t=<token>).

Ghi chú nhanh:
- Dữ liệu lưu trong SQLite tại data/app.db — không dùng localStorage.
- Token admin tự sinh, mọi API quản trị đều yêu cầu token (X-Admin-Token).
- Chỉ mở một tab Admin để điều khiển; Display mở ở màn hình lớn, F11 toàn màn hình.
- Display luôn che username/SĐT (máy chủ che trước khi gửi, không phải CSS).
- Ctrl+C để dừng máy chủ. Nên xuất CSV trước khi reset phiên.
- Chi tiết đầy đủ: xem README.md.
