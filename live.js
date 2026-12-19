#!/usr/bin/env node
/**
 * live.js — Phát trang TRÌNH CHIẾU (index.html) lên Telegram Live qua RTMPS.
 *
 * Cách hoạt động:
 *   Playwright (Chromium headless, 1920×1080) mở http://127.0.0.1:8080/
 *        ↓ CDP Page.startScreencast (JPEG, ~30 fps)
 *   ffmpeg (H.264 + AAC) → rtmps://dc5-1.rtmp.t.me/s/<stream-key>
 *
 * Chỉ phát ĐÚNG trang phân chia (Display) — không lộ Admin.
 *
 * Dùng:
 *   node live.js                    # phát tới Telegram (key trong data/.live-url)
 *   VQ_LIVE_SECONDS=10 node live.js # tự dừng sau 10 giây (để thử)
 *   VQ_TG_URL=rtmps://… node live.js
 *   VQ_LIVE_AUDIO=":0" node live.js  # kèm âm thanh hệ thống (macOS avfoundation)
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = __dirname;

/* ── cấu hình ─────────────────────────────────────────────── */
const PORT = process.env.VQ_PORT || '8080';
const PAGE = process.env.VQ_LIVE_PAGE || `http://127.0.0.1:${PORT}/`;
const FFMPEG =
  process.env.VQ_FFMPEG ||
  (fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg');
const W = parseInt(process.env.VQ_LIVE_W || '1920', 10);
const H = parseInt(process.env.VQ_LIVE_H || '1080', 10);
const FPS = parseInt(process.env.VQ_LIVE_FPS || '30', 10);
const BITRATE = process.env.VQ_LIVE_BITRATE || '4500k';
const MAX_SECONDS = parseFloat(process.env.VQ_LIVE_SECONDS || '0') || 0;
const AUDIO_DEV = process.env.VQ_LIVE_AUDIO || '';

function readTarget() {
  if (process.env.VQ_TG_URL) return process.env.VQ_TG_URL.trim();
  const f = path.join(ROOT, 'data', '.live-url');
  if (fs.existsSync(f)) {
    const t = fs.readFileSync(f, 'utf8').trim();
    if (t) return t;
  }
  return '';
}

/* ── tìm Playwright (giống tests/e2e.spec.js) ─────────────── */
function findPlaywright() {
  const candidates = [
    process.env.VQ_PW,
    path.join(ROOT, 'node_modules', 'playwright'),
    '/Users/macbook/Downloads/ladipro-project/node_modules/playwright',
    '/Users/macbook/casino-system/node_modules/playwright'
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      return require(c);
    } catch (e) {
      /* thử tiếp */
    }
  }
  console.error(
    '[live] Không tìm thấy Playwright. Cài: npm i playwright  (hoặc đặt VQ_PW=/đường/dẫn/playwright)'
  );
  process.exit(1);
}

function log(...a) {
  console.log('[live]', ...a);
}

async function main() {
  const target = readTarget();
  if (!target) {
    console.error(
      '[live] Thiếu địa chỉ RTMPS.\n' +
        '  → Tạo file data/.live-url chứa: rtmps://dc5-1.rtmp.t.me/s/<stream-key>\n' +
        '  → hoặc chạy: VQ_TG_URL="rtmps://…" node live.js'
    );
    process.exit(1);
  }
  if (!fs.existsSync(FFMPEG)) {
    console.error('[live] Không thấy ffmpeg: ' + FFMPEG + ' — cài: brew install ffmpeg');
    process.exit(1);
  }

  const pw = findPlaywright();
  const chromium = pw.chromium || (pw.default && pw.default.chromium);
  if (!chromium) {
    console.error('[live] Playwright không có chromium.');
    process.exit(1);
  }

  log(`Trang nguồn : ${PAGE}`);
  log(`Kích thước  : ${W}×${H} @ ${FPS}fps · ${BITRATE}`);
  log(`Đích        : ${target.replace(/(s\/).+$/, '$1••••••')}`);

  /* ── 1) ffmpeg ─────────────────────────────────────────── */
  const args = [
    '-hide_banner',
    '-loglevel', 'warning',
    '-fflags', '+genpts',
    // video từ pipe (MJPEG)
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    '-framerate', String(FPS),
    '-i', '-'
  ];
  if (AUDIO_DEV) {
    args.push('-f', 'avfoundation', '-i', AUDIO_DEV);
  } else {
    args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100');
  }
  args.push(
    '-map', '0:v:0', '-map', '1:a:0',
    // MJPEG từ Chromium là full-range (yuvj420p) → chuyển sang TV-range
    // để màu không bị bạc/nhạt trên Telegram và hết cảnh báo deprecated.
    '-vf', 'scale=in_range=pc:out_range=tv:flags=bicubic,format=yuv420p',
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-tune', 'zerolatency',
    '-profile:v', 'main',
    '-pix_fmt', 'yuv420p',
    '-b:v', BITRATE,
    '-maxrate', BITRATE,
    '-bufsize', '9000k',
    '-g', String(FPS * 2),
    '-keyint_min', String(FPS * 2),
    '-sc_threshold', '0',
    '-c:a', 'aac',
    '-b:a', '128k',
    '-ar', '44100',
    '-ac', '2',
    '-f', 'flv',
    '-flvflags', 'no_duration_filesize',
    target
  );

  const ff = spawn(FFMPEG, args, { stdio: ['pipe', 'inherit', 'inherit'] });

  let ffDead = false;
  ff.on('exit', (code) => {
    ffDead = true;
    log('ffmpeg dừng (code ' + code + ')');
  });
  ff.stdin.on('error', (e) => {
    if (!ffDead) log('ffmpeg stdin lỗi: ' + e.message);
  });

  /* ── 2) Chromium ───────────────────────────────────────── */
  const browser = await chromium.launch({
    headless: true,
    args: [
      '--autoplay-policy=no-user-gesture-required',
      '--disable-blink-features=AutomationControlled',
      '--hide-scrollbars',
      '--mute-audio'
    ]
  });
  const ctx = await browser.newContext({
    viewport: { width: W, height: H },
    deviceScaleFactor: 1
  });
  const page = await ctx.newPage();

  // ẩn con trỏ + ẩn mọi thứ chỉ dành cho Admin
  await page.addStyleTag({
    content: '*, *::before, *::after { cursor: none !important; }'
  }).catch(() => {});

  page.on('console', (m) => {
    if (m.type() === 'error') log('page error: ' + m.text().slice(0, 160));
  });

  await page.goto(PAGE, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1500);
  log('Đã mở trang Trình chiếu.');

  /* ── 3) CDP screencast → ffmpeg.stdin ──────────────────── */
  const cdp = await ctx.newCDPSession(page);
  let pending = false; // ffmpeg stdin bị nghẽn → bỏ frame để không trễ
  let frames = 0;
  let dropped = 0;
  let started = Date.now();

  cdp.on('Page.screencastFrame', (ev) => {
    // luôn ack, nếu không Chromium ngừng gửi frame
    cdp.send('Page.screencastFrameAck', { sessionId: ev.sessionId }).catch(() => {});

    if (ffDead) return;
    const buf = Buffer.from(ev.data, 'base64');
    if (pending) {
      dropped++;
      return;
    }
    const ok = ff.stdin.write(buf);
    frames++;
    if (!ok) {
      pending = true;
      ff.stdin.once('drain', () => {
        pending = false;
      });
    }
  });

  await cdp.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 78,
    maxWidth: W,
    maxHeight: H,
    everyNthFrame: 1
  });

  const tick = setInterval(() => {
    const sec = Math.round((Date.now() - started) / 1000);
    log(`đang phát · ${sec}s · ${frames} frame (bỏ ${dropped})`);
    if (MAX_SECONDS && sec >= MAX_SECONDS) stop(0);
  }, 5000);

  async function stop(code) {
    clearInterval(tick);
    try {
      await cdp.send('Page.stopScreencast');
    } catch (e) {}
    try {
      ff.stdin.end();
    } catch (e) {}
    setTimeout(async () => {
      try {
        await browser.close();
      } catch (e) {}
      log('Đã dừng phát.');
      process.exit(code || 0);
    }, 800);
  }

  process.on('SIGINT', () => {
    log('Nhận Ctrl+C — dừng phát.');
    stop(0);
  });
  process.on('SIGTERM', () => stop(0));
  if (MAX_SECONDS) setTimeout(() => stop(0), MAX_SECONDS * 1000 + 2000);
}

main().catch((e) => {
  console.error('[live] Lỗi:', e && e.message ? e.message : e);
  process.exit(1);
});
