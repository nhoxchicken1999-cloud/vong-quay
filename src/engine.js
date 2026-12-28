/**
 * src/engine.js — Vòng quay phân khách · V3 Premium
 * Bản ESM port 1:1 từ engine.py (chạy được trên Cloudflare Workers).
 *
 * Toàn bộ quyết định phân khách nằm ở server. Trình duyệt KHÔNG tự chọn
 * người thắng — chỉ thể hiện kết quả đã được server chốt.
 */

export const VERSION = 4;
export const SPIN_DURATIONS = [3000, 5000, 6000, 8000, 10000];
export const REVEAL_OPTIONS = [2000, 3000, 5000];

export const STATION_PREFIX = 's1c';
export const STATION_START = 8885;

/**
 * BẢNG MÃ ĐÀI CHUẨN của cửa hàng (tên → mã chuyển đài).
 * So khớp KHÔNG phân biệt hoa/thường (ANTHONY = Anthony, REY = Rey).
 * Chỉ dùng khi nhân viên chưa có mã tường minh; tên lạ vẫn tự cấp
 * bằng nextStationCode() để không bao giờ bị rỗng mã.
 */
export const STATION_MAP = Object.freeze({
  ryder: 's1c8885',
  katty: 's1c8886',
  ronny: 's1c8887',
  minzi: 's1c8888',
  anthony: 's1c8889',
  rey: 's1c8890',
  jax: 's1c8891',
  xeng: 's1c8892',
  ria: 's1c8893',
  hari: 's1c8894',
  ziga: 's1c8898',
  leeng: 's1c8901',
  xian: 's1c8902',
  william: 's1c8903',
  keisha: 's1c8904',
});

/** Mã đài chuẩn theo tên nhân viên (hoặc '' nếu không có trong bảng). */
export function stationFor(name) {
  const k = String(name == null ? '' : name).trim().toLowerCase();
  return k && Object.prototype.hasOwnProperty.call(STATION_MAP, k) ? STATION_MAP[k] : '';
}

/** Mã đài chuẩn, nếu mã đó chưa bị người khác dùng; ngược lại ''. */
export function pickStation(name, taken = new Set()) {
  const code = stationFor(name);
  if (!code) return '';
  const k = code.toLowerCase();
  return taken && taken.has(k) ? '' : code;
}

const STATION_RE = /^([A-Za-z]*\d*[A-Za-z])(\d+)$/;
const PHONE_RE = /^[+()\d][\d\s().-]{4,}$/;
const TAU = Math.PI * 2;

/* ─────────────────────────── Tiện ích ─────────────────────────── */

export function nowMs() {
  return Date.now();
}

export function uid(prefix = 'x') {
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  let s = '';
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, '0');
  return prefix + '_' + s;
}

export function randInt(n) {
  if (!(n > 0)) return 0;
  const limit = Math.floor(0x100000000 / n) * n;
  const buf = new Uint32Array(1);
  let v;
  do {
    crypto.getRandomValues(buf);
    v = buf[0];
  } while (v >= limit);
  return v % n;
}

export function randFloat() {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] / 0x100000000;
}

export function toInt(v, dflt = 0) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : dflt;
}

function splitLines(text) {
  return String(text == null ? '' : text).replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
}

export function normalizeList(text, caseInsensitive = false) {
  const raw = splitLines(text);
  const seen = new Set();
  const valid = [];
  const duplicates = [];
  let empty = 0;
  for (const line of raw) {
    const v = line.replace(/\ufeff/g, '').trim();
    if (!v) {
      empty++;
      continue;
    }
    const k = caseInsensitive ? v.toLowerCase() : v;
    if (seen.has(k)) {
      duplicates.push(v);
      continue;
    }
    seen.add(k);
    valid.push(v);
  }
  return { valid, duplicates, empty, total: raw.length };
}

function looksLikePhone(s) {
  const v = String(s || '').trim();
  if (!PHONE_RE.test(v)) return false;
  let digits = 0;
  for (const ch of v) if (ch >= '0' && ch <= '9') digits++;
  return digits >= 6;
}

/** Tách một dòng CSV đơn giản (hỗ trợ dấu nháy kép). */
function splitCsvLine(line, delim) {
  const out = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else inQ = false;
      } else cur += ch;
      continue;
    }
    if (ch === '"' && cur === '') {
      inQ = true;
      continue;
    }
    if (ch === delim) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out;
}

export function parseClients(text, caseInsensitive = false) {
  const raw = splitLines(text);
  const seen = new Set();
  const clients = [];
  const duplicates = [];
  let empty = 0;

  for (let line of raw) {
    line = line.replace(/\ufeff/g, '').trim();
    if (!line) {
      empty++;
      continue;
    }
    let user = line;
    let phone = '';
    if (/[,\t;]/.test(line)) {
      const delim = line.includes('\t') ? '\t' : line.includes(';') ? ';' : ',';
      let cols = splitCsvLine(line, delim)
        .map((c) => c.trim())
        .filter((c) => c !== '');
      if (cols.length >= 2 && looksLikePhone(cols[cols.length - 1])) {
        user = cols.slice(0, -1).join(', ').trim();
        phone = cols[cols.length - 1];
      } else if (cols.length >= 2) {
        user = cols[0];
        phone = cols[1];
      } else {
        user = cols.length ? cols[0] : line;
      }
    }
    if (!user) {
      empty++;
      continue;
    }
    const phoneDigits = String(phone || '').replace(/[^\d+]/g, '');
    const k = caseInsensitive ? user.toLowerCase() : user;
    if (seen.has(k)) {
      duplicates.push(user);
      continue;
    }
    seen.add(k);
    clients.push({ id: uid('cl'), user, phone: phoneDigits });
  }
  return { clients, duplicates, empty, total: raw.length };
}

/* ────────────────────── Mã đài cho nhân viên ────────────────────── */

export function stationParts(code) {
  const m = STATION_RE.exec(String(code || '').trim());
  if (!m) return null;
  const num = parseInt(m[2], 10);
  if (!Number.isFinite(num)) return null;
  return [m[1], num];
}

export function normStation(code) {
  const s = String(code || '').trim();
  if (!s) return '';
  const p = stationParts(s);
  if (p) return p[0].toLowerCase() + p[1];
  return s.toLowerCase();
}

export function nextStationCode(taken = new Set(), start = null) {
  let base = start || STATION_START;
  for (const c of taken) {
    const p = stationParts(c);
    if (p && p[0].toLowerCase() === STATION_PREFIX && p[1] >= base) base = p[1] + 1;
  }
  while (true) {
    const cand = STATION_PREFIX + base;
    if (!taken.has(cand.toLowerCase())) return cand;
    base++;
  }
}

export function parseStaffLine(line) {
  const s = String(line || '').trim();
  if (!s) return ['', ''];
  for (const sep of ['\t', ';', ',']) {
    if (s.includes(sep)) {
      const i = s.indexOf(sep);
      return [s.slice(0, i).trim(), s.slice(i + 1).trim()];
    }
  }
  return [s, ''];
}

export function parseStaff(text, caseInsensitive = false) {
  const raw = splitLines(text);
  const seen = new Set();
  const taken = new Set();
  const rows = [];
  const duplicates = [];
  let empty = 0;

  for (let line of raw) {
    line = line.replace(/\ufeff/g, '').trim();
    if (!line) {
      empty++;
      continue;
    }
    let name = line;
    let code = '';
    if (/[\t;]/.test(line) || (line.includes(',') && line.split(',').length === 2)) {
      const parts = line
        .split(/[\t;]|,(?=[^,]*$)/)
        .map((p) => p.trim())
        .filter((p) => p !== '');
      if (parts.length >= 2) {
        name = parts[0];
        code = parts[1];
      } else if (parts.length) name = parts[0];
    }
    if (!name) {
      empty++;
      continue;
    }
    const k = caseInsensitive ? name.toLowerCase() : name;
    if (seen.has(k)) {
      duplicates.push(name);
      continue;
    }
    seen.add(k);
    if (code) taken.add(code.toLowerCase());
    rows.push({ name, code });
  }

  const staff = [];
  let autoCoded = 0;
  for (const r of rows) {
    let code = r.code;
    if (!code) {
      // ① bảng mã đài chuẩn theo tên → ② tuần tự nếu tên lạ
      code = pickStation(r.name, taken) || nextStationCode(taken);
      taken.add(code.toLowerCase());
      autoCoded++;
    }
    staff.push({ id: uid('st'), name: r.name, code });
  }
  return { staff, duplicates, empty, autoCoded, total: raw.length };
}

/* ─────────────────────────── Che dữ liệu ─────────────────────────── */

export function maskUser(name) {
  const s = String(name == null ? '' : name);
  const n = s.length;
  if (n === 0) return '***';
  if (n <= 3) return '*'.repeat(n);
  if (n <= 6) return s[0] + '*'.repeat(n - 2) + s[n - 1];
  return s.slice(0, 3) + '*'.repeat(n - 6) + s.slice(-3);
}

export function maskPhone(phone) {
  const d = String(phone == null ? '' : phone).replace(/\D/g, '');
  const n = d.length;
  if (n === 0) return '';
  if (n <= 4) return '*'.repeat(n);
  if (n <= 7) return d.slice(0, 2) + '*'.repeat(n - 3) + d.slice(-1);
  return d.slice(0, 3) + '*'.repeat(n - 5) + d.slice(-2);
}

/* ─────────────────────────── Cấu hình ─────────────────────────── */

export function defaultSettings() {
  return {
    sound: true,
    spinDuration: 6000,
    revealMs: 3000,
    turns: 7,
    autoDelay: 1500,
    roundPause: 3800,
    cyclePause: 6000,
    confetti: true,
    fireworks: true,
    soundSpin: true,
    soundCelebrate: true,
    volume: 0.8,
    caseInsensitive: false,
    maskAlways: true,
    // false = quay hết danh sách khách là DỪNG và hiện tổng kết.
    // Bật true chỉ khi thật sự muốn nạp lại cả kho để mở đợt mới.
    refillWarehouse: false,
    maxCycles: 1,
  };
}

function nearest(list, v) {
  return list.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a), list[0]);
}

export function mergeSettings(base, patch) {
  const out = Object.assign(defaultSettings(), base || {});
  for (const k of Object.keys(patch || {})) {
    if (!(k in out)) continue;
    if (k === 'maskAlways') continue;
    let v = patch[k];
    if (k === 'spinDuration') {
      v = parseInt(v, 10);
      if (!Number.isFinite(v)) continue;
      if (!SPIN_DURATIONS.includes(v)) v = nearest(SPIN_DURATIONS, v);
    } else if (k === 'revealMs') {
      v = parseInt(v, 10);
      if (!Number.isFinite(v)) continue;
      if (!REVEAL_OPTIONS.includes(v)) v = nearest(REVEAL_OPTIONS, v);
    } else if (k === 'volume') {
      v = parseFloat(v);
      if (!Number.isFinite(v)) continue;
      v = Math.max(0, Math.min(1, v));
    } else if (k === 'turns') {
      v = parseInt(v, 10);
      if (!Number.isFinite(v)) continue;
      v = Math.max(3, Math.min(12, v));
    } else if (k === 'autoDelay' || k === 'roundPause' || k === 'cyclePause') {
      v = parseInt(v, 10);
      if (!Number.isFinite(v)) continue;
      v = Math.max(0, Math.min(20000, v));
    } else if (k === 'maxCycles') {
      v = parseInt(v, 10);
      if (!Number.isFinite(v)) continue;
      v = Math.max(0, Math.min(999, v));
    } else if (
      k === 'sound' ||
      k === 'confetti' ||
      k === 'fireworks' ||
      k === 'soundSpin' ||
      k === 'soundCelebrate' ||
      k === 'refillWarehouse' ||
      k === 'caseInsensitive'
    ) {
      v = !!v;
    }
    out[k] = v;
  }
  out.maskAlways = true;
  return out;
}

/* ─────────────────────────── Phiên ─────────────────────────── */

export function createSession(staffNames, clients, settings) {
  const cfg = mergeSettings(defaultSettings(), settings);
  const taken = new Set();
  const items = [];
  for (const n of staffNames) {
    let name = '';
    let code = '';
    if (n && typeof n === 'object') {
      name = String(n.name || '').trim();
      code = String(n.station || '').trim();
    } else {
      const p = parseStaffLine(String(n));
      name = p[0];
      code = p[1];
    }
    if (!name) continue;
    code = normStation(code);
    if (code) taken.add(code);
    items.push({ name, station: code });
  }
  const staff = [];
  for (const it of items) {
    if (!it.station) {
      // ① bảng mã đài chuẩn theo tên → ② tuần tự nếu tên lạ
      it.station = pickStation(it.name, taken) || nextStationCode(taken);
      taken.add(it.station.toLowerCase());
    }
    staff.push({ id: uid('st'), name: it.name, station: it.station, total: 0 });
  }
  const now = nowMs();
  return {
    version: VERSION,
    status: staff.length && clients.length ? 'ready' : 'idle',
    staff,
    queue: clients.map((c) => ({ ...c })),
    pool: staff.map((s) => s.id),
    cycle: 1,
    round: 1,
    history: [],
    seq: 0,
    rotation: 0,
    settings: cfg,
    createdAt: now,
    updatedAt: now,
    activeSpin: null,
    auto: false,
    paused: false,
    roundCounts: {},
  };
}

export function isActive(state) {
  return !!(state && Array.isArray(state.staff) && state.staff.length);
}

export function staffById(state, sid) {
  return (state.staff || []).find((s) => s.id === sid) || null;
}

export function remaining(state) {
  return (state && state.queue ? state.queue.length : 0);
}

export function assigned(state) {
  return state && state.history ? state.history.length : 0;
}

export function isComplete(state) {
  return !!state && remaining(state) === 0 && assigned(state) > 0;
}

export function stats(state) {
  if (!isActive(state)) {
    return {
      active: false,
      total: 0,
      assigned: 0,
      left: 0,
      staff: 0,
      cycle: 0,
      round: 0,
      poolSize: 0,
      progress: 0,
    };
  }
  const cur = toInt(state.cycle, 1) || 1;
  const hist = state.history || [];
  let done = 0;
  for (const h of hist) if ((toInt(h.cycle, 1) || 1) === cur) done++;
  const total = done + remaining(state);
  return {
    active: true,
    total,
    assigned: done,
    left: remaining(state),
    staff: state.staff.length,
    cycle: cur,
    round: state.round,
    poolSize: (state.pool || []).length,
    progress: total ? done / total : 0,
  };
}

/* ─────────────────── Chọn & chốt kết quả ─────────────────── */

/** Fisher–Yates xáo trộn tại chỗ bằng crypto (mỗi hoán vị đồng xác suất). */
export function shuffle(list) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    const t = list[i];
    list[i] = list[j];
    list[j] = t;
  }
  return list;
}

export function planSpin(state) {
  if (!isActive(state) || state.status === 'idle') return null;
  if (!state.pool || !state.pool.length || !state.queue || !state.queue.length) return null;
  // Xáo trộn THỨ TỰ lát trên vòng quay mỗi lượt (crypto) → mỗi vòng mỗi lượt
  // nhân viên nằm ở vị trí khác nhau, không còn cảnh "vòng nào cũng giống nhau".
  const wheelIds = shuffle(state.pool.slice());
  const idx = randInt(wheelIds.length);
  const sid = wheelIds[idx];
  const staff = staffById(state, sid);
  if (!staff) return null;
  // Rút ngẫu nhiên 1 khách từ hàng chờ bằng chỉ số đồng đều (O(1)).
  const cidx = randInt(state.queue.length);
  const client = state.queue[cidx];
  return {
    spinId: uid('sp'),
    round: state.round,
    wheelIds,
    wheelNames: wheelIds.map((i) => (staffById(state, i) || {}).name || ''),
    index: idx,
    staffId: sid,
    staffName: staff.name,
    userIndex: cidx,
    user: client.user,
    phone: client.phone || '',
    clientId: client.id,
    staffTotalAfter: staff.total + 1,
    startAt: nowMs(),
  };
}

/**
 * Chốt kết quả vào state (mutate). Trả về sự kiện nghiệp vụ.
 * Tương đương engine.commit_spin.
 */
export function commitSpin(state, plan) {
  if (!state || !plan) return { type: 'rejected', reason: 'no-plan' };
  const ci = state.queue.findIndex((c) => c.user === plan.user && c.id === plan.clientId);
  if (ci < 0) return { type: 'rejected', reason: 'client-taken' };
  if (!state.pool.includes(plan.staffId)) return { type: 'rejected', reason: 'staff-taken' };

  const client = state.queue.splice(ci, 1)[0];
  state.pool = state.pool.filter((id) => id !== plan.staffId);
  const staff = staffById(state, plan.staffId);
  staff.total += 1;
  state.seq += 1;
  const cycleNo = toInt(state.cycle, 1) || 1;

  const rec = {
    seq: state.seq,
    user: client.user,
    phone: client.phone || '',
    staff: staff.name,
    staffId: staff.id,
    station: staff.station || '',
    cycle: cycleNo,
    round: plan.round,
    at: plan.startAt,
  };
  state.history.push(rec);
  const key = String(plan.round);
  state.roundCounts[key] = (state.roundCounts[key] || 0) + 1;

  let type = 'assigned';
  let roundComplete = false;
  if (!state.pool.length) {
    if (state.queue.length) {
      state.round += 1;
      state.pool = state.staff.map((s) => s.id);
      roundComplete = true;
      type = 'round-advanced';
    } else {
      state.status = 'done';
      type = 'session-complete';
    }
  }
  if (!state.queue.length) {
    state.status = 'done';
    type = 'session-complete';
  }
  state.updatedAt = nowMs();
  return {
    type,
    record: rec,
    round: state.round,
    prevRound: plan.round,
    roundComplete,
    sessionComplete: state.status === 'done',
  };
}

/* ─────────────────────── Hình học vòng quay ─────────────────────── */

export function targetAngle(index, size, current, turns = 7, jitter = 0) {
  if (size <= 0) return current;
  const step = TAU / size;
  const base = -((index + 0.5) * step);
  let off = 0;
  if (jitter) {
    const span = step * 0.4;
    off = Math.max(-span, Math.min(span, jitter * span));
  }
  const target = base + off;
  const t = Math.max(1, Math.round(turns));
  const delta = (((target - current) % TAU) + TAU) % TAU;
  return current + t * TAU + delta;
}

export function easeSpin(t) {
  t = Math.max(0, Math.min(1, t));
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/* ─────────────────────────── CSV ─────────────────────────── */

export function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (/^[\s]*[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** dd/mm/yyyy HH:MM:SS theo giờ Việt Nam (UTC+7). */
export function fmtDateTime(ms) {
  const d = new Date(toInt(ms, 0) + 7 * 3600 * 1000);
  return (
    pad2(d.getUTCDate()) +
    '/' +
    pad2(d.getUTCMonth() + 1) +
    '/' +
    d.getUTCFullYear() +
    ' ' +
    pad2(d.getUTCHours()) +
    ':' +
    pad2(d.getUTCMinutes()) +
    ':' +
    pad2(d.getUTCSeconds())
  );
}

export function copyLines(state, cycle = null) {
  if (!state) return [];
  const cur = cycle == null ? toInt(state.cycle, 1) || 1 : toInt(cycle, 1);
  const out = [];
  for (const h of state.history || []) {
    if ((toInt(h.cycle, 1) || 1) !== cur) continue;
    const code = h.station || '';
    out.push(code ? `${h.user} chuyển ${code}` : `${h.user} chuyển ${h.staff}`);
  }
  return out;
}

export function toCsv(state, includePhone = true) {
  let rows = [
    ['STT', 'Username khách', 'Số điện thoại', 'Nhân viên nhận', 'Mã đài', 'Đợt', 'Vòng', 'Thời gian'],
  ];
  (state.history || []).forEach((h, i) => {
    rows.push([
      String(i + 1),
      h.user,
      h.phone || '',
      h.staff,
      h.station || '',
      String(toInt(h.cycle, 1) || 1),
      String(h.round),
      fmtDateTime(h.at),
    ]);
  });
  if (!includePhone) rows = rows.map((r) => [r[0], r[1], r[3], r[4], r[5], r[6], r[7]]);
  let out = '\ufeff';
  for (const r of rows) out += r.map(csvCell).join(',') + '\r\n';
  return out;
}

/* ─────────────────────── Trạng thái công khai ─────────────────────── */

export function staffPublic(state) {
  return (state.staff || []).map((s) => ({
    id: s.id,
    name: s.name,
    station: s.station || '',
    total: s.total,
    inPool: (state.pool || []).includes(s.id),
  }));
}

export function historyPublic(state, limit = null) {
  let hist = state.history || [];
  if (limit) hist = hist.slice(-limit);
  return hist.map((h) => ({
    seq: h.seq,
    user: maskUser(h.user),
    phone: maskPhone(h.phone || ''),
    staff: h.staff,
    station: h.station || '',
    cycle: toInt(h.cycle, 1) || 1,
    round: h.round,
    at: h.at,
  }));
}

export function activeSpinPublic(state) {
  const a = state && state.activeSpin;
  if (!a) return null;
  return {
    spinId: a.spinId,
    startAt: a.startAt,
    duration: a.duration,
    round: a.round,
    wheelIds: a.wheelIds,
    wheelNames: a.wheelNames,
    index: a.index,
    fromRotation: a.fromRotation,
    targetRotation: a.targetRotation,
    user: maskUser(a.user),
    phone: maskPhone(a.phone || ''),
  };
}

export function publicState(state) {
  if (!state) {
    return {
      active: false,
      status: 'idle',
      staff: [],
      history: [],
      stats: stats(null),
      settings: { sound: true },
      cycle: 0,
      round: 0,
      activeSpin: null,
      auto: false,
      paused: false,
      totalHistory: 0,
    };
  }
  const s = state.settings || {};
  return {
    active: isActive(state),
    status: state.status || 'idle',
    staff: staffPublic(state),
    history: historyPublic(state, 300),
    stats: stats(state),
    cycle: toInt(state.cycle, 1) || 1,
    round: state.round || 0,
    activeSpin: activeSpinPublic(state),
    auto: !!state.auto,
    paused: !!state.paused,
    totalHistory: assigned(state),
    settings: {
      sound: s.sound !== false,
      spinDuration: s.spinDuration || 6000,
      revealMs: s.revealMs || 3000,
      confetti: s.confetti !== false,
      fireworks: s.fireworks !== false,
      volume: s.volume == null ? 0.8 : s.volume,
      maskAlways: true,
    },
  };
}

export function adminState(state) {
  if (!state) {
    return {
      active: false,
      status: 'idle',
      staff: [],
      queue: [],
      history: [],
      stats: stats(null),
      settings: defaultSettings(),
      cycle: 0,
      round: 0,
      activeSpin: null,
      auto: false,
      paused: false,
      roundCounts: {},
    };
  }
  return {
    active: isActive(state),
    status: state.status || 'idle',
    staff: staffPublic(state),
    queue: (state.queue || []).map((c) => ({ id: c.id, user: c.user, phone: c.phone || '' })),
    history: (state.history || []).map((h) => ({
      seq: h.seq,
      user: h.user,
      phone: h.phone || '',
      staff: h.staff,
      station: h.station || '',
      cycle: toInt(h.cycle, 1) || 1,
      round: h.round,
      at: h.at,
    })),
    copy: copyLines(state),
    stats: stats(state),
    cycle: toInt(state.cycle, 1) || 1,
    round: state.round || 0,
    settings: state.settings || defaultSettings(),
    activeSpin: state.activeSpin || null,
    auto: !!state.auto,
    paused: !!state.paused,
    roundCounts: state.roundCounts || {},
    createdAt: state.createdAt,
  };
}

export function summary(state, cycle = null) {
  if (!state) return null;
  const cur = cycle == null ? toInt(state.cycle, 1) || 1 : toInt(cycle, 1);
  const hist = (state.history || []).filter((h) => (toInt(h.cycle, 1) || 1) === cur);
  let dur = 0;
  if (hist.length) {
    const last = hist[hist.length - 1];
    const base = state.createdAt == null ? hist[0].at : state.createdAt;
    dur = Math.max(0, Math.floor((last.at - base) / 1000));
  }
  const per = {};
  for (const h of hist) per[h.staffId] = (per[h.staffId] || 0) + 1;
  const byStaff = (state.staff || [])
    .map((s) => ({ name: s.name, station: s.station || '', total: per[s.id] || 0 }))
    .sort((a, b) => (b.total - a.total) || a.name.localeCompare(b.name));
  return {
    cycle: cur,
    totalClients: hist.length,
    staffCount: (state.staff || []).length,
    rounds: hist.length ? Math.max(...hist.map((h) => h.round)) : 0,
    durationSec: dur,
    finishedAt: hist.length ? hist[hist.length - 1].at : null,
    copy: copyLines(state, cur),
    byStaff,
  };
}
