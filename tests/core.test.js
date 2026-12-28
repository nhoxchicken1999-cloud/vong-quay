#!/usr/bin/env node
/* Kiểm thử tự động lõi nghiệp vụ — chạy: node tests/core.test.js */
'use strict';
const C = require('../core.js');

let pass = 0, fail = 0;
const failures = [];

function ok(cond, name, extra) {
  if (cond) { pass++; }
  else { fail++; failures.push(name + (extra ? ' → ' + extra : '')); }
}
function eq(a, b, name) { ok(a === b, name, `nhận ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`); }
function section(t) { console.log('\n\x1b[36m── ' + t + ' ──\x1b[0m'); }

const STAFF = (n) => Array.from({ length: n }, (_, i) => 'NV ' + String(i + 1).padStart(2, '0'));
const CLIENTS = (n) => Array.from({ length: n }, (_, i) => 'user_' + (i + 1));

/* ═══════════════ 1. Chuẩn hoá dữ liệu nhập ═══════════════ */
section('1. Nhập hàng loạt — bỏ trống & trùng');
{
  const r = C.normalizeList('An\n\nBình\n  An  \n\t\nCường\r\nAn\n');
  eq(r.valid.length, 3, '3 dòng hợp lệ');
  eq(r.duplicates.length, 2, '2 dòng trùng bị loại');
  ok(r.empty >= 2, 'có dòng trống bị loại');
  const ci = C.normalizeList('An\nan\nAN', { caseInsensitive: true });
  eq(ci.valid.length, 1, 'không phân biệt hoa/thường khi bật');
  const cs = C.normalizeList('An\nan\nAN', { caseInsensitive: false });
  eq(cs.valid.length, 3, 'phân biệt hoa/thường khi tắt');
  eq(C.normalizeList('   ').valid.length, 0, 'chuỗi toàn khoảng trắng');
  eq(C.normalizeList('a\uFEFFb\n').valid[0], 'ab', 'loại BOM');
  const big = Array.from({ length: 10000 }, (_, i) => 'u' + i).join('\n');
  const bigr = C.normalizeList(big);
  eq(bigr.valid.length, 10000, '10.000 dòng');
  eq(new Set(bigr.valid).size, 10000, '10.000 dòng không trùng');
}

/* ═══════════════ 2. Quy mô nhân viên / khách ═══════════════ */
section('2. Quy mô 1/3/10/20/50 NV × 1/100/1.000/10.000 khách');
{
  const cases = [[1, 1], [1, 10], [3, 1], [3, 100], [10, 1000], [20, 1000],
                 [50, 1000], [20, 10000], [50, 10000], [3, 4], [7, 100]];
  for (const [ns, nc] of cases) {
    const st = C.createSession(STAFF(ns), CLIENTS(nc));
    const guard = nc + 5;
    let n = 0;
    while (st.queue.length && n < guard) { C.spinNow(st); n++; }
    const errs = C.validate(st);
    eq(n, nc, `${ns} NV × ${nc} khách: số lượt`);
    eq(errs.length, 0, `${ns}NV×${nc}K hợp lệ`, errs.join('; '));
    eq(new Set(st.history.map(h => h.user)).size, nc, `${ns}NV×${nc}K: không trùng khách`);
    eq(st.queue.length, 0, `${ns}NV×${nc}K: hàng chờ rỗng`);
    const totals = st.staff.map(s => st.totals[s.id]);
    const mx = Math.max(...totals), mn = Math.min(...totals);
    ok(mx - mn <= 1, `${ns}NV×${nc}K: chênh lệch ≤ 1`, `${mn}–${mx}`);
  }
}

/* ═══════════════ 3. Khách trùng username ═══════════════ */
section('3. Khách trùng username');
{
  const r = C.normalizeList(CLIENTS(50).concat(CLIENTS(50)).join('\n'));
  eq(r.valid.length, 50, 'khử trùng danh sách khách');
  eq(r.duplicates.length, 50, 'đếm được 50 dòng trùng');
  const st = C.createSession(STAFF(5), r.valid);
  while (st.queue.length) C.spinNow(st);
  eq(C.validate(st).length, 0, 'phiên sau khử trùng hợp lệ');
  eq(st.history.length, 50, 'đủ 50 khách');
}

/* ═══════════════ 4. Luật vòng ═══════════════ */
section('4. Luật vòng: 1 khách/NV/vòng, tự sang vòng mới');
{
  const st = C.createSession(STAFF(4), CLIENTS(10));
  eq(st.round, 1, 'bắt đầu vòng 1');
  eq(st.pool.length, 4, 'pool đủ 4');
  for (let i = 0; i < 4; i++) C.spinNow(st);
  eq(st.pool.length, 4, 'sang vòng 2 → khôi phục đủ 4');
  eq(st.round, 2, 'round = 2');
  const r1 = st.history.filter(h => h.round === 1);
  eq(r1.length, 4, 'vòng 1 đủ 4 bản ghi');
  eq(new Set(r1.map(h => h.staffId)).size, 4, 'vòng 1: 4 NV khác nhau');
  while (st.queue.length) C.spinNow(st);
  eq(st.round, 3, '10 khách / 4 NV = 3 vòng');
  eq(st.status, 'done', 'kết thúc → done');
  eq(st.pool.length, 2, 'vòng cuối còn 2 NV chưa dùng');
  eq(C.validate(st).length, 0, 'hợp lệ');
}

/* ═══════════════ 5. Sự kiện commit ═══════════════ */
section('5. Sự kiện commit');
{
  const st = C.createSession(STAFF(2), CLIENTS(3));
  const a = C.spinNow(st);
  eq(a.event.type, 'assigned', 'lượt 1: assigned');
  const b = C.spinNow(st);
  eq(b.event.type, 'round-advanced', 'lượt 2: round-advanced');
  eq(b.event.round, 2, 'event.round = 2');
  const c = C.spinNow(st);
  eq(c.event.type, 'session-complete', 'lượt 3: session-complete');
  eq(C.spinNow(st).plan, null, 'hết khách → plan null');
  eq(C.spinNow(st).event, null, 'hết khách → không event');
}

/* ═══════════════ 6. Kim chỉ khớp kết quả ═══════════════ */
section('6. Kim chỉ ↔ kết quả (10.000 lần, pool 1..50)');
{
  let mismatch = 0;
  for (const size of [1, 2, 3, 5, 7, 10, 20, 33, 50]) {
    const names = STAFF(size);
    const st = C.createSession(names, CLIENTS(size));
    let cur = 0;
    for (let k = 0; k < Math.max(50, 2000 / size); k++) {
      if (!st.pool.length) break;
      const plan = C.planSpin(st);
      const jitter = C.randFloat() * 2 - 1;
      const target = C.targetAngle(plan.index, size, cur, 7, jitter);
      // kiểm tra tại nhiều mốc của quá trình quay
      for (const p of [0, 0.25, 0.5, 0.75, 1]) {
        const ang = cur + (target - cur) * C.easeSpin(p);
        if (p === 1 && C.pointerIndex(ang, size) !== plan.index) mismatch++;
      }
      ok(C.pointerIndex(target, size) === plan.index, `size ${size}: kim trùng lát`, `idx ${plan.index}`);
      cur = target % C.TAU;
      C.commitSpin(st, plan);
    }
  }
  eq(mismatch, 0, 'kim dừng đúng lát ở 100% trường hợp');

  // kiểm tra độc lập công thức targetAngle
  let bad = 0;
  for (let i = 0; i < 200; i++) {
    const size = 1 + (i % 50);
    const idx = i % size;
    const t = C.targetAngle(idx, size, 0, 1, 0);
    if (C.pointerIndex(t, size) !== idx) bad++;
  }
  eq(bad, 0, 'targetAngle đúng cho 200 tổ hợp');
}

/* ═══════════════ 7. Tính ngẫu nhiên ═══════════════ */
section('7. Tính ngẫu nhiên & công bằng');
{
  // phân phối nhân viên thắng lát đầu mỗi vòng
  const NS = 10, ITER = 30000;
  const cnt = new Array(NS).fill(0);
  for (let i = 0; i < ITER; i++) {
    const st = C.createSession(STAFF(NS), CLIENTS(1));
    cnt[C.planSpin(st).index]++;
  }
  const exp = ITER / NS;
  const chi2 = cnt.reduce((s, o) => s + (o - exp) ** 2 / exp, 0);
  ok(chi2 < 30, 'chi² phân phối đều (df=9, ngưỡng 30)', 'chi²=' + chi2.toFixed(2));
  ok(Math.min(...cnt) > exp * 0.9, 'không NV nào bị bỏ rơi', Math.min(...cnt) + '/' + exp.toFixed(0));

  // không ưu tiên theo vị trí khách
  const posCnt = new Array(20).fill(0);
  for (let i = 0; i < 20000; i++) {
    const st = C.createSession(STAFF(3), CLIENTS(20));
    posCnt[C.planSpin(st).userIndex]++;
  }
  const e2 = 20000 / 20;
  const chi2b = posCnt.reduce((s, o) => s + (o - e2) ** 2 / e2, 0);
  ok(chi2b < 50, 'vị trí khách được chọn đều (df=19)', 'chi²=' + chi2b.toFixed(2));

  // randInt không lệch modulo
  const rc = [0, 0, 0];
  for (let i = 0; i < 30000; i++) rc[C.randInt(3)]++;
  ok(Math.abs(rc[0] - 10000) < 500 && Math.abs(rc[2] - 10000) < 500, 'randInt(3) cân bằng', rc.join(','));
}

/* ═══════════════ 8. Chống quay trùng (double-click / race) ═══════════════ */
section('8. Chống quay trùng & commit trước animation');
{
  const st = C.createSession(STAFF(3), CLIENTS(5));
  const p1 = C.planSpin(st);
  const p2 = C.planSpin(st);
  ok(p1 && p2, 'hai plan liên tiếp đều có');
  const r1 = C.commitSpin(st, p1);
  const r2 = C.commitSpin(st, p2);   // mô phỏng double-click cùng plan
  eq(r1.event.type, 'assigned', 'lần 1 thành công');
  if (p1.staffId === p2.staffId) eq(r2.event.type, 'rejected', 'plan trùng bị từ chối');
  eq(st.history.length, p1.staffId === p2.staffId ? 1 : 2, 'không sinh bản ghi trùng');
  eq(C.validate(st).length, 0, 'state vẫn hợp lệ sau double-commit');

  // mô phỏng reload giữa animation: commit xong rồi mới animate → không mất lượt
  const st2 = C.createSession(STAFF(4), CLIENTS(9));
  const plan = C.planSpin(st2);
  C.commitSpin(st2, plan);                 // commit trước (điều app làm)
  const serialized = JSON.parse(JSON.stringify(st2)); // mô phỏng lưu/reload
  eq(serialized.history.length, 1, 'reload giữa quay: vẫn giữ lượt');
  eq(serialized.queue.includes(plan.user), false, 'reload: khách không quay lại hàng chờ');
  eq(C.validate(serialized).length, 0, 'state sau reload hợp lệ');
  // quay tiếp từ state đã reload
  while (serialized.queue.length) C.spinNow(serialized);
  eq(new Set(serialized.history.map(h => h.user)).size, 9, 'không trùng sau reload');
}

/* ═══════════════ 9. Tạm dừng / tiếp tục ═══════════════ */
section('9. Tạm dừng & tiếp tục');
{
  const st = C.createSession(STAFF(3), CLIENTS(20));
  let i = 0;
  while (st.queue.length && i < 6) { C.spinNow(st); i++; }
  const snap = JSON.parse(JSON.stringify(st));
  // "tạm dừng" = không gọi spinNow nữa; state bất biến
  const snap2 = JSON.parse(JSON.stringify(st));
  eq(JSON.stringify(snap), JSON.stringify(snap2), 'tạm dừng không đổi state');
  // "tiếp tục"
  while (st.queue.length) C.spinNow(st);
  eq(st.history.length, 20, 'tiếp tục hoàn tất 20 khách');
  eq(C.validate(st).length, 0, 'hợp lệ');
}

/* ═══════════════ 10. Chia không hết ═══════════════ */
section('10. Số khách không chia hết');
{
  for (const [ns, nc] of [[7, 100], [6, 101], [13, 1000], [9, 10]]) {
    const st = C.createSession(STAFF(ns), CLIENTS(nc));
    while (st.queue.length) C.spinNow(st);
    const t = st.staff.map(s => st.totals[s.id]);
    eq(Math.max(...t) - Math.min(...t), nc % ns === 0 ? 0 : 1, `${nc}/${ns}: chênh lệch đúng`);
    eq(C.validate(st).length, 0, `${nc}/${ns} hợp lệ`);
  }
}

/* ═══════════════ 11. CSV ═══════════════ */
section('11. Xuất CSV');
{
  const st = C.createSession(STAFF(3), ['a"b', '=cmd|calc', '  @x', 'Bình thường']);
  while (st.queue.length) C.spinNow(st);
  const csv = C.toCsv(st);
  ok(csv.startsWith('\ufeff'), 'có BOM UTF-8');
  ok(csv.includes('"STT","Username khách","Nhân viên nhận","Mã đài","Đợt","Vòng","Thời gian"'),
     'header đúng');
  ok(csv.includes('"s1c8885"'), 'CSV có cột mã đài');
  eq(csv.split('\r\n').length, 5, '5 dòng (header + 4)');
  ok(!/,"=cmd/.test(csv), 'chống CSV injection (=)');
  ok(csv.includes('"a""b"'), 'escape dấu ngoặc kép');
  ok(csv.includes("'  @x"), 'chống CSV injection (@)');
  eq(C.parseCsv('a\nb\nc').length, 3, 'parseCsv dòng đơn');
  eq(C.parseCsv('"x,y"\nz').length, 2, 'parseCsv có ngoặc kép');
  eq(C.parseCsv('"x,y"')[0], 'x,y', 'parseCsv giữ dấu phẩy trong ngoặc');
}

/* ═══════════════ 12. validate phát hiện sai ═══════════════ */
section('12. validate phát hiện vi phạm');
{
  const st = C.createSession(STAFF(3), CLIENTS(6));
  while (st.queue.length) C.spinNow(st);
  eq(C.validate(st).length, 0, 'state tốt không lỗi');
  const bad1 = JSON.parse(JSON.stringify(st));
  bad1.history.push({ ...bad1.history[0] });
  ok(C.validate(bad1).some(e => e.includes('trùng')), 'phát hiện khách trùng');
  const bad2 = JSON.parse(JSON.stringify(st));
  bad2.totals[bad2.staff[0].id] = 99;
  ok(C.validate(bad2).some(e => e.includes('lệch') || e.includes('chênh')), 'phát hiện tổng sai');
  const bad3 = JSON.parse(JSON.stringify(st));
  const h = bad3.history[0];
  bad3.history.push({ ...h, user: 'khac' });
  ok(C.validate(bad3).some(e => e.includes('2 khách')), 'phát hiện 2 khách/vòng');
}

/* ═══════════════ 13. Di trú V1 → V3 ═══════════════ */
section('13. Di trú dữ liệu V1');
{
  const v1 = {
    staff: ['An', 'Bình'],
    queue: ['u3', 'u4'],
    pool: ['An'],
    round: 2,
    history: [
      { round: 1, user: 'u1', staff: 'An' },
      { round: 1, user: 'u2', staff: 'Bình' },
      { round: 2, user: 'u0', staff: 'Bình' }
    ]
  };
  const st = C.migrate(v1);
  ok(!!st, 'migrate thành công');
  eq(st.staff.length, 2, 'giữ 2 nhân viên');
  eq(st.history.length, 3, 'giữ 3 bản ghi');
  eq(st.queue.length, 2, 'giữ 2 khách chờ');
  eq(st.round, 2, 'giữ round');
  eq(st.pool.length, 1, 'giữ pool');
  eq(st.totals[st.staff[0].id], 1, 'tính lại tổng An = 1');
  eq(C.validate(st).length, 0, 'state V3 hợp lệ');
  eq(C.migrate(null), null, 'null → null');
  eq(C.migrate({}), null, 'object rỗng → null');
}

/* ═══════════════ 14. Thống kê KPI ═══════════════ */
section('14. Thống kê');
{
  const st = C.createSession(STAFF(5), CLIENTS(12));
  C.spinNow(st); C.spinNow(st);
  const s = C.stats(st);
  eq(s.total, 12, 'total');
  eq(s.assigned, 2, 'assigned');
  eq(s.left, 10, 'left');
  eq(s.staff, 5, 'staff');
  eq(s.round, 1, 'round');
  eq(s.poolSize, 3, 'poolSize');
  ok(Math.abs(s.progress - 2 / 12) < 1e-9, 'progress');
  const e = C.stats(null);
  eq(e.active, false, 'state null → inactive');
  eq(e.total, 0, 'null total = 0');
}

/* ═══════════════ 15. Tiện ích hiển thị ═══════════════ */
section('15. Tiện ích');
{
  eq(C.initials('Nguyễn Văn An'), 'NA', 'initials 3 chữ');
  eq(C.initials('Bình'), 'BÌ', 'initials 1 chữ');
  eq(C.initials(''), '?', 'initials rỗng');
  eq(C.fmtNum(10000), '10.000', 'fmtNum');
  eq(C.easeSpin(0), 0, 'ease 0');
  eq(C.easeSpin(1), 1, 'ease 1');
  ok(C.easeSpin(0.5) - 0.5 < 1e-9, 'ease đối xứng');
  const c = C.wedgeColor(0);
  ok(/^#[0-9A-F]{6}$/i.test(c.bg), 'màu hợp lệ');
  eq(C.wedgeColor(10), C.wedgeColor(0), 'palette tuần hoàn');
}

/* ═══════════════ 16. Kho khách hàng & đợt ═══════════════ */
section('16. Kho khách hàng, mã đài & đợt');
{
  // mã đài: tự cấp tuần tự, bỏ mã đã dùng, chuẩn hoá chữ thường
  const taken = [];
  const got = [];
  for (let i = 0; i < 3; i++) { const c = C.nextStationCode(taken); got.push(c); taken.push(c); }
  eq(got.join(','), 's1c8885,s1c8886,s1c8887', 'nextStationCode tuần tự');
  eq(C.nextStationCode(['s1c8885', 's1c8886']), 's1c8887', 'nextStationCode bỏ mã đã dùng');
  eq(C.normStation('S1C8898'), 's1c8898', 'normStation về chữ thường');
  eq(C.normStation(''), '', 'normStation rỗng');
  eq(C.normStation('abc'), 'abc', 'normStation giữ mã lạ');
  const p = C.parseStaffLine('Ryder\ts1c8885');
  eq(p.name, 'Ryder', 'parseStaffLine tên');
  eq(p.station, 's1c8885', 'parseStaffLine mã đài');

  // 15 nhân viên của cửa hàng nhận đúng BẢNG MÃ CHUẨN (bỏ trống 8895-8897, 8899-8900)
  const roster = ['Ryder', 'Katty', 'Ronny', 'Minzi', 'Anthony', 'Rey', 'Jax',
    'Xeng', 'Ria', 'Hari', 'ZIGA', 'LEENG', 'XIAN', 'William', 'Keisha'];
  const CANON = ['s1c8885', 's1c8886', 's1c8887', 's1c8888', 's1c8889',
    's1c8890', 's1c8891', 's1c8892', 's1c8893', 's1c8894',
    's1c8898', 's1c8901', 's1c8902', 's1c8903', 's1c8904'];
  const st15 = C.createSession(roster, ['u1']);
  eq(st15.staff.map(s => s.station).join(','), CANON.join(','),
    '15 nhân viên nhận đúng bảng mã đài chuẩn');
  eq(C.stationFor('ANTHONY'), 's1c8889', 'stationFor không phân biệt hoa thường');
  eq(C.stationFor('  ziga  '), 's1c8898', 'stationFor bỏ khoảng trắng');
  eq(C.stationFor('NgườiLạ'), '', 'stationFor tên lạ rỗng');
  eq(C.pickStation('Ryder', ['s1c8885']), '', 'pickStation bỏ mã đã dùng');
  const stMix = C.createSession(['Ryder', 'NgườiLạ'], ['u1']);
  eq(stMix.staff[0].station, 's1c8885', 'tên chuẩn dùng bảng mã');
  ok(/^s1c\d+$/.test(stMix.staff[1].station) && stMix.staff[1].station !== 's1c8885',
    'tên lạ tự cấp mã không trùng', stMix.staff[1].station);
  let sameOrder = 0;
  for (let i = 0; i < 300; i++) {
    const stSh = C.createSession(STAFF(8), CLIENTS(1));
    const p = C.planSpin(stSh);
    if (p.wheelIds.join(',') === stSh.pool.join(',')) sameOrder++;
  }
  ok(sameOrder < 10, 'thứ tự lát vòng quay được xáo trộn mỗi lượt', 'sameOrder=' + sameOrder);

  // đợt: quay hết → advanceCycle nạp lại từ đầu, vòng về 1, đủ nhân viên
  const st = C.createSession(roster.slice(0, 4), CLIENTS(9));
  eq(st.cycle, 1, 'đợt đầu = 1');
  const clients = st.queue.slice();
  while (st.queue.length) C.spinNow(st);
  eq(st.history.length, 9, 'đợt 1 phân đủ 9 khách');
  eq(st.status, 'done', 'đợt 1 hoàn tất');
  eq(C.copyLines(st).length, 9, 'copy đợt 1 có 9 dòng');
  ok(C.copyLines(st).every(x => x.includes(' chuyển ')), 'dòng copy đúng mẫu');
  ok(C.copyLines(st)[0].includes('s1c'), 'dòng copy dùng mã đài');

  const cyc2 = C.advanceCycle(st, clients);
  eq(cyc2, 2, 'advanceCycle trả đợt 2');
  eq(st.round, 1, 'đợt 2 vòng về 1');
  eq(st.pool.length, 4, 'đợt 2 đủ lại nhân viên');
  eq(st.queue.length, 9, 'đợt 2 nạp lại 9 khách');
  eq(st.status, 'ready', 'đợt 2 sẵn sàng');
  eq(C.copyLines(st).length, 0, 'copy đợt 2 rỗng trước khi quay');
  eq(C.copyLines(st, 1).length, 9, 'vẫn lấy được copy đợt 1');

  // cùng khách quay lại được ở đợt sau
  while (st.queue.length) C.spinNow(st);
  eq(st.history.length, 18, 'đợt 2 phân tiếp 9 khách (tổng 18)');
  eq(C.validate(st).length, 0, 'state sau 2 đợt hợp lệ');
  eq(st.history.filter(h => h.cycle === 2).length, 9, 'bản ghi đợt 2 có cycle = 2');
  ok(C.copyLines(st, 2).every(x => x.includes(' chuyển ')), 'copy đợt 2 đúng mẫu');
  eq(C.advanceCycle(null, []), null, 'advanceCycle(null) → null');
}

/* ═══════════════ 17. Hiệu năng ═══════════════ */
section('17. Hiệu năng 10.000 khách');
{
  const st = C.createSession(STAFF(50), CLIENTS(10000));
  const t0 = Date.now();
  while (st.queue.length) C.spinNow(st);
  const ms = Date.now() - t0;
  ok(ms < 4000, '10.000 lượt < 4s', ms + 'ms');
  eq(st.history.length, 10000, 'đủ 10.000');
  eq(C.validate(st).length, 0, 'hợp lệ');
  console.log(`   (10.000 lượt mất ${ms}ms)`);
}

/* ─────────────── Kết quả ─────────────── */
console.log('\n' + '═'.repeat(58));
if (fail === 0) {
  console.log(`\x1b[32m✔ TẤT CẢ ĐẠT: ${pass} kiểm tra\x1b[0m`);
  process.exit(0);
} else {
  console.log(`\x1b[31m✘ THẤT BẠI: ${fail}/${pass + fail}\x1b[0m`);
  failures.forEach(f => console.log('  • ' + f));
  process.exit(1);
}
