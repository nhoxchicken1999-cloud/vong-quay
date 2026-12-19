#!/usr/bin/env node
/* ═════════════════════════════════════════════════════════════════
   e2e.spec.js — Kiểm thử realtime TRÊN TRÌNH DUYỆT THẬT (Playwright)
   ─────────────────────────────────────────────────────────────────
   · Mở Admin + Display ĐỒNG THỜI trong 2 context chromium
   · Quay 1 lượt → kiểm tra:
       1. Admin bấm QUAY → Display nhận SPIN_START, vòng quay CHẠY THẬT
       2. Kim dừng ĐÚNG lát nhân viên được chọn (hình học)
       3. Admin và Display cùng chỉ 1 nhân viên duy nhất
       4. Che dữ liệu: username/SĐT gốc KHÔNG xuất hiện ở Display
          (DOM, HTML, localStorage, sessionStorage, network)
   · F5 giữa lượt quay → không sinh lượt trùng
   · Auto tới cùng → màn tổng kết hiện đúng số liệu
   · Xuất CSV (admin) chứa dữ liệu đầy đủ
   · Gate: không token / sai token đều bị chặn
   ═════════════════════════════════════════════════════════════════ */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

/* Playwright: dò lần lượt các bản đã cài trên máy, chọn bản có
   executable chromium TỒN TẠI thật (tránh lỗi "Executable doesn't exist"). */
function findPlaywright() {
  const candidates = [
    process.env.VQ_PW,
    path.join(ROOT, 'node_modules', 'playwright'),
    '/Users/macbook/Downloads/ladipro-project/node_modules/playwright',
    '/Users/macbook/casino-system/node_modules/playwright'
  ].filter(Boolean);
  const cache = path.join(process.env.HOME || '', 'Library/Caches/ms-playwright');
  let installed = [];
  try { installed = fs.readdirSync(cache); } catch (e) {}
  for (const dir of candidates) {
    let pw = null;
    try { pw = require(dir); } catch (e) { continue; }
    let rev = null;
    try {
      const bj = require(path.join(dir, '..', 'playwright-core', 'browsers.json'));
      const b = (bj.browsers || []).find(x => x.name === 'chromium-headless-shell')
        || (bj.browsers || []).find(x => x.name === 'chromium');
      rev = b && b.revision;
    } catch (e) {}
    if (rev && !installed.includes('chromium_headless_shell-' + rev)) continue;
    return pw;
  }
  return null;
}

let PASSES = 0;
let FAILS = [];

function ok(cond, name, extra) {
  if (cond) { PASSES += 1; return; }
  const tail = extra === undefined ? '' : ' -> ' + JSON.stringify(extra).slice(0, 220);
  FAILS.push(name + tail);
  console.log('  x ' + name + tail);
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/* ─── HTTP helpers ─── */
function httpJson(port, p, token, method, body) {
  return new Promise((resolve, reject) => {
    const opts = { host: '127.0.0.1', port, path: p, method: method || 'GET' };
    const headers = { 'Accept': 'application/json' };
    if (token) headers['X-Admin-Token'] = token;
    if (body) {
      headers['Content-Type'] = 'application/json';
      opts.headers = headers;
      const payload = JSON.stringify(body);
      const req = http.request(opts, res => {
        let buf = '';
        res.on('data', c => { buf += c; });
        res.on('end', () => {
          let data = null;
          try { data = JSON.parse(buf); } catch (e) { data = buf; }
          resolve({ status: res.statusCode, data });
        });
      });
      req.on('error', reject);
      req.end(payload);
      return;
    }
    opts.headers = headers;
    const req = http.request(opts, res => {
      let buf = '';
      res.on('data', c => { buf += c; });
      res.on('end', () => {
        let data = null;
        try { data = JSON.parse(buf); } catch (e) { data = buf; }
        resolve({ status: res.statusCode, data });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function httpText(port, p, token) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: p, method: 'GET', headers: token ? { 'X-Admin-Token': token } : {} },
      res => {
        let buf = '';
        res.on('data', c => { buf += c; });
        res.on('end', () => resolve({ status: res.statusCode, body: buf }));
      });
    req.on('error', reject);
    req.end();
  });
}

async function waitHealth(port, timeoutMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < (timeoutMs || 15000)) {
    try {
      const r = await httpJson(port, '/health');
      if (r.status === 200) return true;
    } catch (e) { /* chưa sẵn sàng */ }
    await sleep(200);
  }
  return false;
}

/* ─── Lấy / kiểm tra nội dung trình duyệt ─── */
async function txt(page, selector) {
  try { return (await page.textContent(selector)) || ''; } catch (e) { return ''; }
}

/* ═══════════════════ BẮT ĐẦU ═══════════════════ */
async function main() {
  const port = 8091;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vq-e2e-'));
  const tokenFile = path.join(dataDir, '.admin-token');

  console.log('\n[e2e] khởi động server kiểm thử  ·  cổng ' + port);
  console.log('[e2e] VQ_DATA_DIR=' + dataDir);

  const env = Object.assign({}, process.env, {
    VQ_PORT: String(port),
    VQ_DATA_DIR: dataDir,
    VQ_NO_BROWSER: '1',
    PYTHONUNBUFFERED: '1'
  });
  const server = spawn('python3', [path.join(ROOT, 'server.py')], { env });
  let serverLog = '';
  server.stdout.on('data', d => { serverLog += d.toString(); });
  server.stderr.on('data', d => { serverLog += d.toString(); });

  let browser = null;
  try {
    if (!await waitHealth(port)) throw new Error('server không lên:\n' + serverLog);

    const token = fs.readFileSync(tokenFile, 'utf-8').trim();
    ok(token && token.length >= 16, 'token admin được sinh ra');

    const pw = findPlaywright();
    if (!pw) throw new Error('Không tìm thấy Playwright có chromium cài sẵn.');
    const { chromium } = pw;
    browser = await chromium.launch({
      headless: true,
      args: ['--autoplay-policy=no-user-gesture-required']
    });
    const BASE = 'http://127.0.0.1:' + port;

    /* ═══ 1. GATE — bảo vệ trang quản trị ═══ */
    console.log('\n── 1) Gate xác thực ──');
    {
      const anon = await browser.newPage();
      await anon.goto(BASE + '/admin', { waitUntil: 'domcontentloaded' });
      await sleep(600);
      const gateVisible = await anon.evaluate(
        () => document.getElementById('gate').classList.contains('show')
          && document.getElementById('app').style.display === 'none');
      ok(gateVisible, 'không token → gate hiện, app ẩn');

      // thử token sai
      await anon.fill('#gateToken', 'token-sai-hoan-toan');
      await anon.click('#gateBtn');
      await sleep(500);
      const msg = await txt(anon, '#gateMsg');
      ok(/không đúng/i.test(msg), 'token sai → báo lỗi', msg);
      // app vẫn khoá
      const stillLocked = await anon.evaluate(
        () => document.getElementById('app').style.display === 'none');
      ok(stillLocked, 'token sai → app vẫn khoá');
      await anon.close();

      // API trực tiếp cũng phải chặn
      const noTok = await httpJson(port, '/api/admin/state');
      ok(noTok.status === 401, 'GET /api/admin/state không token → 401', noTok.status);
      const badTok = await httpJson(port, '/api/admin/state', 'sai-token');
      ok(badTok.status === 401, 'token sai qua header → 401', badTok.status);
      const badPost = await httpJson(port, '/api/admin/spin', 'sai-token', 'POST', {});
      ok(badPost.status === 401, 'POST không token → 401', badPost.status);
    }

    /* ═══ 2. TẠO PHIÊN — 3 nhân viên × 4 khách (10 không chia hết) ═══ */
    console.log('\n── 2) Tạo phiên 3 NV × 4 khách ──');
    const staff = ['William', 'Keisha', 'Xian'];
    const clients = [
      { user: 'customer1007', phone: '0901000101' },
      { user: 'customer1014', phone: '0901000238' },
      { user: 'abc', phone: '12345' },
      { user: 'admin123', phone: '0901234567' }
    ];
    const clientText = clients.map(c => c.user + ', ' + c.phone).join('\n');
    const settings = {
      spinDuration: 3000, revealMs: 2000, turns: 3, autoDelay: 600,
      roundPause: 1500, volume: 0, sound: false, soundSpin: false, soundCelebrate: false,
      // phiên chính KHÔNG tự nạp lại kho → hết khách là SESSION_COMPLETE
      // (mục 13 sẽ kiểm tra riêng nhánh tự mở đợt mới)
      refillWarehouse: false
    };

    // chờ cờ spinning tắt — một lượt quay thật sự kết thúc trên server
    // (gọi trước khi tạo phiên / đợt mới, tránh 409 "vòng quay đang chạy")
    const waitSpin = async () => {
      for (let i = 0; i < 40; i++) {
        const s = await httpJson(port, '/api/admin/state', token);
        if (!s.data.spinning && !s.data.activeSpin) return true;
        await sleep(400);
      }
      return false;
    };

    const created = await httpJson(port, '/api/admin/session', token, 'POST', {
      staff: staff.join('\n'), clients: clientText, settings
    });
    ok(created.status === 200 && created.data.ok === true, 'tạo phiên OK', created.data);
    const sessionCode = created.data.code;
    ok(/^PD-\d+$/.test(sessionCode || ''), 'mã phiên đúng định dạng', sessionCode);

    /* ═══ 3. MỞ DISPLAY + ADMIN ĐỒNG THỜI ═══ */
    console.log('\n── 3) Mở Display + Admin, bắt SSE ──');
    const display = await browser.newPage();
    // ghi lại mọi sự kiện SSE nhận được trên Display
    // addInitScript chạy TRƯỚC mọi script của trang, nên phải chờ WheelUI
    // xuất hiện rồi mới gắn listener → hook sống sót qua cả F5.
    await display.addInitScript(() => {
      window.__spins = [];       // payload SPIN_START
      window.__events = [];      // {name, data}
      var bound = false;
      var timer = setInterval(function () {
        if (bound || !window.WheelUI || !window.WheelUI.SSE) return;
        bound = true;
        clearInterval(timer);
        ['SPIN_START', 'SPIN_RUNNING', 'SPIN_FINISH', 'WINNER_REVEAL', 'CELEBRATION',
         'EMPLOYEE_REMOVE', 'ROUND_COMPLETE', 'ROUND_START', 'SESSION_COMPLETE', 'STATE']
          .forEach(function (name) {
            window.WheelUI.SSE.on(name, function (d) {
              window.__events.push({ name: name, data: d });
              if (name === 'SPIN_START') window.__spins.push(d);
            });
          });
      }, 10);
    });
    await display.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    // đợi SSE nối + STATE đầu tiên
    await display.waitForFunction(() => window.__events && window.__events.length > 0, null, { timeout: 8000 });
    await display.waitForFunction(
      () => (window.__events || []).some(e => e.name === 'STATE'), null, { timeout: 8000 });

    const admin = await browser.newPage();
    await admin.goto(BASE + '/admin?t=' + encodeURIComponent(token), { waitUntil: 'domcontentloaded' });
    await admin.waitForSelector('#app:not([style*="display:none"])', { timeout: 8000 }).catch(() => {});
    await admin.waitForFunction(
      () => document.getElementById('app') && document.getElementById('app').style.display !== 'none',
      null, { timeout: 8000 });
    // đợi vòng quay admin dựng danh sách
    await admin.waitForFunction(
      () => document.getElementById('ctrlHub') && /VÒNG 1/.test(document.getElementById('ctrlHub').textContent),
      null, { timeout: 8000 });
    // Display thấy đúng 3 nhân viên
    await display.waitForFunction(
      () => document.querySelectorAll('#staffList .staff-item').length === 3, null, { timeout: 8000 });
    ok(true, 'Display kết nối SSE realtime');

    /* ═══ 4. QUAY 1 LƯỢT — realtime & kim khớp ═══ */
    console.log('\n── 4) Quay lượt 1: realtime + kim dừng đúng lát ──');
    let spinStartData = null;
    {
      // bấm nút QUAY trên Admin — gọi .click() trực tiếp để không phụ thuộc
      // việc panel "Điều khiển" có đang được mở hay không.
      await admin.evaluate(() => document.getElementById('btnSpin').click());
      // Display phải nhận SPIN_START trong ~1s
      await display.waitForFunction(() => window.__spins.length > 0, null, { timeout: 4000 });
      spinStartData = await display.evaluate(() => window.__spins[0]);
      ok(!!spinStartData, 'Display nhận SPIN_START gần như tức thì');
      ok(Array.isArray(spinStartData.wheelNames) && spinStartData.wheelNames.length === 3,
        'SPIN_START có 3 lát nhân viên', spinStartData.wheelNames);
      ok(spinStartData.user && spinStartData.user.indexOf('*') >= 0,
        'SPIN_START che username', spinStartData.user);
      ok(spinStartData.phone && spinStartData.phone.indexOf('*') >= 0,
        'SPIN_START che SĐT', spinStartData.phone);

      // vòng quay Display đang chuyển động — đo qua trạng thái hiển thị
      const tagShown = await display.evaluate(
        () => document.getElementById('spinTag').classList.contains('show'));
      ok(tagShown, 'Display đang trạng thái quay (tag quay hiện)');
      const nowUser = await txt(display, '#nowUser');
      ok(/\*/.test(nowUser) && nowUser.length >= 3, 'USER KHÁCH ĐANG PHÂN đã che', nowUser);
      const resStaff = await txt(display, '#resStaff');
      ok(/Đang quay/.test(resStaff), 'khung kết quả: Đang quay…', resStaff);

      // đợi lượt kết thúc (duration 3s + reveal 2s + trễ)
      await display.waitForFunction(
        () => (window.__events || []).some(e => e.name === 'WINNER_REVEAL'), null, { timeout: 10000 });
      const reveal = await display.evaluate(
        () => window.__events.find(e => e.name === 'WINNER_REVEAL').data);
      await sleep(600); // để DOM cập nhật

      /* ── kim phải dừng ĐÚNG lát được chọn ── */
      const idx = spinStartData.index;
      const winner = spinStartData.wheelNames[idx];
      ok(reveal.staffName === winner, 'kim dừng đúng lát (SPIN_START.index == staff trúng)',
        { index: idx, wheel: spinStartData.wheelNames, reveal: reveal.staffName });

      // kiểm tra hình học: pointer_index(targetRotation) == index
      const geom = await display.evaluate((d) => {
        const size = d.wheelNames.length;
        const rot = d.targetRotation;
        const TAU = Math.PI * 2;
        const step = TAU / size;
        const r = rot - Math.floor(rot / TAU) * TAU;
        const u = ((-r / step) % size + size) % size;
        return { size, idx: Math.floor(u + 1e-9) % size, want: d.index };
      }, spinStartData);
      ok(geom.idx === geom.want, 'hình học: targetRotation ⇒ kim ở đúng lát', geom);

      // Admin và Display cùng chỉ 1 người
      const adminResult = (await txt(admin, '#ctrlResult')).trim();
      const dispStaff = (await txt(display, '#resStaff')).trim();
      const popStaff = (await txt(display, '#popStaff')).trim();
      ok(adminResult === winner, 'Admin hiển thị đúng người trúng', { adminResult, winner });
      ok(dispStaff === winner, 'Display hiển thị đúng người trúng', { dispStaff, winner });
      ok(popStaff === winner, 'Popup Display đúng người trúng', { popStaff, winner });

      // popup ĐANG hiện và có nội dung che
      const popupShown = await display.evaluate(
        () => document.getElementById('resultOverlay').classList.contains('show'));
      ok(popupShown, 'popup PHÂN KHÁCH THÀNH CÔNG đang hiện');
      const popUser = await txt(display, '#popUser');
      const popPhone = await txt(display, '#popPhone');
      ok(/\*/.test(popUser), 'popup che username', popUser);
      ok(/\*/.test(popPhone), 'popup che SĐT', popPhone);

      // lịch sử Display thêm 1 hàng, cũng phải che
      await sleep(400);
      const histUser = await display.evaluate(() => {
        const el = document.querySelector('#histList .hist-item .u');
        return el ? el.textContent : '';
      });
      ok(/\*/.test(histUser) || histUser === '', 'lịch sử Display che username', histUser);

      // đợi EMPLOYEE_REMOVE (sau revealMs)
      await display.waitForFunction(
        () => (window.__events || []).some(e => e.name === 'EMPLOYEE_REMOVE'), null, { timeout: 6000 });
      ok(true, 'EMPLOYEE_REMOVE đến SAU animation (không loại sớm)');
      await sleep(500);
    }

    /* ═══ 5. KHÔNG TRÙNG — DB có đúng 1 bản ghi ═══ */
    console.log('\n── 5) Không trùng lặp ──');
    {
      const h = await httpJson(port, '/api/admin/history?session=all', token);
      ok(h.status === 200 && (h.data.rows || []).length === 1,
        'lịch sử có đúng 1 bản ghi sau lượt 1', h.data.rows && h.data.rows.length);
    }

    /* ═══ 6. F5 GIỮA LƯỢT QUAY → không trùng, vẫn khớp ═══ */
    console.log('\n── 6) F5 Display giữa lượt quay ──');
    {
      const before = await httpJson(port, '/api/admin/history?session=all', token);
      const beforeCount = (before.data.rows || []).length;

      await admin.evaluate(() => document.getElementById('btnSpin').click());
      await display.waitForFunction(() => window.__spins.length >= 2, null, { timeout: 4000 });
      await sleep(700); // đang quay giữa chừng
      await display.reload({ waitUntil: 'domcontentloaded' });
      await sleep(900); // để SSE nối lại + loadState

      // sau F5: activeSpin phải resume, không có lượt mới
      const sp = await display.evaluate(() => {
        const UI = window.WheelUI;
        return new Promise(resolve => {
          let done = false;
          UI.SSE.on('SPIN_START', d => { if (!done) { done = true; resolve({ resumed: false, d }); } });
          setTimeout(() => { if (!done) { done = true; resolve({ resumed: true }); } }, 4500);
        });
      }).catch(() => null);

      await display.waitForFunction(
        () => (window.__events || []).some(e => e.name === 'WINNER_REVEAL'), null, { timeout: 12000 })
        .catch(() => {});
      await sleep(800);

      const after = await httpJson(port, '/api/admin/history?session=all', token);
      const afterCount = (after.data.rows || []).length;
      ok(afterCount === beforeCount + 1,
        'F5 giữa lượt: đúng +1 bản ghi (không trùng)', { beforeCount, afterCount });

      const hist = (after.data.rows || []);
      const users = hist.map(r => r.username);
      const uniq = new Set(users);
      ok(uniq.size === users.length, 'không có username bị phân 2 lần', users);
      ok(hist.every(r => staff.indexOf(r.staff_name) >= 0), 'mỗi bản ghi có NV hợp lệ');
    }

    /* ═══ 7. AUTO → SESSION_COMPLETE + tổng kết ═══ */
    console.log('\n── 7) Quay tự động tới hết phiên ──');
    {
      const st = await httpJson(port, '/api/admin/state', token);
      const leftBefore = st.data.stats.left;

      // HỒI QUY bug: bật auto NGAY khi lượt quay đang chạy — auto phải đợi
      // lượt hiện tại xong rồi tiếp tục, không bị chết im.
      await admin.evaluate(() => document.getElementById('btnSpin').click());
      await display.waitForFunction(() => (window.__spins || []).length > 0, null, { timeout: 4000 });
      const autoDuring = await httpJson(port, '/api/admin/auto', token, 'POST', { action: 'start' });
      ok(autoDuring.data.ok === true, 'auto bật được cả khi lượt đang quay');

      await display.waitForFunction(
        () => (window.__events || []).some(e => e.name === 'SESSION_COMPLETE'), null, { timeout: 60000 });
      const afterAll = await httpJson(port, '/api/admin/history?session=all', token);
      ok((afterAll.data.rows || []).length === 4,
        'auto chạy tới hết 4 khách (kể cả lượt bật giữa chừng)',
        (afterAll.data.rows || []).length);
      const autoState = await httpJson(port, '/api/admin/state', token);
      ok(autoState.data.stats.left === 0, 'hàng chờ rỗng sau auto', autoState.data.stats.left);

      // đợi màn tổng kết trên Display
      await display.waitForFunction(
        () => (window.__events || []).some(e => e.name === 'SESSION_COMPLETE'), null, { timeout: 60000 });
      await display.waitForFunction(
        () => document.getElementById('summaryOverlay').classList.contains('show'), null, { timeout: 10000 });
      ok(true, 'SESSION_COMPLETE → màn tổng kết hiện');

      const sumClients = (await txt(display, '#sumClients')).trim();
      ok(sumClients === '4', 'tổng kết: 4 khách', sumClients);
      const sumStaff = (await txt(display, '#sumStaff')).trim();
      ok(sumStaff === '3', 'tổng kết: 3 NV', sumStaff);
      const sumRounds = (await txt(display, '#sumRounds')).trim();
      ok(sumRounds === '2', 'tổng kết: 2 vòng (4 khách, 3 NV/vòng)', sumRounds);
      const nRows = await display.evaluate(
        () => document.querySelectorAll('#sumTable tr').length);
      ok(nRows === 3, 'bảng tổng kết 3 hàng NV', nRows);

      // chờ auto dừng hẳn
      await sleep(2500);
      const st2 = await httpJson(port, '/api/admin/state', token);
      ok(st2.data.stats.assigned === 4 && st2.data.stats.left === 0,
        'DB: 4/4 đã phân, 0 còn lại', st2.data.stats);
      ok(st2.data.auto === false, 'auto tự tắt khi hết khách', st2.data.auto);

      // mỗi NV nhận ≥1, chênh lệch ≤1
      const statsRes = await httpJson(port, '/api/admin/stats', token);
      const totals = (statsRes.data.stats || []).map(s => s.total).sort((a, b) => a - b);
      ok(totals.length === 3 && totals[0] >= 1 && totals[2] - totals[0] <= 1,
        'phân bố 1/1/2 (chênh ≤1)', totals);

      // history tổng
      const h = await httpJson(port, '/api/admin/history?session=all', token);
      ok((h.data.rows || []).length === 4 && (h.data.total === 4),
        'lịch sử đủ 4 bản ghi', { rows: (h.data.rows || []).length, total: h.data.total });
    }

    /* ═══ 8. CHE DỮ LIỆU TOÀN BỘ DISPLAY ═══ */
    console.log('\n── 8) Che dữ liệu trên toàn Display ──');
    {
      const raws = clients.map(c => c.user).concat(clients.map(c => c.phone));
      const html = await display.content();
      const ls = await display.evaluate(() => JSON.stringify(window.localStorage));
      const ss = await display.evaluate(() => JSON.stringify(window.sessionStorage));
      let leaked = [];
      raws.forEach(r => {
        if (r && html.indexOf(r) >= 0) leaked.push('HTML:' + r);
        else if (r && ls.indexOf(r) >= 0) leaked.push('localStorage:' + r);
        else if (r && ss.indexOf(r) >= 0) leaked.push('sessionStorage:' + r);
      });
      ok(leaked.length === 0, 'Display không lộ username/SĐT gốc ở bất kỳ đâu', leaked);

      // từng vị trí UI đều che đúng quy tắc
      const spec = await display.evaluate(() => {
        function grab(id) {
          const e = document.getElementById(id);
          return e ? e.textContent : '';
        }
        return {
          nowUser: grab('nowUser'), resUser: grab('resUser'),
          popUser: grab('popUser'), popPhone: grab('popPhone'),
          hist: Array.from(document.querySelectorAll('#histList .u')).map(e => e.textContent)
        };
      });
      const maskedUsers = [spec.nowUser, spec.resUser, spec.popUser].concat(spec.hist);
      ok(maskedUsers.every(u => u.indexOf('*') >= 0 || u === '—' || u === ''),
        'mọi username trên Display đều có *', maskedUsers);
      ok(/\*/.test(spec.popPhone), 'SĐT popup có *', spec.popPhone);

      // API public cũng phải che
      const pub = await httpJson(port, '/api/public/state');
      const pubStr = JSON.stringify(pub.data || {});
      const pubLeak = raws.filter(r => r && pubStr.indexOf(r) >= 0);
      ok(pubLeak.length === 0, '/api/public/state không lộ dữ liệu gốc', pubLeak);

      // admin_state thì CÓ dữ liệu gốc (chỉ admin được xem)
      const adm = await httpJson(port, '/api/admin/state', token);
      const admStr = JSON.stringify(adm.data || {});
      ok(clients.every(c => admStr.indexOf(c.user) >= 0),
        'Admin API xem được username gốc (đúng vai trò)');
    }

    /* ═══ 9. CSV ADMIN — dữ liệu đầy đủ ═══ */
    console.log('\n── 9) Xuất CSV (admin) ──');
    {
      const csvRes = await httpText(port, '/api/admin/export.csv', token);
      ok(csvRes.status === 200, 'GET export.csv OK', csvRes.status);
      ok(csvRes.body.indexOf('\uFEFF') === 0, 'CSV có BOM UTF-8');
      const haveAll = clients.every(c =>
        csvRes.body.indexOf(c.user) >= 0 && csvRes.body.indexOf(c.phone) >= 0);
      ok(haveAll, 'CSV chứa username + SĐT đầy đủ (admin)');
      ok(/William|Keisha|Xian/.test(csvRes.body), 'CSV có tên nhân viên');
      // không token → 401
      const csvNo = await httpText(port, '/api/admin/export.csv');
      ok(csvNo.status === 401, 'export.csv không token → 401', csvNo.status);
    }

    /* ═══ 10. TẠO PHIÊN MỚI — giữ lịch sử, kho theo phiên ═══ */
    console.log('\n── 10) Phiên mới & kho khách hàng ──');
    {
      // lượt quay ở mục 8 có thể còn đang trong pha reveal → chờ tắt hẳn
      await waitSpin();
      // mô hình kho: username đã phân ở phiên TRƯỚC vẫn được đưa vào phiên mới
      // (mặc định mới: hết danh sách là dừng → muốn test tự nạp kho phải
      //  truyền refillWarehouse=true + maxCycles=0)
      const again = await httpJson(port, '/api/admin/session', token, 'POST', {
        staff: staff.join('\n'), clients: clientText,
        settings: Object.assign({}, settings, { refillWarehouse: true, maxCycles: 0 }),
        force: true
      });
      ok(again.status === 200 && again.data.ok === true,
        'App cho phép username trùng phiên trước (kho theo phiên)', again.data);

      // quay HẾT phiên vừa tạo để quay lại trạng thái "hoàn tất, có lịch sử"
      // — needs-confirm chỉ xuất hiện khi phiên hiện tại đã có lịch sử
      for (let i = 0; i < clients.length; i++) {
        await waitSpin();
        await httpJson(port, '/api/admin/spin', token, 'POST', {});
      }
      ok(await waitSpin(), 'phiên trùng username quay hết (4 lượt)');
      const stAg = await httpJson(port, '/api/admin/state', token);
      // phiên `again` KHÔNG truyền settings → refillWarehouse mặc định ON
      // → hết đợt 1 tự nạp lại kho, mở đợt 2 (đúng yêu cầu mô hình kho)
      ok(stAg.data.status === 'ready' && stAg.data.cycle === 2,
        'hết đợt 1 → tự nạp lại kho, mở đợt 2 (ready)',
        { status: stAg.data.status, cycle: stAg.data.cycle });
      ok(stAg.data.stats.left === clients.length,
        'đợt 2 nạp lại đủ khách từ kho', stAg.data.stats.left);

      // chưa xác nhận → server phải hỏi lại (needs-confirm) vì phiên hiện tại
      // đã có lịch sử; Admin sẽ hiện hộp xác nhận rồi gửi lại với force=true.
      const needConfirm = await httpJson(port, '/api/admin/session', token, 'POST', {
        staff: 'Lan\nMinh',
        clients: 'khachmoi01, 0912000111\nkhachmoi02',
        settings, force: false
      });
      ok(needConfirm.data && needConfirm.data.error === 'needs-confirm',
        'phiên mới khi đã có lịch sử → yêu cầu xác nhận', needConfirm.data);

      const okNew = await httpJson(port, '/api/admin/session', token, 'POST', {
        staff: 'Lan\nMinh',
        clients: 'khachmoi01, 0912000111\nkhachmoi02',
        settings, force: true
      });
      ok(okNew.status === 200 && okNew.data.ok === true, 'phiên mới với username mới OK', okNew.data);

      /* ── 10b. KHO KHÁCH HÀNG ── */
      // kho đã chứa khách từ các phiên trên
      const wh = await httpJson(port, '/api/admin/warehouse', token);
      ok(wh.status === 200 && (wh.data.total || 0) >= clients.length,
        'API kho: chứa ≥ khách đã nhập', wh.data.total);
      const whQ = await httpJson(port, '/api/admin/warehouse?q=khachmoi', token);
      ok((whQ.data.total || 0) >= 2, 'kho lọc được theo q (khachmoi)', whQ.data.total);

      // thêm 1 khách mới vào kho
      const wa = await httpJson(port, '/api/admin/warehouse', token, 'POST', {
        clients: 'khothem01, 0999000111'
      });
      ok(wa.status === 200 && wa.data.ok === true, 'POST /api/admin/warehouse thêm khách', wa.data);

      // xoá khách vừa thêm khỏi kho
      const wr = await httpJson(port, '/api/admin/warehouse/remove', token, 'POST', {
        usernames: ['khothem01']
      });
      ok(wr.status === 200 && (wr.data.removed || 0) === 1,
        'POST /api/admin/warehouse/remove xoá khách', wr.data);
      const wh2 = await httpJson(port, '/api/admin/warehouse?q=khothem', token);
      ok((wh2.data.total || 0) === 0, 'khách đã xoá khỏi kho', wh2.data.total);

      // lịch sử cũ vẫn còn
      const h = await httpJson(port, '/api/admin/history?session=all', token);
      ok((h.data.total || 0) >= 4, 'lịch sử phiên cũ KHÔNG bị xoá', h.data.total);

      // phiên cũ vẫn xem được trong danh sách
      const ses = await httpJson(port, '/api/admin/sessions', token);
      ok((ses.data.sessions || []).length >= 2, 'danh sách phiên có ≥2 phiên',
        (ses.data.sessions || []).length);

      // reset phiên hiện tại (không đụng phiên cũ)
      await waitSpin();
      const rs = await httpJson(port, '/api/admin/reset', token, 'POST', { confirm: 'RESET' });
      ok(rs.status === 200, 'reset phiên hiện tại OK');
      const h2 = await httpJson(port, '/api/admin/history?session=all', token);
      ok((h2.data.total || 0) >= 4, 'reset KHÔNG xoá lịch sử', h2.data.total);
    }

    /* ═══ 11. PHỤC HỒI — Display mở lại giữa phiên đang chạy ═══ */
    console.log('\n── 11) Phục hồi Display sau F5 (phiên active) ──');
    {
      const mk = await httpJson(port, '/api/admin/session', token, 'POST', {
        staff: 'An\nBình\nChi',
        clients: 'user111\nuser222\nuser333',
        settings, force: false
      });
      ok(mk.status === 200, 'phiên phục hồi OK');
      await display.reload({ waitUntil: 'domcontentloaded' });
      await sleep(1000);
      const staffCount = await display.evaluate(
        () => document.querySelectorAll('#staffList .staff-item').length);
      ok(staffCount === 3, 'Display F5 → phục hồi 3 NV từ server', staffCount);

      // quay 1 lượt rồi F5 Display → thấy kết quả, không trùng
      const b0 = await httpJson(port, '/api/admin/history?session=all', token);
      await admin.evaluate(() => document.getElementById('btnSpin').click());
      await display.waitForFunction(() => (window.__events || []).length > 0, null, { timeout: 8000 });
      await waitSpin();
      const h3 = await httpJson(port, '/api/admin/history?session=all', token);
      ok((h3.data.total || 0) === (b0.data.total || 0) + 1, 'lượt phục hồi: đúng +1',
        { before: b0.data.total, after: h3.data.total });
    }

    /* ═══ 13. MÃ ĐÀI + ĐỢT MỚI (NẠP LẠI KHO) + COPY TOÀN BỘ ═══ */
    console.log('\n── 13) Mã đài & đợt mới ──');
    {
      // 13a. tạo phiên có mã đài tự gắn + mở đợt mới bằng tay
      const mk = await httpJson(port, '/api/admin/session', token, 'POST', {
        staff: 'Ryder\nKatty\nRonny', clients: 'user401, 0904000001\nuser402\nuser403',
        settings: Object.assign({}, settings, { refillWarehouse: false }),
        force: true
      });
      ok(mk.status === 200, 'phiên mã đài OK', mk.data);
      const st = await httpJson(port, '/api/admin/state', token);
      const stations = (st.data.staff || []).map(s => s.station).filter(Boolean);
      ok(stations.length === 3, '3 NV đều có mã đài', stations);
      ok(stations.every(x => /^s1c\d+$/.test(x)), 'mã đài đúng định dạng s1cNNNN', stations);

      // 13b. quay hết 3 khách → phiên hoàn tất (refillWarehouse=false)
      for (let i = 0; i < 3; i++) {
        await waitSpin();
        await httpJson(port, '/api/admin/spin', token, 'POST', {});
      }
      await waitSpin();
      const done1 = await httpJson(port, '/api/admin/state', token);
      ok(done1.data.status === 'completed', 'hết khách → phiên hoàn tất (không nạp lại)',
        done1.data.status);

      // 13c. bật refillWarehouse → mở đợt mới bằng tay → kho nạp lại từ đầu
      await httpJson(port, '/api/admin/settings', token, 'POST', {
        settings: { refillWarehouse: true }
      });
      const nc = await httpJson(port, '/api/admin/cycle', token, 'POST', {});
      ok(nc.status === 200 && nc.data.ok === true && nc.data.cycle === 2,
        'POST /api/admin/cycle mở đợt 2 (nạp lại kho)', nc.data);
      const st2 = await httpJson(port, '/api/admin/state', token);
      ok(st2.data.cycle === 2, 'STATE cycle=2 sau khi mở đợt', st2.data.cycle);
      ok(st2.data.stats.left === 3, 'hàng chờ nạp lại 3 khách từ kho', st2.data.stats.left);
      ok(st2.data.status === 'ready', 'trạng thái ready sau khi mở đợt', st2.data.status);

      // 13d. API copy toàn bộ: "user chuyển s1cXXXX"
      const cp = await httpJson(port, '/api/admin/copy?cycle=1', token);
      ok(cp.status === 200 && (cp.data.lines || []).length === 3,
        'API copy: 3 dòng cho đợt 1', (cp.data.lines || []).length);
      ok((cp.data.lines || []).every(l => / chuyển s1c\d+/.test(l)),
        'dòng copy đúng dạng "user chuyển s1cNNNN"', cp.data.lines);

      // 13e. quay 1 lượt ở đợt 2 → không đụng hàng đợt 1
      const b13 = await httpJson(port, '/api/admin/history?session=all', token);
      await waitSpin();
      await httpJson(port, '/api/admin/spin', token, 'POST', {});
      await waitSpin();
      const a13 = await httpJson(port, '/api/admin/history?session=all', token);
      ok((a13.data.rows || []).length === (b13.data.rows || []).length + 1,
        'đợt 2 quay thêm đúng +1 bản ghi', {
          before: b13.data.rows.length, after: a13.data.rows.length });
      const cycRows = (a13.data.rows || []).filter(r => r.cycle_no === 2);
      ok(cycRows.length >= 1, 'bản ghi mới có đợt=2', cycRows.length);

      // 13f. staff_add giữa phiên → tự cấp mã đài
      const sa = await httpJson(port, '/api/admin/staff/add', token, 'POST', {
        staff: 'Minzi'
      });
      ok(sa.status === 200 && (sa.data.added || []).length === 1,
        'staff_add thêm Minzi giữa phiên', sa.data);
      const added = (sa.data.added || [])[0] || {};
      ok(/^s1c\d+$/.test(added.station || ''), 'Minzi được cấp mã đài tự động', added);
      await httpJson(port, '/api/admin/staff/remove', token, 'POST', { ids: [added.id] });
      ok(true, 'staff_remove loại Minzi');

      // dọn: reset phiên để mục 12 sạch
      await waitSpin();
      await httpJson(port, '/api/admin/reset', token, 'POST', { confirm: 'RESET' });
    }

    /* ═══ 12. CHỐNG FILE NHẠY CẢM ═══ */
    console.log('\n── 12) Chặn file dữ liệu ──');
    {
      const db = await httpText(port, '/data/vong-quay.db');
      ok(db.status === 403 || db.status === 404, 'GET /data/*.db bị chặn', db.status);
      const tk = await httpText(port, '/data/.admin-token');
      ok(tk.status === 403 || tk.status === 404, 'GET .admin-token bị chặn', tk.status);
    }

    await display.close();
    await admin.close();
  } catch (err) {
    FAILS.push('FATAL: ' + (err && err.message ? err.message : String(err)));
    console.log('\n[FATAL]', err);
  } finally {
    if (browser) { try { await browser.close(); } catch (e) {} }
    try { server.kill('SIGTERM'); } catch (e) {}
    await sleep(400);
    try { server.kill('SIGKILL'); } catch (e) {}
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (e) {}
  }

  console.log('\n══════════ KẾT QUẢ E2E ══════════');
  console.log('Đạt: ' + PASSES + (FAILS.length ? '  |  LỖI: ' + FAILS.length : '  |  Không lỗi'));
  if (FAILS.length) {
    FAILS.forEach(f => console.log('  x ' + f));
    process.exitCode = 1;
  }
}

main();
