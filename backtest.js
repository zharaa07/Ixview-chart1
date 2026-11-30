let currentBacktestTime = null;

let visibleData = [];

let isBacktest = false;
let loadedStart = 0;
const CHUNK_SIZE = 2000;

let backtestStartTime = null;

let allData = [];
let originalData = [];

let currentIndex = 0;
let playInterval = null;

// Exposes this script's otherwise-inaccessible top-level `let` state to
// other scripts (multichart.js) loaded after this one — needed for
// cross-chart crosshair/time sync and Synchronized Replay. Since this is a
// plain closure over the variables above (not a snapshot), callers always
// see the current live values.
window.getBacktestState = function () {
    return { allData, visibleData, currentIndex, currentBacktestTime, isBacktest };
};

window.chart = LightweightCharts.createChart(
    document.getElementById("chart"),
    {
        autoSize: true,

crosshair: {
    mode: LightweightCharts.CrosshairMode.Normal
},

      layout: {
    background: {
        color: "#ffffff"
    },
    textColor: "#131722"
},

timeScale: {
    timeVisible: true,
    secondsVisible: false,
    borderColor: "rgba(255,255,255,0.2)",
    rightOffset: 20
},

        grid: {
    vertLines: {
        color: "rgba(0,0,0,0.06)"
    },
    horzLines: {
        color: "rgba(0,0,0,0.06)"
    }
}
    }
);

window.chart.applyOptions({
    layout: {
        attributionLogo: false
    }
});

window.candleSeries =
    window.chart.addSeries(
        LightweightCharts.CandlestickSeries,
        {
            upColor: '#26A69A',
            downColor: '#EF5350',
            borderUpColor: '#26A69A',
            borderDownColor: '#EF5350',
            wickUpColor: '#26A69A',
            wickDownColor: '#EF5350'
        }
    );
const SYMBOL_PRECISION = {
  XAUUSD: 2, XAGUSD: 3, EURUSD: 5, GBPUSD: 5, USDJPY: 3,
  AUDUSD: 5, USDCAD: 5, USDCHF: 5, NZDUSD: 5,
  BTCUSD: 2, NAS100: 1, US30: 1, OIL: 2
};
window.SYMBOL_PRECISION = SYMBOL_PRECISION; // متاحة لـ multichart.js لتطبيقها على شاشات المقارنة أيضاً
function applySymbolPrecision(symbol, targetSeries) {
  const p = SYMBOL_PRECISION[symbol];
  if (p == null) return;
  (targetSeries || candleSeries).applyOptions({ priceFormat: { type: 'price', precision: p, minMove: 1 / Math.pow(10, p) } });
}

// يعرض آخر ~120 شمعة فقط بمجال الرؤية الأولي، بدل ضغط كل البيانات
// المحمّلة (حتى 5000 شمعة) بمجال رؤية واحد كما كانت تفعله fitContent().
// هذا يطابق سلوك TradingView الافتراضي عند فتح أي رمز لأول مرة.
function applyDefaultChartView(chart, totalBars) {
    const DEFAULT_VISIBLE_BARS = 120;
    // نقرأ rightOffset الفعلي المضبوط حالياً بالشارت (من نافذة الإعدادات،
    // افتراضياً 20) بدل هامش ثابت صغير — هذا بالضبط ما يجعل المساحة
    // المستقبلية تتناسب تلقائياً مع الفريم: 20 شمعة فارغة تعني عدة ساعات
    // بفريم 1 دقيقة، وعدة أسابيع بفريم يومي، وهكذا — لأن الوحدة "شمعة"
    // وليست وقتاً ثابتاً.
    let rightOffsetBars = 20;
    try {
        const opts = chart.options();
        if (opts && opts.timeScale && typeof opts.timeScale.rightOffset === 'number') {
            rightOffsetBars = opts.timeScale.rightOffset;
        }
    } catch (e) {}
    // مواضع الفراغ (الفجوات الزمنية) تُزيح ترقيم المحور: نحسب النطاق بحيث يضم آخر ١٢٠ شمعة فعلاً
    const gapped = window.TVGaps ? window.TVGaps.viewRange(chart, totalBars, DEFAULT_VISIBLE_BARS, rightOffsetBars) : null;
    const from = gapped ? gapped.from : Math.max(0, totalBars - DEFAULT_VISIBLE_BARS);
    const to = gapped ? gapped.to : totalBars + rightOffsetBars;
    try { chart.timeScale().setVisibleLogicalRange({ from, to }); } catch (e) {}
}

// يُستدعى من زر "Reset Chart View" — يحدد الشارت النشط حالياً (الرئيسي أو
// أي شاشة مقارنة) ويعيد ضبط تكبيره/إزاحته فقط، دون المساس بأي شارت آخر.
window.resetActiveChartView = function() {
    const active = (window.MultiChart && window.MultiChart.getActivePane) ? window.MultiChart.getActivePane() : null;
    if (!active || active.isPrimary) {
        if (primaryInitialViewState) {
            try { window.chart.timeScale().setVisibleLogicalRange(primaryInitialViewState); return; } catch (e) {}
        }
        applyDefaultChartView(window.chart, isBacktest ? currentIndex : allData.length); // احتياطي فقط لو لم تُلتقَط اللقطة لأي سبب
    } else if (active.chart) {
        if (active._initialViewState) {
            try { active.chart.timeScale().setVisibleLogicalRange(active._initialViewState); return; } catch (e) {}
        }
        const len = active.allData ? active.allData.length : 0;
        applyDefaultChartView(active.chart, len);
    }
};

function convertTimeframe(
    data,
    minutes
) {
    
    let result = [];
    
    let bucket = null;
    let bucketKey = null;
    
    function keyFor(time, minutes) {
        
        const d = new Date(time * 1000);
        
        if (minutes === 1440) {
            return Date.UTC(
                d.getUTCFullYear(),
                d.getUTCMonth(),
                d.getUTCDate()
            ) / 1000;
        }
        
        if (minutes === 10080) {
            const day = d.getUTCDay();
            const diffToMonday = (day + 6) % 7;
            const monday = new Date(
                Date.UTC(
                    d.getUTCFullYear(),
                    d.getUTCMonth(),
                    d.getUTCDate() - diffToMonday
                )
            );
            return monday.getTime() / 1000;
        }
        
        if (minutes === 43200) {
            return Date.UTC(
                d.getUTCFullYear(),
                d.getUTCMonth(),
                1
            ) / 1000;
        }
        
        const tfSec = minutes * 60;
        return Math.floor(time / tfSec) * tfSec;
    }
    
    data.forEach(candle => {
        
        const time = keyFor(candle.time, minutes);
        
        if (
            bucketKey !== time
        ) {
            
            if (bucket)
                result.push(bucket);
            
            bucket = {
                
                time: time,
                
                open: candle.open,
                
                high: candle.high,
                
                low: candle.low,
                
                close: candle.close,
                
                volume: candle.volume || 0
                
            };
            
            bucketKey = time;
            
        } else {
            
            bucket.high =
                Math.max(
                    bucket.high,
                    candle.high
                );
            
            bucket.low =
                Math.min(
                    bucket.low,
                    candle.low
                );
            
            bucket.volume += candle.volume || 0;
            
            bucket.close =
                candle.close;
            
        }
        
    });
    
    if (bucket)
        result.push(bucket);
    
    return result;
    
}

document
    .getElementById("backtestBtn")
    .onclick = () => {
        
        document
            .getElementById("backtestModal")
            .style.display = "block";
        
    };
    
    function closeBacktestModal() {
    document.getElementById("backtestModal").style.display = "none";
}
document.getElementById("backtestModalClose").onclick = closeBacktestModal;
document.getElementById("backtestModal").addEventListener("click", (e) => {
    if (e.target.id === "backtestModal") closeBacktestModal();
});
document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && document.getElementById("backtestModal").style.display === "block") {
        closeBacktestModal();
    }
});

document
    .getElementById("startBacktest")
    .onclick = async () => {
            
            const value =
                document
                .getElementById("startDate")
                .value;
            
            if (!value)
                return;
            
            const selectedYear =
                new Date(value)
                .getFullYear();
            
            document
                .getElementById(
                    "exitBacktestBtn"
                )
                .classList.remove(
                    "hidden"
                );
            
            
            isBacktest = true;

document
    .getElementById(
        "backtestModal"
    )
    .style.display = "none";

document
    .getElementById(
        "loading"
    )
    .style.display = "flex";

const targetTime =
    Math.floor(
        new Date(value).getTime() / 1000
    );

const tf =
    Number(
        document.getElementById(
            "timeframeSelect"
        ).value
    );

let historyCandles = 5000;

if (tf === 1440)
    historyCandles = 1000;

if (tf === 10080)
    historyCandles = 300;

if (tf === 43200)
    historyCandles = 120;

// تحميل مباشر حول التاريخ المطلوب فقط — بدل تحميل كل السنوات من
// startYear إلى 2025، نحمّل فقط ما يلزم من سنوات (خلفاً وأماماً) حتى
// نضمن historyCandles قبل نقطة البداية و200 بعدها، بغض النظر عن كون
// التاريخ سنة 2005 أو 2024.
dataStream = new TVDataEngine.SymbolDataStream(
    document.getElementById("pairSelect").value
);
originalData = await dataStream.loadAroundDate(targetTime, historyCandles * (tf === 1 ? 1 : Math.max(1, tf)), 200 * (tf === 1 ? 1 : Math.max(1, tf)));

if (tf !== 1)
{
    allData =
        convertTimeframe(
            originalData,
            tf
        );
} else {
    allData = originalData;
}

const index =
    allData.findIndex(
        c =>
        c.time >= targetTime
    );

// إخفاء شاشة التحميل — كانت الدالة القديمة loadAllYears تُخفيها
// بنفسها بنهايتها، وبعد استبدالها بـ loadAroundDate الجديدة لم يعد
// شيء يُخفيها، فتبقى ظاهرة للأبد رغم نجاح التحميل فعلياً.
document.getElementById("loading").style.display = "none";

if (index === -1) {
    
    alert("Date not found — قد لا تتوفر بيانات لهذا الرمز بهذا التاريخ");
    
    return;
    
}

currentIndex = index;
        
        currentBacktestTime =
    allData[index].time;
        
        backtestStartTime =
            allData[index].time;
        
const start =
    Math.max(
        0,
        currentIndex - historyCandles
    );
    
candleSeries.setData(
    allData.slice(
        start,
        currentIndex + 1
    )
);
        
        document
            .getElementById("backtestControls")
            .classList.remove("hidden");
        
        document
            .getElementById("backtestModal")
            .style.display = "none";
        
    };

document
    .getElementById("prevBtn")
    .onclick = () => {
        
        if (currentIndex <= 1)
            return;
        
        currentIndex--;
        
        currentBacktestTime =
    allData[currentIndex].time;
        
const start =
    Math.max(
        0,
        currentIndex - 5000
    );

candleSeries.setData(
    allData.slice(
        start,
        currentIndex + 1
    )
);
        
    };

document
    .getElementById("nextBtn")
    .onclick = () => {
        
        if (
            currentIndex <
            allData.length - 1
        )
        {
            currentIndex++;
            
            candleSeries.update(
                allData[currentIndex]
            );
        }
        
        currentBacktestTime =
            allData[currentIndex].time;
    };

document
    .getElementById("playBtn")
    .onclick = () => {
        
        clearInterval(
            playInterval
        );
        currentBacktestTime =
    allData[currentIndex].time;
    
        document
            .getElementById("playBtn")
            .classList.add("activeBtn");
        
        document
            .getElementById("pauseBtn")
            .classList.remove("activeBtn");
        
        const speed =
            Number(
                document
                .getElementById(
                    "speedSelect"
                ).value
            );
        
        playInterval =
            setInterval(() => {
                
                if (
                    currentIndex <
                    allData.length - 1
                ) {
                    
                    currentIndex++;
                    
                    candleSeries.update(
                        allData[currentIndex]
                    );
                    
window.chart.timeScale().scrollToRealTime();

                    currentBacktestTime =
    allData[currentIndex].time;
                    
                }
                
            }, speed);
        
    };

document
    .getElementById("pauseBtn")
    .onclick = () => {
        
        clearInterval(
            playInterval
        );
        
        document
            .getElementById("pauseBtn")
            .classList.add("activeBtn");
        
        document
            .getElementById("playBtn")
            .classList.remove("activeBtn");
        
    };

document
    .getElementById("exitBacktestBtn")
    .onclick = () => {
        
        document
    .getElementById(
        "exitBacktestBtn"
    )
    .classList.add(
        "hidden"
    );
        
        clearInterval(
            playInterval
        );
        
        currentIndex =
            allData.length;
        
     candleSeries.setData(
    allData.slice(-5000)
);
       
       isBacktest = false;
        
        document
            .getElementById("backtestControls")
            .classList.add("hidden");
        
        document
            .getElementById("playBtn")
            .classList.remove("activeBtn");
        
        document
            .getElementById("pauseBtn")
            .classList.remove("activeBtn");
        
        backtestStartTime =
            null;
        
     applyDefaultChartView(window.chart, allData.length);
        
    };
    


document.getElementById("timeframeSelect").onchange = () => {
        const selEl = document.getElementById("timeframeSelect");
        if (selEl.value === 'custom') {
            const mins = promptCustomTimeframe();
            if (mins == null) { selEl.value = '1'; return; }
            selEl.value = String(mins);
        }
        if (selEl.value.startsWith('tick') || selEl.value.startsWith('sec')) {
            alert('هذا الفريم غير مدعوم حالياً — يتطلب مصدر بيانات Tick/ثانوي غير متوفر بالمشروع.');
            selEl.value = '1';
            return;
        }
        
        function promptCustomTimeframe() {
    const val = prompt('أدخل الفريم بالدقائق (مثال: 90 لفريم 90 دقيقة):', '');
    const mins = parseInt(val, 10);
    if (!val || isNaN(mins) || mins <= 0) return null;
    const sel = document.getElementById('timeframeSelect');
    let opt = sel.querySelector('option[value="' + mins + '"]');
    if (!opt) {
        opt = document.createElement('option');
        opt.value = String(mins);
        opt.textContent = mins + 'm (Custom)';
        sel.appendChild(opt);
    }
    return mins;
}
        
if (window.__mcSyncingLabelOnly) return; // ← حدث مزامنة عرض فقط، وليس اختياراً حقيقياً
if (window.MultiChart && !window.MultiChart.isPrimaryActive() && !window.__mcForcePrimary) return;

const tf =
    Number(
        document
        .getElementById(
            "timeframeSelect"
        ).value
    );

if (window.MultiChart && window.MultiChart.panes[0]) {
    window.MultiChart.panes[0].timeframe = tf;
}

allData =
    convertTimeframe(
        originalData,
        tf
    );
            
            loadedStart =
    Math.max(
        0,
        allData.length - CHUNK_SIZE
    );

visibleData =
    allData.slice(
        loadedStart
    );
        
if (
    isBacktest
) {
            
   // Replay: الشمعة التي «تحتوي» الوقت الحالي (آخر شمعة time <= الوقت الحالي) —
   // البحث القديم (>=) كان يختار الشمعة التالية فيكشف بيانات مستقبلية عند تغيير الفاصل.
   let index = -1;
   // نقطة القطع العامة (GlobalReplayController): آخر شمعة «مكتملة» عند T — لا تُكشف شمعة جارية/مستقبلية
   if (window.__replayCutoff != null && window.TVGlobalReplay) {
       index = window.TVGlobalReplay.lastCompleteIdx(allData, tf, window.__replayCutoff);
   } else {
       for (let i = allData.length - 1; i >= 0; i--) {
           if (allData[i].time <= currentBacktestTime) { index = i; break; }
       }
   }
            
            if (
                index === -1
            ) {
                index = 0;
            }
            
            currentIndex =
                index;
            currentBacktestTime = allData[index] ? allData[index].time : currentBacktestTime;
            
        const start =
    Math.max(
        0,
        currentIndex - 5000
    );

candleSeries.setData(
    allData.slice(
        start,
        currentIndex + 1
    )
);
            
        }
        
        else {
            
            currentIndex =
                allData.length;
            
   candleSeries.setData(
    visibleData
);


            
        }
        
applyDefaultChartView(window.chart, isBacktest ? currentIndex : allData.length);

if (window.MultiChart && !window.__mcForcePrimary) {
    window.MultiChart.broadcastTimeframeFromPane(window.MultiChart.panes[0]);
}

};
let primaryInitialViewState = null; // لقطة حرفية لحالة العرض لحظة أول فتح فعلي للموقع — لا تُكتب فوقها لاحقاً أبداً

let dataStream = null; // TVDataEngine.SymbolDataStream النشطة حالياً

window.onload = () => {
    
    loadSymbolLazy(
        document
        .getElementById("pairSelect")
        .value
    );
    
};

document.getElementById("pairSelect").onchange = () => {
    if (window.__mcSyncingLabelOnly) return; // ← حدث مزامنة عرض فقط (تفعيل شارت)، وليس اختياراً حقيقياً من المستخدم
    if (window.MultiChart && !window.MultiChart.isPrimaryActive() && !window.__mcForcePrimary) return;
    if (window.MultiChart && window.MultiChart.panes[0]) {
        window.MultiChart.panes[0].pair = document.getElementById("pairSelect").value;
    }
    if (window.__replayCutoff != null && window.TVReplayHost) {
        // أثناء Replay: الرمز الجديد يُحمَّل حتى نقطة Replay العامة، لا من الحاضر، ولا يتغير وقت الجلسة
        applySymbolPrecision(document.getElementById("pairSelect").value);
        window.TVReplayHost.reloadAtCutoff().then(function (r) {
            if (r && !r.ok && window.MultiChart && window.MultiChart.panes[0]) window.MultiChart.panes[0]._setStatus && window.MultiChart.panes[0]._setStatus('لا توجد بيانات لهذا الرمز عند وقت Replay الحالي');
        });
        if (window.MultiChart && !window.__mcForcePrimary) window.MultiChart.broadcastSymbolFromPane(window.MultiChart.panes[0]);
        return;
    }
    loadSymbolLazy(document.getElementById("pairSelect").value);
    applySymbolPrecision(document.getElementById("pairSelect").value);
    if (window.MultiChart && !window.__mcForcePrimary) {
        window.MultiChart.broadcastSymbolFromPane(window.MultiChart.panes[0]);
    }
};

// التحميل الجديد الكسول — يستبدل loadAllYears/loadYear القديمين بالكامل.
let loadSeq = 0; // رقم آخر طلب تحميل — يمنع أن يكتب تحميل قديم متأخر فوق بيانات الأصل الأحدث
function showDataNotice(msg) {
    let n = document.getElementById("tvDataNotice");
    if (!n) {
        n = document.createElement("div"); n.id = "tvDataNotice";
        n.style.cssText = "position:fixed;top:70px;left:50%;transform:translateX(-50%);z-index:9999;background:#1e222d;color:#ffb74d;border:1px solid #ffb74d;border-radius:6px;padding:8px 14px;font:13px sans-serif;direction:rtl;max-width:90vw;text-align:center";
        document.body.appendChild(n);
    }
    n.textContent = msg; n.style.display = msg ? "block" : "none";
    clearTimeout(n._t); if (msg) n._t = setTimeout(() => { n.style.display = "none"; }, 9000);
}
async function loadSymbolLazy(pair) {
    const mySeq = ++loadSeq;
    const loadingEl = document.getElementById("loading");
    loadingEl.style.display = "flex";
    showDataNotice("");
    applySymbolPrecision(pair);

    let stream, data;
    try {
        stream = new TVDataEngine.SymbolDataStream(pair);
        data = await stream.loadInitial(2000);
    } catch (e) {
        console.error("[loadSymbolLazy]", pair, e);
        data = []; stream = null;
    }
    if (mySeq !== loadSeq) return; // تبديل أحدث بدأ أثناء الانتظار: تجاهل هذه النتيجة تماماً

    if (!data.length) {
        // لا بيانات لهذا الأصل: أفرغ الشارت (لا تبقى شموع الأصل السابق) وأبلغ المستخدم
        dataStream = stream; originalData = []; allData = []; visibleData = []; currentIndex = 0; loadedStart = 0;
        candleSeries.setData([]);
        showDataNotice("لا توجد بيانات تاريخية للأصل " + pair + " في مجلد data. المتوقع اسم مثل data/DAT_MT_" + pair + "_M1_2020.csv (الفريمات M1…D1). افتح data-diagnostics.html?symbol=" + pair + " لمعرفة السبب.");
        loadingEl.style.display = "none";
        return;
    }

    dataStream = stream;
    originalData = data;

    // دقة ملفات الأصل (مثلاً M5): لا نبني إطاراً أصغر منها — نضبط الإطار تلقائياً على أقرب إطار ممكن
    const tfSel = document.getElementById("timeframeSelect");
    const baseMin = TVDataEngine.baseMinutes ? TVDataEngine.baseMinutes(pair) : 1;
    if (baseMin > 1 && tfSel) {
        const cur = Number(tfSel.value);
        if (cur < baseMin || (cur <= 1440 && cur % baseMin !== 0)) {
            const opt = Array.from(tfSel.options).map(o => Number(o.value)).filter(v => v >= baseMin && v % baseMin === 0).sort((x, y) => x - y)[0];
            if (opt) { tfSel.value = String(opt); showDataNotice("ملفات " + pair + " بدقة " + baseMin + " دقيقة — تم ضبط الإطار الزمني على " + opt + " دقيقة."); }
        }
    }

    const tf = Number(document.getElementById("timeframeSelect").value);

    allData = tf !== 1 ? convertTimeframe(originalData, tf) : originalData;

    currentIndex = allData.length;

    // loadedStart = مؤشر بداية الجزء المعروض حالياً من allData. البيانات
    // بين 0 وloadedStart موجودة بالذاكرة فعلاً (originalData/allData) لكن
    // غير معروضة بعد — تُكشف تدريجياً عند السحب للخلف بدون أي تحميل شبكة.
    loadedStart = Math.max(0, allData.length - 5000);
    visibleData = allData.slice(loadedStart);

    candleSeries.setData(visibleData);

setTimeout(() => {
    applyDefaultChartView(window.chart, visibleData.length);
    // يُلتقَط مرة واحدة فقط — أول استدعاء لـ loadSymbolLazy بعمر الصفحة
    // (window.onload). أي استدعاء لاحق (تغيير رمز) لن يكتب فوق هذي القيمة.
    if (!primaryInitialViewState) {
        try { primaryInitialViewState = window.chart.timeScale().getVisibleLogicalRange(); } catch (e) {}
    }
    document.getElementById("loading").style.display = "none";
}, 200);
}


document
    .getElementById(
        "loading"
    )
    .style.display = "none";

let loadingOlderChunk = false;

window.chart.timeScale().subscribeVisibleLogicalRangeChange(
    async range => {
        
        if (!range || isBacktest || !dataStream || loadingOlderChunk)
            return;
        
        if (range.from >= 100)
            return;
        
        loadingOlderChunk = true;
        
        try {
            
            if (loadedStart > 0) {
                
                // الحالة الصحيحة الأشيع: البيانات الأقدم موجودة أصلاً بالذاكرة
                // (نفس السنة المحمّلة) وغير معروضة فقط — نكشفها فوراً بدون
                // أي طلب شبكة. هذا بالضبط الجزء اللي كان مفقوداً ويسبب
                // القفز المباشر لسنة كاملة أقدم.
                const newStart = Math.max(0, loadedStart - CHUNK_SIZE);
                const olderChunk = allData.slice(newStart, loadedStart);
                
                visibleData = [...olderChunk, ...visibleData];
                loadedStart = newStart;
                
                // نحفظ النطاق الزمني المرئي ونستعيده بعد تغيير البيانات: يبقى نفس الجزء ظاهراً مهما كان
                // سلوك المكتبة مع الشموع المُضافة قبل الحالية (وبوجود مواضع الفراغ)
                let keepRange = null; try { keepRange = window.chart.timeScale().getVisibleRange(); } catch (e) {}
                candleSeries.setData(visibleData);
                if (keepRange) { try { window.chart.timeScale().setVisibleRange(keepRange); } catch (e) {} }
                
            } else if (!dataStream.exhaustedBackward) {
                
                // وصلنا فعلياً لبداية كل ما هو محمّل بالذاكرة — الآن فقط
                // نطلب سنة أقدم جديدة من الملفات.
                const ds = dataStream;
                const grew = await ds.loadOlderIfNeeded(0);
                if (ds !== dataStream) return; // تم تبديل الأصل أثناء التحميل: لا نخلط بيانات الأصل القديم
                
                if (grew) {
                    const tf = Number(document.getElementById("timeframeSelect").value);
                    originalData = dataStream.data;
                
                    const prevVisibleLen = visibleData.length;
                    allData = tf !== 1 ? convertTimeframe(originalData, tf) : originalData;
                    
                    // نكشف قدر CHUNK_SIZE واحد فقط من التاريخ المُضاف حديثاً،
                    // بدل عرض السنة الجديدة كاملة دفعة واحدة.
                    const revealStart = Math.max(0, allData.length - prevVisibleLen - CHUNK_SIZE);
                    const newVisible = allData.slice(revealStart);
                    const addedCount = newVisible.length - prevVisibleLen;
                    
                    visibleData = newVisible;
                    loadedStart = revealStart;
                    
                    let keepRange = null; try { keepRange = window.chart.timeScale().getVisibleRange(); } catch (e) {}
                    candleSeries.setData(visibleData);
                    if (keepRange) { try { window.chart.timeScale().setVisibleRange(keepRange); } catch (e) {} }
                }
            }
            
        } catch (err) {
            console.error('[DataEngine] فشل تحميل/كشف بيانات أقدم:', err);
        }
        
        loadingOlderChunk = false;
        
    }
);


// =====================================================================
// TVReplayHost — واجهة برمجية صغيرة لنظام Bar Replay (tv-replay.js).
// تعمل على نفس حالة محرك الريبلاي أعلاه (allData/currentIndex/isBacktest/
// currentBacktestTime) فتبقى كل الوحدات التي تقرأ getBacktestState()
// (multichart، التداول الورقي، العلامة المائية) تعمل دون تغيير.
// لا تُنشئ أي شمعة: كل ما يُعرض هو من بيانات الملفات التاريخية فقط،
// ولا تُرسل للسلسلة أي شمعة بعد currentIndex.
// =====================================================================
window.TVReplayHost = (function () {
    const MAX_VISIBLE = 5000;
    const MIN_BARS_AFTER = 100;   // أقل عدد شموع بعد نقطة البداية (للعشوائي)
    const MIN_BARS_BEFORE = 100;  // أقل عدد شموع قبل نقطة البداية (للعشوائي)

    function lastIdxAtOrBefore(arr, t) { let lo = 0, hi = arr.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (arr[m].time <= t) { r = m; lo = m + 1; } else hi = m - 1; } return r; }
    function firstIdxAtOrAfter(arr, t) { let lo = 0, hi = arr.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (arr[m].time >= t) { r = m; hi = m - 1; } else lo = m + 1; } return r; }
    function sel(id) { return document.getElementById(id); }
    function render() { candleSeries.setData(allData.slice(Math.max(0, currentIndex - MAX_VISIBLE), currentIndex + 1)); }
    function syncTimeframe(tf) {
        const selEl = sel('timeframeSelect');
        if (selEl) {
            if (!Array.from(selEl.options).some(o => o.value === String(tf))) { const o = document.createElement('option'); o.value = String(tf); o.textContent = tf + 'm'; selEl.appendChild(o); }
            selEl.value = String(tf);
        }
        if (window.MultiChart && window.MultiChart.panes && window.MultiChart.panes[0]) window.MultiChart.panes[0].timeframe = tf;
        try { if (window.MultiChart && window.MultiChart.broadcastTimeframeFromPane && !window.__mcForcePrimary) window.MultiChart.broadcastTimeframeFromPane(window.MultiChart.panes[0]); } catch (e) {}
    }
    function setLoading(on) { const l = sel('loading'); if (l) l.style.display = on ? 'flex' : 'none'; }
    function stopTimers() { clearInterval(playInterval); playInterval = null; }

    function yearBounds(pair) {
        let ys = null; try { ys = TVDataEngine.yearsOf(pair); } catch (e) {}
        if (!ys || !ys.length) return null;
        return { minYear: ys[0], maxYear: ys[ys.length - 1] };
    }

    // tfMin: الفاصل (دقائق). pickIndex(allData) اختياري لاختيار الشمعة (عشوائي).
    async function begin(opts) {
        const pair = sel('pairSelect').value;
        const tf = Number(opts.tf) || Number(sel('timeframeSelect').value) || 1;
        const mySeq = ++loadSeq;                        // يُبطل أي تحميل كسول متأخر قد يكتب فوق بياناتنا
        stopTimers();
        setLoading(true);
        let stream, data;
        try {
            stream = new TVDataEngine.SymbolDataStream(pair);
            const mult = Math.max(1, tf);
            data = await stream.loadAroundDate(opts.time, Math.min(800000, 1500 * mult), opts.forward || 400000);
        } catch (e) { console.error('[TVReplayHost.begin]', e); setLoading(false); return { ok: false, reason: 'load-failed' }; }
        if (mySeq !== loadSeq) return { ok: false, reason: 'superseded' };
        if (!data || !data.length) { setLoading(false); return { ok: false, reason: 'no-data' }; }
        const built = tf !== 1 ? convertTimeframe(data, tf) : data;
        let idx;
        if (typeof opts.pickIndex === 'function') idx = opts.pickIndex(built);
        else idx = opts.exact ? lastIdxAtOrBefore(built, opts.time) : firstIdxAtOrAfter(built, opts.time);
        if (idx == null || idx < 0) { setLoading(false); return { ok: false, reason: 'no-data' }; }
        if (built.length - 1 - idx < 1 && stream) { /* لا شموع بعدها محمّلة: جرّب سنة أحدث */ try { await stream.loadNewer(); } catch (e) {} }
        dataStream = stream; originalData = stream.data;
        // إن أضاف loadNewer بيانات: أعد البناء وأوجد الشمعة بنفس الوقت
        const t0 = built[idx].time;
        allData = tf !== 1 ? convertTimeframe(originalData, tf) : originalData;
        idx = lastIdxAtOrBefore(allData, t0); if (idx < 0) { setLoading(false); return { ok: false, reason: 'no-data' }; }
        if (allData.length - 1 - idx < 1) { setLoading(false); return { ok: false, reason: 'no-forward' }; }
        syncTimeframe(tf);
        isBacktest = true;
        currentIndex = idx; currentBacktestTime = allData[idx].time; backtestStartTime = allData[idx].time;
        visibleData = [];
        render();
        setTimeout(() => { applyDefaultChartView(window.chart, Math.min(currentIndex + 1, MAX_VISIBLE)); }, 0);
        setLoading(false);
        return { ok: true, time: currentBacktestTime, tf: tf, index: currentIndex, total: allData.length };
    }

    // إكمال بيانات الأمام عند الاقتراب من النهاية. يعيد true إن بقي ما يمكن عرضه.
    async function ensureAhead() {
        if (currentIndex < allData.length - 2) return true;
        if (!dataStream || dataStream.exhaustedForward) return currentIndex < allData.length - 1;
        const t = currentBacktestTime, tf = Number(sel('timeframeSelect').value) || 1;
        let grew = false; try { grew = await dataStream.loadNewer(); } catch (e) { console.error(e); }
        if (grew) {
            originalData = dataStream.data;
            allData = tf !== 1 ? convertTimeframe(originalData, tf) : originalData;
            const i = lastIdxAtOrBefore(allData, t); if (i >= 0) currentIndex = i;
        }
        return currentIndex < allData.length - 1;
    }

    // خطوة شمعة واحدة. لا تُظهر أبداً شمعة بعد التالية مباشرة.
    function step() {
        if (!isBacktest || currentIndex >= allData.length - 1) return false;
        currentIndex++;
        currentBacktestTime = allData[currentIndex].time;
        candleSeries.update(allData[currentIndex]);
        return true;
    }

    async function exit() {
        stopTimers();
        isBacktest = false; backtestStartTime = null;
        ['backtestControls', 'exitBacktestBtn'].forEach(id => { const e = sel(id); if (e) e.classList.add('hidden'); });
        await loadSymbolLazy(sel('pairSelect').value);   // يعيد الشارت الحقيقي (أحدث البيانات)
    }

    function randomPick(arr) {
        const lo = MIN_BARS_BEFORE, hi = arr.length - 1 - MIN_BARS_AFTER;
        if (hi < lo) return Math.max(0, Math.floor(arr.length / 2));
        return lo + Math.floor(Math.random() * (hi - lo + 1));
    }

    async function beginRandom(tf) {
        const pair = sel('pairSelect').value, yb = yearBounds(pair);
        if (!yb) return { ok: false, reason: 'no-data' };
        // نختار يوماً عشوائياً ضمن سنوات البيانات؛ ثم تُختار شمعة حقيقية عشوائية من البيانات المحمّلة
        const y = yb.minYear + Math.floor(Math.random() * (yb.maxYear - yb.minYear + 1));
        const t = Date.UTC(y, Math.floor(Math.random() * 12), 1 + Math.floor(Math.random() * 28), 12, 0, 0) / 1000;
        return begin({ time: t, tf, pickIndex: arr => randomPick(arr) });
    }

    function bounds() {
        const yb = yearBounds(sel('pairSelect').value); if (!yb) return null;
        return { min: Date.UTC(yb.minYear, 0, 1) / 1000, max: Math.min(Date.UTC(yb.maxYear, 11, 31, 23, 59, 59) / 1000, Date.now() / 1000) };
    }

    // ---------- واجهة «نقطة القطع العامة» T (ثواني UTC) — يستخدمها GlobalReplayController ----------
    function tfNow() { const p = window.MultiChart && window.MultiChart.panes && window.MultiChart.panes[0]; return (p && p.timeframe) || Number(sel('timeframeSelect').value) || 1; }
    function completeIdx(arr, tf, T) {
        if (window.TVGlobalReplay) return window.TVGlobalReplay.lastCompleteIdx(arr, tf, T);
        return lastIdxAtOrBefore(arr, T - tf * 60);
    }
    // بدء/إعادة تحميل الشارت الرئيسي بحيث تكون آخر شمعة ظاهرة = آخر شمعة مكتملة عند T
    async function beginAtCutoff(T, tf, o) {
        o = o || {}; tf = Number(tf) || tfNow();
        const keepStart = backtestStartTime;
        const r = await begin({ time: T, tf: tf, pickIndex: function (arr) { return completeIdx(arr, tf, T); } });
        if (o.keepStart && r && r.ok) backtestStartTime = keepStart;
        return r;
    }
    // تغيير الرمز أثناء الجلسة: نفس T ونفس الفاصل
    function reloadAtCutoff() {
        const T = window.__replayCutoff; if (T == null) return Promise.resolve({ ok: false, reason: 'no-session' });
        return beginAtCutoff(T, tfNow(), { keepStart: true });
    }
    // يكمل بيانات الأمام إلى أن تغطي T (+هامش) دون تحريك العرض
    async function ensureAheadTo(T) {
        if (!isBacktest || !dataStream) return;
        const tf = tfNow(); let guard = 0;
        const lastEnd = () => allData.length ? (window.TVGlobalReplay ? window.TVGlobalReplay.bucketEnd(allData[allData.length - 1].time, tf) : allData[allData.length - 1].time + tf * 60) : 0;
        while (lastEnd() < T + tf * 60 * 40 && !dataStream.exhaustedForward && guard++ < 3) {
            const t = currentBacktestTime; let grew = false;
            try { grew = await dataStream.loadNewer(); } catch (e) { console.error(e); }
            if (!grew) break;
            originalData = dataStream.data;
            allData = tf !== 1 ? convertTimeframe(originalData, tf) : originalData;
            const i = lastIdxAtOrBefore(allData, t); if (i >= 0) currentIndex = i;
        }
    }
    // نقل الشارت الرئيسي إلى آخر شمعة مكتملة عند T (للأمام بـ update، وللقفز بـ setData). لا يُظهر شيئاً بعد T.
    function seekCutoff(T) {
        if (!isBacktest || !allData.length) return false;
        const tf = tfNow(); const idx = completeIdx(allData, tf, T);
        if (idx < 0) { currentIndex = 0; currentBacktestTime = allData[0].time; candleSeries.setData([]); return false; }
        if (idx === currentIndex && currentBacktestTime === allData[idx].time) return true;
        if (idx > currentIndex && idx - currentIndex <= 60) { for (let i = currentIndex + 1; i <= idx; i++) candleSeries.update(allData[i]); currentIndex = idx; }
        else { currentIndex = idx; render(); }
        currentBacktestTime = allData[currentIndex].time;
        return true;
    }
    // نهاية البيانات المتاحة (لتحديد آخر وقت يمكن للساعة بلوغه)
    function endTime() {
        if (!isBacktest || !allData.length) return null;
        const tf = tfNow(); const e = window.TVGlobalReplay ? window.TVGlobalReplay.bucketEnd(allData[allData.length - 1].time, tf) : allData[allData.length - 1].time + tf * 60;
        return (dataStream && !dataStream.exhaustedForward) ? e + 366 * 86400 : e;   // ما دامت هناك سنوات أحدث لم تُحمَّل فلا قيد
    }

    return {
        begin, beginRandom, step, ensureAhead, exit, bounds,
        beginAtCutoff, reloadAtCutoff, ensureAheadTo, seekCutoff, endTime,
        state() { return { active: isBacktest, time: currentBacktestTime, index: currentIndex, total: allData.length, startTime: backtestStartTime, atEnd: currentIndex >= allData.length - 1 }; },
        stop: stopTimers,
        currentBar() { return isBacktest ? allData[currentIndex] : null; },
        lastIdxAtOrBefore, firstIdxAtOrAfter
    };
})();

if (window.DrawingTools && typeof window.DrawingTools.init === 'function') {
    window.DrawingTools.init({
        chart: window.chart,
        series: window.candleSeries,
        container: document.getElementById('chart')
    });
} else {
    console.error('[backtest.js] DrawingTools غير معرّف — تحقق من drawing.js (SyntaxError محتمل يمنع تحميله بالكامل)');
}