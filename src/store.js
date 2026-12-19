/**
 * src/store.js — lớp lưu trữ JSON (thay cho SQLite của db.py).
 *
 * Toàn bộ dữ liệu nằm trong MỘT object JSON được Durable Object lưu bền vững:
 *   { sessions: [...], warehouse: [...], codeSeq: n }
 *
 * Mỗi session giữ nguyên phiên + nhân viên + khách + lịch sử phân chia, nên
 * state nghiệp vụ được dựng lại y như db.load_state() bên Python.
 */
import { nowMs, uid, toInt } from './engine.js';

export function emptyDb() {
  return { sessions: [], warehouse: [], codeSeq: 0 };
}

export function ensureDb(raw) {
  const db = raw && typeof raw === 'object' ? raw : {};
  if (!Array.isArray(db.sessions)) db.sessions = [];
  if (!Array.isArray(db.warehouse)) db.warehouse = [];
  if (!Number.isFinite(db.codeSeq)) {
    db.codeSeq = db.sessions.reduce((m, s) => Math.max(m, toInt(String(s.code || '').replace(/\D/g, ''), 0)), 0);
  }
  return db;
}

/* ───────────────────────────── Phiên ───────────────────────────── */

export function nextSessionCode(db) {
  db.codeSeq = toInt(db.codeSeq, 0) + 1;
  return 'PD-' + String(db.codeSeq).padStart(5, '0');
}

export function createSessionRow(db, sid, code, staff, clients, settings, at) {
  const row = {
    id: sid,
    code,
    status: 'ready',
    cycle: 1,
    round: 1,
    createdAt: at,
    updatedAt: at,
    completedAt: null,
    settings: settings || {},
    rotation: 0,
    staff: staff.map((s, i) => ({
      id: s.id,
      name: s.name,
      station: s.station || '',
      position: i,
      createdAt: at,
    })),
    clients: clients.map((c, i) => ({
      id: c.id,
      user: c.user,
      phone: c.phone || '',
      position: i,
      status: 'pending',
      createdAt: at,
    })),
    assignments: [],
  };
  db.sessions.push(row);
  return row;
}

export function currentSession(db) {
  if (!db.sessions.length) return null;
  return db.sessions.reduce((a, b) => (b.createdAt >= a.createdAt ? b : a));
}

export function sessionById(db, sid) {
  return db.sessions.find((s) => s.id === sid) || null;
}

export function setStatus(session, status) {
  session.status = status;
  session.updatedAt = nowMs();
  if (status === 'completed') session.completedAt = session.updatedAt;
}

/**
 * Dựng state nghiệp vụ hoàn chỉnh (y như db.load_state bên Python).
 */
export function loadState(session) {
  if (!session) return null;
  const cycle = toInt(session.cycle, 1) || 1;
  const staff = (session.staff || [])
    .slice()
    .sort((a, b) => a.position - b.position)
    .map((s) => ({ id: s.id, name: s.name, station: s.station || '', total: 0 }));

  const byId = {};
  for (const s of staff) byId[s.id] = s;

  const roundCounts = {};
  const assign = (session.assignments || []).slice().sort((a, b) => a.seq - b.seq);
  for (const a of assign) {
    if (byId[a.staffId]) byId[a.staffId].total += 1;
    if ((toInt(a.cycle, 1) || 1) === cycle) {
      const k = String(a.round);
      roundCounts[k] = (roundCounts[k] || 0) + 1;
    }
  }

  const queue = (session.clients || [])
    .slice()
    .sort((a, b) => a.position - b.position)
    .filter((c) => c.status === 'pending')
    .map((c) => ({ id: c.id, user: c.user, phone: c.phone || '' }));

  const history = assign.map((a) => {
    const st = byId[a.staffId];
    return {
      seq: a.seq,
      user: a.user,
      phone: a.phone || '',
      staff: st ? st.name : '',
      staffId: a.staffId,
      station: st ? st.station : '',
      cycle: toInt(a.cycle, 1) || 1,
      round: a.round,
      at: a.at,
    };
  });

  const curRound = toInt(session.round, 1) || 1;
  const received = new Set(
    assign
      .filter((a) => a.round === curRound && (toInt(a.cycle, 1) || 1) === cycle)
      .map((a) => a.staffId)
  );
  const pool = staff.filter((s) => !received.has(s.id)).map((s) => s.id);

  let status = session.status || 'ready';
  if (!queue.length && status !== 'running') status = 'completed';

  return {
    id: session.id,
    code: session.code,
    status,
    cycle,
    staff,
    queue,
    history,
    pool,
    round: curRound,
    seq: history.length,
    rotation: session.rotation || 0,
    roundCounts,
    settings: session.settings || {},
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    activeSpin: null,
    auto: false,
    paused: false,
  };
}

/**
 * Ghi kết quả phân chia (y như db.record_assignment + ràng buộc UNIQUE).
 * Trả về seq, hoặc ném Error khi vi phạm.
 */
export function recordAssignment(session, plan, cycle, at) {
  const client = (session.clients || []).find((c) => c.id === plan.clientId);
  if (!client) throw new Error('client không tồn tại');
  if (client.status !== 'pending') throw new Error('client đã được phân: ' + plan.clientId);

  const dupClient = (session.assignments || []).some(
    (a) => a.clientId === plan.clientId && (toInt(a.cycle, 1) || 1) === cycle
  );
  if (dupClient) throw new Error('khách đã được phân trong đợt này');

  const dupStaff = (session.assignments || []).some(
    (a) => a.staffId === plan.staffId && a.round === plan.round && (toInt(a.cycle, 1) || 1) === cycle
  );
  if (dupStaff) throw new Error('nhân viên đã nhận khách trong vòng này');

  const seq = (session.assignments || []).length + 1;
  session.assignments.push({
    seq,
    spinId: plan.spinId,
    clientId: plan.clientId,
    staffId: plan.staffId,
    user: plan.user,
    phone: plan.phone || '',
    cycle,
    round: plan.round,
    at,
  });
  client.status = 'assigned';
  session.updatedAt = at;
  return seq;
}

export function advanceRound(session, round) {
  session.round = round;
  session.updatedAt = nowMs();
}

export function advanceCycle(session, cycle, round = 1) {
  session.cycle = cycle;
  session.round = round;
  session.status = 'ready';
  session.updatedAt = nowMs();
  for (const c of session.clients || []) c.status = 'pending';
}

export function deleteSession(db, sid) {
  db.sessions = db.sessions.filter((s) => s.id !== sid);
}

/* ─────────────────────────── Kho khách hàng ─────────────────────────── */

function whMatch(row, q) {
  if (!q) return true;
  const lq = q.toLowerCase();
  return String(row.username).toLowerCase().includes(lq) || String(row.phone || '').includes(q);
}

export function warehouseList(db, q = null, limit = 5000, offset = 0) {
  return (db.warehouse || [])
    .slice()
    .sort((a, b) => a.position - b.position || a.createdAt - b.createdAt)
    .filter((r) => whMatch(r, q))
    .slice(offset, offset + limit);
}

export function warehouseCount(db, q = null) {
  return (db.warehouse || []).filter((r) => whMatch(r, q)).length;
}

export function warehouseAdd(db, items, at = nowMs()) {
  const exist = new Set((db.warehouse || []).map((r) => r.username_lc));
  let pos = (db.warehouse || []).reduce((m, r) => Math.max(m, r.position), -1) + 1;
  const added = [];
  const skipped = [];
  const duplicates = [];
  for (const it of items || []) {
    const user = String(it.user || '').trim();
    if (!user) continue;
    const lc = user.toLowerCase();
    if (exist.has(lc)) {
      skipped.push(user);
      duplicates.push(user);
      continue;
    }
    db.warehouse.push({
      id: it.id || 'wh_' + uid('x').slice(3),
      username: user,
      username_lc: lc,
      phone: String(it.phone || ''),
      position: pos++,
      createdAt: at,
      updatedAt: at,
    });
    exist.add(lc);
    added.push(user);
  }
  return { ok: true, added, skipped, duplicates, total: warehouseCount(db) };
}

export function warehouseRemove(db, ids = null, usernames = null) {
  const idSet = new Set(ids || []);
  const nameSet = new Set((usernames || []).map((u) => String(u).trim().toLowerCase()));
  const before = db.warehouse.length;
  db.warehouse = db.warehouse.filter((r) => !idSet.has(r.id) && !nameSet.has(r.username_lc));
  return { ok: true, removed: before - db.warehouse.length, total: db.warehouse.length };
}

export function warehouseClear(db) {
  db.warehouse = [];
  return { ok: true, total: 0 };
}

export function warehouseSnapshot(db) {
  return (db.warehouse || [])
    .slice()
    .sort((a, b) => a.position - b.position || a.createdAt - b.createdAt)
    .map((r) => ({ id: uid('cl'), user: r.username, phone: r.phone || '' }));
}

export function warehouseMap(db) {
  const m = {};
  for (const r of db.warehouse || []) m[r.username_lc] = r;
  return m;
}

/* ─────────────── Thêm / bớt nhân viên & khách giữa chừng ─────────────── */

export function addStaff(session, entries, at = nowMs()) {
  let pos = (session.staff || []).reduce((m, s) => Math.max(m, s.position), -1) + 1;
  const added = [];
  for (const e of entries || []) {
    const name = String(e.name || '').trim();
    if (!name) continue;
    if ((session.staff || []).some((s) => s.name.toLowerCase() === name.toLowerCase())) continue;
    const row = {
      id: e.id || uid('st'),
      name,
      station: String(e.station || ''),
      position: pos++,
      createdAt: at,
    };
    session.staff.push(row);
    added.push({ id: row.id, name: row.name, station: row.station });
  }
  session.updatedAt = at;
  return added;
}

export function removeStaff(session, ids = null, names = null) {
  const idSet = new Set(ids || []);
  const nameSet = new Set((names || []).map((n) => String(n).trim().toLowerCase()));
  const before = session.staff.length;
  session.staff = session.staff.filter(
    (s) => !idSet.has(s.id) && !nameSet.has(s.name.toLowerCase())
  );
  session.updatedAt = nowMs();
  return before - session.staff.length;
}

export function addClients(session, items, at = nowMs()) {
  let pos = (session.clients || []).reduce((m, c) => Math.max(m, c.position), -1) + 1;
  const added = [];
  const skipped = [];
  for (const it of items || []) {
    const user = String(it.user || '').trim();
    if (!user) continue;
    if ((session.clients || []).some((c) => c.user.toLowerCase() === user.toLowerCase())) {
      skipped.push(user);
      continue;
    }
    const row = {
      id: it.id || uid('cl'),
      user,
      phone: String(it.phone || ''),
      position: pos++,
      status: 'pending',
      createdAt: at,
    };
    session.clients.push(row);
    added.push({ id: row.id, user: row.user, phone: row.phone });
  }
  session.updatedAt = at;
  return { ok: true, added, skipped };
}

export function removeClients(session, ids = null, usernames = null) {
  const idSet = new Set(ids || []);
  const nameSet = new Set((usernames || []).map((u) => String(u).trim().toLowerCase()));
  const before = session.clients.length;
  session.clients = session.clients.filter(
    (c) => !(c.status === 'pending' && (idSet.has(c.id) || nameSet.has(c.user.toLowerCase())))
  );
  session.updatedAt = nowMs();
  return before - session.clients.length;
}

/* ─────────────────────────── Truy vấn ─────────────────────────── */

export function sessionList(db) {
  return db.sessions
    .slice()
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((s) => ({
      id: s.id,
      code: s.code,
      status: s.status,
      created_at: s.createdAt,
      updated_at: s.updatedAt,
      clients: (s.clients || []).length,
      staff_count: (s.staff || []).length,
      assigned: (s.assignments || []).length,
    }));
}

export function historyRows(db, opts = {}) {
  const { sessionId = null, q = null, staffId = null, from = null, to = null } = opts;
  const lq = q ? q.toLowerCase() : null;
  const out = [];
  for (const s of db.sessions) {
    if (sessionId && s.id !== sessionId) continue;
    const staffName = {};
    for (const st of s.staff || []) staffName[st.id] = st.name;
    for (const a of s.assignments || []) {
      if (staffId && a.staffId !== staffId) continue;
      if (lq && !String(a.user).toLowerCase().includes(lq) && !String(a.phone || '').includes(q)) continue;
      if (from != null && a.at < from) continue;
      if (to != null && a.at > to) continue;
      out.push({
        session_id: s.id,
        session_code: s.code,
        seq: a.seq,
        cycle_no: toInt(a.cycle, 1) || 1,
        round_no: a.round,
        username: a.user,
        phone: a.phone || '',
        staff_id: a.staffId,
        staff_name: staffName[a.staffId] || '',
        assigned_at: a.at,
        status: 'assigned',
      });
    }
  }
  out.sort((a, b) => b.assigned_at - a.assigned_at || b.seq - a.seq);
  return out;
}

export function findClient(db, username) {
  const lc = String(username || '').trim().toLowerCase();
  const out = [];
  for (const s of db.sessions) {
    for (const a of s.assignments || []) {
      if (String(a.user).trim().toLowerCase() !== lc) continue;
      out.push({
        username_lc: lc,
        session_id: s.id,
        session_code: s.code,
        cycle_no: toInt(a.cycle, 1) || 1,
        staff_id: a.staffId,
        assigned_at: a.at,
      });
    }
  }
  return out;
}

export function statsByStaff(db, sessionId) {
  const s = sessionById(db, sessionId);
  if (!s) return [];
  const per = {};
  for (const a of s.assignments || []) per[a.staffId] = (per[a.staffId] || 0) + 1;
  return (s.staff || [])
    .map((st) => ({ id: st.id, name: st.name, total: per[st.id] || 0 }))
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
}

export function wipeAll(db) {
  const counts = {
    assignments: db.sessions.reduce((n, s) => n + (s.assignments || []).length, 0),
    clients: db.sessions.reduce((n, s) => n + (s.clients || []).length, 0),
    staff: db.sessions.reduce((n, s) => n + (s.staff || []).length, 0),
    sessions: db.sessions.length,
    warehouse: (db.warehouse || []).length,
  };
  db.sessions = [];
  db.warehouse = [];
  return counts;
}
