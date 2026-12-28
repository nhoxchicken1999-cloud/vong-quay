#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
engine.py — Vòng quay phân khách · V3 Premium
Lõi nghiệp vụ CHUẨN (server-side, thuần Python, không phụ thuộc mạng).

Toàn bộ quyết định phân khách nằm ở đây. Trình duyệt (Admin/Display) KHÔNG
bao giờ tự chọn người thắng — chỉ thể hiện kết quả đã được server chốt.

Nguyên tắc bắt buộc
  1. Mỗi username khách chỉ được phân đúng một lần trong phiên.
  2. Mỗi nhân viên chỉ nhận một khách trong mỗi vòng.
  3. Nhân viên đã nhận khách bị loại khỏi vòng hiện tại.
  4. Hết nhân viên trong vòng → tự động sang vòng mới, khôi phục toàn bộ.
  5. Chênh lệch tổng khách giữa các nhân viên tối đa 1.
  6. Kết quả thực sự ngẫu nhiên (SystemRandom / secrets).
  7. Kết quả được chốt TRƯỚC khi chạy animation → reload giữa lúc quay
     không thể sinh lượt trùng.
"""
import csv
import io
import math
import re
import secrets
import time
from datetime import datetime

VERSION = 4
TAU = math.pi * 2
SPIN_DURATIONS = (3000, 5000, 6000, 8000, 10000)
REVEAL_OPTIONS = (2000, 3000, 5000)

# Mã đài mặc định: s1c + số tăng dần. Admin có thể dán mã có sẵn.
STATION_PREFIX = "s1c"
STATION_START = 8885
_STATION_RE = re.compile(r"^(?P<pre>[A-Za-z]*\d*[A-Za-z])(?P<num>\d+)$")

# BẢNG MÃ ĐÀI CHUẨN của cửa hàng (tên → mã chuyển đài).
# So khớp KHÔNG phân biệt hoa/thường (ANTHONY = Anthony, REY = Rey).
STATION_MAP = {
    "ryder": "s1c8885",
    "katty": "s1c8886",
    "ronny": "s1c8887",
    "minzi": "s1c8888",
    "anthony": "s1c8889",
    "rey": "s1c8890",
    "jax": "s1c8891",
    "xeng": "s1c8892",
    "ria": "s1c8893",
    "hari": "s1c8894",
    "ziga": "s1c8898",
    "leeng": "s1c8901",
    "xian": "s1c8902",
    "william": "s1c8903",
    "keisha": "s1c8904",
}


def station_for(name):
    """Mã đài chuẩn theo tên nhân viên (hoặc '' nếu không có trong bảng)."""
    return STATION_MAP.get(str(name or "").strip().lower(), "")


def pick_station(name, taken=None):
    """Mã đài chuẩn nếu chưa bị người khác dùng; ngược lại ''."""
    code = station_for(name)
    if not code:
        return ""
    taken_l = {str(t).lower() for t in (taken or ())}
    return "" if code.lower() in taken_l else code


def shuffle_list(items):
    """Fisher–Yates xáo trộn tại chỗ bằng secrets (mỗi hoán vị đồng xác suất)."""
    for i in range(len(items) - 1, 0, -1):
        j = rand_int(i + 1)
        items[i], items[j] = items[j], items[i]
    return items


# ─────────────────────────── Tiện ích ───────────────────────────

def uid(prefix="x"):
    return "%s_%s" % (prefix, secrets.token_hex(6))


def rand_int(n):
    """Số nguyên ngẫu nhiên đều trong [0, n)."""
    if n <= 0:
        return 0
    return secrets.randbelow(n)


def rand_float():
    """Số thực ngẫu nhiên trong [0, 1)."""
    return secrets.randbelow(1 << 53) / float(1 << 53)


def now_ms():
    return int(time.time() * 1000)


def normalize_list(text, case_insensitive=False):
    """Chuẩn hoá danh sách nhập hàng loạt: bỏ trống, bỏ trùng, giữ thứ tự."""
    raw = str(text or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")
    seen = set()
    valid, duplicates = [], []
    empty = 0
    for line in raw:
        v = line.replace("\ufeff", "").strip()
        if not v:
            empty += 1
            continue
        k = v.lower() if case_insensitive else v
        if k in seen:
            duplicates.append(v)
            continue
        seen.add(k)
        valid.append(v)
    return {"valid": valid, "duplicates": duplicates, "empty": empty, "total": len(raw)}


_PHONE_RE = re.compile(r"^[+()\d][\d\s().-]{4,}$")


def _looks_like_phone(s):
    return bool(_PHONE_RE.match(s.strip())) and sum(c.isdigit() for c in s) >= 6


def parse_clients(text, case_insensitive=False):
    """
    Phân tích danh sách khách. Mỗi dòng: `username` hoặc `username, số điện thoại`
    (chấp nhận dấu phẩy / tab / chấm phẩy). Trả về danh sách {user, phone}.
    """
    raw = str(text or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")
    seen = set()
    out, duplicates = [], []
    empty = 0
    for line in raw:
        line = line.replace("\ufeff", "").strip()
        if not line:
            empty += 1
            continue
        user, phone = line, ""
        if re.search(r"[,\t;]", line):
            # chọn đúng ký tự phân tách của dòng (tab / chấm phẩy / dấu phẩy)
            delim = "\t" if "\t" in line else (";" if ";" in line else ",")
            try:
                cols = next(csv.reader([line], delimiter=delim))
            except Exception:
                cols = re.split(r"[,\t;]", line)
            cols = [c.strip() for c in cols if c.strip() != ""]
            if len(cols) >= 2 and _looks_like_phone(cols[-1]):
                user = ", ".join(cols[:-1]).strip()
                phone = cols[-1]
            elif len(cols) >= 2:
                user, phone = cols[0], cols[1]
            else:
                user = cols[0] if cols else line
        if not user:
            empty += 1
            continue
        phone_digits = re.sub(r"[^\d+]", "", phone)
        k = user.lower() if case_insensitive else user
        if k in seen:
            duplicates.append(user)
            continue
        seen.add(k)
        out.append({"id": uid("cl"), "user": user, "phone": phone_digits})
    return {"clients": out, "duplicates": duplicates, "empty": empty, "total": len(raw)}


# ────────────────────── Mã đài cho nhân viên ──────────────────────

def station_parts(code):
    """Tách mã đài thành (tiền tố, số). 's1c8898' → ('s1c', 8898)."""
    m = _STATION_RE.match(str(code or "").strip())
    if not m:
        return None
    try:
        return m.group("pre"), int(m.group("num"))
    except ValueError:
        return None


def norm_station(code):
    """Chuẩn hoá mã đài về dạng thường ('S1C8898' → 's1c8898'); mã lạ giữ nguyên."""
    s = str(code or "").strip()
    if not s:
        return ""
    p = station_parts(s)
    if p:
        return ("%s%d" % (p[0].lower(), p[1]))
    return s.lower()


def next_station_code(taken=None, start=None):
    """
    Sinh mã đài kế tiếp không trùng. `taken` là tập mã đã dùng (chữ thường).
    Bắt đầu từ STATION_START, hoặc tiếp ngay sau số lớn nhất đã thấy.
    """
    taken = taken or set()
    base = start or STATION_START
    # Nhảy vượt qua các mã đã cấp để không cấp trùng
    for c in taken:
        p = station_parts(c)
        if p and p[0].lower() == STATION_PREFIX.lower() and p[1] >= base:
            base = p[1] + 1
    while True:
        cand = "%s%d" % (STATION_PREFIX, base)
        if cand.lower() not in taken:
            return cand
        base += 1


def parse_staff(text, case_insensitive=False):
    """
    Phân tích danh sách nhân viên. Mỗi dòng:
        Tên                        → tự gắn mã đài
        Tên<TAB>mã                 → dùng mã đã cho
        Tên, mã / Tên;mã           → dùng mã đã cho
    Trả về {staff: [{id, name, code}], duplicates, empty, autoCoded, total}
    """
    raw = str(text or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")
    seen = set()
    taken = set()
    out, duplicates, empty = [], [], 0
    auto_coded = 0

    # Lượt 1: đọc tên + mã tường minh, ghi nhận mã đã dùng
    rows = []
    for line in raw:
        line = line.replace("\ufeff", "").strip()
        if not line:
            empty += 1
            continue
        name, code = line, ""
        if re.search(r"[\t;]", line) or ("," in line and line.count(",") == 1):
            parts = re.split(r"[\t;]|,(?=[^,]*$)", line)
            parts = [p.strip() for p in parts if p.strip() != ""]
            if len(parts) >= 2:
                name, code = parts[0], parts[1]
            elif parts:
                name = parts[0]
        k = name.lower() if case_insensitive else name
        if not name:
            empty += 1
            continue
        if k in seen:
            duplicates.append(name)
            continue
        seen.add(k)
        if code:
            taken.add(code.lower())
        rows.append((name, code))

    # Lượt 2: gắn mã cho người chưa có
    for name, code in rows:
        if not code:
            # ① bảng mã đài chuẩn theo tên → ② tuần tự nếu tên lạ
            code = pick_station(name, taken) or next_station_code(taken)
            taken.add(code.lower())
            auto_coded += 1
        out.append({"id": uid("st"), "name": name, "code": code})

    return {"staff": out, "duplicates": duplicates, "empty": empty,
            "autoCoded": auto_coded, "total": len(raw)}


# ─────────────────────────── Che dữ liệu ───────────────────────────

def mask_user(name):
    """
    customer12345 → cus*******345   (giữ 3 đầu + 3 cuối)
    abcdefghij    → abc****hij
    admin123      → adm**123
    abc           → ***             (≤ 3 ký tự: che toàn bộ)
    """
    s = str(name or "")
    n = len(s)
    if n == 0:
        return "***"
    if n <= 3:
        return "*" * n
    if n <= 6:
        return s[0] + "*" * (n - 2) + s[-1]
    return s[:3] + "*" * (n - 6) + s[-3:]


def mask_phone(phone):
    """
    0901234567 → 090*****67  (giữ 3 đầu + 2 cuối)
    Số ngắn che nhiều hơn.
    """
    d = re.sub(r"\D", "", str(phone or ""))
    n = len(d)
    if n == 0:
        return ""
    if n <= 4:
        return "*" * n
    if n <= 7:
        return d[:2] + "*" * (n - 3) + d[-1]
    return d[:3] + "*" * (n - 5) + d[-2:]


# ─────────────────────────── Cấu hình ───────────────────────────

def default_settings():
    return {
        "sound": True,
        "spinDuration": 6000,     # ms — tổng thời gian quay
        "revealMs": 3000,         # ms — thời gian popup công bố
        "turns": 7,               # số vòng quay tối thiểu
        "autoDelay": 1500,        # ms — nghỉ giữa 2 lượt ở chế độ tự động
        "roundPause": 3800,       # ms — thời gian đếm ngược sang vòng mới
        "cyclePause": 6000,       # ms — nghỉ giữa 2 đợt (khi nạp lại kho)
        "confetti": True,
        "fireworks": True,
        "soundSpin": True,
        "soundCelebrate": True,
        "volume": 0.8,
        "caseInsensitive": False,
        "maskAlways": True,       # luôn bật, không cho tắt
        # ── Kho khách hàng ──
        # False = quay hết danh sách khách là DỪNG + hiện tổng kết.
        # Chỉ bật True khi thật sự muốn nạp lại cả kho để mở đợt mới.
        "refillWarehouse": False,
        "maxCycles": 1,           # 0 = không giới hạn số đợt
    }


def merge_settings(base, patch):
    out = dict(base or default_settings())
    for k, v in (patch or {}).items():
        if k not in out:
            continue
        if k == "maskAlways":
            continue
        if k == "spinDuration":
            try:
                v = int(v)
            except (TypeError, ValueError):
                continue
            if v not in SPIN_DURATIONS:
                v = min(SPIN_DURATIONS, key=lambda x: abs(x - v))
        if k == "revealMs":
            try:
                v = int(v)
            except (TypeError, ValueError):
                continue
            if v not in REVEAL_OPTIONS:
                v = min(REVEAL_OPTIONS, key=lambda x: abs(x - v))
        if k == "volume":
            try:
                v = max(0.0, min(1.0, float(v)))
            except (TypeError, ValueError):
                continue
        if k == "turns":
            try:
                v = max(3, min(12, int(v)))
            except (TypeError, ValueError):
                continue
        if k in ("autoDelay", "roundPause", "cyclePause"):
            try:
                v = max(0, min(20000, int(v)))
            except (TypeError, ValueError):
                continue
        if k == "maxCycles":
            try:
                v = max(0, min(999, int(v)))
            except (TypeError, ValueError):
                continue
        if k in ("sound", "confetti", "fireworks", "soundSpin",
                 "soundCelebrate", "refillWarehouse", "caseInsensitive"):
            v = bool(v)
        out[k] = v
    out["maskAlways"] = True
    return out


# ─────────────────────────── Phiên ───────────────────────────

def create_session(staff_names, clients, settings=None):
    """
    Tạo state phiên mới. `staff_names` nhận vào TÊN hoặc dict {name, station};
    nhân viên chưa có mã đài sẽ được cấp tự động (s1c8885, s1c8886, …).
    """
    settings = merge_settings(default_settings(), settings)
    taken = set()
    items = []
    for n in staff_names:
        if isinstance(n, dict):
            name = str(n.get("name") or "").strip()
            code = str(n.get("station") or "").strip()
        else:
            name, code = parse_staff_line(str(n))
        if not name:
            continue
        code = norm_station(code)
        if code:
            taken.add(code)
        items.append({"name": name, "station": code})
    staff = []
    for it in items:
        if not it["station"]:
            # ① bảng mã đài chuẩn theo tên → ② tuần tự nếu tên lạ
            it["station"] = pick_station(it["name"], taken) or next_station_code(taken)
            taken.add(it["station"].lower())
        staff.append({"id": uid("st"), "name": it["name"],
                      "station": it["station"], "total": 0})
    return {
        "version": VERSION,
        "status": "ready" if (staff and clients) else "idle",
        "staff": staff,
        "queue": [dict(c) for c in clients],
        "pool": [s["id"] for s in staff],
        "cycle": 1,
        "round": 1,
        "history": [],
        "seq": 0,
        "rotation": 0.0,
        "settings": settings,
        "createdAt": now_ms(),
        "updatedAt": now_ms(),
        "activeSpin": None,
        "auto": False,
        "paused": False,
        "roundCounts": {}
    }


def advance_cycle(state, clients):
    """
    Hết một đợt → nạp lại kho TỪ ĐẦU: đợt +1, vòng về 1,
    vòng quay đủ lại toàn bộ nhân viên. Lịch sử giữ nguyên.
    """
    if not state or not state.get("staff"):
        return None
    state["cycle"] = int(state.get("cycle") or 1) + 1
    state["round"] = 1
    state["pool"] = [s["id"] for s in state["staff"]]
    state["queue"] = [dict(c) for c in (clients or [])]
    state["status"] = "ready" if clients else "idle"
    state["activeSpin"] = None
    state["updatedAt"] = now_ms()
    return state["cycle"]


def parse_staff_line(line):
    """'Tên<TAB>mã' / 'Tên, mã' / 'Tên' → (tên, mã_đài)."""
    s = str(line or "").strip()
    if not s:
        return "", ""
    for sep in ("\t", ";", ","):
        if sep in s:
            a, b = s.split(sep, 1)
            return a.strip(), b.strip()
    return s, ""


def is_active(state):
    return bool(state and state.get("staff"))


def staff_by_id(state, sid):
    for s in state.get("staff", []):
        if s["id"] == sid:
            return s
    return None


def remaining(state):
    return len(state.get("queue") or [])


def assigned(state):
    return len(state.get("history") or [])


def total_clients(state):
    return assigned(state) + remaining(state)


def is_complete(state):
    return bool(state) and remaining(state) == 0 and assigned(state) > 0


def stats(state):
    if not is_active(state):
        return {"active": False, "total": 0, "assigned": 0, "left": 0,
                "staff": 0, "cycle": 0, "round": 0, "poolSize": 0, "progress": 0.0}
    # "đã phân" tính riêng cho ĐỢT hiện tại (lịch sử các đợt trước không lẫn vào)
    cur = int(state.get("cycle") or 1)
    hist = state.get("history") or []
    done = len([h for h in hist if int(h.get("cycle") or 1) == cur])
    total = done + remaining(state)
    return {
        "active": True,
        "total": total,
        "assigned": done,
        "left": remaining(state),
        "staff": len(state["staff"]),
        "cycle": cur,
        "round": state["round"],
        "poolSize": len(state["pool"]),
        "progress": (done / total) if total else 0.0
    }


# ─────────────────── Chọn & chốt kết quả ───────────────────

def plan_spin(state):
    """Chọn ngẫu nhiên nhân viên còn trong vòng + một khách. Không đổi state."""
    if not is_active(state) or state.get("status") == "idle":
        return None
    if not state.get("pool") or not state.get("queue"):
        return None
    # Xáo trộn thứ tự lát trên vòng quay mỗi lượt (secrets) → vị trí nhân viên
    # luôn đổi mỗi vòng, không còn "vòng nào cũng giống nhau".
    wheel_ids = shuffle_list(list(state["pool"]))
    idx = rand_int(len(wheel_ids))
    sid = wheel_ids[idx]
    staff = staff_by_id(state, sid)
    if not staff:
        return None
    # Rút ngẫu nhiên 1 khách từ hàng chờ bằng chỉ số đồng đều (O(1)).
    cidx = rand_int(len(state["queue"]))
    client = state["queue"][cidx]
    return {
        "spinId": uid("sp"),
        "round": state["round"],
        "wheelIds": wheel_ids,
        "wheelNames": [staff_by_id(state, i)["name"] for i in wheel_ids],
        "index": idx,
        "staffId": sid,
        "staffName": staff["name"],
        "userIndex": cidx,
        "user": client["user"],
        "phone": client.get("phone", ""),
        "clientId": client["id"],
        "staffTotalAfter": staff["total"] + 1,
        "startAt": now_ms()
    }


def commit_spin(state, plan):
    """Chốt kết quả vào state (mutate). Trả về sự kiện nghiệp vụ."""
    if not state or not plan:
        return {"type": "rejected", "reason": "no-plan"}
    ci = next((i for i, c in enumerate(state["queue"]) if c["user"] == plan["user"] and c["id"] == plan["clientId"]), None)
    if ci is None:
        return {"type": "rejected", "reason": "client-taken"}
    if plan["staffId"] not in state["pool"]:
        return {"type": "rejected", "reason": "staff-taken"}

    client = state["queue"].pop(ci)
    state["pool"].remove(plan["staffId"])
    staff = staff_by_id(state, plan["staffId"])
    staff["total"] += 1
    state["seq"] += 1
    cycle_no = int(state.get("cycle") or 1)

    rec = {
        "seq": state["seq"],
        "user": client["user"],
        "phone": client.get("phone", ""),
        "staff": staff["name"],
        "staffId": staff["id"],
        "station": staff.get("station", ""),
        "cycle": cycle_no,
        "round": plan["round"],
        "at": plan["startAt"]
    }
    state["history"].append(rec)
    state["roundCounts"][str(plan["round"])] = state["roundCounts"].get(str(plan["round"]), 0) + 1

    event = {"type": "assigned", "record": rec}
    round_complete = False
    if not state["pool"]:
        if state["queue"]:
            state["round"] += 1
            state["pool"] = [s["id"] for s in state["staff"]]
            round_complete = True
            event = {"type": "round-advanced", "round": state["round"], "prevRound": plan["round"]}
        else:
            state["status"] = "done"
            event = {"type": "session-complete"}
    if not state["queue"]:
        state["status"] = "done"
        if event["type"] != "session-complete":
            event = {"type": "session-complete"}

    state["updatedAt"] = now_ms()
    return {
        "type": event["type"],
        "record": rec,
        "round": state["round"],
        "prevRound": plan["round"],
        "roundComplete": round_complete,
        "sessionComplete": state["status"] == "done"
    }


def spin_now(state):
    plan = plan_spin(state)
    if not plan:
        return {"plan": None, "event": None}
    return {"plan": plan, "event": commit_spin(state, plan)}


# ─────────────────────── Hình học vòng quay ───────────────────────

def target_angle(index, size, current, turns=7, jitter=0.0):
    """
    Góc quay để kim (đỉnh, -90°) dừng đúng tâm lát `index`.
    wedge i có tâm = -90° + (i+0.5)*step + rotation.
    """
    if size <= 0:
        return current
    step = TAU / size
    base = -((index + 0.5) * step)
    off = 0.0
    if jitter:
        span = step * 0.4          # nằm gọn trong nửa biên lát (±50%)
        off = max(-span, min(span, float(jitter) * span))
    target = base + off
    t = max(1, int(round(turns)))
    delta = ((target - current) % TAU + TAU) % TAU
    return current + t * TAU + delta


def pointer_index(rot, size):
    """Với góc quay `rot`, kim đang nằm ở lát nào? (dùng cho kiểm thử)"""
    if size <= 0:
        return 0
    step = TAU / size
    r = rot - math.floor(rot / TAU) * TAU
    u = -r / step
    u = ((u % size) + size) % size
    return int(math.floor(u + 1e-9)) % size


def ease_spin(t):
    t = max(0.0, min(1.0, t))
    return 4 * t * t * t if t < 0.5 else 1 - pow(-2 * t + 2, 3) / 2


# ─────────────────────────── Kiểm tra ───────────────────────────

def validate(state):
    errs = []
    if not state:
        return errs
    for k in ("staff", "queue", "history", "pool"):
        if not isinstance(state.get(k), list):
            return ["cấu trúc state không hợp lệ: %s" % k]
    # Trùng khách xét RIÊNG theo từng đợt: cùng username quay lại được ở đợt sau.
    seen = set()
    for i, h in enumerate(state["history"]):
        key = (int(h.get("cycle") or 1), h["user"].lower())
        if key in seen:
            errs.append("khách trùng trong đợt: %s (bản ghi %d)" % (h["user"], i + 1))
        seen.add(key)
    cur = int(state.get("cycle") or 1)
    for c in state["queue"]:
        if (cur, c["user"].lower()) in seen:
            errs.append("khách trùng giữa lịch sử và hàng chờ: %s" % c["user"])
    per_round = {}
    for h in state["history"]:
        k = (int(h.get("cycle") or 1), h["round"], h["staffId"])
        per_round[k] = per_round.get(k, 0) + 1
        if per_round[k] > 1:
            errs.append("nhân viên nhận 2 khách trong vòng %s: %s" % (h["round"], h["staff"]))
    totals = {s["id"]: 0 for s in state["staff"]}
    for h in state["history"]:
        if h["staffId"] in totals:
            totals[h["staffId"]] += 1
    for s in state["staff"]:
        if totals[s["id"]] != s["total"]:
            errs.append("lệch tổng của %s (%d ≠ %d)" % (s["name"], totals[s["id"]], s["total"]))
    # Cân bằng chỉ xét TRONG TỪNG ĐỢT (tích lũy qua nhiều đợt có thể lệch > 1
    # mà vẫn hợp lệ — mỗi đợt chia đều riêng). Chỉ kiểm khi vòng đã khép kín.
    if not state.get("pool"):
        per_cycle = {}
        for h in state["history"]:
            cy = int(h.get("cycle") or 1)
            box = per_cycle.setdefault(cy, {})
            box[h["staffId"]] = box.get(h["staffId"], 0) + 1
        for cy, box in per_cycle.items():
            vals = [box.get(s["id"], 0) for s in state["staff"]]
            if vals and max(vals) - min(vals) > 1:
                errs.append("chênh lệch tổng đợt %d vượt 1 (%d–%d)" % (cy, min(vals), max(vals)))
    return errs


# ─────────────────────────── CSV ───────────────────────────

def csv_cell(v):
    s = "" if v is None else str(v)
    if re.match(r"^[\s]*[=+\-@\t\r]", s):
        s = "'" + s
    return '"' + s.replace('"', '""') + '"'


def copy_lines(state, cycle=None):
    """
    Danh sách 'COPY TOÀN BỘ' sau khi quay xong, ví dụ:
        hoang0093 chuyển s1c8898
    `cycle=None` → lấy đợt hiện tại; có thể truyền đợt cụ thể.
    """
    cur = int(cycle if cycle is not None else (state.get("cycle") or 1))
    out = []
    for h in (state.get("history") or []):
        if int(h.get("cycle") or 1) != cur:
            continue
        code = h.get("station") or ""
        out.append("%s chuyển %s" % (h["user"], code) if code else "%s chuyển %s" % (h["user"], h["staff"]))
    return out


def to_csv(state, include_phone=True):
    head = ["STT", "Username khách", "Số điện thoại", "Nhân viên nhận", "Mã đài",
            "Đợt", "Vòng", "Thời gian"]
    rows = [head]
    for i, h in enumerate(state.get("history") or []):
        ts = datetime.fromtimestamp(h["at"] / 1000).strftime("%d/%m/%Y %H:%M:%S")
        rows.append([str(i + 1), h["user"], h.get("phone", ""), h["staff"],
                     h.get("station", ""), str(int(h.get("cycle") or 1)),
                     str(h["round"]), ts])
    if not include_phone:
        rows = [[r[0], r[1], r[3], r[4], r[5], r[6], r[7]] for r in rows]
    buf = io.StringIO()
    buf.write("\ufeff")
    for r in rows:
        buf.write(",".join(csv_cell(c) for c in r) + "\r\n")
    return buf.getvalue()


# ─────────────────────── Trạng thái công khai ───────────────────────

def staff_public(state):
    """Danh sách nhân viên cho Display (tên NV là công khai, khách thì che)."""
    out = []
    for s in state.get("staff", []):
        out.append({
            "id": s["id"],
            "name": s["name"],
            "station": s.get("station", ""),
            "total": s["total"],
            "inPool": s["id"] in state.get("pool", [])
        })
    return out


def history_public(state, limit=None):
    hist = state.get("history") or []
    if limit:
        hist = hist[-limit:]
    return [{
        "seq": h["seq"],
        "user": mask_user(h["user"]),
        "phone": mask_phone(h.get("phone", "")),
        "staff": h["staff"],
        "station": h.get("station", ""),
        "cycle": int(h.get("cycle") or 1),
        "round": h["round"],
        "at": h["at"]
    } for h in hist]


def active_spin_public(state):
    a = state.get("activeSpin")
    if not a:
        return None
    return {
        "spinId": a["spinId"],
        "startAt": a["startAt"],
        "duration": a["duration"],
        "round": a["round"],
        "wheelIds": a["wheelIds"],
        "wheelNames": a["wheelNames"],
        "index": a["index"],
        "fromRotation": a["fromRotation"],
        "targetRotation": a["targetRotation"],
        "user": mask_user(a["user"]),
        "phone": mask_phone(a.get("phone", ""))
    }


def public_state(state):
    """Trạng thái an toàn để gửi tới Display — không chứa dữ liệu khách gốc."""
    if not state:
        return {
            "active": False, "status": "idle", "staff": [], "history": [],
            "stats": stats(None), "settings": {"sound": True},
            "round": 0, "activeSpin": None, "totalHistory": 0
        }
    st = stats(state)
    s = state.get("settings") or {}
    return {
        "active": is_active(state),
        "status": state.get("status", "idle"),
        "staff": staff_public(state),
        "history": history_public(state, 300),
        "stats": st,
        "cycle": int(state.get("cycle") or 1),
        "round": state.get("round", 0),
        "activeSpin": active_spin_public(state),
        "auto": bool(state.get("auto")),
        "paused": bool(state.get("paused")),
        "totalHistory": assigned(state),
        "settings": {
            "sound": s.get("sound", True),
            "spinDuration": s.get("spinDuration", 6000),
            "revealMs": s.get("revealMs", 3000),
            "confetti": s.get("confetti", True),
            "fireworks": s.get("fireworks", True),
            "volume": s.get("volume", 0.8),
            "maskAlways": True
        }
    }


def admin_state(state):
    """Trạng thái đầy đủ cho Admin (có xác thực)."""
    if not state:
        return {"active": False, "status": "idle", "staff": [], "queue": [],
                "history": [], "stats": stats(None), "settings": default_settings()}
    out = {
        "active": is_active(state),
        "status": state.get("status", "idle"),
        "staff": [{"id": s["id"], "name": s["name"], "station": s.get("station", ""),
                   "total": s["total"], "inPool": s["id"] in state.get("pool", [])}
                  for s in state.get("staff", [])],
        "queue": [{"id": c["id"], "user": c["user"], "phone": c.get("phone", "")}
                  for c in state.get("queue", [])],
        "history": [{"seq": h["seq"], "user": h["user"], "phone": h.get("phone", ""),
                     "staff": h["staff"], "station": h.get("station", ""),
                     "cycle": int(h.get("cycle") or 1), "round": h["round"], "at": h["at"]}
                    for h in state.get("history", [])],
        "copy": copy_lines(state),
        "stats": stats(state),
        "cycle": int(state.get("cycle") or 1),
        "round": state.get("round", 0),
        "settings": state.get("settings") or default_settings(),
        "activeSpin": state.get("activeSpin"),
        "auto": bool(state.get("auto")),
        "paused": bool(state.get("paused")),
        "roundCounts": state.get("roundCounts", {}),
        "createdAt": state.get("createdAt")
    }
    return out


def summary(state, cycle=None):
    """Tổng kết một đợt (mặc định đợt hiện tại)."""
    if not state:
        return None
    cur = int(cycle if cycle is not None else (state.get("cycle") or 1))
    hist = [h for h in (state.get("history") or []) if int(h.get("cycle") or 1) == cur]
    dur = 0
    if hist:
        dur = max(0, (hist[-1]["at"] - state.get("createdAt", hist[0]["at"])) // 1000)
    per = {}
    for h in hist:
        per[h["staffId"]] = per.get(h["staffId"], 0) + 1
    vals = sorted(({"name": s["name"], "station": s.get("station", ""),
                    "total": per.get(s["id"], 0)} for s in state["staff"]),
                  key=lambda x: (-x["total"], x["name"]))
    return {
        "cycle": cur,
        "totalClients": len(hist),
        "staffCount": len(state["staff"]),
        "rounds": max([h["round"] for h in hist], default=0),
        "durationSec": dur,
        "finishedAt": hist[-1]["at"] if hist else None,
        "copy": copy_lines(state, cur),
        "byStaff": vals
    }


# ─────────────────────────── Di trú dữ liệu cũ ───────────────────────────

def migrate(raw):
    """Nhận state V3 hoặc dữ liệu V1 (localStorage cũ) → state V3."""
    if not isinstance(raw, dict):
        return None
    if raw.get("version") == VERSION and raw.get("staff") and isinstance(raw["staff"][0], dict):
        raw.setdefault("settings", default_settings())
        raw["settings"] = merge_settings(default_settings(), raw["settings"])
        raw.setdefault("seq", len(raw.get("history") or []))
        raw.setdefault("rotation", 0.0)
        raw.setdefault("roundCounts", {})
        raw.setdefault("activeSpin", None)
        raw.setdefault("auto", False)
        raw.setdefault("paused", False)
        raw.setdefault("cycle", 1)
        if not raw.get("status"):
            raw["status"] = "ready" if raw.get("queue") else "done"
        # Bổ sung mã đài cho nhân viên / bản ghi cũ chưa có
        taken = {str(s.get("station") or "").lower() for s in raw["staff"] if s.get("station")}
        for s in raw["staff"]:
            if not s.get("station"):
                s["station"] = next_station_code(taken)
                taken.add(s["station"].lower())
        for h in raw.get("history") or []:
            h.setdefault("cycle", 1)
            if not h.get("station"):
                st = next((s for s in raw["staff"] if s["id"] == h.get("staffId")), None)
                h["station"] = st.get("station", "") if st else ""
        for c in raw.get("queue") or []:
            if isinstance(c, str):
                raise ValueError("queue kiểu cũ")
        return raw

    # ── Dữ liệu V1: {staff:[tên], queue:[user], pool:[tên], round, history:[{round,user,staff}]} ──
    if isinstance(raw.get("staff"), list) and raw["staff"] and isinstance(raw["staff"][0], str):
        names = list(raw["staff"])
        clients = [{"id": uid("cl"), "user": u, "phone": ""} for u in (raw.get("queue") or [])]
        st = create_session(names, clients, raw.get("settings"))
        for i, h in enumerate(raw.get("history") or []):
            sid = next((s["id"] for s in st["staff"] if s["name"] == h.get("staff")), None)
            st["history"].append({
                "seq": i + 1, "user": h.get("user", ""), "phone": h.get("phone", ""),
                "staff": h.get("staff", ""), "staffId": sid,
                "station": (staff_by_id(st, sid) or {}).get("station", "") if sid else "",
                "cycle": 1,
                "round": h.get("round", 1), "at": now_ms() - (len(raw["history"]) - i) * 1000
            })
            if sid:
                staff_by_id(st, sid)["total"] += 1
        st["seq"] = len(st["history"])
        st["round"] = raw.get("round", 1) or 1
        pool_names = raw.get("pool") or []
        st["pool"] = [s["id"] for s in st["staff"] if s["name"] in pool_names] or [s["id"] for s in st["staff"]]
        st["status"] = "ready" if st["queue"] else "done"
        return st
    return None
