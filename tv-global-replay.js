/* =========================================================================
   tv-global-replay.js — GlobalReplayController
   ساعة Replay مركزية واحدة مشتركة بين كل لوحات الشارت (1 → 16).

   المبادئ (من وثيقة «مقارنة الشارتات وربطها بـ Bar Replay»):
   • الحالة الوحيدة المشتركة = نقطة القطع الزمنية T (Timestamp بالثواني UTC).
     لا Index ولا رقم شمعة: كل لوحة تحسب بنفسها آخر شمعة «مكتملة» عند T.
   • شمعة (time=t) بإطار m دقيقة ظاهرة فقط إذا اكتملت: bucketEnd(t, m) <= T.
     هذا يمنع أي شمعة/إغلاق/high/low مستقبلي في كل اللوحات.
   • مؤقت واحد فقط (setTimeout) لكل الجلسة، وليس مؤقتاً لكل لوحة.
   • زر «خطوة» يحرّك الساعة العامة بمقدار stepMin دقيقة، لا شمعة لكل لوحة.
   • الـ Controller لا يعرف شيئاً عن الرسم: المشاركون (participants) يسجّلون أنفسهم
     ويستقبلون applyCutoff(T). هذا الملف نقي (بلا DOM) فيُختبر في Node.
   ========================================================================= */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else root.TVGlobalReplay = factory(root);
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  /* ---------------------------------------------------------- دوال نقية */
  // نهاية الفترة (نفس اتفاقية tv-aggregate.js: UTC، الأسبوع يبدأ الاثنين، الشهر من اليوم 1)
  function bucketEnd(start, minutes) {
    if (minutes === 10080) return start + 7 * 86400;
    if (minutes === 43200) { const d = new Date(start * 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000; }
    if (minutes === 1440) return start + 86400;
    return start + minutes * 60;
  }
  // آخر فهرس لشمعة مكتملة عند T (المصفوفة مرتبة تصاعدياً بـ time). -1 إن لم توجد.
  function lastCompleteIdx(arr, tfMin, T) {
    if (!arr || !arr.length || T == null) return -1;
    let lo = 0, hi = arr.length - 1, r = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (bucketEnd(arr[m].time, tfMin) <= T) { r = m; lo = m + 1; } else hi = m - 1;
    }
    return r;
  }
  // آخر فهرس time <= t (للبحث بالوقت الصريح، كما في المقارنات)
  function lastIdxAtOrBefore(arr, t) {
    if (!arr || !arr.length || t == null || t < arr[0].time) return -1;
    let lo = 0, hi = arr.length - 1, r = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (arr[m].time <= t) { r = m; lo = m + 1; } else hi = m - 1; }
    return r;
  }
  // الشمعة التي «تحتوي» الوقت t (open <= t < end) أو null عند الفجوات — لا نخترع شمعة
  function barContaining(arr, tfMin, t) {
    const i = lastIdxAtOrBefore(arr, t);
    if (i < 0) return null;
    return t < bucketEnd(arr[i].time, tfMin) ? arr[i] : null;
  }

  const DEFAULT_SPEEDS = [0.1, 0.3, 1, 3, 5, 10];

  /* ---------------------------------------------------------- المتحكم */
  class GlobalReplayController {
    constructor(env) {
      env = env || {};
      this._set = env.setTimeout || ((fn, ms) => setTimeout(fn, ms));
      this._clr = env.clearTimeout || (id => clearTimeout(id));
      this.s = { active: false, time: null, startTime: null, playing: false, speed: 1, stepMin: 1, kind: null, label: '' };
      this.parts = new Map();       // id -> participant
      this.subs = new Set();
      this._timer = null;
      this._applying = false; this._pendingT = null; this._waiters = [];
      this._busy = false;
    }

    /* ---- اشتراكات */
    subscribe(fn) { this.subs.add(fn); return () => this.subs.delete(fn); }
    _emit(type, extra) {
      const evt = Object.assign({ type, state: this.getState() }, extra || {});
      this.subs.forEach(fn => { try { fn(evt); } catch (e) { if (root.console) console.error('[GlobalReplay] subscriber', e); } });
    }
    getState() { return Object.assign({}, this.s); }
    get active() { return this.s.active; }
    get time() { return this.s.time; }

    /* ---- المشاركون: { applyCutoff(T,info), ensureAhead(T), endTime(), onStop() } */
    register(id, p) { this.parts.set(id, p); return () => this.parts.delete(id); }
    unregister(id) { this.parts.delete(id); }

    // تطبيق T على كل المشاركين. إن وصل T جديد أثناء تطبيق قائم، يُدمج (آخر قيمة تفوز) بلا تزاحم.
    _apply(T, info) {
      if (this._applying) { this._pendingT = { T, info }; return new Promise(res => this._waiters.push(res)); }
      this._applying = true;
      const run = async (t, inf) => {
        const jobs = [];
        this.parts.forEach((p, id) => {
          if (p && typeof p.applyCutoff === 'function') {
            try { const r = p.applyCutoff(t, inf || {}); if (r && typeof r.then === 'function') jobs.push(r.catch(e => { if (root.console) console.error('[GlobalReplay] ' + id, e); })); }
            catch (e) { if (root.console) console.error('[GlobalReplay] ' + id, e); }
          }
        });
        if (jobs.length) await Promise.all(jobs);
      };
      return (async () => {
        try {
          await run(T, info);
          while (this._pendingT) { const n = this._pendingT; this._pendingT = null; await run(n.T, n.info); }
        } finally {
          this._applying = false;
          const w = this._waiters; this._waiters = []; w.forEach(f => f());
        }
      })();
    }
    // إعادة تطبيق الوقت الحالي (بعد تغيير رمز/فاصل/تخطيط) دون تغيير الساعة
    reapply(info) { if (!this.s.active) return Promise.resolve(); return this._apply(this.s.time, Object.assign({ force: true, reason: 'reapply' }, info || {})); }

    async _ensureAhead(T) {
      const jobs = [];
      this.parts.forEach(p => { if (p && typeof p.ensureAhead === 'function') { try { const r = p.ensureAhead(T); if (r && typeof r.then === 'function') jobs.push(r.catch(() => {})); } catch (e) {} } });
      if (jobs.length) await Promise.all(jobs);
    }
    // أبعد وقت تتوفر عنده بيانات في أي مشارك (null = غير معروف → لا قيد)
    limit() {
      let m = null;
      this.parts.forEach(p => { if (p && typeof p.endTime === 'function') { let e = null; try { e = p.endTime(); } catch (er) {} if (e != null && (m == null || e > m)) m = e; } });
      return m;
    }

    /* ---- الجلسة */
    async start(T, opts) {
      opts = opts || {};
      this.pause();
      if (opts.stepMin) this.s.stepMin = opts.stepMin;
      if (opts.speed) this.s.speed = opts.speed;
      this.s.active = true; this.s.time = T; this.s.startTime = opts.startTime != null ? opts.startTime : T;
      this.s.kind = opts.kind || this.s.kind || 'column'; this.s.label = opts.label || '';
      this._emit('start');
      await this._apply(T, { force: true, reason: 'start' });
      this._emit('time');
      return true;
    }
    async seek(T, info) {
      if (!this.s.active) return false;
      this.s.time = T;
      await this._apply(T, Object.assign({ reason: 'seek' }, info || {}));
      this._emit('time');
      return true;
    }
    // خطوة واحدة للساعة العامة. تُرجع false عند نهاية البيانات المتاحة.
    async step(n) {
      if (!this.s.active || this._busy) return false;
      this._busy = true;
      try {
        n = n || 1;
        const target = this.s.time + n * this.s.stepMin * 60;
        await this._ensureAhead(target);
        const lim = this.limit();
        if (lim != null && target > lim + this.s.stepMin * 60) return false; // لا بيانات أبعد من هذا في أي لوحة
        this.s.time = target;
        await this._apply(target, { reason: 'step' });
        this._emit('time');
        return true;
      } finally { this._busy = false; }
    }
    play() {
      if (!this.s.active || this.s.playing) return false;
      this.s.playing = true; this._emit('play');
      const loop = async () => {
        if (!this.s.playing) return;
        const t0 = Date.now();
        const ok = await this.step(1);
        if (!this.s.playing) return;
        if (!ok) { this.pause(); this._emit('end'); return; }
        const delay = Math.max(0, Math.round(1000 / this.s.speed) - (Date.now() - t0));
        this._timer = this._set(loop, delay);
      };
      this._timer = this._set(loop, 0);
      return true;
    }
    pause() {
      if (this._timer != null) { this._clr(this._timer); this._timer = null; }
      if (this.s.playing) { this.s.playing = false; this._emit('pause'); }
    }
    setSpeed(x) { x = Number(x); if (!(x > 0)) return; this.s.speed = x; this._emit('speed'); }
    setStepMin(m) { m = Number(m); if (!(m > 0)) return; this.s.stepMin = m; this._emit('stepMin'); }
    stop() {
      this.pause();
      const was = this.s.active;
      this.s.active = false; this.s.time = null; this.s.startTime = null; this.s.label = '';
      if (was) this.parts.forEach(p => { try { p && p.onStop && p.onStop(); } catch (e) {} });
      this._emit('stop');
    }

    /* ---- حفظ/استعادة (الجلسة تُستعاد متوقفة دائماً) */
    serialize() { const s = this.s; return { active: s.active, time: s.time, startTime: s.startTime, speed: s.speed, stepMin: s.stepMin, kind: s.kind, label: s.label }; }
    restore(o) {
      if (!o || typeof o !== 'object' || !o.active || !isFinite(o.time)) return false;
      this.s = { active: true, time: Number(o.time), startTime: isFinite(o.startTime) ? Number(o.startTime) : Number(o.time), playing: false, speed: o.speed > 0 ? Number(o.speed) : 1, stepMin: o.stepMin > 0 ? Number(o.stepMin) : 1, kind: o.kind || 'column', label: o.label || '' };
      this._emit('restore');
      return true;
    }
  }

  const api = { GlobalReplayController, bucketEnd, lastCompleteIdx, lastIdxAtOrBefore, barContaining, DEFAULT_SPEEDS };

  /* ---------------------------------------------------------- ربط المتصفح */
  if (typeof window !== 'undefined' && root === window) {
    const ctl = new GlobalReplayController();
    api.controller = ctl;
    window.TVGlobalReplay = api;
    window.GlobalReplayController = ctl;           // الاسم المطلوب في الوثيقة: المدير المركزي الوحيد
    // backtest.js يقرأها لتحديد آخر شمعة مكتملة عند تغيير الفاصل أثناء Replay
    Object.defineProperty(window, '__replayCutoff', { configurable: true, get() { return ctl.s.active ? ctl.s.time : null; } });
    // حفظ تلقائي لحالة الساعة (الوقت/السرعة/الخطوة) — يُستعاد متوقفاً
    const KEY = 'ix_global_replay_v1';
    let saveT = null;
    ctl.subscribe(e => {
      if (e.type === 'play' || e.type === 'time' && !e.state.playing || e.type === 'pause' || e.type === 'speed' || e.type === 'stepMin' || e.type === 'start' || e.type === 'stop') {
        clearTimeout(saveT);
        saveT = setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify(ctl.serialize())); } catch (er) {} }, 150);
      } else if (e.type === 'time' && e.state.playing) {   // أثناء التشغيل: حفظ دوري خفيف
        if (!ctl._lastSave || Date.now() - ctl._lastSave > 1500) { ctl._lastSave = Date.now(); try { localStorage.setItem(KEY, JSON.stringify(ctl.serialize())); } catch (er) {} }
      }
    });
    api.loadSaved = function () { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { return null; } };
    api.clearSaved = function () { try { localStorage.removeItem(KEY); } catch (e) {} };
  }
  return api;
});
