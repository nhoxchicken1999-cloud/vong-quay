/*!
 * core.js — Vòng quay phân khách · V3 Premium
 * Lõi nghiệp vụ thuần JS (không phụ thuộc DOM) để dùng chung cho Admin,
 * Trang trình chiếu và bộ kiểm thử tự động (Node).
 *
 * Nguyên tắc phân khách (bắt buộc):
 *  1. Mỗi username khách chỉ được phân đúng một lần trong phiên.
 *  2. Mỗi nhân viên chỉ nhận một khách trong mỗi vòng.
 *  3. Nhân viên đã nhận khách bị loại khỏi vòng hiện tại.
 *  4. Hết nhân viên trong vòng → tự động sang vòng mới, khôi phục toàn bộ.
 *  5. Chênh lệch tổng khách giữa các nhân viên tối đa 1.
 *  6. Kết quả thực sự ngẫu nhiên (crypto.getRandomValues).
 *  7. Animation CHỈ thể hiện kết quả đã xác định — kết quả được commit
 *     vào state TRƯỚC khi quay, nên reload giữa lúc quay không sinh trùng.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WheelCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var TAU = Math.PI * 2;
  var VERSION = 3;
  var STORE_KEY = 'customer-wheel-v1'; // giữ nguyên key để tương thích dữ liệu cũ
  var CHANNEL_NAME = 'wheel-display';

  /* ─────────────────────────── Tiện ích ─────────────────────────── */

  var _seq = 0;
  function uid(prefix) {
    _seq = (_seq + 1) % 1e6;
    return (prefix || 'x') + '_' + Date.now().toString(36) + '_' + _seq.toString(36) + '_' +
      Math.random().toString(36).slice(2, 7);
  }

  /** Số ngẫu nhiên đều trong [0, n) — dùng CSPRNG, chống modulo bias. */
  function randInt(n) {
    if (!(n > 0)) return 0;
    var max = Math.floor(0x100000000 / n) * n;
    var g = (typeof crypto !== 'undefined' && crypto.getRandomValues) ? crypto : null;
    if (!g) return Math.floor(Math.random() * n);
    var buf = new Uint32Array(1);
    var guard = 0;
    do { g.getRandomValues(buf); guard++; } while (buf[0] >= max && guard < 10000);
    return buf[0] % n;
  }

  function randFloat() {
    var g = (typeof crypto !== 'undefined' && crypto.getRandomValues) ? crypto : null;
    if (!g) return Math.random();
    var buf = new Uint32Array(1);
    g.getRandomValues(buf);
    return buf[0] / 4294967296;
  }

  var STATION_PREFIX = 's1c';
  var STATION_START = 8885;

  /** Bảng mã đài CHUẨN của cửa hàng (so khớp không phân biệt hoa/thường). */
  var STATION_MAP = Object.freeze({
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
    keisha: 's1c8904'
  });

  /** Mã đài chuẩn theo tên nhân viên (hoặc '' nếu không có trong bảng). */
  function stationFor(name) {
    var k = String(name == null ? '' : name).trim().toLowerCase();
    return k && Object.prototype.hasOwnProperty.call(STATION_MAP, k) ? STATION_MAP[k] : '';
  }

  /** Mã đài chuẩn nếu chưa bị người khác dùng; ngược lại ''. */
  function pickStation(name, taken) {
    var code = stationFor(name);
    if (!code) return '';
    var has = (taken || []).map(function (t) { return String(t).toLowerCase(); }).indexOf(code.toLowerCase()) >= 0;
    return has ? '' : code;
  }

  /** Fisher–Yates xáo trộn tại chỗ bằng crypto (mỗi hoán vị đồng xác suất). */
  function shuffle(list) {
    for (var i = list.length - 1; i > 0; i--) {
      var j = randInt(i + 1);
      var t = list[i];
      list[i] = list[j];
      list[j] = t;
    }
    return list;
  }

  /** Tách mã đài 's1c8898' → { pre: 's1c', num: 8898 }. */
  function stationParts(code) {
    var m = /^([A-Za-z]*\d*[A-Za-z])(\d+)$/.exec(String(code || '').trim());
    return m ? { pre: m[1], num: parseInt(m[2], 10) } : null;
  }

  /** Cấp mã đài kế tiếp, bỏ qua các số đã dùng (8885, 8886…). */
  function nextStationCode(taken) {
    taken = taken || [];
    var base = STATION_START;
    taken.forEach(function (c) {
      var p = stationParts(c);
      if (p && p.pre.toLowerCase() === STATION_PREFIX && p.num >= base) base = p.num + 1;
    });
    var has = function (x) {
      return taken.map(function (t) { return String(t).toLowerCase(); }).indexOf(x) >= 0;
    };
    while (has(STATION_PREFIX + base)) base++;
    return STATION_PREFIX + base;
  }

  /** Chuẩn hoá mã đài về chữ thường: 'S1C8898' → 's1c8898'. */
  function normStation(code) {
    var s = String(code || '').trim();
    if (!s) return '';
    var p = stationParts(s);
    return p ? (p.pre.toLowerCase() + p.num) : s.toLowerCase();
  }

  /** 'Tên<TAB>mã' / 'Tên, mã' → { name, station }. */
  function parseStaffLine(line) {
    var s = String(line || '').trim();
    if (!s) return { name: '', station: '' };
    var i = Math.max(s.lastIndexOf('\t'), s.lastIndexOf(','), s.lastIndexOf(';'));
    if (i > 0) return { name: s.slice(0, i).trim(), station: s.slice(i + 1).trim() };
    return { name: s, station: '' };
  }

  /** Chuẩn hoá danh sách nhập hàng loạt: bỏ dòng trống, bỏ trùng (giữ thứ tự). */
  function normalizeList(text, opts) {
    opts = opts || {};
    var caseInsensitive = !!opts.caseInsensitive;
    var raw = String(text == null ? '' : text).split(/\r?\n/);
    var seen = Object.create(null);
    var valid = [];
    var duplicates = [];
    var empty = 0;
    for (var i = 0; i < raw.length; i++) {
      var v = raw[i].replace(/\uFEFF/g, '').trim();
      if (!v) { empty++; continue; }
      var k = caseInsensitive ? v.toLowerCase() : v;
      if (seen[k]) { duplicates.push(v); continue; }
      seen[k] = 1;
      valid.push(v);
    }
    return { valid: valid, duplicates: duplicates, empty: empty, total: raw.length };
  }

  /* ─────────────────────── Trạng thái & phiên ─────────────────────── */

  function emptySettings() {
    return {
      sound: true,
      spinDuration: 6000,  // ms — tổng thời gian quay
      revealMs: 3000,      // ms — thời gian popup công bố
      turns: 7,            // số vòng quay tối thiểu
      autoDelay: 1500,     // ms — nghỉ giữa 2 lượt ở chế độ tự động
      roundPause: 3800,    // ms — thời gian đếm ngược sang vòng mới
      cyclePause: 6000,    // ms — nghỉ giữa 2 đợt (khi nạp lại kho)
      confetti: true,
      fireworks: true,
      soundSpin: true,
      soundCelebrate: true,
      volume: 0.8,
      caseInsensitive: false,
      maskAlways: true,    // luôn bật, không cho tắt
      refillWarehouse: false, // hết danh sách khách → DỪNG, hiện tổng kết
      maxCycles: 1          // 0 = không giới hạn số đợt
    };
  }

  function createSession(staffNames, clientNames, settings) {
    var s = Object.assign(emptySettings(), settings || {});
    var taken = [];
    var staff = staffNames.map(function (n) {
      var p = parseStaffLine(n);
      p.station = normStation(p.station);
      if (p.station) taken.push(p.station);
      return { id: uid('st'), name: p.name, station: p.station, total: 0 };
    });
    staff.forEach(function (x) {
      if (!x.station) {
        // ① bảng mã đài chuẩn theo tên → ② tuần tự nếu tên lạ
        x.station = pickStation(x.name, taken) || nextStationCode(taken);
        taken.push(x.station);
      }
    });
    var totals = Object.create(null);
    staff.forEach(function (x) { totals[x.id] = 0; });
    return {
      version: VERSION,
      status: staff.length && clientNames.length ? 'ready' : 'idle',
      staff: staff,
      totals: totals,
      queue: clientNames.slice(),
      pool: staff.map(function (x) { return x.id; }),
      cycle: 1,
      round: 1,
      history: [],
      seq: 0,
      settings: s,
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
  }

  /** Hết đợt → nạp lại kho từ đầu, vòng về 1, đủ lại toàn bộ nhân viên. */
  function advanceCycle(state, clientNames) {
    if (!state || !state.staff || !state.staff.length) return null;
    state.cycle = (state.cycle || 1) + 1;
    state.round = 1;
    state.pool = state.staff.map(function (x) { return x.id; });
    state.queue = (clientNames || []).slice();
    state.status = state.queue.length ? 'ready' : 'idle';
    state.updatedAt = Date.now();
    return state.cycle;
  }

  /** Danh sách 'COPY TOÀN BỘ': 'hoang0093 chuyển s1c8898'. */
  function copyLines(state, cycle) {
    var cur = cycle || (state && state.cycle) || 1;
    return (state && state.history ? state.history : [])
      .filter(function (h) { return (h.cycle || 1) === cur; })
      .map(function (h) {
        return h.user + ' chuyển ' + (h.station || h.staff);
      });
  }

  function isActive(state) {
    return !!(state && state.staff && state.staff.length);
  }

  function remaining(state) {
    return state && state.queue ? state.queue.length : 0;
  }

  function assigned(state) {
    return state && state.history ? state.history.length : 0;
  }

  function totalClients(state) {
    return assigned(state) + remaining(state);
  }

  function isComplete(state) {
    return !!state && state.queue.length === 0 && state.history.length > 0;
  }

  function staffById(state, id) {
    for (var i = 0; i < state.staff.length; i++) if (state.staff[i].id === id) return state.staff[i];
    return null;
  }

  function counts(state) {
    var out = Object.create(null);
    state.staff.forEach(function (x) { out[x.id] = state.totals[x.id] || 0; });
    return out;
  }

  /** Thống kê tổng hợp cho KPI + kiểm thử. */
  function stats(state) {
    if (!isActive(state)) {
      return { active: false, total: 0, assigned: 0, left: 0, staff: 0, round: 0, poolSize: 0, progress: 0 };
    }
    var total = totalClients(state);
    var done = assigned(state);
    return {
      active: true,
      total: total,
      assigned: done,
      left: remaining(state),
      staff: state.staff.length,
      round: state.round,
      poolSize: state.pool.length,
      progress: total ? done / total : 0
    };
  }

  /* ─────────────────────── Chọn & chốt kết quả ─────────────────────── */

  /**
   * Lập kế hoạch quay: chọn ngẫu nhiên nhân viên còn trong vòng và một khách.
   * KHÔNG thay đổi state. Trả về null nếu không thể quay.
   */
  function planSpin(state) {
    if (!state || state.status === 'idle') return null;
    if (!state.pool.length || !state.queue.length) return null;
    // Xáo trộn thứ tự lát trên vòng quay mỗi lượt (crypto) → vị trí nhân viên
    // luôn đổi mỗi vòng, không còn "vòng nào cũng giống nhau".
    var wheelIds = shuffle(state.pool.slice());
    var idx = randInt(wheelIds.length);
    var staffId = wheelIds[idx];
    var staff = staffById(state, staffId);
    if (!staff) return null;
    // Rút ngẫu nhiên 1 khách từ hàng chờ bằng chỉ số đồng đều (O(1)).
    var userIdx = randInt(state.queue.length);
    var user = state.queue[userIdx];
    return {
      token: uid('tk'),
      round: state.round,
      wheelIds: wheelIds,
      wheelNames: wheelIds.map(function (id) { return staffById(state, id).name; }),
      index: idx,
      staffId: staffId,
      staffName: staff.name,
      userIndex: userIdx,
      user: user,
      staffTotalAfter: (state.totals[staffId] || 0) + 1
    };
  }

  /**
   * Chốt kết quả đã lập vào state (mutate + trả về state).
   * Gọi TRƯỚC khi chạy animation để đảm bảo không phân trùng khi reload.
   * Trả về { state, event } với event mô tả vòng mới / kết thúc phiên.
   */
  function commitSpin(state, plan) {
    if (!state || !plan) return { state: state, event: null };
    var qi = state.queue.indexOf(plan.user);
    if (qi < 0) return { state: state, event: { type: 'rejected', reason: 'client-taken' } };
    var pi = state.pool.indexOf(plan.staffId);
    if (pi < 0) return { state: state, event: { type: 'rejected', reason: 'staff-taken' } };

    state.queue.splice(qi, 1);
    state.pool.splice(pi, 1);
    state.totals[plan.staffId] = (state.totals[plan.staffId] || 0) + 1;
    state.seq = (state.seq || 0) + 1;
    state.cycle = state.cycle || 1;

    var rec = {
      seq: state.seq,
      user: plan.user,
      staff: plan.staffName,
      staffId: plan.staffId,
      station: staffById(state, plan.staffId).station || '',
      cycle: state.cycle,
      round: plan.round,
      at: Date.now()
    };
    state.history.push(rec);

    var event = { type: 'assigned', record: rec };
    if (!state.pool.length) {
      if (state.queue.length) {
        state.round += 1;
        state.pool = state.staff.map(function (x) { return x.id; });
        event.type = 'round-advanced';
        event.round = state.round;
      }
    }
    // Hết khách luôn thắng mọi loại sự kiện (kể cả vòng chưa tròn)
    if (!state.queue.length) {
      state.status = 'done';
      event.type = 'session-complete';
    }
    state.updatedAt = Date.now();
    return { state: state, event: event };
  }

  /** Chốt luôn: lập kế hoạch + commit trong một bước. */
  function spinNow(state) {
    var plan = planSpin(state);
    if (!plan) return { state: state, plan: null, event: null };
    var res = commitSpin(state, plan);
    return { state: res.state, plan: plan, event: res.event };
  }

  function resetSession() {
    return null;
  }

  /* ───────────────────────── Hình học vòng quay ───────────────────────── */

  /**
   * Góc đích để kim chỉ (ở đỉnh, -90°) dừng đúng tâm lát `index`.
   * Công thức: wedge i có tâm = -90° + (i+0.5)*step + rotation.
   * Cần rotation ≡ -(i+0.5)*step (mod 2π) để kim trùng tâm lát.
   * Thêm độ lệch nhỏ (trong biên lát) cho tự nhiên.
   */
  function wedgeStep(size) {
    return size > 0 ? TAU / size : TAU;
  }

  function targetAngle(index, size, current, turns, jitter) {
    var step = wedgeStep(size);
    var base = -((index + 0.5) * step);
    var off = 0;
    if (typeof jitter === 'number' && jitter !== 0) {
      // jitter chỉ được nằm trong ±40% bề rộng lát (nửa biên là ±50%)
      // để kim chắc chắn dừng trong đúng lát của người thắng.
      var span = step * 0.4;
      off = Math.max(-span, Math.min(span, jitter * span));
    }
    var target = base + off;
    var t = typeof turns === 'number' ? Math.max(1, Math.round(turns)) : 6;
    var cur = typeof current === 'number' ? current : 0;
    var delta = ((target - cur) % TAU + TAU) % TAU;
    return cur + t * TAU + delta;
  }

  /**
   * Hàm ngược: với góc quay `rot`, kim chỉ đang nằm ở lát nào?
   * Chuẩn hoá `rot` về [0, 2π) trước khi chia lát và dùng epsilon nhỏ để
   * triệt tiêu sai số dấu phẩy động khi góc quay lớn (nhiều vòng).
   */
  function pointerIndex(rot, size) {
    if (!(size > 0)) return 0;
    var step = TAU / size;
    var r = rot - Math.floor(rot / TAU) * TAU; // [0, 2π)
    var u = -r / step;                          // chỉ số lát (liên tục)
    u = ((u % size) + size) % size;
    return Math.floor(u + 1e-9) % size;
  }

  /** Easing: chậm – nhanh – chậm tự nhiên (easeInOutCubic). */
  function easeSpin(t) {
    t = Math.max(0, Math.min(1, t));
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  /* ───────────────────────── Bảng màu lát vòng quay ───────────────────────── */

  var WEDGE_PALETTE = [
    { bg: '#2563EB', fg: '#FFFFFF', deep: '#1D4ED8' },
    { bg: '#0EA5A4', fg: '#FFFFFF', deep: '#0B7C7B' },
    { bg: '#7C3AED', fg: '#FFFFFF', deep: '#6527C6' },
    { bg: '#EA580C', fg: '#FFFFFF', deep: '#C2410C' },
    { bg: '#DB2777', fg: '#FFFFFF', deep: '#BE185D' },
    { bg: '#0D9488', fg: '#FFFFFF', deep: '#0F766E' },
    { bg: '#4F46E5', fg: '#FFFFFF', deep: '#4338CA' },
    { bg: '#D97706', fg: '#FFFFFF', deep: '#B45309' },
    { bg: '#0891B2', fg: '#FFFFFF', deep: '#0E7490' },
    { bg: '#9333EA', fg: '#FFFFFF', deep: '#7E22CE' }
  ];

  function wedgeColor(i) {
    return WEDGE_PALETTE[((i % WEDGE_PALETTE.length) + WEDGE_PALETTE.length) % WEDGE_PALETTE.length];
  }

  /* ───────────────────────── Xuất CSV ───────────────────────── */

  function csvCell(v) {
    var s = String(v == null ? '' : v);
    // chống CSV injection
    if (/^[\s]*[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function toCsv(state) {
    var rows = [['STT', 'Username khách', 'Nhân viên nhận', 'Mã đài', 'Đợt', 'Vòng', 'Thời gian']];
    (state && state.history ? state.history : []).forEach(function (h, i) {
      rows.push([i + 1, h.user, h.staff, h.station || '', h.cycle || 1, h.round,
        new Date(h.at).toLocaleString('vi-VN')]);
    });
    return '\ufeff' + rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n');
  }

  /** Phân tích CSV import (1 cột hoặc nhiều cột — lấy cột đầu). */
  function parseCsv(text) {
    var out = [];
    String(text || '').split(/\r?\n/).forEach(function (line) {
      if (!line.trim()) return;
      var first = line;
      if (line.indexOf(',') >= 0) {
        // tách cột đầu, có hỗ trợ dấu ngoặc kép
        var m = /^\s*"((?:[^"]|"")*)"/.exec(line);
        first = m ? m[1].replace(/""/g, '"') : line.split(',')[0];
      }
      first = first.replace(/^\ufeff/, '').trim();
      if (first) out.push(first);
    });
    return out;
  }

  /* ───────────────────────── Kiểm tra toàn vẹn ───────────────────────── */

  /** Trả về mảng lỗi (rỗng = hợp lệ). Dùng cho kiểm thử & tự chẩn đoán. */
  function validate(state) {
    var errs = [];
    if (!state) return errs;
    if (!Array.isArray(state.staff) || !Array.isArray(state.queue) || !Array.isArray(state.history)) {
      return ['cấu trúc state không hợp lệ'];
    }
    var cur = state.cycle || 1;
    // trùng khách xét theo từng ĐỢT (cùng username có thể quay lại ở đợt sau)
    var seenUsers = Object.create(null);
    state.history.forEach(function (h, i) {
      var key = (h.cycle || 1) + '|' + h.user;
      if (seenUsers[key]) errs.push('khách trùng trong đợt: ' + h.user + ' (bản ghi ' + (i + 1) + ')');
      seenUsers[key] = 1;
    });
    state.queue.forEach(function (u) {
      if (seenUsers[cur + '|' + u]) errs.push('khách trùng giữa lịch sử và hàng chờ: ' + u);
    });
    // mỗi vòng mỗi nhân viên tối đa 1
    var perRound = Object.create(null);
    state.history.forEach(function (h) {
      var k = (h.cycle || 1) + '|' + h.round + '|' + h.staffId;
      perRound[k] = (perRound[k] || 0) + 1;
      if (perRound[k] > 1) errs.push('nhân viên nhận 2 khách trong vòng ' + h.round + ': ' + h.staff);
    });
    // tổng khớp: suy ra từ HISTORY (tích lũy mọi đợt) rồi so với state.totals
    // — không dùng counts() vì nó đọc state.totals, so với chính nó thì vô nghĩa.
    var histTotals = Object.create(null);
    state.history.forEach(function (h) {
      histTotals[h.staffId] = (histTotals[h.staffId] || 0) + 1;
    });
    state.staff.forEach(function (st) {
      if ((histTotals[st.id] || 0) !== (state.totals[st.id] || 0)) {
        errs.push('lệch tổng của ' + st.name);
      }
    });
    // Cân bằng chỉ xét TRONG TỪNG ĐỢT — tích lũy qua nhiều đợt có thể lệch > 1
    // mà vẫn hoàn toàn hợp lệ (mỗi đợt chia đều riêng).
    var perCycle = Object.create(null);
    state.history.forEach(function (h) {
      var cy = h.cycle || 1;
      var box = perCycle[cy] || (perCycle[cy] = Object.create(null));
      box[h.staffId] = (box[h.staffId] || 0) + 1;
    });
    Object.keys(perCycle).forEach(function (cy) {
      var box = perCycle[cy];
      var vals = state.staff.map(function (st) { return box[st.id] || 0; });
      if (!vals.length) return;
      var mx = Math.max.apply(null, vals), mn = Math.min.apply(null, vals);
      if (mx - mn > 1) {
        errs.push('chênh lệch tổng đợt ' + cy + ' vượt 1 (' + mn + '–' + mx + ')');
      }
    });
    return errs;
  }

  /* ───────────────────────── Di trú dữ liệu cũ ───────────────────────── */

  function migrate(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.version === VERSION && Array.isArray(raw.staff) && raw.staff.length &&
        typeof raw.staff[0] === 'object') {
      raw.settings = Object.assign(emptySettings(), raw.settings || {});
      if (!raw.totals) {
        raw.totals = Object.create(null);
        raw.staff.forEach(function (x) { raw.totals[x.id] = 0; });
        raw.history.forEach(function (h) { raw.totals[h.staffId] = (raw.totals[h.staffId] || 0) + 1; });
      }
      if (!raw.seq) raw.seq = raw.history.length;
      if (!raw.status) raw.status = raw.queue.length ? 'ready' : 'done';
      raw.cycle = raw.cycle || 1;
      // bổ sung mã đài cho staff/history cũ
      var taken = raw.staff.filter(function (x) { return x.station; }).map(function (x) { return x.station; });
      raw.staff.forEach(function (x) {
        if (!x.station) { x.station = pickStation(x.name, taken) || nextStationCode(taken); taken.push(x.station); }
      });
      raw.history.forEach(function (h) {
        h.cycle = h.cycle || 1;
        if (!h.station) {
          var s3 = raw.staff.filter(function (x) { return x.id === h.staffId; })[0];
          h.station = s3 ? s3.station : '';
        }
      });
      return raw;
    }
    // dữ liệu V1: { staff:[tên], queue:[user], pool:[tên], round, history:[{round,user,staff}] }
    if (Array.isArray(raw.staff) && typeof raw.staff[0] === 'string') {
      var names = raw.staff.slice();
      var st = createSession(names, (raw.queue || []).slice(), emptySettings());
      (raw.history || []).forEach(function (h, i) {
        var s2 = st.staff.filter(function (x) { return x.name === h.staff; })[0];
        st.history.push({
          seq: i + 1, user: h.user, staff: h.staff, staffId: s2 ? s2.id : null,
          round: h.round || 1, at: Date.now() - (raw.history.length - i) * 1000
        });
        if (s2) st.totals[s2.id] = (st.totals[s2.id] || 0) + 1;
      });
      st.seq = st.history.length;
      st.round = raw.round || 1;
      st.pool = st.staff.filter(function (x) {
        return (raw.pool || []).indexOf(x.name) >= 0;
      }).map(function (x) { return x.id; });
      if (!st.pool.length) st.pool = st.staff.map(function (x) { return x.id; });
      st.status = st.queue.length ? 'ready' : 'done';
      return st;
    }
    return null;
  }

  /* ───────────────────────── Định dạng hiển thị ───────────────────────── */

  function fmtNum(n) {
    return (n || 0).toLocaleString('vi-VN');
  }

  function fmtTime(ts) {
    var d = new Date(ts);
    var p = function (v) { return String(v).padStart(2, '0'); };
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  function initials(name) {
    var parts = String(name || '?').trim().split(/\s+/);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  return {
    VERSION: VERSION,
    STORE_KEY: STORE_KEY,
    CHANNEL_NAME: CHANNEL_NAME,
    TAU: TAU,
    uid: uid,
    randInt: randInt,
    randFloat: randFloat,
    normalizeList: normalizeList,
    emptySettings: emptySettings,
    STATION_MAP: STATION_MAP,
    stationFor: stationFor,
    pickStation: pickStation,
    shuffle: shuffle,
    stationParts: stationParts,
    nextStationCode: nextStationCode,
    normStation: normStation,
    parseStaffLine: parseStaffLine,
    createSession: createSession,
    advanceCycle: advanceCycle,
    copyLines: copyLines,
    isActive: isActive,
    remaining: remaining,
    assigned: assigned,
    totalClients: totalClients,
    isComplete: isComplete,
    staffById: staffById,
    counts: counts,
    stats: stats,
    planSpin: planSpin,
    commitSpin: commitSpin,
    spinNow: spinNow,
    resetSession: resetSession,
    wedgeStep: wedgeStep,
    targetAngle: targetAngle,
    pointerIndex: pointerIndex,
    easeSpin: easeSpin,
    WEDGE_PALETTE: WEDGE_PALETTE,
    wedgeColor: wedgeColor,
    toCsv: toCsv,
    parseCsv: parseCsv,
    validate: validate,
    migrate: migrate,
    fmtNum: fmtNum,
    fmtTime: fmtTime,
    initials: initials
  };
});
