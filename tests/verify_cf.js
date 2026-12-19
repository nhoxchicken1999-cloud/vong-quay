#!/usr/bin/env node
/**
 * tests/verify_cf.js — Kiểm chứng bản Cloudflare Workers bằng trình duyệt thật.
 *
 *   node tests/verify_cf.js https://vong-quay.chinhthuc.workers.dev <ADMIN_TOKEN>
 *
 * Kiểm tra: tải trang, badge REALTIME, admin đăng nhập, tạo phiên, quay,
 * SSE lan truyền tới Display, không có lỗi console.
 */
const path = require('path');
const fs = require('fs');

function findPlaywright() {
  const candidates = [
    process.env.VQ_PW,
    path.join(__dirname, '..', 'node_modules', 'playwright'),
    '/Users/macbook/Downloads/ladipro-project/node_modules/playwright',
    '/Users/macbook/casino-system/node_modules/playwright',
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
      const b = (bj.browsers || []).find((x) => x.name === 'chromium-headless-shell')
        || (bj.browsers || []).find((x) => x.name === 'chromium');
      rev = b && b.revision;
    } catch (e) {}
    if (rev && !installed.includes('chromium_headless_shell-' + rev)) continue;
    return pw;
  }
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fails.push(name + (extra ? ' → ' + extra : '')); console.log('  ✗ ' + name + (extra ? ' → ' + extra : '')); }
}

async function main() {
  const base = (process.argv[2] || 'https://vong-quay.chinhthuc.workers.dev').replace(/\/$/, '');
  const token = process.argv[3] || fs.readFileSync(path.join(__dirname, '..', '.admin-token'), 'utf8').trim();
  const pw = findPlaywright();
  if (!pw) { console.error('Không tìm thấy Playwright.'); process.exit(1); }
  const { chromium } = pw;

  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 950 } });
  const errs = [];

  const display = await ctx.newPage();
  display.on('console', (m) => { if (m.type() === 'error') errs.push('display: ' + m.text()); });
  display.on('pageerror', (e) => errs.push('display-pageerror: ' + e.message));

  const admin = await ctx.newPage();
  admin.on('console', (m) => { if (m.type() === 'error') errs.push('admin: ' + m.text()); });
  admin.on('pageerror', (e) => errs.push('admin-pageerror: ' + e.message));

  console.log('\n[1] Display');
  await display.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  const badge = await display.textContent('#sseText').catch(() => null);
  ok(badge && badge.trim() === 'REALTIME', 'badge SSE = REALTIME', badge);
  const wheel = await display.evaluate(() => !!document.querySelector('canvas'));
  ok(wheel, 'canvas vòng quay đã dựng');

  console.log('\n[2] Admin — đăng nhập');
  await admin.goto(base + '/admin', { waitUntil: 'domcontentloaded' });
  await sleep(1200);
  await admin.fill('#gateToken', token);
  await admin.click('#gateBtn');
  await sleep(2500);
  const gateHidden = await admin.evaluate(() => {
    const g = document.getElementById('gate');
    return !g || getComputedStyle(g).display === 'none' || !g.classList.contains('show');
  });
  ok(gateHidden, 'token đúng → vào được Admin');

  console.log('\n[3] Tạo phiên + quay thật');
  const api = async (p, body) => {
    const r = await admin.evaluate(async (a) => {
      const res = await fetch(a.p, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Token': a.t },
        body: JSON.stringify(a.b),
      });
      return { status: res.status, json: await res.json().catch(() => null) };
    }, { p, b: body, t: token });
    return r;
  };

  await api('/api/admin/wipe', { confirm: 'WIPE' });
  const created = await api('/api/admin/session', {
    staff: 'An s1c8885\nBinh s1c8886\nChi s1c8887',
    clients: 'u1, 0901234567\nu2\nu3',
    settings: { spinDuration: 3000, revealMs: 2000, autoDelay: 600, sound: false, confetti: false, fireworks: false },
  });
  ok(created.status === 200 && created.json && created.json.ok, 'tạo phiên', JSON.stringify(created.json));

  await sleep(1500);
  const staffN = await display.evaluate(() => {
    const host = document.getElementById('staffList');
    return host ? host.children.length : 0;
  });
  ok(staffN > 0, 'Display nhận danh sách nhân viên', 'rows=' + staffN);

  const spun = await api('/api/admin/spin', {});
  ok(spun.status === 200 && spun.json && spun.json.started, 'gửi lệnh quay', JSON.stringify(spun.json));

  // chờ Display bắt đầu chuyển động
  await sleep(1500);
  const spinTag = await display.evaluate(() => {
    const t = document.getElementById('spinTag');
    return t ? getComputedStyle(t).opacity || t.className : null;
  });
  ok(!!spinTag, 'Display có phần tử trạng thái quay');

  // chờ kết quả công bố
  await sleep(6000);
  const hist = await admin.evaluate(async (t) => {
    const r = await fetch('/api/admin/state', { headers: { 'X-Admin-Token': t } });
    return r.json();
  }, token);
  ok(hist.history && hist.history.length === 1, 'đã chốt đúng 1 lượt', 'n=' + (hist.history || []).length);

  const dispUser = await display.evaluate(() => {
    const el = document.getElementById('resUser');
    return el ? el.textContent.trim() : '';
  });
  ok(!!dispUser, 'Display hiện kết quả (đã che)', JSON.stringify(dispUser.slice(0, 30)));
  ok(!/u1|0901234567/.test(dispUser), 'dữ liệu trên Display đã được che');

  console.log('\n[4] Kho + CSV + Đợt');
  const wh = await api('/api/admin/warehouse', { clients: 'khoA\nkhoB' });
  ok(wh.json && Array.isArray(wh.json.added) && wh.json.added.length === 2, 'warehouse trả mảng added', JSON.stringify(wh.json && wh.json.added));

  const csv = await admin.evaluate(async (t) => {
    const r = await fetch('/api/admin/export.csv?t=' + encodeURIComponent(t));
    const txt = await r.text();
    return { status: r.status, head: txt.slice(0, 60), lines: txt.split('\r\n').length };
  }, token);
  ok(csv.status === 200 && csv.head.includes('Username khách'), 'CSV xuất được', csv.head.slice(0, 30));

  console.log('\n[5] Console sạch');
  const real = errs.filter((e) => !/favicon|Failed to load resource/i.test(e));
  ok(real.length === 0, 'không lỗi console', real.slice(0, 3).join(' | '));

  // dọn dẹp
  await api('/api/admin/wipe', { confirm: 'WIPE' });

  await browser.close();
  console.log('\n──────────────────────────────');
  console.log('PASS ' + pass + ' · FAIL ' + fails.length);
  if (fails.length) { fails.forEach((f) => console.log('  ✗ ' + f)); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
