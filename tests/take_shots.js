#!/usr/bin/env node
/* Chụp screenshot Admin + Display cho bàn giao. */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'screenshots');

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

const sleep = ms => new Promise(r => setTimeout(r, ms));

function httpJson(port, p, token, method, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const headers = {};
    if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
    if (token) headers['X-Admin-Token'] = token;
    const req = http.request({ host: '127.0.0.1', port, path: p, method: method || 'GET', headers }, res => {
      let buf = '';
      res.on('data', c => buf += c);
      res.on('end', () => {
        let j = null;
        try { j = JSON.parse(buf); } catch (e) { j = buf; }
        resolve({ status: res.statusCode, data: j });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function waitHealth(port, ms) {
  const t0 = Date.now();
  return new Promise((res, rej) => {
    const tick = () => {
      const req = http.get({ host: '127.0.0.1', port, path: '/health' }, r => { r.resume(); res(); });
      req.on('error', () => {
        if (Date.now() - t0 > ms) rej(new Error('timeout health'));
        else setTimeout(tick, 120);
      });
    };
    tick();
  });
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const port = 8098;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vqshot-'));
  const srvLog = fs.openSync(path.join(dataDir, 'srv.log'), 'w');
  const srv = spawn('python3', ['server.py'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      VQ_PORT: String(port), VQ_DATA_DIR: dataDir, VQ_NO_BROWSER: '1'
    }),
    stdio: ['ignore', srvLog, srvLog]
  });
  srv.on('exit', (code, sig) =>
    console.log('[server exited]', code, sig,
      fs.readFileSync(path.join(dataDir, 'srv.log'), 'utf8').slice(-600)));

  try {
    await waitHealth(port, 12000);
    const token = fs.readFileSync(path.join(dataDir, '.admin-token'), 'utf8').trim();
    const pw = findPlaywright();
    const browser = await pw.chromium.launch({
      headless: true,
      args: ['--autoplay-policy=no-user-gesture-required']
    });

    // ── dữ liệu mẫu: 8 nhân viên × 16 khách ──
    const staff = ['William', 'Keisha', 'Xian', 'Lan', 'Minh', 'Chi', 'An', 'Bình'];
    const clients = [];
    for (let i = 1; i <= 16; i++) {
      clients.push('customer' + String(1000 + i) + ', 090' + String(1000000 + i * 37).slice(0, 7));
    }
    const created = await httpJson(port, '/api/admin/session', token, 'POST', {
      staff: staff.join('\n'), clients: clients.join('\n'),
      settings: { spinDuration: 5000, revealMs: 3000, volume: 0.6 }
    });
    if (created.status !== 200) throw new Error('create session failed: ' + JSON.stringify(created.data));
    // rút ngắn cài đặt cho phần auto chạy nhanh (16 lượt × ~2.6s ≈ 45s)
    // maxCycles = 1: hết 1 đợt là tổng kết (nếu để 0 thì kho tự nạp lại vô hạn)
    const setFast = await httpJson(port, '/api/admin/settings', token, 'POST', {
      settings: {
        spinDuration: 3000, revealMs: 2000, autoDelay: 200,
        roundPause: 1200, cyclePause: 600, maxCycles: 1
      }
    });
    console.log('fast settings:', JSON.stringify(setFast.data && setFast.data.settings));
    if (!setFast.data || setFast.data.ok !== true || setFast.data.settings.spinDuration !== 3000) {
      throw new Error('fast settings failed: ' + JSON.stringify(setFast.data));
    }
    if (setFast.data.settings.maxCycles !== 1) {
      throw new Error('maxCycles không áp dụng: ' + JSON.stringify(setFast.data.settings));
    }

    const BASE = 'http://127.0.0.1:' + port;

    /* ══ DISPLAY ══ */
    const disp = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    disp.on('pageerror', e => console.log('[disp error]', e.message));
    await disp.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await disp.waitForFunction(
      () => document.querySelectorAll('#staffList .staff-item').length === 8,
      null, { timeout: 8000 });
    await sleep(900);
    await disp.screenshot({ path: path.join(OUT, '01-display-idle.png') });
    console.log('✓ 01-display-idle.png');

    // đang quay
    await httpJson(port, '/api/admin/spin', token, 'POST', {});
    await disp.waitForFunction(
      () => document.getElementById('spinTag').classList.contains('show'),
      null, { timeout: 6000 });
    await sleep(1400);
    await disp.screenshot({ path: path.join(OUT, '02-display-spinning.png') });
    console.log('✓ 02-display-spinning.png');

    // popup kết quả
    await disp.waitForFunction(
      () => document.getElementById('resultOverlay').classList.contains('show'),
      null, { timeout: 12000 });
    await sleep(700);
    await disp.screenshot({ path: path.join(OUT, '03-display-popup.png') });
    console.log('✓ 03-display-popup.png');

    // tổng kết phiên — auto tới hết (cài đặt nhanh đã áp dụng)
    const autoRes = await httpJson(port, '/api/admin/auto', token, 'POST', { action: 'start' });
    console.log('auto:', JSON.stringify(autoRes.data));
    let done = false;
    for (let i = 0; i < 400 && !done; i++) {
      await sleep(500);
      const alive = await httpJson(port, '/api/public/state').catch(() => null);
      if (!alive) { console.log('  !! server không phản hồi'); break; }
      const sum = await disp.evaluate(
        () => document.getElementById('summaryOverlay').classList.contains('show')).catch(() => false);
      if (i % 12 === 0) {
        console.log('  t=' + ((i + 1) / 2) + 's', alive.data.status,
          alive.data.stats.assigned + '/' + alive.data.stats.total,
          'vòng', alive.data.round, '| summary', sum);
      }
      done = sum;
    }
    console.log('  → màn tổng kết:', done ? 'ĐÃ hiện' : 'KHÔNG hiện');
    if (!done) {
      const st = await disp.evaluate(() => ({
        status: document.getElementById('nowUser').textContent,
        res: document.getElementById('resStaff').textContent
      })).catch(e => ({ err: e.message }));
      console.log('  !! không thấy màn tổng kết', JSON.stringify(st));
      throw new Error('màn tổng kết không xuất hiện — ảnh 04 sẽ không hợp lệ');
    }
    await sleep(1200);
    await disp.screenshot({ path: path.join(OUT, '04-display-summary.png') });
    console.log('✓ 04-display-summary.png');

    /* ══ ADMIN ══ */
    const adm = await browser.newPage({ viewport: { width: 1600, height: 950 } });
    await adm.goto(BASE + '/admin?t=' + encodeURIComponent(token), { waitUntil: 'domcontentloaded' });
    await adm.waitForFunction(
      () => document.getElementById('app') && document.getElementById('app').style.display !== 'none',
      null, { timeout: 8000 });
    await sleep(1000);
    await adm.screenshot({ path: path.join(OUT, '05-admin-overview.png') });
    console.log('✓ 05-admin-overview.png');

    const panels = [
      ['staff', '06-admin-staff.png'],
      ['clients', '07-admin-clients.png'],
      ['warehouse', '08-admin-warehouse.png'],
      ['control', '09-admin-control.png'],
      ['history', '10-admin-history.png'],
      ['settings', '11-admin-settings.png']
    ];
    for (const [name, file] of panels) {
      await adm.evaluate((n) => {
        const btn = document.querySelector('.nav-item[data-panel="' + n + '"]');
        if (btn) btn.click();
      }, name);
      await sleep(900);
      await adm.screenshot({ path: path.join(OUT, file) });
      console.log('✓ ' + file);
    }

    await disp.close();
    await adm.close();
    await browser.close();
    console.log('\nXONG — screenshots trong ' + OUT);
  } catch (e) {
    console.log('ERR', e && e.message);
    process.exitCode = 1;
  } finally {
    try { srv.kill('SIGKILL'); } catch (e) {}
  }
})();
