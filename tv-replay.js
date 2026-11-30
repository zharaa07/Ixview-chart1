/* =====================================================================
   tv-replay.js — نظام Bar Replay لـ IXVIEW (واجهة عربية RTL، وضع فاتح)
   ---------------------------------------------------------------------
   • واجهة: شريط التحكم + صف النطاقات + الصف السفلي + القوائم + النوافذ
     + منتقي التاريخ الأخضر + وضع «حدد الشريط» على الشارت.
   • الوظائف الحقيقية تعمل عبر window.TVReplayHost (backtest.js) فوق بيانات
     IXVIEW التاريخية الفعلية: لا شموع مستقبلية، لا أسعار مُنشأة.
   • التفاصيل التي لم تظهر في الفيديو مُعلَّمة بـ «تقدير» في التعليقات
     وموثّقة في تقرير التسليم.
   ===================================================================== */
(function (global) {
  'use strict';

  /* =================================================================
     1) دوال نقية (تُختبر في Node)
     ================================================================= */
  const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  const WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  const WD_SHORT = ['ح', 'ن', 'ث', 'ر', 'خ', 'ج', 'س'];
  const SPEEDS = [10, 7, 5, 3, 1, 0.5, 0.3, 0.2, 0.1];
  const HOUR_TFS = [60, 120, 180, 240];
  const INTERVAL_ROWS = [[60, '1 ساعة'], [120, '2 ساعة'], [180, '3 ساعات'], [240, '4 ساعات'], [1440, '1 يوم']];
  const SESSION_KEY = 'ix_replay_session_v1';

  const pad2 = n => String(n).padStart(2, '0');
  const toAr = v => String(v).replace(/\d/g, d => '٠١٢٣٤٥٦٧٨٩'[d]);

  // تسمية الفاصل على زر الشريط: «يوم» / «1 ساعة» / «2 ساعة» / «3 ساعات» / «4 ساعات» (بفراغ بين الرقم والكلمة)
  function tfLabel(tf) {
    tf = Number(tf);
    if (tf === 1440) return 'يوم';
    if (tf === 10080) return 'أسبوع';
    if (tf === 43200) return 'شهر';
    if (tf < 60) return tf + ' دقيقة';
    if (tf % 60 === 0 && tf < 1440) { const h = tf / 60; return h + ' ' + (h === 1 || h === 2 || h >= 11 ? 'ساعة' : 'ساعات'); }
    return tf + ' دقيقة';
  }
  // عدد المللي ثانية بين تحديثين: السرعة = عدد التحديثات في الثانية
  function speedDelay(x) { return Math.round(1000 / Number(x)); }
  function speedDesc(x) { return x >= 1 ? x + ' تحديث لكل 1 ثانية' : '1 تحديث لكل ' + Math.round(1 / x) + ' ثانية'; }
  const isHourly = tf => HOUR_TFS.indexOf(Number(tf)) >= 0 || (Number(tf) > 60 && Number(tf) < 1440 && Number(tf) % 60 === 0);

  function fmtDate(sec) { const d = new Date(sec * 1000); return pad2(d.getUTCDate()) + '-' + pad2(d.getUTCMonth() + 1) + '-' + d.getUTCFullYear(); }
  function fmtHM(sec) { const d = new Date(sec * 1000); return pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()); }
  function parseDMY(str) {
    const m = /^\s*(\d{1,2})-(\d{1,2})-(\d{4})\s*$/.exec(str || ''); if (!m) return null;
    const d = +m[1], mo = +m[2], y = +m[3]; const t = new Date(Date.UTC(y, mo - 1, d));
    if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
    return { y, m: mo, d };
  }
  // «HH:MM» بنظام 24 ساعة. للفاصل الساعي: الساعات 00–23 والدقائق 00 فقط.
  function parseHM(str, hourlyOnly) {
    const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(str || ''); if (!m) return null;
    const h = +m[1], mi = +m[2];
    if (h > 23 || mi > 59) return null;
    if (hourlyOnly && mi !== 0) return null;
    return { h, m: mi };
  }
  function composeUTC(dmy, hm) { return Date.UTC(dmy.y, dmy.m - 1, dmy.d, hm ? hm.h : 0, hm ? hm.m : 0, 0) / 1000; }
  // «05 أغسطس‘26» (+ الوقت للفواصل الأصغر من يوم)
  function barLabel(sec, tf) {
    const d = new Date(sec * 1000);
    let s = pad2(d.getUTCDate()) + ' ' + MONTHS[d.getUTCMonth()] + '‘' + pad2(d.getUTCFullYear() % 100);
    if (Number(tf) < 1440) s += ' ' + fmtHM(sec);
    return s;
  }
  function nearestAtOrBefore(arr, t) { let lo = 0, hi = arr.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (arr[m].time <= t) { r = m; lo = m + 1; } else hi = m - 1; } return r; }
  // أقرب شمعة حقيقية لوقت معيّن (≤)؛ إن لم توجد فأول شمعة.
  function snapIndex(arr, t) { if (!arr || !arr.length) return -1; const i = nearestAtOrBefore(arr, t); return i < 0 ? 0 : i; }
  function rangeSeconds(key, curSec) {
    const D = 86400;
    switch (key) {
      case '1D': return D; case '5D': return 5 * D; case '1M': return 30 * D; case '3M': return 91 * D; case '6M': return 182 * D;
      case 'YTD': { const d = new Date(curSec * 1000); return curSec - Date.UTC(d.getUTCFullYear(), 0, 1) / 1000; }
      case '1Y': return 365 * D; case '5Y': return 5 * 365 * D; default: return null;
    }
  }
  const pure = { tfLabel, speedDelay, speedDesc, isHourly, fmtDate, fmtHM, parseDMY, parseHM, composeUTC, barLabel, snapIndex, rangeSeconds, toAr, SPEEDS, INTERVAL_ROWS, MONTHS, WEEKDAYS };
  if (typeof module === 'object' && module.exports) module.exports = pure;
  if (typeof document === 'undefined') return;

  /* =================================================================
     2) أدوات DOM
     ================================================================= */
  const $ = id => document.getElementById(id);
  function el(tag, cls, html) { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  const SV = (d, w, extra) => '<svg width="' + (w || 24) + '" height="' + (w || 24) + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"' + (extra || '') + '>' + d + '</svg>';
  const IC = {
    close: SV('<path d="M5 5l14 14M19 5L5 19"/>', 23),
    play: SV('<path d="M7 4.5v15l12-7.5z"/>', 24),
    pause: SV('<path d="M8 4v16M16 4v16" stroke-width="3.2"/>', 24),
    step: SV('<path d="M5 5v14l11-7z"/><path d="M20 5v14"/>', 24),
    jump: SV('<path d="M3 5v14l10-7z"/><path d="M17 5v14M21 5v14"/>', 24),
    up: SV('<path d="M5 15l7-7 7 7"/>', 14),
    down: SV('<path d="M5 9l7 7 7-7"/>', 14),
    column: SV('<path d="M4 4v16M21 12H9M13 7l-5 5 5 5"/>', 31),
    cal: SV('<rect x="3" y="5" width="18" height="16" rx="2.5"/><path d="M3 10h18M8 3v4M16 3v4M9 16h6M13 13l3 3-3 3" />', 31),
    calSm: SV('<rect x="3" y="5" width="18" height="16" rx="2.5"/><path d="M3 10h18M8 3v4M16 3v4"/>', 24),
    dice: SV('<rect x="3" y="6" width="14" height="14" rx="3"/><circle cx="7.5" cy="10.5" r="1" fill="currentColor"/><circle cx="12.5" cy="15.5" r="1" fill="currentColor"/><circle cx="10" cy="13" r="1" fill="currentColor"/><path d="M19 2l.9 2.1L22 5l-2.1.9L19 8l-.9-2.1L16 5l2.1-.9z" fill="currentColor"/>', 31),
    clock: SV('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', 24),
    rew: SV('<path d="M11 6L3 12l8 6zM21 6l-8 6 8 6z"/>', 22),
    fs: SV('<path d="M4 9V4h5M20 15v5h-5M4 4l6 6M20 20l-6-6"/>', 22),
    scissor: SV('<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M8.5 7.5L20 18M8.5 16.5L20 6"/>', 24)
  };
  const KIND = { column: ['حدد الشريط', IC.column], date: ['تحديد التواريخ', IC.cal], random: ['شريط عشوائي', IC.dice] };

  let toastEl = null, toastT = null;
  function toast(msg, err) {
    if (toastEl) toastEl.remove();
    toastEl = el('div', 'rp-toast' + (err ? ' rp-err' : ''), ''); toastEl.textContent = msg; document.body.appendChild(toastEl);
    clearTimeout(toastT); toastT = setTimeout(() => { if (toastEl) { toastEl.remove(); toastEl = null; } }, 3600);
  }
  const host = () => global.TVReplayHost;
  const GRC = () => global.GlobalReplayController;
  const MC = () => global.MultiChart;
  const primaryTf = () => { const m = MC(); return (m && m.panes && m.panes[0] && m.panes[0].timeframe) || chartTf(); };
  const pairSym = () => { const s = $('pairSelect'); return s ? s.value : ''; };
  const chartTf = () => { const s = $('timeframeSelect'); return s ? Number(s.value) || 1 : 1; };
  function precision() { try { const p = global.SYMBOL_PRECISION && global.SYMBOL_PRECISION[pairSym()]; return p == null ? 2 : p; } catch (e) { return 2; } }

  /* =================================================================
     3) الحالة
     ================================================================= */
  const S = {
    uiOn: false, selecting: false,
    session: null,               // {startTime, kind, label} عند وجود جلسة فعلية
    playing: false, busy: false, timer: null,
    speed: 1, tf: 1440, auto: true,
    kind: 'column',              // نوع آخر اختيار لنقطة البداية
    collapsed: false, adj: false
  };
  let bar = null, overlay = null, trade = null, clockT = null, menu = null, menuAnchor = null, internalTf = false, lastSave = 0;
  const refs = {};

  /* ---------------------------------------------------------- الحفظ والاستئناف */
  function loadSaved() { try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (e) { return null; } }
  function saveSession(force) {
    if (!S.session) return;
    const now = Date.now(); if (!force && now - lastSave < 700) return; lastSave = now;
    try {
      const st = host().state();
      localStorage.setItem(SESSION_KEY, JSON.stringify({ pair: pairSym(), tf: S.tf, time: st.time, startTime: S.session.startTime, kind: S.kind, label: S.session.label, speed: S.speed, auto: S.auto, savedAt: now, T: GRC() && GRC().active ? GRC().time : null, stepMin: S.tf }));
    } catch (e) {}
  }
  function clearSaved() { try { localStorage.removeItem(SESSION_KEY); } catch (e) {} }

  /* =================================================================
     4) بناء الشريط
     ================================================================= */
  function build() {
    if (bar) return;
    bar = el('div', 'rp-root'); bar.id = 'ixReplayBar';
    // الصف 1: شريط التحكم
    const r1 = el('div', 'rp-row rp-r1');
    r1.innerHTML =
      '<button class="rp-btn rp-close" data-a="exit" aria-label="إنهاء الإعادة" title="إنهاء الإعادة">' + IC.close + '</button>' +
      '<div class="rp-cluster">' +
      '<button class="rp-btn" data-a="jump" aria-label="القفز إلى الوقت الحالي" title="القفز إلى الوقت الحالي">' + IC.jump + '</button>' +
      '<div class="rp-sep"></div>' +
      '<button class="rp-btn rp-txt" data-a="tf" aria-label="الفاصل الزمني للتحديث"><span></span></button>' +
      '<button class="rp-btn rp-txt" data-a="speed" aria-label="سرعة إعادة التشغيل"><span></span></button>' +
      '<button class="rp-btn" data-a="step" aria-label="خطوة للأمام" title="خطوة للأمام">' + IC.step + '</button>' +
      '<button class="rp-btn" data-a="play" aria-label="تشغيل" title="تشغيل"></button>' +
      '<div class="rp-sep"></div>' +
      '<button class="rp-btn rp-chev" data-a="menu" aria-label="اختيار نقطة البداية">' + IC.up + '</button>' +
      '<button class="rp-btn rp-sel" data-a="select" aria-label="حدد الشريط"><span></span><i></i></button>' +
      '</div>';
    // الصف 2: النطاقات والتوقيت
    const r2 = el('div', 'rp-row rp-r2');
    const ranges = [['1D', 'يوم'], ['5D', '5 أيام'], ['1M', '1 شهر'], ['3M', '3 أشهر'], ['6M', '6 أشهر'], ['YTD', 'YTD'], ['1Y', '1 سنة'], ['5Y', '5 سنوات'], ['ALL', 'كل']];
    r2.innerHTML = ranges.map(r => '<button class="rp-range" data-r="' + r[0] + '">' + r[1] + '</button>').join('') +
      '<div class="rp-sep"></div><button class="rp-btn" data-a="goto" aria-label="الانتقال إلى تاريخ" title="الانتقال إلى تاريخ">' + IC.calSm + '</button>' +
      '<div class="rp-spacer"></div>' +
      '<span class="rp-clock"></span><div class="rp-sep"></div><button class="rp-set" data-a="adj" title="تعديل خلفي (غير مؤثر على بيانات الفوركس)">adj-b</button><button class="rp-set" data-a="fit">ضبط</button>';
    // الصف 3: Trading Replay
    const r3 = el('div', 'rp-row rp-r3');
    r3.innerHTML =
      '<button class="rp-tlabel" data-a="info"><span class="rp-dot">' + IC.rew + '</span><span>Trading Replay</span>' + IC.down.replace('width="14" height="14"', 'width="12" height="12"') + '</button>' +
      '<div class="rp-spacer"></div>' +
      '<div style="display:flex;gap:6px;direction:ltr"><button class="rp-btn" data-a="fs" aria-label="ملء الشاشة" title="ملء الشاشة">' + IC.fs + '</button><button class="rp-btn" data-a="collapse" aria-label="طي/فتح صف النطاقات" title="طي/فتح الصف">' + IC.up + '</button></div>';
    bar.appendChild(r1); bar.appendChild(r2); bar.appendChild(r3);
    document.body.appendChild(bar);
    refs.tf = r1.querySelector('[data-a="tf"]'); refs.speed = r1.querySelector('[data-a="speed"]'); refs.play = r1.querySelector('[data-a="play"]');
    refs.select = r1.querySelector('[data-a="select"]'); refs.chev = r1.querySelector('[data-a="menu"]'); refs.clock = r2.querySelector('.rp-clock');
    refs.adj = r2.querySelector('[data-a="adj"]'); refs.step = r1.querySelector('[data-a="step"]');
    bar.addEventListener('click', onBarClick);
    bar.addEventListener('pointerdown', e => e.stopPropagation());

    overlay = el('div', 'rp-overlay rp-root');
    overlay.innerHTML = '<div class="rp-dim"></div><div class="rp-vline" data-k="hover"></div><div class="rp-vline" data-k="mark"></div>' +
      '<div class="rp-scissor">' + IC.scissor + '</div><div class="rp-cap" data-k="hover"><span></span><i class="rp-ev">←</i></div><div class="rp-cap rp-ghost" data-k="mark"><span></span></div>';
    document.body.appendChild(overlay);
    refs.dim = overlay.querySelector('.rp-dim'); refs.hline = overlay.querySelector('.rp-vline[data-k="hover"]'); refs.mline = overlay.querySelector('.rp-vline[data-k="mark"]');
    refs.scissor = overlay.querySelector('.rp-scissor'); refs.hcap = overlay.querySelector('.rp-cap[data-k="hover"]'); refs.mcap = overlay.querySelector('.rp-cap[data-k="mark"]');

    trade = el('div', 'rp-trade');
    trade.innerHTML = '<button class="rp-sell" data-a="sell">بيع<small></small></button><div class="rp-mid">0.0</div><button class="rp-buy" data-a="buy">شراء<small></small></button>';
    trade.addEventListener('click', () => { if (global.TVTradeUI && global.TVTradeUI.toggle) global.TVTradeUI.toggle(); });
    document.body.appendChild(trade);
    refs.sell = trade.querySelector('.rp-sell small'); refs.buy = trade.querySelector('.rp-buy small');
  }

  function refresh() {
    if (!bar) return;
    refs.tf.firstChild.textContent = tfLabel(S.tf);
    refs.speed.firstChild.textContent = 'x' + S.speed;
    refs.play.innerHTML = S.playing ? IC.pause : IC.play; refs.play.setAttribute('aria-label', S.playing ? 'إيقاف مؤقت' : 'تشغيل');
    const k = KIND[S.kind] || KIND.column;
    refs.select.querySelector('span').textContent = k[0]; refs.select.querySelector('i').innerHTML = k[1];
    refs.select.style.gap = '14px';
    refs.adj.classList.toggle('rp-on', S.adj);
    positionTrade(); updateMark();
  }

  function tickClock() {
    if (!refs.clock) return;
    const d = new Date(), off = -d.getTimezoneOffset(), sg = off >= 0 ? '+' : '-', a = Math.abs(off);
    refs.clock.textContent = d.toLocaleTimeString('en-GB') + ' UTC' + sg + Math.floor(a / 60) + (a % 60 ? ':' + pad2(a % 60) : '');
  }

  /* =================================================================
     5) القوائم المنسدلة
     ================================================================= */
  function closeMenu() {
    if (menu) { menu.remove(); menu = null; }
    if (menuAnchor) { menuAnchor.classList.remove('rp-open'); menuAnchor = null; }
    document.removeEventListener('pointerdown', onMenuOutside, true);
  }
  function onMenuOutside(e) { if (menu && !menu.contains(e.target) && !(menuAnchor && menuAnchor.contains(e.target))) closeMenu(); }
  function openMenu(anchor, panel, w) {
    if (toastEl) { toastEl.remove(); toastEl = null; }
    const same = menuAnchor === anchor; closeMenu(); if (same) return;
    menu = panel; menu.classList.add('rp-menu'); if (w) menu.style.width = w + 'px';
    document.body.appendChild(menu); menuAnchor = anchor; anchor.classList.add('rp-open');
    const ar = anchor.getBoundingClientRect(), mr = menu.getBoundingClientRect();
    let left = ar.left + ar.width / 2 - mr.width / 2; left = Math.max(8, Math.min(left, innerWidth - mr.width - 8));
    let top = ar.top - 14 - mr.height; if (top < 8) top = 8;
    menu.style.left = left + 'px'; menu.style.top = top + 'px';
    setTimeout(() => document.addEventListener('pointerdown', onMenuOutside, true), 0);
  }

  function intervalMenu(anchor) {
    const p = el('div', '', '<div class="rp-mt">الفاصل الزمني للتحديث <span class="rp-help" title="يحدد حجم الشمعة التي تظهر في كل خطوة">؟</span></div>');
    INTERVAL_ROWS.forEach(r => {
      const b = el('button', 'rp-item' + (S.tf === r[0] ? ' rp-sel-on' : ''), '<span></span>'); b.firstChild.textContent = r[1];
      b.addEventListener('click', () => { closeMenu(); setInterval_(r[0]); }); p.appendChild(b);
    });
    p.appendChild(el('div', 'rp-hr'));
    const row = el('div', 'rp-switchrow', '<span>فاصل زمني للتحديد التلقائي</span>');
    const sw = el('button', 'rp-switch' + (S.auto ? ' rp-on' : '')); sw.setAttribute('role', 'switch'); sw.setAttribute('aria-checked', S.auto);
    sw.addEventListener('click', () => { S.auto = !S.auto; sw.classList.toggle('rp-on', S.auto); sw.setAttribute('aria-checked', S.auto); if (S.auto) S.tf = chartTf(); refresh(); saveSession(true); });
    row.appendChild(sw); p.appendChild(row);
    openMenu(anchor, p, 383);
  }
  function speedMenu(anchor) {
    const p = el('div', '', '<div class="rp-mt">سرعة إعادة التشغيل</div>');
    SPEEDS.forEach(x => {
      const b = el('button', 'rp-item' + (S.speed === x ? ' rp-sel-on' : ''), '<span></span><small></small>');
      b.firstChild.textContent = 'x' + x; b.lastChild.textContent = speedDesc(x);
      b.addEventListener('click', () => { closeMenu(); S.speed = x; GRC().setSpeed(x); refresh(); saveSession(true); }); p.appendChild(b);
    });
    openMenu(anchor, p, 289);
  }
  function startMenu(anchor) {
    const p = el('div', '', '<div class="rp-mt">اختيار نقطة البداية</div>');
    [['column', 'عمود', IC.column], ['date', 'التاريخ...', IC.cal], ['random', 'شريط عشوائي', IC.dice]].forEach(r => {
      const b = el('button', 'rp-item' + (S.kind === r[0] && S.session ? ' rp-sel-on' : ''), '<span></span>' + r[2]); b.firstChild.textContent = r[1];
      b.addEventListener('click', () => { closeMenu(); chooseStart(r[0]); }); p.appendChild(b);
    });
    openMenu(anchor, p, 218);
  }

  /* =================================================================
     6) نوافذ حوارية
     ================================================================= */
  function dialog(cls, html, opts) {
    const scrim = el('div', 'rp-scrim' + (opts && opts.dark ? ' rp-dark' : ''));
    const box = el('div', 'rp-dlg ' + (cls || ''), html); box.setAttribute('role', 'dialog'); scrim.appendChild(box);
    const close = () => { scrim.remove(); document.removeEventListener('keydown', onKey, true); };
    function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); if (opts && opts.onEsc) opts.onEsc(); } }
    scrim.addEventListener('pointerdown', e => { if (e.target === scrim) { close(); if (opts && opts.onEsc) opts.onEsc(); } });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(scrim);
    const x = box.querySelector('.rp-x'); if (x) x.addEventListener('click', () => { close(); if (opts && opts.onEsc) opts.onEsc(); });
    return { scrim, box, close };
  }

  // نافذة الاستئناف
  function resumeDialog(saved) {
    const d = dialog('', '<button class="rp-x" aria-label="إغلاق">' + IC.close + '</button>' +
      '<h2>هل تريد متابعة الإعادة الأخيرة؟</h2><p>لقد حفظنا إعادة التشغيل الأخيرة على الرسم البياني، حتى يكون تقدمك آمنًا. تابع من حيث توقفت أو ابدأ واحدة جديدة.</p>' +
      '<div class="rp-btns"><button class="rp-b rp-pri" data-k="go">استمرار</button><button class="rp-b" data-k="new">بدء جديد</button></div>', { onEsc: () => {} });
    d.box.style.width = '650px';
    d.box.querySelector('[data-k="go"]').addEventListener('click', async () => { d.close(); enterUI(); await resume(saved); });
    d.box.querySelector('[data-k="new"]').addEventListener('click', () => { d.close(); clearSaved(); enterUI(); beginSelect(); });
  }

  // نافذة الخروج
  function exitDialog() {
    const d = dialog('', '<button class="rp-x" aria-label="إغلاق">' + IC.close + '</button>' +
      '<h2>هل تريد تسجيل الخروج من جلسة<br>الإعادة هذه؟</h2><p>احفظ جلسة الإعادة لمتابعتها لاحقًا وإلا فستفقد تقدمك.</p>' +
      '<label class="rp-chk"><input type="checkbox" checked><span>احفظ هذه الإعادة</span></label>' +
      '<div class="rp-btns"><button class="rp-b rp-pri" data-k="out">تسجيل الخروج</button><button class="rp-b" data-k="cancel">إلغاء</button></div>');
    d.box.style.width = '650px';
    d.box.querySelector('[data-k="cancel"]').addEventListener('click', d.close);
    d.box.querySelector('[data-k="out"]').addEventListener('click', async () => {
      const keep = d.box.querySelector('input').checked; d.close();
      if (keep) saveSession(true); else clearSaved();
      await leaveSession(); closeUI();
    });
  }

  // نافذة تحديد التواريخ
  function datesDialog() {
    pause();
    const hourly = Number(S.tf) < 1440, minuteLevel = Number(S.tf) < 60, b = host().bounds();
    const st = host().state(); let cur = (st.active && st.time) ? st.time : (b ? b.max : Date.now() / 1000);
    const d = dialog('rp-dates', '<button class="rp-x" aria-label="إغلاق">' + IC.close + '</button><h2>تحديد التواريخ</h2>' +
      '<div class="rp-fields"><div class="rp-field rp-f-date">' + IC.calSm + '<input data-k="date" readonly aria-label="التاريخ"></div>' +
      '<div class="rp-field rp-f-time' + (hourly ? '' : ' rp-dis') + '">' + IC.clock + '<input data-k="time" aria-label="الوقت" maxlength="5"' + (hourly ? '' : ' disabled') + '></div></div>' +
      '<div class="rp-err"></div>' +
      '<div class="rp-btns" style="direction:ltr"><button class="rp-b rp-pri" data-k="ok">تحديد</button><button class="rp-b rp-cancel" data-k="cancel">إلغاء</button></div>');
    const iDate = d.box.querySelector('[data-k="date"]'), iTime = d.box.querySelector('[data-k="time"]'), err = d.box.querySelector('.rp-err');
    const fDate = iDate.parentNode, fTime = iTime.parentNode;
    iDate.value = fmtDate(cur); iTime.value = hourly ? (minuteLevel ? fmtHM(cur) : fmtHM(cur).replace(/:\d\d$/, ':00')) : '00:00';
    if (!hourly) iTime.value = '00:00';
    fDate.addEventListener('click', () => {
      fDate.classList.add('rp-focus');
      const dm = parseDMY(iDate.value);
      datePicker(dm, b, v => { iDate.value = v ? pad2(v.d) + '-' + pad2(v.m) + '-' + v.y : ''; err.textContent = ''; }, () => fDate.classList.remove('rp-focus'));
    });
    // منتقي الساعة (قائمة 24 ساعة) أو كتابة مباشرة
    let hp = null;
    function closeHours() { if (hp) { hp.remove(); hp = null; } }
    function showHours() {
      closeHours(); if (!hourly) return;
      hp = el('div', 'rp-hours'); const cur = parseHM(iTime.value, true);
      for (let h = 0; h < 24; h++) { const bt = el('button', cur && cur.h === h ? 'rp-hsel' : '', pad2(h)); bt.type = 'button'; bt.addEventListener('mousedown', e => e.preventDefault()); bt.addEventListener('click', () => { iTime.value = pad2(h) + ':00'; err.textContent = ''; closeHours(); }); hp.appendChild(bt); }
      d.box.appendChild(hp); const fr = fTime.getBoundingClientRect(), br = d.box.getBoundingClientRect();
      hp.style.top = (fr.bottom - br.top + 6) + 'px'; hp.style.left = Math.max(8, fr.left - br.left) + 'px'; hp.style.width = '264px';
    }
    iTime.addEventListener('focus', showHours); iTime.addEventListener('click', showHours);
    iTime.addEventListener('input', () => { err.textContent = ''; if (hp) { const v = parseHM(iTime.value, true); if (v) closeHours(); } });
    iTime.addEventListener('blur', () => { setTimeout(closeHours, 120); const m = /^\s*(\d{1,2}):?\s*$/.exec(iTime.value); if (m && hourly) { const h = +m[1]; if (h <= 23) iTime.value = pad2(h) + ':00'; } });
    d.box.querySelector('[data-k="cancel"]').addEventListener('click', d.close);
    d.box.querySelector('[data-k="ok"]').addEventListener('click', async () => {
      const dm = parseDMY(iDate.value); if (!dm) { err.textContent = 'اختر تاريخًا صحيحًا'; return; }
      let hm = { h: 0, m: 0 };
      if (hourly) { hm = parseHM(iTime.value, !minuteLevel); if (!hm) { err.textContent = 'الوقت غير صالح — الساعات 00 إلى 23 والدقائق 00'; return; } }
      const t = composeUTC(dm, hm);
      if (b && (t < b.min || t > b.max)) { err.textContent = 'التاريخ خارج بيانات هذا الرمز (' + fmtDate(b.min) + ' إلى ' + fmtDate(b.max) + ')'; return; }
      d.close(); await startAt({ time: t, exact: false, kind: 'date' });
    });
  }

  /* =================================================================
     7) منتقي التاريخ (أخضر #0E9577، نمط أندرويد)
     ================================================================= */
  function datePicker(initial, b, onSet, onDone) {
    const today = new Date(); const todayDMY = { y: today.getUTCFullYear(), m: today.getUTCMonth() + 1, d: today.getUTCDate() };
    const minD = b ? new Date(b.min * 1000) : new Date(Date.UTC(2000, 0, 1)), maxD = b ? new Date(b.max * 1000) : today;
    const minK = Date.UTC(minD.getUTCFullYear(), minD.getUTCMonth(), minD.getUTCDate()), maxK = Date.UTC(maxD.getUTCFullYear(), maxD.getUTCMonth(), maxD.getUTCDate());
    let picked = initial ? { ...initial } : null, view = { y: (initial || todayDMY).y, m: (initial || todayDMY).m }, yearsOpen = false;
    const scrim = el('div', 'rp-scrim rp-dark'); const root = el('div', 'rp-dp'); scrim.appendChild(root);
    root.innerHTML = '<div class="rp-dp-side"><button class="rp-dp-year"></button><div class="rp-dp-big"></div></div>' +
      '<div class="rp-dp-main"><div class="rp-dp-body"></div><div class="rp-dp-foot"><button data-k="clear">محو</button><div class="rp-fr"><button data-k="set">تعيين</button><button data-k="cancel">إلغاء</button></div></div></div>';
    const yBtn = root.querySelector('.rp-dp-year'), big = root.querySelector('.rp-dp-big'), body = root.querySelector('.rp-dp-body');
    const close = () => { scrim.remove(); document.removeEventListener('keydown', onKey, true); onDone && onDone(); };
    function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }
    document.addEventListener('keydown', onKey, true);
    function side() {
      const s = picked || todayDMY, dt = new Date(Date.UTC(s.y, s.m - 1, s.d));
      yBtn.textContent = toAr(s.y); big.innerHTML = WEEKDAYS[dt.getUTCDay()] + '،<br>' + toAr(s.d) + '<br>' + MONTHS[s.m - 1];
    }
    function draw() {
      side(); body.innerHTML = '';
      if (yearsOpen) {
        const ys = el('div', 'rp-dp-years');
        for (let y = minD.getUTCFullYear(); y <= maxD.getUTCFullYear(); y++) {
          const bt = el('button', y === view.y ? 'rp-ysel' : '', toAr(y)); bt.addEventListener('click', () => { view.y = y; yearsOpen = false; draw(); }); ys.appendChild(bt);
        }
        body.appendChild(ys); const sel = ys.querySelector('.rp-ysel'); if (sel) sel.scrollIntoView({ block: 'center' }); return;
      }
      const head = el('div', 'rp-dp-head', '<button data-n="1" aria-label="التالي">‹</button><span></span><button data-n="-1" aria-label="السابق">›</button>');
      head.querySelector('span').textContent = MONTHS[view.m - 1] + ' ' + toAr(view.y);
      head.addEventListener('click', e => { const n = e.target.dataset && e.target.dataset.n; if (!n) return; view.m += +n; if (view.m < 1) { view.m = 12; view.y--; } if (view.m > 12) { view.m = 1; view.y++; } draw(); });
      body.appendChild(head);
      const g = el('div', 'rp-dp-grid'); WD_SHORT.forEach(w => g.appendChild(el('div', 'wd', w)));
      const first = new Date(Date.UTC(view.y, view.m - 1, 1)).getUTCDay(), n = new Date(Date.UTC(view.y, view.m, 0)).getUTCDate();
      for (let i = 0; i < first; i++) g.appendChild(el('div'));
      for (let dd = 1; dd <= n; dd++) {
        const k = Date.UTC(view.y, view.m - 1, dd), bt = el('button', '', toAr(dd)); bt.type = 'button';
        if (k < minK || k > maxK) bt.disabled = true;
        if (picked && picked.y === view.y && picked.m === view.m && picked.d === dd) bt.classList.add('rp-picked');
        else if (todayDMY.y === view.y && todayDMY.m === view.m && todayDMY.d === dd) bt.classList.add('rp-today');
        bt.addEventListener('click', () => { picked = { y: view.y, m: view.m, d: dd }; draw(); }); g.appendChild(bt);
      }
      body.appendChild(g);
    }
    yBtn.addEventListener('click', () => { yearsOpen = !yearsOpen; draw(); });
    root.querySelector('[data-k="cancel"]').addEventListener('click', close);
    root.querySelector('[data-k="clear"]').addEventListener('click', () => { picked = null; onSet(null); draw(); });
    root.querySelector('[data-k="set"]').addEventListener('click', () => { onSet(picked); close(); });
    scrim.addEventListener('pointerdown', e => { if (e.target === scrim) close(); });
    document.body.appendChild(scrim); draw();
  }

  /* =================================================================
     8) بدء الإعادة من نقطة
     ================================================================= */
  const FAIL = { 'no-data': 'لا توجد شموع تاريخية لهذه النقطة. جرّب تاريخًا آخر ضمن بيانات الرمز.', 'no-forward': 'لا توجد شموع بعد هذه النقطة لإعادة تشغيلها. اختر نقطة أقدم.', 'load-failed': 'تعذّر تحميل بيانات هذه الفترة.', 'superseded': '' };

  async function startAt(o) {
    pause(); endSelect();
    const H = host(), G = GRC(); let r, T;
    const ptf = S.auto ? primaryTf() : S.tf;
    if (o.random) { r = await H.beginRandom(ptf); if (r && r.ok) T = r.time + ptf * 60; }
    else { T = o.time; r = await H.beginAtCutoff(T, ptf); }
    if (!r || !r.ok) { const m = r && FAIL[r.reason]; if (m) toast(m, true); return false; }
    S.kind = o.kind;
    S.session = { startTime: T, label: barLabel(T, S.tf) };
    // الجلسة العامة: كل اللوحات تنتقل إلى T نفسه
    await G.start(T, { stepMin: S.tf, speed: S.speed, kind: o.kind, label: S.session.label });
    refresh(); saveSession(true); updatePrice(); updateMark();
    if (o.random) toast('بدأت الإعادة من شريط عشوائي: ' + S.session.label);
    return true;
  }

  function chooseStart(kind) {
    if (kind === 'column') { S.kind = 'column'; refresh(); beginSelect(); }
    else if (kind === 'date') { datesDialog(); }
    else startAt({ random: true, kind: 'random' });
  }

  async function resume(saved) {
    try {
      if (saved.pair && saved.pair !== pairSym() && $('pairSelect')) { $('pairSelect').value = saved.pair; $('pairSelect').dispatchEvent(new Event('change')); }
      S.speed = saved.speed || 1; S.auto = saved.auto !== false; S.tf = saved.tf || S.tf;
      const T = saved.T != null ? saved.T : saved.time + S.tf * 60;
      const r = await host().beginAtCutoff(T, S.auto ? primaryTf() : S.tf);
      if (!r.ok) { toast('تعذّر استعادة الجلسة المحفوظة', true); beginSelect(); return; }
      S.kind = saved.kind || 'column'; S.session = { startTime: saved.startTime || T, label: saved.label || barLabel(T, S.tf) };
      await GRC().start(T, { stepMin: saved.stepMin || S.tf, speed: S.speed, startTime: S.session.startTime, kind: S.kind, label: S.session.label });
      refresh(); updatePrice(); updateMark(); toast('تمت استعادة الجلسة من ' + barLabel(T, S.tf));
    } catch (e) { console.error(e); toast('تعذّر استعادة الجلسة', true); }
  }

  /* =================================================================
     9) التشغيل: خطوة / تشغيل / إيقاف / سرعة / فاصل
     ================================================================= */
  async function doStep() {
    if (!S.session) { needStart(); return; }
    pause(); const ok = await GRC().step(1); if (!ok) toast('وصلت إلى آخر شمعة متاحة في البيانات');
  }
  function needStart() { toast('اختر نقطة البداية أولًا'); if (!S.selecting) beginSelect(); }
  function play() { if (!S.session) { needStart(); return; } GRC().play(); }
  function pause() { if (GRC()) GRC().pause(); }
  // الساعة المركزية هي مصدر الحقيقة: الواجهة تتبع أحداثها فقط
  function bindClock() {
    const G = GRC(); if (!G) return;
    G.subscribe(e => {
      if (e.type === 'play') { S.playing = true; refresh(); }
      else if (e.type === 'pause' || e.type === 'stop') { S.playing = false; saveSession(true); refresh(); }
      else if (e.type === 'end') { S.playing = false; refresh(); toast('انتهت البيانات المتاحة — توقفت الإعادة'); }
      else if (e.type === 'time') { updatePrice(); updateMark(); saveSession(false); }
    });
  }

  // تغيير الفاصل: يُطبّق فعليًا على بيانات الشارت (تجميع من البيانات الأصلية فقط).
  function setInterval_(tf) {
    const base = (global.TVDataEngine && TVDataEngine.baseMinutes) ? (TVDataEngine.baseMinutes(pairSym()) || 1) : 1;
    if (tf < base || tf % base !== 0) { toast('ملفات هذا الرمز بدقة ' + base + ' دقيقة — لا يمكن بناء فاصل ' + tfLabel(tf), true); return; }
    pause(); S.tf = tf; GRC().setStepMin(tf); applyChartTf(tf); refresh(); saveSession(true);
  }
  function applyChartTf(tf) {
    const sel = $('timeframeSelect'); if (!sel) return;
    if (Number(sel.value) === tf) return;
    if (!Array.from(sel.options).some(o => o.value === String(tf))) { const o = document.createElement('option'); o.value = String(tf); o.textContent = tf + 'm'; sel.appendChild(o); }
    internalTf = true; sel.value = String(tf); sel.dispatchEvent(new Event('change')); internalTf = false;
    if (S.session) updateMark();
  }
  function onChartTfChanged() {
    if (internalTf || !S.uiOn || global.__mcSyncingLabelOnly) return;   // تبديل الشارت النشط لا يغيّر الجلسة
    const v = chartTf();
    if (S.auto) { S.tf = v; if (GRC()) GRC().setStepMin(v); refresh(); } else if (S.session) applyChartTf(S.tf); else { S.tf = v; refresh(); }   // التحديد التلقائي معطّل: يبقى الفاصل المختار يدويًا
    saveSession(true);
  }

  /* =================================================================
     10) وضع «حدد الشريط» على الشارت
     ================================================================= */
  let selHandlers = null, hoverTime = null, hoverTf = null, downPt = null;
  const chartEl = () => $('mcGrid') || $('chart');
  // اللوحة تحت المؤشر (أي لوحة من 1 إلى 16)
  function paneAt(e) {
    const m = MC(); if (!m || !m.panes) return null;
    for (const p of m.panes) { const host = p.isPrimary ? $('chart') : (p.bodyEl || p.container); if (!host) continue; const r = host.getBoundingClientRect(); if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) return { p, r, chart: p.isPrimary ? global.chart : p.chart, series: p.isPrimary ? global.candleSeries : p.series, tf: p.timeframe }; }
    return null;
  }
  let selPane = null;
  function plotMetrics(pn) {
    pn = pn || selPane || paneAt({ clientX: 1, clientY: 1 }); const r = pn ? pn.r : (chartEl() || document.body).getBoundingClientRect(); const ch = pn ? pn.chart : global.chart;
    let pw = 60, th = 28; try { pw = ch.priceScale('right').width() || 60; } catch (e) {} try { th = ch.timeScale().height() || 28; } catch (e) {}
    return { r, pw, th, w: r.width - pw, h: r.height - th };
  }
  function placeOverlay(pn) { const m = plotMetrics(pn); if (!m) return null; Object.assign(overlay.style, { left: m.r.left + 'px', top: m.r.top + 'px', width: m.w + 'px', height: m.r.height + 'px' }); return m; }
  function seriesData(pn) { try { return (pn ? pn.series : global.candleSeries).data(); } catch (e) { return []; } }

  function beginSelect() {
    if (S.selecting || !S.uiOn) return; closeMenu(); pause();
    S.selecting = true; document.body.classList.add('ix-replay-selecting'); placeOverlay();
    const c = chartEl();
    const mv = e => { if (!S.selecting) return; hoverAt(e); };
    const dn = e => { downPt = { x: e.clientX, y: e.clientY }; };
    const up = e => { if (!S.selecting || !downPt) return; const moved = Math.hypot(e.clientX - downPt.x, e.clientY - downPt.y); downPt = null; if (moved < 6) { hoverAt(e); confirmSelect(); } };
    const lv = () => hideHover();
    const key = e => { if (e.key === 'Escape' && S.selecting) endSelect(); };
    c.addEventListener('pointermove', mv, true); c.addEventListener('pointerdown', dn, true); c.addEventListener('pointerup', up, true); c.addEventListener('pointerleave', lv, true);
    document.addEventListener('keydown', key, true);
    selHandlers = { c, mv, dn, up, lv, key };
    toast('اختر الشريط الذي تبدأ منه الإعادة (Esc للإلغاء)');
  }
  function endSelect() {
    if (!S.selecting && !selHandlers) return; S.selecting = false; document.body.classList.remove('ix-replay-selecting');
    if (selHandlers) { const h = selHandlers; h.c.removeEventListener('pointermove', h.mv, true); h.c.removeEventListener('pointerdown', h.dn, true); h.c.removeEventListener('pointerup', h.up, true); h.c.removeEventListener('pointerleave', h.lv, true); document.removeEventListener('keydown', h.key, true); selHandlers = null; }
    hideHover();
  }
  function hideHover() { hoverTime = null; if (!refs.hline) return; refs.hline.style.display = refs.dim.style.display = refs.scissor.style.display = refs.hcap.style.display = 'none'; }
  function hoverAt(e) {
    const pn = paneAt(e); if (!pn) { hideHover(); return; } selPane = pn;
    const m = placeOverlay(pn); if (!m) return; const x = e.clientX - m.r.left, y = e.clientY - m.r.top;
    if (x < 0 || x > m.w || y < 0 || y > m.h) { hideHover(); return; }
    const arr = seriesData(pn); if (!arr.length) return;
    let t = null; try { t = pn.chart.timeScale().coordinateToTime(x); } catch (er) {}
    if (t == null || typeof t !== 'number') { // خارج البيانات أو شمعة فراغ: نثبّت على أقرب شمعة حقيقية
      let lg = null; try { lg = pn.chart.timeScale().coordinateToLogical(x); } catch (er) {}
      t = lg == null ? arr[arr.length - 1].time : arr[Math.max(0, Math.min(arr.length - 1, Math.round(lg)))].time;
    }
    const i = snapIndex(arr, t); const bar = arr[i]; hoverTime = bar.time;
    let cx = null; try { cx = pn.chart.timeScale().timeToCoordinate(bar.time); } catch (er) {}
    if (cx == null) cx = x; hoverTf = pn.tf;
    refs.hline.style.cssText = 'display:block;left:' + cx + 'px'; refs.dim.style.cssText = 'display:block;left:' + cx + 'px';
    refs.scissor.style.cssText = 'display:block;left:' + cx + 'px;top:' + Math.min(m.h - 30, y + 18) + 'px';
    refs.hcap.querySelector('span').textContent = 'إعادة: ' + barLabel(bar.time, pn.tf);
    refs.hcap.style.cssText = 'display:flex;left:' + Math.min(Math.max(cx, 80), m.w) + 'px';
  }
  async function confirmSelect() {
    if (hoverTime == null) return; const t = hoverTime; if (S.auto) { S.tf = hoverTf || chartTf(); if (GRC()) GRC().setStepMin(S.tf); }
    await startAt({ time: t, exact: true, kind: 'column' });
  }

  // خط وتسمية نقطة البداية بعد التثبيت (تتبع النطاق المرئي)
  function updateMark() {
    if (!overlay) return; selPane = null;
    if (!S.session || !S.uiOn) { refs.mline.style.display = refs.mcap.style.display = 'none'; return; }
    const m = placeOverlay(); if (!m) return; let cx = null;
    try { cx = global.chart.timeScale().timeToCoordinate(S.session.startTime); } catch (e) {}
    if (cx == null || cx < 0 || cx > m.w) { refs.mline.style.display = refs.mcap.style.display = 'none'; return; }
    refs.mline.style.cssText = 'display:block;left:' + cx + 'px;bottom:' + m.th + 'px';
    refs.mcap.querySelector('span').textContent = 'إعادة: ' + barLabel(S.session.startTime, S.tf);
    refs.mcap.style.cssText = 'display:flex;left:' + Math.min(Math.max(cx, 80), m.w) + 'px';
  }

  /* =================================================================
     11) صندوقا البيع والشراء (أسعار آخر شمعة حقيقية فقط)
     ================================================================= */
  function positionTrade() {
    if (!trade) return; const c = chartEl(); if (!c) return; const r = c.getBoundingClientRect();
    trade.style.display = S.uiOn ? 'flex' : 'none'; trade.style.left = (r.left + 14) + 'px'; trade.style.top = (r.top + 12) + 'px';
  }
  function updatePrice() {
    if (!refs.sell) return; let bar = null;
    try { bar = S.session && host().currentBar ? host().currentBar() : null; if (!bar) { const a = seriesData(); bar = a[a.length - 1]; } } catch (e) {}
    const v = bar ? bar.close.toFixed(precision()) : '—'; refs.sell.textContent = v; refs.buy.textContent = v;
  }

  /* =================================================================
     12) النطاقات، الانتقال، أزرار الصفوف
     ================================================================= */
  function applyRange(key) {
    const H = host(), st = H.state(); let cur = st.active ? st.time : null;
    if (cur == null) { const a = seriesData(); cur = a.length ? a[a.length - 1].time : null; }
    if (cur == null) return;
    const ts = global.chart.timeScale(), sec = rangeSeconds(key, cur);
    try { if (sec == null) ts.fitContent(); else ts.setVisibleRange({ from: cur - sec, to: cur + Math.max(86400 * 0.05, sec * 0.04) }); } catch (e) { try { ts.fitContent(); } catch (x) {} }
    updateMark();
  }
  function gotoDate() {
    const b = host().bounds(), st = host().state();
    const cur = st.active ? st.time : (b ? b.max : Date.now() / 1000);
    const d = dialog('rp-dates', '<button class="rp-x" aria-label="إغلاق">' + IC.close + '</button><h2>الانتقال إلى تاريخ</h2><div class="rp-fields"><div class="rp-field rp-f-date">' + IC.calSm + '<input readonly></div></div><div class="rp-err"></div><div class="rp-btns" style="direction:ltr"><button class="rp-b rp-pri" data-k="ok">انتقال</button><button class="rp-b rp-cancel" data-k="cancel">إلغاء</button></div>');
    const inp = d.box.querySelector('input'), err = d.box.querySelector('.rp-err'); inp.value = fmtDate(cur);
    inp.parentNode.addEventListener('click', () => datePicker(parseDMY(inp.value), b, v => { inp.value = v ? pad2(v.d) + '-' + pad2(v.m) + '-' + v.y : ''; }));
    d.box.querySelector('[data-k="cancel"]').addEventListener('click', d.close);
    d.box.querySelector('[data-k="ok"]').addEventListener('click', () => {
      const dm = parseDMY(inp.value); if (!dm) { err.textContent = 'اختر تاريخًا'; return; }
      const t = composeUTC(dm, { h: 0, m: 0 });
      if (st.active && t > st.time) { err.textContent = 'لا يمكن الانتقال إلى تاريخ بعد الشمعة الحالية أثناء الإعادة'; return; }
      d.close(); try { const half = 60 * 86400; global.chart.timeScale().setVisibleRange({ from: t - half / 2, to: t + half / 2 }); } catch (e) { toast('تعذّر الانتقال', true); } updateMark();
    });
  }

  function onBarClick(e) {
    const t = e.target.closest('[data-a],[data-r]'); if (!t) return;
    if (t.dataset.r) { applyRange(t.dataset.r); return; }
    switch (t.dataset.a) {
      case 'exit': onExitClick(); break;
      case 'jump': jumpRealtime(); break;
      case 'tf': intervalMenu(t); break;
      case 'speed': speedMenu(t); break;
      case 'step': doStep(); break;
      case 'play': S.playing ? pause() : play(); break;
      case 'menu': startMenu(t); break;
      case 'select': chooseStart(S.kind); break;
      case 'goto': gotoDate(); break;
      case 'adj': S.adj = !S.adj; refresh(); break;   // تقدير: لا تأثير على بيانات الفوركس (لا توزيعات/تجزئة)
      case 'fit': try { global.chart.timeScale().fitContent(); if (global.resetActiveChartView) global.resetActiveChartView(); } catch (er) {} updateMark(); break;
      case 'fs': { const d = document; if (d.fullscreenElement) d.exitFullscreen(); else if (d.documentElement.requestFullscreen) d.documentElement.requestFullscreen().catch(() => {}); break; }
      case 'collapse': S.collapsed = !S.collapsed; bar.classList.toggle('rp-short', S.collapsed); document.body.classList.toggle('ix-replay-short', S.collapsed); applyHeight(); setTimeout(() => { positionTrade(); updateMark(); }, 60); break;
      case 'info': toast(S.session ? 'جلسة إعادة: ' + pairSym() + ' — من ' + S.session.label : 'لا توجد جلسة إعادة نشطة بعد'); break;
    }
  }

  /* =================================================================
     13) دورة حياة الواجهة والجلسة
     ================================================================= */
  async function leaveSession() { pause(); endSelect(); if (S.session) { S.session = null; try { await host().exit(); } catch (e) { console.error(e); } GRC().stop(); } updateMark(); updatePrice(); refresh(); }

  async function jumpRealtime() {   // «القفز إلى الوقت الحالي»: العودة لآخر شمعة حقيقية وإيقاف التشغيل
    if (!S.session) { toast('أنت على آخر شمعة حقيقية بالفعل'); return; }
    saveSession(true); await leaveSession(); toast('عدت إلى آخر شمعة حقيقية — يمكنك المتابعة لاحقًا من الجلسة المحفوظة');
  }
  function onExitClick() { if (S.session) exitDialog(); else closeUI(); }

  function enterUI() {
    if (S.uiOn) return; build(); S.uiOn = true; S.tf = chartTf(); S.kind = 'column';
    bar.style.display = ''; document.body.classList.add('ix-replay-on'); applyHeight();
    tickClock(); clockT = setInterval(tickClock, 1000); refresh(); updatePrice(); markTopbar(true);
    setTimeout(() => { positionTrade(); updateMark(); }, 80);
  }
  function applyHeight() { document.documentElement.style.setProperty('--rp-bar-h', (S.collapsed ? 129 : 187) + 'px'); }
  function closeUI() {
    if (!S.uiOn) return; pause(); endSelect(); closeMenu(); S.uiOn = false;
    document.body.classList.remove('ix-replay-on', 'ix-replay-short'); if (bar) bar.style.display = 'none';
    if (overlay) overlay.querySelectorAll('.rp-vline,.rp-cap,.rp-dim,.rp-scissor').forEach(n => n.style.display = 'none');
    if (trade) trade.style.display = 'none'; clearInterval(clockT); markTopbar(false);
  }
  function markTopbar(on) {   // دائرة سوداء بأيقونة ◀◀ بجانب «تداول»
    try {
      const tb = document.querySelector('#ixTopBar [data-ix="trade"]'); if (!tb) return;
      let d = tb.querySelector('.rp-trade-dot');
      if (on && !d) { d = el('span', 'rp-trade-dot', '<svg width="12" height="12" viewBox="0 0 24 24" fill="#fff"><path d="M11 5L3 12l8 7zM21 5l-8 7 8 7z"/></svg>'); tb.appendChild(d); }
      if (!on && d) d.remove();
    } catch (e) {}
  }

  function open() {
    if (S.uiOn) return;
    if (!host()) { toast('محرك الإعادة غير محمّل', true); return; }
    const saved = loadSaved();
    if (saved && saved.time) { resumeDialog(saved); return; }
    enterUI(); beginSelect();
  }
  function toggle() { if (S.uiOn) onExitClick(); else open(); }

  let rafId = 0;
  function onLayout() { cancelAnimationFrame(rafId); rafId = requestAnimationFrame(() => { if (!S.uiOn) return; positionTrade(); updateMark(); }); }
  function init() {
    window.addEventListener('resize', onLayout); bindClock();
    const sel = $('timeframeSelect'); if (sel) sel.addEventListener('change', () => setTimeout(onChartTfChanged, 0));
    const wait = setInterval(() => {
      try { if (global.chart && global.chart.timeScale) { global.chart.timeScale().subscribeVisibleLogicalRangeChange(onLayout); clearInterval(wait); } } catch (e) {}
    }, 300);
    document.addEventListener('keydown', e => { if (!S.uiOn || e.target.closest && e.target.closest('input,textarea,select')) return; if (e.key === ' ' && S.session && !e.ctrlKey) { e.preventDefault(); S.playing ? pause() : play(); } });
  }

  global.TVReplay = {
    open, close: closeUI, toggle, isActive: () => S.uiOn, hasSession: () => !!S.session,
    getState: () => ({ uiOn: S.uiOn, playing: S.playing, speed: S.speed, tf: S.tf, auto: S.auto, kind: S.kind, selecting: S.selecting, session: S.session }),
    _pure: pure
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})(typeof window !== 'undefined' ? window : globalThis);
