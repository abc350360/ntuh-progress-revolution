// Progress note 工作畫面的顯示層：把資料模型 M 畫進 shadow root。不碰網路，也不碰病歷表單。
const PNW_VIEW = (() => {
  'use strict';
  const H = 3600e3, DAY = 24 * H;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const pad2 = (n) => String(n).padStart(2, '0');
  const md = (t) => { const d = new Date(t); return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`; };
  const hm = (t) => { const d = new Date(t); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
  const dayStart = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return +d; };
  const signed = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(Math.round(n));
  const icon = (id) => `<svg class="ic" aria-hidden="true"><use href="#i-${id}"/></svg>`;
  const WEEK = '日一二三四五六';
  const fin = Number.isFinite;

  const SPRITE = `<svg width="0" height="0" style="position:absolute" aria-hidden="true">
<symbol id="i-insert" viewBox="0 0 16 16"><path d="M13 3v4.5a2 2 0 0 1-2 2H4M6.5 6.5 3.5 9.5l3 3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-rows" viewBox="0 0 16 16"><path d="M2.5 4h11M2.5 8h11M2.5 12h11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></symbol>
<symbol id="i-list" viewBox="0 0 16 16"><path d="M2.5 3.5h4v9h-4zM9 4.5h4.5M9 8h4.5M9 11.5h4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-side" viewBox="0 0 16 16"><path d="M2.5 3h11v10h-11zM6.5 3v10M3.8 5.5h1.4M3.8 8h1.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-tray" viewBox="0 0 16 16"><path d="M2.5 9.5h3l1 2h3l1-2h3M4 3.5h8l1.5 6v3.5h-11V9.5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-zoom" viewBox="0 0 16 16"><circle cx="7" cy="7" r="4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M10 10l3.5 3.5M5.2 7h3.6M7 5.2v3.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-compact" viewBox="0 0 16 16"><path d="M2.5 8h11M8 2.5v3.5M6 4.3 8 6l2-1.7M8 13.5V10M6 11.7 8 10l2 1.7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-fit" viewBox="0 0 16 16"><path d="M2.5 3.5h11v9h-11zM8 5.5v5M6.3 7 8 5.5 9.7 7M6.3 9 8 10.5 9.7 9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-reload" viewBox="0 0 16 16"><path d="M13 8a5 5 0 1 1-1.6-3.7M13 3v2.6h-2.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-chev" viewBox="0 0 16 16"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-close" viewBox="0 0 16 16"><path d="M6 3.5 10.5 8 6 12.5M2.5 3v10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></symbol>
</svg>`;
  const SHELL = `${SPRITE}
<button class="reopen" type="button" id="btnReopen" hidden>工作畫面</button>
<div class="dock" id="dock">
  <div class="split-dock" id="splitDock" title="拖曳調整工作畫面的寬度；雙擊回到預設"></div>
  <div class="bar">
    <b id="barBed"></b><span class="iso" id="barIso" hidden></span><span class="dim" id="barWho"></span>
    <label class="dim" for="baseSel">上一篇</label><select id="baseSel" title="「自上一篇以來」要從哪一篇 note 算起"></select>
    <div class="seg" role="group" aria-label="時間軸範圍"><button type="button" data-range="24">24h</button><button type="button" data-range="72" aria-pressed="true">3 天</button><button type="button" data-range="168">7 天</button><button type="button" data-range="custom" title="自己指定時間軸要看幾天">自訂</button></div>
    <label class="range-n" id="rangeBox" hidden><input type="number" id="rangeDays" min="1" max="60" step="1" value="14" aria-label="時間軸天數"> 天</label>
    <button class="bar-btn" type="button" id="btnVs" aria-pressed="true" title="生命徵象：展開或收合整個時間軸（收合時只留一行最新數值）">${icon('chev')}<span class="t">生命徵象</span></button>
    <button class="bar-btn" type="button" id="btnScale" aria-pressed="true" title="放大：各列刻度依這段時間的數值放大，起伏看得清楚；關掉回到固定的臨床刻度（跨天、跨病人比較嚴重度用）">${icon('zoom')}<span class="t">放大</span></button>
    <button class="bar-btn" type="button" id="btnCompact" aria-pressed="false" title="精簡：時間軸只留體溫、抗生素、培養">${icon('compact')}<span class="t">精簡</span></button>
    <button class="bar-btn primary" type="button" id="btnFill" title="一鍵帶入：把 V/S、上一篇之後的新 Lab、影像、培養與病原檢驗、管路放進這篇 note 對應的地方。只填空的地方、只加不刪；V/S 那一段如果全是舊數值會換成新的。不會存檔。">${icon('insert')}帶入</button>
    <button class="bar-btn" type="button" id="btnFit" aria-pressed="true" title="展開欄位：PAP 的診斷、Assessment、Plan 依內容自動拉高，不用在小格子裡捲；空的 Brief Summary of yesterday 收成一行，點進去才展開">${icon('fit')}<span class="t">展開</span></button>
    <button class="bar-btn" type="button" id="btnTray" title="交班：把這位病人最新的 note 與目前資料收進交班匣，最後一次複製全部病人貼給 Codex">${icon('tray')}<span class="t">交班</span><span class="cnt" id="trayN"></span></button>
    <span class="status" id="status" role="status" aria-live="polite"></span>
    <button class="bar-btn" type="button" id="btnList" aria-pressed="false" title="清單：顯示或隱藏 HIS 左邊的 note 清單">${icon('side')}<span class="t">清單</span></button>
    <button class="bar-btn" type="button" id="btnReload" title="重抓：重新抓這位病人的資料">${icon('reload')}<span class="t">重抓</span></button>
    <button class="bar-btn" type="button" id="btnHide" title="收起：收起工作畫面，回到 HIS 原本的版面">${icon('close')}<span class="t">收起</span></button>
  </div>
  <div class="ctx" id="ctx" hidden></div>
  <section class="tl" id="tl" aria-label="生命徵象、I/O、抗生素與培養的共同時間軸">
    <div class="tl-sum" id="tlSum" hidden></div>
    <div class="tl-legend" id="tlLegend"></div>
    <div class="tl-plot" id="tlPlot"><svg id="tlSvg" role="img" aria-label="時間軸圖"></svg><div class="tl-read" id="tlRead" hidden></div></div>
  </section>
  <div class="split-h" id="splitH" role="separator" aria-orientation="horizontal" title="上下拖曳調整時間軸的高度；雙擊回到預設"></div>
  <div class="ref" id="ref"><div class="col col1" id="col1"></div><div class="split-v" data-split="0" role="separator" aria-orientation="vertical" title="左右拖曳調整欄寬；雙擊回到預設"></div><div class="col col2" id="col2"></div><div class="split-v" data-split="1" role="separator" aria-orientation="vertical" title="左右拖曳調整欄寬；雙擊回到預設"></div><div class="col col3" id="col3"></div></div>
</div>`;

  const ATC = { J: '抗感染', C: '心血管', A: '腸胃與代謝', B: '血液與輸液', N: '神經與止痛', R: '呼吸', H: '荷爾蒙', L: '抗腫瘤與免疫', M: '肌肉骨骼', S: '眼耳', D: '皮膚', G: '泌尿生殖', P: '抗寄生蟲', V: '其他' };
  const shortSpec = (s) => {
    const u = String(s || '').toUpperCase();
    if (/BLOOD/.test(u)) return 'B/C';
    if (/URINE/.test(u)) return 'U/C';
    if (/SPUTUM/.test(u)) return 'Sp/C';
    if (/BRONCH|BAL|TRACHEAL|ENDOTRACH/.test(u)) return 'Sputum';
    if (/PLEURAL/.test(u)) return 'Pleural';
    if (/STOOL/.test(u)) return 'Stool';
    if (/ASCIT/.test(u)) return 'Ascites';
    if (/CSF/.test(u)) return 'CSF';
    if (/TIP|CVC|CVP|CATHETER/.test(u)) return 'Tip';
    if (/PUS|WOUND|ABSCESS/.test(u)) return 'Wound';
    if (/DRAIN/.test(u)) return 'Drain';
    if (/SWAB/.test(u)) return 'Swab';
    return String(s || '?').split(/\s+/).slice(0, 2).join(' ').slice(0, 14);
  };
  const orgBase = (s) => String(s || '').replace(/\s+(\d\+|[<>]?=?\s*[\d,]+(\s*CFU\/mL)?)\s*$/i, '').replace(/\s+/g, ' ').trim();
  const orgAbbr = (s) => orgBase(s).replace(/^([A-Z])[a-z]+\s+(?=[a-z])(?!species\b|spp\b|sp\.|complex\b|group\b)/, '$1. ');
  const imgKind = (t) => (/chest|cxr/i.test(t) && !/CT/.test(t) ? 'CXR' : /\bCT\b/i.test(t) ? 'CT' : /MR/i.test(t) ? 'MRI' : /echo|sono|ultra/i.test(t) ? 'Sono' : /KUB|abdomen/i.test(t) ? 'KUB' : 'Image');
  const CX_ITEM = /Culture|ID\+DS|ID C\.|Campy|Anaerobic|Gram|AF Stain|AFS|Fung|Identification|KOH|screening/i;

  function create(root, M, hooks) {
    const $ = (s) => root.querySelector(s);
    const $$ = (s) => [...root.querySelectorAll(s)];
    const ui = { range: 72, compact: window.innerHeight < 820, abn: false, quiet: false, inDetail: false, dayHi: null, pin: null, labDays: 14, labPage: 0, abxOld: false, labPick: null };
    // 個人設定記在這台電腦的瀏覽器（所有病人共用）：哪些區塊收合、Lab 不顯示哪些項目
    const pget = (k, d) => { try { const v = localStorage.getItem('pnw.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
    const pset = (k, v) => { try { localStorage.setItem('pnw.' + k, JSON.stringify(v)); } catch (e) { /* 只是記不住 */ } };
    const fold = Object.assign({ since: true, nursing: true, handoff: true }, pget('fold', {}));
    // 版面：時間軸高度（0＝預設，視窗高的 58%）、生命徵象收合、刻度放大、三欄的比例
    ui.tlH = +pget('tlH', 0) || 0; ui.vsFold = !!pget('vsFold', false); ui.scale = pget('tlScale', 'zoom'); ui.cols = pget('cols', null);
    // Lab 每個項目都顯示；勾選是「帶入 note」（使用者 2026-12-16：怕漏看，全部要看得到）。
    // labOn 只存使用者改過的（'組|項目' 或舊版留下的 '項目'），沒改過的用預設：eGFR、DC 不帶；
    // 血氣只帶 pH、PCO2、HCO3、BE、LA，A gas 再多 PO2
    let labOv = pget('labOn', null);
    if (!labOv || typeof labOv !== 'object') {
      labOv = {};
      const old = pget('labHide', null);
      if (Array.isArray(old)) { old.forEach((k) => { labOv[k] = false; }); if (!old.includes('eGFR')) labOv.eGFR = true; }
      pset('labOn', labOv);
    }
    const VGAS_ON = ['pH', 'PCO2', 'HCO3', 'BE', 'LA'];
    const labDefOn = (g, k) => (k === 'eGFR' || g === 'DC' ? false : g === 'V gas' ? VGAS_ON.includes(k) : g === 'A gas' || g === 'Gas' ? VGAS_ON.includes(k) || k === 'PO2' : true);
    const labOn = (g, k) => { const gk = g + '|' + k; return gk in labOv ? !!labOv[gk] : k in labOv ? !!labOv[k] : labDefOn(g, k); };
    const setLabOn = (g, k, v) => { labOv[g + '|' + k] = !!v; pset('labOn', labOv); };
    // 給 PNLab.process 的 hide：目前表格裡不帶的（'組|項目'），加上舊版的單項設定與 eGFR
    const labOffKeys = () => {
      const out = new Set(Object.entries(labOv).filter(([k, v]) => !v && !k.includes('|')).map(([k]) => k));
      if (!('eGFR' in labOv)) out.add('eGFR');
      for (const g of (LM && LM.groups) || []) for (const r of g.rows) if (!labOn(g.name, r.k)) out.add(g.name + '|' + r.k);
      return [...out];
    };
    const secOpen = (key, title, head, cls) => `<section class="sec ${cls || ''} ${fold[key] ? 'folded' : ''}" data-sec="${key}"><div class="sec-h"><button class="fold" type="button" data-fold="${key}" aria-expanded="${!fold[key]}" title="展開或收合「${esc(title)}」" aria-label="展開或收合「${esc(title)}」">${icon('chev')}</button><h2>${esc(title)}</h2>${head || ''}</div><div class="sec-b">`;
    const secClose = '</div></section>';
    const INS = [];
    function insBtn(text, label, withText) {
      INS.push({ text, label });
      return `<button class="${withText ? 'ib ib-text' : 'ib'}" type="button" data-ins="${INS.length - 1}" title="插入 note：${esc(label)}" aria-label="插入 note：${esc(label)}">${icon('insert')}${withText ? esc(withText) : ''}</button>`;
    }
    const now = () => M.now;
    const base = () => (fin(M.base) ? M.base : M.now - DAY);
    const dayNo = (start, at) => Math.round((dayStart(at == null ? now() : at) - dayStart(start)) / DAY) + 1;
    // [Abx] 一行：「Brosym 2000 mg IV Q12H 11/23- (D11)」；已停的寫「… 11/23-12/01」（使用者 2026-12-03）
    const abxLineOf = (a) => { const head = [a.name, a.dose].filter(Boolean).join(' '); return a.end != null ? `${head} ${md(a.start)}-${md(a.end)}` : `${head} ${md(a.start)}- (D${dayNo(a.start)})`; };
    const stateNote = (key, label) => (M.err[key] ? `<p class="note err">${esc(label)}抓取失敗：${esc(M.err[key])}</p>` : M.loading.has(key) ? `<p class="note">${esc(label)}載入中…</p>` : '');
    let sayTimer = 0;
    function say(msg, kind) {
      const el = $('#status');
      el.textContent = msg; el.title = msg; el.className = 'status' + (kind ? ' ' + kind : '');
      clearTimeout(sayTimer);
      if (kind) sayTimer = setTimeout(() => { el.className = 'status'; }, 4000);
    }

    /* ---------- 整理：培養清單、藥敏、Lab 表 ---------- */
    function cultureList() {
      const list = [];
      const byNo = new Map();
      (M.micro || []).forEach((e, i) => {
        const it = { id: 'm' + i, t: e.t, spec: e.spec, short: shortSpec(e.spec), status: e.orgs.length ? 'grown' : 'ng', e, pend: [] };
        list.push(it); if (e.no) byNo.set(e.no, it);
      });
      (M.pending || []).forEach((p, i) => {
        const cx = p.items.filter((x) => CX_ITEM.test(x.name));
        if (!cx.length) return;
        const hit = byNo.get(p.no);
        if (hit) { hit.pend = cx.map((x) => x.name); if (hit.status !== 'grown') hit.status = 'pending'; return; }
        list.push({ id: 'p' + i, no: p.no, t: p.t, spec: p.spec, short: shortSpec(p.spec), status: 'pending', e: null, pend: cx.map((x) => x.name) });
      });
      // 入院前 7 天以前、到現在還沒出的（前一次住院的 TB 培養這類）不列，和 [Pathogen] 同一個規則
      const am = String(M.P && M.P.adm || '').match(/(\d{4})\/(\d{1,2})\/(\d{1,2})/);
      const cut = am ? new Date(+am[1], +am[2] - 1, +am[3]).getTime() - 7 * DAY : NaN;
      return list.filter((c) => fin(c.t) && !(fin(cut) && c.t < cut && c.status === 'pending')).sort((a, b) => b.t - a.t);
    }
    function isolates() {
      const by = new Map();
      for (const e of M.micro || []) for (const s of e.sens) {
        const org = orgAbbr(s.org);
        const key = org + '|' + s.list.map((x) => x.code + x.sir).join(',');
        if (!by.has(key)) by.set(key, { org, list: s.list, from: [] });
        by.get(key).from.push({ t: e.t, short: shortSpec(e.spec) });
      }
      return [...by.values()].sort((a, b) => Math.max(...b.from.map((f) => f.t)) - Math.max(...a.from.map((f) => f.t)));
    }
    const drugKey = (s) => String(s || '').toLowerCase().replace(/[^a-z/ ]/g, ' ').trim().split(/[\s/]+/)[0];
    function sirFor(abx, iso) {
      const g = drugKey(abx.generic || abx.name), n = drugKey(abx.name);
      return iso.list.find((x) => { const k = drugKey(x.drug); return k && (k === g || k === n); }) || null;
    }
    function labModel(fit) {
      const s = M.labs && M.labs.summary;
      if (!s || !s.blood) return null;
      const yr = new Date(now()).getFullYear();
      const msOfKey = (k) => { const m = String(k).match(/^(\d{1,2})\/(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/); if (!m) return NaN; let t = +new Date(yr, +m[1] - 1, +m[2], +(m[3] || 0), +(m[4] || 0)); if (t > now() + 2 * DAY) t = +new Date(yr - 1, +m[1] - 1, +m[2], +(m[3] || 0), +(m[4] || 0)); return t; };
      const sets = [{ name: null, set: s.blood }, ...Object.entries(s.special || {}).map(([name, set]) => ({ name, set }))];
      const dayOf = (k) => String(k).split(' ')[0];
      const allDays = new Map();
      // 抽血日只算表格裡真的會出現值的那幾天：培養、病原檢驗這些不放在 Lab 表格的欄位不算（使用者 2026-12-16：沒抽血的日子不要出現）
      const PL = window.PNLab || {};
      const shownItem = (set, it) => set !== s.blood || (!CX_ITEM.test(it.name) && !(PL.isPathogenCol && PL.isPathogenCol(it.name)));
      for (const { set } of sets) set.dates.forEach((k, i) => { const t = msOfKey(k); if (fin(t) && set.items.some((it) => it.vals[i] && shownItem(set, it))) allDays.set(dayOf(k), dayStart(t)); });
      // 範圍內（近 ui.labDays 天）的抽血日；欄位放不下時只顯示其中 fit 個，用翻頁看更早的
      const inRange = [...allDays].map(([d, ms]) => ({ d, ms })).filter((c) => c.ms >= dayStart(now() - (ui.labDays - 1) * DAY)).sort((a, b) => a.ms - b.ms);
      const total = inRange.length;
      const maxPage = Math.max(0, total - fit);
      ui.labPage = Math.min(ui.labPage, maxPage);
      const cols = inRange.slice(Math.max(0, total - fit - ui.labPage), total - ui.labPage);
      cols.forEach((c) => { c.times = []; });
      const colIdx = new Map(cols.map((c, i) => [c.d, i]));
      const rowOf = (set, it, label) => {
        const cells = cols.map(() => null);
        set.dates.forEach((k, i) => {
          const ci = colIdx.get(dayOf(k)); const v = it.vals[i];
          if (ci == null || !v) return;
          const tm = (String(k).split(' ')[1] || '');
          if (tm && !cols[ci].times.includes(tm)) cols[ci].times.push(tm);
          const cur = cells[ci];
          cells[ci] = { v, lv: it.level[i], tm, more: cur ? cur.more + 1 : 0, all: (cur ? cur.all : []).concat(`${tm || dayOf(k)} ${v}`) };
        });
        if (!cells.some(Boolean)) return null;
        const all = set.dates.map((k, i) => ({ t: msOfKey(k), v: it.vals[i], lv: it.level[i] })).filter((p) => p.v && fin(p.t));
        return { k: label || it.name, unit: it.unit, ref: it.ref, cells, all };
      };
      const groups = [];
      const blood = new Map(s.blood.items.map((it) => [it.name, it]));
      const used = new Set();
      const defs = [];
      for (const [title, keys] of s.groups) {
        if (title === 'Electrolytes') { const r = defs.find((d) => d[0] === 'Renal & e-'); if (r) { r[1].push(...keys); continue; } }
        defs.push([title === 'Renal' ? 'Renal & e-' : title, keys.slice()]);
      }
      const attach = s.attach || {};
      for (const [title, keys] of defs) {
        const order = [];
        for (const k of keys) { if (!order.includes(k)) order.push(k); if (attach[k] && !order.includes(attach[k])) order.push(attach[k]); }
        const rows = order.map((k) => { const it = blood.get(k); if (!it) return null; used.add(k); return rowOf(s.blood, it); }).filter(Boolean);
        if (rows.length) groups.push({ name: title, rows });
      }
      const isDrug = (n) => !!(PL.drugOf && PL.drugOf(n));
      const isPancreas = (n) => !!(PL.pancreasOf && PL.pancreasOf(n));
      const restItems = s.blood.items.filter((it) => !used.has(it.name) && !CX_ITEM.test(it.name) && !(PL.isPathogenCol && PL.isPathogenCol(it.name)));
      const pancreasRows = restItems.filter((it) => isPancreas(it.name)).map((it) => rowOf(s.blood, it)).filter(Boolean);
      if (pancreasRows.length) groups.push({ name: 'Pancreas', rows: pancreasRows });
      const drugRows = restItems.filter((it) => isDrug(it.name)).map((it) => rowOf(s.blood, it)).filter(Boolean);
      if (drugRows.length) groups.push({ name: 'Drug', rows: drugRows });
      const rest = restItems.filter((it) => !isDrug(it.name) && !isPancreas(it.name)).map((it) => rowOf(s.blood, it)).filter(Boolean);
      if (rest.length) groups.push({ name: 'Others', rows: rest });
      // 血氣、體液這些分組照檢驗整理的順序（A gas：pH PCO2 PO2 HCO3 BE LA…），沒列到的接在後面
      const so = s.specialOrder || {};
      for (const { name, set } of sets.slice(1)) {
        const ord = so[name] || [];
        const rank = (it) => { const i = ord.indexOf(it.name); return i < 0 ? ord.length : i; };
        const items = set.items.map((it, i) => [it, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map((x) => x[0]);
        const rows = items.map((it) => rowOf(set, it)).filter(Boolean);
        if (rows.length) groups.push({ name, rows });
      }
      const newIdx = cols.map((c, i) => i).filter((i) => cols[i].ms + DAY > base() && cols[i].ms >= dayStart(base()));
      return { cols, groups, newIdx, total, maxPage };
    }

    /* ---------- 時間軸 ---------- */
    // 時間軸上的抗生素列：跟目前看的時間範圍有重疊的才列，最多 6 條
    const lanes = () => (M.abx || []).filter((a) => (a.end == null ? now() : a.end + DAY) > now() - Math.max(ui.range, 168) * H).slice(0, 6);
    // 最接近某個時間、而且有這個欄位的那一筆（一小時內）；點時間軸選取時間點時用
    const nearField = (k, at) => { let b; for (const v of M.vitals || []) if (v[k] != null && Math.abs(v.t - at) <= H && (!b || Math.abs(v.t - at) < Math.abs(b.t - at))) b = v; return b; };
    let geo = null;
    let curO2 = null;   // 目前 [O2] 一行會給的文字（和 V/S 同一筆 SpO2）
    let curVs = null;   // 目前「插入 V/S」會給的文字（最後一筆，或在時間軸上選的時間點）
    const tubeLine = (l) => `${l.name.replace(/[（(].*$/, '').trim() || l.name}${fin(l.since) ? ` since ${md(l.since)} (D${dayNo(l.since)})` : ''}`;
    /* ---------- 生命徵象的嚴重度 ---------- */
    // 各項分數照 NEWS2 的分段：0 正常，1–3 越高越嚴重。點的顏色、背景色帶、上方的 NEWS2 總分都用這一套，
    // 所以「點變色、線走進色帶」就代表要注意，不必讀數字
    const SEV = {
      temp: (v) => (v <= 35 ? 3 : v <= 36 ? 1 : v <= 38 ? 0 : v <= 39 ? 1 : 2),
      hr: (v) => (v <= 40 ? 3 : v <= 50 ? 1 : v <= 90 ? 0 : v <= 110 ? 1 : v <= 130 ? 2 : 3),
      rr: (v) => (v <= 8 ? 3 : v <= 11 ? 1 : v <= 20 ? 0 : v <= 24 ? 2 : 3),
      sys: (v) => (v <= 90 ? 3 : v <= 100 ? 2 : v <= 110 ? 1 : v < 220 ? 0 : 3),
      spo2: (v) => (v <= 91 ? 3 : v <= 93 ? 2 : v <= 95 ? 1 : 0),
    };
    // 背景色帶 [下界, 上界, 分數]；界線放在兩個整數刻度中間
    const ZONES = {
      temp: [[-99, 35.05, 3], [35.05, 36.05, 1], [38.05, 39.05, 1], [39.05, 99, 2]],
      hr: [[-99, 40.5, 3], [40.5, 50.5, 1], [90.5, 110.5, 1], [110.5, 130.5, 2], [130.5, 999, 3]],
      rr: [[-99, 8.5, 3], [8.5, 11.5, 1], [20.5, 24.5, 2], [24.5, 99, 3]],
      sys: [[-99, 90.5, 3], [90.5, 100.5, 2], [100.5, 110.5, 1], [219.5, 999, 3]],
      spo2: [[-99, 91.5, 3], [91.5, 93.5, 2], [93.5, 95.5, 1]],
    };
    // 和 24 小時前比，變化到這個量就標紅
    const BIG = { temp: 1, hr: 20, rr: 6, sys: 30, spo2: 3 };
    const mapOf = (v) => (v.map != null ? v.map : v.sys != null && v.dia != null ? Math.round((v.sys + 2 * v.dia) / 3) : null);
    // 給氧（裝置、醫囑、設定的判讀在 handoff-core.js，交班單共用），三個來源：
    // 1. SpO₂ 紀錄括號裡的「FiO₂%,流量L」（沒填的欄位是 -，抓取時已去掉）
    // 2. 同一筆紀錄的「供氧設備」（Cannula、Mask、HFNC…，抓取時從單筆明細查回來，放在 v.o2dev）
    // 3. 醫囑清單裡的給氧醫囑（On O2 nasal cannula、HFNC 40%, 40L、BiPAP 的 IPAP/EPAP、呼吸器的 IP/PEEP）
    // 紀錄沒勾設備時，用當時有效的給氧醫囑補裝置（只在紀錄有填數字時），都沒有就不猜裝置、只比 FiO₂。
    // 輕重先比裝置等級（RA < N/C < 面罩/collar < NRM < HFNC < BiPAP < 呼吸器），同等級再比 FiO₂（沒有就用流量估，每 L 約 +4%）
    // 給氧醫囑（同一份醫囑只算一次）
    let o2OrdCache = null;
    function o2Orders() {
      const src = M.orders && M.orders.items;
      if (!(o2OrdCache && o2OrdCache.src === src)) o2OrdCache = { src, list: PNW_HANDOFF_CORE.o2Orders(src) };
      return o2OrdCache.list;
    }
    const o2OrdAt = (t) => PNW_HANDOFF_CORE.o2OrdersAt(o2Orders(), t);
    // 同時有好幾筆給氧醫囑時，代表的那筆：常規的優先於 PRN，再取裝置等級高的
    const o2OrdMain = (t) => PNW_HANDOFF_CORE.o2OrderMain(o2Orders(), t);
    const o2Of = (v) => PNW_HANDOFF_CORE.o2Of(v, o2Orders());
    // 兩個設定比輕重：> 0 表示 b 比 a 重（加了支持）
    const o2Cmp = (a, b) => {
      if (!a || !b || a.est == null || b.est == null) return 0;
      if (a.rank != null && b.rank != null) return (b.rank - a.rank) || (b.est - a.est);
      // 只有一邊寫了 HFNC 以上的裝置：另一邊當作一般給氧，HFNC 那邊比較重
      if ((a.rank || 0) >= 4 || (b.rank || 0) >= 4) return (b.rank || 0) - (a.rank || 0);
      return b.est - a.est;
    };
    // 顏色：裝置等級與 FiO₂ 取重的那個
    const o2Lv = (o) => (o.est == null ? 'ox' : !o.on ? 'o0' : 'o' + Math.min(4, Math.max(o.rank || 1, o.est > 60 ? 4 : o.est > 50 ? 3 : o.est > 35 ? 2 : 1)));
    // NEWS2 總分（不含意識，生命徵象頁沒有 AVPU）：每一筆紀錄的時間點，各項取 8 小時內最近的一筆；至少要有三項才算
    function newsSeries(all) {
      const lastV = {}, out = [];
      for (const v of all) {
        for (const k of Object.keys(SEV)) if (v[k] != null) lastV[k] = { v: v[k], t: v.t };
        if (v.spo2 != null) lastV.o2 = { v: o2Of(v).on, t: v.t };
        let sc = 0, n = 0, max1 = 0;
        for (const k of Object.keys(SEV)) {
          const r = lastV[k]; if (!r || v.t - r.t > 8 * H) continue;
          const p = SEV[k](r.v); sc += p; n++; max1 = Math.max(max1, p);
        }
        if (lastV.o2 && v.t - lastV.o2.t <= 8 * H && lastV.o2.v) sc += 2;
        if (n >= 3) out.push({ t: v.t, sc, max1 });
      }
      return out;
    }
    /* ---------- 生命徵象頁的其他欄位、I/O 的尿量與大便 ---------- */
    // 血糖：生命徵象頁的血糖欄（PatCondition@BloodSugar）＋檢驗報告裡血糖機（科室 PO）的 Sugar(One touch)，同一次（30 分鐘內同一個值）只留一筆
    let gluCache = null;
    function gluPts() {
      const vx = (M.vsx && M.vsx.glu) || [], sp = (M.labs && M.labs.specimens) || [];
      if (gluCache && gluCache.vx === vx && gluCache.sp === sp) return gluCache.list;
      const list = vx.map((g) => ({ t: g.t, v: g.v, tag: g.tag, src: '護理' }));
      for (const x of sp) {
        if (x.dept !== 'PO' || !fin(x.t)) continue;
        for (const it of x.items) {
          if (!/sugar|glucose/i.test(it.name)) continue;
          const v = parseFloat(String(it.val).replace(/^[<>]=?/, ''));
          if (!fin(v)) continue;
          if (list.some((g) => Math.abs(g.t - x.t) <= 30 * 60000 && Math.abs(g.v - v) < 1)) continue;
          list.push({ t: x.t, v, tag: '', src: '血糖機' });
        }
      }
      list.sort((a, b) => a.t - b.t);
      gluCache = { vx, sp, list };
      return list;
    }
    const gluSev = (v) => (v < 70 ? 3 : v > 300 ? 2 : v > 180 ? 1 : 0);
    // GCS：E/V/M 有一項變了才算新的一段；總分 ≤ 8 紅、9–12 橘、13–14 黃（V 是 T、E、A 時沒有總分，用 E＋M 判斷：≤ 6 紅、≤ 8 橘、≤ 9 黃）
    const gcsSev = (g) => { if (g.sum != null) return g.sum <= 8 ? 3 : g.sum <= 12 ? 2 : g.sum <= 14 ? 1 : 0; const em = (g.e || 0) + (g.m || 0); return em <= 6 ? 3 : em <= 8 ? 2 : em <= 9 ? 1 : 0; };
    const gcsTxt = (g) => (g.sum != null ? `${g.sum} ${g.txt}` : g.txt);
    // 尿量：I/O 總表的「尿液」這類項目（每個護理日一個總量）。名稱有尿、但不是尿管沖洗／膀胱灌洗
    function uoDays() {
      const io = M.io; if (!io || !io.days.length) return [];
      const its = io.items.filter((it) => it.kind === 'out' && /尿/.test(it.name) && !/沖洗|灌洗|irrigat/i.test(it.name));
      if (!its.length) return [];
      // rec：那天 I/O 有記別的輸出量，尿量 0 才算真的 0（不是沒人記）
      return io.days.map((d, i) => ({ ms: d.ms, partial: d.partial, v: its.reduce((n, it) => n + (it.vals[i] || 0), 0), rec: io.items.some((it) => it.kind === 'out' && it.vals[i]) }));
    }
    // 排便：生命徵象頁的「排便次數」（早上記昨天解了幾次，記在前一天）＋I/O 總表的「大便」量
    function stoolDays() {
      const by = new Map();
      const at = (ms) => { if (!by.has(ms)) by.set(ms, { ms, n: null, amt: null }); return by.get(ms); };
      for (const r of (M.vsx && M.vsx.stool) || []) at(r.day).n = r.n;
      const io = M.io;
      const it = io && io.items.find((x) => x.kind === 'out' && /大便|糞便|stool/i.test(x.name));
      if (it) io.days.forEach((d, i) => { if (it.vals[i]) at(d.ms).amt = it.vals[i]; });
      return [...by.values()].sort((a, b) => a.ms - b.ms);
    }
    // 胰島素：給藥紀錄裡今天的處方有 ATC A10A 的那幾種，有簽「已給」的那幾筆（畫在血糖列上方）
    function insulinGiven() {
      const meds = M.meds; if (!meds || !meds.recs) return [];
      const ins = new Map((meds.today || []).filter((m) => (m.atc || []).some((c) => /^A10A/.test(c))).map((m) => [m.id, m]));
      return meds.recs.filter((r) => r.given && ins.has(r.id)).map((r) => ({ t: r.at || r.ms, dose: r.dose, name: ins.get(r.id).name }));
    }
    // 刻度：放大時依這段時間的數值決定上下界（至少 minSpan，不超出 abs），固定時用臨床刻度
    const zoomOn = () => ui.scale !== 'fixed';
    function rangeOf(vals, fixed, minSpan, abs) {
      const a = vals.filter(fin);
      if (!zoomOn() || !a.length) return fixed;
      let lo = Math.min(...a), hi = Math.max(...a);
      const pad = Math.max((hi - lo) * 0.14, minSpan * 0.1);
      lo -= pad; hi += pad;
      if (hi - lo < minSpan) { const c = (hi + lo) / 2; lo = c - minSpan / 2; hi = c + minSpan / 2; }
      if (lo < abs[0]) { hi += abs[0] - lo; lo = abs[0]; }
      if (hi > abs[1]) { lo -= hi - abs[1]; hi = abs[1]; }
      return [Math.max(abs[0], lo), Math.min(abs[1], hi)];
    }
    function niceTicks(lo, hi, n) {
      const span = hi - lo;
      const step = [0.2, 0.5, 1, 2, 5, 10, 20, 25, 50, 100, 200].find((st) => span / st <= n) || 500;
      const out = [];
      for (let v = Math.ceil((lo + span * 0.06) / step) * step; v <= hi - span * 0.06; v += step) out.push(+v.toFixed(1));
      return out;
    }
    // 0 正常、1–4 低、單項 3 分或總分 5–6 中、≥ 7 高（NEWS2 的處置分級）
    const newsLv = (r) => (r.sc >= 7 ? 3 : r.sc >= 5 || r.max1 >= 3 ? 2 : r.sc >= 1 ? 1 : 0);
    // 時間軸的高度：拖過就用拖的（記在這台電腦），沒拖過是視窗高的 58%
    const tlHeight = () => Math.round(Math.max(140, Math.min(window.innerHeight - 160, ui.tlH || window.innerHeight * 0.58)));
    function drawTimeline() {
      const L = lanes();
      const GLU = gluPts(), GCS = (M.vsx && M.vsx.gcs) || [], UO = uoDays(), ST = stoolDays();
      // h：最小高度；g：時間軸拉高時分到多少（生命徵象的列分得多，起伏才看得清楚）
      const ROWS = [{ id: 'news', h: 20 }, { id: 't', h: 46, g: 3 }, { id: 'hr', h: 38, g: 3 }, { id: 'rr', h: 26, g: 2 }, { id: 'bp', h: 54, g: 4 }, { id: 'sp', h: 32, g: 2 }, { id: 'o2', h: 44 },
        GCS.length && { id: 'gcs', h: 22 }, GLU.length && { id: 'glu', h: 34, g: 2 },
        { id: 'io', h: 38, g: 1 }, UO.length && { id: 'uo', h: 26, g: 1 }, ST.length && { id: 'st', h: 18 },
        { id: 'wt', h: 22 }, { id: 'abx', h: Math.max(1, L.length) * 17 + 6 }, { id: 'cx', h: 24 }].filter(Boolean);
      const AXIS_H = 20;
      const rows = ROWS.filter((r) => !ui.compact || ['news', 't', 'abx', 'cx'].includes(r.id)).map((r) => ({ ...r }));
      const TLH = tlHeight();
      const spare = TLH - AXIS_H - rows.reduce((n, r) => n + r.h, 0);
      if (spare > 0 && !ui.compact) { const G = rows.reduce((n, r) => n + (r.g || 0), 0); rows.forEach((r) => { if (r.g) r.h += Math.floor((spare * r.g) / G); }); }
      const tlEl = $('#tl');
      tlEl.classList.toggle('folded', ui.vsFold); $('#tlSum').hidden = !ui.vsFold;
      tlEl.style.maxHeight = ui.vsFold ? '' : TLH + 'px';
      if (ui.vsFold) tlEl.style.height = '';
      const W = $('#tlPlot').clientWidth || (ui.vsFold ? 600 : 0);
      if (!W) return;
      const NOW = now(), LAST = base();
      const t0 = NOW - ui.range * H, t1 = NOW + ui.range * H * 0.012;
      // 左邊留一條窄欄放各列的刻度數字，資料從欄的右邊開始畫，兩者才不會疊在一起
      const GUT = 24;
      const x = (t) => GUT + ((t - t0) / (t1 - t0)) * (W - GUT);
      const Y = {}; let y = 0;
      rows.forEach((r) => { Y[r.id] = { y, h: r.h }; y += r.h; });
      const bodyH = y, total = y + AXIS_H;
      // grid 的 auto 列會被下方三欄分走高度；直接給定高度，超出才捲動
      if (!ui.vsFold) tlEl.style.height = Math.min(TLH, total + 1) + 'px';
      const all = M.vitals || [];
      const vit = all.filter((v) => v.t >= t0 - 8 * H && v.t <= t1);
      const inWin = all.filter((v) => v.t >= t0 && v.t <= t1);
      const f = (n) => n.toFixed(1);
      let s = `<defs><clipPath id="tlClip"><rect x="${GUT}" y="0" width="${W - GUT}" height="${bodyH}"/></clipPath></defs>`;
      s += `<rect class="tl-gut" x="0" y="0" width="${GUT}" height="${bodyH}"/>`;
      let axS = '';   // 刻度字畫在裁切範圍外（窄欄裡），最後才加
      const xs = Math.max(GUT, x(LAST));
      if (xs < W) s += `<rect class="tl-since" x="${f(xs)}" y="0" width="${f(W - xs)}" height="${bodyH}"/>`;
      const dayW = x(t0 + DAY) - x(t0);
      const every = Math.max(1, Math.ceil(56 / dayW));       // 天數多的時候隔幾天才標一次日期
      let dayNo0 = 0;
      for (let d = dayStart(t0); d <= t1; d += DAY, dayNo0++) {
        if (d >= t0) s += `<line class="tl-day" x1="${f(x(d))}" x2="${f(x(d))}" y1="0" y2="${total}"/>`;
        const a = Math.max(d, t0), b = Math.min(d + DAY, t1);
        const lab = ui.range >= 168 ? md(d) : `${md(d)}（${WEEK[new Date(d).getDay()]}）`;
        if (every > 1 ? (dayNo0 % every === 0 && d >= t0) : x(b) - x(a) > 54) s += `<text x="${f(every > 1 ? x(d) + 3 : (x(a) + x(b)) / 2)}" y="${total - 6}" text-anchor="${every > 1 ? 'start' : 'middle'}">${lab}</text>`;
        if (ui.range <= 72) {
          const step = ui.range <= 24 ? 4 : 12;
          for (let h = step; h < 24; h += step) {
            const tt = d + h * H;
            if (tt <= t0 || tt >= t1) continue;
            s += `<line class="tl-tick" x1="${f(x(tt))}" x2="${f(x(tt))}" y1="0" y2="${bodyH}"/>`;
            if (ui.range <= 24) s += `<text x="${f(x(tt) + 3)}" y="${bodyH - 3}">${pad2(h)}:00</text>`;
          }
        }
      }
      rows.forEach((r, i) => { if (i) s += `<line class="tl-sep" x1="0" x2="${W}" y1="${Y[r.id].y}" y2="${Y[r.id].y}"/>`; });
      s += `<line class="tl-day" x1="0" x2="${W}" y1="${bodyH}" y2="${bodyH}"/>`;
      // 「上一篇之後」寫在體溫列頂端（最上面一列是 NEWS2 色條），畫在資料上面
      const sinceS = xs > 0 && W - xs > 96 ? `<text class="since lab" x="${f(xs + 5)}" y="${(Y.t ? Y.t.y : 0) + 11}">上一篇之後</text>` : '';
      s += '<g clip-path="url(#tlClip)">';
      const scale = (row, lo, hi, pt = 5, pb = 5) => (v) => row.y + pt + ((hi - Math.min(hi, Math.max(lo, v))) / (hi - lo)) * (row.h - pt - pb);
      const poly = (pts, cls) => (pts.length > 1 ? `<polyline class="tl-line ${cls}" points="${pts.map((p) => `${f(p[0])},${f(p[1])}`).join(' ')}"/>` : '');
      // 每列用固定的臨床刻度（不隨病人自動縮放，嚴重度才能跨天、跨病人比較）。背景色帶是 NEWS2 的分段：
      // 黃 1 分、橘 2 分、紅 3 分，白底是正常；點的顏色同一套。左邊窄欄標分段的界線
      const zones = (k, yf) => {
        let o = '';
        for (const [a, b, sc] of ZONES[k]) { const ya = yf(b), yb = yf(a); if (yb - ya > 0.5) o += `<rect class="tl-z z${sc}" x="${GUT}" width="${W - GUT}" y="${f(ya)}" height="${f(yb - ya)}"/>`; }
        return o;
      };
      const axl = (yf, v) => { axS += `<text class="ax" x="${GUT - 3}" y="${f(yf(v) + 3.5)}" text-anchor="end">${v}</text>`; return ''; };
      // 刻度字：固定刻度時用臨床的界線，放大時依範圍取整數間隔（列越高標越多）
      const ticksFor = (row, yf, lo, hi, fixedTicks) => {
        const list = zoomOn() ? niceTicks(lo, hi, Math.max(2, Math.floor(row.h / 24))) : fixedTicks;
        list.filter((v) => v > lo && v < hi).forEach((v) => axl(yf, v));
        return '';
      };
      const dots = (pts, k, yv, val = (v) => v[k]) => pts.map((v) => { const sc = SEV[k](val(v)); return `<circle class="tl-dot s${sc}" cx="${f(x(v.t))}" cy="${f(yv(v))}" r="${[1.9, 2.8, 3.3, 4][sc]}"/>`; }).join('');
      // 每個點都標數值（使用者 2026-12-16：時間軸會拉到最大看）。異常的先放、同級的新的先放；
      // 先試點的上方、再試下方，和已放的字重疊就不標，所以拉大時標得越多
      const vals = (row, pts, yv, txt, sev) => {
        const placed = []; let out = '';
        pts.filter((p) => p.t >= t0 && p.t <= t1).map((p) => ({ p, sv: sev(p) })).sort((a, b) => b.sv - a.sv || b.p.t - a.p.t).forEach(({ p, sv }) => {
          const str = String(txt(p)), tw = str.length * 6.1 + 2;
          const cx = Math.min(W - tw / 2, Math.max(GUT + tw / 2, x(p.t))), py = yv(p);
          for (const y0 of [py - 5, py + 13]) {
            const yy = Math.max(row.y + 10, Math.min(row.y + row.h - 1, y0));
            if (placed.some((q) => Math.abs(q.x - cx) < (q.w + tw) / 2 + 1 && Math.abs(q.y - yy) < 10)) continue;
            placed.push({ x: cx, y: yy, w: tw });
            out += `<text class="s${sv} lab" x="${f(cx)}" y="${f(yy)}" text-anchor="middle">${str}</text>`;
            return;
          }
        });
        return out;
      };
      if (Y.news) {
        // NEWS2 總分：每一筆紀錄到下一筆之間塗成一段，分數有變才寫數字
        const r = Y.news, ns = newsSeries(all);
        let lastEnd = -99, prev = null;
        ns.forEach((p, i) => {
          const a = Math.max(p.t, t0), b = Math.min(i + 1 < ns.length ? ns[i + 1].t : NOW, t1);
          const lv = newsLv(p);
          if (b > a) {
            s += `<rect class="tl-news n${lv}" x="${f(x(a))}" y="${r.y + 4}" width="${f(Math.max(1, x(b) - x(a)))}" height="${r.h - 8}"/>`;
            const tx = x(a) + 3;
            if (p.sc !== prev && tx > lastEnd && x(b) - x(a) >= 10 && (p.sc > 0 || prev != null)) { s += `<text class="news n${lv}" x="${f(tx)}" y="${r.y + r.h - 6.5}">${p.sc}</text>`; lastEnd = tx + 14; }
          }
          prev = p.sc;
        });
      }
      if (Y.t) {
        const pts = vit.filter((v) => v.temp != null);
        const [lo, hi] = rangeOf(pts.map((v) => v.temp), [35, 40.5], 1.6, [30, 43]);
        const yt = scale(Y.t, lo, hi, 13, 4);
        s += zones('temp', yt) + (38 > lo && 38 < hi ? `<line class="tl-thr" x1="${GUT}" x2="${W}" y1="${f(yt(38))}" y2="${f(yt(38))}"/>` : '') + ticksFor(Y.t, yt, lo, hi, [38, 36]);
        s += poly(pts.map((v) => [x(v.t), yt(v.temp)]), 't') + dots(pts, 'temp', (v) => yt(v.temp));
        s += vals(Y.t, pts, (v) => yt(v.temp), (v) => v.temp.toFixed(1), (v) => SEV.temp(v.temp));
      }
      if (Y.hr) {
        const pts = vit.filter((v) => v.hr != null);
        const [lo, hi] = rangeOf(pts.map((v) => v.hr), [40, 160], 30, [20, 220]);
        const yh = scale(Y.hr, lo, hi, 8, 3);
        s += zones('hr', yh) + ticksFor(Y.hr, yh, lo, hi, [130, 90, 50]);
        s += poly(pts.map((v) => [x(v.t), yh(v.hr)]), '') + dots(pts, 'hr', (v) => yh(v.hr));
        s += vals(Y.hr, pts, (v) => yh(v.hr), (v) => v.hr, (v) => SEV.hr(v.hr));
      }
      if (Y.rr) {
        const pts = vit.filter((v) => v.rr != null);
        const [lo, hi] = rangeOf(pts.map((v) => v.rr), [4, 36], 10, [0, 60]);
        const yr = scale(Y.rr, lo, hi, 4, 3);
        s += zones('rr', yr) + ticksFor(Y.rr, yr, lo, hi, [24, 8]);
        s += poly(pts.map((v) => [x(v.t), yr(v.rr)]), '') + dots(pts, 'rr', (v) => yr(v.rr));
        s += vals(Y.rr, pts, (v) => yr(v.rr), (v) => v.rr, (v) => SEV.rr(v.rr));
      }
      if (Y.bp) {
        // 收縮壓到舒張壓塗成一條帶子，上緣（收縮壓）是粗線、MAP 是虛線；MAP < 65 的點另外標紅
        const pts = vit.filter((v) => v.sys != null && v.dia != null);
        const [lo, hi] = rangeOf(pts.flatMap((v) => [v.sys, v.dia, mapOf(v)]), [40, 200], 50, [20, 260]);
        const yb = scale(Y.bp, lo, hi, 8, 3);
        s += zones('sys', yb) + ticksFor(Y.bp, yb, lo, hi, [160, 100, 65]);
        if (65 > lo && 65 < hi) s += `<line class="tl-thr map" x1="${GUT}" x2="${W}" y1="${f(yb(65))}" y2="${f(yb(65))}"/>`;
        if (pts.length > 1) s += `<polygon class="tl-bprib" points="${pts.map((v) => `${f(x(v.t))},${f(yb(v.sys))}`).concat(pts.slice().reverse().map((v) => `${f(x(v.t))},${f(yb(v.dia))}`)).join(' ')}"/>`;
        pts.forEach((v) => { s += `<line class="tl-bp" x1="${f(x(v.t))}" x2="${f(x(v.t))}" y1="${f(yb(v.sys))}" y2="${f(yb(v.dia))}"/>`; });
        s += poly(pts.map((v) => [x(v.t), yb(mapOf(v))]), 'map') + poly(pts.map((v) => [x(v.t), yb(v.sys)]), 'sys');
        s += dots(pts, 'sys', (v) => yb(v.sys));
        pts.forEach((v) => { const m = mapOf(v); if (m < 65) s += `<circle class="tl-dot s3" cx="${f(x(v.t))}" cy="${f(yb(m))}" r="3.3"/>`; });
        // 血壓只標 SBP（使用者 2026-12-16）；MAP < 65 仍然把字標紅
        s += vals(Y.bp, pts, (v) => yb(v.sys), (v) => v.sys, (v) => Math.max(SEV.sys(v.sys), v.sys >= 180 ? 2 : 0, mapOf(v) < 65 ? 3 : 0));
      }
      if (Y.sp) {
        const pts = vit.filter((v) => v.spo2 != null);
        const [lo, hi] = rangeOf(pts.map((v) => v.spo2), [80, 100], 8, [50, 101]);
        const ysp = scale(Y.sp, lo, hi, 4, 4);
        s += zones('spo2', ysp) + ticksFor(Y.sp, ysp, lo, hi, [94, 88]);
        s += poly(pts.map((v) => [x(v.t), ysp(v.spo2)]), '') + dots(pts, 'spo2', (v) => ysp(v.spo2));
        s += vals(Y.sp, pts, (v) => ysp(v.spo2), (v) => v.spo2, (v) => SEV.spo2(v.spo2));
      }
      if (Y.o2) {
        // 上半：護理紀錄的實際給氧（相鄰同設定合併成一段，顏色越深代表支持越重；設定一變就畫直線、寫新設定，加支持是 ▲）
        // 下半：當時有效的給氧醫囑（細線＋文字；只有 PRN 醫囑時是虛線）
        const r = Y.o2, hh = 15, yy = r.y + 3, oy = r.y + 24;
        const segs = [];
        all.filter((v) => v.spo2 != null).forEach((v) => {
          const o = o2Of(v), last = segs[segs.length - 1];
          if (last && last.o.txt === o.txt) return;
          if (last) last.b = v.t;
          segs.push({ a: v.t, b: NOW, o, prev: last ? last.o : null });
        });
        // 標籤從最新的往回排：最新的設定一定寫得出來，較舊的放不下就省略（滑鼠移上去看得到）
        let leftEdge = W + 1; const labs = [];
        segs.slice().reverse().forEach((g) => {
          const a = Math.max(g.a, t0), b = Math.min(g.b, t1);
          if (b <= a) return;
          const x0 = x(a), w = Math.max(1.5, x(b) - x0), lv = o2Lv(g.o);
          s += lv === 'o0' ? `<rect class="tl-o2 o0" x="${f(x0)}" y="${f(yy + hh / 2 - 1.5)}" width="${f(w)}" height="3"/>` : `<rect class="tl-o2 ${lv}" x="${f(x0)}" y="${yy}" width="${f(w)}" height="${hh}" rx="2"/>`;
          const c = o2Cmp(g.prev, g.o), up = c > 0, dn = c < 0;
          if (g.a >= t0 && g.prev) s += `<line class="tl-o2chg ${up ? 'up' : ''}" x1="${f(x0)}" x2="${f(x0)}" y1="${yy - 2}" y2="${yy + hh + 2}"/>`;
          const label = (up ? '▲' : dn ? '▼' : '') + g.o.txt;
          const tw = label.length * 6.4 + 8;
          const lx = Math.max(GUT + 2, Math.min(W - tw, x0 + 4));
          if (lx + tw <= leftEdge && (w > tw || (g.a >= t0 && g.prev))) { labs.push(`<text class="o2 ${lv} ${up ? 'up' : ''} lab" x="${f(lx)}" y="${yy + hh - 3}">${esc(label)}</text>`); leftEdge = lx - 2; }
        });
        s += labs.join('');
        // 醫囑：在每個醫囑開始／結束的時間點切段，每段取代表的那筆
        const ords = o2Orders();
        const cuts = [...new Set([t0, NOW, ...ords.flatMap((o) => [o.a, o.b]).filter((t) => t != null && t > t0 && t < NOW)])].sort((p, q) => p - q);
        const osegs = [];
        for (let i = 0; i + 1 < cuts.length; i++) {
          const m = o2OrdMain((cuts[i] + cuts[i + 1]) / 2), last = osegs[osegs.length - 1];
          const txt = m ? m.txt : '';
          if (last && last.txt === txt) { last.b = cuts[i + 1]; continue; }
          osegs.push({ a: cuts[i], b: cuts[i + 1], m, txt });
        }
        let oEdge = W + 1; const olabs = [];
        osegs.slice().reverse().forEach((g) => {
          if (!g.m) return;
          const x0 = x(g.a), w = Math.max(1.5, x(g.b) - x0), lv = 'o' + Math.min(4, Math.max(1, g.m.rank));
          s += `<line class="tl-o2ord ${lv} ${g.m.prn ? 'prn' : ''}" x1="${f(x0)}" x2="${f(x0 + w)}" y1="${oy}" y2="${oy}"/>`;
          if (g.a > t0) s += `<line class="tl-o2chg ord" x1="${f(x0)}" x2="${f(x0)}" y1="${oy - 3}" y2="${oy + 3}"/>`;
          const label = '醫囑 ' + g.txt;
          const tw = label.length * 5.9 + 8;
          const lx = Math.max(GUT + 2, Math.min(W - tw, x0 + 3));
          if (lx + tw <= oEdge && (w > tw * 0.6 || g.a > t0)) { olabs.push(`<text class="o2ord lab" x="${f(lx)}" y="${r.y + r.h - 4}">${esc(label)}</text>`); oEdge = lx - 3; }
        });
        s += olabs.join('');
      }
      if (Y.gcs) {
        // GCS：每一筆到下一筆之間畫一段色條，數值有變才寫
        const r = Y.gcs, yy = r.y + r.h - 5;
        let lastEnd = -99, prev = '';
        GCS.forEach((g, i) => {
          const a = Math.max(g.t, t0), b = Math.min(i + 1 < GCS.length ? GCS[i + 1].t : NOW, t1);
          const sv = gcsSev(g);
          if (b > a) s += `<line class="tl-gcs s${sv}" x1="${f(x(a))}" x2="${f(x(b))}" y1="${yy}" y2="${yy}"/>`;
          const txt = gcsTxt(g);
          if (txt !== prev && g.t >= t0 && x(g.t) > lastEnd) { s += `<text class="gcs s${sv} lab" x="${f(Math.max(GUT + 2, x(g.t)))}" y="${yy - 4}">${esc(txt)}</text>`; lastEnd = x(g.t) + txt.length * 6 + 6; }
          prev = txt;
        });
      }
      if (Y.glu) {
        const pts = GLU.filter((g) => g.t >= t0 - 8 * H && g.t <= t1);
        const [lo, hi] = rangeOf(pts.map((g) => g.v), [40, 400], 80, [10, 700]);
        const yg = scale(Y.glu, lo, hi, 9, 4);
        for (const [a, b, sc] of [[-99, 70, 3], [180, 300, 1], [300, 9999, 2]]) { const ya = yg(b), yb2 = yg(a); if (yb2 - ya > 0.5) s += `<rect class="tl-z z${sc}" x="${GUT}" width="${W - GUT}" y="${f(ya)}" height="${f(yb2 - ya)}"/>`; }
        ticksFor(Y.glu, yg, lo, hi, [300, 180, 70]);
        s += poly(pts.map((g) => [x(g.t), yg(g.v)]), 'glu');
        s += pts.map((g) => { const sc = gluSev(g.v); return `<circle class="tl-dot s${sc}" cx="${f(x(g.t))}" cy="${f(yg(g.v))}" r="${[2.2, 2.8, 3.3, 4][sc]}"><title>${md(g.t)} ${hm(g.t)} 血糖 ${g.v}${g.tag ? ' (' + esc(g.tag) + ')' : ''}（${g.src}）</title></circle>`; }).join('');
        s += vals(Y.glu, pts, (g) => yg(g.v), (g) => g.v, (g) => gluSev(g.v));
        // 胰島素：列頂端的小三角形＋劑量
        let lastIns = -99;
        insulinGiven().filter((r) => r.t >= t0 && r.t <= t1).forEach((r) => {
          const cx = x(r.t), y0 = Y.glu.y + 1;
          s += `<path class="tl-ins" d="M${f(cx - 3.5)},${y0} L${f(cx + 3.5)},${y0} L${f(cx)},${y0 + 6} Z"><title>${md(r.t)} ${hm(r.t)} ${esc(r.name)} ${esc(r.dose)}</title></path>`;
          if (cx - lastIns > 34) { s += `<text class="ins lab" x="${f(cx + 5)}" y="${y0 + 8}">${esc(String(r.dose).replace(/\s+/g, ''))}</text>`; lastIns = cx; }
        });
      }
      if (Y.uo) {
        // 尿量：每個護理日（08:00–隔日 07:59）一條，寫 mL；整天 < 400 mL 標紅（今天還沒結束的不判斷）
        const r = Y.uo, baseY = r.y + r.h - 3, maxH = r.h - 14;
        const top = Math.max(1500, ...UO.map((d) => d.v));
        UO.forEach((d) => {
          const a = Math.max(d.ms + 8 * H, t0), b = Math.min(d.ms + 32 * H, NOW);
          if (b - a < 2 * H || (!d.v && (d.partial || !d.rec))) return;
          const cx = (x(a) + x(b)) / 2, bw = Math.min(18, Math.max(5, (x(b) - x(a)) * 0.18)), hh = d.v ? Math.max(1, (d.v / top) * maxH) : 0;
          const low = !d.partial && d.v < 400;
          s += `<rect class="tl-uo ${low ? 'low' : ''}" x="${f(cx - bw / 2)}" y="${f(baseY - hh)}" width="${f(bw)}" height="${f(hh)}"><title>${md(d.ms)} 尿量 ${Math.round(d.v)} mL${d.partial ? '（今天到目前為止）' : ''}</title></rect>`;
          if (x(b) - x(a) > 40) s += `<text class="uo ${low ? 'low' : ''}" x="${f(cx + bw / 2 + 4)}" y="${f(baseY - 1)}">${Math.round(d.v)}${d.partial ? '*' : ''}</text>`;
        });
      }
      if (Y.st) {
        const r = Y.st;
        ST.forEach((d) => {
          const a = Math.max(d.ms + 8 * H, t0), b = Math.min(d.ms + 32 * H, NOW);
          if (b - a < 2 * H) return;
          const parts = [d.n != null ? `${d.n} 次` : '', d.amt ? `${Math.round(d.amt)}` : ''].filter(Boolean);
          if (!parts.length || x(b) - x(a) < 26) return;
          s += `<text class="st ${d.n === 0 && !d.amt ? 'none' : ''}" x="${f((x(a) + x(b)) / 2)}" y="${r.y + r.h - 5}" text-anchor="middle">${esc(parts.join(' · '))}<title>${md(d.ms)} 排便${d.n != null ? ` ${d.n} 次` : ''}${d.amt ? `，I/O 大便 ${Math.round(d.amt)}` : ''}</title></text>`;
        });
      }
      if (Y.io && M.io) {
        const r = Y.io, baseY = r.y + r.h - 3, maxH = r.h - 17;
        const top = Math.max(1500, ...M.io.days.map((d) => Math.max(d.in, d.out)));
        M.io.days.forEach((d) => {
          if (!d.in && !d.out) return;
          const a = Math.max(d.ms + 8 * H, t0), b = Math.min(d.ms + 32 * H, NOW);
          if (b - a < 2 * H) return;
          const cx = (x(a) + x(b)) / 2, bw = Math.min(16, Math.max(5, (x(b) - x(a)) * 0.16));
          const hh = (n) => Math.max(1, (n / top) * maxH);
          s += `<rect class="tl-in" x="${f(cx - bw - 1)}" y="${f(baseY - hh(d.in))}" width="${f(bw)}" height="${f(hh(d.in))}"/><rect class="tl-out" x="${f(cx + 1)}" y="${f(baseY - hh(d.out))}" width="${f(bw)}" height="${f(hh(d.out))}"/>`;
          if (x(b) - x(a) > 44) s += `<text class="net ${d.net < 0 ? 'neg' : ''}" x="${f(cx + bw + 6)}" y="${f(baseY - 2)}">${signed(d.net)}${d.partial ? '*' : ''}</text>`;
        });
      }
      if (Y.wt) {
        const r = Y.wt; let lastX = -99;
        (M.weights || []).filter((w) => w.ms >= t0 && w.ms <= t1).forEach((w) => {
          s += `<circle class="tl-dot" cx="${f(x(w.ms))}" cy="${r.y + r.h / 2}" r="2.4"/>`;
          // 太靠右邊就寫在點的左邊，免得被切掉
          if (x(w.ms) - lastX > 40) { const end = x(w.ms) + 36 > W; s += `<text class="val" x="${f(end ? x(w.ms) - 6 : x(w.ms) + 6)}" y="${r.y + r.h / 2 + 4}"${end ? ' text-anchor="end"' : ''}>${w.kg.toFixed(1)}</text>`; lastX = x(w.ms); }
        });
      }
      if (Y.abx) {
        L.forEach((a, i) => {
          const a0 = Math.max(a.start, t0), a1 = Math.min(a.end == null ? NOW : a.end + DAY, t1);
          if (a1 <= a0) return;
          const yy = Y.abx.y + 4 + i * 17, x0 = x(a0), w = x(a1) - x0;
          s += `<rect class="tl-abx ${a.end != null ? 'ended' : i % 2 ? 'alt' : ''}" x="${f(x0)}" y="${yy}" width="${f(w)}" height="13" rx="2"/>`;
          const label = a.end != null ? `${a.name} ${md(a.start)}–${md(a.end)}` : `${a.name} · D${dayNo(a.start)}`;
          if (w > label.length * 6.4 + 12) s += `<text class="abx" x="${f(x0 + 6)}" y="${yy + 10}">${esc(label)}</text>`;
          else if (w > 30 && a.end == null) s += `<text class="abx" x="${f(x0 + 6)}" y="${yy + 10}">D${dayNo(a.start)}</text>`;
        });
      }
      if (Y.cx) {
        const groups = new Map();
        cultureList().filter((c) => c.t >= t0 && c.t <= t1).forEach((c) => { const key = Math.round(c.t / (3 * H)); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(c); });
        const rank = { grown: 0, pending: 1, ng: 2 };
        const yy = Y.cx.y + 6;
        const gs = [...groups.values()].sort((a, b) => a[0].t - b[0].t).map((list) => {
          list.sort((a, b) => rank[a.status] - rank[b.status]);
          const kinds = new Map();
          list.forEach((c) => { const k = c.status + '|' + c.short; kinds.set(k, (kinds.get(k) || 0) + 1); });
          const parts = [...kinds].map(([k, n]) => { const [st, sh] = k.split('|'); return { st, text: sh + (n > 1 ? '×' + n : '') }; });
          return { list, cx: x(list[0].t), parts };
        });
        // 文字只放在自己的三角形和下一個三角形之間（放不下就少寫幾種、再不行就不寫，滑鼠移上去或點了看得到）；
        // 最右邊那個右邊放不下時改寫在三角形左邊
        const tw = (ps) => ps.map((p) => p.text).join(' · ').length * 6.2 + 4;
        let prevEnd = GUT;
        gs.forEach((g, i) => {
          const { list, cx } = g;
          s += `<g class="tl-cx ${list[0].status}" data-cx="${list[0].id}" tabindex="0" role="button" aria-label="跳到 ${md(list[0].t)} 的培養"><path d="M${f(cx - 5)},${yy} L${f(cx + 5)},${yy} L${f(cx)},${yy + 10} Z"/>`;
          const room = (i + 1 < gs.length ? gs[i + 1].cx - 8 : W - 2) - (cx + 9);
          let ps = g.parts.slice();
          while (ps.length > 1 && tw(ps) > room) ps.pop();
          let tx = null, anchor = 'start';
          if (tw(ps) <= room) tx = cx + 9;
          else if (i + 1 === gs.length) {
            ps = g.parts.slice();
            while (ps.length > 1 && tw(ps) > cx - 9 - prevEnd) ps.pop();
            if (tw(ps) <= cx - 9 - prevEnd) { tx = cx - 9; anchor = 'end'; }
          }
          if (tx != null) {
            const more = ps.length < g.parts.length ? `<tspan> +${g.parts.length - ps.length}</tspan>` : '';
            s += `<text x="${f(tx)}" y="${yy + 10}" text-anchor="${anchor}">${ps.map((p) => `<tspan class="${p.st}">${esc(p.text)}</tspan>`).join('<tspan> · </tspan>')}${more}</text>`;
            prevEnd = anchor === 'end' ? cx + 6 : tx + tw(ps) + (more ? 20 : 0);
          } else prevEnd = cx + 6;
          s += `<title>${esc(g.parts.map((p) => p.text).join('、'))}（${md(list[0].t)}）</title></g>`;
        });
      }
      s += '</g>' + axS + sinceS;
      if (ui.pin != null && ui.pin >= t0 && ui.pin <= t1) s += `<line class="tl-pin" x1="${f(x(ui.pin))}" x2="${f(x(ui.pin))}" y1="0" y2="${bodyH}"/>`;
      s += `<rect class="tl-dayhi" id="tlDayHi" y="0" height="${bodyH}" width="0"/><line class="tl-cross" id="tlCross" y1="0" y2="${bodyH}" x1="-10" x2="-10"/>`;
      const svg = $('#tlSvg');
      svg.setAttribute('viewBox', `0 0 ${W} ${total}`); svg.setAttribute('height', total);
      svg.innerHTML = s;
      geo = { W, GUT, t0, t1, x, bodyH };
      // 圖例
      const last = (k) => [...all].reverse().find((v) => v[k] != null);
      const rng = (k) => { const a = inWin.map((v) => v[k]).filter((v) => v != null); return a.length ? [Math.min(...a), Math.max(...a)] : null; };
      // 有在時間軸上點選時間點：圖例與插入的 V/S 都改用那個時間的數值；沒選就是最後一筆
      if (ui.pin != null && !['temp', 'hr', 'sys', 'spo2', 'rr'].some((k) => nearField(k, ui.pin))) ui.pin = null;
      const PIN = ui.pin;
      const pick = (k) => (PIN != null ? nearField(k, PIN) : last(k));
      const lt = pick('temp'), lh = pick('hr'), lb = pick('sys'), ls = pick('spo2'), lr = pick('rr');
      const tR = rng('temp'), hR = rng('hr'), sR = rng('spo2'), bR = rng('sys'), rR = rng('rr');
      const days = (M.io && M.io.days) || [];
      const full = days.filter((d) => !d.partial).pop(), part = days.filter((d) => d.partial).pop();
      const w = M.weights || []; const lw = w[w.length - 1], pw = [...w].reverse().find((r) => lw && dayStart(r.ms) < dayStart(lw.ms));
      const cl = cultureList(); const nPend = cl.filter((c) => c.status === 'pending' || c.pend.length).length;
      const vsText = () => {
        const lines = [];
        const tpr = [lt && `T: ${lt.temp.toFixed(1)} °C`, lh && `P: ${lh.hr} bpm`, lr && `R: ${lr.rr} /min`].filter(Boolean).join(' ');
        if (tpr) lines.push(tpr);
        if (lb) lines.push(`BP: ${lb.sys}/${lb.dia} mmHg`);
        if (ls) lines.push(`SpO2: ${ls.spo2}%${ls.o2 ? ' (' + ls.o2 + ')' : ''}`);
        const byDay = new Map(); w.forEach((r) => byDay.set(dayStart(r.ms), r));
        const tr = [...byDay.values()].slice(-4);
        if (tr.length) lines.push(`體重:${tr.map((r) => r.kg.toFixed(1)).join('>')}(${+md(tr[tr.length - 1].ms).split('/')[0]}/${+md(tr[tr.length - 1].ms).split('/')[1]})`);
        return lines.join('\n');
      };
      curVs = { text: vsText, when: PIN != null ? `${md(PIN)} ${hm(PIN)} ` : '最後一筆' };
      curO2 = { v: ls, when: ls ? `${md(ls.t)} ${hm(ls.t)}` : '' };
      const dash = '<span class="s">—</span>';
      // 上次發燒（≥ 38 °C）：在抓到的全部生命徵象裡找，不只看時間軸目前的範圍；沒有的話寫出查了幾天
      const fev = [...all].reverse().find((v) => v.temp != null && v.temp >= 38);
      const t0all = (all.find((v) => v.temp != null) || {}).t;
      const ago = (t) => { const d = Math.round((dayStart(NOW) - dayStart(t)) / DAY); return d <= 0 ? '今天' : d === 1 ? '昨天' : `${d} 天前`; };
      const fevHtml = fev ? `<span class="fev hi" title="最後一次 ≥ 38 °C：${md(fev.t)} ${hm(fev.t)} ${fev.temp.toFixed(1)} °C">上次發燒 ${md(fev.t)}（${ago(fev.t)}）${fev.temp.toFixed(1)}</span>`
        : t0all != null ? `<span class="fev" title="${md(t0all)} 起的體溫紀錄都低於 38 °C">${Math.max(1, Math.round((NOW - t0all) / DAY))} 天內無發燒（${md(t0all)} 起）</span>` : '';
      // 和 24 小時前（± 4 小時內最近的一筆）比的變化；變化大到 BIG 的量就標紅（SpO₂ 只有往下掉才算）
      const near = (k, at, win = 4 * H) => { let b = null; for (const v of all) if (v[k] != null && Math.abs(v.t - at) <= win && (!b || Math.abs(v.t - at) < Math.abs(b.t - at))) b = v; return b; };
      const fmtV = (k, n) => (k === 'temp' ? n.toFixed(1) : String(n));
      const dChip = (k, ref) => {
        if (!ref) return '';
        const b = near(k, ref.t - DAY);
        if (!b) return '';
        const d = k === 'temp' ? Math.round((ref[k] - b[k]) * 10) / 10 : ref[k] - b[k];
        const tip = `和 24 小時前比（${md(b.t)} ${hm(b.t)}：${fmtV(k, b[k])}）`;
        if (!d) return `<span class="d" title="${tip}">±0</span>`;
        const big = Math.abs(d) >= BIG[k] && (k !== 'spo2' || d < 0);
        return `<span class="d ${big ? 'big' : ''}" title="${tip}">${d > 0 ? '↑' : '↓'}${fmtV(k, Math.abs(d))}</span>`;
      };
      const sv = (k, n) => 'sv' + SEV[k](n);
      // NEWS2：選了時間點就用那時候的分數
      const ns = newsSeries(all);
      const nAt = (t) => { let r = null; for (const p of ns) { if (p.t > t) break; r = p; } return r; };
      const nCur = PIN != null ? nAt(PIN + 60000) : ns[ns.length - 1];
      const nPrev = nCur ? ns.filter((p) => Math.abs(p.t - (nCur.t - DAY)) <= 4 * H).sort((p, q) => Math.abs(p.t - (nCur.t - DAY)) - Math.abs(q.t - (nCur.t - DAY)))[0] : null;
      // 給氧：目前（或選的時間點）的設定、從什麼時候開始、前一個不同的設定
      const spAll = all.filter((v) => v.spo2 != null);
      const o2Info = (() => {
        if (!ls) return null;
        const i = spAll.indexOf(ls); if (i < 0) return null;
        const cur = o2Of(ls); let j = i;
        while (j > 0 && o2Of(spAll[j - 1]).txt === cur.txt) j--;
        return { cur, since: spAll[j].t, prev: j > 0 ? o2Of(spAll[j - 1]) : null };
      })();
      const lbMap = lb ? mapOf(lb) : null;
      const mR = (() => { const a = inWin.map(mapOf).filter((n) => n != null); return a.length ? Math.min(...a) : null; })();
      const html = {
        news: `<span class="n">NEWS2</span>${nCur ? `<span class="v nv n${newsLv(nCur)}">${nCur.sc}</span><span class="s">${nPrev ? `24h 前 ${nPrev.sc}` : ''}</span>` : dash}`,
        t: `<span class="n">體溫</span>${lt ? `<span class="v ${sv('temp', lt.temp)}">${lt.temp.toFixed(1)}</span>${dChip('temp', lt)}<span class="s">${PIN != null ? `${md(lt.t)} ${hm(lt.t)}` : tR ? 'Tmax ' + tR[1].toFixed(1) : hm(lt.t)}</span>` : dash}${insBtn(vsText, PIN != null ? `[V/S] ${md(PIN)} ${hm(PIN)} 的數值` : '[V/S] 最後一筆與體重趨勢')}${fevHtml}`,
        hr: `<span class="n">心跳</span>${lh ? `<span class="v ${sv('hr', lh.hr)}">${lh.hr}</span>${dChip('hr', lh)}<span class="s">${hR ? hR[0] + '–' + hR[1] : ''}</span>` : dash}`,
        rr: `<span class="n">呼吸</span>${lr ? `<span class="v ${sv('rr', lr.rr)}">${lr.rr}</span>${dChip('rr', lr)}<span class="s">${rR ? rR[0] + '–' + rR[1] : ''}</span>` : dash}`,
        bp: `<span class="n">血壓</span>${lb ? `<span class="v ${'sv' + Math.max(SEV.sys(lb.sys), lbMap != null && lbMap < 65 ? 3 : 0)}">${lb.sys}/${lb.dia}<small> (${lbMap})</small></span>${dChip('sys', lb)}<span class="sub">${PIN != null ? `${md(lb.t)} ${hm(lb.t)}` : bR ? `SBP ${bR[0]}–${bR[1]}${mR != null ? ` · MAP 最低 ${mR}` : ''}` : hm(lb.t)}</span>` : dash}`,
        sp: `<span class="n">SpO₂</span>${ls ? `<span class="v ${sv('spo2', ls.spo2)}">${ls.spo2}%</span>${dChip('spo2', ls)}<span class="s">${sR ? '最低 ' + sR[0] + '%' : ''}</span>` : dash}`,
        o2: `<span class="n">給氧</span>${o2Info ? `<span class="v o2v ${o2Lv(o2Info.cur)}" title="${esc([ls.o2dev ? '紀錄的供氧設備：' + ls.o2dev : o2Info.cur.from === '醫囑' ? '紀錄沒勾供氧設備，裝置取自當時的給氧醫囑' : '', '紀錄：' + (ls.o2 || '未填 FiO₂ 與流量，視為 room air'), o2OrdAt(ls.t).length ? '給氧醫囑：' + o2OrdAt(ls.t).map((r) => r.txt).join('、') : '當時沒有給氧醫囑'].filter(Boolean).join('\n'))}">${esc(o2Info.cur.txt)}</span><span class="sub" title="這個設定從 ${md(o2Info.since)} ${hm(o2Info.since)} 起">${o2Info.prev ? `${o2Cmp(o2Info.prev, o2Info.cur) > 0 ? '↑' : o2Cmp(o2Info.prev, o2Info.cur) < 0 ? '↓' : '→'} 前 ${esc(o2Info.prev.txt)} · ` : ''}${md(o2Info.since)} 起</span>` : dash}`,
        io: `<span class="n">I/O</span>${full ? `<span class="v ${full.net < 0 ? 'lo' : ''}">${signed(full.net)}</span><span class="s">${md(full.ms)}${part ? ' · 今 ' + signed(part.net) + '*' : ''}</span>` : `<span class="s">${M.loading.has('io') ? '載入中' : '無紀錄'}</span>`}`,
        wt: `<span class="n">體重</span>${lw ? `<span class="v">${lw.kg.toFixed(1)}</span><span class="s">kg · ${md(lw.ms)}${pw ? ' · ' + signed(+(lw.kg - pw.kg).toFixed(1)).replace(/(\d+)$/, (lw.kg - pw.kg).toFixed(1).replace('-', '')) : ''}</span>` : dash}`,
        abx: L.length ? L.map((a) => `<div><b>${esc(a.name)}</b><span class="s">${a.end != null ? '已停' : 'D' + dayNo(a.start)}</span></div>`).join('') : `<div><span class="s">${M.loading.has('abx') ? '抗生素載入中' : '無抗生素'}</span></div>`,
        cx: `<span class="n">培養</span><span class="v">${nPend}</span><span class="s">份未發</span>`,
      };
      // 生命徵象頁的其他欄位、尿量、排便
      if (GCS.length) {
        const g = GCS[GCS.length - 1], sv2 = gcsSev(g), pg = GCS.slice().reverse().find((x) => gcsTxt(x) !== gcsTxt(g));
        html.gcs = `<span class="n">GCS</span><span class="v sv${sv2}">${g.sum != null ? g.sum : esc(g.txt)}</span><span class="s" title="${pg ? `前一次不同：${esc(gcsTxt(pg))}（${md(pg.t)} ${hm(pg.t)}）` : ''}">${g.sum != null ? esc(g.txt) + ' · ' : ''}${md(g.t)} ${hm(g.t)}</span>`;
      }
      if (GLU.length) {
        const g = GLU[GLU.length - 1], win = GLU.filter((x) => x.t >= t0).map((x) => x.v);
        const today = GLU.filter((x) => x.t >= dayStart(NOW));
        html.glu = `<span class="n">血糖</span><span class="v sv${gluSev(g.v)}">${g.v}</span><span class="s" title="${esc(today.map((x) => `${hm(x.t)} ${x.v}${x.tag ? '(' + x.tag + ')' : ''}`).join('、') || '今天還沒有血糖')}">${g.tag ? esc(g.tag) + ' ' : ''}${md(g.t) === md(NOW) ? '' : md(g.t) + ' '}${hm(g.t)}${win.length > 1 ? ` · ${Math.min(...win)}–${Math.max(...win)}` : ''}</span>`;
      }
      if (UO.length) {
        const fullU = UO.filter((d) => !d.partial).pop(), partU = UO.filter((d) => d.partial).pop();
        html.uo = `<span class="n">尿量</span>${fullU ? `<span class="v ${fullU.v < 400 ? 'sv3' : ''}">${Math.round(fullU.v)}</span><span class="s">mL · ${md(fullU.ms)}${partU ? ' · 今 ' + Math.round(partU.v) + '*' : ''}</span>` : `<span class="s">${partU ? '今 ' + Math.round(partU.v) + '*' : '無紀錄'}</span>`}`;
      }
      if (ST.length) {
        const withN = ST.filter((d) => d.n != null || d.amt);
        const lastD = withN[withN.length - 1];
        let none = 0; for (let i = ST.length - 1; i >= 0 && ST[i].n === 0 && !ST[i].amt; i--) none++;
        const lastPos = [...ST].reverse().find((d) => d.n > 0 || d.amt > 0);
        html.st = `<span class="n">排便</span>${lastD ? `<span class="v">${lastD.n != null ? lastD.n : Math.round(lastD.amt)}</span><span class="s">${lastD.n != null ? `次${lastD.amt ? ` ${Math.round(lastD.amt)} mL` : ''}` : 'mL'} · ${md(lastD.ms)}${lastPos && lastPos !== lastD ? ` · 上次 ${md(lastPos.ms)}` : ''}</span>${none >= 3 ? `<span class="d big" title="連續 ${none} 天記錄 0 次">${none} 天未解</span>` : ''}` : dash}`;
      }
      const rangeLabel = ui.range === 24 ? '近 24 小時' : `近 ${Math.round(ui.range / 24)} 天`;
      if (ui.vsFold) {
        // 收合：只留一行最新數值
        const ids = ['news', 't', 'hr', 'rr', 'bp', 'sp', 'o2', 'gcs', 'glu', 'uo', 'st'].filter((id) => html[id]);
        $('#tlSum').innerHTML = ids.map((id) => `<span class="si">${html[id]}</span>`).join('') + (M.vitalsNote ? '<span class="t">（生命徵象僅近 2 天）</span>' : '');
        return;
      }
      const legTitle = { gcs: '昏迷指數（生命徵象頁）。總分 ≤ 8 紅、9–12 橘、13–14 黃；V 是 T（插管）時沒有總分', glu: '血糖：生命徵象頁的血糖欄＋檢驗的血糖機。< 70 紅、180–300 黃、> 300 橘；上方紫色三角形是有簽「已給」的胰島素', uo: 'I/O 總表的尿量，每個護理日（08:00–隔日 07:59）一條；整天 < 400 mL 標紅，* 是今天到目前為止', st: '排便次數（生命徵象頁，早上記昨天的）與 I/O 總表的大便量', news: 'NEWS2 總分（不含意識；各項取 8 小時內最近的一筆，有給氧 +2）。黃：1–4，橘：5–6 或單項 3 分，紅：≥ 7', o2: '上面色條：護理紀錄的實際給氧（SpO₂ 紀錄的供氧設備、FiO₂、流量；沒勾設備時用當時的給氧醫囑補），沒填視為 room air，越深支持越重。下面細線：當時有效的給氧醫囑（虛線是只有 PRN）' };
      $('#tlLegend').innerHTML = rows.map((r) => `<div class="tl-leg ${r.id === 'abx' ? 'abx' : ['t', 'bp', 'o2'].includes(r.id) ? 'wrap' : ''} ${PIN != null && ['news', 't', 'hr', 'rr', 'bp', 'sp', 'o2'].includes(r.id) ? 'pinned' : ''}" style="height:${r.h}px"${legTitle[r.id] ? ` title="${legTitle[r.id]}"` : ''}>${html[r.id]}</div>`).join('')
        + `<div class="tl-leg axis" style="height:${AXIS_H}px"><span ${M.vitalsNote ? `class="lim" title="多天的生命徵象查詢失敗（${esc(M.vitalsNote)}），目前只有近 2 天左右的數值"` : ''}>${rangeLabel}${M.vitalsNote ? '（生命徵象僅近 2 天）' : ''}</span>${PIN != null ? `<button class="linkbtn" type="button" id="btnUnpin" title="回到顯示最後一筆">已選 ${md(PIN)} ${hm(PIN)} · 取消</button>` : '<span title="點圖上的時間點，圖例和插入的 V/S 會改用那個時間的數值">點圖可選時間點</span>'}</div>`;
      if (ui.dayHi) highlightDay(ui.dayHi);
    }
    function highlightDay(ms) {
      ui.dayHi = ms;
      const el = $('#tlDayHi');
      if (!el || !geo) return;
      if (ms == null) { el.setAttribute('width', 0); return; }
      const a = Math.max(ms, geo.t0), b = Math.min(ms + DAY, geo.t1);
      if (b <= a) { el.setAttribute('width', 0); return; }
      el.setAttribute('x', geo.x(a)); el.setAttribute('width', geo.x(b) - geo.x(a));
    }

    /* ---------- 第一欄 ---------- */
    function renderCol1() {
      const B = base();
      let h = '';
      // 自上一篇以來
      const rows = [];
      const ACT = { 新增: ['新增', 'new'], 刪除: ['停用', 'stop'], 修改: ['調整', 'edit'] };
      const TYPE_ORDER = ['處方', '檢驗', '影醫', '病理', '伙食', ''];
      const ords = ((M.orders && M.orders.items) || []).filter((o) => o.ms > B)
        .sort((a, b) => (TYPE_ORDER.indexOf(a.type) + 9) % 9 - (TYPE_ORDER.indexOf(b.type) + 9) % 9 || a.ms - b.ms);
      for (const o of ords) {
        const [kind, cls] = ACT[o.act] || [o.act || '醫囑', ''];
        const name = o.name.replace(/\s*特殊醫囑.*$/, '').replace(/\s*\(Frequency:[^)]*\)\s*$/, '');
        rows.push(`<li class="row"><span class="tag ${cls}">${esc(kind)}</span><span class="main">${o.type ? `<span class="dose">${esc(o.type)}</span> ` : ''}${esc(name)}</span><span class="sub">${md(o.ms)} ${hm(o.ms)}</span>${insBtn(`${name} (${kind === '停用' ? 'DC' : kind === '調整' ? 'modified' : 'added'} ${md(o.ms)})`, name)}</li>`);
      }
      const prn = new Map();
      for (const g of ((M.meds && M.meds.given) || []).filter((x) => x.ms > B)) { if (!prn.has(g.name)) prn.set(g.name, []); prn.get(g.name).push(g); }
      for (const [name, list] of prn) {
        const times = list.map((x) => `${md(x.ms)} ${hm(x.ms)}`);
        rows.push(`<li class="row"><span class="tag prn">PRN</span><span class="main">${esc(name)} <span class="dose">給 ${list.length} 次</span></span><span class="sub" title="${esc(times.join('、'))}">${hm(list[0].ms)}${list.length > 1 ? ' 等' : ''}</span>${insBtn(`${name} ${list[0].freq} was given ${list.length} time${list.length > 1 ? 's' : ''} (${times.join(', ')})`, name + ' PRN')}</li>`);
      }
      for (const c of cultureList().filter((c) => c.e && fin(c.e.reported) && c.e.reported > B && (c.e.orgs.length || c.e.neg.length))) {
        rows.push(`<li class="row"><span class="tag rep">報告</span><span class="main">${esc(c.short)} ${md(c.t)}：${c.e.orgs.length ? `<span class="org">${esc(c.e.orgs.map((o) => orgAbbr(o.name)).join('、'))}</span>` : esc(c.e.neg[0])}</span><span class="sub">${md(c.e.reported)} ${hm(c.e.reported)}</span><button class="ib" type="button" data-focus="cx-${c.id}" title="看這份培養" aria-label="看這份培養">${icon('rows')}</button></li>`);
      }
      for (const p of (M.pacs || []).filter((p) => p.ms >= dayStart(B))) {
        rows.push(`<li class="row"><span class="tag rep">影像</span><span class="main">${esc(p.title)}</span><span class="sub">${md(p.ms)}</span>${insBtn(`<${md(p.ms)}> ${p.title}: ${p.imp.slice(0, 600)}`, p.title)}</li>`);
      }
      h += secOpen('since', '自上一篇以來', `<span class="meta">${fin(M.base) ? `${md(B)} ${hm(B)} 之後` : '找不到上一篇，先用近 24 小時'} · ${rows.length} 項</span>`);
      h += stateNote('orders', '醫囑變更') + stateNote('meds', '給藥紀錄');
      h += rows.length ? `<ul>${rows.join('')}</ul>` : (M.loading.has('orders') ? '' : '<p class="note">這段時間沒有新的醫囑、PRN 給藥或報告。</p>');
      h += secClose;

      // 目前用藥：每一列底下是昨天與今天的給藥紀錄（和 HIS 給藥紀錄頁同一份資料）
      // 排定的時段來自處方的 Pattern；有簽的格子：✓ 已給（滑鼠停上去看實際簽的時間與劑量）、黃底是沒給與原因；
      // 時段過了一小時還沒簽是紅底「?」，還沒到的是空框。PRN 只列有簽的
      const marOf = (m) => {
        const meds = M.meds;
        if (!meds || !meds.recs || !m || !m.id) return '';
        const prn = /PRN|STAT|^ST$|ONCE|AS ?ORDER/i.test(m.freq || '');
        const t0d = dayStart(now());
        const day = (d, label) => {
          const recs = meds.recs.filter((r) => r.id === m.id && r.day === d);
          const hours = ((meds.sched || []).find((x) => x.id === m.id && x.day === d) || { hours: [] }).hours;
          if (!recs.length && !hours.length) return '';
          const slots = new Map(hours.map((h) => [h, []]));
          for (const r of recs) { const h = new Date(r.ms).getHours(); if (!slots.has(h)) slots.set(h, []); slots.get(h).push(r); }
          const chips = [...slots].sort((a, b) => a[0] - b[0]).map(([h, rs]) => {
            const slot = d + h * H;
            if (!rs.length) {
              if (prn) return '';
              return slot + H < now() ? `<span class="mk miss" title="排定 ${pad2(h)}:00，到現在還沒有簽">${pad2(h)}?</span>` : `<span class="mk plan" title="排定 ${pad2(h)}:00">${pad2(h)}</span>`;
            }
            return rs.map((r) => {
              const tip = [`${prn ? '' : `排定 ${pad2(h)}:00 · `}${r.at ? '簽 ' + md(r.at) + ' ' + hm(r.at) : ''}`, r.given ? `已給 ${r.dose}` : `沒給：${r.reason}`, r.remark ? '備註：' + r.remark : ''].filter(Boolean).join('\n');
              const tm = prn && r.at ? hm(r.at) : pad2(h);
              return r.given ? `<span class="mk ${prn ? 'prn' : 'ok'}" title="${esc(tip)}">${tm}✓</span>` : `<span class="mk no" title="${esc(tip)}">${tm} ${esc(r.reason.length > 4 ? r.reason.slice(0, 4) + '…' : r.reason)}</span>`;
            }).join('');
          }).join('');
          return chips ? `<span class="md">${label}</span>${chips}` : '';
        };
        const html = day(t0d - DAY, '昨') + day(t0d, '今');
        return html ? `<div class="mar">${html}</div>` : (prn ? '<div class="mar"><span class="none">昨天、今天沒有給</span></div>' : '');
      };
      const selfTag = (m) => (m && m.self ? '<span class="tag self" title="自備藥：病人自己帶來的藥（藥師沒有核對）">自備</span>' : '');
      const abxList = M.abx || [];
      // 已停的：近 10 天直接列，更早的收在「更早已停」裡；[Abx] 插入鈕帶整個住院期間
      const live = abxList.filter((a) => a.end == null);
      const endedAll = abxList.filter((a) => a.end != null).sort((a, b) => b.end - a.end);
      const ended = endedAll.filter((a) => a.end > now() - 10 * DAY), older = endedAll.filter((a) => a.end <= now() - 10 * DAY);
      const abxLine = abxLineOf;
      const abxBlock = () => [...endedAll, ...live].sort((a, b) => a.start - b.start).map(abxLine).join('\n');
      const meds = ((M.meds && M.meds.today) || []).filter((m) => !(abxList.length && m.atc.some((c) => /^J0[1245]/.test(c))));
      const nSelf = meds.filter((m) => m.self).length;
      h += secOpen('meds', '目前用藥', `<span class="meta">${live.length + meds.length} 項${nSelf ? ` · 自備 ${nSelf}` : ''} · 昨天與今天的給藥紀錄</span><span class="sp"></span>${abxList.length ? insBtn(abxBlock, '[Abx] 全部日程', 'Abx') : ''}`);
      h += stateNote('abx', '抗生素') + stateNote('meds', '用藥');
      if (abxList.length) {
        h += '<div class="grp">抗感染</div><ul>';
        // 抗生素來自藥歷；給藥紀錄用學名（或商品名）對回今天的處方
        const todayAll = (M.meds && M.meds.today) || [];
        const medOfAbx = (a) => todayAll.find((m) => (drugKey(m.generic) && drugKey(m.generic) === drugKey(a.generic)) || drugKey(m.name.replace(/^[^A-Za-z]+/, '')) === drugKey(a.name));
        h += live.map((a) => { const m = medOfAbx(a); return `<li class="row"><span class="tag day">D${dayNo(a.start)}</span><span class="main"><b>${esc(a.name)}</b> <span class="dose">${esc(a.dose)}</span>${marOf(m)}</span><span class="sub">${md(a.start)} 起${a.start > dayStart(B) ? '<i class="dot-new" title="上一篇之後才開始"></i>' : ''}</span>${insBtn(abxLine(a), a.name)}</li>`; }).join('');
        const endedRow = (a) => `<li class="row"><span class="tag">已停</span><span class="main dose">${esc(a.name)} ${esc(a.dose)}</span><span class="sub">${md(a.start)}–${md(a.end)}</span>${insBtn(abxLine(a), a.name)}</li>`;
        h += ended.map(endedRow).join('');
        h += '</ul>';
        if (older.length) h += `<div class="sub-h">更早已停<span>${older.length} 項</span><span class="sp" style="flex:1"></span><button class="linkbtn" type="button" id="btnAbxOld" aria-expanded="${ui.abxOld}">${ui.abxOld ? '收合' : '顯示'}</button></div>${ui.abxOld ? `<ul>${older.map(endedRow).join('')}</ul>` : ''}`;
      }
      const isPrn = (m) => /PRN/i.test(m.freq);
      const groups = new Map();
      for (const m of meds.filter((m) => !isPrn(m))) { const g = ATC[(m.atc[0] || 'V')[0]] || '其他'; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(m); }
      const medRow = (m) => {
        const isNew = m.start && m.start > B;
        const n = ((M.meds && M.meds.given) || []).filter((x) => x.id === m.id && x.ms > B).length;
        const line = `${m.name} ${m.dose} ${m.route} ${m.freq}`.replace(/\s+/g, ' ');
        return `<li class="row">${isNew ? '<span class="tag new">新增</span>' : ''}${selfTag(m)}${isPrn(m) ? `<span class="tag ${n ? 'prn' : ''}">給 ${n} 次</span>` : ''}<span class="main"><b>${esc(m.name.replace(/^\s*\[自備藥\]\s*/, ''))}</b> <span class="dose">${esc(m.dose)} ${esc(m.route)} ${esc(m.freq)}</span>${marOf(m)}</span><span class="sub">${m.start ? md(m.start) + ' 起' : ''}</span>${insBtn(line, m.name)}</li>`;
      };
      for (const [g, list] of groups) h += `<div class="grp">${esc(g)}</div><ul>${list.map(medRow).join('')}</ul>`;
      const prnList = meds.filter(isPrn);
      if (prnList.length) h += `<div class="grp">PRN</div><ul>${prnList.map(medRow).join('')}</ul>`;
      h += secClose;

      // I/O 與體重
      const io = M.io;
      const ioHead = '<span class="meta">mL · 護理日 08:00–隔日 07:59</span><span class="sp"></span>';
      if (io && io.days.length) {
        const days = io.days.slice(-4), off = io.days.length - days.length;
        const val = (it) => days.map((d, i) => it.vals[off + i] || 0);
        const ioText = () => days.map((d) => `I/O ${md(d.ms)}${d.partial ? ' (so far)' : ''}: ${Math.round(d.in)}/${Math.round(d.out)} (${d.net > 0 ? '+' : ''}${Math.round(d.net)})`).join('\n');
        h += secOpen('io', 'I/O 與體重', ioHead + insBtn(ioText, 'I/O ' + days.length + ' 天'));
        const cls = (d) => (d.ms + 32 * H > B ? 'since' : '');
        const cells = (fn, neg) => days.map((d, i) => { const v = fn(d, i); return `<td class="${cls(d)} ${neg && v < 0 ? 'neg' : ''}">${neg ? signed(v) : v ? Math.round(v) : '<span class="nil">–</span>'}</td>`; }).join('');
        h += `<table class="io"><colgroup><col>${days.map(() => '<col style="width:58px">').join('')}</colgroup><thead><tr><th></th>${days.map((d) => `<th class="${cls(d)}">${md(d.ms)}${d.partial ? ' <small title="今天進行中的班別">*</small>' : ''}</th>`).join('')}</tr></thead><tbody>`;
        h += `<tr class="tot"><td>Input <button class="linkbtn" type="button" id="btnInDetail" aria-expanded="${ui.inDetail}">${ui.inDetail ? '收合' : '明細'}</button></td>${cells((d) => d.in)}</tr>`;
        if (ui.inDetail) h += io.items.filter((it) => it.kind === 'in').map((it) => `<tr class="part"><td title="${esc(it.name)}">${esc(it.name)}</td>${val(it).map((v, i) => `<td class="${cls(days[i])}">${v ? Math.round(v) : '<span class="nil">–</span>'}</td>`).join('')}</tr>`).join('');
        h += `<tr class="tot"><td>Output</td>${cells((d) => d.out)}</tr>`;
        h += io.items.filter((it) => it.kind === 'out').map((it) => `<tr class="part"><td title="${esc(it.name)}">${esc(it.name)}</td>${val(it).map((v, i) => `<td class="${cls(days[i])}">${v ? Math.round(v) : '<span class="nil">–</span>'}</td>`).join('')}</tr>`).join('');
        h += `<tr class="net"><td>Net</td>${cells((d) => d.net, true)}</tr>`;
        const wOn = (d) => { const r = (M.weights || []).filter((x) => dayStart(x.ms) === d.ms).pop(); return r ? r.kg.toFixed(1) : '<span class="nil">–</span>'; };
        h += `<tr><td>體重 <small>kg</small></td>${days.map((d) => `<td class="${cls(d)}">${wOn(d)}</td>`).join('')}</tr></tbody></table>`;
      } else h += secOpen('io', 'I/O 與體重', ioHead) + (stateNote('io', 'I/O 總表') || (M.loading.has('io') ? '' : '<p class="note">這位病人近幾天沒有 I/O 紀錄。</p>'));
      h += secClose;

      // 管路
      const tubes = M.tubes || [];
      h += `${secOpen('tubes', '管路', `<span class="meta">${tubes.length} 條</span><span class="sp"></span>${tubes.length ? `<button class="ib ib-text" type="button" id="btnTubeMerge" title="note 的 [Tube] 段（結構化 note 是 Assessment of Catheterization）已經寫的那一行換成最新的 since MM/DD (Dn)，手寫的部位、說明保留；沒寫的接在段尾；HIS 已經沒有的不刪，狀態列會提">${icon('insert')}更新管路</button>` : ''}`)}${stateNote('tubes', '管路')}<ul>`;
      h += tubes.map((l) => `<li class="row"><span class="tag">${fin(l.since) ? 'D' + dayNo(l.since) : '?'}</span><span class="main">${esc(l.name)}</span><span class="sub">${fin(l.since) ? md(l.since) + ' 起' : ''}</span>${insBtn(tubeLine(l), l.name)}</li>`).join('');
      h += '</ul>' + secClose;
      $('#col1').innerHTML = h;
    }

    /* ---------- 第二欄：Lab ---------- */
    const COLW = 50, DELTAW = 46, INSW = 26;
    let LM = null;
    const fmtGroup = (g, idxs, model) => {
      const rows = g.rows.filter((r) => labOn(g.name, r.k) && idxs.some((i) => r.cells[i]));
      const dates = idxs.filter((i) => rows.some((r) => r.cells[i]));
      if (!rows.length || !dates.length) return '';
      const cw = rows.map((r) => Math.max(r.k.length, ...dates.map((i) => (r.cells[i] ? r.cells[i].v.length : 1))));
      const line = (label, get) => (label.padEnd(5) + rows.map((r, k) => '  ' + get(r).padEnd(cw[k])).join('')).replace(/\s+$/, '');
      return [`#. ${g.name}`, line('', (r) => r.k), ...dates.map((i) => line((model || LM).cols[i].d, (r) => (r.cells[i] ? r.cells[i].v : '-')))].join('\n');
    };
    // 要帶入的抽血日：表頭勾選過就用勾選的（ui.labPick，存 'MM/DD'），沒動過就是上一篇之後的新日期
    const pickIdx = (m) => (ui.labPick ? m.cols.map((c, i) => i).filter((i) => ui.labPick.has(m.cols[i].d)) : m.newIdx);
    const mdNum = (d) => { const x = String(d).match(/(\d{1,2})\/(\d{1,2})/); return x ? +x[1] * 100 + +x[2] : -1; };
    function renderCol2() {
      // 一欄 COLW 寬：算出放得下幾個抽血日（3–8 個）
      const fit = Math.max(3, Math.min(8, Math.floor((($('#col2').clientWidth || 430) - 112 - DELTAW - INSW) / COLW)));
      LM = labModel(fit);
      let h = secOpen('lab', 'Lab', `<span class="meta">${LM ? `近 ${ui.labDays} 天 · ${LM.total} 個抽血日 · 點項目看趨勢` : ''}</span><span class="sp"></span><button class="ib ib-text" type="button" id="btnLabMerge" title="把 note 裡 [Lab] 最後日期之後的新結果補進去">${icon('insert')}補進 [Lab]</button>`);
      h += stateNote('labs', '檢驗報告');
      const dayBox = `<label class="range-n lab-n" title="Lab 表格要看最近幾天；預設 14 天">近 <input type="number" id="labDays" min="1" max="120" step="1" value="${ui.labDays}" aria-label="Lab 天數"> 天</label>`;
      if (!LM) { $('#col2').innerHTML = h + `<div class="lab-tools"><span class="meta"></span>${dayBox}</div>` + (M.loading.has('labs') || M.err.labs ? '' : `<p class="note">近 ${Math.max(14, ui.labDays)} 天沒有檢驗報告。</p>`) + secClose; return; }
      const n = LM.cols.length;
      if (!n) { $('#col2').innerHTML = h + `<div class="lab-tools"><span class="meta">這段時間沒有抽血</span>${dayBox}</div>` + (M.loading.has('labs') ? '' : `<p class="note">近 ${ui.labDays} 天沒有抽血結果，可以把天數調大。</p>`) + secClose; return; }
      const pager = LM.maxPage ? `<span class="pager"><button class="btn" type="button" data-labpage="1" ${ui.labPage >= LM.maxPage ? 'disabled' : ''} title="看更早的抽血日" aria-label="看更早的抽血日">‹</button><button class="btn" type="button" data-labpage="-1" ${ui.labPage <= 0 ? 'disabled' : ''} title="看較新的抽血日" aria-label="看較新的抽血日">›</button></span>` : '';
      const nOff = LM.groups.reduce((a, g) => a + g.rows.filter((r) => !labOn(g.name, r.k)).length, 0);
      const picked = ui.labPick ? [...ui.labPick].sort((a, b) => mdNum(a) - mdNum(b)) : null;
      const pickNote = picked ? `帶入：${picked.length ? esc(picked.join('、')) : '沒有勾選'} <button class="linkbtn" type="button" id="btnPickReset" title="回到預設：上一篇之後的新日期">還原</button>` : '';
      h += `<div class="lab-tools"><span class="meta">${pickNote || (LM.maxPage ? `顯示 ${LM.cols[0].d}–${LM.cols[n - 1].d}（共 ${LM.total} 個抽血日）` : LM.newIdx.length ? '上一篇之後的新日期：' + LM.newIdx.map((i) => LM.cols[i].d).join('、') : '上一篇之後沒有新的抽血日')}</span>${pager}${dayBox}<button class="btn" type="button" id="btnAbn" aria-pressed="${ui.abn}">只看異常</button>${nOff ? `<span class="meta" title="左邊沒勾的項目照樣顯示，只是插入、補進 [Lab]、帶入時不帶">不帶 ${nOff} 項</span>` : ''}</div>`;
      h += `<table class="lab"><colgroup><col>${LM.cols.map(() => `<col style="width:${COLW}px">`).join('')}<col style="width:${DELTAW}px"><col style="width:${INSW}px"></colgroup>`;
      const hc = (i) => (LM.newIdx.includes(i) ? 'since' : '');
      h += `<thead><tr><th>項目</th>${LM.cols.map((c, i) => `<th class="${hc(i)}" data-day="${c.ms}">${c.d}</th>`).join('')}<th>Δ</th><th></th></tr>`;
      h += `<tr><th></th>${LM.cols.map((c, i) => `<th class="${hc(i)}" data-day="${c.ms}" title="${esc(c.times.sort().join('、'))}">${c.times.length > 1 ? c.times.length + ' 次' : c.times[0] || ''}</th>`).join('')}<th></th><th></th></tr>`;
      // 第三列：勾選要帶入的抽血日（「補進 [Lab]」、一鍵帶入、各組插入鈕都照這個）
      const pk = pickIdx(LM);
      h += `<tr class="pickrow"><th title="勾選要帶入 note 的抽血日；沒改過時是上一篇之後的新日期">帶入</th>${LM.cols.map((c, i) => `<th class="${hc(i)}"><input type="checkbox" data-pick="${esc(c.d)}" ${pk.includes(i) ? 'checked' : ''} aria-label="帶入 ${esc(c.d)}"></th>`).join('')}<th></th><th></th></tr></thead><tbody>`;
      LM.groups.forEach((g, gi) => {
        const idxs = ui.labPick ? pk : LM.newIdx.length ? LM.newIdx : [n - 1];
        const shown = g.rows.filter((r) => labOn(g.name, r.k));
        const hasNew = shown.some((r) => idxs.some((i) => r.cells[i]));
        h += `<tr class="g" data-g="${gi}"><td colspan="${n + 2}"><input type="checkbox" class="labck" data-labg="${gi}" ${shown.length ? 'checked' : ''} aria-label="${esc(g.name)} 整組帶入" title="整組帶入／不帶">${esc(g.name)}</td><td>${hasNew ? insBtn(() => fmtGroup(g, idxs), `${g.name} ${idxs.map((i) => LM.cols[i].d).join('、')}`) : ''}</td></tr>`;
        g.rows.forEach((r, ri) => {
          const off = !labOn(g.name, r.k);
          const have = r.cells.map((c, i) => (c ? i : -1)).filter((i) => i >= 0);
          const li = have[have.length - 1];
          const nums = r.all.map((p) => parseFloat(String(p.v).replace(/^[<>≦≧=]+/, ''))).filter(fin);
          let delta = '';
          if (r.all.length > 1) {
            const a = parseFloat(String(r.all[r.all.length - 1].v).replace(/^[<>≦≧=]+/, '')), b = parseFloat(String(r.all[r.all.length - 2].v).replace(/^[<>≦≧=]+/, ''));
            if (fin(a) && fin(b)) { const dv = a - b; const decs = (String(r.all[r.all.length - 1].v).split('.')[1] || '').replace(/\D.*$/, '').length; delta = `<span class="d">${dv > 0 ? '↑' : dv < 0 ? '↓' : '→'}${Math.abs(dv).toFixed(Math.min(decs, 3))}</span>`; }
          }
          const abn = r.cells.some((c) => c && (c.lv === 'high' || c.lv === 'low'));
          const cells = r.cells.map((c, i) => {
            if (!c) return `<td class="v ${hc(i)}" data-day="${LM.cols[i].ms}"><span class="nil">–</span></td>`;
            const cl = c.lv === 'high' ? 'hi' : c.lv === 'low' ? 'lo' : '';
            return `<td class="v ${hc(i)} ${i === n - 1 ? 'last' : ''}" data-day="${LM.cols[i].ms}" title="${esc(c.all.join('\n'))}"><span class="c ${cl}">${esc(c.v)}</span>${c.more ? `<sup>+${c.more}</sup>` : ''}</td>`;
          }).join('');
          const one = li != null ? `${r.k} ${r.cells[li].v}${r.unit && r.unit !== '*' ? ' ' + r.unit : ''} (${LM.cols[li].d})` : r.k;
          h += `<tr data-g="${gi}" data-r="${ri}" class="${abn ? 'abn' : ''} ${ui.abn && !abn ? 'hide' : ''} ${off ? 'off' : ''}"><td><input type="checkbox" class="labck" data-labk="${esc(r.k)}" ${off ? '' : 'checked'} aria-label="${esc(r.k)} 帶入" title="勾選的才帶進 note"><button class="k" type="button" aria-expanded="false" title="${r.ref ? '參考值 ' + esc(r.ref) : '頁面沒有提供參考值'}" ${nums.length < 2 ? 'data-flat="1"' : ''}>${esc(r.k)}<small>${esc(r.unit === '*' ? '' : r.unit)}</small></button></td>${cells}<td>${delta}</td><td>${insBtn(one, one)}</td></tr>`;
        });
      });
      h += '</tbody></table>' + secClose;
      $('#col2').innerHTML = h;
      if (ui.abn) $$('.lab tbody tr.g').forEach((g) => g.classList.toggle('hide', !$$(`.lab tbody tr[data-r][data-g="${g.dataset.g}"]:not(.hide)`).length));
    }
    function trendRow(r) {
      const pts = r.all.map((p) => ({ t: p.t, n: parseFloat(String(p.v).replace(/^[<>≦≧=]+/, '')), s: p.v, lv: p.lv })).filter((p) => fin(p.n)).slice(-10);
      const W = $('#col2 table.lab').clientWidth, Hh = 66;
      const x0 = 78, x1 = W - 22;
      const tmin = pts[0].t, tmax = pts[pts.length - 1].t;
      const cx = (t) => (tmax === tmin ? (x0 + x1) / 2 : x0 + ((t - tmin) / (tmax - tmin)) * (x1 - x0));
      const m = String(r.ref || '').replace(/\s+/g, '').match(/(-?\d+(?:\.\d+)?)[~～-](-?\d+(?:\.\d+)?)/);
      const ref = m ? [+m[1], +m[2]] : null;
      const vals = pts.map((p) => p.n).concat(ref || []);
      let lo = Math.min(...vals), hi = Math.max(...vals);
      if (hi === lo) hi = lo + 1;
      const padv = (hi - lo) * 0.12; lo -= padv; hi += padv;
      const y = (n) => 16 + ((hi - n) / (hi - lo)) * (Hh - 28);
      let s = '';
      if (ref) s += `<rect class="band" x="${x0 - 8}" width="${x1 - x0 + 16}" y="${y(ref[1]).toFixed(1)}" height="${Math.max(1, y(ref[0]) - y(ref[1])).toFixed(1)}"/><text x="8" y="${Math.min(Hh - 14, Math.max(14, (y(ref[1]) + y(ref[0])) / 2 + 4)).toFixed(1)}">${esc(r.ref.replace(/\s+/g, ''))}</text>`;
      if (pts.length > 1) s += `<polyline class="ln" points="${pts.map((p) => `${cx(p.t).toFixed(1)},${y(p.n).toFixed(1)}`).join(' ')}"/>`;
      let lastX = -99;
      pts.forEach((p, i) => {
        const X = cx(p.t);
        s += `<circle class="pt ${p.lv === 'high' ? 'hi' : p.lv === 'low' ? 'lo' : ''}" cx="${X.toFixed(1)}" cy="${y(p.n).toFixed(1)}" r="3"><title>${md(p.t)} ${hm(p.t)}　${esc(p.s)}</title></circle>`;
        if (X - lastX > 30 || i === pts.length - 1) { s += `<text x="${X.toFixed(1)}" y="${(y(p.n) - 6).toFixed(1)}" text-anchor="middle">${esc(p.s)}</text>`; lastX = X; }
      });
      s += `<text x="${x0}" y="${Hh - 3}" text-anchor="middle">${md(tmin)}</text><text x="${x1}" y="${Hh - 3}" text-anchor="middle">${md(tmax)}</text>`;
      return `<tr class="trend"><td colspan="${LM.cols.length + 3}"><svg viewBox="0 0 ${W} ${Hh}" role="img" aria-label="${esc(r.k)} 趨勢">${s}</svg></td></tr>`;
    }

    /* ---------- 第三欄 ---------- */
    function renderCol3() {
      const B = base();
      const C = cultureList();
      const pending = C.filter((c) => c.status === 'pending' || (c.pend.length && c.status !== 'grown'));
      const grown = C.filter((c) => c.status === 'grown');
      const quiet = C.filter((c) => c.status === 'ng' && !c.pend.length);
      // 整批 Pathogen 和下方「病原檢驗」共用同一份結果，沒有培養時也能插入。
      // pall：檢驗帳本整理好的 [Pathogen] 各行（B/C 各部位一行、GS 與培養分開…），插入用的文字都從這裡來，
      // 和「補進 [Pathogen]」、全病房交班單同一個格式。ptests 是其中不是培養的（下方「病原檢驗」清單）
      let pall = [];
      try {
        const d = new Date(now());
        if (window.PNLab && M.labs && M.labs.summary) pall = window.PNLab.process(M.labs.summary.text || '', '', (M.orders && M.orders.rows) || [], [], (d.getMonth() + 1) * 100 + d.getDate(), { ledger: M.ledger ? M.ledger() : null }).pathogen;
      } catch (e) { /* 這一小段出錯不影響其他內容 */ }
      const ptests = pall.filter((e) => !/\/C\b|^Cul$/.test(e.label));
      const label = (c) => esc(c.short);
      const cxNote = (c) => {
        const day = md(c.t);
        if (!c.e || (!c.e.orgs.length && !c.e.neg.length)) return `<${day}> ${c.short}: pending`;
        if (!c.e.orgs.length) return `<${day}> ${c.short}: -`;
        const sens = c.e.sens.map((s) => { const pick = (k) => s.list.filter((x) => x.sir === k).map((x) => x.drug); return `  ${orgAbbr(s.org)}: S ${pick('S').join(', ') || '-'}; R ${pick('R').join(', ') || '-'}`; });
        return [`<${day}> ${c.short}: ${c.e.orgs.map((o) => orgAbbr(o.name) + (o.mark ? ' (' + o.mark + ')' : '')).join('; ')}${c.pend.length || c.e.prelim ? ' (preliminary)' : ''}`, ...sens].join('\n');
      };
      const ISO = isolates();
      const live = (M.abx || []).filter((a) => a.end == null);
      // 藥敏：接在同一個檢體單號那一行底下（B/C 併成一行時，各套的藥敏都接在那一行下面，重複的只寫一次）
      const sensOf = (no) => {
        const nos = String(no || '').split(',').filter(Boolean);
        const out = (M.micro || []).filter((m) => m.no && nos.includes(m.no)).flatMap((m) => m.sens.map((s) => { const pick = (k) => s.list.filter((x) => x.sir === k).map((x) => x.drug); return `  ${orgAbbr(s.org)}: S ${pick('S').join(', ') || '-'}; R ${pick('R').join(', ') || '-'}`; }));
        return [...new Set(out)];
      };
      const pLine = (e) => [`<${e.md}> ${e.label}: ${e.res}`, ...sensOf(e.no)].join('\n');
      const OPEN_RES = /(?:^|\/)(?:pending|not collected|not received|rejected)(?:\/|$)|\((?:prelim|pending)\)(?:\/|$)/i;
      const recentDays = new Set(Array.from({ length: 8 }, (_, i) => { const t = new Date(now() - i * DAY); return (t.getMonth() + 1) * 100 + t.getDate(); }));
      // 整批：近 7 天的結果，和還沒出的（pending、not collected…）
      // 同一天寫在一起、同類檢驗併一行（使用者 2026-12-14）；藥敏接在那一行底下
      const pathogenText = () => {
        const list = pall.filter((e) => recentDays.has(e.day) || e.open || OPEN_RES.test(String(e.res)));
        return window.PNLedger.pathoLines(window.PNLedger.pathoGroups(list), { after: (e) => sensOf(e.no) }).join('\n');
      };
      // 單一培養列的插入：帳本裡包含這個檢體單號的那一行（例如同一天的 B/C 整行）；對不到才用單檢體的寫法
      const rowNote = (c) => { const no = (c.e && c.e.no) || c.no; const e = no && pall.find((x) => String(x.no || '').split(',').includes(no) && /\/C\b/.test(x.label)); return e ? pLine(e) : cxNote(c); };
      let h = secOpen('cx', '培養與藥敏', `<span class="tag pending">${pending.length} 份未發</span><span class="tag grown">${grown.length} 份有長</span><span class="sp"></span>${C.length || ptests.length ? insBtn(pathogenText, '[Pathogen] 近 7 天的結果與還沒出的（和補進 [Pathogen] 同一個格式）', 'Pathogen') : ''}`);
      h += stateNote('labs', '培養報告') + stateNote('pending', '未發送檢驗進度');
      if (live.length && ISO.length) {
        h += '<div class="cover">';
        for (const a of live) {
          const chips = ISO.slice(0, 4).map((iso) => { const hit = sirFor(a, iso); return hit ? `<span class="tag ${hit.sir === 'S' ? 'new' : hit.sir === 'R' ? 'stop' : 'edit'}">${esc(iso.org)} ${esc(hit.sir || '?')}</span>` : `<span class="tag" title="這株菌的藥敏沒有測這支藥">${esc(iso.org)} 未測</span>`; }).join('');
          h += `<div><b>${esc(a.name)}</b><span class="tag day">D${dayNo(a.start)}</span>${chips}</div>`;
        }
        h += '</div>';
      }
      if (C.length) {
        const byDay = new Map();
        C.forEach((c) => { const k = dayStart(c.t); if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(c); });
        h += '<table class="days"><colgroup><col style="width:58px"><col><col style="width:28px"><col style="width:28px"><col style="width:30px"></colgroup><thead><tr><th>送檢日</th><th>檢體</th><th title="有長">長</th><th title="還在等報告">等</th><th title="沒長">無</th></tr></thead><tbody>';
        [...byDay.entries()].slice(0, 12).forEach(([ms, list]) => {
          const cnt = (f) => list.filter(f).length;
          const g = cnt((c) => c.status === 'grown'), p = cnt((c) => c.status === 'pending'), n = cnt((c) => c.status === 'ng');
          const kinds = new Map(); list.forEach((c) => kinds.set(c.short, (kinds.get(c.short) || 0) + 1));
          const target = (list.find((c) => c.status === 'grown') || list[0]).id;
          const text = [...kinds].map(([k, v]) => k + (v > 1 ? ' ×' + v : '')).join('、');
          h += `<tr class="${g ? 'g1' : ''}"><td><button class="daybtn" type="button" data-focus="cx-${target}">${md(ms)}</button></td><td title="${esc(text)}">${esc(text)}</td><td>${g ? `<span class="n-g">${g}</span>` : '<span class="nil">–</span>'}</td><td>${p ? `<span class="n-p">${p}</span>` : '<span class="nil">–</span>'}</td><td>${n || '<span class="nil">–</span>'}</td></tr>`;
        });
        h += '</tbody></table>';
      }
      const cxRow = (c) => {
        const dd = dayNo(c.t) - 1;
        let tag, mid;
        if (c.status === 'grown') {
          tag = '<span class="tag grown">有長</span>';
          mid = `${label(c)} <span class="org">${esc(c.e.orgs.map((o) => orgAbbr(o.name) + (o.mark ? ' (' + o.mark + ')' : '')).join('、'))}</span>${c.e.prelim || c.pend.length ? ' <span class="tag pending">初步</span>' : ''}`;
        } else if (c.status === 'pending') {
          tag = `<span class="tag pending" title="送出 ${dd} 天還沒有最終報告">D+${dd}</span>`;
          mid = `${label(c)} <span class="dose">${esc([...new Set(c.pend)].join('、'))}</span>`;
        } else {
          tag = '<span class="tag">沒長</span>';
          mid = `${label(c)} <span class="dose">${esc((c.e.neg[0] || c.e.stain[0] || '').slice(0, 60))}</span>`;
        }
        const stain = c.e && c.e.stain.length ? `<span class="dose stain">染色 ${esc(c.e.stain.join('、'))}</span>` : '';
        const isNew = c.e && fin(c.e.reported) && c.e.reported > B ? '<i class="dot-new" title="上一篇之後才發的報告"></i>' : '';
        return `<li class="row" id="cx-${c.id}">${tag}<span class="main" title="${esc(c.spec)}">${mid}${isNew}${stain}</span><span class="sub">${md(c.t)} ${hm(c.t)}</span>${insBtn(() => rowNote(c), `${md(c.t)} ${c.short}`)}</li>`;
      };
      if (pending.length) h += `<div class="sub-h">未發報告<span>${pending.length} 份</span></div><ul>${pending.map(cxRow).join('')}</ul>`;
      if (grown.length) h += `<div class="sub-h">有長<span>${grown.length} 份</span></div><ul>${grown.map(cxRow).join('')}</ul>`;
      if (quiet.length) h += `<div class="sub-h">沒長<span>${quiet.length} 份</span><span class="sp" style="flex:1"></span><button class="linkbtn" type="button" id="btnQuiet" aria-expanded="${ui.quiet}">${ui.quiet ? '收合' : '顯示'}</button></div><ul id="quietList" ${ui.quiet ? '' : 'hidden'}>${quiet.map(cxRow).join('')}</ul>`;
      // TB PCR、Chlamydiae Antigen 這類病原檢驗列在下面的「病原檢驗」，不重複列在這裡
      // （只在下面真的有那一項時才拿掉，醫囑查不到的照舊列在這裡）
      const pk = (n) => (window.PNLab && window.PNLab.pathoKey ? window.PNLab.pathoKey(n) : '');
      const isPatho = (n) => { const k = pk(n); return !!k && ptests.some((e) => pk(e.label) === k); };
      const others = (M.pending || []).map((p) => ({ p, items: p.items.filter((x) => !CX_ITEM.test(x.name) && !isPatho(x.name)) })).filter((x) => x.items.length);
      if (others.length) h += `<div class="sub-h">其他未發檢驗<span>${others.length} 份檢體</span></div><ul>${others.map(({ p, items }) => `<li class="row"><span class="tag pending">未發</span><span class="main">${esc(items.map((x) => x.name).join('、'))} <span class="dose">${esc(p.spec)}</span></span><span class="sub">${fin(p.t) ? md(p.t) + ' ' + hm(p.t) : ''}</span>${insBtn(`${items.map((x) => x.name).join(', ')}: pending`, items[0].name)}</li>`).join('')}</ul>`;
      // 病原檢驗：Multiplex PCR、流感與新冠快篩、抹片染色。不是培養，但寫 note 時同樣放 [Pathogen]
      if (ptests.length) {
        h += `<div class="sub-h">病原檢驗<span>PCR、快篩、染色 · ${ptests.length} 筆</span></div><ul>`;
        h += ptests.slice().reverse().map((e) => {
          const pend = /^pending$/i.test(e.res), pos = !pend && e.res !== '-' && !/negative|^neg\b|not detected/i.test(e.res);
          return `<li class="row"><span class="tag ${pend ? 'pending' : pos ? 'grown' : ''}">${pend ? '未發' : pos ? '陽性' : '陰性'}</span><span class="main">${esc(e.label)} <span class="${pos ? 'org' : 'dose'}">${esc(pend || e.res === '-' ? '' : e.res)}</span></span><span class="sub">${esc(e.md)}</span>${insBtn(`<${e.md}> ${e.label}: ${e.res}`, `${e.label} ${e.md}`)}</li>`;
        }).join('');
        h += '</ul>';
      }
      if (!C.length && !others.length && !ptests.length && !M.loading.has('labs') && !M.err.labs) h += '<p class="note">近 14 天沒有培養或未發的檢驗。</p>';
      if (ISO.length) {
        const cols = ISO.slice(0, 4);
        const drugs = [];
        cols.forEach((iso) => iso.list.forEach((x) => { if (!drugs.includes(x.drug)) drugs.push(x.drug); }));
        const usingKeys = new Set(live.flatMap((a) => [drugKey(a.generic), drugKey(a.name)]));
        const usedKeys = new Set((M.abx || []).flatMap((a) => [drugKey(a.generic), drugKey(a.name)]));
        h += `<div class="sub-h">藥敏對照<span>底色是使用中的抗生素${ISO.length > 4 ? ` · 只列最近 4 種菌株型態（共 ${ISO.length}）` : ''}</span></div>`;
        h += `<table class="abg"><colgroup><col>${cols.map(() => '<col style="width:76px">').join('')}</colgroup><thead><tr><th>抗生素</th>${cols.map((i) => `<th>${esc(i.org)}<small>${esc([...new Set(i.from.map((f) => f.short + ' ' + md(f.t)))].slice(0, 3).join('、'))}${i.from.length > 3 ? ' 等' : ''}</small></th>`).join('')}</tr></thead><tbody>`;
        drugs.forEach((d) => {
          const k = drugKey(d), on = usingKeys.has(k), was = !on && usedKeys.has(k);
          const cell = (iso) => { const x = iso.list.find((y) => y.drug === d); return x ? `<span class="mic">${esc(x.mic)}</span><span class="sir ${esc(x.sir)}">${esc(x.sir || '–')}</span>` : '<span class="nil">–</span>'; };
          h += `<tr class="${on ? 'using' : ''}"><td title="${esc(d)}">${esc(d)}${on ? ' <span class="tag day">使用中</span>' : was ? ' <span class="tag">用過</span>' : ''}</td>${cols.map((i) => `<td>${cell(i)}</td>`).join('')}</tr>`;
        });
        h += '</tbody></table>';
      }
      h += secClose;

      const pacs = (M.pacs || []).slice(0, 10);
      h += `${secOpen('pacs', '影像報告', `<span class="meta">${pacs.filter((p) => p.ms >= dayStart(B)).length} 份新的 · 點一列看全文</span>`)}${stateNote('pacs', '影像報告')}`;
      h += pacs.map((r, i) => `<div class="rep"><div class="row"><span class="tag ${r.ms >= dayStart(B) ? 'rep' : ''}">${imgKind(r.title)}</span><button class="toggle" type="button" aria-expanded="false" data-rep="${i}"><span class="sub">${md(r.ms)}</span><span class="imp" title="${esc(r.title)}">${esc(r.imp.slice(0, 140) || r.title)}</span></button>${insBtn(`<${md(r.ms)}> ${r.title}: ${r.imp.slice(0, 600)}`, `${imgKind(r.title)} ${md(r.ms)}`)}</div><div class="full" hidden><b>${esc(r.title)}</b>\n${esc(r.body)}</div></div>`).join('');
      h += secClose;

      const nur = (M.nursing || []).filter((n) => n.ms > B).slice(0, 40);
      h += `${secOpen('nursing', '護理紀錄', `<span class="meta">上一篇之後 ${nur.length} 筆</span>`, 'nurse')}${stateNote('nursing', '護理紀錄')}<ul>`;
      h += nur.map((n) => `<li class="row"><span class="sub">${md(n.ms)} ${hm(n.ms)}</span><span class="main">${esc(n.text)}</span></li>`).join('');
      h += '</ul>' + secClose;

      const ho = M.handoff == null ? '' : String(M.handoff).trim();
      const hoLines = ho ? ho.split('\n').filter((l) => l.trim()).length : 0;
      h += secOpen('handoff', '護理交班', `<span class="meta">${M.loading.has('handoff') ? '載入中' : ho ? hoLines + ' 行' : '空白'}</span>`);
      h += stateNote('handoff', '護理交班') + (ho ? `<pre class="handoff">${esc(ho)}</pre>` : (M.loading.has('handoff') || M.err.handoff ? '' : '<p class="note">交班筆記是空白的。</p>'));
      h += secClose;
      $('#col3').innerHTML = h;
    }

    /* ---------- 隔離：從醫囑清單找「…隔離-XXX」。新增算開始；刪除，或另開一筆「取消「…隔離…」」算解除 ---------- */
    function isolations() {
      const items = ((M.orders && M.orders.items) || []).slice().sort((a, b) => a.ms - b.ms);
      const on = new Map();
      const key = (s) => s.replace(/\s+/g, '');
      for (const o of items) {
        // 醫囑名稱後面常接「( Frequency:ASORDER細項:解除條件…」，括號裡可能有空白，括號起整段切掉
        const nm = String(o.name || '').replace(/\s*[(（]\s*(?:Frequency|細項|解除條件)[\s\S]*$/, '').replace(/\s+(?:Frequency|細項)\s*[:：][\s\S]*$/, '').replace(/\s*特殊醫囑[\s\S]*$/, '').trim();
        // 只看括號前的醫囑本名，而且本名要以「隔離」或「隔離-XXX」結尾。
        // 檢查類醫囑（例如心臟超音波）常在名稱或括號註記裡寫「隔離病人」「隔離床邊」，不是隔離醫囑
        const head = nm.split(/[(（]/)[0].replace(/[,，、\s]+$/, '');
        if (!/隔離(?:\s*[-－–][^「『"」』]+)?[」』"]?$/.test(head) || /超音波|檢查|攝影|X光|會診|床邊/.test(head) || /\b(?:CT|MRI)\b/.test(head) || /echo|sono|portable/i.test(head)) continue;
        const cancel = nm.match(/^(?:取消|解除)\s*[「『"]?(.*?隔離[^」』"]*)[」』"]?$/);
        if (cancel) { on.delete(key(cancel[1])); continue; }
        if (/刪除/.test(o.act)) { on.delete(key(nm)); continue; }
        const m = nm.match(/隔離\s*[-－–]\s*(.+)$/);
        // 「空氣隔離-TB」→ TB；沒有後綴的「庫賈氏症隔離」「防蚊隔離」「飛沫隔離」→ 隔離兩字前面那一段
        const label = (m ? m[1] : nm.replace(/隔離.*$/, '')).split(/[(（]/)[0].replace(/[,，、\s]+$/, '').trim() || nm;
        on.set(key(nm), { label, full: nm, since: o.ms });
      }
      return [...on.values()];
    }

    /* ---------- 工具列 ---------- */
    function renderBar() {
      $('#barBed').textContent = M.P.bed || '';
      $('#barWho').textContent = [M.P.sex, M.P.age, M.P.chart].filter(Boolean).join(' · ');
      const iso = isolations(), isoEl = $('#barIso');
      isoEl.hidden = !iso.length;
      isoEl.innerHTML = iso.length ? '<span>隔離</span>' + iso.map((i) => `<b title="${esc(i.full)}（${md(i.since)} 開立）">${esc(i.label)}</b>`).join('') : '';
      isoEl.title = iso.length ? '依醫囑清單裡的隔離醫囑判斷：' + iso.map((i) => i.full).join('、') : '';
      const sel = $('#baseSel');
      const notes = M.notes || [];
      sel.innerHTML = notes.length ? notes.map((n) => `<option value="${n.ms}" ${n.ms === M.base ? 'selected' : ''}>${md(n.ms)} ${hm(n.ms)} ${esc(n.title.slice(0, 16))}</option>`).join('') + `<option value="${now() - DAY}" ${notes.some((n) => n.ms === M.base) ? '' : 'selected'}>近 24 小時</option>` : '<option>近 24 小時</option>';
    }
    let pend = 0;
    function render() {
      cancelAnimationFrame(pend);
      pend = requestAnimationFrame(() => {
        INS.length = 0;
        // 一區出錯不要拖累其他區
        for (const [name, fn] of [['工具列', renderBar], ['時間軸', drawTimeline], ['第一欄', renderCol1], ['Lab', renderCol2], ['第三欄', renderCol3]]) {
          try { fn(); } catch (e) { console.error('[pn-workspace]', name, e); say(`${name}顯示出錯：${(e && e.message) || e}`, 'warn'); }
        }
      });
    }
    function focusRow(id) {
      const el = root.getElementById(id);
      if (!el) return;
      const hidden = el.closest('[hidden]');
      if (hidden) { ui.quiet = true; hidden.hidden = false; const b = $('#btnQuiet'); if (b) b.textContent = '收合'; }
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.classList.remove('flash-row'); void el.offsetWidth; el.classList.add('flash-row');
    }

    /* ---------- 事件 ---------- */
    const dock = $('#dock');
    // 按插入鈕時不要把焦點從 HIS 的文字框搶走，游標才留在原位
    dock.addEventListener('mousedown', (e) => { if (e.target.closest('.ib, #btnLabMerge, #btnTubeMerge, #btnFill, .ctx button')) e.preventDefault(); });
    dock.addEventListener('click', (e) => {
      const t = e.target;
      const b = t.closest('[data-ins]');
      if (b) { const it = INS[+b.dataset.ins]; if (it) hooks.insert(typeof it.text === 'function' ? it.text() : it.text, it.label); return; }
      if (t.closest('#btnLabMerge')) { hooks.labMerge(); return; }
      if (t.closest('#btnTubeMerge')) { hooks.tubeMerge(); return; }
      if (t.closest('#btnFill')) { hooks.fillAll(); return; }
      const cb = t.closest('[data-ctx]');
      if (cb) { const it = CTX[+cb.dataset.ctx]; if (it) { if (it.act) it.act(); else hooks.insert(typeof it.text === 'function' ? it.text() : it.text, it.label); } return; }
      if (t.closest('#btnFit')) { hooks.toggleFit(); return; }
      if (t.closest('#btnTray')) { hooks.tray(); return; }
      const fo = t.closest('[data-focus]'); if (fo) { focusRow(fo.dataset.focus); return; }
      const rg = t.closest('[data-range]');
      if (rg) {
        const custom = rg.dataset.range === 'custom';
        $$('[data-range]').forEach((x) => x.setAttribute('aria-pressed', String(x === rg)));
        $('#rangeBox').hidden = !custom;
        if (custom) { applyRangeDays(); $('#rangeDays').focus(); $('#rangeDays').select(); } else { ui.range = +rg.dataset.range; drawTimeline(); }
        return;
      }
      if (t.closest('#btnUnpin')) { ui.pin = null; drawTimeline(); return; }
      if (t.closest('#btnPickReset')) { ui.labPick = null; renderCol2(); return; }
      if (t.closest('#btnAbxOld')) { ui.abxOld = !ui.abxOld; renderCol1(); return; }
      const lp = t.closest('[data-labpage]');
      if (lp) { ui.labPage = Math.max(0, ui.labPage + (+lp.dataset.labpage)); renderCol2(); return; }
      if (t.closest('#btnCompact')) { ui.compact = !ui.compact; $('#btnCompact').setAttribute('aria-pressed', String(ui.compact)); drawTimeline(); return; }
      if (t.closest('#btnVs')) { ui.vsFold = !ui.vsFold; pset('vsFold', ui.vsFold); syncBar(); drawTimeline(); return; }
      if (t.closest('#btnScale')) { ui.scale = zoomOn() ? 'fixed' : 'zoom'; pset('tlScale', ui.scale); syncBar(); drawTimeline(); return; }
      const fb = t.closest('[data-fold]');
      if (fb) {
        const key = fb.dataset.fold; fold[key] = !fold[key]; pset('fold', fold);
        fb.closest('.sec').classList.toggle('folded', fold[key]); fb.setAttribute('aria-expanded', String(!fold[key]));
        return;
      }
      if (t.closest('#btnAbn')) { ui.abn = !ui.abn; renderCol2(); return; }
      if (t.closest('#btnQuiet')) { ui.quiet = !ui.quiet; renderCol3(); return; }
      if (t.closest('#btnInDetail')) { ui.inDetail = !ui.inDetail; renderCol1(); return; }
      if (t.closest('#btnReload')) { hooks.reload(); return; }
      if (t.closest('#btnHide')) { hooks.hide(true); return; }
      if (t.closest('#btnList')) { hooks.toggleList(); return; }
      const k = t.closest('.lab .k');
      if (k) {
        const tr = k.closest('tr');
        if (k.dataset.flat) { say('這個項目只有一筆數值，畫不出趨勢'); return; }
        const open = tr.classList.toggle('open');
        k.setAttribute('aria-expanded', String(open));
        if (open) tr.insertAdjacentHTML('afterend', trendRow(LM.groups[+tr.dataset.g].rows[+tr.dataset.r]));
        else if (tr.nextElementSibling && tr.nextElementSibling.classList.contains('trend')) tr.nextElementSibling.remove();
        return;
      }
      const rep = t.closest('.rep button.toggle');
      if (rep) { const full = rep.closest('.rep').querySelector('.full'); full.hidden = !full.hidden; rep.setAttribute('aria-expanded', String(!full.hidden)); rep.querySelector('.imp').style.whiteSpace = full.hidden ? '' : 'normal'; }
    });
    function applyRangeDays() {
      const el = $('#rangeDays');
      const d = Math.max(1, Math.min(60, Math.round(+el.value || 14)));
      el.value = d; ui.range = d * 24;
      if (hooks.needVitals) hooks.needVitals(d);
      drawTimeline();
    }
    dock.addEventListener('change', (e) => {
      if (e.target.id === 'rangeDays') { applyRangeDays(); return; }
      if (e.target.id === 'labDays') {
        const d = Math.max(1, Math.min(120, Math.round(+e.target.value || 14)));
        ui.labDays = d; ui.labPage = 0;
        if (hooks.needLabs) hooks.needLabs(d);
        renderCol2(); return;
      }
      const pick = e.target.closest && e.target.closest('[data-pick]');
      if (pick) {
        // 第一次改勾選：從預設（上一篇之後的新日期）開始改
        if (!ui.labPick) ui.labPick = new Set(LM ? LM.newIdx.map((i) => LM.cols[i].d) : []);
        if (pick.checked) ui.labPick.add(pick.dataset.pick); else ui.labPick.delete(pick.dataset.pick);
        renderCol2(); return;
      }
      const ck = e.target.closest && e.target.closest('.labck');
      if (!ck) return;
      if (ck.dataset.labg != null) {
        const g = LM.groups[+ck.dataset.labg];
        g.rows.forEach((r) => { labOv[g.name + '|' + r.k] = ck.checked; }); pset('labOn', labOv);
        renderCol2(); return;
      }
      const tr = ck.closest('tr'), g = LM.groups[+tr.dataset.g];
      setLabOn(g.name, ck.dataset.labk, ck.checked);
      renderCol2();
    });
    $('#btnCompact').setAttribute('aria-pressed', String(ui.compact));
    function syncBar() {
      $('#btnVs').setAttribute('aria-pressed', String(!ui.vsFold));
      $('#btnScale').setAttribute('aria-pressed', String(zoomOn()));
      $('#btnScale').hidden = ui.vsFold; $('#btnCompact').hidden = ui.vsFold;
    }
    syncBar();

    /* ---------- 拖曳分隔 ---------- */
    // 共用：按下後用 pointer capture 追蹤（滑鼠移到 HIS 頁面上也收得到），每個畫格最多更新一次；雙擊回到預設
    function dragger(el, { start, move, end, reset }) {
      let st = null, raf = 0, last = null;
      el.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        el.setPointerCapture(e.pointerId);
        st = start(e); el.classList.add('drag'); dock.classList.add('dragging');
      });
      el.addEventListener('pointermove', (e) => {
        if (!st) return;
        last = e;
        if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (st && last) move(st, last); });
      });
      const stop = (e) => {
        if (!st) return;
        cancelAnimationFrame(raf); raf = 0;
        move(st, e); end(st);
        st = null; el.classList.remove('drag'); dock.classList.remove('dragging');
      };
      el.addEventListener('pointerup', stop);
      el.addEventListener('pointercancel', stop);
      el.addEventListener('dblclick', () => reset());
    }
    // 工作畫面左緣：寬度（page.js 負責把 HIS 的表單讓開）
    dragger($('#splitDock'), {
      start: () => ({}),
      move: (st, e) => { st.w = window.innerWidth - e.clientX; if (hooks.setDockW) hooks.setDockW(st.w, false); },
      end: (st) => { if (hooks.setDockW && st.w) hooks.setDockW(st.w, true); },
      reset: () => { if (hooks.setDockW) hooks.setDockW(0, true); },
    });
    // 時間軸與下方三欄之間：時間軸的高度
    dragger($('#splitH'), {
      start: (e) => ({ y: e.clientY, h: ui.vsFold ? tlHeight() : $('#tl').getBoundingClientRect().height }),
      move: (st, e) => {
        if (ui.vsFold) return;
        ui.tlH = Math.max(140, Math.min(window.innerHeight - 160, st.h + e.clientY - st.y));
        drawTimeline();
      },
      end: () => { if (ui.vsFold) { ui.vsFold = false; pset('vsFold', false); syncBar(); drawTimeline(); return; } pset('tlH', ui.tlH); },
      reset: () => { ui.tlH = 0; pset('tlH', 0); drawTimeline(); },
    });
    // 三欄之間：欄寬（記成比例，視窗寬度變了也合用）
    const ref = $('#ref');
    const DEF_COLS = [0.93, 1.07, 1];
    function applyCols() {
      const c = Array.isArray(ui.cols) && ui.cols.length === 3 && ui.cols.every((v) => v > 0) ? ui.cols : DEF_COLS;
      ref.style.setProperty('--cols', `minmax(0, ${c[0]}fr) 8px minmax(0, ${c[1]}fr) 8px minmax(0, ${c[2]}fr)`);
    }
    applyCols();
    $$('.split-v').forEach((el) => dragger(el, {
      start: (e) => ({ x: e.clientX, i: +el.dataset.split, w: ['#col1', '#col2', '#col3'].map((q) => $(q).getBoundingClientRect().width) }),
      move: (st, e) => {
        const w = st.w.slice(), i = st.i, MIN = 220;
        let dx = e.clientX - st.x;
        dx = Math.max(MIN - w[i], Math.min(w[i + 1] - MIN, dx));
        w[i] += dx; w[i + 1] -= dx;
        const tot = w[0] + w[1] + w[2];
        ui.cols = w.map((v) => +(v / tot * 3).toFixed(3));
        applyCols();
      },
      end: () => { pset('cols', ui.cols); renderCol2(); },
      reset: () => { ui.cols = null; pset('cols', null); applyCols(); renderCol2(); },
    }));
    // Lab 表能放幾個抽血日看欄寬：欄寬變了（拖分隔、拖工作畫面寬度）就重畫
    let labW = 0, labTimer = 0;
    new ResizeObserver(() => {
      const w = $('#col2').clientWidth;
      if (!w || Math.abs(w - labW) < 20) return;
      labW = w; clearTimeout(labTimer); labTimer = setTimeout(() => { try { renderCol2(); } catch (e) { /* 下次 render 再畫 */ } }, 120);
    }).observe($('#col2'));
    $('#btnReopen').addEventListener('click', () => hooks.hide(false));
    $('#baseSel').addEventListener('change', (e) => hooks.setBase(+e.target.value));
    $('#col2').addEventListener('mouseover', (e) => { const c = e.target.closest('[data-day]'); highlightDay(c ? +c.dataset.day : null); });
    $('#col2').addEventListener('mouseleave', () => highlightDay(null));
    const plot = $('#tlPlot'), read = $('#tlRead');
    // 滑鼠位置對應到最近的一筆生命徵象；離太遠就不算
    const recordAt = (e) => {
      if (!geo || !(M.vitals || []).length) return null;
      const px = e.clientX - plot.getBoundingClientRect().left;
      const t = geo.t0 + ((px - geo.GUT) / (geo.W - geo.GUT)) * (geo.t1 - geo.t0);
      let best = null;
      for (const v of M.vitals) if (!best || Math.abs(v.t - t) < Math.abs(best.t - t)) best = v;
      return !best || best.t < geo.t0 || Math.abs(best.t - t) > (geo.t1 - geo.t0) * 0.06 ? null : best;
    };
    plot.addEventListener('mousemove', (e) => {
      const best = recordAt(e);
      if (!best) { read.hidden = true; return; }
      const cx = geo.x(best.t);
      const cross = $('#tlCross'); cross.setAttribute('x1', cx); cross.setAttribute('x2', cx);
      const on = (M.abx || []).filter((a) => a.start <= best.t && (a.end == null || a.end + DAY > best.t)).map((a) => `${esc(a.name)} D${dayNo(a.start, best.t)}`).join('、') || '無';
      const line = (k, v) => (v ? `<div><span class="k">${k}</span>${v}</div>` : '');
      read.innerHTML = `<b>${md(best.t)} ${hm(best.t)}</b><hr>`
        + line('體溫', best.temp != null ? `<span class="${best.temp >= 38 ? 'hot' : ''}">${best.temp.toFixed(1)} °C</span>` : '')
        + line('心跳', best.hr != null ? best.hr + ' bpm' : '') + line('血壓', best.sys != null ? `${best.sys}/${best.dia} (${mapOf(best)}) mmHg` : '')
        + line('呼吸', best.rr != null ? best.rr + ' /min' : '') + line('SpO₂', best.spo2 != null ? `<span class="${best.spo2 < 94 ? 'hot' : ''}">${best.spo2}%</span> ${esc(o2Of(best).txt)}` : '')
        + (() => { const os = o2OrdAt(best.t); return os.length ? line('O₂ 醫囑', os.map((r) => esc(r.txt)).join('、')) : ''; })()
        + (() => { const n = newsSeries(M.vitals).filter((p) => p.t <= best.t).pop(); return n ? line('NEWS2', `<span class="${newsLv(n) >= 2 ? 'hot' : ''}">${n.sc}</span>`) : ''; })()
        + `<hr><div><span class="k">抗生素</span>${on}</div>`;
      read.hidden = false;
      const rw = read.offsetWidth;
      read.style.left = (cx + 14 + rw > geo.W ? cx - rw - 14 : cx + 14) + 'px';
    });
    plot.addEventListener('mouseleave', () => { read.hidden = true; const c = $('#tlCross'); if (c) { c.setAttribute('x1', -10); c.setAttribute('x2', -10); } });
    const go = (e) => { const g = e.target.closest('.tl-cx'); if (!g) return; if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return; e.preventDefault(); focusRow('cx-' + g.dataset.cx); };
    plot.addEventListener('click', go); plot.addEventListener('keydown', go);
    // 點時間軸上的時間點：選取那一筆（再點同一筆取消）。圖例與「插入 V/S」改用那個時間的數值
    plot.addEventListener('click', (e) => {
      if (e.target.closest('.tl-cx')) return;
      const best = recordAt(e);
      if (!best) return;
      ui.pin = ui.pin === best.t ? null : best.t;
      drawTimeline();
      say(ui.pin == null ? '已取消選取，V/S 回到最後一筆' : `已選 ${md(best.t)} ${hm(best.t)}：按體溫列右邊的插入鈕，會帶入這個時間的 V/S`);
    });
    new ResizeObserver(() => drawTimeline()).observe(plot);

    const debug = () => ({ geo: geo && { W: geo.W, t0: geo.t0, t1: geo.t1 }, ui: { ...ui }, now: now(), nowType: typeof M.now, base: base(), H, DAY, lanes: lanes().map((a) => [a.start, a.end]), plotW: $('#tlPlot').clientWidth });
    // 一鍵帶入用：上一篇之後的新抽血日，整理成 note 的表格文字（不受目前翻到哪一頁影響）
    function labNewText() {
      const page = ui.labPage; ui.labPage = 0;
      let m; try { m = labModel(ui.labPick ? 120 : 8); } finally { ui.labPage = page; }
      const idx = m ? pickIdx(m) : [];
      if (!idx.length) return { text: '', days: '' };
      return { text: m.groups.map((g) => fmtGroup(g, idx, m)).filter(Boolean).join('\n'), days: idx.map((i) => m.cols[i].d).join('、') };
    }
    const vsOut = () => (curVs ? { text: curVs.text(), when: curVs.when } : { text: '', when: '' });
    // [O2]／[Resp] 一行（handoff-core.js 的 o2Line）：{ text, from, when }
    const o2Out = () => (curO2 && curO2.v ? { ...PNW_HANDOFF_CORE.o2Line(curO2.v, o2Orders()), when: curO2.when } : { text: '', from: '', when: '' });
    const tubesOut = () => { const t = M.tubes || []; return { text: t.map(tubeLine).join('\n'), n: t.length, lines: t.map((l) => ({ label: l.name.replace(/[（(].*$/, '').trim() || l.name, text: tubeLine(l), name: l.name })) }; };
    // 帶入列（游標在 [Abx]、[Med] 這類段落時）用的清單
    function abxItems() {
      const all = [...(M.abx || [])].sort((a, b) => a.start - b.start);
      const live = all.filter((a) => a.end == null), ended = all.filter((a) => a.end != null && a.end > now() - 10 * DAY);
      return {
        all: all.map(abxLineOf).join('\n'),
        items: [...live, ...ended].map((a) => ({ label: a.name + (a.end != null ? '（已停）' : ` D${dayNo(a.start)}`), text: abxLineOf(a) })),
        list: all.map((a) => ({ name: a.name, generic: a.generic || '', text: abxLineOf(a), live: a.end == null, end: a.end })),
      };
    }
    function medItems() {
      const abxList = M.abx || [];
      return ((M.meds && M.meds.today) || []).filter((m) => !(abxList.length && m.atc.some((c) => /^J0[1245]/.test(c))))
        .map((m) => ({ label: m.name, text: `${m.name} ${m.dose} ${m.route} ${m.freq}`.replace(/\s+/g, ' ').trim() }));
    }
    function ioText() {
      const days = ((M.io && M.io.days) || []).slice(-4);
      return days.map((d) => `I/O ${md(d.ms)}${d.partial ? ' (so far)' : ''}: ${Math.round(d.in)}/${Math.round(d.out)} (${d.net > 0 ? '+' : ''}${Math.round(d.net)})`).join('\n');
    }
    // 帶入列：model = { title, hint, items: [{ label, text | act, main }] }；null 就收起來
    const CTX = [];
    let ctxKey = '';
    function showCtx(model) {
      const box = $('#ctx');
      const key = model ? JSON.stringify([model.title, model.hint, (model.items || []).map((it) => [it.label, typeof it.text === 'string' ? it.text : '', !!it.main])]) : '';
      if (key === ctxKey) return;                     // 一樣的內容不要重畫（游標每動一下都會叫）
      ctxKey = key;
      CTX.length = 0;
      if (!model) { box.hidden = true; box.innerHTML = ''; return; }
      const btns = (model.items || []).map((it) => { CTX.push(it); return `<button type="button" class="${it.main ? 'main' : ''}" data-ctx="${CTX.length - 1}" title="${esc(it.tip || (it.act ? it.label : '插入到游標處：' + (typeof it.text === 'string' ? it.text : it.label)))}">${it.act ? '' : icon('insert')}${esc(it.label)}</button>`; }).join('');
      box.innerHTML = `<b>${esc(model.title)}</b>${btns}${model.hint ? `<span class="hint">${esc(model.hint)}</span>` : ''}`;
      box.hidden = false;
    }
    return { debug, render, say, showCtx, abxItems, medItems, ioText, setFit: (v) => $('#btnFit').setAttribute('aria-pressed', String(v)), setTrayN: (n) => { $('#trayN').textContent = n ? String(n) : ''; }, drawTimeline, labNewText, vsText: vsOut, o2Text: o2Out, tubesText: tubesOut, labText: () => (M.labs && M.labs.summary ? M.labs.summary.text : ''), labHidden: labOffKeys, labPicked: () => (ui.labPick ? [...ui.labPick].map(mdNum) : null), setHidden: (v) => { dock.hidden = v; $('#btnReopen').hidden = !v; }, setListPressed: (v) => $('#btnList').setAttribute('aria-pressed', String(v)) };
  }
  return { create, SHELL };
})();
