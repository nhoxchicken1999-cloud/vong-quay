# Vòng quay phân khách — V3 Premium (Local)

Ứng dụng **vòng quay may mắn phân chia khách hàng cho nhân viên**, chạy hoàn toàn offline trên máy của bạn. Không CDN, không Internet, không phụ thuộc dịch vụ ngoài.

- **Display** (`/`) — màn trình chiếu toàn màn hình 1920×1080, dữ liệu khách **đã che**.
- **Admin** (`/admin`) — bảng điều khiển duy nhất, dữ liệu **đầy đủ**.

---

## 0. Deploy lên cloud (miễn phí)

### ✅ Khuyến nghị: Cloudflare Workers — chạy 24/7, không cần máy này

Bản chạy sẵn: **https://vong-quay.chinhthuc.workers.dev**
Admin: `https://vong-quay.chinhthuc.workers.dev/admin?t=<VQ_ADMIN_TOKEN>`

Chạy hoàn toàn trên hạ tầng Cloudflare (Worker + Static Assets + **1 Durable Object** giữ trạng thái). Không cần bật máy, không ngủ, không mất dữ liệu khi restart. Gói Free đủ dùng cho quy mô hàng nghìn khách.

**Kiến trúc**

| Thành phần | Vai trò |
|---|---|
| Worker ([`src/index.js`](src/index.js:71)) | Định tuyến trang tĩnh + chuyển `/api/*`, `/health` vào Durable Object |
| Durable Object `VQApp` ([`src/index.js`](src/index.js:119)) | Nguồn chân lý duy nhất: dữ liệu, SSE broadcaster, vòng đời lượt quay, chế độ tự động (alarm) |
| [`src/engine.js`](src/engine.js:1) | Port ESM của [`engine.py`](engine.py:1) — thuật toán, che dữ liệu, CSV, summary |
| [`src/store.js`](src/store.js:1) | Port ESM của lớp truy cập dữ liệu trong [`db.py`](db.py:115) — JSON thay cho SQLite |
| Static Assets | [`index.html`](index.html:1), [`admin.html`](admin.html:1), `assets/**` phục vụ từ biên |

Toàn bộ dữ liệu nằm trong một blob JSON ở `storage` của Durable Object → **bền vững, sống qua restart**; `db.currentId` ghi nhớ phiên hiện tại.

**Deploy lần đầu**

```sh
npm install
npx wrangler login                                   # hoặc: export CLOUDFLARE_API_TOKEN=...
npx wrangler secret put VQ_ADMIN_TOKEN               # dán mật khẩu Admin (≥ 16 ký tự)
npx wrangler deploy
```

Cấu hình ở [`wrangler.jsonc`](wrangler.jsonc:1): tên Worker `vong-quay`, Durable Object `VQApp` (migration `v1`), `run_worker_first` chỉ cho các route cần Worker (`/`, `/admin`, `/display`, `/health`, `/api/*`) — `/assets/*` do Cloudflare phục vụ trực tiếp.

**Cập nhật bản mới**

```sh
npx wrangler deploy
```

**Chạy thử ở máy (local)**

```sh
echo 'VQ_ADMIN_TOKEN=dev-token-local' > .dev.vars
npx wrangler dev            # http://localhost:8787
```

**Kiểm chứng end-to-end bằng trình duyệt thật** (Display + Admin + 1 lượt quay + CSV + console sạch):

```sh
node tests/verify_cf.js https://vong-quay.chinhthuc.workers.dev <VQ_ADMIN_TOKEN>
```

**Xoá dữ liệu để nhập lại từ đầu**

```sh
curl -X POST https://vong-quay.chinhthuc.workers.dev/api/admin/wipe \
  -H "X-Admin-Token: $VQ_ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"confirm":"WIPE"}'
```

> `.assetsignore` chặn mọi file mã nguồn/dữ liệu (`src/`, `*.py`, `data/`, `tests/`, `.dev.vars`, `wrangler.jsonc`…) khỏi bản public — kiểm tra lại bằng `curl -o /dev/null -w '%{http_code}' https://.../server.py` (phải là `404`).

---

### Cloudflare Tunnel (chạy trên máy này)

```sh
./public.sh
```

Script tự khởi động server (cổng 8080) nếu chưa chạy, mở Cloudflare Tunnel, rồi in ra:

```
TRÌNH CHIẾU : https://<tên-ngẫu-nhiên>.trycloudflare.com
ADMIN       : https://<tên-ngẫu-nhiên>.trycloudflare.com/admin?t=<token>
```

URL được lưu ở `data/.public-url` (git-ignored). Chạy lại `./public.sh` sẽ dùng lại tunnel đang chạy; nếu đã tắt thì nó mở tunnel mới (URL mới).

Tắt hẳn: `pkill -f 'cloudflared tunnel' && pkill -f 'python3 start.py'`

> Tunnel miễn phí dẫn traffic từ Cloudflare về **máy đang chạy** → máy phải bật và có Internet. Cần chạy 24/7 độc lập thì dùng Render bên dưới.

Code đã sẵn sàng cho PaaS: chỉ dùng thư viện chuẩn Python, đọc cổng từ biến `PORT` (Render/Heroku/Railway tự gán), token cố định qua `VQ_ADMIN_TOKEN`, ghi dữ liệu vào `VQ_DATA_DIR`.

### Render.com — miễn phí 750 giờ/tháng

Repo đã đẩy lên GitHub: `https://github.com/nhoxchicken1999-cloud/vong-quay`

1. Vào **https://dashboard.render.com/select-repo?type=blueprint** (đăng nhập bằng GitHub).
2. Chọn repo `vong-quay` → Render tự đọc [`render.yaml`](render.yaml:1) và tạo service `vong-quay` (region Singapore, plan Free).
3. Render hỏi giá trị `VQ_ADMIN_TOKEN` → nhập **một chuỗi dài ≥ 16 ký tự** (đây là mật khẩu Admin).
4. Bấm **Apply** → chờ ~2 phút. Link dạng:
   - Display: `https://vong-quay.onrender.com/`
   - Admin: `https://vong-quay.onrender.com/admin?t=<VQ_ADMIN_TOKEN bạn vừa nhập>`

**Lưu ý về gói Free:**
- Server **ngủ sau 15 phút** không có truy cập; lần mở kế tiếp mất ~30–50 s khởi động. Giữ một tab Display mở (SSE ping 15 s) thì server không ngủ.
- Không có ổ đĩa bền → dữ liệu SQLite nằm ở `/tmp/vq-data` và **mất khi redeploy/restart**. Muốn giữ dữ liệu: nâng lên plan Starter + gắn Disk, đổi `VQ_DATA_DIR` sang đường dẫn ổ đó.
- Biến môi trường PaaS: `PORT` (tự gán), `VQ_HOST=0.0.0.0`, `VQ_NO_BROWSER=1`, `VQ_DATA_DIR`, `VQ_ADMIN_TOKEN`.

### Nền tảng khác

Cấu hình tương đương (chỉ cần 3 bước: start = `python3 start.py`, health = `/health`, env như trên):

| Nền tảng | Gói miễn phí | Ghi chú |
|---|---|---|
| Railway | $5 credit/tháng | Start `python3 start.py`; có volume nếu cần giữ dữ liệu |
| Koyeb | 1 service free | Dùng Dockerfile hoặc buildpack Python |
| Fly.io | Hạn mức free | Có volume bền, hợp với SQLite |
| Oracle Cloud Free Tier | VM ARM 24 GB RAM | Tự cài Python, chạy `python3 start.py` — bền nhất |

> Vercel/Netlify **không** phù hợp: chúng là serverless, không giữ được HTTP server + SSE lâu dài.

---

## 1. Khởi động

```bash
python3 start.py
```

`start.py` sẽ tự mở trình duyệt:

| Trang | Địa chỉ |
|---|---|
| Display (trình chiếu) | http://localhost:8080/ |
| Admin (quản trị) | http://localhost:8080/admin |

Yêu cầu: **Python 3.9+**. Không cần `pip install` bất cứ thứ gì — chỉ dùng thư viện chuẩn của Python.

Tắt máy chủ: `Ctrl + C` trong terminal.

### Đăng nhập Admin

Lần đầu chạy, máy chủ sinh một **token quản trị** và in ra terminal:

```
[vq] token quản trị: xxxxxxxx-xxxxxxxxxxxxxxxx
```

Token được lưu tại `data/.admin-token`. Dán token vào ô trên màn hình đăng nhập của Admin.
Có thể mở thẳng bằng đường dẫn: `http://localhost:8080/admin?t=<token>`.

---

## 2. Cách dùng trong 5 phút

1. Mở **Admin** → mục **Danh sách nhân viên** → dán mỗi nhân viên một dòng → **Lưu**.
2. Mở mục **Danh sách khách hàng** → dán mỗi khách một dòng theo dạng `username, số điện thoại`.
   - Hỗ trợ dấu phân cách `,` `;` hoặc **Tab** (dán trực tiếp từ Excel/Google Sheets).
   - Nút **Kiểm tra** xem trước số hợp lệ / trùng / bỏ trống trước khi lưu.
3. Mở **Display** trên màn hình lớn hoặc máy chiếu, bấm `F11` (hoặc nút toàn màn hình).
4. Sang **Điều khiển vòng quay**:
   - **Quay 1 lượt** — phân đúng một khách.
   - **Tự động** — quay liên tục tới khi hết khách.
   - **Tạm dừng** — dừng sau lượt đang quay, không cắt ngang animation.
5. Xem lại toàn bộ ở **Kết quả phân chia**, xuất **CSV** khi cần.

---

## 3. Luật nghiệp vụ

### Kho khách hàng & Đợt (mô hình mới)
- **Kho (warehouse)** là nguồn khách dùng chung, lưu **vĩnh viễn** trong SQLite.
- Admin nhập kho ở **Kho khách hàng** (mỗi dòng `username` hoặc `username, số điện thoại`), bớt từng khách bằng nút **×**, hoặc **Xoá kho** (phải gõ `CLEAR`).
- Mỗi phiên nạp khách **từ kho**; bớt khách trong lúc chạy chỉ áp dụng cho phiên hiện tại.
- Khi phân hết khách của một **đợt**:
  - `refillWarehouse = bật` (mặc định) → **tự mở đợt mới**, nạp lại **đầy đủ danh sách khách từ đầu**, vòng về 1.
  - `refillWarehouse = tắt` → phiên kết thúc, hiện màn tổng kết.
  - `maxCycles > 0` → dừng sau đúng N đợt rồi tổng kết (0 = không giới hạn).
- Chuyển đợt phát SSE `CYCLE_COMPLETE` rồi `CYCLE_START`; Admin + Display tự cập nhật.

### Khách hàng
- Mỗi khách gồm **username** + **số điện thoại** (SĐT không bắt buộc).
- **Trùng username → tự động loại**, giữ bản ghi đầu tiên.
- Mỗi khách được phân **đúng một lần trong một đợt**; sang đợt mới khách quay lại vòng.
- Sau khi được phân: rời khỏi hàng chờ, ghi vào lịch sử của đợt đó.
- Bản ghi gốc **không bao giờ bị xoá**.

### Mã đài nhân viên
- Mỗi nhân viên được gắn **mã đài tự động**. Với danh sách nhân viên của cửa hàng, mã được lấy từ **bảng mã chuẩn** (không phân biệt hoa/thường):

| Nhân viên | Mã đài | | Nhân viên | Mã đài |
|---|---|---|---|---|
| Ryder | `s1c8885` | | Hari | `s1c8894` |
| Katty | `s1c8886` | | ZIGA | `s1c8898` |
| Ronny | `s1c8887` | | LEENG | `s1c8901` |
| Minzi | `s1c8888` | | XIAN | `s1c8902` |
| Anthony | `s1c8889` | | William | `s1c8903` |
| Rey | `s1c8890` | | Keisha | `s1c8904` |
| Jax | `s1c8891` | | | |
| Xeng | `s1c8892` | | | |
| Ria | `s1c8893` | | | |

- Tên **không có trong bảng** → tự cấp mã kế tiếp dạng `s1c` + số tăng dần (bắt đầu `s1c8885`), bỏ qua mã đã dùng.
- Mã đài cố định theo nhân viên trong suốt phiên, hiện ở cột **Mã đài** (Admin) và trong danh sách kết quả.
- Sửa dữ liệu cũ về bảng chuẩn: `POST /api/admin/stations/fix` (cần quyền admin) — cập nhật mã đài của toàn bộ nhân viên trong mọi phiên; lịch sử & dòng copy tự đúng theo.
- Mã đã cấp **không bao giờ trùng**.

### Nhân viên
- Mỗi vòng, **tất cả nhân viên đều có mặt trên vòng quay**.
- Người đã nhận khách trong vòng → rời vòng cho tới khi vòng kết thúc.
- Khi mọi nhân viên đều đã nhận: hiện banner **HOÀN THÀNH VÒNG** → đếm ngược 3‑2‑1 → khôi phục toàn bộ → **VÒNG MỚI**.
- Lặp lại tới khi **hết khách của đợt**.
- **Loại trừ** nhân viên: người bị loại **không có mặt trên vòng** nhưng lịch sử đã có vẫn giữ nguyên.
- **Thêm thủ công** giữa phiên: người mới có mặt ngay từ vòng kế tiếp.
- **Copy toàn bộ** kết quả sau khi quay xong, dạng `username chuyển s1c8898` (một dòng một khách) để dán vào công cụ khác.

### Một lượt quay (10 bước, luôn đúng thứ tự)
1. Ghi kết quả vào SQLite **trước** khi animation bắt đầu → tải lại trang giữa lượt **không sinh bản ghi trùng**.
2. `SPIN_START` → Display nhận tức thì, vòng bắt đầu tăng tốc (~1s).
3. Quay nhanh 2–3s.
4. Giảm tốc 2–3s.
5. Kim dừng **chính xác** trên lát của nhân viên được chọn.
6. `WINNER_REVEAL` → hiện kết quả + popup chúc mừng.
7. `CELEBRATION` → confetti hai góc, pháo hoa, spotlight, lát vàng.
8. Đóng popup (2–3s).
9. `EMPLOYEE_REMOVE` → nhân viên rời vòng (chỉ **sau khi** animation kết thúc).
10. `ROUND_COMPLETE` / `ROUND_START` / `SESSION_COMPLETE`.

Lượt kế tiếp **không bao giờ** bắt đầu khi lượt trước chưa hoàn tất phần chúc mừng.

---

## 4. Che dữ liệu khách (bắt buộc)

Display **không bao giờ** nhận dữ liệu thô. Việc che thực hiện **ở máy chủ, trước khi truyền đi** (`engine.mask_user` / `engine.mask_phone`), không phải chỉ ẩn bằng CSS.

| Loại | Quy tắc | Ví dụ |
|---|---|---|
| Username | ≤3 ký tự đầu + `*` + ≤3 ký tự cuối | `customer1007` → `cus******007` |
| Số điện thoại | ≤3 số đầu + `*****` + 2 số cuối | `0901234567` → `090*****67` |

Áp dụng cho: lúc quay, kết quả, popup, lịch sử, thống kê, tooltip, thông báo, màn tổng kết và mọi sự kiện realtime.

- Display: DOM / HTML / API / console / localStorage **không chứa dữ liệu thô**.
- Admin: dữ liệu **đầy đủ**, được phép xuất CSV đầy đủ.
- Bản ghi gốc trong DB **không bao giờ bị thay đổi**.

---

## 5. Cài đặt (Admin → Cài đặt)

| Thiết lập | Lựa chọn |
|---|---|
| Thời gian quay | 3 / 5 / 6 / 8 / 10 giây |
| Thời gian hiện kết quả | 2 / 3 / 5 giây |
| Hiệu ứng pháo hoa | Bật / Tắt |
| Confetti | Bật / Tắt |
| Âm thanh khi quay | Bật / Tắt |
| Âm thanh chúc mừng | Bật / Tắt |
| Âm lượng | 0–100 % |
| Chế độ | Thủ công / Tự động |
| Số đợt tối đa | 1–999 (0 = không giới hạn) — **mặc định 1** |
| Nạp lại kho sau mỗi đợt | Bật / Tắt — **mặc định Tắt**: quay hết danh sách khách là **dừng** và hiện tổng kết |

Display tắt âm thanh mặc định (chính sách autoplay của trình duyệt). Người xem chạm vào nút loa ở header **một lần** để mở khoá âm thanh.

---

## 6. Dữ liệu & lưu trữ

```
data/
├── vong-quay.db      # SQLite: phiên, nhân viên, khách, lịch sử
└── .admin-token      # token quản trị (tự sinh)
```

- Lịch sử **lưu vĩnh viễn**, không bao giờ tự xoá.
- **Reset** (Admin → Cài đặt → Đặt lại) chỉ xoá phiên đang mở, giữ nguyên toàn bộ lịch sử các phiên trước.
- **Xoá toàn bộ lịch sử & kho** (Admin → Cài đặt → Khu vực nguy hiểm → *Xoá tất cả*, API `POST /api/admin/wipe` với `{"confirm":"WIPE"}`) xoá **sạch** mọi phiên (lịch sử, phân chia, nhân viên, khách) và toàn bộ kho khách hàng → Admin nhập liệu lại từ đầu và quay từ đầu. **Không thể hoàn tác.** Không cho chạy khi đang quay/tự động (409).
- Ràng buộc **UNIQUE ở tầng database** (không chỉ ở code) + transaction `BEGIN IMMEDIATE` → không thể sinh bản ghi trùng dù có nhiều luồng.
- Truy cập `data/*.db` và `data/.admin-token` qua HTTP bị **chặn 403**.

Sao lưu: chỉ cần copy thư mục `data/`.

---

## 7. Realtime

Máy chủ đẩy sự kiện qua **SSE** tại `/api/public/events`:

`STATE` · `SETTINGS` · `SPIN_START` · `SPIN_RUNNING` · `SPIN_FINISH` · `WINNER_REVEAL` · `CELEBRATION` · `EMPLOYEE_REMOVE` · `ROUND_COMPLETE` · `ROUND_START` · `SESSION_COMPLETE`

- Mỗi sự kiện mang `spinId` duy nhất, `startAt`, `duration`, danh sách lát, `index`, `fromRotation`, `targetRotation`.
- Admin và Display tính cùng một quỹ đạo từ cùng dữ liệu → **kim luôn khớp**.
- Mất kết nối → tự kết nối lại (backoff 1s → 8s), Display tự đồng bộ lại trạng thái.
- Tải lại trang giữa lượt quay → phục hồi đúng lượt đang chạy hoặc kết quả mới nhất.

---

## 8. Kiểm thử

```bash
# Lõi nghiệp vụ Python (204 kiểm tra)
python3 tests/test_engine.py

# Lõi JS dùng chung (312 kiểm tra)
node tests/core.test.js

# End-to-end Playwright: Admin + Display đồng thời (88 kiểm tra)
node tests/e2e.spec.js
```

E2E cần Playwright có sẵn. Script tự dò module và kiểm tra phiên bản trình duyệt tương thích; có thể chỉ định thủ công:

```bash
VQ_PW=/duong/dan/den/node_modules/playwright node tests/e2e.spec.js
```

Phạm vi E2E: xác thực token, tạo phiên, realtime Admin↔Display, kim dừng đúng lát, che dữ liệu trên toàn Display (HTML/localStorage/API), không trùng bản ghi khi F5 giữa lượt, quay tự động tới hết phiên, màn tổng kết, xuất CSV, chặn trùng username, reset không xoá lịch sử, chặn file dữ liệu, kho khách hàng, mã đài & đợt mới.

Chụp screenshot:

```bash
node tests/take_shots.js    # → screenshots/
```

---

## 9. Cấu trúc mã nguồn

```
vong-quay/
├── start.py            # điểm khởi động (gọi server.py, mở trình duyệt)
├── server.py           # HTTP server + SSE + định tuyến API + auth token
├── engine.py           # toàn bộ nghiệp vụ thuần Python (không phụ thuộc I/O)
├── db.py               # SQLite: schema, transaction, truy vấn lịch sử, kho
├── core.js             # lõi JS dùng chung (mirror engine.py, cho test + client)
├── index.html          # Display
├── admin.html          # Admin
├── assets/
│   ├── app.css         # Design system Premium Light
│   ├── shared.js       # icon, Api, SSE, Sound, Confetti, Fireworks, Spotlights, Flash, WheelRenderer
│   ├── display.js      # logic Display
│   ├── admin.js        # logic Admin
│   └── fonts/          # Be Vietnam Pro (woff2, offline)
├── tests/              # test_engine.py, core.test.js, e2e.spec.js, take_shots.js
├── screenshots/        # 11 ảnh giao diện Display + Admin
└── data/               # SQLite (phiên + kho) + token (tự sinh khi chạy)
```

### Kiến trúc

- **Server là nguồn sự thật duy nhất.** Mọi kết quả chốt ở `engine.py`, ghi DB trước, phát sự kiện sau.
- **Client chỉ hiển thị.** Admin và Display không bao giờ tự quyết định ai trúng.
- **Che dữ liệu ở máy chủ.** `public_state` / `history_public` / `active_spin_public` là các điểm nghẽn duy nhất phát dữ liệu ra ngoài; dữ liệu thô chỉ đi qua đường đã xác thực token.

---

## 10. Thiết kế

Premium SaaS + Lucky Wheel Event, **light theme** (không có dark mode).

| Token | Giá trị |
|---|---|
| Nền | `#F3F6FB` |
| Chính | `#2563EB` |
| Vàng kim | `#D4A853` |
| Thành công | `#16A34A` |
| Chữ | `#0F172A` |
| Bo góc | 16–20 px |
| Font | Be Vietnam Pro (400/500/600/700/800, đủ dấu tiếng Việt) |

- Display: dashboard toàn màn hình, vừa khít 1920×1080 **không cuộn**, 5 thẻ KPI, 3 cột 22 % / 50 % / 28 %.
- Vòng quay 480–580 px, vành vàng nhiều lớp, đèn LED, 3D hub, kim đỏ/vàng ở đỉnh, render Canvas với DPR ≤ 3 (nét trên Retina).
- Responsive 1280 px → 4K, tablet và mobile.
- Toàn bộ icon là SVG nội tuyến — **không gọi mạng**.

---

## 11. Khắc phục sự cố

### Mở trên điện thoại / máy tính bảng (LAN)

Máy chủ mặc định nghe trên `0.0.0.0` — mọi thiết bị **cùng Wi‑Fi** đều truy cập được bằng IP LAN:

1. Khởi động `python3 start.py` — màn hình console in sẵn khối **"ĐIỆN THOẠI / MÁY KHÁC CÙNG WI‑FI MỞ"** với link đầy đủ (ví dụ `http://192.168.1.19:8080/`).
2. Trên điện thoại mở đúng link đó (Trình chiếu) hoặc `http://<IP-LAN>:8080/admin?t=<token>` (Quản trị).
3. Điều kiện: điện thoại và máy chạy server **cùng một mạng Wi‑Fi**.

| Hiện tượng | Cách xử lý |
|---|---|
| Điện thoại không vào được (không hiển thị gì) | Kiểm tra cùng Wi‑Fi; xem IP LAN in ra khi khởi động (hoặc `ipconfig getifaddr en0`); tường lửa macOS: *System Settings → Network → Firewall* đang tắt thì bỏ qua, đang bật thì cho phép `python3` |
| Server chỉ nghe localhost | Đặt `VQ_HOST=0.0.0.0 python3 start.py` (mặc định đã là 0.0.0.0; `VQ_HOST=127.0.0.1` để khoá nội bộ) |
| IP LAN đổi sau khi khởi động lại Wi‑Fi | Xem lại khối link in trong console khi khởi động |
| Cổng 8080 đang bận | `VQ_PORT=8081 python3 start.py` |
| Quên token | Mở `data/.admin-token` |
| Display báo "MẤT KẾT NỐI" | Máy chủ đã tắt, hoặc tường lửa chặn SSE; khởi động lại `start.py` |
| Không có âm thanh | Chạm nút loa ở header Display một lần (chính sách autoplay) |
| Muốn bắt đầu lại hoàn toàn | Dừng máy chủ, xoá thư mục `data/`, chạy lại |

Biến môi trường hữu ích: `VQ_PORT`, `VQ_HOST` (`0.0.0.0` cho LAN, `127.0.0.1` khoá nội bộ), `VQ_DATA_DIR`, `VQ_NO_BROWSER=1` (không tự mở trình duyệt).
