/**
 * src/index.js — Vòng quay phân khách · V3 Premium
 * Cloudflare Worker + MỘT Durable Object (VQApp) giữ toàn bộ trạng thái.
 *
 * Kiến trúc
 *   • Worker: định tuyến trang tĩnh (Static Assets) + chuyển /api/*, /health
 *     vào Durable Object duy nhất (idFromName('main')).
 *   • Durable Object: nguồn chân lý duy nhất — dữ liệu JSON, bộ phát SSE,
 *     vòng đời lượt quay, chế độ tự động (alarm).
 *   • Kết quả được CHỐT vào kho TRƯỚC khi phát animation → reload / restart
 *     không thể sinh lượt trùng.
 *   • /api/public/*  → dữ liệu ĐÃ CHE (display không bao giờ thấy dữ liệu gốc).
 *   • /api/admin/*   → yêu cầu token (X-Admin-Token | ?t= | cookie vq_admin).
 */
import * as E from './engine.js';
import * as S from './store.js';

const enc = new TextEncoder();

const HTML_HEADERS = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' };

/* ─────────────────────────── Tiện ích HTTP ─────────────────────────── */

function json(obj, code = 200) {
  return new Response(JSON.stringify(obj), {
    status: code,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function fail(msg, code = 400, extra = null) {
  const d = Object.assign({ ok: false, error: msg }, extra || {});
  return json(d, code);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, Math.max(0, ms | 0)));
}

/** So sánh chuỗi theo thời gian hằng (chống dò token). */
function safeEqual(a, b) {
  const x = String(a || '');
  const y = String(b || '');
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

function parseDateMs(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '').trim());
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(t) ? t : null;
}

function clampInt(v, lo, hi, dflt) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return dflt;
  return Math.max(lo, Math.min(hi, n));
}

/* ══════════════════════════════════════════════════════════════
   Worker — định tuyến
   ══════════════════════════════════════════════════════════════ */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    // ── API + health → Durable Object (một thực thể duy nhất) ──
    if (path === '/health' || path.startsWith('/api/')) {
      const id = env.VQ.idFromName('main');
      const stub = env.VQ.get(id);
      return stub.fetch(request);
    }

    // ── Trang ──
    const target =
      path === '/' || path === '/index.html' || path === '/display'
        ? '/index.html'
        : path === '/admin' || path === '/admin.html'
          ? '/admin.html'
          : path === '/favicon.ico'
            ? '/assets/favicon.svg'
            : null;

    if (target) {
      const u = new URL(url.toString());
      u.pathname = target;
      u.search = '';
      const res = await env.ASSETS.fetch(new Request(u.toString(), { method: 'GET' }));
      if (!res.ok) return new Response('not found', { status: 404 });
      const body = await res.arrayBuffer();
      const h = new Headers(HTML_HEADERS);
      const ct = res.headers.get('Content-Type');
      if (ct) h.set('Content-Type', ct);
      return new Response(body, { status: 200, headers: h });
    }

    // ── Tài nguyên tĩnh (/assets/*, …) ──
    const res = await env.ASSETS.fetch(request);
    if (res.status === 404 && !path.startsWith('/assets/')) {
      return new Response('not found', { status: 404 });
    }
    return res;
  },
};

/* ══════════════════════════════════════════════════════════════
   Durable Object — toàn bộ nghiệp vụ
   ══════════════════════════════════════════════════════════════ */

export class VQApp {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.db = null;
    this.loading = null;
    this.subs = new Set(); // { controller, hb }
    this.spinning = false;
    this.auto = false;
    this.paused = false;
    this.active = null; // activeSpin (chỉ trong RAM)
    this.token = String(env.VQ_ADMIN_TOKEN || '').trim();
    this.startedAt = Date.now();
  }

  /* ───────────────────────── Nạp & lưu ───────────────────────── */

  async load() {
    if (this.db) return this.db;
    if (!this.loading) {
      this.loading = (async () => {
        let raw = null;
        try {
          raw = await this.ctx.storage.get('db');
        } catch (e) {
          console.error('[vq] storage.get lỗi:', e && e.message);
        }
        const db = S.ensureDb(raw || S.emptyDb());
        // khôi phục phiên hiện tại sau restart
        if (db.currentId === undefined) {
          const cur = S.currentSession(db);
          db.currentId = cur ? cur.id : null;
        }
        const row = db.currentId ? S.sessionById(db, db.currentId) : null;
        if (row && (row.status === 'running' || row.status === 'paused')) {
          // lượt đang quay đã chốt trong kho — chỉ cần mở lại
          S.setStatus(row, 'ready');
        }
        this.db = db;
        this.active = null;
        // KHÔI PHỤC chế độ tự động: DO có thể bị Cloudflare cho ngủ giữa các
        // lượt quay; nếu chỉ giữ auto trong RAM thì instance mới sẽ thấy
        // auto=false và alarm() thoát ngay → auto chết im lặng giữa chừng.
        try {
          const rt = await this.ctx.storage.get('rt');
          if (rt && typeof rt === 'object') {
            this.auto = !!rt.auto;
            this.paused = !!rt.paused;
          }
        } catch (e) {
          console.error('[vq] storage.get(rt) lỗi:', e && e.message);
        }
        // Nếu đang bật tự động mà alarm đã mất (DO bị ngủ / lỗi tạm) → đặt lại
        // để vòng quay tiếp tục thay vì dừng im lặng.
        if (this.auto && !this.paused) {
          try {
            const a = await this.ctx.storage.getAlarm();
            if (!a) await this.ctx.storage.setAlarm(Date.now() + 60);
          } catch (e) {
            console.error('[vq] getAlarm/setAlarm lỗi:', e && e.message);
          }
        }
        return db;
      })();
    }
    return this.loading;
  }

  async save() {
    if (!this.db) return;
    try {
      await this.ctx.storage.put('db', this.db);
      await this.ctx.storage.put('rt', { auto: this.auto, paused: this.paused });
    } catch (e) {
      console.error('[vq] storage.put lỗi:', e && e.message);
    }
  }

  /* ───────────────────────── Truy vấn cơ bản ───────────────────────── */

  sessionRow() {
    const db = this.db;
    if (!db || !db.currentId) return null;
    return S.sessionById(db, db.currentId) || null;
  }

  sessionId() {
    const db = this.db;
    return db ? db.currentId || null : null;
  }

  state(sid = null) {
    const row = sid ? S.sessionById(this.db, sid) : this.sessionRow();
    if (!row) return null;
    const st = S.loadState(row);
    if (st && this.active && this.active.sessionId === row.id) st.activeSpin = this.active;
    return st;
  }

  rotation(sid = null) {
    const row = sid ? S.sessionById(this.db, sid) : this.sessionRow();
    const r = row ? Number(row.rotation || 0) : 0;
    return Number.isFinite(r) ? r : 0;
  }

  /* ───────────────────────── SSE ───────────────────────── */

  frame(name, payload) {
    const msg = { event: name, data: payload, ts: E.nowMs() };
    return 'event: ' + name + '\ndata: ' + JSON.stringify(msg) + '\n\n';
  }

  publish(name, payload) {
    const chunk = enc.encode(this.frame(name, payload));
    for (const sub of Array.from(this.subs)) {
      try {
        sub.controller.enqueue(chunk);
      } catch (e) {
        this.dropSub(sub);
      }
    }
  }

  dropSub(sub) {
    if (!sub) return;
    try {
      clearInterval(sub.hb);
    } catch (e) {}
    this.subs.delete(sub);
  }

  publicStatePayload() {
    const st = this.state();
    const d = E.publicState(st);
    d.serverTime = E.nowMs();
    d.sessionCode = st ? st.code : null;
    return d;
  }

  pushState() {
    this.publish('STATE', this.publicStatePayload());
  }

  sse() {
    const self = this;
    const initial = enc.encode(self.frame('STATE', self.publicStatePayload()));
    let sub = null;
    const stream = new ReadableStream({
      start(controller) {
        sub = { controller, hb: 0 };
        self.subs.add(sub);
        try {
          controller.enqueue(initial);
        } catch (e) {}
        sub.hb = setInterval(function () {
          try {
            controller.enqueue(enc.encode(': ping\n\n'));
          } catch (e) {
            self.dropSub(sub);
          }
        }, 15000);
      },
      cancel() {
        self.dropSub(sub);
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });
  }

  /* ───────────────────────── Token ───────────────────────── */

  tokenOk(request, url) {
    if (!this.token) return false;
    let t = request.headers.get('X-Admin-Token') || '';
    if (!t) t = url.searchParams.get('t') || '';
    if (!t) {
      const ck = request.headers.get('Cookie') || '';
      for (const part of ck.split(';')) {
        const i = part.indexOf('=');
        if (i < 0) continue;
        if (part.slice(0, i).trim() === 'vq_admin') t = part.slice(i + 1).trim();
      }
    }
    return !!t && safeEqual(t, this.token);
  }

  /* ═══════════════════════════ NGHIỆP VỤ ═══════════════════════════ */

  /* ── Phiên ── */

  async createSession(staffNames, clients, settings, force = false) {
    if (this.spinning || this.auto) {
      return { ok: false, error: 'Vòng quay đang chạy. Hãy dừng trước khi tạo phiên mới.' };
    }
    const cur = this.state();
    if (cur && cur.history && cur.history.length && !force) {
      if (cur.status === 'running' || cur.status === 'paused') {
        return { ok: false, error: 'Đang có phiên chạy. Hãy dừng trước khi tạo phiên mới.' };
      }
      return { ok: false, error: 'needs-confirm' };
    }

    const db = this.db;
    const code = S.nextSessionCode(db);
    const sid = E.uid('se');
    const st = E.createSession(staffNames, clients, settings);
    const at = E.nowMs();
    S.createSessionRow(db, sid, code, st.staff, clients, st.settings, at);
    // mọi khách của phiên cũng được ghi vào KHO để đợt sau nạp lại từ đầu
    S.warehouseAdd(db, clients, at);
    db.currentId = sid;
    this.active = null;
    this.auto = false;
    this.paused = false;
    await this.ctx.storage.deleteAlarm().catch(function () {});
    await this.save();
    this.pushState();
    this.publish('ROUND_START', { round: 1, cycle: 1, code: code });
    return { ok: true, sessionId: sid, code: code };
  }

  async reset() {
    const db = this.db;
    const sid = db.currentId;
    this.auto = false;
    this.paused = false;
    this.active = null;
    await this.ctx.storage.deleteAlarm().catch(function () {});
    if (sid) {
      S.deleteSession(db, sid);
      db.currentId = null;
    }
    await this.save();
    this.pushState();
    return { ok: true };
  }

  async wipe() {
    this.auto = false;
    this.paused = false;
    this.active = null;
    this.db.currentId = null;
    const counts = S.wipeAll(this.db);
    await this.ctx.storage.deleteAlarm().catch(function () {});
    await this.save();
    this.pushState();
    return { ok: true, deleted: counts };
  }

  async newCycle() {
    const row = this.sessionRow();
    if (!row) return { ok: false, error: 'Chưa có phiên.' };
    const st = this.state();
    if (!st) return { ok: false, error: 'Không tìm thấy phiên.' };
    const nxt = (E.toInt(st.cycle, 1) || 1) + 1;
    S.advanceCycle(row, nxt, 1);
    await this.save();
    const st2 = this.state() || st;
    this.pushState();
    this.publish('CYCLE_START', {
      cycle: nxt,
      clients: st2.queue.length,
      staff: st2.staff.length,
      code: st2.code,
    });
    return { ok: true, cycle: nxt, clients: st2.queue.length };
  }

  /* ── Nhân viên ── */

  async staffAdd(entries) {
    const row = this.sessionRow();
    if (!row) return { ok: false, error: 'Chưa có phiên.' };
    const st = this.state() || {};
    const taken = new Set(
      (st.staff || []).map((s) => s.station || '').filter(Boolean).map((c) => c.toLowerCase())
    );
    for (const e of entries) {
      if (!e.station) {
        // ① bảng mã đài chuẩn theo tên → ② tuần tự nếu tên lạ
        e.station = E.pickStation(e.name, taken) || E.nextStationCode(taken);
        taken.add(e.station.toLowerCase());
      }
    }
    const added = S.addStaff(row, entries);
    await this.save();
    this.pushState();
    this.publish('STAFF_CHANGED', { added: added.length, mode: 'add' });
    return { ok: true, added: added };
  }

  async staffRemove(ids, names) {
    const row = this.sessionRow();
    if (!row) return { ok: false, error: 'Chưa có phiên.' };
    const n = S.removeStaff(row, ids, names);
    await this.save();
    this.pushState();
    this.publish('STAFF_CHANGED', { removed: n, mode: 'remove' });
    return { ok: true, removed: n };
  }

  /* ── Khách ── */

  async clientsAdd(items) {
    const row = this.sessionRow();
    if (!row) return { ok: false, error: 'Chưa có phiên.' };
    const res = S.addClients(row, items);
    S.warehouseAdd(this.db, items);
    await this.save();
    this.pushState();
    this.publish('QUEUE_CHANGED', { added: res.added.length, mode: 'add' });
    return { ok: true, added: res.added, skipped: res.skipped };
  }

  async clientsRemove(ids, usernames) {
    const row = this.sessionRow();
    if (!row) return { ok: false, error: 'Chưa có phiên.' };
    const n = S.removeClients(row, ids, usernames);
    await this.save();
    this.pushState();
    this.publish('QUEUE_CHANGED', { removed: n, mode: 'remove' });
    return { ok: true, removed: n };
  }

  /* ── Cài đặt ── */

  async updateSettings(patch) {
    const row = this.sessionRow();
    if (!row) return { ok: false, error: 'Chưa có phiên.' };
    const cur = E.mergeSettings(E.defaultSettings(), patch);
    row.settings = cur;
    row.updatedAt = E.nowMs();
    await this.save();
    this.pushState();
    this.publish('SETTINGS', { settings: cur });
    return { ok: true, settings: cur };
  }

  /* ── Quay ── */

  async wait(ms, spinId, totalMs) {
    let left = E.toInt(ms, 0);
    while (left > 0) {
      const chunk = Math.min(250, left);
      await sleep(chunk);
      left -= chunk;
      if (spinId) {
        this.publish('SPIN_RUNNING', {
          spinId: spinId,
          progress: totalMs ? 1 - left / totalMs : 1,
        });
      }
    }
  }

  async spinOnce() {
    if (this.spinning) return false;
    this.spinning = true;
    try {
      await this.load();
      return await this.spinImpl();
    } catch (e) {
      console.error('[vq] spin lỗi:', e && (e.stack || e.message));
      return false;
    } finally {
      this.spinning = false;
      await this.save();
      this.pushState();
      if (this.auto && !this.paused) {
        const st = this.state();
        const delay = st ? E.toInt((st.settings || {}).autoDelay, 1500) : 1500;
        await this.ctx.storage.setAlarm(Date.now() + Math.max(0, delay)).catch(function () {});
      }
    }
  }

  async spinImpl() {
    const row = this.sessionRow();
    if (!row) return false;
    let st = this.state();
    if (!st || !st.queue.length) return false;

    if (!st.pool.length) {
      // pool rỗng nhưng còn khách → mở vòng mới trước khi quay
      S.advanceRound(row, (E.toInt(st.round, 1) || 1) + 1);
      await this.save();
      st = this.state();
      if (!st) return false;
      this.publish('ROUND_START', { round: st.round, restored: st.staff.length });
    }

    const plan = E.planSpin(st);
    if (!plan) return false;

    const settings = st.settings || {};
    const duration = E.toInt(settings.spinDuration, 6000);
    const turns = E.toInt(settings.turns, 7);
    const jitter = E.randFloat() * 2 - 1;
    const fromRot = this.rotation(row.id);
    const toRot = E.targetAngle(plan.index, plan.wheelIds.length, fromRot, turns, jitter);
    const startAt = E.nowMs();
    const before = ((st.staff.find((s) => s.id === plan.staffId)) || {}).total || 0;
    const cycleNo = E.toInt(st.cycle, 1) || 1;

    // ① CHỐT KẾT QUẢ TRƯỚC KHI ANIMATE
    //    → reload / restart / mất kết nối không thể sinh lượt trùng.
    try {
      S.recordAssignment(row, plan, cycleNo, startAt);
    } catch (e) {
      console.warn('[vq] chốt kết quả thất bại:', e && e.message);
      return false;
    }
    S.setStatus(row, 'running');
    row.rotation = toRot;

    this.active = {
      sessionId: row.id,
      spinId: plan.spinId,
      startAt: startAt,
      duration: duration,
      round: plan.round,
      wheelIds: plan.wheelIds,
      wheelNames: plan.wheelNames,
      index: plan.index,
      fromRotation: fromRot,
      targetRotation: toRot,
      user: plan.user,
      phone: plan.phone || '',
    };
    await this.save();

    // ② SPIN_START → display bắt đầu chuyển động
    this.publish('SPIN_START', {
      spinId: plan.spinId,
      startAt: startAt,
      duration: duration,
      turns: turns,
      round: plan.round,
      cycle: cycleNo,
      wheelNames: plan.wheelNames,
      wheelIds: plan.wheelIds,
      index: plan.index,
      fromRotation: fromRot,
      targetRotation: toRot,
      user: E.maskUser(plan.user),
      phone: E.maskPhone(plan.phone || ''),
      staffTotalBefore: before,
      code: st.code,
    });

    // ③ chờ animation (phát SPIN_RUNNING định kỳ)
    await this.wait(duration, plan.spinId, duration);

    // ④ kim dừng đúng lát đã chọn — chỉ lúc này mới công bố
    this.publish('SPIN_FINISH', {
      spinId: plan.spinId,
      index: plan.index,
      targetRotation: toRot,
      staffId: plan.staffId,
    });

    const st2 = this.state();
    if (!st2) {
      this.active = null;
      return false;
    }
    const totalAfter = ((st2.staff.find((s) => s.id === plan.staffId)) || {}).total || before + 1;
    const revealMs = E.toInt((st2.settings || {}).revealMs, 3000);

    this.publish('WINNER_REVEAL', {
      spinId: plan.spinId,
      staffId: plan.staffId,
      staffName: plan.staffName,
      user: E.maskUser(plan.user),
      phone: E.maskPhone(plan.phone || ''),
      round: plan.round,
      cycle: cycleNo,
      staffTotal: totalAfter,
      revealMs: revealMs,
      sessionComplete: !st2.queue.length,
      roundComplete: !st2.pool.length && !!st2.queue.length,
      index: plan.index,
      code: st2.code,
    });
    this.publish('CELEBRATION', {
      spinId: plan.spinId,
      staffName: plan.staffName,
      confetti: !!(st2.settings || {}).confetti,
      fireworks: !!(st2.settings || {}).fireworks,
      revealMs: revealMs,
    });
    this.pushState();

    // ⑤ giữ hiệu ứng chúc mừng rồi MỚI loại nhân viên khỏi vòng
    await sleep(revealMs);

    this.publish('EMPLOYEE_REMOVE', {
      staffId: plan.staffId,
      round: plan.round,
      cycle: cycleNo,
    });

    // ⑥ hết đợt / hết phiên / mở vòng mới / chờ lượt kế tiếp
    const st3 = this.state();
    this.active = null;
    if (!st3) return false;

    if (!st3.queue.length) return await this.finishCycleOrSession(st3);

    if (!st3.pool.length) {
      const prev = st3.round;
      const count = E.toInt((st3.roundCounts || {})[String(prev)], 0);
      const pause = E.toInt((st3.settings || {}).roundPause, 3800);
      this.publish('ROUND_COMPLETE', {
        round: prev,
        count: count,
        staff: st3.staff.length,
        pauseMs: pause,
        cycle: cycleNo,
      });
      await sleep(pause);
      S.advanceRound(row, prev + 1);
      await this.save();
      const st4 = this.state() || st3;
      this.pushState();
      this.publish('ROUND_START', {
        round: st4.round,
        cycle: E.toInt(st4.cycle, 1) || 1,
        restored: st4.staff.length,
      });
    } else {
      S.setStatus(row, 'ready');
      await this.save();
      this.pushState();
    }
    return true;
  }

  async finishCycleOrSession(st) {
    const row = this.sessionRow();
    if (!row) return false;
    const s = st.settings || {};
    const cycleNo = E.toInt(st.cycle, 1) || 1;
    const summaryOne = E.summary(st);

    if (s.refillWarehouse === false) {
      S.setStatus(row, 'completed');
      await this.save();
      const st1 = this.state() || st;
      this.pushState();
      this.publish('SESSION_COMPLETE', { summary: E.summary(st1), code: st1.code });
      return true;
    }

    const count = E.toInt((st.roundCounts || {})[String(st.round)], 0);
    const pause = E.toInt(s.cyclePause, 6000);
    this.publish('CYCLE_COMPLETE', {
      cycle: cycleNo,
      round: st.round,
      count: count,
      staff: st.staff.length,
      pauseMs: pause,
      summary: summaryOne,
      code: st.code,
    });

    const maxCycles = E.toInt(s.maxCycles, 0);
    if (maxCycles > 0 && cycleNo >= maxCycles) {
      await sleep(pause);
      S.setStatus(row, 'completed');
      await this.save();
      const st1 = this.state() || st;
      this.pushState();
      this.publish('SESSION_COMPLETE', { summary: E.summary(st1), code: st1.code });
      return true;
    }

    await sleep(pause);
    // phiên bị đổi / reset trong lúc chờ → không nạp lại đợt cũ
    if (this.sessionId() !== row.id) return true;
    const r = await this.newCycle();
    return !!r.ok;
  }

  /* ── Tự động (alarm) ── */

  async startAuto() {
    if (this.auto) return { ok: true, auto: true };
    const st = this.state();
    if (!st || !st.queue.length) return { ok: false, error: 'Không còn khách để phân.' };
    this.auto = true;
    this.paused = false;
    await this.ctx.storage.setAlarm(Date.now() + 60).catch(function () {});
    await this.save();
    this.pushState();
    return { ok: true, auto: true };
  }

  async stopAuto() {
    this.auto = false;
    this.paused = false;
    await this.ctx.storage.deleteAlarm().catch(function () {});
    await this.save();
    this.pushState();
    return { ok: true, auto: false };
  }

  async pauseAuto() {
    this.paused = true;
    await this.ctx.storage.deleteAlarm().catch(function () {});
    await this.save();
    this.pushState();
    return { ok: true, paused: true };
  }

  async resumeAuto() {
    this.paused = false;
    if (this.auto) {
      await this.ctx.storage.setAlarm(Date.now() + 60).catch(function () {});
    }
    await this.save();
    this.pushState();
    return { ok: true, paused: false };
  }

  async alarm() {
    await this.load();
    if (!this.auto || this.paused) return;
    const st = this.state();
    if (!st || !st.queue.length) {
      this.auto = false;
      await this.save();
      this.pushState();
      return;
    }
    if (this.spinning) {
      await this.ctx.storage.setAlarm(Date.now() + 400).catch(function () {});
      return;
    }
    const ok = await this.spinOnce();
    if (!ok) {
      if (this.spinning) return;
      this.auto = false;
      await this.save();
      this.pushState();
      return;
    }
    if (this.auto && !this.paused) {
      const st2 = this.state();
      const delay = st2 ? E.toInt((st2.settings || {}).autoDelay, 1500) : 1500;
      await this.ctx.storage.setAlarm(Date.now() + Math.max(0, delay)).catch(function () {});
    }
  }

  /* ═══════════════════════════ HTTP ═══════════════════════════ */

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();

    await this.load();

    if (path === '/health') {
      return json({
        ok: true,
        uptime: Math.floor((Date.now() - this.startedAt) / 1000),
        clients: this.subs.size,
        spinning: this.spinning,
        auto: this.auto,
        paused: this.paused,
      });
    }

    if (method === 'GET' || method === 'HEAD') {
      if (path === '/api/public/state') {
        return json(this.publicStatePayload());
      }
      if (path === '/api/public/events') {
        return this.sse();
      }
      if (path === '/api/public/summary') {
        return json({ summary: E.summary(this.state()) });
      }
      if (path === '/api/public/ping') {
        return json({ ok: true, serverTime: E.nowMs() });
      }
      if (path.startsWith('/api/admin/')) {
        if (!this.tokenOk(request, url)) return fail('unauthorized', 401);
        return await this.adminGet(path, url);
      }
      return fail('not found', 404);
    }

    if (method === 'POST') {
      if (!path.startsWith('/api/')) return fail('not found', 404);
      if (path.startsWith('/api/public/')) return fail('not allowed', 405);
      if (!this.tokenOk(request, url)) return fail('unauthorized', 401);
      let body = {};
      try {
        body = (await request.json()) || {};
      } catch (e) {
        body = {};
      }
      return await this.adminPost(path, body);
    }

    return fail('not found', 404);
  }

  /* ── GET admin ── */

  async adminGet(path, url) {
    const q = (k, dflt) => {
      const v = url.searchParams.get(k);
      return v == null ? dflt : v;
    };

    if (path === '/api/admin/state') {
      const st = this.state();
      const d = E.adminState(st);
      d.serverTime = E.nowMs();
      d.code = st ? st.code : null;
      d.auto = this.auto;
      d.paused = this.paused;
      d.spinning = this.spinning;
      d.activeSpin = this.active;
      return json(d);
    }

    if (path === '/api/admin/sessions') {
      return json({ sessions: S.sessionList(this.db), current: this.sessionId() });
    }

    if (path === '/api/admin/history') {
      let sid = q('session', null);
      if (sid === 'all') sid = null;
      else if (!sid) sid = this.sessionId();
      const from = parseDateMs(q('from', ''));
      let to = parseDateMs(q('to', ''));
      if (to) to += 86399000;
      const limit = clampInt(q('limit', '5000'), 1, 20000, 5000);
      const offset = clampInt(q('offset', '0'), 0, 100000000, 0);
      const all = S.historyRows(this.db, {
        sessionId: sid,
        q: q('q', '') || null,
        staffId: q('staff', '') || null,
        from: from,
        to: to,
      });
      return json({ rows: all.slice(offset, offset + limit), total: all.length });
    }

    if (path === '/api/admin/find') {
      const s = q('q', '');
      return json({ matches: s ? S.findClient(this.db, s) : [] });
    }

    if (path === '/api/admin/queue') {
      const st = this.state();
      if (!st) return json({ queue: [] });
      const s = (q('q', '') || '').toLowerCase();
      const rows = st.queue.filter(
        (c) =>
          !s ||
          String(c.user).toLowerCase().includes(s) ||
          String(c.phone || '').includes(s)
      );
      return json({ queue: rows.slice(0, 5000), total: st.queue.length });
    }

    if (path === '/api/admin/stats') {
      const sid = q('session', '') || this.sessionId();
      return json({ stats: sid ? S.statsByStaff(this.db, sid) : [] });
    }

    if (path === '/api/admin/warehouse') {
      const s = q('q', '') || null;
      const limit = clampInt(q('limit', '5000'), 1, 20000, 5000);
      const offset = clampInt(q('offset', '0'), 0, 100000000, 0);
      const rows = S.warehouseList(this.db, s, limit, offset);
      return json({ rows: rows, total: S.warehouseCount(this.db, s) });
    }

    if (path === '/api/admin/copy') {
      const sid = q('session', '') || this.sessionId();
      if (!sid) return json({ lines: [], text: '' });
      const st = S.loadState(S.sessionById(this.db, sid));
      if (!st) return json({ lines: [], text: '' });
      let cyc = q('cycle', '');
      cyc = cyc ? parseInt(cyc, 10) : null;
      if (!Number.isFinite(cyc)) cyc = null;
      const lines = E.copyLines(st, cyc);
      return json({ lines: lines, text: lines.join('\n'), cycle: cyc || E.toInt(st.cycle, 1) || 1 });
    }

    if (path === '/api/admin/export.csv') {
      const sid = q('session', '') || this.sessionId();
      if (!sid) return fail('Chưa có phiên.');
      let st = S.loadState(S.sessionById(this.db, sid));
      if (!st) return fail('Không tìm thấy phiên.');
      const staffId = q('staff', '');
      let fname;
      if (staffId) {
        st = Object.assign({}, st, {
          history: (st.history || []).filter((h) => h.staffId === staffId),
        });
        const name = ((st.staff || []).find((s) => s.id === staffId) || {}).name || 'nhan-vien';
        fname = 'phankhach_' + st.code + '_' + String(name).replace(/\s+/g, '-') + '.csv';
      } else {
        fname = 'phankhach_' + st.code + '.csv';
      }
      const body = E.toCsv(st);
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="' + fname + '"',
          'Cache-Control': 'no-store',
        },
      });
    }

    if (path === '/api/admin/summary') {
      const sid = q('session', '') || this.sessionId();
      const st = sid ? S.loadState(S.sessionById(this.db, sid)) : null;
      return json({ summary: E.summary(st) });
    }

    return fail('not found', 404);
  }

  /* ── POST admin ── */

  async adminPost(path, body) {
    if (path === '/api/admin/preview') {
      const staff = E.normalizeList(body.staff || '', !!body.caseInsensitive);
      const clients = E.parseClients(body.clients || '', !!body.caseInsensitive);
      // mô hình KHO: khách đã có trong kho vẫn tạo phiên được (nạp lại mỗi đợt),
      // nên chỉ báo để Admin biết, KHÔNG chặn.
      const stock = S.warehouseMap(this.db);
      const dupWh = clients.clients.filter((c) => stock[c.user.toLowerCase()]).map((c) => c.user);
      return json({
        staff: {
          valid: staff.valid,
          count: staff.valid.length,
          duplicates: staff.duplicates,
          empty: staff.empty,
        },
        clients: {
          valid: clients.clients,
          count: clients.clients.length,
          duplicates: clients.duplicates,
          empty: clients.empty,
          phones: clients.clients.filter((c) => c.phone).length,
        },
        conflicts: [],
        inWarehouse: dupWh,
        warehouseTotal: S.warehouseCount(this.db),
      });
    }

    /* ── Kho khách hàng ── */
    if (path === '/api/admin/warehouse') {
      const items = E.parseClients(body.clients || '', !!body.caseInsensitive).clients;
      const res = S.warehouseAdd(this.db, items);
      await this.save();
      return json(Object.assign({ ok: true }, res));
    }

    if (path === '/api/admin/warehouse/remove') {
      const res = S.warehouseRemove(this.db, body.ids || null, body.usernames || null);
      await this.save();
      return json(res);
    }

    if (path === '/api/admin/warehouse/clear') {
      if (body.confirm !== 'CLEAR') return fail('Cần xác nhận.', 400);
      const res = S.warehouseClear(this.db);
      await this.save();
      return json(res);
    }

    /* ── Nhân viên trong phiên ── */
    if (path === '/api/admin/staff/add') {
      const staff = E.normalizeList(body.staff || '', !!body.caseInsensitive);
      if (!staff.valid.length) return fail('Không có nhân viên hợp lệ.');
      const entries = [];
      for (const s of staff.valid) {
        if (s && typeof s === 'object') {
          entries.push({
            id: s.id || '',
            name: s.name || '',
            station: s.station || '',
          });
          continue;
        }
        const parts = E.parseStaffLine(s);
        if (parts[0]) entries.push({ name: parts[0], station: parts[1] });
      }
      if (!entries.length) return fail('Không có nhân viên hợp lệ.');
      return json(await this.staffAdd(entries));
    }

    if (path === '/api/admin/staff/remove') {
      return json(await this.staffRemove(body.ids || null, body.names || null));
    }

    /* ── Sửa mã đài theo BẢNG CHUẨN (chạy 1 lần để sửa dữ liệu cũ) ── */
    if (path === '/api/admin/stations/fix') {
      let changed = 0;
      const sessions = this.db.sessions || [];
      for (const s of sessions) {
        for (const st of s.staff || []) {
          const want = E.stationFor(st.name);
          if (want && st.station !== want) {
            st.station = want;
            changed++;
          }
        }
      }
      if (changed) {
        for (const s of sessions) s.updatedAt = E.nowMs();
        await this.save();
        this.pushState();
      }
      return json({ ok: true, changed: changed, sessions: sessions.length });
    }

    /* ── Khách trong hàng chờ ── */
    if (path === '/api/admin/clients/add') {
      const items = E.parseClients(body.clients || '', !!body.caseInsensitive).clients;
      if (!items.length) return fail('Không có khách hợp lệ.');
      return json(await this.clientsAdd(items));
    }

    if (path === '/api/admin/clients/remove') {
      return json(await this.clientsRemove(body.ids || null, body.usernames || null));
    }

    /* ── Đợt mới (nạp lại kho từ đầu) ── */
    if (path === '/api/admin/cycle') {
      if (this.spinning || this.auto) {
        return fail('Hãy dừng vòng quay trước khi mở đợt mới.', 409);
      }
      return json(await this.newCycle());
    }

    /* ── Phiên ── */
    if (path === '/api/admin/session') {
      const staff = E.normalizeList(body.staff || '', !!body.caseInsensitive);
      const clients = E.parseClients(body.clients || '', !!body.caseInsensitive);
      if (!staff.valid.length) return fail('Cần ít nhất một nhân viên.');
      if (!clients.clients.length) return fail('Cần ít nhất một khách hàng.');
      const res = await this.createSession(
        staff.valid,
        clients.clients,
        body.settings,
        !!body.force
      );
      if (!res.ok) {
        return json(res, res.error === 'needs-confirm' ? 409 : 400);
      }
      return json(res);
    }

    /* ── Quay ── */
    if (path === '/api/admin/spin') {
      if (this.spinning) return fail('Đang quay, vui lòng chờ.', 409);
      const st = this.state();
      if (!st || !st.queue.length) return fail('Không còn khách để phân.', 409);
      this.ctx.waitUntil(this.spinOnce().catch(function () {}));
      return json({ ok: true, started: true });
    }

    if (path === '/api/admin/auto') {
      const act = body.action || 'start';
      if (act === 'start') return json(await this.startAuto());
      if (act === 'stop') return json(await this.stopAuto());
      if (act === 'pause') return json(await this.pauseAuto());
      if (act === 'resume') return json(await this.resumeAuto());
      return fail('action không hợp lệ');
    }

    if (path === '/api/admin/pause') return json(await this.pauseAuto());
    if (path === '/api/admin/resume') return json(await this.resumeAuto());

    if (path === '/api/admin/settings') {
      return json(await this.updateSettings(body.settings || {}));
    }

    if (path === '/api/admin/session/delete') {
      // Xoá MỘT phiên theo id (dọn phiên test / phiên rác) — không đụng
      // kho hay các phiên khác. Nếu đúng phiên hiện tại → current về null.
      if (this.spinning || this.auto) return fail('Hãy dừng vòng quay trước.', 409);
      const sid = String(body.session_id || '').trim();
      if (!sid) return fail('Thiếu session_id.', 400);
      const row = S.sessionById(this.db, sid);
      if (!row) return fail('Không tìm thấy phiên.', 404);
      const users = (row.clients || []).map((c) => c.user);
      S.warehouseRemove(this.db, null, users);
      S.deleteSession(this.db, sid);
      if (this.sessionId() === sid) {
        this.db.currentId = null;
        // phiên còn lại gần nhất thành phiên hiện tại
        const rest = S.sessionList(this.db);
        if (rest.length) this.db.currentId = rest[0].id;
      }
      await this.save();
      this.pushState();
      return json({ ok: true, deleted: sid });
    }

    if (path === '/api/admin/reset') {
      if (body.confirm !== 'RESET') return fail('Cần xác nhận.', 400);
      if (this.spinning || this.auto) return fail('Hãy dừng vòng quay trước khi đặt lại.', 409);
      return json(await this.reset());
    }

    if (path === '/api/admin/wipe') {
      if (body.confirm !== 'WIPE') return fail('Cần xác nhận.', 400);
      if (this.spinning || this.auto) return fail('Hãy dừng vòng quay trước khi xoá.', 409);
      return json(await this.wipe());
    }

    return fail('not found', 404);
  }
}
