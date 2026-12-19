/* ============================================================
   VÒNG QUAY PHÂN KHÁCH · V3 Premium — Admin console
   Xác thực bằng token → điều khiển phiên → xem dữ liệu GỐC.
   Máy chủ là nguồn duy nhất quyết định; trang này chỉ ra lệnh
   và hiển thị. Mọi dữ liệu ghi vào SQLite trước khi animate.
   ============================================================ */
(function () {
  'use strict';

  var UI = window.WheelUI;
  var icon = UI.icon, esc = UI.esc, toast = UI.toast;
  var Sound = UI.Sound, WheelRenderer = UI.WheelRenderer;

  var TOKEN = '';
  var SPIN_DURATIONS = [3000, 5000, 6000, 8000, 10000];
  var SPIN_LABELS = ['3 giây', '5 giây', '6 giây', '8 giây', '10 giây'];

  var S = {
    st: null,
    settings: null,
    wheel: null,
    spinning: false,
    wheelLock: false,
    wonId: null,
    raf: 0,
    spin: null,
    staffNames: [],
    poolNames: [],
    saveTimer: 0,
    refreshTimer: 0,
    pvStaffTimer: 0,
    pvCliTimer: 0,
    sessions: [],
    histLoaded: false,
    curPanel: 'overview',
    lastSeq: 0,
    staffNameCache: {}
  };

  /* ───────────────────────── Tiện ích ───────────────────────── */

  function $(id) { return document.getElementById(id); }
  function qs(sel, root) { return (root || document).querySelector(sel); }
  function qsa(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }

  function apiGet(path) {
    return fetch(path, {
      headers: { 'Accept': 'application/json', 'X-Admin-Token': TOKEN }
    }).then(function (r) {
      if (r.status === 401) { needAuth(); throw new Error('unauthorized'); }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  function apiPost(path, body) {
    return fetch(path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'X-Admin-Token': TOKEN
      },
      body: JSON.stringify(body || {})
    }).then(function (r) {
      return r.json().then(function (j) {
        return { status: r.status, ok: r.ok, data: j };
      });
    });
  }

  function num(n) { return UI.fmtNum ? UI.fmtNum(n) : String(n == null ? 0 : n); }

  function avatar(name, idx) {
    var c = UI.wedgeColor(idx || 0);
    return '<span class="avatar sm" style="background:' + c.bg + ';color:' + c.fg + '">' +
      esc(UI.initials(name || '?')) + '</span>';
  }

  function emptyRow(cols, msg) {
    return '<tr><td colspan="' + cols + '"><div class="empty">' + icon('info') +
      '<div>' + esc(msg || 'Chưa có dữ liệu') + '</div></div></td></tr>';
  }

  /* ─────────────────────── Xác thực ─────────────────────── */

  function readToken() {
    try {
      var u = new URL(window.location.href);
      var t = u.searchParams.get('t');
      if (t) {
        try { sessionStorage.setItem('vq_admin_token', t); } catch (e) {}
        return t;
      }
    } catch (e) {}
    try { return sessionStorage.getItem('vq_admin_token') || ''; } catch (e) {}
    return '';
  }

  function needAuth() {
    $('app').style.display = 'none';
    $('gate').classList.add('show');
    $('gateMsg').textContent = 'Phiên đăng nhập không hợp lệ. Nhập lại mã xác thực.';
    try { sessionStorage.removeItem('vq_admin_token'); } catch (e) {}
    TOKEN = '';
  }

  function showGate(msg) {
    $('app').style.display = 'none';
    $('gate').classList.add('show');
    if (msg) $('gateMsg').textContent = msg;
    setTimeout(function () { var i = $('gateToken'); if (i) i.focus(); }, 60);
  }

  function tryEnter() {
    var v = ($('gateToken').value || '').trim();
    if (!v) { $('gateMsg').textContent = 'Vui lòng nhập mã xác thực.'; return; }
    $('gateBtn').disabled = true;
    fetch('/api/admin/state', { headers: { 'Accept': 'application/json', 'X-Admin-Token': v } })
      .then(function (r) {
        $('gateBtn').disabled = false;
        if (r.status === 401) { $('gateMsg').textContent = 'Mã xác thực không đúng.'; return; }
        TOKEN = v;
        try { sessionStorage.setItem('vq_admin_token', v); } catch (e) {}
        enter();
      })
      .catch(function () {
        $('gateBtn').disabled = false;
        $('gateMsg').textContent = 'Không kết nối được máy chủ.';
      });
  }

  function enter() {
    $('gate').classList.remove('show');
    $('app').style.display = '';
    UI.hydrateIcons(document);
    boot();
  }

  /* ─────────────────────── Khung trang ─────────────────────── */

  function bindNav() {
    qsa('.nav-item').forEach(function (b) {
      b.addEventListener('click', function () { goto(b.getAttribute('data-panel')); });
    });
    qsa('[data-goto]').forEach(function (b) {
      b.addEventListener('click', function () { goto(b.getAttribute('data-goto')); });
    });
  }

  function goto(name) {
    S.curPanel = name;
    qsa('.nav-item').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-panel') === name);
    });
    qsa('.panel').forEach(function (p) {
      p.classList.toggle('active', p.id === 'p-' + name);
    });
    if (name === 'history' && !S.histLoaded) loadHistory();
    if (name === 'history') loadSessions();
    if (name === 'warehouse') loadWarehouse();
    if (name === 'control') { if (S.wheel) S.wheel.resize(); }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ───────────────────────── Trạng thái ───────────────────────── */

  function refresh() {
    return apiGet('/api/admin/state').then(function (st) {
      applyState(st);
      return st;
    }).catch(function (e) {
      if (String(e.message) !== 'unauthorized') {
        $('ovSseText').textContent = 'MẤT KẾT NỐI';
        $('ovSse').className = 'badge red';
      }
    });
  }

  function scheduleRefresh(delay) {
    clearTimeout(S.refreshTimer);
    S.refreshTimer = setTimeout(refresh, delay || 220);
  }

  function applyState(st) {
    S.st = st;
    var stats = st.stats || {};
    var code = st.code || '—';

    /* KPI tổng quan */
    UI.setStat($('scTotal'), stats.total || 0, num);
    UI.setStat($('scDone'), stats.assigned || 0, num);
    UI.setStat($('scLeft'), stats.left || 0, num);
    UI.setStat($('scRound'), st.round || 0);

    var total = stats.total || 0;
    var done = stats.assigned || 0;
    var pct = total ? Math.round((done / total) * 100) : 0;
    $('ovProg').style.width = pct + '%';
    $('ovProgPct').textContent = pct + '%';
    $('ovProgText').textContent = done + ' / ' + total + ' khách đã được phân';

    $('ovLead').textContent = st.active
      ? ('Phiên ' + code + ' · vòng ' + (st.round || 0) + ' · ' +
         (st.status === 'running' ? 'đang phân khách' : st.status === 'completed' ? 'đã hoàn thành' : 'sẵn sàng'))
      : 'Chưa có phiên nào được khởi tạo.';
    $('ovCode').textContent = code;
    $('ovRoundBadge').textContent = 'Vòng ' + (st.round || 0);

    var poolN = (st.staff || []).filter(function (s) { return s.inPool; }).length;
    $('ovPoolChip').textContent = poolN + ' nhân viên trong vòng';

    /* sidebar */
    var sst = $('sideStatus');
    sst.innerHTML = '<b>' + esc(st.active ? ('Phiên ' + code) : 'Chưa có phiên') + '</b>' +
      'Nhân viên: ' + ((st.staff || []).length) + ' · Khách: ' + num(stats.total || 0) + '<br>' +
      'Trạng thái: ' + esc(statusLabel(st));

    $('cntStaff').textContent = (st.staff || []).length;
    $('cntClients').textContent = num((st.queue || []).length);

    renderPoolTable();
    renderStaffTable();
    renderQueueTable();
    renderOverviewHistory();
    renderControl();
    renderCycleCard();
    renderSettingsInfo();
    applySettingsToUI(st.settings || {});
    S.settings = st.settings || S.settings || {};

    if (st.activeSpin) {
      if (!S.spinning && !S.spin) resumeSpin(st.activeSpin);
    } else if (!S.spinning && !S.wheelLock) {
      syncWheelIdle();
    }

    if (S.curPanel === 'history' && S.histLoaded) scheduleHistory();
  }

  function statusLabel(st) {
    if (st.spinning) return 'Đang quay';
    if (st.auto) return st.paused ? 'Tự động · tạm dừng' : 'Tự động';
    if (!st.active) return 'Chưa có phiên';
    var m = { ready: 'Sẵn sàng', running: 'Đang chạy', paused: 'Tạm dừng', completed: 'Hoàn thành' };
    return m[st.status] || st.status;
  }

  /* ───────────────── Bảng nhân viên / khách ───────────────── */

  function renderPoolTable() {
    var st = S.st;
    var body = $('ovPoolBody');
    if (!st || !st.active) { body.innerHTML = emptyRow(3, 'Chưa có phiên'); return; }
    var rows = (st.staff || []).slice();
    if (!rows.length) { body.innerHTML = emptyRow(3, 'Chưa có nhân viên'); return; }
    body.innerHTML = rows.map(function (s, i) {
      var state = s.inPool
        ? '<span class="badge live"><span class="dot"></span>Đang chờ</span>'
        : '<span class="badge gray">Đã nhận trong vòng</span>';
      return '<tr><td><div style="display:flex;align-items:center;gap:9px">' +
        avatar(s.name, i) + '<span class="u">' + esc(s.name) + '</span></div></td>' +
        '<td style="text-align:center;font-weight:800">' + s.total + '</td>' +
        '<td>' + state + '</td></tr>';
    }).join('');
  }

  function renderStaffTable() {
    var st = S.st;
    var body = $('stBody');
    $('stChip').textContent = ((st && st.staff) || []).length + ' nhân viên';
    if (!st || !st.active) { body.innerHTML = emptyRow(5, 'Chưa có phiên'); return; }
    if (!st.staff.length) { body.innerHTML = emptyRow(5, 'Chưa có nhân viên'); return; }
    body.innerHTML = st.staff.map(function (s, i) {
      var code = s.station
        ? '<code style="font-size:12.5px;font-weight:700;color:var(--primary)">' + esc(s.station) + '</code>'
        : '<span style="color:var(--text-3)">—</span>';
      return '<tr><td style="color:var(--text-3);font-variant-numeric:tabular-nums">' + (i + 1) + '</td>' +
        '<td><div style="display:flex;align-items:center;gap:9px">' +
        avatar(s.name, i) + '<span class="u">' + esc(s.name) + '</span></div></td>' +
        '<td>' + code + '</td>' +
        '<td style="text-align:center;font-weight:800">' + s.total + '</td>' +
        '<td>' + (s.inPool
          ? '<span class="badge live"><span class="dot"></span>Đang chờ khách</span>'
          : '<span class="badge gold">Đã nhận · vòng ' + (st.round || 0) + '</span>') + '</td></tr>';
    }).join('');
  }

  function renderQueueTable() {
    var st = S.st;
    var body = $('qBody');
    var q = ($('qQueue').value || '').trim().toLowerCase();
    if (!st || !st.active) { body.innerHTML = emptyRow(4, 'Chưa có phiên'); return; }
    var rows = (st.queue || []).filter(function (c) {
      return !q || String(c.user).toLowerCase().indexOf(q) >= 0 ||
        String(c.phone || '').indexOf(q) >= 0;
    });
    if (!rows.length) {
      body.innerHTML = emptyRow(4, st.queue.length ? 'Không tìm thấy khách phù hợp' : 'Đã phân hết khách');
      return;
    }
    body.innerHTML = rows.slice(0, 1000).map(function (c, i) {
      return '<tr><td style="color:var(--text-3);font-variant-numeric:tabular-nums">' + (i + 1) + '</td>' +
        '<td class="u" style="font-weight:700">' + esc(c.user) + '</td>' +
        '<td style="font-variant-numeric:tabular-nums">' + (c.phone ? esc(c.phone) : '<span style="color:var(--text-3)">—</span>') + '</td>' +
        '<td><span class="badge blue">Chờ phân</span></td></tr>';
    }).join('') + (rows.length > 1000
      ? '<tr><td colspan="4" style="text-align:center;color:var(--text-3);font-size:12px">Hiển thị 1000 / ' + rows.length + ' khách</td></tr>'
      : '');
  }

  function renderOverviewHistory() {
    var st = S.st;
    var body = $('ovHistBody');
    if (!st || !st.history || !st.history.length) {
      body.innerHTML = emptyRow(4, 'Chưa có kết quả phân chia');
      return;
    }
    var rows = st.history.slice(-8).reverse();
    body.innerHTML = rows.map(function (h) {
      return '<tr><td style="color:var(--text-3);font-variant-numeric:tabular-nums">' + h.seq + '</td>' +
        '<td class="u" style="font-weight:700">' + esc(h.user) + '</td>' +
        '<td>' + esc(h.staff) + '</td>' +
        '<td><span class="round-chip">' + h.round + '</span></td></tr>';
    }).join('');
  }

  /* ─────────────────── Kho khách hàng & đợt ─────────────────── */

  var S_WH = { rows: [], total: 0, loaded: false };

  function loadWarehouse() {
    var q = ($('qWarehouse') && $('qWarehouse').value || '').trim();
    var url = '/api/admin/warehouse' + (q ? '?q=' + encodeURIComponent(q) : '');
    return apiGet(url).then(function (d) {
      S_WH.rows = d.rows || [];
      S_WH.total = d.total || 0;
      S_WH.loaded = true;
      renderWarehouse();
      return d;
    }).catch(function () {});
  }

  function renderWarehouse() {
    var body = $('whBody');
    if (!body) return;
    $('whChip').textContent = num(S_WH.total) + ' khách';
    var chip = $('cntWarehouse');
    if (chip) chip.textContent = num(S_WH.total);
    var q = ($('qWarehouse') && $('qWarehouse').value || '').trim().toLowerCase();
    var rows = S_WH.rows.filter(function (r) {
      return !q || String(r.username).toLowerCase().indexOf(q) >= 0 ||
        String(r.phone || '').indexOf(q) >= 0;
    });
    if (!rows.length) {
      body.innerHTML = emptyRow(4, S_WH.total ? 'Không tìm thấy khách phù hợp'
        : 'Kho đang trống — nhập khách bên trên để bắt đầu');
      return;
    }
    body.innerHTML = rows.slice(0, 2000).map(function (r, i) {
      return '<tr><td style="color:var(--text-3);font-variant-numeric:tabular-nums">' + (i + 1) + '</td>' +
        '<td class="u" style="font-weight:700">' + esc(r.username) + '</td>' +
        '<td style="font-variant-numeric:tabular-nums">' +
        (r.phone ? esc(r.phone) : '<span style="color:var(--text-3)">—</span>') + '</td>' +
        '<td style="text-align:right"><button class="btn ghost sm" data-wh-del="' +
        esc(r.id) + '" title="Bớt khách khỏi kho">' + icon('x') + '</button></td></tr>';
    }).join('') + (rows.length > 2000
      ? '<tr><td colspan="4" style="text-align:center;color:var(--text-3);font-size:12px">Hiển thị 2000 / ' + rows.length + ' khách</td></tr>'
      : '');
    qsa('[data-wh-del]', body).forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-wh-del');
        apiPost('/api/admin/warehouse/remove', { ids: [id] }).then(function (r) {
          if (r.data && r.data.ok) { toast('Đã bớt khách khỏi kho', 'ok'); loadWarehouse(); }
          else toast('Không xoá được', 'err');
        });
      });
    });
  }

  function bindWarehouse() {
    var addBtn = $('whAdd');
    if (addBtn) {
      addBtn.addEventListener('click', function () {
        var ta = $('taWarehouse');
        var text = (ta && ta.value || '').trim();
        if (!text) { toast('Nhập ít nhất một khách', 'err'); return; }
        addBtn.disabled = true;
        apiPost('/api/admin/warehouse', { clients: text }).then(function (r) {
          addBtn.disabled = false;
          if (r.data && r.data.ok) {
            var added = (r.data.added || []).length;
            var dup = (r.data.duplicates || []).length;
            toast('Đã nhập kho ' + added + ' khách' + (dup ? ' · bỏ ' + dup + ' trùng' : ''), 'ok');
            if (ta) ta.value = '';
            updateWhCounters();
            loadWarehouse();
          } else {
            toast('Nhập kho thất bại', 'err');
          }
        }).catch(function () { addBtn.disabled = false; });
      });
    }
    var ta = $('taWarehouse');
    if (ta) ta.addEventListener('input', updateWhCounters);
    var q = $('qWarehouse');
    if (q) q.addEventListener('input', function () {
      clearTimeout(S.pvCliTimer);
      S.pvCliTimer = setTimeout(function () { loadWarehouse(); }, 220);
    });
    var clearBtn = $('whClear');
    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        confirmBox('Xoá toàn bộ kho?', 'Toàn bộ khách chờ trong kho sẽ bị xoá. Hàng chờ phiên hiện tại không bị ảnh hưởng.',
          'Xoá kho').then(function (yes) {
          if (!yes) return;
          apiPost('/api/admin/warehouse/clear', { confirm: 'CLEAR' }).then(function (r) {
            if (r.data && r.data.ok) { toast('Đã xoá kho', 'ok'); loadWarehouse(); }
            else toast('Không xoá được kho', 'err');
          });
        });
      });
    }
  }

  function updateWhCounters() {
    var ta = $('taWarehouse');
    if (!ta) return;
    var lines = (ta.value || '').split(/\r?\n/).filter(function (l) { return l.trim(); });
    var box = $('whCounters');
    if (box) {
      box.innerHTML = '<span class="chip blue">' + icon('users') +
        '<span>' + esc(lines.length + ' dòng') + '</span></span>';
    }
  }

  function copyAllResults() {
    apiGet('/api/admin/copy').then(function (d) {
      var text = (d.text || '').trim();
      if (!text) { toast('Chưa có kết quả để copy', 'err'); return; }
      var lines = d.lines || [];
      function done() { toast('Đã copy ' + lines.length + ' dòng', 'ok'); }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(function () {
          copyFallback(text); done();
        });
      } else { copyFallback(text); done(); }
    });
  }

  function copyFallback(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
  }

  function bindCycleControls() {
    var btnCycle = $('btnCycle');
    if (btnCycle) {
      btnCycle.addEventListener('click', function () {
        var st = S.st || {};
        confirmBox('Mở đợt mới?',
          'Kho sẽ nạp lại TỪ ĐẦU cho đợt ' + ((st.cycle || 1) + 1) +
          ', vòng về 1 và toàn bộ nhân viên được đưa vào vòng. Lịch sử các đợt trước vẫn được giữ.',
          'Mở đợt mới').then(function (yes) {
          if (!yes) return;
          apiPost('/api/admin/cycle', {}).then(function (r) {
            if (r.data && r.data.ok) {
              toast('Đã mở đợt ' + r.data.cycle + ' · ' + num(r.data.clients) + ' khách', 'ok');
              refresh();
            } else {
              toast((r.data && r.data.error) || 'Không mở được đợt mới', 'err');
            }
          });
        });
      });
    }
    var btnCopy = $('btnCopyAll');
    if (btnCopy) btnCopy.addEventListener('click', copyAllResults);
    var btnCsv = $('btnExportCsv2');
    if (btnCsv) btnCsv.addEventListener('click', exportCsv);
  }

  function renderCycleCard() {
    var st = S.st || {};
    var badge = $('cycBadge');
    if (badge) badge.textContent = 'Đợt ' + (st.cycle || 1);
    var stats = st.stats || {};
    var tasks = stats.tasks || {};
    if ($('cycDone')) $('cycDone').textContent = num(stats.assigned || 0);
    if ($('cycLeft')) $('cycLeft').textContent = num(stats.left || 0);
    if ($('cycRounds')) {
      var rc = st.roundCounts || {};
      var maxR = 0;
      Object.keys(rc).forEach(function (k) { var v = parseInt(k, 10); if (v > maxR) maxR = v; });
      $('cycRounds').textContent = String(maxR);
    }
  }

  /* ─────────────────── Điều khiển vòng quay ─────────────────── */

  function renderControl() {
    var st = S.st || {};
    var spinning = !!st.spinning;
    var auto = !!st.auto;
    var paused = !!st.paused;

    S.spinning = spinning;

    var badge = $('ctrlState');
    badge.textContent = statusLabel(st).toUpperCase();
    badge.className = 'badge ' + (spinning ? 'gold' : auto ? (paused ? 'gray' : 'live') : (st.active ? 'blue' : 'gray'));

    $('btnSpin').disabled = spinning || !st.active || !(st.queue || []).length;
    $('btnAuto').disabled = spinning && !auto;
    $('btnAuto').innerHTML = icon(auto ? 'stop' : 'play') + (auto ? 'Dừng tự động' : 'Quay tự động');
    $('btnAuto').className = 'btn ' + (auto ? 'danger' : 'success');
    $('btnPause').disabled = !auto || spinning;
    $('btnPause').innerHTML = icon(paused ? 'play' : 'pause') + (paused ? 'Tiếp tục' : 'Tạm dừng');
    $('btnStop').disabled = !auto && !paused;
    $('ctrlLock').style.display = spinning ? 'flex' : 'none';
    $('ctrlQueue').textContent = num((st.queue || []).length);
    $('ctrlHub').textContent = 'VÒNG ' + (st.round || 0);
    $('ctrlHubSub').textContent = (st.active ? 'PHÂN KHÁCH' : 'CHƯA CÓ PHIÊN');
  }

  function poolNames() {
    var st = S.st;
    if (!st || !st.active) return [];
    return st.staff.filter(function (s) { return s.inPool; }).map(function (s) { return s.name; });
  }

  function syncWheelIdle() {
    if (!S.wheel) return;
    var names = poolNames();
    S.poolNames = names;
    S.wheel.setNames(names, true);
    S.wheel.setHighlight(-1);
    S.wheel.setRotation(0);
    $('ctrlResult').textContent = S.st && S.st.active ? 'Sẵn sàng' : '—';
  }

  function alignStart(startAt, duration) {
    var now = Date.now();
    var diff = now - startAt;
    if (Math.abs(diff) > 20000) return now;
    return startAt;
  }

  function beginSpin(d) {
    if (!S.wheel) return;
    if (S.spin && S.spin.spinId === d.spinId) return;
    S.spinning = true;
    S.wheelLock = true;
    S.wonId = null;
    S.wheel.setSpinning(false);
    S.wheel.setHighlight(-1);
    S.wheel.setNames(d.wheelNames || [], true);
    S.wheel.setRotation(d.fromRotation || 0);

    var duration = Math.max(300, Number(d.duration) || 6000);
    var startAt = alignStart(Number(d.startAt) || Date.now(), duration);
    var step = (Math.PI * 2) / Math.max(1, (d.wheelNames || []).length);

    S.spin = {
      spinId: d.spinId,
      from: d.fromRotation || 0,
      to: d.targetRotation || 0,
      startAt: startAt,
      duration: duration,
      index: d.index,
      names: d.wheelNames || [],
      step: step,
      lastTickRot: d.fromRotation || 0
    };

    S.wheel.setSpinning(true);
    Sound.start();
    Sound.whoosh(0.8);
    renderControl();
    animate();
  }

  function animate() {
    var s = S.spin;
    if (!s) return;
    var now = Date.now();
    var t = (now - s.startAt) / s.duration;
    if (t < 0) t = 0;
    if (t > 1) t = 1;
    var rot = s.from + (s.to - s.from) * UI.easeSpin(t);
    if (Math.abs(rot - s.lastTickRot) >= s.step * 0.85) {
      s.lastTickRot = rot;
      Sound.tick();
    }
    S.wheel.setRotation(rot);
    if (t < 1) S.raf = requestAnimationFrame(animate);
  }

  function endSpin(d) {
    if (S.raf) { cancelAnimationFrame(S.raf); S.raf = 0; }
    var s = S.spin;
    var to = d && d.targetRotation != null ? d.targetRotation : (s ? s.to : 0);
    S.wheel.setSpinning(false);
    S.wheel.setRotation(to);
    S.wheel.setHighlight(d ? d.index : (s ? s.index : -1));
    var p = $('ctrlPointer');
    p.classList.remove('hit');
    void p.offsetWidth;
    p.classList.add('hit');
    if (s) S.spin = Object.assign({}, s, { finished: true });
  }

  function resumeSpin(a) {
    if (!a || !a.wheelNames) return;
    beginSpin({
      spinId: a.spinId,
      startAt: a.startAt,
      duration: a.duration,
      wheelNames: a.wheelNames,
      fromRotation: a.fromRotation,
      targetRotation: a.targetRotation,
      index: a.index
    });
  }

  function bindControl() {
    S.wheel = new WheelRenderer($('ctrlWheel'));
    S.wheel.setNames([], true);

    $('btnSpin').addEventListener('click', function () {
      Sound.unlock();
      $('btnSpin').disabled = true;
      apiPost('/api/admin/spin', {}).then(function (r) {
        if (!r.ok) {
          toast((r.data && r.data.error) || 'Không thể quay.', 'err');
          renderControl();
        }
      }).catch(function () { toast('Mất kết nối máy chủ.', 'err'); renderControl(); });
    });

    $('btnAuto').addEventListener('click', function () {
      var act = (S.st && S.st.auto) ? 'stop' : 'start';
      apiPost('/api/admin/auto', { action: act }).then(function (r) {
        if (!r.ok || (r.data && r.data.ok === false)) {
          toast((r.data && r.data.error) || 'Không thể đổi chế độ tự động.', 'err');
        } else {
          toast(act === 'start' ? 'Đã bật quay tự động.' : 'Đã dừng quay tự động.', 'ok');
        }
        scheduleRefresh(120);
      });
    });

    $('btnPause').addEventListener('click', function () {
      var paused = S.st && S.st.paused;
      apiPost(paused ? '/api/admin/resume' : '/api/admin/pause', {}).then(function (r) {
        if (r.data && r.data.ok === false) toast(r.data.error || 'Không thực hiện được.', 'err');
        scheduleRefresh(120);
      });
    });

    $('btnStop').addEventListener('click', function () {
      apiPost('/api/admin/auto', { action: 'stop' }).then(function () {
        toast('Đã dừng quay tự động.', 'ok');
        scheduleRefresh(120);
      });
    });

    $('btnNewSession').addEventListener('click', function () { createSession(false); });
    $('btnExport').addEventListener('click', exportCsv);
    $('btnExport2').addEventListener('click', exportCsv);
    $('btnReset').addEventListener('click', doReset);
    $('btnWipe').addEventListener('click', doWipe);

    bindSpeed();
    bindEffectToggles();
  }

  function bindSpeed() {
    var r = $('spdRange');
    r.addEventListener('input', function () {
      $('spdVal').textContent = SPIN_LABELS[Number(r.value)] || '';
    });
    r.addEventListener('change', function () {
      saveSettings({ spinDuration: SPIN_DURATIONS[Number(r.value)] || 6000 });
    });
    $('revealSel').addEventListener('change', function () {
      saveSettings({ revealMs: Number($('revealSel').value) });
    });
  }

  function bindToggle(id, key, label) {
    $(id).addEventListener('click', function () {
      var on = $(id).getAttribute('aria-checked') !== 'true';
      $(id).setAttribute('aria-checked', on ? 'true' : 'false');
      var patch = {};
      patch[key] = on;
      saveSettings(patch, label);
    });
  }

  function bindEffectToggles() {
    bindToggle('swFw', 'fireworks', 'Pháo hoa');
    bindToggle('swCf', 'confetti', 'Confetti');
    bindToggle('swSpin', 'soundSpin', 'Âm thanh quay');
    bindToggle('swCel', 'soundCelebrate', 'Âm thanh chúc mừng');

    var v = $('volRange');
    v.addEventListener('input', function () {
      $('volVal').textContent = v.value + '%';
    });
    v.addEventListener('change', function () {
      saveSettings({ volume: Number(v.value) / 100 });
    });
  }

  function saveSettings(patch, label) {
    var body = Object.assign({}, S.settings || {}, patch);
    body.maskAlways = true;
    S.settings = body;
    if (typeof patch.volume === 'number') Sound.volume = patch.volume;
    apiPost('/api/admin/settings', { settings: body }).then(function (r) {
      if (r.ok && r.data && r.data.ok !== false) {
        if (r.data.settings) S.settings = r.data.settings;
        if (label) toast(label + ': ' + (patch[Object.keys(patch)[0]] ? 'bật' : 'tắt'), 'ok');
      } else {
        toast('Không lưu được cài đặt.', 'err');
      }
    });
  }

  function applySettingsToUI(s) {
    if (!s) return;
    var idx = SPIN_DURATIONS.indexOf(Number(s.spinDuration));
    if (idx < 0) idx = 2;
    if (document.activeElement !== $('spdRange')) $('spdRange').value = idx;
    $('spdVal').textContent = SPIN_LABELS[idx];

    var rv = Number(s.revealMs);
    $('revealSel').value = String([2000, 3000, 5000].indexOf(rv) >= 0 ? rv : 3000);

    $('swFw').setAttribute('aria-checked', s.fireworks ? 'true' : 'false');
    $('swCf').setAttribute('aria-checked', s.confetti ? 'true' : 'false');
    $('swSpin').setAttribute('aria-checked', s.soundSpin ? 'true' : 'false');
    $('swCel').setAttribute('aria-checked', s.soundCelebrate ? 'true' : 'false');

    if (document.activeElement !== $('volRange')) {
      var vol = Math.round((typeof s.volume === 'number' ? s.volume : 0.8) * 100);
      $('volRange').value = vol;
      $('volVal').textContent = vol + '%';
    }
    Sound.volume = typeof s.volume === 'number' ? s.volume : 0.8;

    var mc = document.activeElement !== $('maxCyclesInput') ? $('maxCyclesInput') : null;
    if (mc) mc.value = String(s.maxCycles != null ? s.maxCycles : 1);

    var rf = $('swRefill');
    if (rf) rf.setAttribute('aria-checked', (s.refillWarehouse != null ? !!s.refillWarehouse : false) ? 'true' : 'false');
  }

  function renderSettingsInfo() {
    var st = S.st;
    $('kvCode').textContent = (st && st.code) || '—';
    $('kvStatus').textContent = statusLabel(st || {});
    $('kvStaff').textContent = (st && st.staff ? st.staff.length : 0);
    $('kvTotal').textContent = num(st && st.stats ? st.stats.total : 0);
    $('kvDone').textContent = num(st && st.stats ? st.stats.assigned : 0);
    $('kvRound').textContent = (st && st.round) || 0;
    $('kvCreated').textContent = st && st.createdAt ? UI.fmtDateTime(st.createdAt) : '—';
    $('swAuto').setAttribute('aria-checked', st && st.auto ? 'true' : 'false');
    $('swPause').setAttribute('aria-checked', st && st.paused ? 'true' : 'false');
  }

  function bindSettingsToggles() {
    $('swAuto').addEventListener('click', function () {
      var act = (S.st && S.st.auto) ? 'stop' : 'start';
      apiPost('/api/admin/auto', { action: act }).then(function (r) {
        if (r.data && r.data.ok === false) toast(r.data.error || 'Không thực hiện được.', 'err');
        scheduleRefresh(120);
      });
    });
    $('swPause').addEventListener('click', function () {
      var paused = S.st && S.st.paused;
      apiPost(paused ? '/api/admin/resume' : '/api/admin/pause', {}).then(function () {
        scheduleRefresh(120);
      });
    });

    var mcInput = $('maxCyclesInput');
    if (mcInput) {
      mcInput.addEventListener('change', function () {
        var v = parseInt(mcInput.value, 10);
        if (!Number.isFinite(v) || v < 0) v = 0;
        v = Math.min(999, v);
        mcInput.value = String(v);
        S.settings = Object.assign({}, S.settings || {}, { maxCycles: v });
        apiPost('/api/admin/settings', { settings: S.settings }).then(function (r) {
          if (r.ok && r.data && r.data.ok !== false) {
            if (r.data.settings) S.settings = r.data.settings;
            toast(v > 0 ? ('Dừng sau ' + v + ' đợt — hết đợt sẽ hiện tổng kết.') : 'Quay vô hạn (kho tự nạp lại mãi).', 'ok');
          } else {
            toast('Không lưu được số đợt.', 'err');
          }
        });
      });
    }

    var rfBtn = $('swRefill');
    if (rfBtn) {
      rfBtn.addEventListener('click', function () {
        var on = rfBtn.getAttribute('aria-checked') !== 'true';
        rfBtn.setAttribute('aria-checked', on ? 'true' : 'false');
        saveSettings({ refillWarehouse: on });
        toast(on
          ? 'Hết đợt sẽ NẠP LẠI cả kho và mở đợt mới.'
          : 'Quay hết danh sách khách là DỪNG, hiện tổng kết.', 'ok');
      });
    }
    $('findBtn').addEventListener('click', doFind);
    $('findQ').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') doFind();
    });
  }

  /* ─────────────────── Phiên / xuất / đặt lại ─────────────────── */

  function createSession(force) {
    var staffTxt = $('taStaff').value;
    var cliTxt = $('taClients').value;
    if (!staffTxt.trim()) { toast('Chưa có danh sách nhân viên.', 'err'); goto('staff'); return; }
    if (!cliTxt.trim()) { toast('Chưa có danh sách khách hàng.', 'err'); goto('clients'); return; }

    var body = {
      staff: staffTxt,
      clients: cliTxt,
      settings: Object.assign({}, S.settings || {}, { caseInsensitive: $('optCI').checked }),
      caseInsensitive: $('optCI').checked,
      force: !!force
    };
    apiPost('/api/admin/session', body).then(function (r) {
      var d = r.data || {};
      if (r.status === 409 && d.error === 'needs-confirm') {
        confirmBox('Khởi tạo phiên mới?',
          'Phiên hiện tại đã có kết quả phân chia. Lịch sử vẫn được giữ lại và không thể xoá. Bạn có chắc muốn bắt đầu phiên mới?',
          'Khởi tạo').then(function (yes) { if (yes) createSession(true); });
        return;
      }
      if (!r.ok || d.ok === false) {
        var msg = d.error || 'Không tạo được phiên.';
        if (d.error === 'duplicate-history') {
          msg = 'Có ' + (d.count || 0) + ' username đã được phân trong lịch sử. Hãy loại bỏ các username này.';
          toast(msg, 'err');
          goto('clients');
          return;
        }
        toast(msg, 'err');
        return;
      }
      toast('Đã khởi tạo phiên ' + d.code + '.', 'ok');
      S.histLoaded = false;
      refresh().then(function () { loadSessions(); });
      goto('control');
    }).catch(function () { toast('Mất kết nối máy chủ.', 'err'); });
  }

  function exportCsv() {
    var st = S.st;
    if (!st || !st.code) { toast('Chưa có phiên để xuất.', 'err'); return; }
    var sid = (S.st && S.st.sessionId) || '';
    var url = '/api/admin/export.csv?t=' + encodeURIComponent(TOKEN);
    if (sid) url += '&session=' + encodeURIComponent(sid);
    UI.downloadFile('phankhach_' + st.code + '.csv', url);
  }

  function doReset() {
    confirmBox('Đặt lại phiên hiện tại?',
      'Phiên đang chạy sẽ bị xoá khỏi cơ sở dữ liệu. Lịch sử của các phiên trước vẫn được giữ nguyên. Thao tác này không thể hoàn tác.',
      'Đặt lại').then(function (yes) {
      if (!yes) return;
      apiPost('/api/admin/reset', { confirm: 'RESET' }).then(function (r) {
        if (r.ok) {
          toast('Đã đặt lại phiên.', 'ok');
          S.histLoaded = false;
          refresh();
        } else {
          toast((r.data && r.data.error) || 'Không thể đặt lại.', 'err');
        }
      });
    });
  }

  function doWipe() {
    confirmBox('Xoá TOÀN BỘ lịch sử và kho?',
      'Toàn bộ phiên (lịch sử phân chia, nhân viên, khách) và toàn bộ kho khách hàng sẽ bị xoá sạch. ' +
      'Sau đó Admin phải nhập liệu lại từ đầu. Thao tác này KHÔNG THỂ HOÀN TÁC.',
      'Xoá tất cả').then(function (yes) {
      if (!yes) return;
      apiPost('/api/admin/wipe', { confirm: 'WIPE' }).then(function (r) {
        if (r.ok) {
          var d = (r.data && r.data.deleted) || {};
          var total = 0;
          Object.keys(d).forEach(function (k) { total += (d[k] || 0); });
          toast('Đã xoá sạch ' + total + ' bản ghi. Hãy tạo phiên mới.', 'ok');
          S.histLoaded = false;
          S.st = null;
          refresh();
          loadWarehouse();
        } else {
          toast((r.data && r.data.error) || 'Không thể xoá.', 'err');
        }
      });
    });
  }

  function confirmBox(title, text, yesLabel) {
    return new Promise(function (resolve) {
      $('cfTitle').textContent = title;
      $('cfText').textContent = text;
      $('cfYes').textContent = yesLabel || 'Đồng ý';
      $('confirmBox').classList.add('show');

      function done(v) {
        $('confirmBox').classList.remove('show');
        $('cfYes').removeEventListener('click', onYes);
        $('cfNo').removeEventListener('click', onNo);
        $('confirmBox').removeEventListener('click', onBg);
        document.removeEventListener('keydown', onKey);
        resolve(v);
      }
      function onYes() { done(true); }
      function onNo() { done(false); }
      function onBg(e) { if (e.target === $('confirmBox')) done(false); }
      function onKey(e) { if (e.key === 'Escape') done(false); }

      $('cfYes').addEventListener('click', onYes);
      $('cfNo').addEventListener('click', onNo);
      $('confirmBox').addEventListener('click', onBg);
      document.addEventListener('keydown', onKey);
    });
  }

  /* ─────────────────── Nhập liệu & xem trước ─────────────────── */

  function lineUser(line, kind) {
    var s = String(line || '').replace(/\ufeff/g, '').trim();
    if (!s) return '';
    if (kind === 'staff') return s;
    if (!/[,\t;]/.test(s)) return s;
    var cols = s.split(/[,\t;]/).map(function (c) { return c.trim(); }).filter(Boolean);
    if (!cols.length) return s;
    if (cols.length >= 2) {
      var last = cols[cols.length - 1];
      var digits = last.replace(/[^\d]/g, '');
      if (digits.length >= 6) {
        return cols.length > 2 ? cols.slice(0, -1).join(', ') : cols[0];
      }
      return cols[0];
    }
    return cols[0];
  }

  function removeLines(kind, user) {
    var ta = kind === 'staff' ? $('taStaff') : $('taClients');
    var lines = ta.value.replace(/\r\n/g, '\n').split('\n');
    var out = lines.filter(function (l) {
      return lineUser(l, kind) !== user;
    });
    ta.value = out.join('\n');
    ta.dispatchEvent(new Event('input'));
  }

  function renderPreview(box, kind, items, withPhone) {
    if (!items.length) {
      box.innerHTML = '<div class="empty">' + icon('info') + '<div>Chưa có dữ liệu hợp lệ</div></div>';
      return;
    }
    var head = '<table class="table"><thead><tr><th class="idx">#</th><th>' +
      (kind === 'staff' ? 'Nhân viên' : 'Username') + '</th>' +
      (withPhone ? '<th>Số điện thoại</th>' : '') + '<th style="width:46px"></th></tr></thead><tbody>';
    var body = items.slice(0, 300).map(function (it, i) {
      var u = kind === 'staff' ? it : it.user;
      var ph = withPhone ? '<td style="font-variant-numeric:tabular-nums">' + (it.phone ? esc(it.phone) : '<span style="color:var(--text-3)">—</span>') + '</td>' : '';
      return '<tr><td class="idx">' + (i + 1) + '</td>' +
        '<td class="editable" data-ed="' + esc(u) + '">' + esc(u) + '</td>' + ph +
        '<td><button class="rm" data-rm="' + esc(u) + '" title="Xoá dòng này">' + icon('x') + '</button></td></tr>';
    }).join('');
    var foot = items.length > 300
      ? '<tr><td colspan="' + (withPhone ? 4 : 3) + '" style="text-align:center;color:var(--text-3);font-size:12px">Hiển thị 300 / ' + items.length + ' dòng</td></tr>'
      : '';
    box.innerHTML = head + body + foot + '</tbody></table>';

    qsa('[data-rm]', box).forEach(function (b) {
      b.addEventListener('click', function () {
        removeLines(kind, b.getAttribute('data-rm'));
      });
    });
  }

  function chips(host, items) {
    host.innerHTML = items.map(function (it) {
      return '<span class="chip ' + (it.k || '') + '">' + (it.ic ? icon(it.ic) : '') +
        esc(it.t) + '</span>';
    }).join('');
  }

  function runPreview(kind) {
    var staffTxt = $('taStaff').value;
    var cliTxt = $('taClients').value;
    apiPost('/api/admin/preview', {
      staff: staffTxt,
      clients: cliTxt,
      caseInsensitive: $('optCI').checked
    }).then(function (r) {
      if (!r.ok) return;
      var d = r.data;
      var s = d.staff, c = d.clients;

      chips($('stCounters'), [
        { t: s.count + ' hợp lệ', ic: 'checkCircle', k: 'green' },
        { t: s.duplicates.length + ' trùng', ic: 'alert', k: s.duplicates.length ? 'gold' : '' },
        { t: s.empty + ' dòng trống' }
      ]);
      renderPreview($('stPreview'), 'staff', s.valid || [], false);

      chips($('clCounters'), [
        { t: c.count + ' khách hợp lệ', ic: 'checkCircle', k: 'green' },
        { t: c.phones + ' có SĐT', ic: 'user', k: 'blue' },
        { t: c.duplicates.length + ' trùng', ic: 'alert', k: c.duplicates.length ? 'gold' : '' },
        { t: c.empty + ' dòng trống' }
      ]);
      $('clPhoneBadge').textContent = c.phones + ' SĐT';
      renderPreview($('clPreview'), 'clients', c.valid || [], true);

      var cf = $('clConflict');
      if (d.conflicts && d.conflicts.length) {
        cf.innerHTML = '<div class="locked-note" style="background:var(--danger-50);border-color:#F5C6C6;color:var(--danger)">' +
          icon('alert') + '<span><b>' + d.conflicts.length + ' username đã được phân trong lịch sử:</b> ' +
          esc(d.conflicts.slice(0, 12).join(', ')) +
          (d.conflicts.length > 12 ? ' …' : '') + '. Hãy loại bỏ trước khi khởi tạo phiên.</span></div>';
      } else {
        cf.innerHTML = '';
      }
    }).catch(function () {});
  }

  function bindEditors() {
    $('taStaff').addEventListener('input', function () {
      clearTimeout(S.pvStaffTimer);
      S.pvStaffTimer = setTimeout(function () { runPreview('staff'); }, 420);
    });
    $('taClients').addEventListener('input', function () {
      clearTimeout(S.pvCliTimer);
      S.pvCliTimer = setTimeout(function () { runPreview('clients'); }, 420);
    });
    $('optCI').addEventListener('change', function () { runPreview('all'); });

    $('stSample').addEventListener('click', function () {
      $('taStaff').value = 'William\nKeisha\nXian\nMarcus\nElena';
      if (!$('taClients').value.trim()) {
        var out = [];
        for (var i = 1; i <= 20; i++) {
          var n = (1000 + i * 7);
          out.push('customer' + n + ', 090' + (1000000 + i * 137));
        }
        $('taClients').value = out.join('\n');
      }
      runPreview('all');
    });

    $('stClear').addEventListener('click', function () {
      $('taStaff').value = '';
      runPreview('all');
    });
    $('clClear').addEventListener('click', function () {
      $('taClients').value = '';
      runPreview('all');
    });

    $('clCsv').addEventListener('click', function () { $('clFile').click(); });
    $('clFile').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      if (!f) return;
      var reader = new FileReader();
      reader.onload = function () {
        var txt = String(reader.result || '').replace(/^\ufeff/, '');
        var lines = txt.replace(/\r\n/g, '\n').split('\n');
        var out = [];
        lines.forEach(function (l, i) {
          var s = l.trim();
          if (!s) return;
          if (i === 0 && /^(user|username|khach|khách|tai khoan|tài khoản)/i.test(s)) return;
          out.push(s);
        });
        $('taClients').value = out.join('\n');
        runPreview('all');
        toast('Đã nhập ' + out.length + ' dòng từ CSV.', 'ok');
      };
      reader.readAsText(f, 'utf-8');
      e.target.value = '';
    });

    $('qQueue').addEventListener('input', function () { renderQueueTable(); });
  }

  /* ─────────────────── Lịch sử phân chia ─────────────────── */

  function loadSessions() {
    return apiGet('/api/admin/sessions').then(function (d) {
      S.sessions = d.sessions || [];
      var sel = $('fSession');
      var cur = sel.value;
      var opts = '<option value="all">Tất cả phiên</option>';
      opts += S.sessions.map(function (s) {
        return '<option value="' + esc(s.id) + '">' + esc(s.code) +
          ' · ' + (s.assigned || 0) + '/' + (s.clients || 0) + ' khách</option>';
      }).join('');
      sel.innerHTML = opts;
      if (cur && qs('option[value="' + cur + '"]', sel)) sel.value = cur;
      else if (d.current) sel.value = d.current;
      return d;
    }).catch(function () {});
  }

  function histParams() {
    var p = new URLSearchParams();
    var sid = $('fSession').value;
    if (sid) p.set('session', sid);
    var staff = $('fStaff').value;
    if (staff) p.set('staff', staff);
    var q = ($('fQ').value || '').trim();
    if (q) p.set('q', q);
    if ($('fFrom').value) p.set('from', $('fFrom').value);
    if ($('fTo').value) p.set('to', $('fTo').value);
    p.set('limit', '5000');
    return p;
  }

  function loadHistory() {
    var p = histParams();
    return apiGet('/api/admin/history?' + p.toString()).then(function (d) {
      var rows = d.rows || [];
      S.histLoaded = true;
      $('hCount').textContent = num(d.total || 0) + ' kết quả';
      $('hLead').textContent = 'Tổng ' + num(d.total || 0) + ' bản ghi' +
        ($('fSession').value === 'all' ? ' trong toàn bộ phiên' : ' trong phiên đang chọn') + '.';
      var body = $('hBody');
      if (!rows.length) {
        body.innerHTML = emptyRow(8, 'Không có kết quả phù hợp');
      } else {
        body.innerHTML = rows.map(function (r) {
          return '<tr>' +
            '<td style="color:var(--text-3);font-variant-numeric:tabular-nums">' + (r.seq || '') + '</td>' +
            '<td><span class="badge gray">' + esc(r.session_code || '') + '</span></td>' +
            '<td><span class="round-chip">' + (r.round_no || '') + '</span></td>' +
            '<td class="u" style="font-weight:700">' + esc(r.username || '') + '</td>' +
            '<td style="font-variant-numeric:tabular-nums">' + (r.phone ? esc(r.phone) : '<span style="color:var(--text-3)">—</span>') + '</td>' +
            '<td><b>' + esc(r.staff_name || '') + '</b></td>' +
            '<td style="font-size:12px;color:var(--text-2)">' + esc(UI.fmtDateTime(r.assigned_at)) + '</td>' +
            '<td><span class="badge live"><span class="dot"></span>Đã phân</span></td>' +
            '</tr>';
        }).join('');
      }
      loadStaffFilter();
      loadStaffStats();
    }).catch(function () {});
  }

  function scheduleHistory() {
    clearTimeout(S.refreshTimer);
    S.refreshTimer = setTimeout(loadHistory, 700);
  }

  function loadStaffFilter() {
    var sid = $('fSession').value;
    if (!sid || sid === 'all') {
      $('fStaff').innerHTML = '<option value="">Tất cả nhân viên</option>';
      return;
    }
    var cur = $('fStaff').value;
    apiGet('/api/admin/stats?session=' + encodeURIComponent(sid)).then(function (d) {
      var rows = d.stats || [];
      var opts = '<option value="">Tất cả nhân viên</option>' +
        rows.map(function (s) {
          return '<option value="' + esc(s.id) + '">' + esc(s.name) + ' (' + s.total + ')</option>';
        }).join('');
      $('fStaff').innerHTML = opts;
      if (cur) $('fStaff').value = cur;
      renderStaffStats(rows);
    }).catch(function () {});
  }

  function renderStaffStats(rows) {
    var body = $('hsBody');
    $('hsChip').textContent = rows.length + ' nhân viên';
    if (!rows.length) { body.innerHTML = emptyRow(3, 'Chưa có dữ liệu'); return; }
    var max = Math.max.apply(null, rows.map(function (r) { return r.total; }).concat([1]));
    body.innerHTML = rows.map(function (r, i) {
      var pct = Math.round((r.total / max) * 100);
      return '<tr><td style="color:var(--text-3);font-variant-numeric:tabular-nums">' + (i + 1) + '</td>' +
        '<td><div style="display:flex;align-items:center;gap:10px">' +
        avatar(r.name, i) + '<b>' + esc(r.name) + '</b></div></td>' +
        '<td style="text-align:right"><div style="display:flex;align-items:center;gap:10px;justify-content:flex-end">' +
        '<div class="progress" style="width:120px;height:6px"><i style="width:' + pct + '%"></i></div>' +
        '<b style="font-variant-numeric:tabular-nums;min-width:28px">' + r.total + '</b></div></td></tr>';
    }).join('');
  }

  function bindHistory() {
    $('fApply').addEventListener('click', loadHistory);
    $('fClear').addEventListener('click', function () {
      $('fQ').value = '';
      $('fFrom').value = '';
      $('fTo').value = '';
      $('fStaff').value = '';
      $('fSession').value = 'all';
      loadHistory();
    });
    $('fSession').addEventListener('change', loadHistory);
    $('fStaff').addEventListener('change', loadHistory);
    $('fQ').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') loadHistory();
    });
  }

  function doFind() {
    var q = ($('findQ').value || '').trim();
    var out = $('findOut');
    if (!q) { out.innerHTML = ''; return; }
    out.innerHTML = '<div class="empty">' + icon('clock') + '<div>Đang tra cứu…</div></div>';

    apiGet('/api/admin/find?q=' + encodeURIComponent(q)).then(function (d) {
      var m = d.matches || [];
      if (!m.length) {
        out.innerHTML = '<div class="empty">' + icon('info') +
          '<div>Không tìm thấy username này trong lịch sử phân chia.</div></div>';
        return;
      }
      Promise.all(m.slice(0, 20).map(function (x) {
        return apiGet('/api/admin/history?session=' + encodeURIComponent(x.session_id) +
          '&q=' + encodeURIComponent(q) + '&limit=10')
          .then(function (h) {
            var row = (h.rows || [])[0];
            return {
              user: row ? row.username : x.username_lc,
              staff: row ? row.staff_name : '',
              code: x.session_code,
              at: x.assigned_at
            };
          })
          .catch(function () {
            return { user: x.username_lc, staff: '', code: x.session_code, at: x.assigned_at };
          });
      })).then(function (rows) {
        out.innerHTML = '<div class="preview-box"><table class="table"><thead><tr>' +
          '<th>Username</th><th>Nhân viên nhận</th><th>Mã phiên</th><th>Thời gian</th>' +
          '</tr></thead><tbody>' +
          rows.map(function (r) {
            return '<tr><td class="u" style="font-weight:700">' + esc(r.user) + '</td>' +
              '<td><b>' + esc(r.staff || '—') + '</b></td>' +
              '<td><span class="badge gray">' + esc(r.code) + '</span></td>' +
              '<td style="font-size:12px">' + esc(UI.fmtDateTime(r.at)) + '</td></tr>';
          }).join('') + '</tbody></table></div>';
      });
    }).catch(function () {
      out.innerHTML = '<div class="empty">' + icon('alert') + '<div>Không tra cứu được.</div></div>';
    });
  }

  /* ─────────────────────────── SSE ─────────────────────────── */

  function bindSSE() {
    UI.SSE.on('___connected', function () {
      $('ovSse').className = 'badge live';
      $('ovSseText').textContent = 'ĐANG KẾT NỐI…';
      setTimeout(function () {
        if (UI.SSE.isConnected()) $('ovSseText').textContent = 'REALTIME';
      }, 500);
      refresh();
    });
    UI.SSE.on('___disconnected', function () {
      $('ovSse').className = 'badge red';
      $('ovSseText').textContent = 'MẤT KẾT NỐI';
    });

    UI.SSE.on('SPIN_START', function (d) { beginSpin(d); });
    UI.SSE.on('SPIN_FINISH', function (d) { endSpin(d); });
    UI.SSE.on('WINNER_REVEAL', function (d) {
      S.wonId = d.staffId;
      $('ctrlResult').textContent = d.staffName || '—';
      Sound.roll();
      setTimeout(function () { Sound.reveal(); }, 260);
    });
    UI.SSE.on('CELEBRATION', function (d) {
      if (d && d.confetti) UI.Confetti.fire({ corners: true });
      if (d && d.fireworks) UI.Fireworks.burst(4, 1400);
      Sound.cymbal();
      Sound.celebrate();
    });
    UI.SSE.on('EMPLOYEE_REMOVE', function (d) {
      S.wheelLock = false;
      S.spin = null;
      if (S.st && S.st.staff) {
        S.st.staff.forEach(function (s) { if (s.id === d.staffId) s.inPool = false; });
      }
      if (S.wheel) {
        S.wheel.setSpinning(false);
        S.wheel.setHighlight(-1);
        S.wheel.setNames(poolNames(), true);
      }
      scheduleRefresh(150);
    });
    UI.SSE.on('ROUND_COMPLETE', function () { Sound.round(); scheduleRefresh(200); });
    UI.SSE.on('ROUND_START', function (d) {
      S.wheelLock = false;
      S.spin = null;
      if (S.st) {
        S.st.round = d.round;
        if (S.st.staff) S.st.staff.forEach(function (s) { s.inPool = true; });
      }
      if (S.wheel) S.wheel.setNames(poolNames(), true);
      $('ctrlResult').textContent = 'Sẵn sàng';
      scheduleRefresh(150);
    });
    UI.SSE.on('CYCLE_COMPLETE', function () {
      Sound.gong();
      toast('Hoàn thành một đợt — đang nạp lại kho.', 'info');
      scheduleRefresh(260);
      loadWarehouse();
    });
    UI.SSE.on('CYCLE_START', function (d) {
      Sound.gong();
      Sound.sparkle();
      UI.Confetti.fire({ center: 80, corners: 60 });
      toast('Đợt ' + (d && d.cycle || 1) + ' bắt đầu · kho đã nạp lại đầy đủ.', 'ok');
      scheduleRefresh(260);
      loadWarehouse();
    });
    UI.SSE.on('SESSION_COMPLETE', function () {
      Sound.finale();
      UI.Fireworks.show(4400);
      UI.Confetti.rain(3800);
      UI.Spotlights.sweep(3600, 4);
      toast('Đã phân chia toàn bộ khách hàng.', 'ok');
      scheduleRefresh(200);
    });
    UI.SSE.on('STATE', function () { scheduleRefresh(260); });
    UI.SSE.on('SETTINGS', function () { scheduleRefresh(260); });

    UI.SSE.connect();
  }

  /* ─────────────────────────── Khởi động ─────────────────────────── */

  function bindGate() {
    // Listener của gate PHẢI được gắn ngay từ đầu — bindStatic() chỉ chạy
    // sau khi vào được app, nên nếu đặt ở đó, người dùng ở màn gate bấm nút
    // không có tác dụng gì cả.
    $('gateBtn').addEventListener('click', tryEnter);
    $('gateToken').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') tryEnter();
    });
  }

  function bindStatic() {
    $('btnRefresh').addEventListener('click', function () {
      refresh();
      toast('Đã làm mới dữ liệu.', 'ok');
    });
    bindNav();
    bindEditors();
    bindHistory();
    bindControl();
    bindSettingsToggles();
    bindWarehouse();
    bindCycleControls();
  }

  function boot() {
    bindStatic();
    UI.hydrateIcons(document);
    loadSessions();
    loadWarehouse();
    refresh().then(function () { runPreview('all'); });
    bindSSE();
    var t = setInterval(function () {
      if (!UI.SSE.isConnected()) return;
    }, 15000);
    window.addEventListener('beforeunload', function () { clearInterval(t); });
  }

  function init() {
    UI.hydrateIcons(document);
    bindGate();
    TOKEN = readToken();
    if (!TOKEN) { showGate(); return; }
    fetch('/api/admin/state', { headers: { 'Accept': 'application/json', 'X-Admin-Token': TOKEN } })
      .then(function (r) {
        if (r.status === 401) { showGate('Mã xác thực đã hết hiệu lực. Nhập lại để tiếp tục.'); return; }
        enter();
      })
      .catch(function () {
        showGate('Không kết nối được máy chủ. Hãy chạy python3 start.py trước.');
      });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
