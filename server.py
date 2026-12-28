#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
server.py — Vòng quay phân khách · V3 Premium
Máy chủ local (127.0.0.1:8080) — nguồn điều khiển duy nhất.

Kiến trúc
  • SQLite là nguồn chân lý cho dữ liệu (db.py).
  • engine.py quyết định ngẫu nhiên & hình học vòng quay.
  • SSE (/api/public/events) đẩy sự kiện realtime tới Trang trình chiếu.
  • /api/public/*  → dữ liệu ĐÃ CHE (display không bao giờ thấy dữ liệu gốc).
  • /api/admin/*   → yêu cầu token (xác thực).
  • Kết quả được CHỐT vào DB trước khi phát animation → reload/restart
    không thể sinh lượt trùng.
"""
import json
import mimetypes
import os
import queue
import secrets
import signal
import sys
import threading
import time
from datetime import datetime
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlparse, parse_qs

import db as dbmod
import engine

ROOT = Path(__file__).resolve().parent
DATA_DIR = Path(os.environ.get("VQ_DATA_DIR") or (ROOT / "data")).resolve()
DB_PATH = DATA_DIR / "vong-quay.db"
TOKEN_FILE = DATA_DIR / ".admin-token"
# VQ_PORT (local) → PORT (Render/Heroku/Railway tự gán) → 8080
PORT = int(os.environ.get("VQ_PORT") or os.environ.get("PORT") or "8080")
# 0.0.0.0 = nghe trên MỌI giao diện mạng → điện thoại/tablet cùng Wi‑Fi
# truy cập được bằng http://<IP-LAN>:8080/. Đặt VQ_HOST=127.0.0.1 nếu chỉ
# muốn dùng nội bộ trên máy này.
HOST = os.environ.get("VQ_HOST", "0.0.0.0")


def lan_ips():
    """Danh sách IPv4 LAN của máy này (để in link cho điện thoại)."""
    import socket
    out = []
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            # không thực sự gửi gói tin — chỉ để hệ điều hành chọn route
            s.connect(("8.8.8.8", 80))
            ip = s.getsockname()[0]
            if ip and not ip.startswith("127."):
                out.append(ip)
        finally:
            s.close()
    except Exception:
        pass
    try:
        name = socket.gethostname()
        for info in socket.getaddrinfo(name, None, socket.AF_INET):
            ip = str(info[4][0])
            if ip and not ip.startswith("127.") and ip not in out:
                out.append(ip)
    except Exception:
        pass
    return out

START_AT = time.time()

EVENTS = ("SPIN_START", "SPIN_RUNNING", "SPIN_FINISH", "WINNER_REVEAL", "CELEBRATION",
          "EMPLOYEE_REMOVE", "ROUND_COMPLETE", "ROUND_START", "SESSION_COMPLETE",
          "CYCLE_COMPLETE", "CYCLE_START", "STAFF_CHANGED", "QUEUE_CHANGED",
          "STATE", "SETTINGS")


def now_ms():
    return int(time.time() * 1000)


# ══════════════════════════════════════════════════════════════
#  SSE broadcaster
# ══════════════════════════════════════════════════════════════
class Broadcaster:
    def __init__(self):
        self.lock = threading.Lock()
        self.subs = []

    def subscribe(self):
        q = queue.Queue(maxsize=400)
        with self.lock:
            self.subs.append(q)
        return q

    def unsubscribe(self, q):
        with self.lock:
            if q in self.subs:
                self.subs.remove(q)

    def publish(self, kind, payload):
        msg = {"event": kind, "data": payload, "ts": now_ms()}
        with self.lock:
            for q in list(self.subs):
                try:
                    q.put_nowait(msg)
                except queue.Full:
                    try:
                        q.get_nowait()
                        q.put_nowait(msg)
                    except Exception:
                        pass

    def count(self):
        with self.lock:
            return len(self.subs)


# ══════════════════════════════════════════════════════════════
#  Application
# ══════════════════════════════════════════════════════════════
class App:
    def __init__(self):
        DB_PATH.parent.mkdir(parents=True, exist_ok=True)
        self.db = dbmod.Db(str(DB_PATH))
        self.bus = Broadcaster()
        self.lock = threading.RLock()
        self.spinning = False
        self.auto = False
        self.paused = False
        self._auto_thread = None
        self._rot = {}          # session_id → rotation (radian)
        self.active = None      # activeSpin (chỉ trong RAM + meta)
        self.token = self._load_token()
        self.session_id = None
        self._bootstrap()

    # ── token ──
    def _load_token(self):
        # Trên PaaS (Render/Railway/…) filesystem có thể read-only → cho phép
        # đặt token cố định qua biến môi trường VQ_ADMIN_TOKEN.
        env_tok = os.environ.get("VQ_ADMIN_TOKEN", "").strip()
        if len(env_tok) >= 16:
            return env_tok
        if TOKEN_FILE.exists():
            t = TOKEN_FILE.read_text().strip()
            if len(t) >= 16:
                return t
        t = secrets.token_urlsafe(18)
        try:
            TOKEN_FILE.write_text(t)
            try:
                os.chmod(TOKEN_FILE, 0o600)
            except Exception:
                pass
        except OSError:
            # filesystem read-only (một số PaaS): token chỉ in ra console
            print("[vq] Không ghi được file token (read-only fs) — token phiên này: " + t)
        return t

    # ── khôi phục sau restart ──
    def _bootstrap(self):
        cur = dbmod.current_session(self.db)
        if not cur:
            print("[vq] chưa có phiên nào")
            return
        sid = cur["id"]
        self.session_id = sid
        st = self.state(sid)
        if st is not None and st["status"] in ("running", "paused"):
            # phiên bị gián đoạn: lượt đang quay đã chốt trong DB, chỉ cần mở lại
            dbmod.set_status(self.db, sid, "ready")
        # activeSpin không sống qua restart (kết quả đã chốt trong DB)
        self.active = None
        meta = dbmod.get_meta(self.db, sid) or {}
        try:
            self._rot[sid] = float(meta.get("rotation", 0.0) or 0.0)
        except (TypeError, ValueError):
            self._rot[sid] = 0.0
        print("[vq] phiên hiện tại:", cur["code"])

    # ── state ──
    def state(self, sid=None):
        sid = sid or self.session_id
        if not sid:
            return None
        st = dbmod.load_state(self.db, sid)
        if st and self.active and self.active.get("sessionId") == sid:
            st["activeSpin"] = self.active
        return st

    def rotation(self, sid=None):
        sid = sid or self.session_id
        if not sid:
            return 0.0
        if sid not in self._rot:
            meta = dbmod.get_meta(self.db, sid) or {}
            try:
                self._rot[sid] = float(meta.get("rotation", 0.0) or 0.0)
            except (TypeError, ValueError):
                self._rot[sid] = 0.0
        return self._rot[sid]

    def set_rotation(self, r, sid=None):
        sid = sid or self.session_id
        if not sid:
            return
        self._rot[sid] = float(r)
        meta = dbmod.get_meta(self.db, sid) or {}
        meta["rotation"] = float(r)
        dbmod.set_meta(self.db, sid, meta)

    def push_state(self):
        st = self.state()
        self.bus.publish("STATE", engine.public_state(st))

    # ── phiên ──
    def create_session(self, staff_names, clients, settings, force=False):
        with self.lock:
            if self.spinning or self.auto:
                return {"ok": False, "error": "Vòng quay đang chạy. Hãy dừng trước khi tạo phiên mới."}
            cur = self.state()
            if cur and cur.get("history") and not force:
                if cur["status"] in ("running", "paused"):
                    return {"ok": False, "error": "Đang có phiên chạy. Hãy dừng trước khi tạo phiên mới."}
                return {"ok": False, "error": "needs-confirm"}

            code = dbmod.next_session_code(self.db)
            sid = engine.uid("se")
            st = engine.create_session(staff_names, clients, settings)
            at = now_ms()
            dbmod.create_session(
                self.db, sid, code,
                [{"id": s["id"], "name": s["name"], "station": s.get("station", "")}
                 for s in st["staff"]],
                clients,
                json.dumps(st["settings"], ensure_ascii=False),
                json.dumps({"rotation": 0.0}, ensure_ascii=False), at)
            # mọi khách của phiên cũng được ghi vào KHO để đợt sau nạp lại từ đầu
            dbmod.warehouse_add(self.db, clients, at)
            self.session_id = sid
            self._rot[sid] = 0.0
            self.active = None
            self.auto = False
            self.paused = False
            self.push_state()
            self.bus.publish("ROUND_START", {"round": 1, "cycle": 1, "code": code})
            return {"ok": True, "sessionId": sid, "code": code}

    # ── kho & danh sách ──
    def warehouse_add(self, items):
        with self.lock:
            return dbmod.warehouse_add(self.db, items)

    def warehouse_remove(self, ids=None, usernames=None):
        with self.lock:
            return dbmod.warehouse_remove(self.db, ids, usernames)

    def warehouse_clear(self):
        with self.lock:
            return dbmod.warehouse_clear(self.db)

    def staff_add(self, entries):
        with self.lock:
            sid = self.session_id
            if not sid:
                return {"ok": False, "error": "Chưa có phiên."}
            # cấp mã đài còn trống cho nhân viên mới
            st = self.state() or {}
            taken = {s.get("station", "").lower() for s in st.get("staff", []) if s.get("station")}
            for e in entries:
                if not e.get("station"):
                    e["station"] = (engine.pick_station(e.get("name"), taken)
                                    or engine.next_station_code(taken))
                    taken.add(e["station"].lower())
            added = dbmod.add_staff(self.db, sid, entries)
            self.push_state()
            self.bus.publish("STAFF_CHANGED", {"added": len(added), "mode": "add"})
            return {"ok": True, "added": added}

    def staff_remove(self, ids=None, names=None):
        with self.lock:
            sid = self.session_id
            if not sid:
                return {"ok": False, "error": "Chưa có phiên."}
            n = dbmod.remove_staff(self.db, sid, ids, names)
            self.push_state()
            self.bus.publish("STAFF_CHANGED", {"removed": n, "mode": "remove"})
            return {"ok": True, "removed": n}

    def clients_add(self, items):
        with self.lock:
            sid = self.session_id
            if not sid:
                return {"ok": False, "error": "Chưa có phiên."}
            res = dbmod.add_clients(self.db, sid, items)
            dbmod.warehouse_add(self.db, items)
            self.push_state()
            self.bus.publish("QUEUE_CHANGED", {"added": len(res["added"]), "mode": "add"})
            return {"ok": True, **res}

    def clients_remove(self, ids=None, usernames=None):
        with self.lock:
            sid = self.session_id
            if not sid:
                return {"ok": False, "error": "Chưa có phiên."}
            n = dbmod.remove_clients(self.db, sid, ids, usernames)
            self.push_state()
            self.bus.publish("QUEUE_CHANGED", {"removed": n, "mode": "remove"})
            return {"ok": True, "removed": n}

    def new_cycle(self):
        """Nạp lại kho TỪ ĐẦU cho đợt mới (đợt +1, vòng về 1, đủ nhân viên)."""
        with self.lock:
            sid = self.session_id
            if not sid:
                return {"ok": False, "error": "Chưa có phiên."}
            st = self.state()
            if not st:
                return {"ok": False, "error": "Không tìm thấy phiên."}
            nxt = int(st.get("cycle") or 1) + 1
            dbmod.advance_cycle(self.db, sid, nxt, 1)
            st2 = self.state() or st
            self.push_state()
            self.bus.publish("CYCLE_START", {
                "cycle": nxt,
                "clients": len(st2["queue"]),
                "staff": len(st2["staff"]),
                "code": st2.get("code")
            })
            return {"ok": True, "cycle": nxt, "clients": len(st2["queue"])}

    def reset(self):
        with self.lock:
            sid = self.session_id
            if not sid:
                return {"ok": True}
            self.auto = False
            self.paused = False
            self.active = None
            dbmod.delete_session(self.db, sid)
            self.session_id = None
            self._rot.pop(sid, None)
            self.push_state()
            return {"ok": True}

    def wipe(self):
        """Xoá SẠCH mọi phiên + toàn bộ kho → admin nhập liệu lại từ đầu.

        Khác reset(): reset chỉ xoá phiên đang mở, còn các phiên cũ (lịch sử)
        và kho khách vẫn còn. wipe() xoá hết, sau đó app vẫn chạy bình thường
        và chờ Admin tạo phiên mới.
        """
        with self.lock:
            self.auto = False
            self.paused = False
            self.active = None
            self.session_id = None
            self._rot.clear()
            counts = dbmod.wipe_all(self.db)
            self.push_state()
            return {"ok": True, "deleted": counts}

    def update_settings(self, patch):
        with self.lock:
            sid = self.session_id
            if not sid:
                return {"ok": False, "error": "Chưa có phiên."}
            cur = engine.merge_settings(engine.default_settings(), patch)
            dbmod.update_settings(self.db, sid, json.dumps(cur, ensure_ascii=False))
            self.push_state()
            return {"ok": True, "settings": cur}

    # ── quay ──
    def spin_once(self):
        """Thực hiện một lượt quay đầy đủ (blocking). Trả về True nếu đã quay."""
        with self.lock:
            if self.spinning:
                return False
            self.spinning = True
        try:
            return self._spin_impl()
        finally:
            with self.lock:
                self.spinning = False

    def _wait(self, ms, spin_id, total_ms):
        """Ngủ `ms` nhưng phát SPIN_RUNNING để Display biết tiến trình."""
        left = int(ms)
        while left > 0:
            chunk = min(250, left)
            time.sleep(chunk / 1000.0)
            left -= chunk
            if spin_id:
                self.bus.publish("SPIN_RUNNING", {
                    "spinId": spin_id,
                    "progress": (1.0 - left / float(total_ms)) if total_ms else 1.0
                })

    def _spin_impl(self):
        sid = self.session_id
        if not sid:
            return False
        st = self.state()
        if st is None or not st["queue"]:
            return False
        if not st["pool"]:
            # pool rỗng nhưng còn khách → mở vòng mới trước khi quay
            dbmod.advance_round(self.db, sid, st["round"] + 1)
            st = self.state()
            if st is None:
                return False
            self.bus.publish("ROUND_START", {"round": st["round"],
                                             "restored": len(st["staff"])})

        plan = engine.plan_spin(st)
        if not plan:
            return False

        settings = st["settings"]
        duration = int(settings.get("spinDuration", 6000))
        turns = int(settings.get("turns", 7))
        jitter = engine.rand_float() * 2 - 1
        from_rot = self.rotation(sid)
        to_rot = engine.target_angle(plan["index"], len(plan["wheelIds"]), from_rot, turns, jitter)
        start_at = now_ms()
        before = next((s["total"] for s in st["staff"] if s["id"] == plan["staffId"]), 0)

        # ① CHỐT KẾT QUẢ VÀO DB TRƯỚC KHI ANIMATE
        #    → reload / restart / mất kết nối không thể sinh lượt trùng.
        try:
            dbmod.record_assignment(
                self.db, sid, plan["spinId"], plan["round"], st["seq"] + 1,
                plan["clientId"], plan["staffId"], plan["user"], plan.get("phone", ""),
                start_at, cycle_no=int(st.get("cycle") or 1))
        except Exception as e:
            print("[vq] chốt kết quả thất bại:", e)
            return False

        dbmod.set_status(self.db, sid, "running")

        self.active = {
            "sessionId": sid,
            "spinId": plan["spinId"],
            "startAt": start_at,
            "duration": duration,
            "round": plan["round"],
            "wheelIds": plan["wheelIds"],
            "wheelNames": plan["wheelNames"],
            "index": plan["index"],
            "fromRotation": from_rot,
            "targetRotation": to_rot,
            "user": plan["user"],
            "phone": plan.get("phone", "")
        }
        self.set_rotation(to_rot, sid)
        cycle_no = int(st.get("cycle") or 1)

        # ② SPIN_START → display bắt đầu chuyển động
        self.bus.publish("SPIN_START", {
            "spinId": plan["spinId"],
            "startAt": start_at,
            "duration": duration,
            "turns": turns,
            "round": plan["round"],
            "cycle": cycle_no,
            "wheelNames": plan["wheelNames"],
            "wheelIds": plan["wheelIds"],
            "index": plan["index"],
            "fromRotation": from_rot,
            "targetRotation": to_rot,
            "user": engine.mask_user(plan["user"]),
            "phone": engine.mask_phone(plan.get("phone", "")),
            "staffTotalBefore": before,
            "code": st.get("code")
        })

        # ③ chờ animation (phát SPIN_RUNNING định kỳ)
        self._wait(duration, plan["spinId"], duration)

        # ④ kim dừng đúng lát đã chọn — chỉ lúc này mới công bố
        self.bus.publish("SPIN_FINISH", {
            "spinId": plan["spinId"],
            "index": plan["index"],
            "targetRotation": to_rot,
            "staffId": plan["staffId"]
        })

        st2 = self.state()
        if st2 is None:
            self.active = None
            return False
        total_after = next((s["total"] for s in st2["staff"] if s["id"] == plan["staffId"]),
                           before + 1)
        reveal_ms = int(st2["settings"].get("revealMs", 3000))

        self.bus.publish("WINNER_REVEAL", {
            "spinId": plan["spinId"],
            "staffId": plan["staffId"],
            "staffName": plan["staffName"],
            "user": engine.mask_user(plan["user"]),
            "phone": engine.mask_phone(plan.get("phone", "")),
            "round": plan["round"],
            "cycle": cycle_no,
            "staffTotal": total_after,
            "revealMs": reveal_ms,
            "sessionComplete": not st2["queue"],
            "roundComplete": (not st2["pool"]) and bool(st2["queue"]),
            "index": plan["index"],
            "code": st2.get("code")
        })
        self.bus.publish("CELEBRATION", {
            "spinId": plan["spinId"],
            "staffName": plan["staffName"],
            "confetti": bool(st2["settings"].get("confetti", True)),
            "fireworks": bool(st2["settings"].get("fireworks", True)),
            "revealMs": reveal_ms
        })
        self.push_state()

        # ⑤ giữ hiệu ứng chúc mừng rồi MỚI loại nhân viên khỏi vòng
        time.sleep(reveal_ms / 1000.0)

        self.bus.publish("EMPLOYEE_REMOVE", {
            "staffId": plan["staffId"],
            "round": plan["round"],
            "cycle": cycle_no
        })

        # ⑥ hết đợt / hết phiên / mở vòng mới / chờ lượt kế tiếp
        st3 = self.state()
        self.active = None
        if st3 is None:
            return False

        if not st3["queue"]:
            return self._finish_cycle_or_session(st3)

        if not st3["pool"]:
            prev = st3["round"]
            count = int(st3["roundCounts"].get(str(prev), 0))
            pause = int(st3["settings"].get("roundPause", 3800))
            self.bus.publish("ROUND_COMPLETE", {
                "round": prev, "count": count,
                "staff": len(st3["staff"]), "pauseMs": pause,
                "cycle": cycle_no
            })
            time.sleep(pause / 1000.0)
            dbmod.advance_round(self.db, sid, prev + 1)
            st4 = self.state() or st3
            self.push_state()
            self.bus.publish("ROUND_START", {
                "round": st4["round"],
                "cycle": int(st4.get("cycle") or 1),
                "restored": len(st4["staff"])
            })
        else:
            dbmod.set_status(self.db, sid, "ready")
            self.push_state()
        return True

    def _finish_cycle_or_session(self, st):
        """Hết khách: nạp lại kho mở đợt mới, hoặc tổng kết nếu kho rỗng / tắt nạp."""
        sid = self.session_id
        s = st["settings"]
        cycle_no = int(st.get("cycle") or 1)
        summary_one = engine.summary(st)
        if not s.get("refillWarehouse", True):
            dbmod.set_status(self.db, sid, "completed")
            st = self.state() or st
            self.push_state()
            self.bus.publish("SESSION_COMPLETE", {
                "summary": engine.summary(st), "code": st.get("code")})
            return True

        count = int(st["roundCounts"].get(str(st["round"]), 0))
        pause = int(s.get("cyclePause", 6000))
        self.bus.publish("CYCLE_COMPLETE", {
            "cycle": cycle_no, "round": st["round"], "count": count,
            "staff": len(st["staff"]), "pauseMs": pause,
            "summary": summary_one, "code": st.get("code")
        })

        max_cycles = int(s.get("maxCycles", 0) or 0)
        if max_cycles > 0 and cycle_no >= max_cycles:
            time.sleep(pause / 1000.0)
            dbmod.set_status(self.db, sid, "completed")
            st = self.state() or st
            self.push_state()
            self.bus.publish("SESSION_COMPLETE", {
                "summary": engine.summary(st), "code": st.get("code")})
            return True

        time.sleep(pause / 1000.0)
        # phiên bị đổi / reset trong lúc chờ → không nạp lại đợt cũ
        if self.session_id != sid:
            return True
        return bool(self.new_cycle().get("ok"))

    # ── tự động ──
    def start_auto(self):
        with self.lock:
            if self.auto:
                return {"ok": True, "auto": True}
            st = self.state()
            if not st or not st["queue"]:
                return {"ok": False, "error": "Không còn khách để phân."}
            self.auto = True
            self.paused = False
        self._auto_thread = threading.Thread(target=self._auto_loop, daemon=True)
        self._auto_thread.start()
        self.push_state()
        return {"ok": True, "auto": True}

    def stop_auto(self):
        with self.lock:
            self.auto = False
            self.paused = False
        self.push_state()
        return {"ok": True, "auto": False}

    def pause_auto(self):
        with self.lock:
            self.paused = True
        self.push_state()
        return {"ok": True, "paused": True}

    def resume_auto(self):
        with self.lock:
            self.paused = False
        self.push_state()
        return {"ok": True, "paused": False}

    def _auto_loop(self):
        while True:
            with self.lock:
                if not self.auto:
                    return
                if self.paused:
                    time.sleep(0.25)
                    continue
                # Lượt quay khác (thủ công) đang chạy: CHỜ nó xong rồi mới quay
                # tiếp — tuyệt đối không tắt auto chỉ vì đang có lượt chạy.
                if self.spinning:
                    time.sleep(0.2)
                    continue
            st = self.state()
            if st is None or not st["queue"]:
                with self.lock:
                    self.auto = False
                self.push_state()
                return
            ok = self.spin_once()
            if not ok:
                with self.lock:
                    # spin_once trả False nhưng vẫn có lượt đang chạy → là do
                    # lượt vừa bắt đầu ngay trước mắt → chờ lượt kế.
                    if self.spinning:
                        continue
                    self.auto = False
                self.push_state()
                return
            st = self.state()
            delay = int((st or {}).get("settings", {}).get("autoDelay", 1500)) / 1000.0
            t0 = time.time()
            while time.time() - t0 < delay:
                with self.lock:
                    if not self.auto:
                        return
                    if self.paused:
                        t0 = time.time() - delay  # giữ nguyên chỗ chờ
                time.sleep(0.1)


# ══════════════════════════════════════════════════════════════
#  HTTP handler
# ══════════════════════════════════════════════════════════════
MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".woff2": "font/woff2",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".json": "application/json; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".ico": "image/x-icon",
}


class Handler(BaseHTTPRequestHandler):
    app: "App" = None  # type: ignore[assignment]  # gán ở main()
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        # giảm nhiễu log: chỉ ghi API và lỗi
        if "/api/" in (self.path or "") or (args and str(args[1]).startswith("5")):
            sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    # ── tiện ích ──
    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _err(self, msg, code=400, **extra):
        d = {"ok": False, "error": msg}
        d.update(extra)
        self._json(d, code)

    def _body(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        if n <= 0:
            return {}
        raw = self.rfile.read(n)
        try:
            return json.loads(raw.decode("utf-8") or "{}")
        except Exception:
            return {}

    def _drain(self):
        """Đọc hết phần thân request để HTTP/1.1 keep-alive không hiểu nhầm
        phần thân cũ thành request kế tiếp (gây "Bad HTTP/0.9 request")."""
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        while n > 0:
            chunk = self.rfile.read(min(n, 65536))
            if not chunk:
                break
            n -= len(chunk)

    def _token_ok(self):
        app = self.app
        tok = self.headers.get("X-Admin-Token") or ""
        if not tok:
            q = parse_qs(urlparse(self.path).query)
            tok = (q.get("t") or [""])[0]
        if not tok:
            ck = self.headers.get("Cookie") or ""
            for part in ck.split(";"):
                k, _, v = part.strip().partition("=")
                if k == "vq_admin":
                    tok = v
        return bool(tok) and secrets.compare_digest(tok, app.token)

    def _file(self, rel):
        p = (ROOT / rel).resolve()
        try:
            p.relative_to(ROOT)
        except ValueError:
            return self._err("forbidden", 403)
        # không bao giờ phục vụ thư mục dữ liệu (token, DB) qua HTTP
        try:
            p.relative_to(DATA_DIR)
            return self._err("forbidden", 403)
        except ValueError:
            pass
        if p.suffix.lower() == ".db" or p.name.startswith(".admin-token"):
            return self._err("forbidden", 403)
        if not p.is_file():
            return self._err("not found", 404)
        data = p.read_bytes()
        ext = p.suffix.lower()
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(ext, mimetypes.guess_type(str(p))[0] or "application/octet-stream"))
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    # ── GET ──
    def do_GET(self):
        app = self.app
        u = urlparse(self.path)
        path = u.path
        qs = parse_qs(u.query)

        # ── Trang ──
        if path in ("/", "/index.html", "/display"):
            return self._file("index.html")
        if path in ("/admin", "/admin.html"):
            return self._file("admin.html")
        if path == "/favicon.ico":
            return self._file("assets/favicon.svg")
        if path.startswith("/assets/"):
            return self._file(path.lstrip("/"))
        if path == "/health":
            return self._json({"ok": True, "uptime": int(time.time() - START_AT),
                               "clients": app.bus.count()})

        # ── PUBLIC (đã che dữ liệu) ──
        if path == "/api/public/state":
            st = app.state()
            d = engine.public_state(st)
            d["serverTime"] = now_ms()
            d["sessionCode"] = (st or {}).get("code")
            return self._json(d)

        if path == "/api/public/events":
            return self._sse()

        if path == "/api/public/summary":
            return self._json({"summary": engine.summary(app.state())})

        if path == "/api/public/ping":
            return self._json({"ok": True, "serverTime": now_ms()})

        # ── ADMIN ──
        if path.startswith("/api/admin/"):
            if not self._token_ok():
                return self._err("unauthorized", 401)
            return self._admin_get(path, qs)

        return self._err("not found", 404)

    def _sse(self):
        app = self.app
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache, no-transform")
        self.send_header("Connection", "keep-alive")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()

        q = app.bus.subscribe()
        try:
            st = app.state()
            d = engine.public_state(st)
            d["serverTime"] = now_ms()
            d["sessionCode"] = (st or {}).get("code")
            self._sse_send({"event": "STATE", "data": d, "ts": now_ms()})
            while True:
                try:
                    msg = q.get(timeout=15)
                except queue.Empty:
                    self.wfile.write(b": ping\n\n")
                    self.wfile.flush()
                    continue
                self._sse_send(msg)
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            app.bus.unsubscribe(q)

    def _sse_send(self, msg):
        # PHẢI có dòng "event: <tên>" thì EventSource phía client mới nhận được
        # qua es.addEventListener('SPIN_START', …). Thiếu dòng này thì mọi
        # sự kiện rơi vào onmessage mặc định và realtime im lặng hoàn toàn.
        payload = json.dumps(msg, ensure_ascii=False)
        name = str(msg.get("event") or "message")
        self.wfile.write(("event: " + name + "\ndata: " + payload + "\n\n").encode("utf-8"))
        self.wfile.flush()

    def _admin_get(self, path, qs):
        app = self.app
        def q1(k, d=None):
            return (qs.get(k) or [d])[0]

        if path == "/api/admin/state":
            st = app.state()
            d = engine.admin_state(st)
            d["serverTime"] = now_ms()
            d["code"] = (st or {}).get("code")
            d["auto"] = app.auto
            d["paused"] = app.paused
            d["spinning"] = app.spinning
            d["activeSpin"] = app.active
            return self._json(d)

        if path == "/api/admin/sessions":
            return self._json({"sessions": dbmod.session_list(app.db),
                               "current": app.session_id})

        if path == "/api/admin/history":
            sid = q1("session")
            if sid == "all":
                sid = None
            elif not sid:
                sid = app.session_id
            def to_ms(s):
                if not s:
                    return None
                try:
                    return int(datetime.strptime(s, "%Y-%m-%d").timestamp() * 1000)
                except ValueError:
                    return None
            d_from = to_ms(q1("from"))
            d_to = to_ms(q1("to"))
            if d_to:
                d_to += 86_399_000
            try:
                limit = max(1, min(20000, int(q1("limit", "5000"))))
                offset = max(0, int(q1("offset", "0")))
            except ValueError:
                limit, offset = 5000, 0
            rows = dbmod.history_query(
                app.db, session_id=sid, q=q1("q") or None,
                staff_id=q1("staff") or None, date_from=d_from, date_to=d_to,
                limit=limit, offset=offset)
            total = dbmod.history_count(app.db, session_id=sid, q=q1("q") or None,
                                        staff_id=q1("staff") or None,
                                        date_from=d_from, date_to=d_to)
            return self._json({"rows": rows, "total": total})

        if path == "/api/admin/find":
            q = q1("q", "")
            return self._json({"matches": dbmod.find_client(app.db, q) if q else []})

        if path == "/api/admin/queue":
            st = app.state()
            if not st:
                return self._json({"queue": []})
            q = (q1("q") or "").lower()
            rows = [c for c in st["queue"] if not q or q in c["user"].lower() or q in c.get("phone", "")]
            return self._json({"queue": rows[:5000], "total": len(st["queue"])})

        if path == "/api/admin/stats":
            sid = q1("session") or app.session_id
            return self._json({"stats": dbmod.stats_by_staff(app.db, sid) if sid else []})

        if path == "/api/admin/warehouse":
            q = q1("q") or None
            try:
                limit = max(1, min(20000, int(q1("limit", "5000"))))
                offset = max(0, int(q1("offset", "0")))
            except ValueError:
                limit, offset = 5000, 0
            rows = dbmod.warehouse_list(app.db, q=q, limit=limit, offset=offset)
            return self._json({"rows": rows, "total": dbmod.warehouse_count(app.db, q=q)})

        if path == "/api/admin/copy":
            sid = q1("session") or app.session_id
            if not sid:
                return self._json({"lines": [], "text": ""})
            st = dbmod.load_state(app.db, sid)
            if not st:
                return self._json({"lines": [], "text": ""})
            cyc = q1("cycle")
            try:
                cyc = int(cyc) if cyc else None
            except ValueError:
                cyc = None
            lines = engine.copy_lines(st, cyc)
            return self._json({"lines": lines, "text": "\n".join(lines),
                               "cycle": cyc or st.get("cycle", 1)})

        if path == "/api/admin/export.csv":
            sid = q1("session") or app.session_id
            if not sid:
                return self._err("Chưa có phiên.")
            st = dbmod.load_state(app.db, sid)
            if not st:
                return self._err("Không tìm thấy phiên.")
            staff_id = q1("staff")
            if staff_id:
                st = dict(st)
                st["history"] = [h for h in st["history"] if h["staffId"] == staff_id]
                name = next((s["name"] for s in st["staff"] if s["id"] == staff_id), "nhan-vien")
                fname = "phankhach_%s_%s.csv" % (st["code"], name.replace(" ", "-"))
            else:
                fname = "phankhach_%s.csv" % st["code"]
            body = engine.to_csv(st).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/csv; charset=utf-8")
            self.send_header("Content-Disposition", 'attachment; filename="%s"' % fname)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if path == "/api/admin/summary":
            sid = q1("session") or app.session_id
            st = dbmod.load_state(app.db, sid) if sid else None
            return self._json({"summary": engine.summary(st)})

        return self._err("not found", 404)

    # ── POST ──
    def do_POST(self):
        app = self.app
        path = urlparse(self.path).path
        if not path.startswith("/api/"):
            self._drain()
            return self._err("not found", 404)
        if path.startswith("/api/public/"):
            self._drain()
            return self._err("not allowed", 405)
        if not self._token_ok():
            # PHẢI drain body trước khi trả 401, nếu không trình duyệt giữ
            # connection và phần thân request bị đọc thành request kế → 400.
            self._drain()
            return self._err("unauthorized", 401)
        body = self._body()

        if path == "/api/admin/preview":
            staff = engine.normalize_list(body.get("staff", ""), bool(body.get("caseInsensitive")))
            clients = engine.parse_clients(body.get("clients", ""), bool(body.get("caseInsensitive")))
            # mô hình KHO: khách đã có trong kho vẫn tạo phiên được (nạp lại mỗi đợt),
            # nên chỉ báo để Admin biết, KHÔNG chặn.
            in_stock = {r["username"].lower() for r in dbmod.warehouse_list(app.db, limit=20000)}
            dup_wh = [c["user"] for c in clients["clients"] if c["user"].lower() in in_stock]
            return self._json({
                "staff": {"valid": staff["valid"], "count": len(staff["valid"]),
                          "duplicates": staff["duplicates"], "empty": staff["empty"]},
                "clients": {"valid": clients["clients"], "count": len(clients["clients"]),
                            "duplicates": clients["duplicates"], "empty": clients["empty"],
                            "phones": sum(1 for c in clients["clients"] if c["phone"])},
                "conflicts": [],
                "inWarehouse": dup_wh,
                "warehouseTotal": dbmod.warehouse_count(app.db)
            })

        # ── Kho khách hàng ──
        if path == "/api/admin/warehouse":
            ci = bool(body.get("caseInsensitive"))
            items = engine.parse_clients(body.get("clients", ""), ci)["clients"]
            res = app.warehouse_add(items)
            return self._json({"ok": True, **res})

        if path == "/api/admin/warehouse/remove":
            return self._json(app.warehouse_remove(body.get("ids"), body.get("usernames")))

        if path == "/api/admin/warehouse/clear":
            if body.get("confirm") != "CLEAR":
                return self._err("Cần xác nhận.", 400)
            return self._json(app.warehouse_clear())

        # ── Nhân viên trong phiên ──
        if path == "/api/admin/staff/add":
            staff = engine.normalize_list(body.get("staff", ""), bool(body.get("caseInsensitive")))
            if not staff["valid"]:
                return self._err("Không có nhân viên hợp lệ.")
            entries = []
            for s in staff["valid"]:
                if isinstance(s, dict):
                    entries.append({"id": s.get("id", ""), "name": s.get("name", ""),
                                    "station": s.get("station", "")})
                    continue
                nm, code = engine.parse_staff_line(s)
                if nm:
                    entries.append({"name": nm, "station": code})
            if not entries:
                return self._err("Không có nhân viên hợp lệ.")
            return self._json(app.staff_add(entries))

        if path == "/api/admin/staff/remove":
            return self._json(app.staff_remove(body.get("ids"), body.get("names")))

        # ── Khách trong hàng chờ ──
        if path == "/api/admin/clients/add":
            items = engine.parse_clients(body.get("clients", ""),
                                         bool(body.get("caseInsensitive")))["clients"]
            if not items:
                return self._err("Không có khách hợp lệ.")
            return self._json(app.clients_add(items))

        if path == "/api/admin/clients/remove":
            return self._json(app.clients_remove(body.get("ids"), body.get("usernames")))

        # ── Đợt mới (nạp lại kho từ đầu) ──
        if path == "/api/admin/cycle":
            if app.spinning or app.auto:
                return self._err("Hãy dừng vòng quay trước khi mở đợt mới.", 409)
            return self._json(app.new_cycle())

        if path == "/api/admin/session":
            staff = engine.normalize_list(body.get("staff", ""), bool(body.get("caseInsensitive")))
            clients = engine.parse_clients(body.get("clients", ""), bool(body.get("caseInsensitive")))
            if not staff["valid"]:
                return self._err("Cần ít nhất một nhân viên.")
            if not clients["clients"]:
                return self._err("Cần ít nhất một khách hàng.")
            res = app.create_session(staff["valid"], clients["clients"],
                                     body.get("settings"), force=bool(body.get("force")))
            if not res.get("ok"):
                return self._json(res, 409 if res.get("error") == "needs-confirm" else 400)
            return self._json(res)

        if path == "/api/admin/spin":
            # spin_once() tự giữ cờ `spinning` (kiểm tra + set trong cùng lock)
            # → double-click hay hai request đồng thời chỉ MỘT lượt chạy thật.
            with app.lock:
                if app.spinning:
                    return self._err("Đang quay, vui lòng chờ.", 409)
            st = app.state()
            if st is None or not st["queue"]:
                return self._err("Không còn khách để phân.", 409)
            threading.Thread(target=app.spin_once, daemon=True).start()
            return self._json({"ok": True, "started": True})

        if path == "/api/admin/auto":
            act = body.get("action", "start")
            if act == "start":
                return self._json(app.start_auto())
            if act == "stop":
                return self._json(app.stop_auto())
            if act == "pause":
                return self._json(app.pause_auto())
            if act == "resume":
                return self._json(app.resume_auto())
            return self._err("action không hợp lệ")

        if path == "/api/admin/pause":
            return self._json(app.pause_auto())

        if path == "/api/admin/resume":
            return self._json(app.resume_auto())

        if path == "/api/admin/settings":
            return self._json(app.update_settings(body.get("settings") or {}))

        if path == "/api/admin/reset":
            if body.get("confirm") != "RESET":
                return self._err("Cần xác nhận.", 400)
            if app.spinning or app.auto:
                return self._err("Hãy dừng vòng quay trước khi đặt lại.", 409)
            return self._json(app.reset())

        if path == "/api/admin/wipe":
            # Xoá SẠCH: mọi phiên (lịch sử) + toàn bộ kho khách.
            # Khác reset — reset chỉ xoá phiên đang mở.
            if body.get("confirm") != "WIPE":
                return self._err("Cần xác nhận.", 400)
            if app.spinning or app.auto:
                return self._err("Hãy dừng vòng quay trước khi xoá.", 409)
            return self._json(app.wipe())

        return self._err("not found", 404)

    def do_HEAD(self):
        self.send_response(200)
        self.send_header("Content-Length", "0")
        self.end_headers()


# ══════════════════════════════════════════════════════════════
def main():
    app = App()
    Handler.app = app

    class Server(ThreadingHTTPServer):
        daemon_threads = True
        allow_reuse_address = True

        def handle_error(self, request, client_address):
            # Điện thoại/táb ngắt kết nối giữa chừng (tắt tab, F5, mất Wi‑Fi)
            # là chuyện thường — không in traceback dài dòng cho mấy lỗi này.
            exc = sys.exc_info()[1]
            if isinstance(exc, (BrokenPipeError, ConnectionResetError, TimeoutError)):
                return
            super().handle_error(request, client_address)

    httpd = Server((HOST, PORT), Handler)

    def bye(*_):
        print("\n[vq] đang dừng máy chủ…")
        try:
            httpd.shutdown()
        except Exception:
            pass
        app.db.close()
        sys.exit(0)

    signal.signal(signal.SIGINT, bye)
    signal.signal(signal.SIGTERM, bye)

    print("=" * 62)
    print(" VÒNG QUAY PHÂN KHÁCH · V3 Premium")
    print("=" * 62)
    print(" Trình chiếu : http://localhost:%d/" % PORT)
    print(" Quản trị    : http://localhost:%d/admin?t=%s" % (PORT, app.token))
    print(" Mã xác thực : %s" % app.token)
    print(" Dữ liệu     : %s" % DB_PATH)
    if HOST in ("0.0.0.0", "::", ""):
        ips = lan_ips()
        if ips:
            print("-" * 62)
            print(" ĐIỆN THOẠI / MÁY KHÁC CÙNG WI‑FI MỞ:")
            for ip in ips:
                print("   Trình chiếu : http://%s:%d/" % (ip, PORT))
                print("   Quản trị    : http://%s:%d/admin?t=%s" % (ip, PORT, app.token))
            print("   (nếu không vào được → xem mục 11 README: tường lửa macOS)")
    else:
        print(" Chỉ nghe trên %s (đặt VQ_HOST=0.0.0.0 để điện thoại truy cập được)." % HOST)
    print(" Ctrl+C để dừng máy chủ.")
    print("=" * 62)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        bye()


if __name__ == "__main__":
    main()
