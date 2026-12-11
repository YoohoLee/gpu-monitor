/* ISPL GPU Monitor
 * 데이터
 *  - 서버 상태: 이 저장소의 data/server_status.json 과 원본 저장소(DonghoLEE-CV/gpu-dashboard) 중 더 최신 것
 *  - 사용률 통계: 이 저장소의 data/usage_hourly.json (scripts/build_usage.py, GitHub Actions로 매시간 갱신)
 *  - GPU 예약: 연구실 공용 예약 시트(Google Apps Script)
 *  - 학회·저널: 원본 저장소의 data/*.json
 */
'use strict';
(function () {
  var CFG = {
    upstream: 'https://raw.githubusercontent.com/DonghoLEE-CV/gpu-dashboard/main/',
    scheduleApi: 'https://script.google.com/macros/s/AKfycbwXCBYqdz1-_F4AvMz3iFKtLRoE8TybccDfYJKPxbuX1V9Do1PNLPjZ7CfjpkSZW-y8Vg/exec',
    passwordHash: 'b3b5eee0b5d012744940d913e2d72b2b833a5e3e2a1e3c55f9ad77a0788b5841',
    gpuServer: 'ISPL',
    cpuServers: ['CPU1', 'CPU2', 'CPU3', 'CPU4'],
    occupiedMb: 1024,
    refreshMs: 5 * 60 * 1000,
    staleMs: 60 * 60 * 1000
  };
  var KST = 9 * 3600, DAY = 86400, WD = ['일', '월', '화', '수', '목', '금', '토'];

  // ---------- helpers ----------
  function $(s, el) { return (el || document).querySelector(s); }
  function $$(s, el) { return Array.prototype.slice.call((el || document).querySelectorAll(s)); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function safeUrl(u) { u = String(u || ''); return /^https?:\/\//i.test(u) ? u : ''; }
  function pct(v, d) { return v == null || isNaN(v) ? '–' : v.toFixed(d == null ? 1 : d) + '%'; }
  function mean(a) { if (!a.length) return null; var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s / a.length; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function pad(n) { return String(n).padStart(2, '0'); }
  function getJSON(url) {
    return fetch(url + (url.indexOf('?') >= 0 ? '&' : '?') + 't=' + Date.now()).then(function (r) {
      if (!r.ok) throw new Error(url + ' ' + r.status); return r.json();
    });
  }
  // KST 달력: 날짜 번호(day index) = 1970-01-01(KST)부터 센 날 수
  function dayIdx(t) { return Math.floor((t + KST) / DAY); }
  function dayStart(d) { return d * DAY - KST; }
  function ymd(d) { var x = new Date(d * DAY * 1000); return [x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate(), x.getUTCDay()]; }
  function dayStr(d) { var p = ymd(d); return p[0] + '-' + pad(p[1]) + '-' + pad(p[2]); }
  function strDay(s) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 1000 / DAY) : null; }
  function todayIdx() { return dayIdx(Date.now() / 1000); }
  function kstText(ms) { var t = ms / 1000, d = dayIdx(t), p = ymd(d), s = (t + KST) % DAY;
    return p[0] + '. ' + p[1] + '. ' + p[2] + '. ' + pad(Math.floor(s / 3600)) + ':' + pad(Math.floor(s % 3600 / 60)); }
  function ago(ms) { var s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 90) return '방금'; if (s < 3600) return Math.round(s / 60) + '분 전'; if (s < 86400) return Math.round(s / 3600) + '시간 전'; return Math.round(s / 86400) + '일 전'; }
  function notice(html) { return '<div class="notice"><span>⚠️</span><div>' + html + '</div></div>'; }

  // ---------- theme ----------
  function setThemeLabel() {
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    $('#themeBtn').textContent = dark ? '☀️  라이트 모드' : '🌙  다크 모드';
  }
  $('#themeBtn').addEventListener('click', function () {
    var t = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', t);
    try { localStorage.setItem('gm-theme', t); } catch (e) {}
    setThemeLabel();
  });
  setThemeLabel();

  // ---------- gate (가벼운 잠금: 정적 페이지라 완전한 보안은 아님) ----------
  function sha256(s) {
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)).then(function (b) {
      return Array.prototype.map.call(new Uint8Array(b), function (x) { return x.toString(16).padStart(2, '0'); }).join('');
    });
  }
  var started = false;
  function unlock() { $('#gate').hidden = true; $('#app').hidden = false; if (!started) { started = true; route(); } }
  $('#gateForm').addEventListener('submit', function (e) {
    e.preventDefault();
    sha256($('#gatePw').value).then(function (h) {
      if (h === CFG.passwordHash) { try { sessionStorage.setItem('gm-auth', '1'); } catch (x) {} unlock(); }
      else { $('#gateErr').textContent = '비밀번호가 맞지 않습니다.'; $('#gatePw').select(); }
    });
  });

  // ---------- router ----------
  var views = {};
  function show(name) {
    if (!views[name]) name = 'monitor';
    $$('.nav button').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-view') === name); });
    $$('.view').forEach(function (v) { v.classList.toggle('active', v.id === 'view-' + name); });
    if (location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
    views[name].show();
  }
  function route() { show((location.hash || '#monitor').slice(1)); }
  $$('.nav button').forEach(function (b) { b.addEventListener('click', function () { show(b.getAttribute('data-view')); window.scrollTo(0, 0); }); });
  window.addEventListener('hashchange', function () { if (started) route(); });

  // =====================================================================
  // 1. 실시간 모니터링
  // =====================================================================
  views.monitor = (function () {
    var data = null, loaded = false;
    function load() {
      return Promise.allSettled([getJSON('data/server_status.json'), getJSON(CFG.upstream + 'data/server_status.json')]).then(function (res) {
        var ok = res.filter(function (r) { return r.status === 'fulfilled' && r.value && Array.isArray(r.value.servers); }).map(function (r) { return r.value; });
        if (!ok.length) throw new Error('status');
        ok.sort(function (a, b) { return (Date.parse(b.last_updated) || 0) - (Date.parse(a.last_updated) || 0); });
        return ok[0];
      });
    }
    function tempClass(t) { return t >= 80 ? 'hot' : t >= 70 ? 'warm' : ''; }
    function gpuTile(g) {
      var used = (g.memory_used_mb || 0) / 1024, total = (g.memory_total_mb || 0) / 1024, memP = total ? 100 * used / total : 0;
      var occupied = (g.memory_used_mb || 0) > CFG.occupiedMb;
      var state = occupied ? (g.utilization >= 50 ? 'busy' : 'active') : 'idle';
      var badge = occupied ? (state === 'busy' ? '<span class="badge brand">연산 중</span>' : '<span class="badge ok">사용 중</span>') : '<span class="badge">비어 있음</span>';
      return '<div class="gpu ' + state + '"><div class="top"><b>GPU ' + esc(g.index) + '</b>' + badge + '</div>' +
        '<div class="big num">' + esc(g.utilization) + '<small class="muted" style="font-size:13px;font-weight:500">%</small></div>' +
        '<div class="meter util"><i style="width:' + clamp(+g.utilization || 0, 0, 100) + '%"></i></div>' +
        '<div class="row"><span>메모리 ' + used.toFixed(1) + ' / ' + total.toFixed(0) + ' GB</span><span class="temp ' + tempClass(g.temperature) + '">' + esc(g.temperature) + '°C</span></div>' +
        '<div class="meter occ"><i style="width:' + clamp(memP, 0, 100) + '%"></i></div></div>';
    }
    function line(label, value, p, cls) {
      return '<div class="line"><div class="row"><span>' + label + '</span><span class="num">' + value + '</span></div><div class="meter ' + cls + '"><i style="width:' + clamp(p || 0, 0, 100) + '%"></i></div></div>';
    }
    function cpuCard(s) {
      var on = s.status === 'online';
      var h = '<div class="card cpu-card"><div class="server-head"><span class="dot ' + (on ? 'ok' : 'bad') + '"></span><h2>' + esc(s.name) + '</h2><span class="badge">CPU</span>' +
        (on ? '' : '<span class="badge bad">응답 없음</span>') + '</div>';
      if (!on) return h + '<div class="empty small">마지막 수집 때 서버가 응답하지 않았습니다.</div></div>';
      var c = s.cpu || {}, m = s.memory || {}, d = s.disk || {};
      h += line('CPU (' + esc(c.cores || '?') + '코어, 부하 ' + esc(c.load_avg) + ')', pct(+c.usage_percent), +c.usage_percent, 'cpu');
      h += line('메모리', ((m.used_mb || 0) / 1024).toFixed(0) + ' / ' + ((m.total_mb || 0) / 1024).toFixed(0) + ' GB', +m.percent, 'mem');
      h += line('디스크', esc(d.used || '?') + ' / ' + esc(d.total || '?'), +d.percent, 'occ');
      h += '<div class="muted small" style="margin-top:10px">접속 사용자 ' + ((s.users || []).length) + '명</div>';
      return h + '</div>';
    }
    function render() {
      var t = Date.parse(data.last_updated), stale = Date.now() - t > CFG.staleMs;
      $('#monSub').textContent = '마지막 수집 ' + kstText(t) + ' (KST) · ' + ago(t);
      $('#sideMeta').textContent = '서버 상태 ' + ago(t) + ' 수집';
      $('#monNotice').innerHTML = stale ? notice('<b>수집이 멈춰 있습니다.</b> 서버 상태가 ' + ago(t) + ' 마지막으로 수집되었습니다. 아래 값은 그때 기준이며, 연구실 수집 PC의 수집 프로그램(run_collector.sh)을 다시 켜면 최신으로 바뀝니다.') : '';
      var servers = data.servers || [], gs = servers.filter(function (s) { return s.name === CFG.gpuServer; })[0];
      var online = servers.filter(function (s) { return s.status === 'online'; }).length;
      var gpus = gs && gs.status === 'online' ? (gs.gpus || []) : [];
      var occ = gpus.filter(function (g) { return (g.memory_used_mb || 0) > CFG.occupiedMb; }).length;
      var avgU = mean(gpus.map(function (g) { return +g.utilization || 0; }));
      var maxT = gpus.length ? Math.max.apply(null, gpus.map(function (g) { return +g.temperature || 0; })) : null;
      $('#monKpis').innerHTML =
        '<div class="kpi"><div class="k">응답한 서버</div><div class="v num">' + online + '<small>/ ' + servers.length + '</small></div><div class="s">GPU 1대 · CPU ' + (servers.length - 1) + '대</div></div>' +
        '<div class="kpi"><div class="k">사용 중인 GPU</div><div class="v num">' + occ + '<small>/ ' + (gpus.length || (gs && gs.gpu_count) || 0) + '</small></div><div class="s">메모리 1GB 넘게 쓰는 GPU</div></div>' +
        '<div class="kpi"><div class="k">평균 GPU 사용률</div><div class="v num" style="color:var(--util)">' + pct(avgU, 0) + '</div><div class="s">' + esc(CFG.gpuServer) + ' 서버 전체</div></div>' +
        '<div class="kpi"><div class="k">최고 GPU 온도</div><div class="v num"><span class="temp ' + tempClass(maxT) + '">' + (maxT == null ? '–' : maxT + '°C') + '</span></div><div class="s">80°C 넘으면 빨간색</div></div>';
      var h = '';
      if (gs) {
        var on = gs.status === 'online', c = gs.cpu || {}, m = gs.memory || {};
        h += '<div class="card"><div class="server-head"><span class="dot ' + (on ? 'ok' : 'bad') + '"></span><h2>' + esc(gs.name) + '</h2><span class="badge brand">GPU</span>' +
          (on ? '' : '<span class="badge bad">응답 없음</span>') + '</div>';
        if (on) {
          h += '<div class="server-meta"><span>' + esc(gpus[0] ? gpus[0].name : '') + ' × ' + gpus.length + '</span><span>CPU ' + pct(+c.usage_percent) + ' (' + esc(c.cores) + '코어)</span>' +
            '<span>메모리 ' + ((m.used_mb || 0) / 1024).toFixed(0) + ' / ' + ((m.total_mb || 0) / 1024).toFixed(0) + ' GB</span><span>디스크 ' + esc((gs.disk || {}).percent) + '%</span></div>';
          h += '<div class="gpu-grid">' + gpus.map(gpuTile).join('') + '</div>';
          var procs = gs.gpu_processes || [], users = gs.users || [];
          h += '<div class="grid two" style="margin-top:16px"><div><div class="muted small" style="margin-bottom:6px">GPU 프로세스 ' + procs.length + '개</div>' +
            (procs.length ? '<table class="table"><thead><tr><th>PID</th><th>프로세스</th><th class="r">메모리</th></tr></thead><tbody>' +
              procs.slice(0, 12).map(function (p) { return '<tr><td class="num">' + esc(p.pid) + '</td><td>' + esc(String(p.name || '').split('/').pop()) + '</td><td class="r num">' + ((p.memory_mb || 0) / 1024).toFixed(1) + ' GB</td></tr>'; }).join('') +
              '</tbody></table>' : '<div class="empty small">실행 중인 GPU 프로세스가 없습니다.</div>') + '</div>' +
            '<div><div class="muted small" style="margin-bottom:6px">접속 사용자 ' + users.length + '명</div><div class="users">' +
            users.map(function (u) { return '<span class="badge">' + esc(u) + '</span>'; }).join('') + '</div></div></div>';
        } else h += '<div class="empty">마지막 수집 때 GPU 서버가 응답하지 않았습니다.</div>';
        h += '</div>';
      }
      var cpus = servers.filter(function (s) { return s.name !== CFG.gpuServer; });
      if (cpus.length) h += '<div class="grid two" style="margin-top:16px">' + cpus.map(cpuCard).join('') + '</div>';
      $('#monBody').innerHTML = h;
    }
    function refresh() {
      return load().then(function (d) { data = d; render(); }).catch(function () {
        $('#monBody').innerHTML = '<div class="card empty">서버 상태를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.</div>';
      });
    }
    $('#monRefresh').addEventListener('click', refresh);
    return { show: function () { if (!loaded) { loaded = true; refresh(); setInterval(refresh, CFG.refreshMs); } } };
  })();

  // =====================================================================
  // 2. 사용률 통계 (일간 / 주간 / 월간)
  // =====================================================================
  views.usage = (function () {
    var U = null, byHour = new Map(), loading = false;
    var period = 'day', anchor = 0, minDay = 0, maxDay = 0, lastDay = 0;

    function hourVal(t) { var r = byHour.get(t); return r && r[2] && r[3].length ? { u: mean(r[3]), o: mean(r[4]) } : null; }
    function range() {
      var p = ymd(anchor);
      if (period === 'day') return { s: anchor, n: 1, label: p[0] + '년 ' + p[1] + '월 ' + p[2] + '일 (' + WD[p[3]] + ')' };
      if (period === 'week') { var s = anchor - ((p[3] + 6) % 7), a = ymd(s), b = ymd(s + 6);
        return { s: s, n: 7, label: a[0] + '. ' + a[1] + '. ' + a[2] + '. ~ ' + b[1] + '. ' + b[2] + '.' }; }
      var f = Math.round(Date.UTC(p[0], p[1] - 1, 1) / 1000 / DAY), nx = Math.round(Date.UTC(p[0], p[1], 1) / 1000 / DAY);
      return { s: f, n: nx - f, label: p[0] + '년 ' + p[1] + '월' };
    }
    function buckets(R) {
      var out = [], h, i;
      if (period === 'day') {
        for (h = 0; h < 24; h++) out.push({ v: hourVal(dayStart(R.s) + h * 3600), x: String(h), full: R.label.replace(/ \(.\)$/, '') + ' ' + h + '시' });
        return out;
      }
      for (i = 0; i < R.n; i++) {
        var d = R.s + i, p = ymd(d), us = [], os = [];
        for (h = 0; h < 24; h++) { var v = hourVal(dayStart(d) + h * 3600); if (v) { us.push(v.u); os.push(v.o); } }
        out.push({ v: us.length ? { u: mean(us), o: mean(os), cov: us.length / 24 } : null,
          x: period === 'week' ? p[1] + '/' + p[2] + ' ' + WD[p[3]] : String(p[2]), full: p[1] + '월 ' + p[2] + '일 (' + WD[p[3]] + ')' });
      }
      return out;
    }
    function chart(b) {
      var W = 1000, H = 250, L = 40, R = 6, T = 10, B = 28, ph = H - T - B, n = b.length, cw = (W - L - R) / n;
      var bw = Math.max(3, Math.min(15, cw * 0.34)), s = '<svg viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">';
      [0, 25, 50, 75, 100].forEach(function (g) { var y = T + ph * (1 - g / 100);
        s += '<line class="c-grid" x1="' + L + '" x2="' + (W - R) + '" y1="' + y + '" y2="' + y + '"/><text class="c-axis" x="' + (L - 6) + '" y="' + (y + 4) + '" font-size="11" text-anchor="end">' + g + '%</text>'; });
      b.forEach(function (k, i) {
        var x = L + i * cw + cw / 2;
        if (!k.v) s += '<g><title>' + k.full + ' · 데이터 없음</title><rect class="c-none" x="' + (x - bw - 1) + '" y="' + (T + ph - 3) + '" width="' + (2 * bw + 2) + '" height="3" rx="1"/></g>';
        else { var hu = ph * k.v.u / 100, ho = ph * k.v.o / 100;
          s += '<g><title>' + k.full + ' · 사용률 ' + pct(k.v.u) + ' · 점유율 ' + pct(k.v.o) + (k.v.cov != null ? ' · 기록된 시간 ' + Math.round(k.v.cov * 24) + '/24' : '') + '</title>' +
            '<rect class="c-util" x="' + (x - bw - 1) + '" y="' + (T + ph - hu) + '" width="' + bw + '" height="' + Math.max(hu, .6) + '" rx="2"/>' +
            '<rect class="c-occ" x="' + (x + 1) + '" y="' + (T + ph - ho) + '" width="' + bw + '" height="' + Math.max(ho, .6) + '" rx="2"/></g>'; }
        s += '<text class="c-axis" x="' + x + '" y="' + (H - B + 17) + '" font-size="' + (n > 24 ? 10 : 11) + '" text-anchor="middle">' + k.x + '</text>';
      });
      return s + '</svg>';
    }
    function barRow(label, a, b, text) {
      return '<div class="bar-row"><span>' + label + '</span><div class="meters"><div class="meter util"><i style="width:' + clamp(a || 0, 0, 100) + '%"></i></div>' +
        (b === undefined ? '' : '<div class="meter occ"><i style="width:' + clamp(b || 0, 0, 100) + '%"></i></div>') + '</div><span class="val num">' + text + '</span></div>';
    }
    function render() {
      var R = range(), b = buckets(R), n = U.gpu_count, cn = U.cpu_servers.length, i, j, h;
      $('#usRange').textContent = R.label;
      $('#usPrev').disabled = R.s <= minDay;
      $('#usNext').disabled = R.s + R.n - 1 >= maxDay;
      $$('#usPeriod button').forEach(function (x) { x.classList.toggle('active', x.getAttribute('data-p') === period); });
      var us = [], os = [], g = [], cpu = [], total = 0, limit = Math.max(Date.now() / 1000, Date.parse(U.last_sample) / 1000);
      for (i = 0; i < n; i++) g.push({ u: [], o: [] });
      for (j = 0; j < cn; j++) cpu.push([]);
      for (h = 0; h < R.n * 24; h++) {
        var t = dayStart(R.s) + h * 3600, r = byHour.get(t);
        if (t <= limit) total++;
        if (!r) continue;
        if (r[2] && r[3].length) { us.push(mean(r[3])); os.push(mean(r[4])); for (i = 0; i < n && i < r[3].length; i++) { g[i].u.push(r[3][i]); g[i].o.push(r[4][i]); } }
        for (j = 0; j < cn; j++) if (r[5][j] != null) cpu[j].push(r[5][j]);
      }
      var peak = null;
      b.forEach(function (k) { if (k.v && (!peak || k.v.u > peak.v.u)) peak = k; });
      $('#usKpis').innerHTML =
        '<div class="kpi"><div class="k">평균 GPU 사용률</div><div class="v num" style="color:var(--util)">' + pct(mean(us)) + '</div><div class="s">GPU 연산량 평균</div></div>' +
        '<div class="kpi"><div class="k">평균 GPU 점유율</div><div class="v num" style="color:var(--occ)">' + pct(mean(os)) + '</div><div class="s">누군가 GPU를 쓰고 있던 시간</div></div>' +
        '<div class="kpi"><div class="k">가장 바빴던 ' + (period === 'day' ? '시간' : '날') + '</div><div class="v num" style="font-size:20px;margin-top:6px">' +
          (peak ? (period === 'day' ? peak.x + '시' : peak.full) : '–') + '</div><div class="s">' + (peak ? '사용률 ' + pct(peak.v.u) : '데이터 없음') + '</div></div>' +
        '<div class="kpi"><div class="k">기록된 시간</div><div class="v num" style="font-size:20px;margin-top:6px">' + (total ? Math.round(100 * us.length / total) + '%' : '–') +
          '</div><div class="s">' + us.length + ' / ' + total + '시간 (서버 응답 기준)</div></div>';
      $('#usChartTitle').textContent = period === 'day' ? '시간대별 GPU 사용률' : '일별 GPU 사용률';
      $('#usChart').innerHTML = chart(b);
      var gh = '';
      for (i = 0; i < n; i++) { var gu = mean(g[i].u), go = mean(g[i].o); gh += barRow('GPU ' + i, gu, go, pct(gu) + ' / ' + pct(go)); }
      $('#usGpu').innerHTML = us.length ? gh : '<div class="empty">이 기간에는 GPU 기록이 없습니다.</div>';
      var ch = '';
      for (j = 0; j < cn; j++) { var cv = mean(cpu[j]); ch += barRow(esc(U.cpu_servers[j]), cv, undefined, cpu[j].length ? pct(cv) : '기록 없음'); }
      $('#usCpu').innerHTML = ch.replace(/meter util/g, 'meter cpu');
    }
    function renderMonthly() {
      var months = new Map(), last = Date.parse(U.last_sample) / 1000, first = Date.parse(U.first_sample) / 1000;
      U.hours.forEach(function (r) {
        var d = dayIdx(r[0]), p = ymd(d), k = p[0] * 100 + p[1], m = months.get(k) || { u: [], o: [], d: d };
        if (r[2] && r[3].length) { m.u.push(mean(r[3])); m.o.push(mean(r[4])); }
        months.set(k, m);
      });
      var rows = Array.from(months.keys()).sort(function (a, b) { return b - a; }).map(function (k) {
        var m = months.get(k), y = Math.floor(k / 100), mo = k % 100;
        var s0 = Math.max(dayStart(Math.round(Date.UTC(y, mo - 1, 1) / 1000 / DAY)), first), s1 = Math.min(dayStart(Math.round(Date.UTC(y, mo, 1) / 1000 / DAY)), Math.max(last, Date.now() / 1000));
        var hrs = Math.max(1, (s1 - s0) / 3600);
        return '<tr class="click" data-d="' + m.d + '"><td>' + y + '년 ' + mo + '월</td><td class="r num">' + pct(mean(m.u)) + '</td><td class="r num">' + pct(mean(m.o)) +
          '</td><td class="r num">' + Math.min(100, Math.round(100 * m.u.length / hrs)) + '%</td></tr>';
      }).join('');
      $('#usMonthly').innerHTML = '<table class="table"><thead><tr><th>월</th><th class="r">평균 사용률</th><th class="r">평균 점유율</th><th class="r">기록된 시간</th></tr></thead><tbody>' + rows + '</tbody></table>';
      $$('#usMonthly tr.click').forEach(function (tr) {
        tr.addEventListener('click', function () { anchor = +tr.getAttribute('data-d'); period = 'month'; render(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
      });
    }
    function step(dir) {
      if (period === 'day') anchor += dir; else if (period === 'week') anchor += 7 * dir;
      else { var p = ymd(anchor); anchor = Math.round(Date.UTC(p[0], p[1] - 1 + dir, 1) / 1000 / DAY); }
      anchor = clamp(anchor, minDay, maxDay); render();
    }
    function init() {
      byHour = new Map(U.hours.map(function (r) { return [r[0], r]; }));
      var lastMs = Date.parse(U.last_sample);
      lastDay = dayIdx(lastMs / 1000); minDay = dayIdx(Date.parse(U.first_sample) / 1000); maxDay = Math.max(lastDay, todayIdx()); anchor = lastDay;
      $('#usNotice').innerHTML = Date.now() - lastMs > 3 * 3600 * 1000 ? notice('<b>' + kstText(lastMs) + ' 이후 기록이 없습니다.</b> 서버 상태 수집이 멈춘 뒤로는 통계에 반영되지 않습니다. 수집이 다시 시작되면 1시간 안에 자동으로 반영됩니다. 처음에는 마지막 기록이 있는 날을 보여 줍니다.') : '';
      $('#usFoot').innerHTML = '· <b>GPU 사용률</b>: nvidia-smi가 보고한 GPU 연산 사용률(utilization)의 평균<br>· <b>GPU 점유율</b>: GPU 메모리를 ' +
        Math.round(U.occupied_mem_mb / 1024) + 'GB 넘게 쓰고 있던 시간의 비율. 연산이 잠깐 쉬어도 GPU를 잡고 있으면 포함됩니다<br>' +
        '· 15분마다 기록한 값을 시간 단위로 평균한 뒤, 하루·주·달은 시간별 값을 같은 비중으로 평균했습니다. 서버가 응답하지 않은 시간은 빠집니다<br>' +
        '· 기록 기간 ' + kstText(Date.parse(U.first_sample)) + ' ~ ' + kstText(lastMs) + ' (KST), 기록 ' + U.sample_count.toLocaleString() + '회';
      renderMonthly(); render();
    }
    $$('#usPeriod button').forEach(function (x) { x.addEventListener('click', function () { period = x.getAttribute('data-p'); if (U) render(); }); });
    $('#usPrev').addEventListener('click', function () { if (U) step(-1); });
    $('#usNext').addEventListener('click', function () { if (U) step(1); });
    $('#usLatest').addEventListener('click', function () { if (U) { anchor = lastDay; render(); } });
    return { show: function () {
      if (U || loading) return;
      loading = true;
      getJSON('data/usage_hourly.json').then(function (d) { U = d; init(); })
        .catch(function () { loading = false; $('#usChart').innerHTML = '<div class="empty">사용률 데이터를 불러오지 못했습니다.</div>'; });
    } };
  })();

  // =====================================================================
  // 3. GPU 예약 (연구실 공용 예약 시트)
  // =====================================================================
  views.reserve = (function () {
    var events = [], loaded = false, sel = todayIdx();
    var COLORS = ['#2f6feb', '#0fa89a', '#e0752d', '#8b5cf6', '#d6336c', '#0284c7', '#65a30d', '#b45309'];
    function color(name) { var h = 0; for (var i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0; return COLORS[h % COLORS.length]; }
    var fmtD = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });
    var fmtT = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false });
    function normDate(v) {
      var s = String(v || '');
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
      var t = new Date(s); return isNaN(t) ? s : fmtD.format(t);
    }
    function normTime(v) {
      var s = String(v || ''), m = /^(\d{1,2}):(\d{2})/.exec(s);
      if (m && s.length <= 8) return pad(+m[1]) + ':' + m[2];
      var t = new Date(s); return isNaN(t) ? s : fmtT.format(t).replace(/^24:/, '00:');
    }
    function mins(hm) { var m = /^(\d{2}):(\d{2})$/.exec(hm || ''); return m ? +m[1] * 60 + +m[2] : null; }
    function normalize(list) {
      return (Array.isArray(list) ? list : []).map(function (ev) {
        var e = Object.assign({}, ev);
        if (!e.timestamp && e[''] !== undefined) e.timestamp = e[''];
        e.date = normDate(e.date); e.start_time = normTime(e.start_time); e.end_time = normTime(e.end_time);
        if (typeof e.gpus === 'string') e.gpus = e.gpus.split(',').map(function (x) { return parseInt(x, 10); }).filter(function (x) { return !isNaN(x); });
        if (typeof e.gpus === 'number') e.gpus = [e.gpus];
        if (!Array.isArray(e.gpus)) e.gpus = [];
        e.user = String(e.user || ''); e.server = String(e.server || ''); e.note = String(e.note || '');
        return e;
      }).filter(function (e) { return /^\d{4}-\d{2}-\d{2}$/.test(e.date); });
    }
    function load() {
      $('#resStatus').textContent = '예약 불러오는 중…';
      return getJSON(CFG.scheduleApi).then(function (d) { events = normalize(d); $('#resStatus').textContent = '예약 ' + events.length + '건 · ' + kstText(Date.now()) + ' 기준'; })
        .catch(function () { $('#resStatus').textContent = '예약 시트에 연결하지 못했습니다'; events = events || []; });
    }
    function rows() {
      var r = [];
      for (var i = 0; i < 8; i++) r.push({ key: CFG.gpuServer + ':' + i, label: CFG.gpuServer + ' · GPU ' + i });
      CFG.cpuServers.forEach(function (c) { r.push({ key: c, label: c }); });
      return r;
    }
    function evRows(e) {
      if (e.server === CFG.gpuServer) return (e.gpus.length ? e.gpus : [0, 1, 2, 3, 4, 5, 6, 7]).map(function (g) { return CFG.gpuServer + ':' + g; });
      return [e.server];
    }
    function evText(e) {
      return e.start_time + '–' + e.end_time + ' · ' + e.server + (e.server === CFG.gpuServer ? ' GPU ' + (e.gpus.length ? e.gpus.join(',') : '전체') : '');
    }
    function renderTimeline() {
      var ds = dayStr(sel), p = ymd(sel), list = events.filter(function (e) { return e.date === ds; });
      $('#resTlTitle').textContent = p[1] + '월 ' + p[2] + '일 (' + WD[p[3]] + ') 예약 현황';
      $('#resDate').value = ds;
      var extra = {};
      list.forEach(function (e) { if (e.server !== CFG.gpuServer && CFG.cpuServers.indexOf(e.server) < 0) extra[e.server] = 1; });
      var rs = rows().concat(Object.keys(extra).map(function (k) { return { key: k, label: k }; }));
      var h = '<div class="tl"><div class="tl-head"><span></span><div class="hours">';
      for (var i = 0; i < 24; i += 3) h += '<span style="left:' + (i / 24 * 100) + '%">' + i + '시</span>';
      h += '<span style="right:0;transform:none">24시</span>';
      h += '</div></div>';
      var nowLine = '';
      if (sel === todayIdx()) { var s = (Date.now() / 1000 + KST) % DAY; nowLine = '<div class="tl-now" style="left:' + (s / DAY * 100) + '%" title="지금"></div>'; }
      rs.forEach(function (row) {
        h += '<div class="tl-row"><div class="lab">' + esc(row.label) + '</div><div class="track">' + nowLine;
        list.forEach(function (e) {
          if (evRows(e).indexOf(row.key) < 0) return;
          var a = mins(e.start_time), b = mins(e.end_time); if (a == null) return; if (b == null || b <= a) b = 1440;
          h += '<div class="tl-bar" style="left:' + (a / 1440 * 100) + '%;width:' + ((b - a) / 1440 * 100) + '%;background:' + color(e.user) + '" title="' +
            esc(e.user + ' · ' + evText(e) + (e.note ? ' · ' + e.note : '')) + '">' + esc(e.user) + '</div>';
        });
        h += '</div></div>';
      });
      $('#resTimeline').innerHTML = h + '</div>';
    }
    function item(e, idx, withDate) {
      var p = ymd(strDay(e.date));
      return '<div class="item"><div><div class="t">' + esc(e.user) + ' <span class="muted small" style="font-weight:400">' + (withDate ? p[1] + '/' + p[2] + '(' + WD[p[3]] + ') ' : '') + esc(evText(e)) + '</span></div>' +
        (e.note ? '<div class="muted small">' + esc(e.note) + '</div>' : '') + '</div><div><button class="btn danger" data-del="' + idx + '" type="button">취소</button></div></div>';
    }
    function renderLists() {
      var ds = dayStr(sel);
      var day = events.map(function (e, i) { return [e, i]; }).filter(function (x) { return x[0].date === ds; }).sort(function (a, b) { return a[0].start_time < b[0].start_time ? -1 : 1; });
      $('#resDay').innerHTML = day.length ? day.map(function (x) { return item(x[0], x[1], false); }).join('') : '<div class="empty">예약이 없습니다.</div>';
      var t0 = todayIdx(), up = events.map(function (e, i) { return [e, i]; }).filter(function (x) { var d = strDay(x[0].date); return d >= t0 && d < t0 + 7; })
        .sort(function (a, b) { return a[0].date === b[0].date ? (a[0].start_time < b[0].start_time ? -1 : 1) : (a[0].date < b[0].date ? -1 : 1); });
      $('#resUpcoming').innerHTML = up.length ? up.map(function (x) { return item(x[0], x[1], true); }).join('') : '<div class="empty">앞으로 7일 동안 예약이 없습니다.</div>';
      $$('#view-reserve [data-del]').forEach(function (b) { b.addEventListener('click', function () { del(+b.getAttribute('data-del'), b); }); });
    }
    function render() { renderTimeline(); renderLists(); }
    function post(payload) {
      return fetch(CFG.scheduleApi, { method: 'POST', body: JSON.stringify(payload) }).then(function (r) { return r.json(); });
    }
    function del(i, btn) {
      var e = events[i]; if (!e) return;
      if (btn.getAttribute('data-armed') !== '1') { btn.setAttribute('data-armed', '1'); btn.textContent = '정말 취소?'; setTimeout(function () { if (btn.isConnected) { btn.removeAttribute('data-armed'); btn.textContent = '취소'; } }, 4000); return; }
      btn.disabled = true; btn.textContent = '취소 중…';
      post({ action: 'delete', date: e.date, user: e.user, server: e.server, timestamp: e.timestamp || '' })
        .then(function (r) { if (!r || r.status !== 'ok') throw new Error((r && r.message) || ''); return load(); })
        .then(render)
        .catch(function (err) { btn.disabled = false; btn.textContent = '취소 실패'; btn.title = String(err.message || err); });
    }
    // ----- form -----
    function fillForm() {
      $('#fServer').innerHTML = [CFG.gpuServer].concat(CFG.cpuServers).map(function (s) { return '<option>' + esc(s) + '</option>'; }).join('');
      var g = ''; for (var i = 0; i < 8; i++) g += '<label><input type="checkbox" value="' + i + '"> GPU ' + i + '</label>';
      $('#fGpus').innerHTML = g;
      try { $('#fUser').value = localStorage.getItem('gm-user') || ''; } catch (e) {}
    }
    function conflicts(p) {
      var a = mins(p.start_time), b = mins(p.end_time);
      return events.filter(function (e) {
        if (e.date !== p.date || e.server !== p.server) return false;
        var x = mins(e.start_time), y = mins(e.end_time); if (y == null || y <= x) y = 1440;
        if (!(a < y && x < b)) return false;
        if (p.server !== CFG.gpuServer) return true;
        var mine = p.gpus.length ? p.gpus : [0, 1, 2, 3, 4, 5, 6, 7], theirs = e.gpus.length ? e.gpus : [0, 1, 2, 3, 4, 5, 6, 7];
        return mine.some(function (g) { return theirs.indexOf(g) >= 0; });
      });
    }
    var confirmArmed = false;
    $('#fServer').addEventListener('change', function () { $('#fGpuWrap').hidden = $('#fServer').value !== CFG.gpuServer; });
    $('#resNewBtn').addEventListener('click', function () { $('#resFormCard').hidden = false; $('#fDate').value = dayStr(sel); $('#fMsg').textContent = ''; $('#fUser').focus(); });
    $('#resFormClose').addEventListener('click', function () { $('#resFormCard').hidden = true; });
    $('#resForm').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var msg = $('#fMsg');
      var p = { action: 'add', date: $('#fDate').value, user: $('#fUser').value.trim(), server: $('#fServer').value,
        start_time: $('#fStart').value, end_time: $('#fEnd').value, timezone: 'Asia/Seoul', note: $('#fNote').value.trim() };
      p.gpus = p.server === CFG.gpuServer ? $$('#fGpus input:checked').map(function (x) { return +x.value; }) : [];
      if (!p.user) { msg.className = 'form-msg bad'; msg.textContent = '이름을 적어 주세요.'; return; }
      if (mins(p.end_time) <= mins(p.start_time)) { msg.className = 'form-msg bad'; msg.textContent = '종료 시간이 시작 시간보다 늦어야 합니다.'; return; }
      if (p.server === CFG.gpuServer && !p.gpus.length) { msg.className = 'form-msg bad'; msg.textContent = '쓸 GPU를 하나 이상 골라 주세요.'; return; }
      var c = conflicts(p);
      if (c.length && !confirmArmed) {
        confirmArmed = true;
        msg.className = 'form-msg bad';
        msg.innerHTML = '겹치는 예약이 있습니다: ' + c.map(function (e) { return esc(e.user + ' ' + evText(e)); }).join(', ') + '. 그래도 등록하려면 한 번 더 누르세요.';
        return;
      }
      confirmArmed = false;
      $('#fSubmit').disabled = true; msg.className = 'form-msg'; msg.textContent = '등록 중…';
      try { localStorage.setItem('gm-user', p.user); } catch (e) {}
      var payload = Object.assign({}, p, { gpus: p.gpus.join(',') });
      if (!payload.gpus) delete payload.gpus;
      post(payload).then(function (r) {
        if (!r || r.status !== 'ok') throw new Error((r && r.message) || '');
        msg.className = 'form-msg ok'; msg.textContent = '예약했습니다.';
        sel = strDay(p.date); return load();
      }).then(render).catch(function (err) { msg.className = 'form-msg bad'; msg.textContent = '등록하지 못했습니다. ' + (err.message || ''); })
        .then(function () { $('#fSubmit').disabled = false; });
    });
    ['#fDate', '#fStart', '#fEnd', '#fServer'].forEach(function (s) { $(s).addEventListener('change', function () { confirmArmed = false; }); });
    $('#resPrev').addEventListener('click', function () { sel--; render(); });
    $('#resNext').addEventListener('click', function () { sel++; render(); });
    $('#resToday').addEventListener('click', function () { sel = todayIdx(); render(); });
    $('#resDate').addEventListener('change', function () { var d = strDay($('#resDate').value); if (d != null) { sel = d; render(); } });
    fillForm();
    return { show: function () { if (!loaded) { loaded = true; render(); load().then(render); } } };
  })();

  // =====================================================================
  // 4. 학회·저널
  // =====================================================================
  views.venues = (function () {
    var D = null, loaded = false, tab = 'deadlines', filter = 'all';
    var TYPES = [['all', '전체'], ['cv', 'Vision'], ['ml', 'ML'], ['gfx', 'Graphics'], ['d3', '3D'], ['mm', '영상·멀티미디어']];
    function dday(dateStr) {
      var d = strDay(dateStr); if (d == null) return null; return d - todayIdx();
    }
    function ddayBox(n) {
      if (n == null) return '<div class="dday past">–</div>';
      if (n < 0) return '<div class="dday past">마감</div>';
      return '<div class="dday ' + (n <= 14 ? 'soon' : n <= 45 ? 'near' : '') + '">' + (n === 0 ? 'D-Day' : 'D-' + n) + '</div>';
    }
    function shortDate(s) { var d = strDay(s); if (d == null) return esc(s || '–'); var p = ymd(d); return p[0] + '. ' + p[1] + '. ' + p[2] + '.'; }
    function venueInfo(name) {
      var v = ((D.venues || {}).venues || []).filter(function (x) { return String(x.name).toLowerCase() === String(name).toLowerCase(); });
      return v[0] || null;
    }
    function chips(list) {
      $('#vnChips').innerHTML = list.map(function (t) { return '<button class="chip' + (t[0] === filter ? ' active' : '') + '" data-f="' + t[0] + '" type="button">' + t[1] + '</button>'; }).join('');
      $$('#vnChips .chip').forEach(function (c) { c.addEventListener('click', function () { filter = c.getAttribute('data-f'); render(); }); });
    }
    function q() { return $('#vnSearch').value.trim().toLowerCase(); }
    function renderDeadlines() {
      chips(TYPES);
      var past = $('#vnPast').checked, qs = q();
      var list = (D.conferences || []).filter(function (c) {
        if (filter !== 'all' && c.type !== filter) return false;
        if (qs && String(c.venue).toLowerCase().indexOf(qs) < 0) return false;
        var n = dday(c.ddl); return past || n == null || n >= 0;
      });
      list.sort(function (a, b) { var x = dday(a.ddl), y = dday(b.ddl); if (x == null) x = 99999; if (y == null) y = 99999; if (x < 0 && y >= 0) return 1; if (y < 0 && x >= 0) return -1; return x < 0 ? y - x : x - y; });
      if (!list.length) return '<div class="empty">조건에 맞는 학회가 없습니다.</div>';
      return list.map(function (c) {
        var v = venueInfo(c.venue), link = safeUrl(c.link) || (v && safeUrl(v.home));
        var tags = (v && v.ccf ? '<span class="badge">CCF ' + esc(v.ccf) + '</span>' : '') + (v && v.core ? '<span class="badge">CORE ' + esc(v.core) + '</span>' : '') +
          (c.cfd === 'confirmed' ? '<span class="badge ok">일정 확정</span>' : '<span class="badge warn">예상 일정</span>');
        var name = esc(c.venue) + ' ' + esc(c.year);
        return '<div class="dl">' + ddayBox(dday(c.ddl)) + '<div><div class="name">' + (link ? '<a href="' + esc(link) + '" target="_blank" rel="noopener">' + name + '</a>' : name) + '</div>' +
          '<div class="sub">본문 마감 ' + shortDate(c.ddl) + (c.abs && c.abs !== '—' ? ' · 초록 ' + shortDate(c.abs) : '') + ' · 학회 ' + esc(c.conf || '–') + (c.loc ? ' · ' + esc(c.loc) : '') + '</div>' +
          (c.topics ? '<div class="sub">' + esc(c.topics) + '</div>' : '') + '</div><div class="tags">' + tags + '</div></div>';
      }).join('');
    }
    function renderSpecial() {
      $('#vnChips').innerHTML = '';
      var past = $('#vnPast').checked, qs = q();
      var list = ((D.special || {}).items || []).filter(function (s) {
        if (qs && (String(s.journal) + ' ' + String(s.title)).toLowerCase().indexOf(qs) < 0) return false;
        var n = dday(s.ddl); return past || n == null || n >= 0;
      }).sort(function (a, b) { return String(a.ddl).localeCompare(String(b.ddl)); });
      if (!list.length) return '<div class="empty">조건에 맞는 스페셜 이슈가 없습니다.</div>';
      return list.map(function (s) {
        var u = safeUrl(s.url);
        return '<div class="dl">' + ddayBox(dday(s.ddl)) + '<div><div class="name">' + esc(s.journal) + ' · ' + (u ? '<a href="' + esc(u) + '" target="_blank" rel="noopener">' + esc(s.title) + '</a>' : esc(s.title)) + '</div>' +
          '<div class="sub">마감 ' + shortDate(s.ddl) + (s.pub ? ' · 출판 예정 ' + shortDate(s.pub) : '') + '</div>' + (s.note ? '<div class="sub">' + esc(s.note) + '</div>' : '') + '</div>' +
          '<div class="tags">' + (s.relevant ? '<span class="badge brand">연구 관련</span>' : '') + '</div></div>';
      }).join('');
    }
    function renderJournals() {
      var topics = ((D.venues || {}).topics || []).map(function (t) { return [t.key, t.label]; });
      chips([['all', '전체']].concat(topics));
      var qs = q();
      var list = ((D.journals || {}).journals || []).filter(function (j) {
        if (filter !== 'all' && (j.topics || []).indexOf(filter) < 0) return false;
        return !qs || (String(j.ab) + ' ' + String(j.full)).toLowerCase().indexOf(qs) >= 0;
      }).sort(function (a, b) { return (parseFloat(b.jif) || 0) - (parseFloat(a.jif) || 0); });
      if (!list.length) return '<div class="empty">조건에 맞는 저널이 없습니다.</div>';
      return '<table class="table"><thead><tr><th>저널</th><th>출판사</th><th class="r">JIF</th><th>분위</th><th>링크</th></tr></thead><tbody>' + list.map(function (j) {
        var g = safeUrl(j.guide), t = safeUrl(j.tpl);
        return '<tr><td><b>' + esc(j.ab) + '</b><div class="muted small">' + esc(j.full) + '</div></td><td class="small">' + esc(j.pub || '') + '</td>' +
          '<td class="r num">' + esc(j.jif || '–') + (j.jif_year ? '<div class="muted small">' + esc(j.jif_year) + '</div>' : '') + '</td>' +
          '<td>' + (j.q ? '<span class="badge ' + (j.q === 'Q1' ? 'ok' : '') + '">' + esc(j.q) + '</span>' : '<span class="muted small">–</span>') + '</td>' +
          '<td class="small">' + (g ? '<a href="' + esc(g) + '" target="_blank" rel="noopener">투고 안내</a>' : '') + (t ? '<br><a href="' + esc(t) + '" target="_blank" rel="noopener">양식</a>' : '') + '</td></tr>';
      }).join('') + '</tbody></table>';
    }
    function render() {
      if (!D) return;
      $$('#vnTabs button').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-t') === tab); });
      $('#vnPastWrap').hidden = tab === 'journals';
      $('#vnBody').innerHTML = tab === 'deadlines' ? renderDeadlines() : tab === 'special' ? renderSpecial() : renderJournals();
      var jn = (D.journals || {}).jcr ? ' · 저널 지표: ' + esc(D.journals.jcr) : '';
      $('#vnSub').innerHTML = '학회 ' + (D.conferences || []).length + '개 · 스페셜 이슈 ' + ((D.special || {}).items || []).length + '건' + jn;
    }
    $$('#vnTabs button').forEach(function (b) { b.addEventListener('click', function () { tab = b.getAttribute('data-t'); filter = 'all'; render(); }); });
    $('#vnSearch').addEventListener('input', render);
    $('#vnPast').addEventListener('change', render);
    function src(path) { return getJSON(CFG.upstream + path).catch(function () { return getJSON(path); }); }
    return { show: function () {
      if (loaded) return; loaded = true;
      Promise.allSettled([src('data/conferences.json'), src('data/venues.json'), src('data/journals.json'), src('data/special_issues.json')]).then(function (r) {
        function v(i) { return r[i].status === 'fulfilled' ? r[i].value : null; }
        D = { conferences: v(0) || [], venues: v(1), journals: v(2), special: v(3) };
        if (!v(0)) { $('#vnBody').innerHTML = '<div class="empty">학회 데이터를 불러오지 못했습니다.</div>'; return; }
        render();
      });
    } };
  })();

  // ---------- footer ----------
  $('#foot').innerHTML = '데이터 출처 · 서버 상태와 학회·저널 정보: <a href="https://github.com/DonghoLEE-CV/gpu-dashboard" target="_blank" rel="noopener">DonghoLEE-CV/gpu-dashboard</a> 저장소 · ' +
    'GPU 예약: 연구실 공용 예약 시트 · 사용률 통계: 이 저장소의 data/usage_hourly.json (매시간 자동 갱신)';

  // ---------- start ----------
  var authed = false;
  try { authed = sessionStorage.getItem('gm-auth') === '1'; } catch (e) {}
  if (authed) unlock(); else { $('#gate').hidden = false; $('#gatePw').focus(); }
})();
