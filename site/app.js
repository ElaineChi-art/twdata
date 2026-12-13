/* 台股資料平台 — 前端（純 JavaScript，無建置步驟）
 * 資料全部來自同站的靜態 API：./api/v1/*.json（由 GitHub Actions 每日產生）
 */
'use strict';
const API = './api/v1/';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const view = $('#view');
const LW = window.LightweightCharts;
const C = { up: '#f0464a', down: '#2fbf71', flat: '#9aa1b2', c1: '#338ced', c2: '#e76624', c3: '#00a888', c4: '#d28e05', c7: '#9887ef', grid: '#1f2430', text: '#9aa1b2' };
const WEEK = '日一二三四五六';

// ---------- 工具 ----------
const cache = new Map();
async function get(path) {
  if (cache.has(path)) return cache.get(path);
  const p = fetch(API + path, { cache: 'no-cache' }).then(r => {
    if (!r.ok) throw new Error(r.status === 404 ? '找不到資料' : `讀取失敗（${r.status}）`);
    return r.json();
  });
  cache.set(path, p);
  p.catch(() => cache.delete(path));
  return p;
}
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function fmt(x, d = 2) {
  if (x === null || x === undefined || Number.isNaN(x)) return '—';
  return Number(x).toLocaleString('zh-TW', { minimumFractionDigits: d, maximumFractionDigits: d });
}
const fint = x => fmt(x, 0);
function fprice(x) {
  if (x === null || x === undefined) return '—';
  const a = Math.abs(x);
  return fmt(x, a >= 1000 ? 0 : a >= 100 ? 1 : 2);
}
function sign(x) { return x > 0 ? 'up' : x < 0 ? 'down' : 'flat'; }
function spct(x) { return x === null || x === undefined ? '—' : (x > 0 ? '+' : '') + fmt(x, 2) + '%'; }
function schg(x) {
  if (x === null || x === undefined) return '—';
  const a = Math.abs(x); const d = Math.abs(a - Math.round(a)) < 1e-9 ? 0 : Math.abs(a * 10 - Math.round(a * 10)) < 1e-9 ? 1 : 2;
  return (x > 0 ? '+' : x < 0 ? '-' : '') + fmt(a, d);
}
function slots(x) { return x === null || x === undefined ? '—' : (x > 0 ? '+' : '') + fint(x); }
function e8(x) { // 億元
  if (x === null || x === undefined) return '—';
  if (Math.abs(x) >= 10000) return fmt(x / 10000, 2) + ' 兆';
  return fmt(x, x >= 100 ? 0 : 1) + ' 億';
}
function dlabel(d) { if (!d) return '—'; const t = new Date(d + 'T12:00:00+08:00'); return `${d.slice(5).replace('-', '/')}（${WEEK[t.getUTCDay()]}）`; }
function kfmt(n) { // 千元 → 億
  if (n === null || n === undefined) return '—';
  return e8(n / 1e5);
}
function chartBase(el, h, extra = {}, opt = {}) {
  const c = LW.createChart(el, Object.assign({
    autoSize: true, height: h,
    layout: { background: { type: 'solid', color: 'transparent' }, textColor: C.text, fontSize: 11, fontFamily: getComputedStyle(document.documentElement).fontFamily, attributionLogo: true },
    grid: { vertLines: { color: C.grid }, horzLines: { color: C.grid } },
    rightPriceScale: { borderColor: '#262b38', minimumWidth: 76 },
    timeScale: { borderColor: '#262b38', rightOffset: 3, fixLeftEdge: true, lockVisibleTimeRangeOnResize: true },
    crosshair: { mode: LW.CrosshairMode.Normal, vertLine: { color: '#5a6275', labelBackgroundColor: '#2a3245' }, horzLine: { color: '#5a6275', labelBackgroundColor: '#2a3245' } },
    localization: { locale: 'zh-TW', dateFormat: 'yyyy/MM/dd', priceFormatter: p => fprice(p) },
    handleScale: { axisPressedMouseMove: { time: true, price: false } },
  }, extra));
  if (opt.logo === false) c.applyOptions({ layout: { attributionLogo: false } });
  if (opt.axis) c.applyOptions({ localization: { locale: 'zh-TW', dateFormat: 'yyyy/MM/dd', priceFormatter: opt.axis } });
  return c;
}
let charts = [];
function disposeCharts() { charts.forEach(c => { try { c.remove(); } catch (e) { /* 已移除 */ } }); charts = []; }
function syncCharts(list) {
  let busy = false;
  list.forEach(src => src.timeScale().subscribeVisibleLogicalRangeChange(r => {
    if (busy || !r) return; busy = true;
    list.forEach(dst => { if (dst !== src) dst.timeScale().setVisibleLogicalRange(r); });
    busy = false;
  }));
}
const tip = $('#tip');
function showTip(e, html) { tip.innerHTML = html; tip.hidden = false; const x = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8); const y = Math.min(e.clientY + 14, innerHeight - tip.offsetHeight - 8); tip.style.left = x + 'px'; tip.style.top = y + 'px'; }
function hideTip() { tip.hidden = true; }

// ---------- 自選股 ----------
const WKEY = 'twdata.watch.v1';
function watchList() { try { const v = JSON.parse(localStorage.getItem(WKEY)); if (Array.isArray(v)) return v; } catch (e) { /* 預設 */ } return ['2330', '2317', '2454', '0050']; }
function setWatch(v) { localStorage.setItem(WKEY, JSON.stringify(v)); }
function toggleWatch(id) { const w = watchList(); const i = w.indexOf(id); if (i >= 0) w.splice(i, 1); else w.unshift(id); setWatch(w); return i < 0; }

// ---------- 搜尋 ----------
let searchIdx = null;
const q = $('#q'), sug = $('#suggest');
let sugSel = 0, sugItems = [];
async function doSuggest() {
  const s = q.value.trim().toLowerCase();
  if (!s) { sug.hidden = true; return; }
  if (!searchIdx) searchIdx = await get('search.json');
  const a = [], b = [], c = [];
  for (const r of searchIdx) {
    const id = r[0].toLowerCase(), nm = r[1].toLowerCase();
    if (id === s || nm === s) a.push(r); else if (id.startsWith(s) || nm.startsWith(s)) b.push(r); else if (nm.includes(s) || r[3].includes(q.value.trim())) c.push(r);
  }
  sugItems = a.concat(b, c).slice(0, 10); sugSel = 0;
  sug.innerHTML = sugItems.length ? sugItems.map((r, i) => `<li role="option" data-id="${r[0]}" class="${i === 0 ? 'on' : ''}"><b>${r[0]}</b><span>${esc(r[1])}</span><em>${r[2]}・${esc(r[3])}</em></li>`).join('') : '<li class="muted">找不到符合的股票</li>';
  sug.hidden = false;
}
q.addEventListener('input', doSuggest);
q.addEventListener('focus', () => { if (q.value) doSuggest(); });
q.addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!sugItems.length) return; sugSel = (sugSel + (e.key === 'ArrowDown' ? 1 : -1) + sugItems.length) % sugItems.length; $$('li', sug).forEach((li, i) => li.classList.toggle('on', i === sugSel)); }
  else if (e.key === 'Enter') { e.preventDefault(); const r = sugItems[sugSel]; if (r) go(r[0]); }
  else if (e.key === 'Escape') { sug.hidden = true; q.blur(); }
});
sug.addEventListener('mousedown', e => { const li = e.target.closest('li[data-id]'); if (li) { e.preventDefault(); go(li.dataset.id); } });
q.addEventListener('blur', () => setTimeout(() => { sug.hidden = true; }, 120));
document.addEventListener('keydown', e => { if (e.key === '/' && document.activeElement.tagName !== 'INPUT') { e.preventDefault(); q.focus(); } });
function go(id) { sug.hidden = true; q.value = ''; q.blur(); location.hash = '#/s/' + id; }

// ---------- 新鮮度 ----------
let STATUS = null;
function freshness(st) {
  const now = new Date();
  const gen = new Date(st.generated_at);
  const hrs = (now - gen) / 36e5;
  const last = new Date(st.latest_trading_day + 'T14:30:00+08:00');
  const lagDays = (now - last) / 864e5;
  // 週末、連假時資料日自然會停在上一個交易日；超過 4 天才算過期
  let cls = 'ok', msg = '資料正常';
  if (lagDays > 4.2 || hrs > 72) { cls = 'bad'; msg = '資料可能過期'; }
  else if (hrs > 30) { cls = 'warn'; msg = '排程延遲'; }
  const ago = hrs < 1 ? `${Math.max(1, Math.round(hrs * 60))} 分鐘前` : hrs < 48 ? `${Math.round(hrs)} 小時前` : `${Math.round(hrs / 24)} 天前`;
  return { cls, msg, ago };
}
async function loadStatus() {
  try {
    STATUS = await get('status.json');
    const f = freshness(STATUS);
    const el = $('#fresh'); el.className = 'fresh ' + f.cls;
    el.querySelector('span').textContent = `資料日 ${dlabel(STATUS.latest_trading_day)}`;
    el.title = `${f.msg}｜最後更新 ${f.ago}`;
  } catch (e) { $('#fresh span').textContent = '狀態讀取失敗'; $('#fresh').className = 'fresh bad'; }
}

// ---------- 路由 ----------
const routes = [
  [/^#?\/?$/, home, 'home'],
  [/^#\/s\/([0-9A-Z]+)$/, stockPage, ''],
  [/^#\/screener(?:\?(.*))?$/, screener, 'screener'],
  [/^#\/watch$/, watchPage, 'watch'],
  [/^#\/api$/, apiPage, 'api'],
  [/^#\/status$/, statusPage, 'status'],
];
let renderToken = 0;
async function router() {
  const h = location.hash || '#/';
  hideTip(); disposeCharts();
  const token = ++renderToken;
  for (const [re, fn, nav] of routes) {
    const m = h.match(re);
    if (m) {
      $$('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === nav));
      view.innerHTML = '<div class="loading">載入中…</div>';
      try { await fn(m, token); } catch (e) { if (token === renderToken) view.innerHTML = `<div class="err">${esc(e.message)}　<a href="#/">回總覽</a></div>`; console.error(e); }
      if (token === renderToken) { scrollTo(0, 0); }
      return;
    }
  }
  location.hash = '#/';
}
addEventListener('hashchange', router);

// ======================================================================
// 總覽
// ======================================================================
async function home(m, token) {
  const [mk, st] = await Promise.all([get('market.json'), get('stocks.json')]);
  if (token !== renderToken) return;
  const t = mk.taiex; const n = t.close.length;
  const tc = t.close[n - 1], tp = t.close[n - 2];
  const tchg = tc - tp, tpct = tchg / tp * 100;
  const br = mk.breadth[mk.breadth.length - 1];
  const F = Object.fromEntries(st.fields.map((k, i) => [k, i]));
  const tvToday = t.value_e8[n - 1], tvPrev = t.value_e8[n - 2];
  const fsum = st.rows.filter(r => !r[0].startsWith('00')).reduce((a, r) => a + (r[F.foreign] || 0), 0);
  document.title = '台股資料平台｜市場總覽';
  view.innerHTML = `
  <div class="pagehead"><h1>市場總覽</h1><span class="muted">${dlabel(mk.date)} 收盤</span></div>
  <section class="grid g-kpi">
    <div class="card kpi"><div class="lab">加權指數</div><div class="val">${fmt(tc, 2)}</div><div class="chg ${sign(tchg)}">${tchg > 0 ? '+' : ''}${fmt(tchg, 2)}（${spct(tpct)}）</div></div>
    <div class="card kpi"><div class="lab">上市成交金額</div><div class="val">${e8(tvToday)}</div><div class="chg muted">前一日 ${e8(tvPrev)}</div></div>
    <div class="card kpi"><div class="lab">上市櫃漲跌家數（不含 ETF）</div><div class="val"><span class="up">${br[1]}</span><span class="muted" style="font-size:16px"> / </span><span class="down">${br[2]}</span></div>
      <div class="bar" title="上漲 ${br[1]}、下跌 ${br[2]}、平盤 ${br[3]}"><i style="flex:${br[1]};background:var(--up)"></i><i style="flex:${br[3]};background:#4a5163"></i><i style="flex:${br[2]};background:var(--down)"></i></div></div>
    <div class="card kpi"><div class="lab">外資合計買賣超（個股，張）</div><div class="val ${sign(fsum)}">${slots(fsum)}</div><div class="chg muted">上市櫃個股加總，不含 ETF</div></div>
  </section>
  <section class="grid g-2" style="margin-top:14px">
    <div class="card"><h2>加權指數 日 K<span class="sub" id="tx-range"></span></h2>
      <div class="toolbar"><div class="seg" id="tx-seg">${['1M', '3M', '6M', '1Y', '全部'].map((x, i) => `<button data-r="${x}" class="${i === 2 ? 'on' : ''}">${x}</button>`).join('')}</div></div>
      <div class="chartbox"><div class="legend" id="tx-leg"></div><div id="tx-chart" style="height:340px"></div></div></div>
    <div class="card"><h2>產業漲跌<span class="sub">市值加權・依成交值排序</span></h2><div class="sectors" id="sectors"></div></div>
  </section>
  <section class="grid g-2" style="margin-top:14px">
    <div class="card"><h2>市值前 120 大熱力圖<span class="sub">面積＝估算市值・顏色＝漲跌幅</span></h2><div class="heat" id="heat"></div>
      <div class="scale">${[-6, -3, -1, 0, 1, 3, 6].map(v => `<i style="background:${heatColor(v === 0 ? 0 : v - Math.sign(v) * 0.01)}"></i>`).join('')}<span style="margin-left:6px">−6%　　　0　　　+6%</span></div></div>
    <div class="card"><h2>排行榜</h2>
      <div class="rank-tabs" id="rk-tabs">${[['gainers', '漲幅'], ['losers', '跌幅'], ['value', '成交值'], ['foreign_buy', '外資買超'], ['foreign_sell', '外資賣超'], ['trust_buy', '投信買超'], ['trust_sell', '投信賣超']].map((x, i) => `<button class="chip ${i === 0 ? 'on' : ''}" data-k="${x[0]}">${x[1]}</button>`).join('')}</div>
      <div class="scrollx"><table class="tbl" id="rk"></table></div><p class="small muted" id="rk-note"></p></div>
  </section>
  <section class="card" style="margin-top:14px"><h2>漲跌家數（近 120 個交易日）<span class="sub">上漲往上、下跌往下・不含 ETF</span></h2><div id="br-chart" style="height:200px"></div></section>`;

  // 指數 K 線
  const el = $('#tx-chart');
  const ch = chartBase(el, 340); charts.push(ch);
  const cs = ch.addCandlestickSeries({ upColor: C.up, downColor: C.down, borderUpColor: C.up, borderDownColor: C.down, wickUpColor: C.up, wickDownColor: C.down, priceFormat: { type: 'price', precision: 2, minMove: 0.01 } });
  const cdata = t.dates.map((d, i) => ({ time: d, open: t.open[i], high: t.high[i], low: t.low[i], close: t.close[i] }));
  cs.setData(cdata);
  const vs = ch.addHistogramSeries({ priceScaleId: 'v', priceFormat: { type: 'custom', formatter: v => e8(v) }, lastValueVisible: false, priceLineVisible: false });
  ch.priceScale('v').applyOptions({ scaleMargins: { top: 0.78, bottom: 0 }, visible: false });
  vs.setData(t.dates.map((d, i) => ({ time: d, value: t.value_e8[i], color: (t.close[i] >= t.open[i] ? 'rgba(240,70,74,.45)' : 'rgba(47,191,113,.45)') })));
  ch.priceScale('right').applyOptions({ scaleMargins: { top: 0.08, bottom: 0.26 } });
  const leg = $('#tx-leg');
  const setLeg = i => { if (i < 0) return; const c = t.close[i], p = i ? t.close[i - 1] : null; const ch_ = p ? c - p : 0; leg.innerHTML = `<span>${t.dates[i]}</span><span>開 <b>${fmt(t.open[i])}</b></span><span>高 <b>${fmt(t.high[i])}</b></span><span>低 <b>${fmt(t.low[i])}</b></span><span>收 <b class="${sign(ch_)}">${fmt(c)}</b></span><span class="${sign(ch_)}">${p ? spct(ch_ / p * 100) : ''}</span><span>成交值 <b>${e8(t.value_e8[i])}</b></span>`; };
  setLeg(n - 1);
  ch.subscribeCrosshairMove(p => { if (!p || !p.time) return setLeg(n - 1); setLeg(t.dates.indexOf(p.time)); });
  const setRange = r => { const days = { '1M': 22, '3M': 64, '6M': 126, '1Y': 250 }[r] || n; ch.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - days) - 0.5, to: n - 0.5 + 3 }); $('#tx-range').textContent = `${t.dates[Math.max(0, n - days)]} ～ ${t.dates[n - 1]}`; };
  setRange('6M');
  $('#tx-seg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; $$('#tx-seg button').forEach(x => x.classList.toggle('on', x === b)); setRange(b.dataset.r); });

  // 產業
  const secs = mk.sectors.filter(s => s[1] !== null && s[0] !== '其他' && s[0] !== '存託憑證');
  const maxAbs = Math.max(3, ...secs.map(s => Math.abs(s[1])));
  $('#sectors').innerHTML = secs.map(s => { const w = Math.abs(s[1]) / maxAbs * 50; return `<div class="sec" data-ind="${esc(s[0])}" data-tip="${esc(s[0])}｜${s[2]} 檔｜成交值 ${e8(s[3])}"><span>${esc(s[0])}</span><span class="track"><i style="${s[1] >= 0 ? `left:50%;width:${w}%` : `right:50%;width:${w}%`};background:${s[1] >= 0 ? C.up : C.down}"></i></span><span class="v ${sign(s[1])}">${spct(s[1])}</span></div>`; }).join('');
  $('#sectors').addEventListener('click', e => { const s = e.target.closest('.sec'); if (s) location.hash = '#/screener?ind=' + encodeURIComponent(s.dataset.ind); });
  bindTips($('#sectors'));

  // 熱力圖
  drawHeat($('#heat'), mk.heatmap);
  addEventListener('resize', onHeatResize);
  function onHeatResize() { const h = $('#heat'); if (!h) return removeEventListener('resize', onHeatResize); drawHeat(h, mk.heatmap); }

  // 排行榜
  const rk = k => {
    const rows = mk.top[k];
    const isInst = k.startsWith('foreign') || k.startsWith('trust');
    const lab = k === 'value' ? '成交值' : isInst ? '買賣超(張)' : '成交量(張)';
    $('#rk').innerHTML = `<thead><tr><th>股票</th><th>收盤</th><th>漲跌幅</th><th>${lab}</th></tr></thead><tbody>${rows.map(r => {
      const extra = k === 'value' ? e8(r[4]) : isInst ? `<span class="${sign(r[4])}">${slots(r[4])}</span>` : fint(st.rows.find(x => x[0] === r[0])?.[F.volume]);
      return `<tr data-id="${r[0]}"><td><div class="nm"><b>${esc(r[1])}</b><small>${r[0]}</small></div></td><td>${fprice(r[2])}</td><td class="${sign(r[3])}">${spct(r[3])}</td><td>${extra}</td></tr>`;
    }).join('')}</tbody>`;
    $('#rk-note').textContent = (k === 'gainers' || k === 'losers') ? '漲跌幅排行只列成交量 ≥ 500 張的個股（排除 ETF），避免冷門股干擾。' : isInst ? '外資＝外陸資＋外資自營商；單位：張（1 張＝1,000 股）。' : '含 ETF。';
  };
  rk('gainers');
  $('#rk-tabs').addEventListener('click', e => { const b = e.target.closest('.chip'); if (!b) return; $$('#rk-tabs .chip').forEach(x => x.classList.toggle('on', x === b)); rk(b.dataset.k); });
  $('#rk').addEventListener('click', rowNav);

  // 漲跌家數
  const bch = chartBase($('#br-chart'), 200, {}, { logo: false, axis: v => fint(Math.abs(v)) }); charts.push(bch);
  const ups = bch.addHistogramSeries({ color: C.up, priceFormat: { type: 'custom', formatter: v => fint(Math.abs(v)) }, priceLineVisible: false, lastValueVisible: false });
  const dns = bch.addHistogramSeries({ color: C.down, priceFormat: { type: 'custom', formatter: v => fint(Math.abs(v)) }, priceLineVisible: false, lastValueVisible: false });
  ups.setData(mk.breadth.map(b => ({ time: b[0], value: b[1] })));
  dns.setData(mk.breadth.map(b => ({ time: b[0], value: -b[2] })));
  bch.timeScale().fitContent();
}
function rowNav(e) { const tr = e.target.closest('tr[data-id]'); if (tr) location.hash = '#/s/' + tr.dataset.id; }
function bindTips(root) {
  root.addEventListener('mousemove', e => { const t = e.target.closest('[data-tip]'); if (t) showTip(e, esc(t.dataset.tip).replace(/｜/g, '<br>')); else hideTip(); });
  root.addEventListener('mouseleave', hideTip);
}
function heatColor(p) {
  if (p === null || p === undefined) return '#3a3f4b';
  const a = Math.abs(p);
  const up = ['#4a3036', '#7a2b31', '#b2272e', '#e0262d'];
  const dn = ['#2c4436', '#1f6a43', '#16894f', '#12a85c'];
  if (a < 0.05) return '#3a3f4b';
  const i = a < 1 ? 0 : a < 3 ? 1 : a < 6 ? 2 : 3;
  return p > 0 ? up[i] : dn[i];
}
function squarify(items, x, y, w, h) {
  // items: [{v, ...}] 已排序（大到小）；回傳每個項目的矩形
  const out = []; const total = items.reduce((a, b) => a + b.v, 0); if (!total) return out;
  const scale = w * h / total; let rest = items.map(it => ({ ...it, a: it.v * scale }));
  while (rest.length) {
    const short = Math.min(w, h); let row = [rest[0]], best = worst(row, short);
    for (let i = 1; i < rest.length; i++) { const tr = row.concat(rest[i]); const wv = worst(tr, short); if (wv <= best) { row = tr; best = wv; } else break; }
    const sum = row.reduce((a, b) => a + b.a, 0);
    if (w >= h) { const cw = sum / h; let cy = y; row.forEach(r => { const rh = r.a / cw; out.push({ ...r, x, y: cy, w: cw, h: rh }); cy += rh; }); x += cw; w -= cw; }
    else { const rh = sum / w; let cx = x; row.forEach(r => { const rw = r.a / rh; out.push({ ...r, x: cx, y, w: rw, h: rh }); cx += rw; }); y += rh; h -= rh; }
    rest = rest.slice(row.length);
  }
  return out;
  function worst(row, s) { const sum = row.reduce((a, b) => a + b.a, 0); let mx = 0, mn = Infinity; row.forEach(r => { mx = Math.max(mx, r.a); mn = Math.min(mn, r.a); }); return Math.max(s * s * mx / (sum * sum), sum * sum / (s * s * mn)); }
}
function drawHeat(el, data) {
  const W = el.clientWidth, H = el.clientHeight;
  const items = data.map(r => ({ id: r[0], name: r[1], ind: r[2], v: r[3], p: r[4], c: r[5] })).sort((a, b) => b.v - a.v);
  const rects = squarify(items, 0, 0, W, H);
  el.innerHTML = rects.map(r => {
    const big = r.w > 64 && r.h > 38, mid = r.w > 40 && r.h > 24;
    return `<a href="#/s/${r.id}" style="left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px;background:${heatColor(r.p)};font-size:${big ? Math.min(15, 10 + r.w / 40) : 10.5}px" data-tip="${esc(r.name)} ${r.id}｜${esc(r.ind)}｜收盤 ${fprice(r.c)}｜漲跌 ${spct(r.p)}｜估算市值 ${e8(r.v)}">${mid ? `<b>${esc(r.name)}</b>` : ''}${big ? `<span>${spct(r.p)}</span>` : ''}</a>`;
  }).join('');
  if (!el.dataset.tb) { bindTips(el); el.dataset.tb = 1; }
}

// ======================================================================
// 個股
// ======================================================================
async function stockPage(m, token) {
  const id = m[1];
  const [d, st] = await Promise.all([get(`stock/${id}.json`), get('stocks.json')]);
  if (token !== renderToken) return;
  const F = Object.fromEntries(st.fields.map((k, i) => [k, i]));
  const row = st.rows.find(r => r[0] === id);
  const n = d.close.length;
  const last = n - 1;
  const c = d.close[last], prev = n > 1 ? d.close[last - 1] : null;
  const chg = row ? row[F.change] : (prev ? c - prev : 0);
  const pct = row ? row[F.change_pct] : (prev ? (c - prev) / prev * 100 : 0);
  const inWatch = watchList().includes(id);
  document.title = `${d.name} ${id}｜台股資料平台`;
  const rev = d.revenue.filter(r => r[1] !== null);
  const lastRev = rev[rev.length - 1];
  const inc = d.income[d.income.length - 1];
  const stale = d.dates[last] !== st.date;
  const isEtf = id.startsWith('00');
  view.innerHTML = `
  <div class="shead">
    <div class="t"><h1>${esc(d.name)} <small>${id}</small></h1><div style="margin-top:6px"><span class="tag">${d.market}</span><span class="tag">${esc(d.industry)}</span>${d.full_name ? `<span class="small muted">${esc(d.full_name)}</span>` : ''}</div></div>
    <div><div class="price ${sign(chg)}">${fprice(c)}</div><div class="pchg ${sign(chg)}">${schg(chg)}（${spct(pct)}）</div></div>
    <div class="muted small" style="margin-bottom:4px">${dlabel(d.dates[last])} 收盤${stale ? '<br><span style="color:var(--warn)">此檔最近一個交易日無成交</span>' : ''}</div>
    <div class="act" style="margin-left:auto;display:flex;gap:8px"><button class="star ${inWatch ? 'on' : ''}" id="star" aria-pressed="${inWatch}">${inWatch ? '★ 已加入自選' : '☆ 加入自選'}</button></div>
  </div>
  <div class="stats">
    ${stat('開盤', fprice(d.open[last]))}${stat('最高', fprice(d.high[last]))}${stat('最低', fprice(d.low[last]))}
    ${stat('成交量', fint(d.volume[last]) + ' 張')}${stat('近 250 日高 / 低', row ? `${fprice(row[F.high_250])} / ${fprice(row[F.low_250])}` : '—')}${stat('估算市值', row ? e8(row[F.mcap_e8]) : '—')}
    ${stat('本益比', fmt(d.valuation.pe))}${stat('殖利率', d.valuation.dividend_yield === null || d.valuation.dividend_yield === undefined ? '—' : fmt(d.valuation.dividend_yield) + '%')}${stat('股價淨值比', fmt(d.valuation.pb))}
    ${stat(inc ? `EPS（${inc[0].slice(0, 4)} 前${inc[0].slice(5)}季）` : 'EPS', inc ? fmt(inc[1]) + ' 元' : '—')}${stat(lastRev ? `月營收（${lastRev[0]}）` : '月營收', lastRev ? kfmt(lastRev[1]) : '—')}${stat('營收年增率', lastRev ? `<span class="${sign(lastRev[2])}">${spct(lastRev[2])}</span>` : '—')}
  </div>
  <section class="card">
    <div class="toolbar"><div class="seg" id="k-seg">${['1M', '3M', '6M', '1Y', '全部'].map((x, i) => `<button data-r="${x}" class="${i === 2 ? 'on' : ''}">${x}</button>`).join('')}</div>
      <span class="small muted"><span class="dot" style="background:${C.c4}"></span>MA5 <span class="dot" style="background:${C.c1};margin-left:8px"></span>MA20 <span class="dot" style="background:${C.c7};margin-left:8px"></span>MA60</span>
      <span class="sp"></span><span class="dl small"><a href="${API}stock/${id}.csv" download>下載 CSV</a><a href="${API}stock/${id}.json" target="_blank" rel="noopener">JSON</a></span></div>
    <div class="chartbox"><div class="legend" id="k-leg"></div><div id="k-chart" style="height:380px"></div></div>
    <h3 style="margin-top:14px">三大法人買賣超<span class="sub">單位：張</span></h3>
    <div class="toolbar"><div class="seg" id="i-seg"><button data-k="foreign" class="on">外資</button><button data-k="trust">投信</button><button data-k="dealer">自營商</button><button data-k="sum">合計</button></div><span class="small muted" id="i-sum"></span></div>
    <div class="chartbox"><div class="legend" id="i-leg"></div><div id="i-chart" style="height:150px"></div></div>
    <h3 style="margin-top:14px">融資融券餘額<span class="sub">單位：張</span></h3>
    <div class="toolbar"><div class="seg" id="m-seg"><button data-k="margin" class="on">融資</button><button data-k="short">融券</button></div></div>
    <div class="chartbox"><div class="legend" id="m-leg"></div><div id="m-chart" style="height:150px"></div></div>
  </section>
  <section class="grid g-2e" style="margin-top:14px">
    <div class="card"><h2>月營收<span class="sub">單位：億元・柱＝營收、文字＝年增率</span></h2>${rev.length ? `<div id="rev-chart" style="height:220px"></div>` : `<div class="empty small">${isEtf ? 'ETF 沒有月營收資料' : '尚無月營收資料'}</div>`}</div>
    <div class="card"><h2>近 10 個交易日</h2><div class="scrollx"><table class="tbl" id="recent"></table></div></div>
  </section>
  ${d.income.length ? `<section class="card" style="margin-top:14px"><h2>綜合損益（本年累計）<span class="sub">金額單位：億元</span></h2><div class="scrollx"><table class="tbl"><thead><tr><th>期間</th><th>每股盈餘 EPS</th><th>營業收入</th><th>歸屬母公司淨利</th></tr></thead><tbody>${d.income.slice().reverse().map(r => `<tr style="cursor:default"><td>${r[0].replace('Q', ' 年 前')} 季</td><td>${fmt(r[1])} 元</td><td>${kfmt(r[2])}</td><td>${kfmt(r[3])}</td></tr>`).join('')}</tbody></table></div><p class="small muted">來源為證交所／櫃買 OpenAPI 的「綜合損益表」最新一期，系統每季自動累積；金融業的營業收入定義不同，故不顯示。</p></section>` : ''}`;
  $('#star').addEventListener('click', () => { const on = toggleWatch(id); const b = $('#star'); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); b.textContent = on ? '★ 已加入自選' : '☆ 加入自選'; });

  // K 線 + 均線 + 量
  const kc = chartBase($('#k-chart'), 380); charts.push(kc);
  const cs = kc.addCandlestickSeries({ upColor: C.up, downColor: C.down, borderUpColor: C.up, borderDownColor: C.down, wickUpColor: C.up, wickDownColor: C.down });
  cs.setData(d.dates.map((t, i) => ({ time: t, open: d.open[i], high: d.high[i], low: d.low[i], close: d.close[i] })));
  kc.priceScale('right').applyOptions({ scaleMargins: { top: 0.06, bottom: 0.24 } });
  const ma = (k) => d.close.map((_, i) => i >= k - 1 ? d.close.slice(i - k + 1, i + 1).reduce((a, b) => a + b, 0) / k : null);
  const mas = { 5: ma(5), 20: ma(20), 60: ma(60) };
  [[5, C.c4], [20, C.c1], [60, C.c7]].forEach(([k, col]) => {
    const s = kc.addLineSeries({ color: col, lineWidth: 1.5, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    s.setData(d.dates.map((t, i) => mas[k][i] === null ? { time: t } : { time: t, value: mas[k][i] }));
  });
  const vol = kc.addHistogramSeries({ priceScaleId: 'v', priceFormat: { type: 'volume' }, priceLineVisible: false, lastValueVisible: false });
  kc.priceScale('v').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 }, visible: false });
  vol.setData(d.dates.map((t, i) => ({ time: t, value: d.volume[i], color: d.close[i] >= d.open[i] ? 'rgba(240,70,74,.5)' : 'rgba(47,191,113,.5)' })));
  const kleg = $('#k-leg');
  const setK = i => {
    if (i < 0) return; const p = i ? d.close[i - 1] : null; const ch_ = p ? d.close[i] - p : 0;
    kleg.innerHTML = `<span>${d.dates[i]}</span><span>開 <b>${fprice(d.open[i])}</b></span><span>高 <b>${fprice(d.high[i])}</b></span><span>低 <b>${fprice(d.low[i])}</b></span><span>收 <b class="${sign(ch_)}">${fprice(d.close[i])}</b></span><span class="${sign(ch_)}">${p ? spct(ch_ / p * 100) : ''}</span><span>量 <b>${fint(d.volume[i])}</b> 張</span>`
      + [[5, C.c4], [20, C.c1], [60, C.c7]].map(([k, col]) => mas[k][i] === null ? '' : `<span><i class="sw" style="background:${col}"></i>MA${k} <b>${fprice(mas[k][i])}</b></span>`).join('');
  };
  setK(last);

  // 法人
  const ic = chartBase($('#i-chart'), 150, { timeScale: { visible: false, borderColor: '#262b38', rightOffset: 3 } }, { logo: false, axis: v => fint(v) }); charts.push(ic);
  const iser = ic.addHistogramSeries({ priceFormat: { type: 'volume' }, priceLineVisible: false, lastValueVisible: false });
  const ileg = $('#i-leg');
  let ikey = 'foreign';
  const ival = (i) => ikey === 'sum' ? (d.foreign[i] === null ? null : (d.foreign[i] || 0) + (d.trust[i] || 0) + (d.dealer[i] || 0)) : d[ikey][i];
  const ilab = { foreign: '外資', trust: '投信', dealer: '自營商', sum: '三大法人合計' };
  const setI = () => {
    iser.setData(d.dates.map((t, i) => { const v = ival(i); return v === null || v === undefined ? { time: t } : { time: t, value: v, color: v >= 0 ? C.up : C.down }; }));
    const s5 = [...Array(5).keys()].map(k => ival(last - k) || 0).reduce((a, b) => a + b, 0);
    const s20 = [...Array(Math.min(20, n)).keys()].map(k => ival(last - k) || 0).reduce((a, b) => a + b, 0);
    $('#i-sum').innerHTML = `${ilab[ikey]}近 5 日 <b class="${sign(s5)}">${slots(s5)}</b> 張・近 20 日 <b class="${sign(s20)}">${slots(s20)}</b> 張`;
  };
  const setIL = i => { if (i < 0) return; const v = ival(i); ileg.innerHTML = `<span>${d.dates[i]}</span><span>${ilab[ikey]} <b class="${sign(v)}">${v === null || v === undefined ? '無資料' : slots(v) + ' 張'}</b></span>`; };
  setI(); setIL(last);
  $('#i-seg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; $$('#i-seg button').forEach(x => x.classList.toggle('on', x === b)); ikey = b.dataset.k; setI(); setIL(last); });

  // 融資券（兩者量級差很多，用切換而不是雙軸）
  const mc = chartBase($('#m-chart'), 150, { timeScale: { visible: true, borderColor: '#262b38', rightOffset: 3 } }, { logo: false, axis: v => fint(v) }); charts.push(mc);
  const ms = mc.addAreaSeries({ lineColor: C.c2, topColor: 'rgba(231,102,36,.28)', bottomColor: 'rgba(231,102,36,0)', lineWidth: 2, priceFormat: { type: 'volume' }, priceLineVisible: false });
  let mkey = 'margin';
  const mlab = { margin: '融資餘額', short: '融券餘額' };
  const setM = () => { const col = mkey === 'margin' ? C.c2 : C.c3; const rgb = mkey === 'margin' ? '231,102,36' : '0,168,136'; ms.applyOptions({ lineColor: col, topColor: `rgba(${rgb},.28)`, bottomColor: `rgba(${rgb},0)` }); ms.setData(d.dates.map((t, i) => d[mkey][i] === null ? { time: t } : { time: t, value: d[mkey][i] })); };
  const mleg = $('#m-leg');
  const setML = i => { if (i < 0) return; const v = d[mkey][i]; const v5 = i >= 5 && d[mkey][i - 5] !== null && v !== null ? v - d[mkey][i - 5] : null; mleg.innerHTML = `<span>${d.dates[i]}</span><span>${mlab[mkey]} <b>${v === null ? '—' : fint(v)}</b> 張</span>${v5 === null ? '' : `<span>5 日增減 <b>${slots(v5)}</b></span>`}`; };
  setM(); setML(last);
  $('#m-seg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; $$('#m-seg button').forEach(x => x.classList.toggle('on', x === b)); mkey = b.dataset.k; setM(); setML(last); });

  // 三張圖同步：拖曳／縮放／十字線
  syncCharts([kc, ic, mc]);
  const pairs = [[kc, cs], [ic, iser], [mc, ms]];
  pairs.forEach(([src]) => src.subscribeCrosshairMove(p => {
    const i = p && p.time ? d.dates.indexOf(p.time) : -1;
    if (i < 0) { setK(last); setIL(last); setML(last); pairs.forEach(([c]) => { if (c !== src) c.clearCrosshairPosition(); }); return; }
    setK(i); setIL(i); setML(i);
    pairs.forEach(([c, s]) => { if (c !== src) { const v = s === cs ? d.close[i] : s === iser ? (ival(i) ?? 0) : (d[mkey][i] ?? 0); c.setCrosshairPosition(v, p.time, s); } });
  }));
  const setRange = r => { const days = { '1M': 22, '3M': 64, '6M': 126, '1Y': 250 }[r] || n; kc.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - days) - 0.5, to: n - 0.5 + 3 }); };
  setRange('6M');
  $('#k-seg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; $$('#k-seg button').forEach(x => x.classList.toggle('on', x === b)); setRange(b.dataset.r); });

  // 月營收
  if (rev.length) {
    const rc = chartBase($('#rev-chart'), 220, { handleScroll: false, handleScale: false, timeScale: { borderColor: '#262b38', fixLeftEdge: true, fixRightEdge: true, tickMarkFormatter: (t) => { const s = typeof t === 'string' ? t : `${t.year}-${String(t.month).padStart(2, '0')}`; return s.slice(2, 7).replace('-', '/'); } }, localization: { locale: 'zh-TW', dateFormat: 'yyyy/MM', priceFormatter: p => fmt(p, 0) } }, { logo: false }); charts.push(rc);
    const rs = rc.addHistogramSeries({ color: C.c1, priceLineVisible: false, lastValueVisible: false, priceFormat: { type: 'custom', formatter: v => fmt(v, v < 10 ? 2 : 0) } });
    const rr = rev.slice(-24);
    rs.setData(rr.map(r => ({ time: r[0] + '-01', value: r[1] / 1e5 })));
    rs.setMarkers(rr.filter((_, i) => i >= rr.length - 12).map(r => ({ time: r[0] + '-01', position: 'aboveBar', color: r[2] >= 0 ? C.up : C.down, shape: 'circle', size: 0, text: r[2] === null ? '' : (r[2] > 0 ? '+' : '') + Math.round(r[2]) + '%' })));
    rc.timeScale().fitContent();
  }

  // 近 10 日
  const idx = [...Array(Math.min(10, n)).keys()].map(k => last - k);
  $('#recent').innerHTML = `<thead><tr><th>日期</th><th>收盤</th><th>漲跌</th><th>量(張)</th><th>外資</th><th>投信</th><th>融資</th></tr></thead><tbody>${idx.map(i => { const p = i ? d.close[i - 1] : null; const ch_ = p ? d.close[i] - p : 0; return `<tr style="cursor:default"><td>${d.dates[i].slice(5).replace('-', '/')}</td><td>${fprice(d.close[i])}</td><td class="${sign(ch_)}">${p ? spct(ch_ / p * 100) : '—'}</td><td>${fint(d.volume[i])}</td><td class="${sign(d.foreign[i])}">${slots(d.foreign[i])}</td><td class="${sign(d.trust[i])}">${slots(d.trust[i])}</td><td>${d.margin[i] === null ? '—' : fint(d.margin[i])}</td></tr>`; }).join('')}</tbody>`;
}
function stat(l, v) { return `<div><div class="lab">${l}</div><div class="val">${v}</div></div>`; }

// ======================================================================
// 選股器
// ======================================================================
const FILTERS = [
  // key, 標籤, 欄位, 運算, 型別
  ['market', '市場', 'market', 'eq', 'sel'],
  ['ind', '產業', 'industry', 'eq', 'sel'],
  ['pmin', '股價 ≥', 'close', 'ge', 'num'],
  ['pmax', '股價 ≤', 'close', 'le', 'num'],
  ['vmin', '成交量 ≥（張）', 'volume', 'ge', 'num'],
  ['chgmin', '當日漲跌幅 ≥ %', 'change_pct', 'ge', 'num'],
  ['r20min', '20 日報酬 ≥ %', 'ret20', 'ge', 'num'],
  ['r20max', '20 日報酬 ≤ %', 'ret20', 'le', 'num'],
  ['pemax', '本益比 ≤', 'pe', 'le', 'num'],
  ['dymin', '殖利率 ≥ %', 'dividend_yield', 'ge', 'num'],
  ['revmin', '營收年增 ≥ %', 'revenue_yoy', 'ge', 'num'],
  ['fsmin', '外資連買 ≥（天）', 'foreign_streak', 'ge', 'num'],
  ['tsmin', '投信連買 ≥（天）', 'trust_streak', 'ge', 'num'],
  ['f5min', '外資 5 日買超 ≥（張）', 'foreign_5d', 'ge', 'num'],
  ['ma', '均線條件', 'ma', 'ma', 'sel'],
  ['etf', '股票 / ETF', 'id', 'etf', 'sel'],
];
const PRESETS = [
  ['外資連買 3 天', { fsmin: 3, vmin: 500, etf: 'stock' }, 'foreign_5d'],
  ['投信連買 3 天', { tsmin: 3, vmin: 300, etf: 'stock' }, 'trust_5d'],
  ['多頭排列', { ma: 'bull', vmin: 1000, etf: 'stock' }, 'ret20'],
  ['創 250 日新高', { ma: 'high', vmin: 500, etf: 'stock' }, 'value_e8'],
  ['高殖利率低本益比', { dymin: 5, pemax: 15, vmin: 200, etf: 'stock' }, 'dividend_yield'],
  ['營收年增 > 30%', { revmin: 30, vmin: 200, etf: 'stock' }, 'revenue_yoy'],
  ['20 日跌深', { r20max: -15, vmin: 500, etf: 'stock' }, 'ret20', 'asc'],
  ['熱門 ETF', { etf: 'etf' }, 'value_e8'],
];
const COLS = [
  ['close', '收盤', fprice], ['change_pct', '漲跌幅', spct, true], ['volume', '量(張)', fint], ['value_e8', '成交值(億)', v => fmt(v, 2)],
  ['ret5', '5日%', spct, true], ['ret20', '20日%', spct, true], ['ret60', '60日%', spct, true],
  ['foreign', '外資(張)', slots, true], ['foreign_5d', '外資5日', slots, true], ['foreign_streak', '外資連續', v => v ? (v > 0 ? `連買${v}` : `連賣${-v}`) : '—', true],
  ['trust', '投信(張)', slots, true], ['trust_5d', '投信5日', slots, true], ['trust_streak', '投信連續', v => v ? (v > 0 ? `連買${v}` : `連賣${-v}`) : '—', true],
  ['margin_chg_5d', '融資5日增減', slots, true], ['pe', '本益比', v => v ? fmt(v) : '—'], ['dividend_yield', '殖利率%', v => v ? fmt(v) : '—'], ['pb', '淨值比', v => v ? fmt(v) : '—'],
  ['revenue_yoy', '營收年增%', spct, true], ['eps_ytd', 'EPS(累計)', v => fmt(v)], ['mcap_e8', '市值(億)', v => v ? fint(v) : '—'],
];
async function screener(m, token) {
  const st = await get('stocks.json');
  if (token !== renderToken) return;
  document.title = '台股資料平台｜選股器';
  const F = Object.fromEntries(st.fields.map((k, i) => [k, i]));
  const params = new URLSearchParams(m[1] || '');
  const state = {}; params.forEach((v, k) => { state[k] = v; });
  let sortKey = state.sort || 'value_e8', sortDir = state.dir || 'desc', shown = 100;
  const inds = [...new Set(st.rows.map(r => r[F.industry]))].sort((a, b) => a.localeCompare(b, 'zh-Hant'));
  const opt = {
    market: [['', '全部'], ['上市', '上市'], ['上櫃', '上櫃']],
    ind: [['', '全部']].concat(inds.map(x => [x, x])),
    ma: [['', '不限'], ['above20', '站上月線（20 日）'], ['bull', '多頭排列（5>20>60）'], ['bear', '空頭排列（5<20<60）'], ['high', '創 250 日新高'], ['low', '創 250 日新低']],
    etf: [['', '全部'], ['stock', '只看股票'], ['etf', '只看 ETF']],
  };
  view.innerHTML = `
  <div class="pagehead"><h1>選股器</h1><span class="muted">${dlabel(st.date)} 收盤資料・共 ${fint(st.rows.length)} 檔上市櫃股票與 ETF</span></div>
  <section class="card">
    <div class="presets" id="presets">${PRESETS.map((p, i) => `<button class="chip" data-i="${i}">${p[0]}</button>`).join('')}<button class="chip" data-i="-1">清除條件</button></div>
    <details class="more" id="more-f" ${innerWidth > 720 ? 'open' : ''}><summary>篩選條件（${FILTERS.length} 項）</summary>
    <form class="filters" id="flt" onsubmit="return false">${FILTERS.map(f => f[4] === 'sel'
      ? `<label>${f[1]}<select name="${f[0]}">${opt[f[0]].map(o => `<option value="${esc(o[0])}">${esc(o[1])}</option>`).join('')}</select></label>`
      : `<label>${f[1]}<input name="${f[0]}" type="number" inputmode="decimal" step="any" placeholder="不限"></label>`).join('')}</form></details>
  </section>
  <div class="resbar"><b id="cnt"></b><span class="muted small" id="cond"></span><span class="sp"></span><button class="btn" id="csv">匯出 CSV</button><button class="btn" id="share">複製這組條件的連結</button></div>
  <section class="card" style="padding:0"><div class="scrollx sticky1" style="max-height:70vh"><table class="tbl" id="res"></table></div></section>
  <div style="text-align:center;margin-top:12px"><button class="btn" id="more" hidden>顯示更多</button></div>`;
  const form = $('#flt');
  const fill = () => FILTERS.forEach(f => { form.elements[f[0]].value = state[f[0]] ?? ''; });
  fill();
  const test = (r) => {
    for (const [k, , col, op] of FILTERS) {
      const v = state[k]; if (v === undefined || v === '') continue;
      if (op === 'eq') { if (r[F[col]] !== v) return false; continue; }
      if (op === 'etf') { const e = r[0].startsWith('00'); if ((v === 'etf') !== e) return false; continue; }
      if (op === 'ma') {
        const c = r[F.close], a5 = r[F.ma5], a20 = r[F.ma20], a60 = r[F.ma60];
        if (v === 'above20' && !(a20 && c > a20)) return false;
        if (v === 'bull' && !(a60 && a5 > a20 && a20 > a60 && c > a5)) return false;
        if (v === 'bear' && !(a60 && a5 < a20 && a20 < a60 && c < a5)) return false;
        if (v === 'high' && !(r[F.days] >= 120 && c >= r[F.high_250])) return false;
        if (v === 'low' && !(r[F.days] >= 120 && c <= r[F.low_250])) return false;
        continue;
      }
      const x = r[F[col]], t = Number(v);
      if (x === null || x === undefined) return false;
      if (op === 'ge' && !(x >= t)) return false;
      if (op === 'le' && !(x <= t)) return false;
    }
    return true;
  };
  let res = [];
  const render = () => {
    res = st.rows.filter(test);
    const k = F[sortKey]; const dir = sortDir === 'asc' ? 1 : -1;
    res.sort((a, b) => { const x = a[k], y = b[k]; if (x === null || x === undefined) return 1; if (y === null || y === undefined) return -1; return (x > y ? 1 : x < y ? -1 : 0) * dir; });
    $('#cnt').textContent = `符合 ${fint(res.length)} 檔`;
    const cond = FILTERS.filter(f => state[f[0]]).map(f => `${f[1].replace(/（.*?）/, '')} ${f[4] === 'sel' ? (opt[f[0]].find(o => o[0] === state[f[0]]) || [, state[f[0]]])[1] : state[f[0]]}`);
    $('#cond').textContent = cond.length ? '條件：' + cond.join('、') : '（未設條件，顯示全部）';
    $('#res').innerHTML = `<thead><tr><th>股票</th>${COLS.map(c => `<th class="sort ${sortKey === c[0] ? sortDir : ''}" data-k="${c[0]}">${c[1]}</th>`).join('')}</tr></thead><tbody>${res.slice(0, shown).map(r => `<tr data-id="${r[0]}"><td><div class="nm"><b>${esc(r[F.name])}</b><small>${r[0]}・${esc(r[F.industry])}</small></div></td>${COLS.map(c => { const v = r[F[c[0]]]; return `<td class="${c[3] ? sign(v) : ''}">${c[2](v)}</td>`; }).join('')}</tr>`).join('')}</tbody>`;
    $('#more').hidden = res.length <= shown;
    $('#more').textContent = `顯示更多（還有 ${fint(res.length - shown)} 檔）`;
    const p = new URLSearchParams(Object.entries(state).filter(([, v]) => v !== '' && v !== undefined));
    if (sortKey !== 'value_e8') p.set('sort', sortKey); if (sortDir !== 'desc') p.set('dir', sortDir);
    history.replaceState(null, '', '#/screener' + (p.toString() ? '?' + p : ''));
  };
  form.addEventListener('input', e => { state[e.target.name] = e.target.value; shown = 100; $$('#presets .chip').forEach(x => x.classList.remove('on')); render(); });
  form.addEventListener('change', e => { state[e.target.name] = e.target.value; shown = 100; render(); });
  $('#presets').addEventListener('click', e => {
    const b = e.target.closest('.chip'); if (!b) return; const i = +b.dataset.i;
    Object.keys(state).forEach(k => delete state[k]);
    if (i >= 0) { Object.assign(state, PRESETS[i][1]); sortKey = PRESETS[i][2]; sortDir = PRESETS[i][3] || 'desc'; } else { sortKey = 'value_e8'; sortDir = 'desc'; }
    Object.keys(state).forEach(k => { state[k] = String(state[k]); });
    $$('#presets .chip').forEach(x => x.classList.toggle('on', x === b && i >= 0));
    shown = 100; fill(); render();
  });
  $('#res').addEventListener('click', e => {
    const th = e.target.closest('th.sort');
    if (th) { if (sortKey === th.dataset.k) sortDir = sortDir === 'desc' ? 'asc' : 'desc'; else { sortKey = th.dataset.k; sortDir = 'desc'; } render(); return; }
    rowNav(e);
  });
  $('#more').addEventListener('click', () => { shown += 200; render(); });
  $('#csv').addEventListener('click', () => {
    const head = ['代號', '名稱', '市場', '產業'].concat(COLS.map(c => c[1]));
    const lines = [head].concat(res.map(r => [r[0], r[F.name], r[F.market], r[F.industry]].concat(COLS.map(c => r[F[c[0]]] ?? ''))));
    const blob = new Blob(['﻿' + lines.map(l => l.map(x => /[",\n]/.test(String(x)) ? `"${String(x).replace(/"/g, '""')}"` : x).join(',')).join('\n')], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `選股結果_${st.date}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $('#share').addEventListener('click', async () => { try { await navigator.clipboard.writeText(location.href); $('#share').textContent = '已複製 ✓'; } catch (e) { prompt('複製這個連結：', location.href); } setTimeout(() => { const b = $('#share'); if (b) b.textContent = '複製這組條件的連結'; }, 1600); });
  render();
}

// ======================================================================
// 自選股
// ======================================================================
async function watchPage(m, token) {
  const st = await get('stocks.json');
  if (token !== renderToken) return;
  document.title = '台股資料平台｜自選股';
  const F = Object.fromEntries(st.fields.map((k, i) => [k, i]));
  const w = watchList();
  const rows = w.map(id => st.rows.find(r => r[0] === id)).filter(Boolean);
  view.innerHTML = `<div class="pagehead"><h1>自選股</h1><span class="muted">存在這台裝置的瀏覽器裡（不會上傳）・用上方搜尋加入、在個股頁按 ☆</span></div>
  ${rows.length ? `<section class="card" style="padding:0"><div class="scrollx"><table class="tbl" id="wt"><thead><tr><th>股票</th><th class="hide-sm">近 60 日</th><th>收盤</th><th>漲跌幅</th><th>量(張)</th><th>外資(張)</th><th>投信(張)</th><th class="hide-sm">20日%</th><th></th></tr></thead><tbody>
  ${rows.map(r => `<tr data-id="${r[0]}"><td><div class="nm"><b>${esc(r[F.name])}</b><small>${r[0]}</small></div></td><td class="hide-sm"><canvas class="spark" data-id="${r[0]}" width="120" height="32" style="width:120px;height:32px"></canvas></td><td>${fprice(r[F.close])}</td><td class="${sign(r[F.change_pct])}">${spct(r[F.change_pct])}</td><td>${fint(r[F.volume])}</td><td class="${sign(r[F.foreign])}">${slots(r[F.foreign])}</td><td class="${sign(r[F.trust])}">${slots(r[F.trust])}</td><td class="hide-sm ${sign(r[F.ret20])}">${spct(r[F.ret20])}</td><td><button class="btn rm" data-rm="${r[0]}" aria-label="移除 ${esc(r[F.name])}">移除</button></td></tr>`).join('')}</tbody></table></div></section>`
    : '<div class="empty">還沒有自選股。用上方搜尋找到股票後，按「☆ 加入自選」。</div>'}`;
  const wt = $('#wt');
  if (!wt) return;
  wt.addEventListener('click', e => { const b = e.target.closest('[data-rm]'); if (b) { e.stopPropagation(); toggleWatch(b.dataset.rm); router(); return; } rowNav(e); });
  for (const cv of $$('canvas.spark')) {
    if (getComputedStyle(cv).display === 'none') continue;
    get(`stock/${cv.dataset.id}.json`).then(d => {
      const xs = d.close.slice(-60); const mn = Math.min(...xs), mx = Math.max(...xs);
      const dpr = devicePixelRatio || 1; cv.width = 120 * dpr; cv.height = 32 * dpr; const g = cv.getContext('2d'); g.scale(dpr, dpr);
      g.strokeStyle = xs[xs.length - 1] >= xs[0] ? C.up : C.down; g.lineWidth = 1.5; g.beginPath();
      xs.forEach((v, i) => { const x = i / (xs.length - 1) * 118 + 1, y = 30 - (mx === mn ? 0.5 : (v - mn) / (mx - mn)) * 28; i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke();
    }).catch(() => { });
  }
}

// ======================================================================
// API 文件
// ======================================================================
async function apiPage(m, token) {
  document.title = '台股資料平台｜API 文件';
  const base = new URL(API, location.href).href;
  const st = STATUS || await get('status.json');
  if (token !== renderToken) return;
  const eps = [
    ['status.json', '資料新鮮度：最新交易日、每個資料集的最新日期與近 20 日缺漏、最近 30 次排程紀錄。'],
    ['stocks.json', '全部上市櫃股票與 ETF 最新一日的 40 個指標（收盤、漲跌、均線、報酬率、法人、融資券、估值、營收、EPS）。表格格式 {fields, rows}，選股器就是用這支。'],
    ['search.json', '搜尋用的輕量清單：[代號, 名稱, 市場, 產業]。'],
    ['market.json', '加權指數日 K 與成交值、漲跌家數、產業漲跌（市值加權）、市值前 120 大熱力圖、7 種排行榜。'],
    ['stock/2330.json', '個股：日期、開高低收、成交量（張）、外資／投信／自營商買賣超（張）、融資／融券餘額（張）、本益比／殖利率／淨值比、近 24 個月月營收、綜合損益。'],
    ['stock/2330.csv', '個股日資料 CSV（UTF-8 BOM，Excel 直接開不會亂碼）。'],
    ['index.json', 'API 目錄（本頁的機器可讀版本）。'],
  ];
  view.innerHTML = `<div class="pagehead"><h1>靜態 JSON API</h1><span class="muted">免金鑰、免註冊、可跨網域（CORS）讀取</span></div>
  <section class="card doc">
    <h2>怎麼運作</h2>
    <p>每個交易日晚上，GitHub Actions 依排程執行爬蟲，向證交所、櫃買中心與公開資訊觀測站抓取當天公開資料，存成每日一檔的原始資料（<code>data</code> 分支），再把它「預先算好」成下面這些 JSON 檔，隨網站一起發布到 GitHub Pages。沒有資料庫、沒有伺服器，所以不用付費、不會當機，讀取就是下載一個檔案。</p>
    <p>基底網址：<code>${esc(base)}</code>　目前資料日：<b>${st.latest_trading_day}</b>，共 ${st.trading_days} 個交易日、${fint(st.stocks)} 檔。</p>
    <h2>端點</h2>
    ${eps.map(e => `<div class="ep"><div><code>GET ${esc(e[0])}</code><p>${esc(e[1])}</p></div><button class="btn try" data-p="${esc(e[0])}">試試看</button></div>`).join('')}
    <pre id="out" hidden></pre>
    <h2>範例程式</h2>
    <p>Python（只用標準函式庫）：</p>
<pre>import json, urllib.request
BASE = "${esc(base)}"
d = json.load(urllib.request.urlopen(BASE + "stock/2330.json"))
print(d["name"], d["dates"][-1], d["close"][-1], "外資", d["foreign"][-1], "張")

# 選股：外資連買 3 天以上、成交量 1000 張以上
s = json.load(urllib.request.urlopen(BASE + "stocks.json"))
F = {k: i for i, k in enumerate(s["fields"])}
for r in s["rows"]:
    if (r[F["foreign_streak"]] or 0) >= 3 and (r[F["volume"]] or 0) >= 1000:
        print(r[F["id"]], r[F["name"]], r[F["foreign_5d"]])</pre>
    <p>pandas：</p>
<pre>import pandas as pd
df = pd.read_csv("${esc(base)}stock/2330.csv", parse_dates=["日期"], index_col="日期")
print(df.tail())</pre>
    <p>JavaScript：</p>
<pre>const d = await fetch("${esc(base)}market.json").then(r =&gt; r.json());
console.log(d.taiex.close.at(-1));</pre>
    <h2>欄位與單位</h2>
    <ul>
      <li>價格：元，<b>未還原權息</b>（除權息日 K 線會出現缺口；報酬率欄位也未調整）。</li>
      <li>成交量、法人買賣超、融資融券：<b>張</b>（1 張＝1,000 股，四捨五入）。外資＝外陸資（不含外資自營商）＋外資自營商。</li>
      <li>月營收、損益金額：千元（與官方相同）。<code>value_e8</code>、<code>mcap_e8</code>：億元。</li>
      <li>估算市值＝收盤價 ×（實收資本額 ÷ 每股面額），含特別股股本，僅供排序參考。</li>
      <li>EPS 為綜合損益表「本年累計」數字（例如 2026Q3＝前三季累計）。</li>
      <li><code>foreign_streak</code>：外資連續買超（正）或賣超（負）天數。</li>
    </ul>
    <h2>stocks.json 欄位</h2>
    <pre>${esc((await get('stocks.json')).fields.join(', '))}</pre>
    <h2>更新時間</h2>
    <p>排程（台灣時間）：週一至週五 <b>22:30</b>（抓當天股價、法人、融資券）＋ 隔天 <b>08:30</b>（補抓前一晚還沒公布或失敗的資料、更新估值與營收）。</p>
    <p>注意：GitHub Actions 的排程不保證準時，尖峰時段常延遲數分鐘到一小時以上，偶爾會跳過；因此每次執行都會自動往回檢查最近 10 天、補齊缺的日期。實際更新時間請看「資料狀態」頁。</p>
    <h2>使用規範</h2>
    <p>本 API 是個人學習作品，資料整理自官方公開資訊，可能延遲或有誤，不構成投資建議；正式用途請以臺灣證券交易所、證券櫃檯買賣中心、公開資訊觀測站公告為準，並遵守各來源網站的使用條款。請勿高頻率重複下載。</p>
  </section>`;
  view.addEventListener('click', async e => {
    const b = e.target.closest('.try'); if (!b) return;
    const out = $('#out'); out.hidden = false; out.textContent = '讀取中…';
    b.after(out);
    try {
      const r = await fetch(API + b.dataset.p); const txt = await r.text();
      const size = (txt.length / 1024).toFixed(1);
      let pretty = txt;
      if (b.dataset.p.endsWith('.json')) { const j = JSON.parse(txt); pretty = JSON.stringify(j, (k, v) => Array.isArray(v) && v.length > 8 && typeof v[0] !== 'object' ? [...v.slice(0, 3), `…共 ${v.length} 筆…`, ...v.slice(-2)] : Array.isArray(v) && v.length > 5 ? [...v.slice(0, 3), `…共 ${v.length} 筆…`] : v, 2); }
      else pretty = txt.split('\n').slice(0, 12).join('\n') + '\n…';
      out.textContent = `HTTP ${r.status}・${size} KB（長陣列已截短顯示）\n\n` + pretty;
    } catch (err) { out.textContent = '失敗：' + err.message; }
  });
}

// ======================================================================
// 資料狀態
// ======================================================================
async function statusPage(m, token) {
  cache.delete('status.json');
  const st = await get('status.json');
  if (token !== renderToken) return;
  document.title = '台股資料平台｜資料狀態';
  const f = freshness(st);
  const names = { price_twse: '上市 每日收盤行情', price_tpex: '上櫃 每日收盤行情', inst_twse: '上市 三大法人買賣超', inst_tpex: '上櫃 三大法人買賣超', margin_twse: '上市 融資融券餘額', margin_tpex: '上櫃 融資融券餘額' };
  const src = { price_twse: '證交所 MI_INDEX', price_tpex: '櫃買 dailyQuotes', inst_twse: '證交所 T86', inst_tpex: '櫃買 insti/dailyTrade', margin_twse: '證交所 MI_MARGN', margin_tpex: '櫃買 margin/balance' };
  const gen = new Date(st.generated_at);
  view.innerHTML = `<div class="pagehead"><h1>資料狀態</h1><span class="pill ${f.cls}"><span class="dot" style="background:currentColor;margin:0"></span>${f.msg}</span></div>
  <section class="grid g-kpi">
    <div class="card kpi"><div class="lab">最新交易日</div><div class="val">${st.latest_trading_day}</div><div class="chg muted">${dlabel(st.latest_trading_day)}</div></div>
    <div class="card kpi"><div class="lab">網站最後建置</div><div class="val" style="font-size:18px">${gen.toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false })}</div><div class="chg muted">${f.ago}（台灣時間）</div></div>
    <div class="card kpi"><div class="lab">涵蓋交易日</div><div class="val">${st.trading_days}</div><div class="chg muted">${st.first_day} 起</div></div>
    <div class="card kpi"><div class="lab">股票＋ETF</div><div class="val">${fint(st.stocks)}</div><div class="chg muted">公司基本資料 ${fint(st.fundamentals.companies)} 家</div></div>
  </section>
  <section class="card" style="margin-top:14px"><h2>每日資料集<span class="sub">近 20 個交易日的缺漏會列出來，下次排程自動補抓</span></h2><div class="scrollx"><table class="tbl"><thead><tr><th>資料集</th><th>來源</th><th>最新日期</th><th>累積天數</th><th>近 20 日缺漏</th></tr></thead><tbody>
  ${Object.entries(st.datasets).map(([k, v]) => `<tr style="cursor:default"><td>${names[k] || k}</td><td class="muted">${src[k] || ''}</td><td class="${v.latest === st.latest_trading_day ? '' : 'up'}">${v.latest || '—'}</td><td>${v.days}</td><td>${v.missing_recent.length ? `<span class="pill warn">${v.missing_recent.length} 天：${v.missing_recent.slice(-3).join('、')}${v.missing_recent.length > 3 ? '…' : ''}</span>` : '<span class="pill ok">完整</span>'}</td></tr>`).join('')}
  <tr style="cursor:default"><td>加權指數 OHLC／成交值</td><td class="muted">證交所 MI_5MINS_HIST、FMTQIK</td><td>${st.taiex_latest || '—'}</td><td>—</td><td>—</td></tr>
  <tr style="cursor:default"><td>本益比／殖利率／淨值比</td><td class="muted">證交所、櫃買 OpenAPI</td><td>${st.fundamentals.valuation_date ? rocToIso(st.fundamentals.valuation_date) : '—'}</td><td>最新一日</td><td>—</td></tr>
  <tr style="cursor:default"><td>月營收</td><td class="muted">OpenAPI＋公開資訊觀測站</td><td>${st.fundamentals.revenue_latest_month || '—'}</td><td>—</td><td>—</td></tr>
  <tr style="cursor:default"><td>綜合損益表（EPS）</td><td class="muted">證交所、櫃買 OpenAPI</td><td>${st.fundamentals.income_latest_period || '—'}</td><td>每季累積</td><td>—</td></tr>
  </tbody></table></div>
  <p class="small muted">休市日（近 60 個交易日內）：${st.closed_days_recent.length ? st.closed_days_recent.join('、') : '無'}</p></section>
  <section class="card" style="margin-top:14px"><h2>最近的排程紀錄<span class="sub">GitHub Actions・台灣時間</span></h2><div class="scrollx"><table class="tbl"><thead><tr><th>開始時間</th><th>模式</th><th>耗時</th><th>請求數</th><th>重試</th><th>新增檔案</th><th>錯誤／備註</th></tr></thead><tbody>
  ${st.runs.map(r => `<tr style="cursor:default"><td>${(r.start || '').replace('T', ' ').slice(0, 16)}</td><td class="muted">${esc(r.mode || '')}</td><td>${fmt(r.seconds, 0)} 秒</td><td>${r.requests ?? '—'}</td><td>${r.retries ?? 0}</td><td>${r.new_files}</td><td style="white-space:normal;text-align:left;max-width:420px" class="small ${r.errors.length ? 'up' : 'muted'}">${esc([...r.errors, ...(r.notes || [])].join('；') || '—')}</td></tr>`).join('')}
  </tbody></table></div>
  <p class="small muted">排程：週一至週五台灣時間 22:30 與隔天 08:30。GitHub 的排程常延遲、偶爾略過，所以每次執行都會往回補最近 10 天缺的資料。</p></section>`;
}
function rocToIso(s) { s = String(s); if (s.length < 7) return s; return `${+s.slice(0, 3) + 1911}-${s.slice(3, 5)}-${s.slice(5, 7)}`; }

// ---------- 啟動 ----------
loadStatus();
router();
if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => { }));
