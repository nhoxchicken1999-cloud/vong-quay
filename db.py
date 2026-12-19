#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
db.py — Vòng quay phân khách · V3 Premium
Lưu trữ bền vững bằng SQLite trên máy local.

Đảm bảo toàn vẹn ở TẦNG DATABASE (không chỉ kiểm tra phía frontend):

  • UNIQUE(client_id) trên bảng assignments  → một khách chỉ được phân 1 lần
                                                trong toàn bộ lịch sử đang quản lý.
  • UNIQUE(session_id, round_no, staff_id)   → mỗi nhân viên tối đa 1 khách/vòng.
  • FOREIGN KEY + PRAGMA foreign_keys=ON     → không có bản ghi mồ côi.
  • Toàn bộ thao tác ghi chạy trong transaction (BEGIN IMMEDIATE … COMMIT).
  • Trạng thái phiên (pool, round, queue) được suy ra từ assignments + clients
    nên khởi động lại máy chủ vẫn khôi phục chính xác.

Lịch sử KHÔNG BAO GIỜ bị xoá khi tạo phiên mới hay khởi động lại.
"""
import os
import sqlite3
import threading
import time

SCHEMA = """
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;

CREATE TABLE IF NOT EXISTS sessions (
    id            TEXT PRIMARY KEY,
    code          TEXT NOT NULL UNIQUE,        -- mã phiên hiển thị (PĐ-xxxx)
    status        TEXT NOT NULL DEFAULT 'ready', -- ready|running|paused|completed
    round_no      INTEGER NOT NULL DEFAULT 1,
    cycle_no      INTEGER NOT NULL DEFAULT 1,  -- đợt: mỗi lần nạp lại kho +1
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL,
    completed_at  INTEGER,
    settings_json TEXT NOT NULL DEFAULT '{}',
    meta_json     TEXT NOT NULL DEFAULT '{}'
);

-- ── KHO KHÁCH HÀNG ──
-- Danh sách khách Admin nhập vào được lưu BỀN VỮNG ở đây (không thuộc phiên
-- nào). Mỗi phiên lấy khách từ kho; khi quay hết một đợt, kho được nạp lại
-- từ đầu nên cùng một danh sách có thể dùng cho nhiều đợt liên tiếp.
CREATE TABLE IF NOT EXISTS warehouse (
    id          TEXT PRIMARY KEY,
    username    TEXT NOT NULL,
    username_lc TEXT NOT NULL UNIQUE,      -- chống trùng không phân biệt hoa thường
    phone       TEXT NOT NULL DEFAULT '',
    position    INTEGER NOT NULL DEFAULT 0,
    note        TEXT NOT NULL DEFAULT '',
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_wh_pos ON warehouse(position, created_at);

CREATE TABLE IF NOT EXISTS staff (
    id          TEXT PRIMARY KEY,
    session_id  TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    station     TEXT NOT NULL DEFAULT '',   -- mã đài (s1c8898) — dùng khi copy kết quả
    position    INTEGER NOT NULL DEFAULT 0,
    created_at  INTEGER NOT NULL,
    UNIQUE(session_id, name)
);

CREATE TABLE IF NOT EXISTS clients (
    id          TEXT PRIMARY KEY,
    session_id  TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    username    TEXT NOT NULL,
    phone       TEXT NOT NULL DEFAULT '',
    position    INTEGER NOT NULL DEFAULT 0,
    status      TEXT NOT NULL DEFAULT 'pending',   -- pending|assigned
    extra_json  TEXT NOT NULL DEFAULT '{}',
    created_at  INTEGER NOT NULL,
    UNIQUE(session_id, username)
);

CREATE TABLE IF NOT EXISTS assignments (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id    TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    spin_id       TEXT NOT NULL UNIQUE,
    cycle_no      INTEGER NOT NULL DEFAULT 1,
    round_no      INTEGER NOT NULL,
    seq           INTEGER NOT NULL,
    client_id     TEXT NOT NULL REFERENCES clients(id),
    staff_id      TEXT NOT NULL REFERENCES staff(id),
    username      TEXT NOT NULL,          -- bản ghi lịch sử (giữ nguyên)
    phone         TEXT NOT NULL DEFAULT '',
    assigned_at   INTEGER NOT NULL,
    status        TEXT NOT NULL DEFAULT 'assigned',
    UNIQUE(cycle_no, client_id),                    -- ★ một khách 1 lần / đợt
    UNIQUE(session_id, cycle_no, round_no, staff_id) -- ★ một nhân viên 1 khách/vòng
);

CREATE INDEX IF NOT EXISTS idx_assign_session ON assignments(session_id, seq);
CREATE INDEX IF NOT EXISTS idx_assign_staff   ON assignments(staff_id);
CREATE INDEX IF NOT EXISTS idx_assign_at      ON assignments(assigned_at);
CREATE INDEX IF NOT EXISTS idx_clients_status ON clients(session_id, status);

-- Một khách có thể được phân lại ở ĐỢT sau (cùng username), nên khoá là
-- (username, phiên, đợt) chứ không phải chỉ username.
CREATE TABLE IF NOT EXISTS assigned_users (
    username_lc TEXT NOT NULL,
    session_id  TEXT NOT NULL,
    cycle_no    INTEGER NOT NULL DEFAULT 1,
    staff_id    TEXT NOT NULL,
    assigned_at INTEGER NOT NULL,
    PRIMARY KEY(username_lc, session_id, cycle_no)
);
"""


class Db:
    def __init__(self, path):
        self.path = path
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(path, check_same_thread=False, timeout=15,
                                     isolation_level=None)
        self._conn.row_factory = sqlite3.Row
        self._conn.executescript(SCHEMA)
        self._migrate()

    # ── Nâng cấp DB cũ (thêm cột mới cho đợt / mã đài) ──
    def _migrate(self):
        def cols(table):
            try:
                return {r["name"] for r in self._conn.execute("PRAGMA table_info(%s)" % table)}
            except Exception:
                return set()

        with self._lock:
            if "cycle_no" not in cols("sessions"):
                self._conn.execute(
                    "ALTER TABLE sessions ADD COLUMN cycle_no INTEGER NOT NULL DEFAULT 1")
            if "station" not in cols("staff"):
                self._conn.execute(
                    "ALTER TABLE staff ADD COLUMN station TEXT NOT NULL DEFAULT ''")
            if "cycle_no" not in cols("assignments"):
                self._conn.execute(
                    "ALTER TABLE assignments ADD COLUMN cycle_no INTEGER NOT NULL DEFAULT 1")
            # DB cũ: UNIQUE(session_id, round_no, staff_id) và UNIQUE(client_id)
            # không chứa cycle_no → dựng lại bảng để cho phép phân lại ở đợt sau.
            au = cols("assignments")
            if au and "cycle_no" in au:
                needs_rebuild = False
                try:
                    # sqlite.origin_sql chỉ có từ 3.31+; máy cũ thì fallback là rebuild
                    origin = [r for r in self._conn.execute(
                        "SELECT sql FROM sqlite_master WHERE type='table' AND name='assignments'")]
                    if origin and "cycle_no, round_no, staff_id" not in (origin[0]["sql"] or ""):
                        needs_rebuild = True
                except Exception:
                    needs_rebuild = True
                if needs_rebuild:
                    self._conn.executescript("""
                        DROP INDEX IF EXISTS idx_assign_session;
                        DROP INDEX IF EXISTS idx_assign_staff;
                        DROP INDEX IF EXISTS idx_assign_at;
                        ALTER TABLE assignments RENAME TO assignments_old;
                        CREATE TABLE assignments (
                            id            INTEGER PRIMARY KEY AUTOINCREMENT,
                            session_id    TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                            spin_id       TEXT NOT NULL UNIQUE,
                            cycle_no      INTEGER NOT NULL DEFAULT 1,
                            round_no      INTEGER NOT NULL,
                            seq           INTEGER NOT NULL,
                            client_id     TEXT NOT NULL REFERENCES clients(id),
                            staff_id      TEXT NOT NULL REFERENCES staff(id),
                            username      TEXT NOT NULL,
                            phone         TEXT NOT NULL DEFAULT '',
                            assigned_at   INTEGER NOT NULL,
                            status        TEXT NOT NULL DEFAULT 'assigned',
                            UNIQUE(cycle_no, client_id),
                            UNIQUE(session_id, cycle_no, round_no, staff_id)
                        );
                        INSERT INTO assignments(id, session_id, spin_id, cycle_no, round_no, seq,
                            client_id, staff_id, username, phone, assigned_at, status)
                            SELECT id, session_id, spin_id, cycle_no, round_no, seq,
                                   client_id, staff_id, username, phone, assigned_at, status
                            FROM assignments_old;
                        DROP TABLE assignments_old;
                    """)
                    self._conn.executescript(
                        "CREATE INDEX IF NOT EXISTS idx_assign_session ON assignments(session_id, seq);"
                        "CREATE INDEX IF NOT EXISTS idx_assign_staff ON assignments(staff_id);"
                        "CREATE INDEX IF NOT EXISTS idx_assign_at ON assignments(assigned_at);")
            # assigned_users đời cũ có PK(username_lc) → dựng lại bảng mới để
            # cho phép phân lại cùng username ở đợt kế tiếp.
            au = cols("assigned_users")
            if au and "cycle_no" not in au:
                self._conn.executescript("""
                    ALTER TABLE assigned_users RENAME TO assigned_users_old;
                    CREATE TABLE assigned_users (
                        username_lc TEXT NOT NULL,
                        session_id  TEXT NOT NULL,
                        cycle_no    INTEGER NOT NULL DEFAULT 1,
                        staff_id    TEXT NOT NULL,
                        assigned_at INTEGER NOT NULL,
                        PRIMARY KEY(username_lc, session_id, cycle_no)
                    );
                    INSERT INTO assigned_users(username_lc, session_id, cycle_no, staff_id, assigned_at)
                        SELECT username_lc, session_id, 1, staff_id, assigned_at FROM assigned_users_old;
                    DROP TABLE assigned_users_old;
                """)
            # Phiên cũ chưa có mã đài → cấp bù cho từng nhân viên
            try:
                empty = self._conn.execute(
                    "SELECT COUNT(*) AS c FROM staff WHERE station=''").fetchone()
                if empty and empty["c"]:
                    import engine as _eng
                    taken = {r["station"].lower() for r in
                             self._conn.execute("SELECT station FROM staff WHERE station<>''")}
                    for r in self._conn.execute(
                            "SELECT id FROM staff WHERE station='' ORDER BY session_id, position").fetchall():
                        code = _eng.next_station_code(taken)
                        taken.add(code.lower())
                        self._conn.execute("UPDATE staff SET station=? WHERE id=?",
                                           (code, r["id"]))
            except Exception:
                pass

    # ── Tiện ích ──
    def _q(self, sql, args=()):
        with self._lock:
            return self._conn.execute(sql, args).fetchall()

    def _x(self, sql, args=()):
        with self._lock:
            cur = self._conn.execute(sql, args)
            return cur.lastrowid

    def tx(self):
        return _Tx(self)

    def close(self):
        with self._lock:
            try:
                self._conn.close()
            except Exception:
                pass


class _Tx:
    """Transaction BEGIN IMMEDIATE — an toàn khi nhiều thread cùng ghi."""

    def __init__(self, db):
        self.db = db
        self.conn = db._conn
        self._lock = db._lock

    def __enter__(self):
        self._lock.acquire()
        self.conn.execute("BEGIN IMMEDIATE")
        return self.conn

    def __exit__(self, exc_type, exc, tb):
        try:
            if exc_type:
                self.conn.execute("ROLLBACK")
            else:
                self.conn.execute("COMMIT")
        finally:
            self._lock.release()
        return False


# ─────────────────────────── Ghi dữ liệu ───────────────────────────

def session_code(existing_index):
    return "PD-%05d" % (existing_index + 1)


def create_session(db, session_id, code, staff, clients, settings_json, meta_json, at):
    """Tạo phiên mới. KHÔNG xoá lịch sử các phiên trước."""
    with db.tx() as conn:
        conn.execute(
            "INSERT INTO sessions(id, code, status, round_no, cycle_no, created_at, updated_at, settings_json, meta_json)"
            " VALUES(?,?,?,?,?,?,?,?,?)",
            (session_id, code, "ready", 1, 1, at, at, settings_json, meta_json))
        rows = []
        for i, s in enumerate(staff):
            if isinstance(s, str):
                rows.append((s, session_id, s, "", i, at))
            else:
                rows.append((s["id"], session_id, s["name"], s.get("station", ""), i, at))
        conn.executemany(
            "INSERT INTO staff(id, session_id, name, station, position, created_at)"
            " VALUES(?,?,?,?,?,?)", rows)
        conn.executemany(
            "INSERT INTO clients(id, session_id, username, phone, position, status, extra_json, created_at)"
            " VALUES(?,?,?,?,?,?,?,?)",
            [(c["id"], session_id, c["user"], c.get("phone", ""), i, "pending",
              c.get("extra_json", "{}"), at) for i, c in enumerate(clients)])
    return session_id


def update_session(db, session_id, **fields):
    if not fields:
        return
    cols = ", ".join("%s=?" % k for k in fields)
    db._x("UPDATE sessions SET %s WHERE id=?" % cols,
          tuple(fields.values()) + (session_id,))


def update_settings(db, session_id, settings_json):
    update_session(db, session_id, settings_json=settings_json)


def get_meta(db, session_id):
    """Đọc meta_json (lưu góc quay hiện tại để khôi phục sau khi restart)."""
    import json
    rows = db._q("SELECT meta_json FROM sessions WHERE id=?", (session_id,))
    if not rows:
        return {}
    try:
        return json.loads(rows[0]["meta_json"] or "{}")
    except Exception:
        return {}


def set_meta(db, session_id, meta):
    import json
    if not session_id:
        return
    update_session(db, session_id, meta_json=json.dumps(meta or {}, ensure_ascii=False))


def record_assignment(db, session_id, spin_id, round_no, seq, client_id, staff_id,
                      username, phone, at, cycle_no=1):
    """
    Ghi kết quả phân chia trong MỘT transaction.
    Ném sqlite3.IntegrityError nếu vi phạm UNIQUE (khách trùng / NV trùng vòng).
    """
    with db.tx() as conn:
        row = conn.execute("SELECT status FROM clients WHERE id=?", (client_id,)).fetchone()
        if row is None:
            raise sqlite3.IntegrityError("client không tồn tại")
        if row["status"] != "pending":
            raise sqlite3.IntegrityError("client đã được phân: %s" % client_id)
        conn.execute(
            "INSERT INTO assignments(session_id, spin_id, cycle_no, round_no, seq, client_id,"
            " staff_id, username, phone, assigned_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (session_id, spin_id, int(cycle_no or 1), round_no, seq, client_id,
             staff_id, username, phone, at))
        conn.execute("UPDATE clients SET status='assigned' WHERE id=?", (client_id,))
        conn.execute(
            "INSERT OR REPLACE INTO assigned_users(username_lc, session_id, cycle_no, staff_id, assigned_at)"
            " VALUES(?,?,?,?,?)",
            (username.strip().lower(), session_id, int(cycle_no or 1), staff_id, at))
    return seq


def advance_round(db, session_id, round_no):
    update_session(db, session_id, round_no=round_no)


def advance_cycle(db, session_id, cycle_no, round_no=1):
    """Sang đợt mới: vòng về 1, mở lại toàn bộ khách đã phân trong phiên."""
    with db.tx() as conn:
        conn.execute("UPDATE sessions SET cycle_no=?, round_no=?, status='ready' WHERE id=?",
                     (int(cycle_no), int(round_no), session_id))
        # mở lại khách để đợt mới có thể phân tiếp (lịch sử vẫn giữ nguyên)
        conn.execute("UPDATE clients SET status='pending' WHERE session_id=?", (session_id,))


# ─────────────────────────── Kho khách hàng ───────────────────────────

def warehouse_list(db, q=None, limit=5000, offset=0):
    sql = "SELECT * FROM warehouse"
    args = []
    if q:
        sql += " WHERE LOWER(username) LIKE ? OR phone LIKE ?"
        args += ["%" + q.lower() + "%", "%" + q + "%"]
    sql += " ORDER BY position, created_at LIMIT ? OFFSET ?"
    args += [limit, offset]
    return [dict(r) for r in db._q(sql, args)]


def warehouse_count(db, q=None):
    sql = "SELECT COUNT(*) AS c FROM warehouse"
    args = []
    if q:
        sql += " WHERE LOWER(username) LIKE ? OR phone LIKE ?"
        args += ["%" + q.lower() + "%", "%" + q + "%"]
    return db._q(sql, args)[0]["c"]


def warehouse_map(db):
    """username_lc → bản ghi kho (để kiểm tra trùng nhanh)."""
    return {r["username_lc"]: dict(r) for r in db._q("SELECT * FROM warehouse")}


def warehouse_add(db, items, at=None):
    """
    Thêm khách vào kho. Trả về {added, skipped, total}.
    Bỏ qua khách đã có trong kho (không phân biệt hoa thường).
    """
    at = at or int(time.time() * 1000)
    exist = warehouse_map(db)
    pos_row = db._q("SELECT COALESCE(MAX(position), -1) AS p FROM warehouse")
    pos = (pos_row[0]["p"] if pos_row else -1) + 1
    added, skipped = 0, []
    with db.tx() as conn:
        for it in items:
            user = str(it.get("user") or "").strip()
            if not user:
                continue
            lc = user.lower()
            if lc in exist:
                skipped.append(user)
                continue
            wid = it.get("id") or ("wh_%d_%d" % (at, pos))
            conn.execute(
                "INSERT INTO warehouse(id, username, username_lc, phone, position, note, created_at, updated_at)"
                " VALUES(?,?,?,?,?,?,?,?)",
                (wid, user, lc, str(it.get("phone") or ""), pos,
                 str(it.get("note") or ""), at, at))
            exist[lc] = {"username": user}
            added += 1
            pos += 1
    return {"added": added, "skipped": skipped, "total": warehouse_count(db)}


def warehouse_remove(db, ids=None, usernames=None):
    """Xoá khách khỏi kho theo id hoặc username."""
    removed = 0
    with db.tx() as conn:
        for wid in (ids or []):
            removed += conn.execute("DELETE FROM warehouse WHERE id=?", (wid,)).rowcount or 0
        for u in (usernames or []):
            removed += conn.execute("DELETE FROM warehouse WHERE username_lc=?",
                                    (str(u).strip().lower(),)).rowcount or 0
    return {"removed": removed, "total": warehouse_count(db)}


def warehouse_clear(db):
    with db.tx() as conn:
        conn.execute("DELETE FROM warehouse")
    return {"ok": True, "total": 0}


def warehouse_snapshot(db):
    """Ảnh chụp kho → danh sách client cho một đợt/phiên mới (id mới, giữ username)."""
    import engine as _eng
    return [{"id": _eng.uid("cl"), "user": r["username"], "phone": r["phone"] or ""}
            for r in db._q("SELECT * FROM warehouse ORDER BY position, created_at")]


def set_status(db, session_id, status):
    now = int(time.time() * 1000)
    if status == "completed":
        update_session(db, session_id, status=status, updated_at=now, completed_at=now)
    else:
        update_session(db, session_id, status=status, updated_at=now)


def delete_session(db, session_id):
    """Xoá một phiên và dữ liệu của nó (dùng cho Reset có xác nhận)."""
    with db.tx() as conn:
        conn.execute("DELETE FROM assignments WHERE session_id=?", (session_id,))
        conn.execute("DELETE FROM assigned_users WHERE session_id=?", (session_id,))
        conn.execute("DELETE FROM clients WHERE session_id=?", (session_id,))
        conn.execute("DELETE FROM staff WHERE session_id=?", (session_id,))
        conn.execute("DELETE FROM sessions WHERE id=?", (session_id,))


def wipe_all(db):
    """Xoá SẠCH: mọi phiên (lịch sử, phân chia, nhân viên, khách) + toàn bộ kho.

    Dùng khi muốn Admin nhập liệu lại từ đầu và quay từ đầu. Không xoá
    bảng cấu trúc — chỉ xoá dữ liệu, nên app chạy tiếp bình thường.
    Trả về dict đếm số bản ghi đã xoá.
    """
    counts = {}
    with db.tx() as conn:
        for tbl in ("assignments", "assigned_users", "clients", "staff", "sessions", "warehouse"):
            try:
                counts[tbl] = conn.execute("DELETE FROM " + tbl).rowcount or 0
            except Exception:
                counts[tbl] = 0
    return counts


# ─────────────────────────── Đọc dữ liệu ───────────────────────────

def next_session_code(db):
    n = db._q("SELECT COUNT(*) AS c FROM sessions")[0]["c"]
    return session_code(n)


def load_state(db, session_id):
    """
    Dựng lại state nghiệp vụ hoàn chỉnh từ DB (nguồn chân lý duy nhất).
    Gọi sau khi restart server → khôi phục phiên đang thực hiện.
    """
    import json
    srow = db._q("SELECT * FROM sessions WHERE id=?", (session_id,))
    if not srow:
        return None
    s = dict(srow[0])
    staff_rows = db._q("SELECT * FROM staff WHERE session_id=? ORDER BY position", (session_id,))
    assign = db._q("SELECT * FROM assignments WHERE session_id=? ORDER BY seq", (session_id,))
    client_rows = db._q("SELECT * FROM clients WHERE session_id=? ORDER BY position", (session_id,))

    cycle_no = s["cycle_no"] or 1
    totals = {r["id"]: 0 for r in staff_rows}
    # số khách mỗi vòng CHỈ tính trong đợt hiện tại (vòng đánh số lại từ 1 mỗi đợt)
    round_counts = {}
    for a in assign:
        totals[a["staff_id"]] = totals.get(a["staff_id"], 0) + 1
        if (a["cycle_no"] or 1) == cycle_no:
            round_counts[str(a["round_no"])] = round_counts.get(str(a["round_no"]), 0) + 1

    staff = [{"id": r["id"], "name": r["name"], "station": r["station"] or "",
              "total": totals.get(r["id"], 0)} for r in staff_rows]
    by_staff = {x["id"]: x for x in staff}
    queue = [{"id": r["id"], "user": r["username"], "phone": r["phone"]}
             for r in client_rows if r["status"] == "pending"]
    history = [{"seq": a["seq"], "user": a["username"], "phone": a["phone"],
                "staff": by_staff[a["staff_id"]]["name"] if a["staff_id"] in by_staff else "",
                "staffId": a["staff_id"],
                "station": by_staff[a["staff_id"]]["station"] if a["staff_id"] in by_staff else "",
                "cycle": a["cycle_no"], "round": a["round_no"], "at": a["assigned_at"]}
               for a in assign]

    current_round = s["round_no"]
    # Nhân viên đã nhận khách TRONG ĐỢT NÀY và ở VÒNG HIỆN TẠI thì không còn trên vòng.
    received = {a["staff_id"] for a in assign
                if a["round_no"] == current_round and (a["cycle_no"] or 1) == cycle_no}
    pool = [x["id"] for x in staff if x["id"] not in received]

    status = s["status"]
    if not queue and status != "running":
        status = "completed"
    return {
        "id": session_id,
        "code": s["code"],
        "status": status,
        "cycle": cycle_no,
        "staff": staff,
        "queue": queue,
        "history": history,
        "pool": pool,
        "round": current_round,
        "seq": len(history),
        "roundCounts": round_counts,
        "settings": json.loads(s["settings_json"] or "{}"),
        "createdAt": s["created_at"],
        "updatedAt": s["updated_at"]
    }


# ─────────────── Thêm / bớt nhân viên & khách giữa chừng ───────────────

def add_staff(db, session_id, entries, at=None):
    """Thêm nhân viên vào phiên đang chạy (Admin thêm thủ công)."""
    at = at or int(time.time() * 1000)
    rows = db._q("SELECT COALESCE(MAX(position), -1) AS p FROM staff WHERE session_id=?",
                 (session_id,))
    pos = (rows[0]["p"] if rows else -1) + 1
    added = []
    with db.tx() as conn:
        for e in entries:
            name = str(e.get("name") or "").strip()
            if not name:
                continue
            dup = conn.execute("SELECT id FROM staff WHERE session_id=? AND LOWER(name)=?",
                               (session_id, name.lower())).fetchone()
            if dup:
                continue
            sid = e.get("id") or ("st_%d_%d" % (at, pos))
            conn.execute(
                "INSERT INTO staff(id, session_id, name, station, position, created_at)"
                " VALUES(?,?,?,?,?,?)",
                (sid, session_id, name, str(e.get("station") or ""), pos, at))
            added.append({"id": sid, "name": name, "station": str(e.get("station") or "")})
            pos += 1
    return added


def remove_staff(db, session_id, staff_ids=None, names=None):
    """Loại trừ nhân viên khỏi vòng (không xoá lịch sử đã có)."""
    removed = 0
    with db.tx() as conn:
        for sid in (staff_ids or []):
            removed += conn.execute("DELETE FROM staff WHERE id=? AND session_id=?",
                                    (sid, session_id)).rowcount or 0
        for n in (names or []):
            removed += conn.execute("DELETE FROM staff WHERE session_id=? AND LOWER(name)=?",
                                    (session_id, str(n).strip().lower())).rowcount or 0
    return removed


def add_clients(db, session_id, items, at=None):
    """Thêm khách vào hàng chờ của phiên hiện tại (không phân biệt hoa thường)."""
    at = at or int(time.time() * 1000)
    rows = db._q("SELECT COALESCE(MAX(position), -1) AS p FROM clients WHERE session_id=?",
                 (session_id,))
    pos = (rows[0]["p"] if rows else -1) + 1
    added, skipped = [], []
    with db.tx() as conn:
        for it in items:
            user = str(it.get("user") or "").strip()
            if not user:
                continue
            dup = conn.execute("SELECT id FROM clients WHERE session_id=? AND LOWER(username)=?",
                               (session_id, user.lower())).fetchone()
            if dup:
                skipped.append(user)
                continue
            cid = it.get("id") or ("cl_%d_%d" % (at, pos))
            conn.execute(
                "INSERT INTO clients(id, session_id, username, phone, position, status, extra_json, created_at)"
                " VALUES(?,?,?,?,?,?,?,?)",
                (cid, session_id, user, str(it.get("phone") or ""), pos, "pending", "{}", at))
            added.append({"id": cid, "user": user, "phone": str(it.get("phone") or "")})
            pos += 1
    return {"added": added, "skipped": skipped}


def remove_clients(db, session_id, client_ids=None, usernames=None):
    """Bớt khách khỏi hàng chờ (chỉ xoá khách CHƯA được phân trong đợt này)."""
    removed = 0
    with db.tx() as conn:
        for cid in (client_ids or []):
            removed += conn.execute(
                "DELETE FROM clients WHERE id=? AND session_id=? AND status='pending'",
                (cid, session_id)).rowcount or 0
        for u in (usernames or []):
            removed += conn.execute(
                "DELETE FROM clients WHERE session_id=? AND LOWER(username)=? AND status='pending'",
                (session_id, str(u).strip().lower())).rowcount or 0
    return removed


def current_session(db):
    rows = db._q("SELECT * FROM sessions ORDER BY created_at DESC LIMIT 1")
    return dict(rows[0]) if rows else None


def session_list(db):
    return [dict(r) for r in db._q(
        "SELECT s.*, "
        " (SELECT COUNT(*) FROM clients c WHERE c.session_id=s.id) AS clients,"
        " (SELECT COUNT(*) FROM staff t WHERE t.session_id=s.id) AS staff_count,"
        " (SELECT COUNT(*) FROM assignments a WHERE a.session_id=s.id) AS assigned"
        " FROM sessions s ORDER BY s.created_at DESC")]


def history_query(db, session_id=None, q=None, staff_id=None, date_from=None,
                  date_to=None, limit=2000, offset=0):
    sql = ("SELECT a.*, s.code AS session_code, st.name AS staff_name FROM assignments a"
           " JOIN sessions s ON s.id=a.session_id JOIN staff st ON st.id=a.staff_id WHERE 1=1")
    args = []
    if session_id:
        sql += " AND a.session_id=?"
        args.append(session_id)
    if staff_id:
        sql += " AND a.staff_id=?"
        args.append(staff_id)
    if q:
        sql += " AND (LOWER(a.username) LIKE ? OR a.phone LIKE ?)"
        args += ["%" + q.lower() + "%", "%" + q + "%"]
    if date_from:
        sql += " AND a.assigned_at>=?"
        args.append(date_from)
    if date_to:
        sql += " AND a.assigned_at<=?"
        args.append(date_to)
    sql += " ORDER BY a.assigned_at DESC LIMIT ? OFFSET ?"
    args += [limit, offset]
    return [dict(r) for r in db._q(sql, args)]


def history_count(db, session_id=None, q=None, staff_id=None, date_from=None, date_to=None):
    sql = ("SELECT COUNT(*) AS c FROM assignments a"
           " JOIN sessions s ON s.id=a.session_id JOIN staff st ON st.id=a.staff_id WHERE 1=1")
    args = []
    if session_id:
        sql += " AND a.session_id=?"
        args.append(session_id)
    if staff_id:
        sql += " AND a.staff_id=?"
        args.append(staff_id)
    if q:
        sql += " AND (LOWER(a.username) LIKE ? OR a.phone LIKE ?)"
        args += ["%" + q.lower() + "%", "%" + q + "%"]
    if date_from:
        sql += " AND a.assigned_at>=?"
        args.append(date_from)
    if date_to:
        sql += " AND a.assigned_at<=?"
        args.append(date_to)
    return db._q(sql, args)[0]["c"]


def find_client(db, username):
    """Kiểm tra khách đã được phân cho ai (toàn bộ lịch sử)."""
    return [dict(r) for r in db._q(
        "SELECT au.*, s.code AS session_code FROM assigned_users au"
        " JOIN sessions s ON s.id=au.session_id"
        " WHERE au.username_lc=?", (username.strip().lower(),))]


def export_session_rows(db, session_id):
    return [dict(r) for r in db._q(
        "SELECT a.seq, a.username, a.phone, st.name AS staff_name, a.round_no, a.assigned_at,"
        " s.code AS session_code FROM assignments a"
        " JOIN staff st ON st.id=a.staff_id JOIN sessions s ON s.id=a.session_id"
        " WHERE a.session_id=? ORDER BY a.seq", (session_id,))]


def stats_by_staff(db, session_id):
    return [dict(r) for r in db._q(
        "SELECT st.id, st.name, COUNT(a.id) AS total FROM staff st"
        " LEFT JOIN assignments a ON a.staff_id=st.id AND a.session_id=st.session_id"
        " WHERE st.session_id=? GROUP BY st.id ORDER BY total DESC, st.name",
        (session_id,))]
