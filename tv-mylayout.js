/* =========================================================================
   tv-mylayout.js — نافذة «My Layout»: شبكة التخطيطات 1→16 + قسم SYNC IN LAYOUT
   تُبنى داخل قائمة الشريط العلوي الحالية (Menus) دون تغيير الشريط نفسه.
   المقاسات المرجعية (فيديو 1728×1080): عرض 594، أيقونة 30، تباعد 52، صف 53، Toggle 56×30.
   ========================================================================= */
(function (global) {
  'use strict';
  const SYNC_ROWS = [['symbol', 'Symbol'], ['interval', 'Interval'], ['range', 'Date range'], ['crosshair', 'Crosshair'], ['drawings', 'Drawings']];
  const el = (t, c, h) => { const e = document.createElement(t); if (c) e.className = c; if (h != null) e.innerHTML = h; return e; };

  function build(m, hooks) {
    hooks = hooks || {};
    const M = global.MultiChart, TL = global.TVLayouts;
    m.classList.add('ml-window');
    if (!M || !TL) { m.appendChild(el('div', 'ml-empty', 'نظام التخطيطات غير محمّل.')); return; }
    const rows = el('div', 'ml-grid'); const items = {};
    const mark = () => Object.keys(items).forEach(k => items[k].classList.toggle('ml-cur', k === M.layout));
    TL.groups.forEach(g => {
      const r = el('div', 'ml-row'); r.appendChild(el('span', 'ml-cnt', String(g.count)));
      g.keys.forEach(key => {
        const b = el('button', 'ml-item', TL.previewSVG(key, 30, 30)); b.type = 'button';
        b.dataset.layout = key; b.title = g.count + (g.count === 1 ? ' شارت' : ' شارتات') + (TL.EST_COUNTS.indexOf(g.count) >= 0 ? ' (توزيع تقديري)' : '');
        b.addEventListener('click', e => { e.stopPropagation(); M.setLayout(key); mark(); if (hooks.onLayout) hooks.onLayout(key); });   // النافذة تبقى مفتوحة
        items[key] = b; r.appendChild(b);
      });
      rows.appendChild(r);
    });
    m.appendChild(rows); mark();
    const h = el('div', 'ml-sync-title', 'SYNC IN LAYOUT'); m.appendChild(h);
    SYNC_ROWS.forEach(([name, label]) => {
      const r = el('div', 'ml-sync-row'); r.appendChild(el('span', 'ml-sync-lbl', label));
      const t = el('button', 'ml-tog' + (M.getSync(name) ? ' on' : '')); t.type = 'button'; t.dataset.sync = name; t.setAttribute('role', 'switch'); t.setAttribute('aria-checked', String(M.getSync(name)));
      t.addEventListener('click', e => { e.stopPropagation(); const v = !M.getSync(name); M.setSync(name, v); t.classList.toggle('on', v); t.setAttribute('aria-checked', String(v)); });
      r.appendChild(t); m.appendChild(r);
    });
    // تحديث التحديد إن تغيّر التخطيط من خارج النافذة
    const onCh = () => mark(); window.addEventListener('mcLayoutChanged', onCh);
    const obs = new MutationObserver(() => { if (!document.body.contains(m)) { window.removeEventListener('mcLayoutChanged', onCh); obs.disconnect(); } });
    obs.observe(document.body, { childList: true });
  }
  global.TVMyLayout = { build, SYNC_ROWS };
})(window);
