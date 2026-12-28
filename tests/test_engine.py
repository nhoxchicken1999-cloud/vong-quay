#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
tests/test_engine.py — Kiểm thử lõi nghiệp vụ (engine), tầng dữ liệu (db)
và tích hợp App (server) của Vòng quay phân khách · V3 Premium.

Chạy:  python3 tests/test_engine.py
Không cần thư viện ngoài.
"""
import json
import os
import sqlite3
import sys
import tempfile
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import db as dbmod          # noqa: E402
import engine               # noqa: E402

FAILS = []
PASSES = 0


def ok(cond, name, extra=None):
    """Ghi nhận một phép kiểm thử. `extra` chỉ dùng để in khi thất bại."""
    global PASSES
    if cond:
        PASSES += 1
    else:
        FAILS.append(name + (("  -> " + str(extra)) if extra is not None else ""))
        if extra is not None:
            print("  x %s -> %s" % (name, extra))
        else:
            print("  x %s" % name)


def section(title):
    print("\n" + "─" * 62)
    print(title)


# ══════════════════════════════════════════════════════════════
section("1. Chuẩn hoá danh sách nhập")

r = engine.normalize_list("An\nBình\n\nAn\nChi\n  \n")
ok(r["valid"] == ["An", "Bình", "Chi"] and r["duplicates"] == ["An"],
   "normalize_list bỏ trùng + bỏ trống (phân biệt hoa thường)", r)
r = engine.normalize_list("An\nBình\n\nan\nChi")
ok(r["valid"] == ["An", "Bình", "an", "Chi"],
   "normalize_list giữ An/an khi phân biệt hoa thường", r)
r = engine.normalize_list("An\nAN\nan", case_insensitive=True)
ok(r["valid"] == ["An"] and len(r["duplicates"]) == 2, "normalize_list case_insensitive", r)
r = engine.normalize_list("a\r\nb\rc")
ok(r["valid"] == ["a", "b", "c"], "normalize_list xử lý CRLF/CR", r)
r = engine.normalize_list("\ufeffMột\nHai")
ok(r["valid"] == ["Một", "Hai"], "normalize_list bỏ BOM", r)

# ── khách ──
r = engine.parse_clients("khach1, 0901234567\nkhach2\t0912 345 678\nkhach3;0987.654.321")
ok(len(r["clients"]) == 3, "parse_clients đọc 3 dòng", r)
ok(r["clients"][0]["user"] == "khach1", "parse_clients tách username khỏi SĐT", r["clients"][0])
ok(r["clients"][0]["phone"] == "0901234567", "parse_clients chuẩn hoá SĐT dấu phẩy",
   r["clients"][0])
ok(r["clients"][1]["phone"] == "0912345678", "parse_clients chuẩn hoá SĐT tab",
   r["clients"][1])
ok(r["clients"][2]["phone"] == "0987654321", "parse_clients chuẩn hoá SĐT chấm phẩy",
   r["clients"][2])
r = engine.parse_clients("user_a, user_b")   # dòng sau KHÔNG phải SĐT
ok(r["clients"][0]["user"] == "user_a", "parse_clients cột 2 không phải SĐT → giữ username",
   r["clients"][0])
r = engine.parse_clients("A\n\nB\nA")
ok([c["user"] for c in r["clients"]] == ["A", "B"] and r["duplicates"] == ["A"],
   "parse_clients bỏ trùng username", r)

# ══════════════════════════════════════════════════════════════
section("2. Che dữ liệu (bắt buộc trên Display)")

CASES = {
    "customer12345": "cus*******345",
    "abcdefghij": "abc****hij",
    "admin123": "adm**123",
    "abc": "***",
    "ab": "**",
    "a": "*",
    "": "***",
    "abcd": "a**d",
}
for src, want in CASES.items():
    got = engine.mask_user(src)
    ok(got == want, "mask_user(%r) = %r" % (src, want), got)

ok(engine.mask_phone("0901234567") == "090*****67", "mask_phone 0901234567",
   engine.mask_phone("0901234567"))
ok(engine.mask_phone("") == "", "mask_phone rỗng")
ok(engine.mask_phone("12345") == "12**5", "mask_phone ngắn", engine.mask_phone("12345"))
ok(engine.mask_phone("123") == "***", "mask_phone rất ngắn", engine.mask_phone("123"))
# không lộ dữ liệu gốc
for src in ("customer12345", "abcdefghij", "admin123"):
    m = engine.mask_user(src)
    ok(src not in m and m != src, "mask_user không trả lại nguyên chuỗi %r" % src, m)

# ══════════════════════════════════════════════════════════════
section("3. Cấu hình")

s = engine.default_settings()
ok(s["maskAlways"] is True, "default maskAlways = True")
ok(s["spinDuration"] == 6000 and s["revealMs"] == 3000, "default thời lượng")
# mặc định MỚI: quay hết danh sách khách là dừng (không nạp lại kho)
ok(s["refillWarehouse"] is False, "default refillWarehouse = False (hết danh sách là dừng)")
ok(s["maxCycles"] == 1, "default maxCycles = 1", s["maxCycles"])
m = engine.merge_settings(s, {"spinDuration": 4321})
ok(m["spinDuration"] in engine.SPIN_DURATIONS, "spinDuration snap về lựa chọn hợp lệ",
   m["spinDuration"])
m = engine.merge_settings(s, {"revealMs": 9999})
ok(m["revealMs"] in engine.REVEAL_OPTIONS, "revealMs snap", m["revealMs"])
m = engine.merge_settings(s, {"volume": 5})
ok(m["volume"] == 1.0, "volume clamp ≤1", m["volume"])
m = engine.merge_settings(s, {"volume": -3})
ok(m["volume"] == 0.0, "volume clamp ≥0", m["volume"])
m = engine.merge_settings(s, {"turns": 99})
ok(m["turns"] == 12, "turns clamp 12", m["turns"])
m = engine.merge_settings(s, {"maskAlways": False})
ok(m["maskAlways"] is True, "maskAlways không thể tắt")
m = engine.merge_settings(s, {"bogus": 1})
ok("bogus" not in m, "merge_settings bỏ khoá lạ")
m = engine.merge_settings(s, {"spinDuration": "abc"})
ok(m["spinDuration"] == 6000, "spinDuration không phải số → giữ nguyên", m["spinDuration"])

# ══════════════════════════════════════════════════════════════
section("4. Vòng quay: 10 NV × 47 khách (không chia hết)")

staff_names = ["NV%02d" % i for i in range(1, 11)]
clients = [{"id": engine.uid("cl"), "user": "khach%03d" % i, "phone": "090%07d" % i}
           for i in range(1, 48)]
st = engine.create_session(staff_names, clients)
ok(st["status"] == "ready", "create_session status ready", st["status"])
ok(len(st["staff"]) == 10 and len(st["queue"]) == 47, "đếm staff/queue")
ok(st["round"] == 1 and st["seq"] == 0, "vòng đầu = 1, seq = 0")

events = []
guard = 0
while st["queue"] and guard < 500:
    guard += 1
    out = engine.spin_now(st)
    if not out["plan"]:
        break
    events.append(out["event"])
    ok(len(st["queue"]) + len(st["history"]) == 47, "bảo toàn số khách (mỗi lượt)", guard) \
        if guard <= 3 else None

ok(len(st["history"]) == 47, "phân đủ 47 khách", len(st["history"]))
ok(not st["queue"], "hàng chờ rỗng khi xong")
errs = engine.validate(st)
ok(errs == [], "validate() không lỗi sau 47 lượt", errs)

users = [h["user"] for h in st["history"]]
ok(len(set(users)) == 47, "không khách nào bị phân 2 lần")
seqs = [h["seq"] for h in st["history"]]
ok(seqs == list(range(1, 48)), "STT tăng liên tục 1..47")

# không nhân viên nào nhận 2 khách trong cùng một vòng
per_round = {}
for h in st["history"]:
    k = (h["round"], h["staffId"])
    per_round[k] = per_round.get(k, 0) + 1
ok(all(v == 1 for v in per_round.values()), "mỗi NV tối đa 1 khách / vòng", per_round)

totals = [x["total"] for x in st["staff"]]
ok(max(totals) - min(totals) <= 1, "chênh lệch tổng ≤ 1", totals)
ok(sum(totals) == 47, "tổng các NV = số khách", sum(totals))

rounds = sorted({h["round"] for h in st["history"]})
ok(rounds == list(range(1, max(rounds) + 1)), "số vòng liên tục", rounds)
# 47 khách / 10 NV → vòng 1..4 đầy 10, vòng 5 có 7
rc = st["roundCounts"]
ok(rc.get("1") == 10 and rc.get("5") == 7, "phân bổ vòng đúng", rc)
ok(st["status"] == "done", "status = done khi hết khách", st["status"])

sm = engine.summary(st)
ok(sm["totalClients"] == 47 and sm["rounds"] == 5 and sm["staffCount"] == 10,
   "summary đúng", sm)
ok(sm["byStaff"][0]["total"] == 5, "byStaff sắp xếp giảm dần", sm["byStaff"][:2])

# ══════════════════════════════════════════════════════════════
section("5. Vòng quay: 3 NV × 3 khách (chia hết)")

st3 = engine.create_session(["A", "B", "C"],
                            [{"id": engine.uid("cl"), "user": "u%d" % i, "phone": ""}
                             for i in range(3)])
for _ in range(3):
    engine.spin_now(st3)
ok(len(st3["history"]) == 3, "phân đủ 3 khách")
ok(st3["round"] == 1, "không mở vòng thừa khi vừa đủ", st3["round"])
ok(engine.validate(st3) == [], "validate 3×3", engine.validate(st3))

# ══════════════════════════════════════════════════════════════
section("6. Vòng quay: 1 NV × 5 khách")

st1 = engine.create_session(["Solo"],
                            [{"id": engine.uid("cl"), "user": "s%d" % i, "phone": ""}
                             for i in range(5)])
for _ in range(5):
    engine.spin_now(st1)
ok(len(st1["history"]) == 5, "1 NV nhận đủ 5 khách")
ok(st1["staff"][0]["total"] == 5, "tổng NV = 5")
ok(st1["round"] == 5, "mỗi lượt một vòng khi chỉ có 1 NV", st1["round"])
ok(engine.validate(st1) == [], "validate 1 NV", engine.validate(st1))

# ══════════════════════════════════════════════════════════════
section("7. commit_spin chống trùng")

stx = engine.create_session(["A", "B"], [{"id": engine.uid("cl"), "user": "z1", "phone": ""},
                                        {"id": engine.uid("cl"), "user": "z2", "phone": ""}])
p = engine.plan_spin(stx)
ok(p is not None, "plan_spin tạo được kế hoạch")
engine.commit_spin(stx, p)
again = engine.commit_spin(stx, p)      # khách đã bị lấy
ok(again["type"] == "rejected", "commit_spin lần 2 bị từ chối", again)
ok(again.get("reason") == "client-taken", "lý do client-taken", again.get("reason"))
ok(len(stx["history"]) == 1, "không ghi thêm bản ghi khi bị từ chối")
ok(engine.commit_spin(stx, None)["reason"] == "no-plan", "commit_spin(None)")

# ══════════════════════════════════════════════════════════════
section("8. Hình học kim ↔ lát")

for size in (1, 2, 3, 7, 10, 20, 50, 100):
    bad = []
    cur = 0.0
    for idx in range(size):
        tgt = engine.target_angle(idx, size, cur, 7, 0.0)
        got = engine.pointer_index(tgt, size)
        if got != idx:
            bad.append((idx, got))
        cur = tgt
    ok(not bad, "kim dừng đúng lát với %d lát" % size, bad[:5])

# có jitter vẫn đúng lát
bad = []
cur = 0.0
for idx in range(20):
    for jit in (-1.0, -0.6, 0.0, 0.6, 1.0):
        tgt = engine.target_angle(idx, 20, cur, 5, jit)
        if engine.pointer_index(tgt, 20) != idx:
            bad.append((idx, jit))
        cur = tgt
ok(not bad, "kim đúng lát khi có jitter ±1", bad[:5])

t1 = engine.target_angle(3, 10, 0.0, 7, 0.0)
ok(t1 > 7 * engine.TAU - engine.TAU, "target_angle quay đủ số vòng tối thiểu", t1)

# ══════════════════════════════════════════════════════════════
section("9. Dữ liệu công khai không lộ khách")

stp = engine.create_session(["X", "Y"],
                            [{"id": engine.uid("cl"), "user": "nguyenvanan",
                              "phone": "0901234567"}])
engine.spin_now(stp)
pub = engine.public_state(stp)
blob = json.dumps(pub, ensure_ascii=False)
ok("nguyenvanan" not in blob, "public_state KHÔNG chứa username gốc")
ok("0901234567" not in blob, "public_state KHÔNG chứa SĐT gốc")
ok(engine.mask_user("nguyenvanan") in blob, "public_state chứa username đã che")
ok("phone" not in (pub["queue"] if "queue" in pub else {}), "public_state không có queue")
ok("nguyenvanan" in json.dumps(engine.admin_state(stp), ensure_ascii=False),
   "admin_state CÓ dữ liệu gốc (có xác thực)")
asum = engine.active_spin_public({"activeSpin": {
    "spinId": "sp1", "startAt": 1, "duration": 6000, "round": 1,
    "wheelIds": ["a"], "wheelNames": ["A"], "index": 0,
    "fromRotation": 0.0, "targetRotation": 1.0,
    "user": "nguyenvanan", "phone": "0901234567"}})
ok(asum["user"] == engine.mask_user("nguyenvanan"), "active_spin_public che username")
ok(asum["phone"] == engine.mask_phone("0901234567"), "active_spin_public che SĐT")

# ══════════════════════════════════════════════════════════════
section("10. CSV")

csv_txt = engine.to_csv(stp)
ok("nguyenvanan" in csv_txt, "to_csv (Admin) chứa dữ liệu gốc")
ok(csv_txt.startswith("\ufeff"), "to_csv có BOM UTF-8")
ok(engine.csv_cell("=cmd") == '"\'=cmd"', "csv_cell chống injection công thức",
   engine.csv_cell("=cmd"))
ok(engine.csv_cell('a"b') == '"a""b"', "csv_cell escape nháy kép", engine.csv_cell('a"b'))

# ══════════════════════════════════════════════════════════════
section("11. SQLite: ràng buộc UNIQUE ở tầng DB")

tmpdir = tempfile.mkdtemp(prefix="vqtest_")
dbpath = os.path.join(tmpdir, "t.db")
db = dbmod.Db(dbpath)
try:
    sid = "se_test"
    at = engine.now_ms()
    clients = [{"id": "c1", "user": "khach1", "phone": "0901"},
               {"id": "c2", "user": "khach2", "phone": "0902"}]
    dbmod.create_session(db, sid, "PD-00001",
                         [{"id": "s1", "name": "NV1"}, {"id": "s2", "name": "NV2"}],
                         clients, json.dumps(engine.default_settings()), "{}", at)
    dbmod.record_assignment(db, sid, "sp1", 1, 1, "c1", "s1", "khach1", "0901", at)

    # 1) cùng client lần 2
    try:
        dbmod.record_assignment(db, sid, "sp2", 1, 2, "c1", "s2", "khach1", "0901", at)
        ok(False, "DB chặn phân trùng client")
    except sqlite3.IntegrityError:
        ok(True, "DB chặn phân trùng client")

    # 2) cùng staff trong cùng vòng
    try:
        dbmod.record_assignment(db, sid, "sp3", 1, 2, "c2", "s1", "khach2", "0902", at)
        ok(False, "DB chặn NV nhận 2 khách trong vòng")
    except sqlite3.IntegrityError:
        ok(True, "DB chặn NV nhận 2 khách trong vòng")

    # 3) cùng username ở PHIÊN khác → KHÔNG chặn (kho theo phiên, không toàn cục)
    dbmod.create_session(db, "se_2", "PD-00002",
                         [{"id": "s3", "name": "NV3"}],
                         [{"id": "c3", "user": "khach1", "phone": ""}],
                         "{}", "{}", at + 1)
    try:
        dbmod.record_assignment(db, "se_2", "sp4", 1, 1, "c3", "s3", "khach1", "", at)
        ok(True, "DB cho phép username trùng ở phiên khác (kho theo phiên)")
    except sqlite3.IntegrityError:
        ok(False, "DB cho phép username trùng ở phiên khác (kho theo phiên)")

    # 3b) cùng client + cùng phiên nhưng ĐỢT KHÁC → được phép (nạp lại kho)
    dbmod.advance_cycle(db, sid, 2, 1)
    try:
        dbmod.record_assignment(db, sid, "sp5", 1, 2, "c1", "s2", "khach1", "0901", at,
                                cycle_no=2)
        ok(True, "DB cho phép cùng client ở đợt mới (nạp lại kho từ đầu)")
    except sqlite3.IntegrityError:
        ok(False, "DB cho phép cùng client ở đợt mới (nạp lại kho từ đầu)")

    # 3c) cùng staff + cùng vòng + CÙNG ĐỢT → chặn
    try:
        dbmod.record_assignment(db, sid, "sp6", 1, 3, "c2", "s2", "khach2", "0902", at,
                                cycle_no=2)
        ok(False, "DB chặn NV nhận 2 khách trong vòng cùng đợt")
    except sqlite3.IntegrityError:
        ok(True, "DB chặn NV nhận 2 khách trong vòng cùng đợt")
    dbmod.advance_cycle(db, sid, 1, 1)  # về đợt 1 như ban đầu
    # dọn dữ liệu của 3b/3c để các test sau vẫn thấy trạng thái ban đầu
    db._x("DELETE FROM assignments WHERE spin_id IN ('sp5','sp6')")
    db._x("DELETE FROM assigned_users WHERE cycle_no=2")
    db._x("UPDATE clients SET status='assigned' WHERE id='c1'")

    # 4) trùng spin_id
    try:
        dbmod.record_assignment(db, sid, "sp1", 2, 2, "c2", "s2", "khach2", "0902", at)
        ok(False, "DB chặn spin_id trùng")
    except sqlite3.IntegrityError:
        ok(True, "DB chặn spin_id trùng")

    # 5) load_state khôi phục đúng
    stt = dbmod.load_state(db, sid)
    ok(len(stt["history"]) == 1 and stt["queue"][0]["user"] == "khach2",
       "load_state khôi phục history + queue", stt["history"])
    ok(stt["pool"] == ["s2"], "load_state loại NV đã nhận khỏi vòng", stt["pool"])
    ok(stt["staff"][0]["total"] == 1, "load_state tính tổng NV", stt["staff"])

    # 6) history_query / count
    rows = dbmod.history_query(db, session_id=sid)
    ok(len(rows) == 1 and rows[0]["username"] == "khach1", "history_query theo phiên", rows)
    ok(rows[0]["staff_name"] == "NV1" and rows[0]["session_code"] == "PD-00001",
       "history_query join staff + session_code", rows[0])
    ok(dbmod.history_count(db, session_id=sid) == 1, "history_count")
    ok(dbmod.history_count(db, q="khach") == 2, "history_count theo q")
    ok(dbmod.history_count(db, q="khongco") == 0, "history_count q không khớp")
    ok(dbmod.history_count(db, staff_id="s2") == 0, "history_count theo staff")

    # 7) find_client — tra toàn bộ lịch sử, không phân biệt hoa thường
    fc = dbmod.find_client(db, "KHACH1")
    ok(len(fc) == 2 and any(x["staff_id"] == "s1" and x["session_id"] == sid for x in fc),
       "find_client không phân biệt hoa thường", fc)
    ok(dbmod.find_client(db, "moi") == [], "find_client trả rỗng khi chưa phân")

    # 8) session_list
    lst = dbmod.session_list(db)
    ok(len(lst) == 2, "session_list trả 2 phiên", len(lst))
    ok(lst[0]["assigned"] == 1 and lst[1]["assigned"] == 1,
       "session_list đếm assigned", [(x["code"], x["assigned"]) for x in lst])

    # 9) stats_by_staff
    sbs = dbmod.stats_by_staff(db, sid)
    ok(len(sbs) == 2 and sbs[0]["name"] == "NV1" and sbs[0]["total"] == 1,
       "stats_by_staff", sbs)

    # 10) export_session_rows
    ex = dbmod.export_session_rows(db, sid)
    ok(len(ex) == 1 and ex[0]["username"] == "khach1", "export_session_rows", ex)

    # 11) meta
    dbmod.set_meta(db, sid, {"rotation": 3.14})
    ok(abs(dbmod.get_meta(db, sid)["rotation"] - 3.14) < 1e-9, "set_meta/get_meta")

    # 12) xoá phiên không đụng phiên khác
    dbmod.delete_session(db, sid)
    ok(dbmod.load_state(db, sid) is None, "delete_session xoá phiên")
    ok(dbmod.load_state(db, "se_2") is not None, "delete_session giữ phiên khác")
    ok(all(x["session_id"] == "se_2" for x in dbmod.find_client(db, "khach1")),
       "delete_session dọn assigned_users của phiên bị xoá", dbmod.find_client(db, "khach1"))
finally:
    db.close()

# ══════════════════════════════════════════════════════════════
section("12. Tích hợp App: chốt kết quả trước animation")

import server  # noqa: E402

app = None
try:
    server.DB_PATH = Path(tmpdir) / "app.db"
    server.TOKEN_FILE = Path(tmpdir) / ".tok"
    app = server.App()

    # rút ngắn thời gian chờ để test nhanh
    app._wait = lambda *a, **k: None
    _orig_sleep = server.time.sleep
    server.time.sleep = lambda *a, **k: None

    res = app.create_session(["A", "B", "C"],
                             [{"id": engine.uid("cl"), "user": "kh%02d" % i,
                               "phone": "09000000%02d" % i} for i in range(7)],
                             {"spinDuration": 3000, "revealMs": 2000, "roundPause": 0,
                              "autoDelay": 0, "refillWarehouse": False})
    ok(res["ok"], "App.create_session thành công", res)
    ok(res["code"].startswith("PD-"), "mã phiên dạng PD-xxxxx", res.get("code"))

    # đăng ký nhận sự kiện
    q = app.bus.subscribe()
    seen = []
    import queue as _queue

    def drain():
        while True:
            try:
                seen.append(q.get_nowait()["event"])
            except _queue.Empty:
                return

    for _ in range(7):
        before = len(app.state()["history"])
        ok(app.spin_once(), "spin_once trả True")
        after = len(app.state()["history"])
        ok(after == before + 1, "mỗi lượt ghi đúng 1 bản ghi")
        ok(not app.spinning, "cờ spinning được nhả sau lượt quay")

    drain()
    for ev in ("SPIN_START", "SPIN_FINISH", "WINNER_REVEAL", "CELEBRATION",
               "EMPLOYEE_REMOVE"):
        ok(ev in seen, "có sự kiện %s" % ev, seen)

    st = app.state()
    ok(len(st["history"]) == 7, "phân đủ 7 khách qua App")
    # App đọc state từ DB → status dùng từ vựng của DB ("completed")
    ok(st["status"] in ("done", "completed"), "phiên hoàn tất", st["status"])
    ok(engine.validate(st) == [], "validate sau khi chạy App", engine.validate(st))

    pub = engine.public_state(st)
    blob = json.dumps(pub, ensure_ascii=False)
    ok("kh00" not in blob and "090000000" not in blob,
       "public_state qua App không lộ dữ liệu gốc")

    # tắt refillWarehouse → hết khách thì tổng kết, không quay thêm
    ok(app.spin_once() is False, "spin_once trả False khi hết khách + tắt nạp kho")

    # ══ MÔ HÌNH KHO: hết khách → tự mở ĐỢT mới, nạp lại từ đầu ══
    # (mặc định mới là dừng sau 1 đợt; muốn test nhánh nạp kho phải
    #  bật refillWarehouse + maxCycles = 0)
    seen.clear()
    res2 = app.create_session(["A", "B"],
                              [{"id": engine.uid("cl"), "user": "kho%02d" % i,
                                "phone": ""} for i in range(3)],
                              {"spinDuration": 3000, "revealMs": 2000, "roundPause": 0,
                               "cyclePause": 0, "autoDelay": 0,
                               "refillWarehouse": True, "maxCycles": 0},
                              force=True)
    ok(res2["ok"], "tạo phiên thứ hai (mô hình kho)", res2)
    ok(dbmod.warehouse_count(app.db) == 10,
       "khách của mọi phiên đều được ghi vào KHO", dbmod.warehouse_count(app.db))

    st0 = app.state()
    codes = [s["station"] for s in st0["staff"]]
    ok(codes == ["s1c8885", "s1c8886"], "mã đài tự gắn từ s1c8885", codes)

    for i in range(3):
        ok(app.spin_once(), "quay đợt 1 (mô hình kho)")
        if i == 1:
            mid = app.state()
            ok(mid["roundCounts"].get("1") == 2,
               "roundCounts đếm đúng số khách của vòng 1",
               mid and mid.get("roundCounts"))
    st2 = app.state()
    ok(st2["cycle"] == 2, "hết khách → tự mở ĐỢT 2", st2.get("cycle"))
    ok(len(st2["queue"]) == 3, "đợt 2 nạp lại đủ 3 khách từ kho", len(st2["queue"]))
    ok(st2["round"] == 1, "đợt 2 bắt đầu lại từ vòng 1", st2.get("round"))
    ok(len(st2["pool"]) == 2, "đợt 2 có lại đủ nhân viên trên vòng", st2["pool"])
    ok(st2["status"] == "ready", "đợt 2 sẵn sàng quay", st2["status"])
    drain()
    ok("CYCLE_COMPLETE" in seen, "có sự kiện CYCLE_COMPLETE", seen)
    ok("CYCLE_START" in seen, "có sự kiện CYCLE_START", seen)

    s1 = engine.summary(st2, 1)
    ok(s1["totalClients"] == 3 and len(s1["copy"]) == 3,
       "summary đợt 1 đủ 3 khách + 3 dòng copy", s1 and s1.get("totalClients"))
    ok(all(" chuyển " in x for x in s1["copy"]), "dòng copy dạng 'user chuyển mã đài'",
       s1["copy"])
    ok(s1["copy"][0].endswith(st0["staff"][0]["station"]) or
       s1["copy"][0].endswith(st0["staff"][1]["station"]),
       "copy dùng đúng mã đài của nhân viên", s1["copy"])
    ok(engine.summary(st2, 2)["totalClients"] == 0,
       "đợt 2 chưa quay nên summary rỗng", engine.summary(st2, 2))

    # cùng khách quay lại được ở đợt sau (kho nạp từ đầu)
    for _ in range(3):
        ok(app.spin_once(), "quay đợt 2 với cùng khách (nạp lại kho)")
    st3 = app.state()
    ok(st3["cycle"] == 3 and len(st3["history"]) == 6,
       "cùng khách quay lại được ở đợt 3", (st3.get("cycle"), len(st3["history"])))
    ok(engine.validate(st3) == [], "validate sau 2 đợt", engine.validate(st3))
    ok(st2["roundCounts"] == {},
       "roundCounts chỉ đếm trong đợt hiện tại (đợt 2 chưa quay)", st2["roundCounts"])
    ok(engine.summary(st2, 1)["rounds"] == 2,
       "đợt 1 chạy 2 vòng (3 khách / 2 NV)", engine.summary(st2, 1)["rounds"])

    # cần xác nhận khi phiên trước đã có lịch sử
    need = app.create_session(["A"], [{"id": "y", "user": "moi", "phone": ""}], {})
    ok(not need["ok"] and need.get("error") == "needs-confirm",
       "yêu cầu xác nhận khi thay phiên đã có dữ liệu", need)

    # tạo phiên mới với username trùng lịch sử → KHÔNG còn chặn
    dup = app.create_session(["A"], [{"id": "x", "user": "kh00", "phone": ""}], {},
                             force=True)
    ok(dup["ok"], "App cho phép username trùng phiên trước (kho theo phiên)", dup)
    ok(dbmod.warehouse_count(app.db) == 10,
       "username đã có trong kho không bị thêm trùng", dbmod.warehouse_count(app.db))

    # cập nhật settings
    r = app.update_settings({"spinDuration": 8000, "maskAlways": False})
    ok(r["ok"] and r["settings"]["spinDuration"] == 8000, "update_settings áp dụng", r)
    ok(r["settings"]["maskAlways"] is True, "update_settings ép maskAlways = True")

    # reset
    ok(app.reset()["ok"], "reset thành công")
    ok(app.state() is None, "sau reset không còn phiên")
    ok(dbmod.warehouse_count(app.db) == 10,
       "reset phiên KHÔNG xoá KHO khách hàng", dbmod.warehouse_count(app.db))

    # thêm/bớt giữa chừng
    ok(app.create_session(["X"], [{"id": "z1", "user": "z1", "phone": ""}], {})["ok"],
       "tạo phiên thứ tư")
    ok(app.staff_add([{"name": "Minzi"}])["ok"], "staff_add thủ công")
    stx = app.state()
    minzi = next((s for s in stx["staff"] if s["name"] == "Minzi"), None)
    ok(minzi is not None and minzi["station"].startswith("s1c"),
       "nhân viên thêm tay được cấp mã đài", minzi)
    ok(app.staff_remove(names=["Minzi"])["removed"] == 1, "staff_remove theo tên")
    ok(app.clients_add([{"id": "z2", "user": "z2", "phone": ""}])["ok"],
       "clients_add thêm khách giữa chừng")
    ok(dbmod.warehouse_count(app.db) == 12, "khách thêm giữa chừng cũng vào KHO",
       dbmod.warehouse_count(app.db))
    ok(app.clients_remove(usernames=["z2"])["removed"] == 1, "clients_remove khách chờ")

    server.time.sleep = _orig_sleep
finally:
    try:
        if app:
            app.db.close()
    except Exception:
        pass

# ══════════════════════════════════════════════════════════════
section("13. Kho khách hàng & mã đài")

db2 = dbmod.Db(os.path.join(tmpdir, "wh.db"))
try:
    at2 = engine.now_ms()
    r1 = dbmod.warehouse_add(db2, [{"id": "w1", "user": "hoang0093", "phone": "0909"},
                                   {"id": "w2", "user": "Lan", "phone": ""}], at2)
    ok(r1["added"] == 2 and r1["total"] == 2, "warehouse_add thêm mới", r1)
    r2 = dbmod.warehouse_add(db2, [{"id": "w3", "user": "HOANG0093", "phone": ""}], at2)
    ok(r2["added"] == 0 and r2["skipped"] == ["HOANG0093"],
       "warehouse_add bỏ qua trùng (không phân biệt hoa thường)", r2)
    ok(dbmod.warehouse_count(db2) == 2, "warehouse_count", dbmod.warehouse_count(db2))
    ok(dbmod.warehouse_count(db2, q="hoang") == 1, "warehouse_count lọc theo q")
    ok([r["username"] for r in dbmod.warehouse_list(db2)] == ["hoang0093", "Lan"],
       "warehouse_list giữ thứ tự nhập", dbmod.warehouse_list(db2))
    snap = dbmod.warehouse_snapshot(db2)
    ok(len(snap) == 2 and snap[0]["user"] == "hoang0093" and snap[0]["id"].startswith("cl"),
       "warehouse_snapshot sinh id mới cho đợt", snap)
    rm = dbmod.warehouse_remove(db2, usernames=["LAN"])
    ok(rm["removed"] == 1 and rm["total"] == 1, "warehouse_remove theo username", rm)
    ok(dbmod.warehouse_clear(db2)["total"] == 0, "warehouse_clear")
    ok(dbmod.warehouse_count(db2) == 0, "kho rỗng sau clear")

    # mã đài: tự cấp, bỏ qua mã đã dùng, chuẩn hoá chữ thường
    taken = []
    got = []
    for _ in range(3):
        c = engine.next_station_code(taken)
        got.append(c)
        taken.append(c)
    ok(got == ["s1c8885", "s1c8886", "s1c8887"], "next_station_code tuần tự", got)
    ok(engine.next_station_code({"s1c8885", "s1c8886"}) == "s1c8887",
       "next_station_code bỏ qua mã đã dùng")
    ok(engine.norm_station("S1C8898") == "s1c8898", "norm_station về chữ thường",
       engine.norm_station("S1C8898"))
    ok(engine.norm_station("") == "", "norm_station rỗng")
    ok(engine.norm_station("abc") == "abc", "norm_station giữ mã ngoài mẫu")
    p = engine.parse_staff_line("Ryder\ts1c8885")
    ok(p == ("Ryder", "s1c8885"), "parse_staff_line tách tên + mã đài", p)
    ok(engine.parse_staff_line("Katty") == ("Katty", ""),
       "parse_staff_line không mã đài → để trống")

    # danh sách 15 nhân viên của cửa hàng → ĐÚNG bảng mã đài chuẩn
    roster = ["Ryder", "Katty", "Ronny", "Minzi", "Anthony", "Rey", "Jax",
              "Xeng", "Ria", "Hari", "ZIGA", "LEENG", "XIAN", "William", "Keisha"]
    canon = ["s1c8885", "s1c8886", "s1c8887", "s1c8888", "s1c8889",
             "s1c8890", "s1c8891", "s1c8892", "s1c8893", "s1c8894",
             "s1c8898", "s1c8901", "s1c8902", "s1c8903", "s1c8904"]
    st15 = engine.create_session(roster, [{"id": "c1", "user": "u1", "phone": ""}])
    ok([s["station"] for s in st15["staff"]] == canon,
       "15 nhân viên nhận đúng bảng mã đài chuẩn",
       [s["station"] for s in st15["staff"]])
    ok(engine.station_for("ANTHONY") == "s1c8889", "station_for không phân biệt hoa thường")
    ok(engine.station_for("REY") == "s1c8890", "station_for REY")
    ok(engine.station_for("NgườiLạ") == "", "station_for tên lạ → rỗng")
    ok(engine.pick_station("Ryder", ["s1c8885"]) == "", "pick_station bỏ mã đã dùng")
    st_mix = engine.create_session(["Ryder", "NgườiLạ"],
                                   [{"id": "c1", "user": "u1", "phone": ""}])
    ok(st_mix["staff"][0]["station"] == "s1c8885", "tên chuẩn dùng bảng mã")
    ok(st_mix["staff"][1]["station"].startswith("s1c") and
       st_mix["staff"][1]["station"] != "s1c8885",
       "tên lạ tự cấp mã không trùng", st_mix["staff"][1]["station"])
    # xáo trộn vòng quay: thứ tự lát đổi mỗi lượt
    same_order = 0
    for _ in range(300):
        st_sh = engine.create_session(["NV%d" % i for i in range(8)],
                                      [{"id": "c1", "user": "u1", "phone": ""}])
        p = engine.plan_spin(st_sh)
        if p["wheelIds"] == st_sh["pool"]:
            same_order += 1
    ok(same_order < 10, "thứ tự lát vòng quay được xáo trộn mỗi lượt", same_order)
finally:
    db2.close()

# ══════════════════════════════════════════════════════════════
print("\n" + "=" * 62)
if FAILS:
    print(" THẤT BẠI: %d / %d" % (len(FAILS), len(FAILS) + PASSES))
    for f in FAILS:
        print("   •", f)
    sys.exit(1)
print(" TẤT CẢ %d KIỂM THỬ ĐỀU ĐẠT" % PASSES)
print("=" * 62)
