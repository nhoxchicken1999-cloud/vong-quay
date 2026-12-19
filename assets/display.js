/* ═══════════════════════════════════════════════════════════════
   display.js — Màn hình trình chiếu (chỉ hiển thị, không điều khiển)
   · Nhận sự kiện realtime qua SSE từ server local
   · Mọi dữ liệu khách ĐÃ được che ở server; ở đây che lại lần nữa
     như lớp phòng thủ thứ hai → không bao giờ lộ user/SĐT gốc.
   ═══════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var UI = window.WheelUI;
  var esc = UI.esc;
  var icon = UI.icon;
  var Sound = UI.Sound;
  var Confetti = UI.Confetti;
  var Fireworks = UI.Fireworks;
  var SSE = UI.SSE;
  var Api = UI.Api;
  var WheelRenderer = UI.WheelRenderer;
  var setStat = UI.setStat;
  var fmtTime = UI.fmtTime;
  var fmtNum = UI.fmtNum;
  var initials = UI.initials;
  var easeSpin = UI.easeSpin;

  var TAU = Math.PI * 2;

  function $(id) { return document.getElementById(id); }

  /* ─────────── Che dữ liệu (lớp 2, phòng thủ) ─────────── */
  function maskUser(name) {
    var s = String(name == null ? '' : name);
    var n = s.length;
    if (!n) return '—';
    if (n <= 3) return '***';
    if (n <= 6) return s.charAt(0) + new Array(n).join('*') + s.charAt(n - 1);
    return s.slice(0, 3) + new Array(n - 5).join('*') + s.slice(n - 3);
  }

  function maskPhone(phone) {
    var s = String(phone == null ? '' : phone).replace(/\s+/g, '');
    var n = s.length;
    if (!n) return '—';
    if (n <= 4) return '****';
    if (n <= 7) return s.slice(0, 2) + new Array(n - 2).join('*') + s.slice(n - 1);
    return s.slice(0, 3) + new Array(n - 4).join('*') + s.slice(n - 2);
  }

  /* ─────────── Trạng thái cục bộ ─────────── */
  var S = {
    state: null,
    spinning: false,
    spin: null,          // {spinId, from, to, startAt, duration, index, names}
    raf: 0,
    wheelLock: false,    // giữ danh sách trên vòng quay trong lúc chúc mừng
    wonId: null,
    lastSeq: 0,
    popupTimer: 0,
    bannerTimer: 0,
    countTimer: 0,
    audioReady: false,
    muted: true,
    summaryCopy: []
  };

  var wheel = null;

  /* ═══════════════════════════════════════════════════════════
     KHỞI ĐỘNG
     ═══════════════════════════════════════════════════════════ */
  function boot() {
    UI.hydrateIcons(document);
    wheel = new WheelRenderer($('wheel'));
    wheel.setNames([], true);

    startClock();
    // Âm thanh tắt sẵn: trình duyệt chặn autoplay cho tới khi người xem
    // chạm vào trang (nút loa ở header là điểm kích hoạt chính thức).
    Sound.enabled = false;
    wireButtons();
    wireSummaryClose();
    wireAudioUnlock();
    wireSSE();
    loadState();
  }

  /* ─────────── Đồng hồ ─────────── */
  function startClock() {
    var WD = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
    function tick() {
      var d = new Date();
      var p = function (x) { return (x < 10 ? '0' : '') + x; };
      $('clockTime').textContent = p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
      $('clockDate').textContent = WD[d.getDay()] + ', ' + p(d.getDate()) + '/' + p(d.getMonth() + 1) + '/' + d.getFullYear();
    }
    tick();
    setInterval(tick, 1000);
  }

  /* ─────────── Nút trên header ─────────── */
  function paintSoundBtn() {
    var b = $('btnSound');
    b.innerHTML = icon(S.muted ? 'volumeX' : 'volume', 'sm');
    b.title = S.muted ? 'Bật âm thanh' : 'Tắt âm thanh';
    b.classList.toggle('on', !S.muted);
  }

  function wireSummaryClose() {
    var close = function () {
      $('summaryOverlay').classList.remove('show');
    };
    var b = $('sumCloseBtn');
    if (b) b.addEventListener('click', close);
    // bấm ra ngoài tấm modal cũng đóng
    $('summaryOverlay').addEventListener('click', function (e) {
      if (e.target === $('summaryOverlay')) close();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') close();
    });
    var cb = $('sumCopyBtn');
    if (cb) cb.addEventListener('click', function () {
      var lines = (S.summaryCopy || []).join('\n');
      if (!lines) return;
      try {
        if (navigator.clipboard) navigator.clipboard.writeText(lines);
        else {
          var ta = document.createElement('textarea');
          ta.value = lines; document.body.appendChild(ta); ta.select();
          document.execCommand('copy'); document.body.removeChild(ta);
        }
        UI.toast('Đã copy ' + (S.summaryCopy || []).length + ' dòng', 'ok');
      } catch (err) { UI.toast('Không copy được', 'err'); }
    });
  }

  function wireButtons() {
    paintSoundBtn();

    $('btnSound').addEventListener('click', function () {
      if (S.muted) {
        S.audioReady = true;
        Sound.unlock();
        S.muted = false;
        Sound.enabled = true;
        Sound.click();
        UI.toast('Đã bật âm thanh', 'ok');
      } else {
        S.muted = true;
        Sound.enabled = false;
      }
      paintSoundBtn();
    });

    $('btnFs').addEventListener('click', function () {
      var d = document.documentElement;
      if (!document.fullscreenElement) {
        if (d.requestFullscreen) d.requestFullscreen().catch(function () {});
      } else if (document.exitFullscreen) {
        document.exitFullscreen().catch(function () {});
      }
    });

    document.addEventListener('fullscreenchange', function () {
      $('btnFs').innerHTML = icon(document.fullscreenElement ? 'minimize' : 'maximize', 'sm');
    });
  }

  /* Mở khoá audio ngay lần chạm đầu tiên (chính sách autoplay) */
  function wireAudioUnlock() {
    var done = false;
    function unlock() {
      if (done) return;
      done = true;
      Sound.unlock();
      S.audioReady = true;
      document.removeEventListener('pointerdown', unlock);
      document.removeEventListener('keydown', unlock);
      document.removeEventListener('touchstart', unlock);
    }
    document.addEventListener('pointerdown', unlock);
    document.addEventListener('keydown', unlock);
    document.addEventListener('touchstart', unlock);
  }

  /* ═══════════════════════════════════════════════════════════
     NẠP TRẠNG THÁI BAN ĐẦU
     ═══════════════════════════════════════════════════════════ */
  function loadState() {
    Api.get('/api/public/state').then(function (d) {
      applyState(d, true);
      if (d && d.activeSpin) resumeSpin(d.activeSpin);
      else if (d && d.status === 'completed') loadSummary();
    }).catch(function (e) {
      console.warn('[display] không tải được trạng thái', e);
    });
  }

  function loadSummary() {
    Api.get('/api/public/summary').then(function (r) {
      if (r && r.summary) showSummary(r.summary, null);
    }).catch(function () {});
  }

  /* ═══════════════════════════════════════════════════════════
     SSE — NHẬN SỰ KIỆN
     ═══════════════════════════════════════════════════════════ */
  function wireSSE() {
    SSE.on('___connected', function () {
      setSseBadge(true);
      if (S.state) return;
      loadState();
    });
    SSE.on('___disconnected', function () { setSseBadge(false); });

    SSE.on('STATE', function (d) {
      if (!d) return;
      S.state = d;
      applyState(d, false);
    });

    SSE.on('SETTINGS', function (d) { if (d) applySettings(d); });

    SSE.on('SPIN_START', function (d) { if (d) beginSpin(d); });
    SSE.on('SPIN_FINISH', function (d) { if (d) endSpin(d); });
    SSE.on('WINNER_REVEAL', function (d) { if (d) revealWinner(d); });
    SSE.on('CELEBRATION', function (d) { if (d) celebrate(d); });
    SSE.on('EMPLOYEE_REMOVE', function (d) { if (d) removeStaff(d); });
    SSE.on('ROUND_COMPLETE', function (d) { if (d) roundComplete(d); });
    SSE.on('ROUND_START', function (d) { if (d) roundStart(d); });
    SSE.on('SESSION_COMPLETE', function (d) { if (d) sessionComplete(d); });
    SSE.on('CYCLE_START', function (d) { if (d) cycleStart(d); });

    SSE.connect();
  }

  function setSseBadge(ok) {
    var b = $('sseBadge');
    b.className = 'badge ' + (ok ? 'live' : 'gray');
    $('sseText').textContent = ok ? 'REALTIME' : 'MẤT KẾT NỐI';
  }

  /* ═══════════════════════════════════════════════════════════
     CẬP NHẬT GIAO DIỆN TỪ STATE
     ═══════════════════════════════════════════════════════════ */
  function applySettings(d) {
    var st = (d && d.settings) || d || {};
    if (st.volume != null) Sound.volume = Math.max(0, Math.min(1, Number(st.volume)));
  }

  function applyState(d, initial) {
    if (!d) return;
    S.state = d;
    if (d.settings) {
      if (d.settings.volume != null) Sound.volume = Number(d.settings.volume) || 0.8;
    }

    // ── KPI ──
    var st = d.stats || {};
    setStat($('kpiTotal'), st.total || 0, fmtNum);
    setStat($('kpiDone'), st.assigned || 0, fmtNum);
    setStat($('kpiLeft'), st.left || 0, fmtNum);
    setStat($('kpiStaff'), st.staff || 0, fmtNum);
    setStat($('kpiRound'), d.round || 0, function (v) {
      return String(v).length < 2 ? '0' + v : String(v);
    });

    var pct = Math.round((st.progress || 0) * 100);
    $('progBar').style.width = Math.max(0, Math.min(100, pct)) + '%';
    $('progPct').textContent = pct + '%';

    // ── Mã phiên ──
    var code = d.sessionCode || (d.code || null);
    if (code) {
      $('sessionBadge').style.display = '';
      $('sessionCode').textContent = code;
    } else {
      $('sessionBadge').style.display = 'none';
    }

    // Trong lúc chúc mừng, KHÔNG hiển thị việc loại nhân viên — chỉ đánh dấu
    // người vừa nhận. Danh sách thật chỉ cập nhật ở EMPLOYEE_REMOVE.
    renderStaff(d);
    renderHistory(d);
    updateRoundLabel(d);

    // ── Vòng quay (chỉ khi không đang quay / không giữ ảnh chụp chúc mừng) ──
    if (!S.spinning && !S.wheelLock) syncWheel(d, initial);

    // ── Trạng thái chờ ──
    if (!S.spinning && !S.wheelLock) {
      if (d.active && d.status !== 'completed') {
        if (!$('resUser').textContent || $('resUser').textContent === '—') {
          $('nowLabel').style.visibility = 'hidden';
          $('nowUser').textContent = 'Sẵn sàng phân khách';
          $('nowUser').style.opacity = '.72';
        }
      } else if (!d.active) {
        $('nowLabel').style.visibility = 'hidden';
        $('nowUser').textContent = 'Chưa có phiên phân chia';
        $('nowUser').style.opacity = '.55';
        $('nowRound').textContent = 'Mở trang Quản trị để bắt đầu';
      }
    }
  }

  function updateRoundLabel(d) {
    if (!d.active) return;
    var round = d.round || 0;
    var pool = (d.stats && d.stats.poolSize != null) ? d.stats.poolSize : 0;
    var left = (d.stats && d.stats.left) || 0;
    var cyc = 'Đợt ' + pad2(d.cycle || 1) + ' · ';
    $('nowRound').textContent = cyc + 'Vòng ' + pad2(round) + ' · Còn ' + fmtNum(left) + ' khách · ' + pool + ' nhân viên trong vòng';
    $('hubText').textContent = 'ĐỢT ' + pad2(d.cycle || 1) + ' · VÒNG ' + pad2(round);
  }

  function pad2(v) { return String(v).length < 2 ? '0' + v : String(v); }

  /* ─────────── Danh sách nhân viên ─────────── */
  function renderStaff(d) {
    var list = $('staffList');
    var staff = d.staff || [];
    if (!staff.length) {
      list.innerHTML = '<div class="empty">' + icon('users', 'xl') + '<div>Chưa có nhân viên</div></div>';
      $('poolChip').textContent = '0 chờ';
      return;
    }
    var waiting = 0;
    var html = '';
    staff.forEach(function (s, i) {
      // Người vừa nhận vẫn hiển thị như đang trong vòng cho tới khi animation kết thúc
      var inPool = s.inPool || (S.wheelLock && S.wonId === s.id);
      var cls = 'staff-item';
      var label = 'Đã nhận trong vòng';
      if (inPool) { waiting++; cls += ' waiting'; label = 'Đang chờ nhận khách'; }
      if (S.wonId === s.id) { cls += ' won'; label = 'Vừa nhận khách'; }
      else if (!inPool) cls += ' done';

      var col = UI.wedgeColor(i).bg;
      html += '<div class="' + cls + '" data-staff="' + esc(s.id) + '">' +
        '<div class="avatar" style="background:' + col + '">' + esc(initials(s.name)) + '</div>' +
        '<div class="meta"><div class="nm">' + esc(s.name) + '</div>' +
        '<div class="st"><i></i>' + label + '</div></div>' +
        '<div class="cnt">' + fmtNum(s.total || 0) + '</div>' +
        '</div>';
    });
    list.innerHTML = html;
    $('poolChip').textContent = waiting + ' chờ';
  }

  /* ─────────── Lịch sử ─────────── */
  function renderHistory(d) {
    var list = $('histList');
    var hist = (d.history || []).slice().reverse().slice(0, 200);
    $('histChip').textContent = fmtNum((d.totalHistory != null ? d.totalHistory : (d.history || []).length)) + ' lượt';

    if (!hist.length) {
      list.innerHTML = '<div class="empty">' + icon('list', 'xl') + '<div>Chưa có lượt phân chia nào</div></div>';
      return;
    }

    var html = '';
    hist.forEach(function (h) {
      var isNew = h.seq > S.lastSeq;
      html += '<div class="hist-item' + (isNew ? ' new-row' : '') + '">' +
        '<div class="no">' + esc(pad2(h.seq)) + '</div>' +
        '<div class="body"><div class="u">' + esc(maskUser(h.user)) + '</div>' +
        '<div class="m"><b>' + esc(h.staff) + '</b> · Vòng ' + esc(pad2(h.round)) + '</div></div>' +
        '<div class="rt">' + esc(fmtTime(h.at)) + '</div>' +
        '</div>';
    });
    list.innerHTML = html;

    if (d.history && d.history.length) {
      S.lastSeq = Math.max(S.lastSeq, d.history[d.history.length - 1].seq || 0);
    }
  }

  /* ─────────── Vòng quay tĩnh ─────────── */
  function syncWheel(d, initial) {
    var names = (d.staff || []).filter(function (s) { return s.inPool; }).map(function (s) { return s.name; });
    if (!names.length && (d.staff || []).length) {
      // không còn ai trong vòng nhưng còn phiên → hiển thị toàn bộ để không trống
      names = (d.staff || []).map(function (s) { return s.name; });
    }
    wheel.setHighlight(-1);
    wheel.setNames(names, false);
    if (initial) wheel.setRotation(0);
  }

  /* ═══════════════════════════════════════════════════════════
     ① BẮT ĐẦU QUAY
     ═══════════════════════════════════════════════════════════ */
  function beginSpin(d) {
    if (!d || !d.spinId) return;
    // Nếu đã có lượt khác đang chạy → bỏ qua để không chồng lượt
    if (S.spinning && S.spin && S.spin.spinId === d.spinId) return;

    S.spinning = true;
    S.wheelLock = true;
    S.wonId = null;

    var names = (d.wheelNames || []).slice();
    var step = names.length ? TAU / names.length : TAU;

    wheel.setSpinning(false);
    wheel.setHighlight(-1);
    wheel.setNames(names, true);
    wheel.setRotation(d.fromRotation || 0);

    var startAt = alignStart(d.startAt, d.duration);
    S.spin = {
      spinId: d.spinId,
      from: d.fromRotation || 0,
      to: d.targetRotation || 0,
      startAt: startAt,
      duration: Math.max(300, d.duration || 6000),
      index: d.index,
      names: names,
      step: step,
      lastTickRot: d.fromRotation || 0
    };

    $('nowLabel').style.visibility = 'visible';
    $('nowLabel').textContent = 'USER KHÁCH ĐANG PHÂN';
    setNowUser(d.user, d.round);
    $('spinTag').classList.add('show');
    $('resStaffBox').classList.remove('live');
    $('resUser').textContent = maskUser(d.user);
    $('resStaff').textContent = 'Đang quay…';
    $('resRound').textContent = pad2(d.round || 0);
    $('resTotal').textContent = '—';

    wheel.setSpinning(true);
    Sound.start();
    Sound.whoosh(0.9);
    UI.Spotlights.sweep(2200, 3);
    UI.Flash.pop(0.18);
    animate();
  }

  function alignStart(startAt, duration) {
    var now = Date.now();
    if (!startAt || Math.abs(now - startAt) > 20000) return now;
    return startAt;
  }

  function setNowUser(user, round) {
    var elm = $('nowUser');
    elm.style.opacity = '1';
    elm.textContent = maskUser(user);
    elm.classList.remove('flip');
    void elm.offsetWidth;
    elm.classList.add('flip');
    if (round) $('nowRound').textContent = 'Vòng ' + pad2(round) + ' · Đang quay…';
  }

  function animate() {
    if (!S.spin) return;
    var now = Date.now();
    var t = (now - S.spin.startAt) / S.spin.duration;
    if (t < 0) t = 0;
    if (t > 1) t = 1;

    var rot = S.spin.from + (S.spin.to - S.spin.from) * easeSpin(t);

    // tiếng tick khi kim lướt qua vạch lát
    var delta = Math.abs(rot - S.spin.lastTickRot);
    if (S.spin.step > 0 && delta >= S.spin.step * 0.85) {
      Sound.tick();
      S.spin.lastTickRot = rot;
    }

    wheel.setRotation(rot);

    if (t < 1) {
      S.raf = requestAnimationFrame(animate);
    } else {
      S.raf = 0;
    }
  }

  /* ═══════════════════════════════════════════════════════════
     ② KIM DỪNG — công bố đúng lát đã chọn
     ═══════════════════════════════════════════════════════════ */
  function endSpin(d) {
    if (S.raf) { cancelAnimationFrame(S.raf); S.raf = 0; }
    if (!S.spinning) return;

    var target = (S.spin && S.spin.spinId === d.spinId) ? S.spin.to : (d.targetRotation || wheel.rotation);
    wheel.setRotation(target);
    wheel.setSpinning(false);
    wheel.setHighlight(typeof d.index === 'number' ? d.index : -1);

    S.spinning = false;
    $('spinTag').classList.remove('show');

    var p = $('pointer');
    p.classList.remove('hit');
    void p.offsetWidth;
    p.classList.add('hit');
  }

  /* ═══════════════════════════════════════════════════════════
     ③④ CÔNG BỐ KẾT QUẢ + POPUP
     ═══════════════════════════════════════════════════════════ */
  function revealWinner(d) {
    // Nếu Display vào giữa lượt (không kịp SPIN_START) → dựng vòng quay tại chỗ
    if (!S.state || !wheel.names.length) loadState();

    S.wonId = d.staffId;
    if (S.spin) S.spin.index = d.index;
    wheel.setHighlight(typeof d.index === 'number' ? d.index : -1);

    $('resUser').textContent = maskUser(d.user);
    $('resStaff').textContent = d.staffName || '—';
    $('resRound').textContent = pad2(d.round || 0);
    $('resTotal').textContent = fmtNum(d.staffTotal || 0);
    $('resStaffBox').classList.add('live');
    $('nowUser').textContent = maskUser(d.user);
    $('nowUser').style.opacity = '1';
    $('nowRound').textContent = 'Vòng ' + pad2(d.round || 0) + ' · ' + (d.staffName || '');

    showPopup(d);
    UI.Flash.pop(0.32);
    Sound.roll();
    setTimeout(function () { Sound.reveal(); }, 300);

    if (S.state) renderStaff(S.state);
  }

  function showPopup(d) {
    var ov = $('resultOverlay');
    var ms = Math.max(1200, Number(d.revealMs || 3000));

    $('popStaff').textContent = d.staffName || '—';
    $('popAvatar').textContent = initials(d.staffName || '?');
    $('popUser').textContent = maskUser(d.user);
    $('popPhone').textContent = maskPhone(d.phone);
    $('popRound').textContent = pad2(d.round || 0);
    $('popTotal').textContent = fmtNum(d.staffTotal || 0);
    $('popFoot').textContent = d.sessionComplete
      ? 'Đã phân chia toàn bộ khách hàng trong phiên'
      : (d.roundComplete ? 'Hoàn thành vòng ' + pad2(d.round || 0) : 'Kết quả đã được ghi nhận an toàn');

    var timer = $('popTimer');
    timer.classList.remove('run');
    void timer.offsetWidth;
    timer.style.setProperty('--t', ms + 'ms');
    timer.classList.add('run');

    ov.classList.add('show');
    clearTimeout(S.popupTimer);
    S.popupTimer = setTimeout(function () { ov.classList.remove('show'); }, ms);
  }

  /* ═══════════════════════════════════════════════════════════
     ⑤ HIỆU ỨNG CHÚC MỪNG
     ═══════════════════════════════════════════════════════════ */
  function celebrate(d) {
    if (d.confetti !== false) Confetti.fire({ center: 110, corners: 85 });
    if (d.fireworks !== false) Fireworks.burst(8, 1900);
    Sound.cymbal();
    Sound.celebrate();
    UI.Spotlights.sweep(2600, 4);
    setTimeout(function () { Sound.sparkle(); }, 380);
    setTimeout(function () { Sound.sparkle(); }, 900);
  }

  /* ═══════════════════════════════════════════════════════════
     ⑥ LOẠI NHÂN VIÊN KHỎI VÒNG (sau khi animation kết thúc)
     ═══════════════════════════════════════════════════════════ */
  function removeStaff(d) {
    S.wheelLock = false;
    S.spin = null;
    if (S.state) {
      // đánh dấu người vừa nhận đã ra khỏi vòng
      S.state.staff = (S.state.staff || []).map(function (s) {
        if (s.id === d.staffId) { var c = {}; for (var k in s) c[k] = s[k]; c.inPool = false; return c; }
        return s;
      });
      renderStaff(S.state);
    }
    wheel.setHighlight(-1);
    // dựng lại vòng quay từ pool hiện có (STATE tiếp theo sẽ chính xác hoá)
    if (S.state) syncWheel(S.state, false);
  }

  /* ═══════════════════════════════════════════════════════════
     ⑦ HOÀN THÀNH ĐỢT → đếm ngược → nạp lại kho từ đầu
     ═══════════════════════════════════════════════════════════ */
  function roundComplete(d) {
    var pause = Math.max(1200, Number(d.pauseMs || 3800));
    $('rbRound').textContent = pad2(d.round || 0);
    $('rbCount').textContent = fmtNum(d.count || 0);

    var banner = $('roundBanner');
    banner.classList.add('show');
    Sound.round();

    // đếm ngược 3 → 2 → 1
    var left = 3;
    $('rbCountNum').textContent = String(left);
    clearInterval(S.countTimer);
    var stepMs = Math.max(380, Math.min(1100, (pause - 600) / 3));
    S.countTimer = setInterval(function () {
      left -= 1;
      if (left <= 0) {
        $('rbCountNum').textContent = '✓';
        clearInterval(S.countTimer);
        return;
      }
      $('rbCountNum').textContent = String(left);
      Sound.click();
    }, stepMs);

    clearTimeout(S.bannerTimer);
    S.bannerTimer = setTimeout(function () {
      banner.classList.remove('show');
      clearInterval(S.countTimer);
    }, pause);
  }

  function cycleComplete(d) {
    var pause = Math.max(1500, Number(d.pauseMs || 6000));
    $('rbRound').textContent = pad2(d.round || 0);
    $('rbCount').textContent = fmtNum(d.count || 0);
    $('roundBanner').classList.add('show');
    Sound.gong();
    Sound.cymbal(0.05);
    UI.Flash.pop(0.22);
    Confetti.fire({ center: 80, corners: 60 });
    clearTimeout(S.bannerTimer);
    S.bannerTimer = setTimeout(function () {
      $('roundBanner').classList.remove('show');
    }, pause);
    UI.toast('Hoàn thành đợt ' + pad2(d.cycle || 1) + ' · đang nạp lại kho khách', 'info');
  }

  function cycleStart(d) {
    clearTimeout(S.bannerTimer);
    clearInterval(S.countTimer);
    $('roundBanner').classList.remove('show');
    $('summaryOverlay').classList.remove('show');
    $('resultOverlay').classList.remove('show');
    S.wheelLock = false;
    S.wonId = null;
    wheel.setHighlight(-1);
    if (S.state) {
      S.state.cycle = d.cycle || 1;
      S.state.round = d.round || 1;
      S.state.staff = (S.state.staff || []).map(function (s) {
        var c = {}; for (var k in s) c[k] = s[k]; c.inPool = true; return c;
      });
      renderStaff(S.state);
      syncWheel(S.state, false);
      updateRoundLabel(S.state);
    }
    Sound.round();
    Sound.gong();
    Confetti.fire({ center: 100, corners: 80 });
    Fireworks.burst(6, 1700);
    UI.Spotlights.sweep(3000, 5);
    UI.Flash.pop(0.28);
    UI.toast('ĐỢT MỚI ' + pad2(d.cycle || 1) + ' · nạp lại ' + fmtNum(d.clients || 0) + ' khách từ kho', 'info');
  }

  function roundStart(d) {
    clearTimeout(S.bannerTimer);
    clearInterval(S.countTimer);
    $('roundBanner').classList.remove('show');
    S.wheelLock = false;
    S.wonId = null;
    wheel.setHighlight(-1);
    if (S.state) {
      S.state.round = d.round;
      if (d.cycle) S.state.cycle = d.cycle;
      S.state.staff = (S.state.staff || []).map(function (s) {
        var c = {}; for (var k in s) c[k] = s[k]; c.inPool = true; return c;
      });
      renderStaff(S.state);
      syncWheel(S.state, false);
      updateRoundLabel(S.state);
    }
    UI.toast('Bắt đầu vòng ' + pad2(d.round || 0) + ' · ' + (d.restored || 0) + ' nhân viên', 'info');
  }

  /* ═══════════════════════════════════════════════════════════
     ⑧ TỔNG KẾT PHIÊN
     ═══════════════════════════════════════════════════════════ */
  function sessionComplete(d) {
    clearTimeout(S.popupTimer);
    S.wheelLock = false;
    S.wonId = null;
    showSummary(d.summary || {}, d.code || null);
    Fireworks.show(5600);
    Confetti.rain(4600);
    Sound.finale();
    UI.Spotlights.sweep(4200, 5);
    UI.Flash.pop(0.30);
  }

  function showSummary(sum, code) {
    if (!sum) return;
    S.summaryCopy = (sum && sum.copy) ? sum.copy.slice() : [];
    var cycTxt = sum.cycle ? (' · Đợt ' + pad2(sum.cycle)) : '';
    $('sumCode').textContent = (code ? ('Mã phiên: ' + code) : '') + cycTxt;
    $('sumClients').textContent = fmtNum(sum.totalClients || 0);
    $('sumStaff').textContent = fmtNum(sum.staffCount || 0);
    $('sumRounds').textContent = fmtNum(sum.rounds || 0);

    var secs = Number(sum.durationSec || 0);
    var dur = secs >= 3600
      ? Math.floor(secs / 3600) + 'h ' + pad2(Math.floor((secs % 3600) / 60)) + 'm'
      : (secs >= 60 ? Math.floor(secs / 60) + 'm ' + pad2(secs % 60) + 's' : secs + 's');
    $('sumDur').textContent = dur;

    var rows = '';
    (sum.byStaff || []).forEach(function (s, i) {
      rows += '<tr>' +
        '<td><span class="round-chip">' + (i + 1) + '</span></td>' +
        '<td><div style="display:flex;align-items:center;gap:9px">' +
        '<div class="avatar sm" style="background:' + UI.wedgeColor(i).bg + '">' + esc(initials(s.name)) + '</div>' +
        '<span class="u">' + esc(s.name) + '</span></div></td>' +
        '<td style="text-align:right;font-weight:800;font-variant-numeric:tabular-nums">' + fmtNum(s.total || 0) + '</td>' +
        '</tr>';
    });
    $('sumTable').innerHTML = rows || '<tr><td colspan="3" class="empty">Không có dữ liệu</td></tr>';

    $('summaryOverlay').classList.add('show');
    $('resultOverlay').classList.remove('show');
    UI.hydrateIcons($('summaryOverlay'));
  }

  /* ═══════════════════════════════════════════════════════════
     KHÔI PHỤC KHI F5 GIỮA LÚC QUAY
     ═══════════════════════════════════════════════════════════ */
  function resumeSpin(a) {
    if (!a || !a.spinId) return;
    beginSpin({
      spinId: a.spinId,
      startAt: a.startAt,
      duration: a.duration,
      round: a.round,
      wheelNames: a.wheelNames,
      wheelIds: a.wheelIds,
      index: a.index,
      fromRotation: a.fromRotation,
      targetRotation: a.targetRotation,
      user: a.user,
      phone: a.phone
    });
  }

  /* ─────────── Chạy ─────────── */
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
