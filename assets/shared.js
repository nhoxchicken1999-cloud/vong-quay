/*!
 * shared.js — Vòng quay phân khách · V3 Premium
 * Thành phần dùng chung cho Admin & Trang trình chiếu:
 *   • Icons       — bộ SVG icon đồng bộ (không dùng emoji)
 *   • SSE         — kết nối realtime /api/public/events (EventSource, tự retry)
 *   • Sound       — tick khi quay & fanfare công bố (WebAudio tổng hợp, offline)
 *   • Confetti    — pháo giấy từ hai góc màn hình
 *   • Fireworks   — pháo hoa nhiều màu
 *   • WheelRenderer — vòng quay Canvas 2D hỗ trợ Retina
 *
 * LƯU Ý BẢO MẬT: Trang trình chiếu chỉ nhận dữ liệu ĐÃ CHE từ máy chủ
 * (xem engine.public_state). Không lưu dữ liệu khách vào localStorage.
 */
(function () {
  'use strict';

  /* ══════════════════════════════════════════════════════════════
     ICONS — SVG path (24×24, stroke 1.8)
     ══════════════════════════════════════════════════════════════ */
  var ICON_PATHS = {
    wheel: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.6"/><path d="M12 3v6.4M12 14.6V21M3 12h6.4M14.6 12H21M5.6 5.6l4.5 4.5M13.9 13.9l4.5 4.5M18.4 5.6l-4.5 4.5M10.1 13.9l-4.5 4.5"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    userCheck: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><polyline points="16 11 18 13 22 9"/>',
    userClock: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><circle cx="18" cy="16" r="4.5"/><path d="M18 14v2.2l1.5 1"/>',
    clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    layers: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
    maximize: '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>',
    minimize: '<path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/>',
    volume: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
    volumeX: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/>',
    play: '<polygon points="6 3 20 12 6 21 6 3"/>',
    pause: '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>',
    stop: '<rect x="5" y="5" width="14" height="14" rx="2.5"/>',
    refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    dashboard: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
    list: '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>',
    sliders: '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>',
    checkCircle: '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>',
    alert: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
    search: '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
    trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>',
    edit: '<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4Z"/>',
    plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
    x: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
    external: '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>',
    trophy: '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>',
    chart: '<line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>',
    database: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/>',
    lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    info: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>',
    sparkles: '<path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/>',
    monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/>',
    medal: '<circle cx="12" cy="8" r="6"/><path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11"/>',
    target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
    arrowUp: '<line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/>',
    chevronDown: '<polyline points="6 9 12 15 18 9"/>',
    wifi: '<path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/>',
    archive: '<polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5" rx="1"/><line x1="10" y1="12" x2="14" y2="12"/>',
    copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'
  };

  function icon(name, cls) {
    var p = ICON_PATHS[name];
    if (!p) return '';
    return '<svg class="ic' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" aria-hidden="true">' + p + '</svg>';
  }

  /** Gắn icon vào mọi phần tử [data-ic] (kể cả phần tử mới thêm). */
  function hydrateIcons(root) {
    (root || document).querySelectorAll('[data-ic]').forEach(function (elx) {
      if (elx.getAttribute('data-ic-done')) return;
      elx.innerHTML = icon(elx.getAttribute('data-ic'), elx.getAttribute('data-ic-class') || '');
      elx.setAttribute('data-ic-done', '1');
    });
  }

  var ESC_CODES = { 38: "amp", 60: "lt", 62: "gt", 34: "quot", 39: "#39" };
  var AMP = String.fromCharCode(38);

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return AMP + ESC_CODES[c.charCodeAt(0)] + ";";
    });
  }

  function el(tag, attrs, html) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'class') n.className = attrs[k];
      else if (k === 'text') n.textContent = attrs[k];
      else n.setAttribute(k, attrs[k]);
    });
    if (html != null) n.innerHTML = html;
    return n;
  }

  /* ══════════════════════════════════════════════════════════════
     API — gọi máy chủ local (fetch JSON)
     ══════════════════════════════════════════════════════════════ */
  var Api = {
    get: function (path) {
      return fetch(path, { headers: { 'Accept': 'application/json' } }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      });
    },
    post: function (path, body, token) {
      var h = { 'Content-Type': 'application/json', 'Accept': 'application/json' };
      if (token) h['X-Admin-Token'] = token;
      return fetch(path, { method: 'POST', headers: h, body: JSON.stringify(body || {}) })
        .then(function (r) { return r.json().then(function (j) { return { status: r.status, ok: r.ok, data: j }; }); });
    }
  };

  /* ══════════════════════════════════════════════════════════════
     SSE — nhận sự kiện realtime từ máy chủ
     /api/public/events là kênh công khai (đã che dữ liệu khách).
     ══════════════════════════════════════════════════════════════ */
  var SSE = (function () {
    var es = null;
    var handlers = {};      // eventName → [fn]
    var anyHandlers = [];   // nhận mọi sự kiện
    var retryTimer = 0;
    var backoff = 1000;
    var connected = false;

    function dispatch(name, data, raw) {
      (handlers[name] || []).slice().forEach(function (h) {
        try { h(data, raw); } catch (e) { console.error('[sse:' + name + ']', e); }
      });
      anyHandlers.slice().forEach(function (h) {
        try { h(name, data, raw); } catch (e) { console.error('[sse:*]', e); }
      });
    }

    /** Máy chủ bọc payload trong envelope {event, data, ts} — bóc ra trước
     *  khi phân phát để mọi handler nhận đúng object nghiệp vụ. */
    function unwrap(msg) {
      if (msg && typeof msg === 'object' && 'data' in msg && 'event' in msg) {
        return msg.data;
      }
      return msg;
    }

    function connect() {
      if (typeof EventSource === 'undefined') return;
      try { if (es) es.close(); } catch (e) {}
      es = new EventSource('/api/public/events');

      es.onopen = function () {
        backoff = 1000;
        if (!connected) { connected = true; dispatch('___connected', {}); }
      };

      // Sự kiện có tên: SPIN_START, SPIN_RUNNING, SPIN_FINISH, WINNER_REVEAL, …
      ['STATE', 'SETTINGS', 'SPIN_START', 'SPIN_RUNNING', 'SPIN_FINISH', 'WINNER_REVEAL',
       'CELEBRATION', 'EMPLOYEE_REMOVE', 'ROUND_COMPLETE', 'ROUND_START', 'SESSION_COMPLETE'
      ].forEach(function (name) {
        try { es.addEventListener(name, function (ev) {
          var data = null;
          try { data = JSON.parse(ev.data); } catch (e) { data = ev.data; }
          dispatch(name, unwrap(data), ev);
        }); } catch (e) {}
      });

      es.onerror = function () {
        try { es.close(); } catch (e) {}
        es = null;
        connected = false;
        dispatch('___disconnected', {});
        clearTimeout(retryTimer);
        retryTimer = setTimeout(function () {
          backoff = Math.min(backoff * 1.6, 8000);
          connect();
        }, backoff);
      };
    }

    return {
      connect: connect,
      on: function (name, fn) {
        (handlers[name] = handlers[name] || []).push(fn);
        return function () {
          handlers[name] = handlers[name].filter(function (h) { return h !== fn; });
        };
      },
      onAny: function (fn) {
        anyHandlers.push(fn);
        return function () { anyHandlers = anyHandlers.filter(function (h) { return h !== fn; }); };
      },
      isConnected: function () { return connected; }
    };
  })();

  /* ══════════════════════════════════════════════════════════════
     SOUND — WebAudio tổng hợp âm thanh (không cần file, offline)
     ══════════════════════════════════════════════════════════════ */
  var Sound = {
    ctx: null,
    enabled: true,
    volume: 0.8,          // 0..1 — nhân với âm lượng từng nốt
    _lastTick: 0,
    _noiseBuf: null,

    ensure: function () {
      if (!this.ctx) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        try { this.ctx = new AC(); } catch (e) { return null; }
      }
      if (this.ctx.state === 'suspended') {
        try { this.ctx.resume().catch(function () {}); } catch (e) {}
      }
      return this.ctx;
    },

    /** Mở khoá audio theo chính sách autoplay của trình duyệt (gọi khi user click). */
    unlock: function () { this.ensure(); },

    _tone: function (freq, start, dur, type, vol, slideTo) {
      var ctx = this.ensure();
      if (!ctx || !this.enabled || this.volume <= 0) return;
      var t0 = ctx.currentTime + (start || 0);
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(freq, t0);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(40, slideTo), t0 + dur);
      var v = (vol || 0.08) * this.volume;
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0012, v), t0 + Math.min(0.015, dur * 0.25));
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.03);
    },

    /** Buffer tiếng ồn trắng dùng chung (tạo một lần). */
    _noise: function () {
      var ctx = this.ensure();
      if (!ctx) return null;
      if (!this._noiseBuf) {
        var len = Math.floor(ctx.sampleRate * 1.4);
        var buf = ctx.createBuffer(1, len, ctx.sampleRate);
        var d = buf.getChannelData(0);
        for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
        this._noiseBuf = buf;
      }
      return this._noiseBuf;
    },

    /** Tiếng ồn đã lọc — gió lướt, trống, chũm chọe, pháo. */
    _noiseHit: function (start, dur, vol, type, freq, q, sweepTo) {
      var ctx = this.ensure();
      if (!ctx || !this.enabled || this.volume <= 0) return;
      var buf = this._noise();
      if (!buf) return;
      var t0 = ctx.currentTime + (start || 0);
      var src = ctx.createBufferSource();
      src.buffer = buf;
      var f = ctx.createBiquadFilter();
      f.type = type || 'bandpass';
      f.frequency.setValueAtTime(freq || 1200, t0);
      if (sweepTo) f.frequency.exponentialRampToValueAtTime(Math.max(60, sweepTo), t0 + dur);
      f.Q.value = q == null ? 1 : q;
      var g = ctx.createGain();
      var v = (vol || 0.05) * this.volume;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0012, v), t0 + Math.min(0.022, dur * 0.22));
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      src.connect(f);
      f.connect(g);
      g.connect(ctx.destination);
      src.start(t0);
      src.stop(t0 + dur + 0.05);
    },

    /** Tiếng "tick" khi kim chỉ lướt qua vạch lát mới. */
    tick: function () {
      if (!this.enabled) return;
      var now = performance.now();
      if (now - this._lastTick < 22) return;
      this._lastTick = now;
      var f = 1450 + Math.random() * 350;
      this._tone(f, 0, 0.045, 'square', 0.028, f * 0.55);
    },

    /** Âm công bố kết quả. */
    reveal: function () {
      if (!this.enabled) return;
      var notes = [523.25, 659.25, 783.99, 1046.5];
      var self = this;
      notes.forEach(function (f, i) {
        self._tone(f, i * 0.085, 0.55, 'triangle', 0.10);
        self._tone(f * 2, i * 0.085, 0.32, 'sine', 0.035);
      });
      this._tone(1318.5, 0.40, 0.8, 'sine', 0.07);
    },

    /** Fanfare chúc mừng (~2.4s) khi trúng. */
    celebrate: function () {
      if (!this.enabled) return;
      var seq = [
        [523.25, 0.00, 0.30], [659.25, 0.14, 0.30], [783.99, 0.28, 0.34],
        [1046.5, 0.44, 0.50], [783.99, 0.78, 0.26], [1046.5, 0.92, 0.90]
      ];
      var self = this;
      seq.forEach(function (n) {
        self._tone(n[0], n[1], n[2], 'triangle', 0.10);
        self._tone(n[0] * 2, n[1], n[2] * 0.6, 'sine', 0.030);
      });
      // hợp âm kết
      [523.25, 659.25, 783.99].forEach(function (f) {
        self._tone(f, 0.92, 1.1, 'sine', 0.05);
      });
    },

    /** Âm hoàn thành vòng (round complete). */
    round: function () {
      if (!this.enabled) return;
      this._tone(660, 0, 0.22, 'triangle', 0.08);
      this._tone(880, 0.16, 0.34, 'triangle', 0.08);
    },

    /** Âm tổng kết phiên (session complete). */
    finish: function () {
      if (!this.enabled) return;
      var self = this;
      [392, 523.25, 659.25, 783.99, 1046.5].forEach(function (f, i) {
        self._tone(f, i * 0.13, 0.65, 'triangle', 0.09);
      });
      this._tone(1568, 0.66, 1.2, 'sine', 0.06);
    },

    /** Âm báo nhẹ khi bắt đầu quay. */
    start: function () {
      if (!this.enabled) return;
      this._tone(392, 0, 0.16, 'triangle', 0.06, 660);
    },

    click: function () {
      if (!this.enabled) return;
      this._tone(880, 0, 0.05, 'sine', 0.04);
    },

    /* ────────── Bộ âm nâng cao (V4) ────────── */

    /** Tiếng gió rít khi vòng quay bắt đầu tăng tốc. */
    whoosh: function (dur) {
      if (!this.enabled) return;
      var d = dur || 0.85;
      this._noiseHit(0, d, 0.085, 'bandpass', 320, 0.9, 2600);
      this._noiseHit(d * 0.55, d * 0.6, 0.045, 'highpass', 1800, 0.6, 5200);
    },

    /** Tiếng trống dồn (kick) — dùng lúc kim dừng. */
    drum: function (start, vol) {
      if (!this.enabled) return;
      var s = start || 0;
      this._tone(96, s, 0.34, 'sine', vol || 0.17, 46);
      this._tone(180, s, 0.11, 'triangle', (vol || 0.17) * 0.5);
      this._noiseHit(s, 0.09, 0.05, 'lowpass', 340, 0.7);
    },

    /** Ba tiếng trống dồn dập trước khi công bố. */
    roll: function () {
      if (!this.enabled) return;
      for (var i = 0; i < 5; i++) {
        this.drum(i * 0.085, 0.09 + i * 0.014);
      }
    },

    /** Chũm chọe — tiếng kim loại sáng khi trúng. */
    cymbal: function (start) {
      if (!this.enabled) return;
      var s = start || 0;
      this._noiseHit(s, 1.05, 0.06, 'highpass', 6200, 0.5);
      this._noiseHit(s, 0.7, 0.035, 'bandpass', 9800, 0.8);
      [2489, 3151, 4210].forEach(function (f) {
        Sound._tone(f, s, 0.55, 'sine', 0.012);
      });
    },

    /** Chuỗi nốt lấp lánh tăng dần (rắc kim tuyến). */
    sparkle: function () {
      if (!this.enabled) return;
      var self = this;
      var base = [1318.5, 1568, 1760, 2093, 2349, 2637];
      base.forEach(function (f, i) {
        self._tone(f * (1 + Math.random() * 0.02), i * 0.055, 0.20, 'sine', 0.028);
      });
    },

    /** Gong trầm — chuyển đợt / mở đợt mới. */
    gong: function () {
      if (!this.enabled) return;
      this._tone(146.83, 0, 2.6, 'sine', 0.10, 140);
      this._tone(220, 0.02, 2.2, 'triangle', 0.055);
      this._tone(293.66, 0.03, 1.8, 'sine', 0.038);
      this._noiseHit(0, 0.9, 0.05, 'lowpass', 900, 0.6, 180);
    },

    /** Tiếng "pop" nhỏ khi mở/đóng khối UI. */
    pop: function () {
      if (!this.enabled) return;
      this._tone(520, 0, 0.10, 'sine', 0.05, 1040);
    },

    /** Đại tiệc kết thúc: gong + chũm chọe + sparkle trải dài. */
    finale: function () {
      if (!this.enabled) return;
      this.gong();
      this.cymbal(0.06);
      this.sparkle();
      var self = this;
      [0.35, 0.75, 1.15].forEach(function (t, i) {
        self.drum(t, 0.13 - i * 0.02);
      });
      [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach(function (f, i) {
        self._tone(f, 0.5 + i * 0.10, 1.6, 'triangle', 0.075);
      });
    }
  };

  /* ══════════════════════════════════════════════════════════════
     CONFETTI — pháo giấy trên canvas toàn màn hình
     ══════════════════════════════════════════════════════════════ */
  var Confetti = (function () {
    var canvas = null, ctx = null, parts = [], raf = 0, W = 0, H = 0, dpr = 1;
    var COLORS = ['#2563EB', '#D4A853', '#16A34A', '#DB2777', '#7C3AED', '#0EA5A4', '#EA580C', '#F0D9A3', '#3B82F6'];

    function ensure() {
      if (canvas) return;
      canvas = document.getElementById('confetti');
      if (!canvas) { canvas = document.createElement('canvas'); canvas.id = 'confetti'; document.body.appendChild(canvas); }
      ctx = canvas.getContext('2d');
      resize();
      window.addEventListener('resize', resize);
    }
    function resize() {
      if (!canvas) return;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = window.innerWidth; H = window.innerHeight;
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      canvas.style.width = W + 'px';
      canvas.style.height = H + 'px';
      if (ctx) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.scale(dpr, dpr); }
    }
    function spawn(x, y, vx, vy, n) {
      for (var i = 0; i < n; i++) {
        var ang = Math.atan2(vy, vx) + (Math.random() - 0.5) * 1.3;
        var spd = Math.hypot(vx, vy) * (0.45 + Math.random() * 0.95);
        var r = Math.random();
        var shape = r < 0.22 ? 'circle' : r < 0.38 ? 'ribbon' : r < 0.5 ? 'star' : r < 0.56 ? 'heart' : 'rect';
        parts.push({
          x: x, y: y,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          w: 6 + Math.random() * 7,
          h: 4 + Math.random() * 6,
          rot: Math.random() * Math.PI,
          vr: (Math.random() - 0.5) * 0.34,
          col: COLORS[(Math.random() * COLORS.length) | 0],
          life: 1900 + Math.random() * 1100,
          born: performance.now(),
          shape: shape,
          sway: Math.random() * Math.PI * 2,
          // vệt lấp lánh cho ribbon/star/heart
          trail: shape === 'rect' || shape === 'circle' ? 0 : (Math.random() < 0.5 ? 1 : 0)
        });
      }
    }
    function drawStar(g, r) {
      g.beginPath();
      for (var i = 0; i < 5; i++) {
        var a = -Math.PI / 2 + i * Math.PI * 2 / 5;
        g.lineTo(Math.cos(a) * r, Math.sin(a) * r);
        var a2 = a + Math.PI / 5;
        g.lineTo(Math.cos(a2) * r * 0.45, Math.sin(a2) * r * 0.45);
      }
      g.closePath();
      g.fill();
    }
    function drawHeart(g, w, h) {
      g.beginPath();
      g.moveTo(0, h * 0.32);
      g.bezierCurveTo(-w * 0.55, -h * 0.42, -w * 0.22, -h * 0.85, 0, -h * 0.3);
      g.bezierCurveTo(w * 0.22, -h * 0.85, w * 0.55, -h * 0.42, 0, h * 0.32);
      g.closePath();
      g.fill();
    }
    function frame(now) {
      if (!ctx) return;
      ctx.clearRect(0, 0, W, H);
      var alive = 0;
      for (var i = 0; i < parts.length; i++) {
        var p = parts[i];
        var age = now - p.born;
        if (age > p.life) continue;
        alive++;
        p.vy += 0.22;
        p.vx *= 0.992;
        p.vy *= 0.992;
        p.x += p.vx + Math.sin(p.sway + age * 0.004) * 0.9;
        p.y += p.vy;
        p.rot += p.vr;
        var alpha = age > p.life - 500 ? (p.life - age) / 500 : 1;
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.col;
        if (p.trail) { ctx.shadowColor = p.col; ctx.shadowBlur = 7; }
        if (p.shape === 'circle') {
          ctx.beginPath(); ctx.arc(0, 0, p.w * 0.42, 0, Math.PI * 2); ctx.fill();
        } else if (p.shape === 'ribbon') {
          var rw = p.w * 0.5, rh = p.h * 2.6;
          ctx.beginPath();
          ctx.moveTo(-rw, -rh / 2);
          ctx.quadraticCurveTo(rw * Math.sin(age * 0.008 + p.sway), 0, -rw, rh / 2);
          ctx.quadraticCurveTo(rw * Math.cos(age * 0.008 + p.sway) * 1.4, 0, rw, -rh / 2);
          ctx.closePath();
          ctx.fill();
        } else if (p.shape === 'star') {
          drawStar(ctx, p.w * 0.62);
        } else if (p.shape === 'heart') {
          drawHeart(ctx, p.w * 1.35, p.h * 1.35);
        } else {
          ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * (0.55 + Math.abs(Math.cos(age * 0.006)) * 0.45));
        }
        ctx.restore();
      }
      parts = parts.filter(function (p) { return now - p.born <= p.life; });
      if (alive > 0) raf = requestAnimationFrame(frame);
      else { raf = 0; ctx.clearRect(0, 0, W, H); }
    }
    return {
      /** Pháo giấy: từ tâm + hai góc dưới màn hình. */
      fire: function (opts) {
        if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        ensure();
        opts = opts || {};
        spawn(W * 0.5, H * 0.36, (Math.random() - 0.5) * 2, -13, opts.center == null ? 70 : opts.center);
        spawn(W * 0.06, H * 0.9, 15, -16, opts.corners == null ? 55 : opts.corners);
        spawn(W * 0.94, H * 0.9, -15, -16, opts.corners == null ? 55 : opts.corners);
        if (!raf) raf = requestAnimationFrame(frame);
      },
      /** Bắn thêm pháo giấy trong khoảng thời gian dài (dùng cho tổng kết). */
      rain: function (ms) {
        var t0 = performance.now();
        var iv = setInterval(function () {
          if (performance.now() - t0 > (ms || 4000)) return clearInterval(iv);
          spawn(Math.random() * W, -20, (Math.random() - 0.5) * 4, 2 + Math.random() * 4, 26);
          if (!raf) raf = requestAnimationFrame(frame);
        }, 420);
      }
    };
  })();

  /* ══════════════════════════════════════════════════════════════
     FIREWORKS — pháo hoa nhiều màu (tên lửa bắn lên rồi nổ)
     ══════════════════════════════════════════════════════════════ */
  var Fireworks = (function () {
    var canvas = null, ctx = null, rockets = [], sparks = [], stars = [];
    var raf = 0, W = 0, H = 0, dpr = 1;
    var COLORS = ['#FFD166', '#F4845F', '#8ECAE6', '#C77DFF', '#95D5B2', '#FDE4CF', '#FFB3C6', '#F9DC5C'];

    function ensure() {
      if (canvas) return;
      canvas = document.getElementById('fx');
      if (!canvas) {
        canvas = document.createElement('canvas');
        canvas.id = 'fx';
        canvas.style.cssText = 'position:fixed;inset:0;z-index:93;pointer-events:none;width:100%;height:100%;';
        document.body.appendChild(canvas);
      }
      ctx = canvas.getContext('2d');
      resize();
      window.addEventListener('resize', resize);
    }
    function resize() {
      if (!canvas) return;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = window.innerWidth; H = window.innerHeight;
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      canvas.style.width = W + 'px';
      canvas.style.height = H + 'px';
      if (ctx) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.scale(dpr, dpr); }
    }
    function launch(x, targetY, color) {
      rockets.push({
        x: x == null ? W * (0.18 + Math.random() * 0.64) : x,
        y: H + 8,
        ty: targetY == null ? H * (0.16 + Math.random() * 0.3) : targetY,
        vy: -(9.5 + Math.random() * 3.2),
        vx: (Math.random() - 0.5) * 1.6,
        col: color || COLORS[(Math.random() * COLORS.length) | 0],
        born: performance.now()
      });
    }
    function explode(x, y, col, kind) {
      var base = col || COLORS[(Math.random() * COLORS.length) | 0];
      var style = kind || (Math.random() < 0.18 ? 'ring' : Math.random() < 0.26 ? 'willow' : 'burst');
      var n, i, a, sp;

      if (style === 'ring') {
        n = 64;
        for (i = 0; i < n; i++) {
          a = (i / n) * Math.PI * 2;
          sp = 4.6 + Math.random() * 0.35;
          sparks.push({
            x: x, y: y,
            vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
            col: Math.random() < 0.12 ? '#FFFFFF' : base,
            life: 980 + Math.random() * 260,
            born: performance.now(),
            r: 1.4 + Math.random() * 1.4,
            drag: 0.976, gravity: 0.05
          });
        }
      } else if (style === 'willow') {
        n = 54;
        for (i = 0; i < n; i++) {
          a = (i / n) * Math.PI * 2 + Math.random() * 0.2;
          sp = 1.4 + Math.random() * 3.2;
          sparks.push({
            x: x, y: y,
            vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 1.1,
            col: Math.random() < 0.22 ? '#FFE9A8' : base,
            life: 1500 + Math.random() * 900,
            born: performance.now(),
            r: 1.1 + Math.random() * 1.3,
            drag: 0.985, gravity: 0.085
          });
        }
      } else {
        n = 46 + (Math.random() * 34 | 0);
        for (i = 0; i < n; i++) {
          a = (i / n) * Math.PI * 2 + Math.random() * 0.16;
          sp = 2.2 + Math.random() * 4.6;
          sparks.push({
            x: x, y: y,
            vx: Math.cos(a) * sp,
            vy: Math.sin(a) * sp,
            col: Math.random() < 0.18 ? '#FFFFFF'
              : (Math.random() < 0.35 ? COLORS[(Math.random() * COLORS.length) | 0] : base),
            life: 680 + Math.random() * 520,
            born: performance.now(),
            r: 1.3 + Math.random() * 1.8,
            drag: 0.985, gravity: 0.045
          });
        }
      }
      // hạt sao lấp lánh quanh tâm
      for (var j = 0; j < 8; j++) {
        stars.push({
          x: x + (Math.random() - 0.5) * 90,
          y: y + (Math.random() - 0.5) * 70,
          born: performance.now(),
          life: 780 + Math.random() * 620,
          col: '#FFE9A8',
          r: 1 + Math.random() * 1.6
        });
      }
    }
    function frame(now) {
      if (!ctx) return;
      ctx.clearRect(0, 0, W, H);
      var alive = 0;

      for (var i = 0; i < rockets.length; i++) {
        var r = rockets[i];
        alive++;
        r.x += r.vx; r.y += r.vy; r.vy += 0.16;
        ctx.save();
        ctx.globalAlpha = 0.95;
        ctx.strokeStyle = r.col;
        ctx.lineWidth = 2.1;
        ctx.shadowColor = r.col;
        ctx.shadowBlur = 9;
        ctx.beginPath();
        ctx.moveTo(r.x, r.y);
        ctx.lineTo(r.x - r.vx * 2.2, r.y - r.vy * 2.2);
        ctx.stroke();
        ctx.restore();
        if (r.y <= r.ty || r.vy >= -1.4) {
          explode(r.x, r.y, r.col);
          rockets.splice(i, 1); i--;
        }
      }

      for (var k = 0; k < sparks.length; k++) {
        var s = sparks[k];
        var age = now - s.born;
        if (age > s.life) continue;
        alive++;
        var dg = s.drag || 0.985, gr = s.gravity == null ? 0.045 : s.gravity;
        s.vx *= dg; s.vy = s.vy * dg + gr;
        s.x += s.vx; s.y += s.vy;
        var al = age > s.life - 260 ? (s.life - age) / 260 : 1;
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, al));
        ctx.fillStyle = s.col;
        if (age % 90 < 45) { ctx.shadowColor = s.col; ctx.shadowBlur = 6; }
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      sparks = sparks.filter(function (p) { return now - p.born <= p.life; });

      for (var m = 0; m < stars.length; m++) {
        var st = stars[m];
        var sage = now - st.born;
        if (sage > st.life) continue;
        alive++;
        var tw = 0.55 + 0.45 * Math.sin(sage * 0.017 + m);
        var sal = (sage > st.life - 300 ? (st.life - sage) / 300 : 1) * tw;
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, sal));
        ctx.fillStyle = st.col;
        ctx.shadowColor = st.col;
        ctx.shadowBlur = 8;
        ctx.beginPath();
        ctx.arc(st.x, st.y, st.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      stars = stars.filter(function (p) { return now - p.born <= p.life; });

      if (alive > 0) raf = requestAnimationFrame(frame);
      else { raf = 0; ctx.clearRect(0, 0, W, H); }
    }
    return {
      /** Bắn n quả pháo hoa tuần tự trong ~duration ms. */
      burst: function (count, duration) {
        if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        ensure();
        var n = count == null ? 5 : count;
        var dur = duration == null ? 1400 : duration;
        var gap = Math.max(140, dur / n);
        for (var i = 0; i < n; i++) {
          setTimeout(function () { launch(); }, i * gap);
        }
        if (!raf) raf = requestAnimationFrame(frame);
      },
      /** Trình bày dài khi tổng kết phiên. */
      show: function (ms) {
        ensure();
        var t0 = performance.now();
        var iv = setInterval(function () {
          if (performance.now() - t0 > (ms || 5200)) return clearInterval(iv);
          launch();
          if (!raf) raf = requestAnimationFrame(frame);
        }, 520);
      }
    };
  })();

  /* ══════════════════════════════════════════════════════════════
     SPOTLIGHTS — tia đèn sân khấu quét qua màn hình
     ══════════════════════════════════════════════════════════════ */
  var Spotlights = (function () {
    var canvas = null, ctx = null, raf = 0, W = 0, H = 0, dpr = 1;
    var beams = [], until = 0;
    var COLORS = ['rgba(37,99,235,', 'rgba(212,168,83,', 'rgba(124,58,237,', 'rgba(14,165,164,', 'rgba(234,88,12,'];

    function ensure() {
      if (canvas) return;
      canvas = document.getElementById('spotfx');
      if (!canvas) {
        canvas = document.createElement('canvas');
        canvas.id = 'spotfx';
        canvas.style.cssText = 'position:fixed;inset:0;z-index:92;pointer-events:none;width:100%;height:100%;mix-blend-mode:screen;';
        document.body.appendChild(canvas);
      }
      ctx = canvas.getContext('2d');
      resize();
      window.addEventListener('resize', resize);
    }
    function resize() {
      if (!canvas) return;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = window.innerWidth; H = window.innerHeight;
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      canvas.style.width = W + 'px';
      canvas.style.height = H + 'px';
      if (ctx) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.scale(dpr, dpr); }
    }
    function frame(now) {
      if (!ctx) return;
      ctx.clearRect(0, 0, W, H);
      if (now > until) { raf = 0; ctx.clearRect(0, 0, W, H); return; }
      var fade = Math.min(1, (until - now) / 600);
      for (var i = 0; i < beams.length; i++) {
        var b = beams[i];
        // quét qua trục giữa màn hình
        var t = (now - b.born) / 1000;
        var ang = b.base + Math.sin(t * b.speed + b.phase) * b.sway;
        var spread = b.spread;
        var len = Math.hypot(W, H) * 1.25;
        var grad = ctx.createLinearGradient(b.x, b.y, b.x + Math.cos(ang) * len, b.y + Math.sin(ang) * len);
        grad.addColorStop(0, b.col + (0.34 * fade) + ')');
        grad.addColorStop(0.55, b.col + (0.10 * fade) + ')');
        grad.addColorStop(1, b.col + '0)');
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(b.x, b.y);
        ctx.lineTo(b.x + Math.cos(ang - spread) * len, b.y + Math.sin(ang - spread) * len);
        ctx.lineTo(b.x + Math.cos(ang + spread) * len, b.y + Math.sin(ang + spread) * len);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
      raf = requestAnimationFrame(frame);
    }
    return {
      /** Bật tia đèn sân khấu trong ms (mặc định 2600). */
      sweep: function (ms, nBeams) {
        if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        ensure();
        until = performance.now() + (ms || 2600);
        if (!beams.length) {
          var nb = nBeams || 4;
          for (var i = 0; i < nb; i++) {
            beams.push({
              x: (i % 2 === 0) ? -40 : W + 40,          // gốc bên trái/phải
              y: -30,
              base: (i % 2 === 0) ? 0.45 : 2.7,          // hướng tới giữa màn hình
              sway: 0.34 + Math.random() * 0.2,
              speed: 0.5 + Math.random() * 0.5,
              phase: Math.random() * Math.PI * 2,
              spread: 0.045 + Math.random() * 0.02,
              col: COLORS[i % COLORS.length],
              born: performance.now()
            });
          }
        }
        if (!raf) raf = requestAnimationFrame(frame);
      }
    };
  })();

  /* ══════════════════════════════════════════════════════════════
     FLASH — chớp trắng (khởi động lượt quay / chuyển đợt)
     ══════════════════════════════════════════════════════════════ */
  var Flash = (function () {
    var el = null, tmr = 0;
    function ensure() {
      if (el) return;
      el = document.createElement('div');
      el.style.cssText = 'position:fixed;inset:0;z-index:94;pointer-events:none;background:#fff;opacity:0;transition:opacity .38s ease;';
      document.body.appendChild(el);
    }
    return {
      /** Chớp sáng nhanh: lên maxLevel rồi mờ về 0. */
      pop: function (maxLevel) {
        if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        ensure();
        var lvl = Math.max(0.12, Math.min(0.5, maxLevel || 0.26));
        el.style.transition = 'opacity 0.04s linear';
        el.style.opacity = String(lvl);
        clearTimeout(tmr);
        tmr = setTimeout(function () {
          el.style.transition = 'opacity 0.42s ease-out';
          el.style.opacity = '0';
        }, 55);
      }
    };
  })();

  /* ══════════════════════════════════════════════════════════════
     WHEEL RENDERER — vòng quay Canvas 2D Retina
     ══════════════════════════════════════════════════════════════ */
  var TAU = Math.PI * 2;

  /* Bảng màu lát — đồng bộ với engine lõi (10 màu, lặp vòng). */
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

  function shade(hex, factor) {
    // làm sáng (factor > 1) / tối (factor < 1) màu hex
    var n = parseInt(hex.slice(1), 16);
    var r = Math.min(255, Math.max(0, Math.round(((n >> 16) & 255) * factor)));
    var g = Math.min(255, Math.max(0, Math.round(((n >> 8) & 255) * factor)));
    var b = Math.min(255, Math.max(0, Math.round((n & 255) * factor)));
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }

  function fitText(g, text, maxW) {
    if (g.measureText(text).width <= maxW) return text;
    var t = String(text);
    while (t.length > 1 && g.measureText(t + '…').width > maxW) t = t.slice(0, -1);
    return t + '…';
  }

  /** Vẽ một lát bánh + tên nhân viên thẳng hàng tâm lát. */
  function drawWedge(g, i, n, px, highlight, name) {
    if (!(n > 0)) return;
    var step = TAU / n;
    var a0 = -Math.PI / 2 + i * step;
    var a1 = a0 + step;
    var R = px * 0.42;
    var col = wedgeColor(i);

    var grad = g.createRadialGradient(0, 0, px * 0.085, 0, 0, R);
    grad.addColorStop(0, shade(col.bg, 1.16));
    grad.addColorStop(0.55, col.bg);
    grad.addColorStop(1, col.deep);

    g.beginPath();
    g.moveTo(0, 0);
    g.arc(0, 0, R, a0, a1);
    g.closePath();
    g.fillStyle = grad;
    g.fill();

    g.lineWidth = Math.max(1.2, px * (n > 24 ? 0.0022 : 0.0036));
    g.strokeStyle = highlight ? 'rgba(255,255,255,.95)' : 'rgba(255,255,255,.55)';
    g.stroke();

    var mid = a0 + step / 2;
    var hubR = px * 0.105;
    var arcInner = step * (hubR + px * 0.014);
    var fs = Math.max(7.5, Math.min(px * 0.052, arcInner * 0.86));
    if (n <= 4) fs = Math.min(px * 0.058, fs * 1.15);

    g.save();
    g.rotate(mid);
    g.font = '700 ' + fs.toFixed(2) + 'px "Be Vietnam Pro", Inter, system-ui, sans-serif';
    g.textBaseline = 'middle';
    g.textAlign = 'right';
    g.fillStyle = col.fg || '#FFFFFF';
    g.shadowColor = 'rgba(8,15,32,.38)';
    g.shadowBlur = Math.max(2, px * 0.008);
    g.shadowOffsetY = Math.max(1, px * 0.0022);
    var maxW = Math.min(px * 0.398 - hubR - px * 0.014, px * 0.56);
    var label = fitText(g, String(name == null ? '' : name), Math.max(40, maxW));
    g.fillText(label, px * 0.398, 0);
    g.restore();
  }

  function drawLeds(ctx, px, spinning, phase) {
    var count = px > 520 ? 40 : (px > 300 ? 32 : 24);
    var ringR = px * 0.461;
    var dotR = Math.max(1.6, px * 0.0082);
    var head = spinning ? (phase * 0.019) % count : -1;
    for (var i = 0; i < count; i++) {
      var a = (i / count) * TAU - Math.PI / 2;
      var x = Math.cos(a) * ringR;
      var y = Math.sin(a) * ringR;
      var lit, glow;
      if (spinning) {
        var d = (i - head + count * 2) % count;
        lit = d < 2.6 ? 1 : (d < 6 ? 0.45 : 0.12);
        glow = d < 4;
      } else {
        // Trạng thái tĩnh: xen kẽ sáng nhẹ
        lit = i % 2 === 0 ? 0.95 : 0.30;
        glow = i % 4 === 0;
      }
      ctx.beginPath();
      ctx.arc(x, y, dotR, 0, TAU);
      ctx.fillStyle = 'rgba(88,62,18,.55)';
      ctx.fill();
      if (lit > 0.15) {
        ctx.save();
        if (glow) {
          ctx.shadowColor = 'rgba(255,228,160,.95)';
          ctx.shadowBlur = dotR * 3.4;
        }
        ctx.beginPath();
        ctx.arc(x, y, dotR * 0.82, 0, TAU);
        ctx.globalAlpha = Math.min(1, lit + 0.12);
        ctx.fillStyle = lit > 0.8 ? '#FFF4D2' : '#E7C47E';
        ctx.fill();
        ctx.restore();
      }
    }
  }

  function WheelRenderer(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.names = [];
    this.rotation = 0;
    this.highlight = -1;
    this.spinning = false;
    this.ledPhase = 0;
    this.px = 0;
    this.layer = null;
    this.layerKey = '';
    this._ro = null;
    this._ledTimer = 0;

    var self = this;
    if (typeof ResizeObserver !== 'undefined') {
      this._ro = new ResizeObserver(function () { self.resize(); });
      this._ro.observe(canvas);
    } else {
      window.addEventListener('resize', function () { self.resize(); });
    }
    this.resize();
  }

  WheelRenderer.prototype.resize = function () {
    var rect = this.canvas.getBoundingClientRect();
    var css = Math.min(rect.width, rect.height);
    if (!(css > 10)) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 3);
    var px = Math.round(css * dpr);
    if (px === this.px) return;
    this.px = px;
    this.canvas.width = px;
    this.canvas.height = px;
    this.layer = null;
    this.layerKey = '';
    this.setNames(this.names, true);
    this.draw();
  };

  WheelRenderer.prototype.buildLayer = function () {
    var px = this.px;
    if (!px) return null;
    var off = document.createElement('canvas');
    off.width = off.height = px;
    var g = off.getContext('2d');
    var cx = px / 2;
    g.translate(cx, cx);
    var n = this.names.length;

    if (!n) {
      g.beginPath();
      g.arc(0, 0, px * 0.42, 0, TAU);
      var eg = g.createRadialGradient(0, 0, px * 0.08, 0, 0, px * 0.42);
      eg.addColorStop(0, '#F8FAFD');
      eg.addColorStop(1, '#E4EBF5');
      g.fillStyle = eg;
      g.fill();
      g.setLineDash([px * 0.014, px * 0.014]);
      g.lineWidth = Math.max(1.5, px * 0.004);
      g.strokeStyle = '#C3CFE0';
      g.stroke();
      g.setLineDash([]);
      g.fillStyle = '#94A3B8';
      g.font = '700 ' + Math.max(10, px * 0.032).toFixed(1) + 'px "Be Vietnam Pro", system-ui, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('Chưa có dữ liệu', 0, px * 0.27);
      return off;
    }

    for (var i = 0; i < n; i++) {
      drawWedge(g, i, n, px, false, this.names[i]);
    }
    // viền mảnh bên trong vòng lát
    g.beginPath();
    g.arc(0, 0, px * 0.42, 0, TAU);
    g.strokeStyle = 'rgba(255,255,255,.85)';
    g.lineWidth = Math.max(1, px * 0.003);
    g.stroke();
    return off;
  };

  WheelRenderer.prototype.setNames = function (names, force) {
    names = names || [];
    var key = names.join('\u0001');
    if (!force && key === this.layerKey) return;
    this.names = names.slice();
    this.layerKey = key;
    if (this.highlight >= this.names.length) this.highlight = -1;
    this.layer = this.buildLayer();
    this.draw();
  };

  WheelRenderer.prototype.setHighlight = function (idx) {
    if (this.highlight === idx) return;
    this.highlight = typeof idx === 'number' && idx >= 0 && idx < this.names.length ? idx : -1;
    this.draw();
  };

  WheelRenderer.prototype.setRotation = function (r) {
    this.rotation = r;
    this.draw();
  };

  /** Bật/tắt chế độ quay (LED đuổi theo) — tự chạy vòng lặp LED. */
  WheelRenderer.prototype.setSpinning = function (on) {
    var self = this;
    if (on === this.spinning) return;
    this.spinning = !!on;
    if (this.spinning) {
      var loop = function () {
        if (!self.spinning) return;
        self.ledPhase += 1;
        self.draw();
        self._ledTimer = requestAnimationFrame(loop);
      };
      this._ledTimer = requestAnimationFrame(loop);
    } else {
      if (this._ledTimer) cancelAnimationFrame(this._ledTimer);
      this._ledTimer = 0;
      this.draw();
    }
  };

  WheelRenderer.prototype.draw = function () {
    var ctx = this.ctx, px = this.px;
    if (!ctx || !px) return;
    var cx = px / 2;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, px, px);

    ctx.save();
    ctx.translate(cx, cx);

    // ── Vành ngoài vàng kim nhiều lớp ──
    var rim = ctx.createLinearGradient(-cx, -cx, cx, cx);
    rim.addColorStop(0, '#FCF3DD');
    rim.addColorStop(0.16, '#E9CC8D');
    rim.addColorStop(0.36, '#D4A853');
    rim.addColorStop(0.52, '#B98C34');
    rim.addColorStop(0.68, '#A8792B');
    rim.addColorStop(0.84, '#E7C47E');
    rim.addColorStop(1, '#C39C4A');
    ctx.beginPath();
    ctx.arc(0, 0, px * 0.5, 0, TAU);
    ctx.fillStyle = rim;
    ctx.fill();

    // bevel sáng
    ctx.beginPath();
    ctx.arc(0, 0, px * 0.486, 0, TAU);
    ctx.strokeStyle = 'rgba(255,255,255,.78)';
    ctx.lineWidth = Math.max(1, px * 0.0042);
    ctx.stroke();

    // rãnh tối giữa vành
    ctx.beginPath();
    ctx.arc(0, 0, px * 0.474, 0, TAU);
    ctx.strokeStyle = 'rgba(120,86,28,.45)';
    ctx.lineWidth = Math.max(1, px * 0.0052);
    ctx.stroke();

    // viền mảnh sát lát
    ctx.beginPath();
    ctx.arc(0, 0, px * 0.432, 0, TAU);
    ctx.strokeStyle = 'rgba(255,255,255,.55)';
    ctx.lineWidth = Math.max(1, px * 0.0034);
    ctx.stroke();

    // ── Lát vòng quay (xoay) ──
    ctx.save();
    ctx.rotate(this.rotation);
    if (this.layer) ctx.drawImage(this.layer, -cx, -cx, px, px);

    if (this.highlight >= 0 && this.highlight < this.names.length) {
      // làm mờ các lát không thắng
      ctx.beginPath();
      ctx.arc(0, 0, px * 0.42, 0, TAU);
      ctx.fillStyle = 'rgba(12,20,38,.46)';
      ctx.fill();

      // vẽ lại lát thắng nổi bật
      drawWedge(ctx, this.highlight, this.names.length, px, true, this.names[this.highlight]);

      // viền vàng quanh lát thắng
      var step = TAU / this.names.length;
      var a0 = -Math.PI / 2 + this.highlight * step;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, px * 0.42, a0, a0 + step);
      ctx.closePath();
      ctx.strokeStyle = '#FFE9B0';
      ctx.lineWidth = Math.max(2, px * 0.008);
      ctx.shadowColor = 'rgba(255,214,120,.95)';
      ctx.shadowBlur = px * 0.03;
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.shadowColor = 'transparent';
    }
    ctx.restore();

    // ── Đèn LED quanh vành ──
    drawLeds(ctx, px, this.spinning, this.ledPhase);

    // ── Viền trắng sát lát (đè lên gốc lát cho gọn) ──
    ctx.beginPath();
    ctx.arc(0, 0, px * 0.42, 0, TAU);
    ctx.strokeStyle = 'rgba(255,255,255,.9)';
    ctx.lineWidth = Math.max(1.2, px * 0.005);
    ctx.stroke();

    ctx.restore();
  };

  /* ══════════════════════════════════════════════════════════════
     Tiện ích hiển thị
     ══════════════════════════════════════════════════════════════ */

  /** Cập nhật text + hiệu ứng "bump" khi số thay đổi. */
  function setStat(elm, value, formatter) {
    if (!elm) return;
    var text = formatter ? formatter(value) : String(value);
    if (elm.textContent === text) return;
    elm.textContent = text;
    elm.classList.remove('bump');
    void elm.offsetWidth;
    elm.classList.add('bump');
  }

  function toast(message, kind) {
    var wrap = document.getElementById('toastWrap');
    if (!wrap) {
      wrap = el('div', { id: 'toastWrap', class: 'toast-wrap' });
      document.body.appendChild(wrap);
    }
    var names = { ok: 'checkCircle', err: 'alert', info: 'info' };
    var t = el('div', { class: 'toast ' + (kind || 'info') });
    t.innerHTML = icon(names[kind] || 'info') + '<span>' + esc(message) + '</span>';
    wrap.appendChild(t);
    requestAnimationFrame(function () { t.classList.add('show'); });
    setTimeout(function () {
      t.classList.remove('show');
      setTimeout(function () { t.remove(); }, 360);
    }, 3200);
  }

  /** Tải file về máy. */
  function downloadFile(filename, url) {
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function downloadCsv(filename, content) {
    var blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    downloadFile(filename, url);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }

  /** Định dạng thời gian HH:MM:SS. */
  function fmtTime(ms) {
    var d = new Date(ms || 0);
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  /** Định dạng ngày + giờ đầy đủ. */
  function fmtDateTime(ms) {
    if (!ms) return '—';
    var d = new Date(ms);
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return p(d.getDate()) + '/' + p(d.getMonth() + 1) + '/' + d.getFullYear() + ' ' + fmtTime(ms);
  }

  /** Số có dấu phân cách hàng nghìn. */
  function fmtNum(n) {
    return String(n == null ? 0 : n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  }

  /** Chữ cái đầu của tên (dùng cho avatar). */
  function initials(name) {
    var s = String(name || '').trim();
    if (!s) return '?';
    var parts = s.split(/\s+/);
    if (parts.length > 1) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    return s.slice(0, 2).toUpperCase();
  }

  /** easeInOutCubic — đồng bộ với engine.ease_spin. */
  function easeSpin(t) {
    t = Math.max(0, Math.min(1, t));
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  window.WheelUI = {
    icon: icon,
    hydrateIcons: hydrateIcons,
    esc: esc,
    el: el,
    Api: Api,
    SSE: SSE,
    Sound: Sound,
    Confetti: Confetti,
    Fireworks: Fireworks,
    Spotlights: Spotlights,
    Flash: Flash,
    WheelRenderer: WheelRenderer,
    wedgeColor: wedgeColor,
    setStat: setStat,
    toast: toast,
    downloadFile: downloadFile,
    downloadCsv: downloadCsv,
    fmtTime: fmtTime,
    fmtDateTime: fmtDateTime,
    fmtNum: fmtNum,
    initials: initials,
    easeSpin: easeSpin
  };
})();
