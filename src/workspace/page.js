// Progress note 工作畫面：嵌進病程頁。HIS 原生的表單元素一個都不搬動，只加 CSS 讓出右邊的空間；
// 寫進文字框的內容一律經過使用者按「插入」，存檔仍然由使用者按 HIS 原生的按鈕。
(() => {
  'use strict';
  if (!/InsertProgressNoteContent\.aspx/i.test(location.pathname)) return;
  if (window.top !== window) return;               // /pn 用隱藏 iframe 載入病程頁時不要啟動
  // 同一頁重複執行（開發時從 Console 重貼新版）：先把舊的那份收乾淨再啟動
  if (document.getElementById('pnw-host')) {
    try { if (window.__pnw && window.__pnw.destroy) window.__pnw.destroy(); } catch (e) { /* 舊版沒有 destroy */ }
    for (const id of ['pnw-host', 'pnw-page-css']) { const el = document.getElementById(id); if (el) el.remove(); }
  }
  const ED = 'NTUHWeb1_BlankNoteMainTab_txbBlankContnt';
  const HIS = PNW_HIS;
  const P = HIS.context();
  if (!P.SESSION || !P.acct || !P.chart) { console.warn('[pn-workspace] 讀不到病人識別，沒有啟動'); return; }
  const fin = Number.isFinite, DAY = 86400000;
  const pref = (k, d) => { try { const v = localStorage.getItem('pnw.' + k); return v == null ? d : v; } catch (e) { return d; } };
  const setPref = (k, v) => { try { localStorage.setItem('pnw.' + k, v); } catch (e) { /* 只是記不住 */ } };

  const PAGE_CSS = `
html.pnw-on { overflow-x: hidden; }
html.pnw-on body { margin-right: var(--pnw-w) !important; }
html.pnw-on #datacontent, html.pnw-on #datatitle { display: none !important; }
html.pnw-on.pnw-nolist #recordcontent, html.pnw-on.pnw-nolist #recordtitle { display: none !important; }
html.pnw-on #edittitle { width: auto !important; }
html.pnw-on #recordtitle, html.pnw-on #recordcontent { width: 190px !important; }
/* 這兩張表改成固定版面：裡面有寫死寬度的元素時，表格不再被撐得比可用寬度還寬（文字框右緣才不會伸到工作畫面底下） */
html.pnw-on #UpperBannerInfoTable, html.pnw-on #tblProgressNote { table-layout: fixed !important; }
html.pnw-on #editcontent { overflow: hidden; }
html.pnw-on #Table1, html.pnw-on #Table1 *, html.pnw-on #edittitle, html.pnw-on #edittitle * { white-space: normal !important; }
/* 使用者其他腳本的浮動鈕原本貼在視窗右緣，會被工作畫面蓋住：往左讓開 */
html.pnw-on #__bp_floating_shell__ { right: calc(var(--pnw-w) + 16px) !important; left: auto !important; }
html.pnw-on #ntuh-filler-fab { right: calc(var(--pnw-w) + 24px) !important; left: auto !important; }
html.pnw-on #UpperBannerInfoTable, html.pnw-on #NTUHWeb1, html.pnw-on #maskarea, html.pnw-on #tblProgressNote,
html.pnw-on #tblNoteMainTab, html.pnw-on #Table1, html.pnw-on #tblMenuList { width: 100% !important; min-width: 0 !important; }
html.pnw-on #editcontent { width: auto !important; }
html.pnw-on #NTUHWeb1_PnlBlankNote, html.pnw-on #NTUHWeb1_PnlBlankNote > div, html.pnw-on #NTUHWeb1_PnlBlankNote > div > table,
html.pnw-on #BlankContentArea { width: 100% !important; box-sizing: border-box !important; }
html.pnw-on #${ED}, html.pnw-on #NTUHWeb1_BlankNoteMainTab_txbBlankTitle { width: 100% !important; box-sizing: border-box !important; }
html.pnw-on #${ED} { height: calc(100vh - 150px) !important; min-height: 420px !important; }
/* 欄位展開：空的 Brief Summary of yesterday 收成一行，點進去（或有內容）才回到原本的高度 */
html.pnw-on textarea.pnw-fold:not(:focus) { height: 26px !important; min-height: 0 !important; overflow: hidden !important; resize: none !important; }
`;
  const style = document.createElement('style');
  style.id = 'pnw-page-css'; style.textContent = PAGE_CSS;
  document.head.appendChild(style);

  const host = document.createElement('div');
  host.id = 'pnw-host';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${PNW_CSS}</style>${PNW_VIEW.SHELL}`;
  document.documentElement.appendChild(host);       // 放在 <form> 外面，postback 不會帶到

  const M = { now: (+new Date()), base: NaN, P, notes: [], vitals: [], weights: [], vsx: null, io: null, abx: [], meds: null, diet: [], orders: null, labs: null, micro: [], pending: [], pacs: [], nursing: [], handoff: null, tubes: [], err: {}, loading: new Set() };
  // 檢驗帳本（報告頁×未發送檢驗進度×醫囑，以檢體單號對帳）。未發送頁或醫囑沒載入時給 null，帳本就不判斷 pending／not collected
  M.ledger = () => {
    const ok = (k) => !M.loading.has(k) && !M.err[k];
    return HIS.ledger(M.labs, ok('pending') ? M.pending : null, ok('orders') && M.orders ? M.orders.rows : null, (+new Date()), HIS.tsOf(P.adm ? P.adm + ' 00:00' : ''));
  };
  let listMode = 'show';                          // 左邊 note 清單預設一直顯示，要收起由使用者按「清單」
  let hidden = pref('hidden', '0') === '1';

  /* ---------- 版面 ---------- */
  // 工作畫面的寬度：拖左緣可以改（記在這台電腦），沒拖過就是「視窗寬 − 700」限制在 700–1240
  const dockW = () => {
    const want = +pref('dockW', '0');
    if (want > 0) return Math.round(Math.max(480, Math.min(window.innerWidth - 320, want)));
    return Math.max(700, Math.min(1240, window.innerWidth - 700));
  };
  function layout() {
    const w = dockW();
    host.style.setProperty('--dock-w', w + 'px');
    document.documentElement.style.setProperty('--pnw-w', hidden ? '0px' : w + 'px');
    root.getElementById('dock').classList.toggle('narrow', w < 1080);
    document.documentElement.classList.toggle('pnw-on', !hidden);
    const noList = listMode === 'hide';
    document.documentElement.classList.toggle('pnw-nolist', noList);
    view.setListPressed(!noList);
    view.setHidden(hidden);
  }
  let fitTimer = 0;
  const onResize = () => { layout(); clearTimeout(fitTimer); fitTimer = setTimeout(() => fitAll(), 150); };
  window.addEventListener('resize', onResize);

  /* ---------- 原生文字框 ---------- */
  // Free note 只有一個文字框；HIS 的 Progress／Weekly／On-service／Off-service 是好幾個欄位
  // （Subjective、Objective、Brief Summary、PAP 的 Assessment／Plan…）。插入進「使用者最後點過的那個欄位」；還沒點過就照內容給預設欄位。
  // picked：使用者自己點過（或打過字）的欄位；pos：每個欄位上次的游標位置。腳本自己寫入時不算「使用者點過」。
  let picked = null, typing = false;
  const pos = new WeakMap();
  const shown = (el) => !!(el && el.isConnected && el.offsetParent);
  const isField = (t) => !!t && t.nodeType === 1 && t.tagName === 'TEXTAREA' && !host.contains(t) && t.id !== 'pnwdiag' && t.id !== 'pnwclip' && !/Title$/.test(t.id);
  function fields() {
    const box = document.getElementById('editcontent') || document.body;
    return [...box.querySelectorAll('textarea')].filter((t) => isField(t) && shown(t));
  }
  const saveCaret = (e) => {
    const t = e.target; if (!isField(t)) return;
    pos.set(t, { s: t.selectionStart, e: t.selectionEnd }); if (!typing) picked = t;
    if (e.type === 'input' || e.type === 'focusin') fitOne(t);
    if (e.type === 'focusin' || (e.type === 'focusout' && FOLD.test(t.id))) fitOne(t);
    if (e.type === 'input' || e.type === 'focusout') captureEvent(t);
    clearTimeout(ctxTimer); ctxTimer = setTimeout(updateCtx, 120);
  };
  let ctxTimer = 0;
  const CARET_EVENTS = ['focusin', 'focusout', 'keyup', 'mouseup', 'select', 'input'];
  CARET_EVENTS.forEach((ev) => document.addEventListener(ev, saveCaret, true));
  /** 欄位名稱：往上找最近的標題列（同一欄的那一格），找不到就回空字串 */
  // HIS 結構化 note 的欄位 id（2026-11-15 從病程頁隱藏的面板讀到的）
  const FIELD_IDS = [
    [/txbSubject$/, 'Subjective'], [/txbObject$/, 'Objective'], [/BSIBundle$/, 'Assessment of Catheterization'],
    [/BrifSummaryOfYesterday$/, 'Brief Summary of yesterday'], [/txbBriefSummary$/, 'Brief Summary'], [/PurposeOfAdmission$/, 'Purpose of Admission'],
    [/txbDiagnosisAndHistory$/, 'Diagnosis And History'], [/txbDiagnosis$/, 'Diagnosis'], [/PhysicalExamAndAssessment$/, 'On-Service PE and Assessment'], [/CurrentMedication$/, 'Current Medication'], [/VSComment$/, 'VS Comment'],
    [/txbProblem(\d+)$/, 'PAP $1 的診斷'], [/txbAssessment(\d+)$/, 'PAP $1 的 Assessment'], [/txbPlan(\d+)$/, 'PAP $1 的 Plan'],
  ];
  function fieldName(ta) {
    if (ta.id === ED) return '';
    for (const [re, name] of FIELD_IDS) { const m = ta.id.match(re); if (m) return name.replace('$1', m[1] || ''); }
    let el = ta, cellAt = -1;
    for (let up = 0; up < 6 && el && el.id !== 'editcontent' && el !== document.body; up++) {
      if (el.tagName === 'TD' || el.tagName === 'TH') cellAt = el.cellIndex;
      let p = el.previousElementSibling;
      for (let k = 0; k < 3 && p; k++, p = p.previousElementSibling) {
        if (p.querySelector && p.querySelector('textarea')) break;
        let src = p;
        if (p.tagName === 'TR' && p.cells.length > 1 && cellAt >= 0 && p.cells[cellAt]) src = p.cells[cellAt];
        const t = (src.textContent || '').replace(/\s+/g, ' ').replace(/新增PAP|適症副作用及療效/g, '').trim();
        if (t && t.length <= 44) return t;
      }
      el = el.parentElement;
    }
    return '';
  }
  // 還沒點過任何欄位時的預設去處：V/S 進 Objective（On-service 進 PE and Assessment），其餘進目前這個 PAP 的 Assessment
  function defaultField(all, label) {
    const by = (re) => all.find((t) => re.test(t.id) && !t.readOnly && !t.disabled);
    if (/^\[V\/S\]/.test(label || '')) return by(/txbObject$/) || by(/PhysicalExamAndAssessment$/) || null;
    return by(/txbAssessment\d+$/) || null;
  }
  function editor(label) {
    const all = fields();
    if (!all.length) { view.say('還沒有開啟 note：先在左邊清單選一篇，或按 HIS 的新增按鈕', 'warn'); return null; }
    let ta = shown(picked) ? picked : null;
    if (!ta) ta = all.find((t) => t.id === ED) || (all.length === 1 ? all[0] : null) || defaultField(all, label);
    if (!ta) { view.say('這篇 note 有好幾個欄位：先在要插入的欄位裡點一下，再按插入', 'warn'); return null; }
    if (ta.readOnly || ta.disabled) { view.say('這個欄位目前不能編輯', 'warn'); return null; }
    return ta;
  }
  const where = (ta) => { const n = fieldName(ta); return n ? `到「${n}」` : ''; };

  /* ---------- 欄位展開：PAP 的診斷、Assessment、Plan 依內容拉高（不用在小格子裡捲）；空的 Brief Summary of yesterday 收成一行 ---------- */
  // 只改文字框的高度，不搬動任何表單元素；「展開」鈕關掉就回到 HIS 原本的高度
  const GROW = /(?:txbProblem|txbAssessment|txbPlan)\d+$/;
  const FOLD = /BrifSummaryOfYesterday$/;
  let fitOn = pref('fit', '1') === '1';
  function fitOne(t) {
    if (!t || t.tagName !== 'TEXTAREA') return;
    if (FOLD.test(t.id)) { t.classList.toggle('pnw-fold', fitOn && !hidden && !t.value.trim()); return; }
    if (!GROW.test(t.id) || !shown(t)) return;
    if (!t.dataset.pnwH) { t.dataset.pnwH = String(t.offsetHeight); t.dataset.pnwS = t.style.height; t.dataset.pnwB = t.style.boxSizing; }
    if (!fitOn || hidden) { t.style.height = t.dataset.pnwS || ''; t.style.boxSizing = t.dataset.pnwB || ''; return; }
    const h0 = +t.dataset.pnwH, x = window.scrollX, y = window.scrollY;
    t.style.boxSizing = 'border-box';
    t.style.height = h0 + 'px';                        // 先回到原本高度再量，內容變少時才縮得回來
    const want = Math.max(h0, t.scrollHeight + (t.offsetHeight - t.clientHeight) + 2);
    if (want !== h0) t.style.height = want + 'px';
    if (window.scrollX !== x || window.scrollY !== y) window.scrollTo(x, y);
  }
  function fitAll() {
    const box = document.getElementById('editcontent') || document.body;
    for (const t of box.querySelectorAll('textarea')) if (GROW.test(t.id) || FOLD.test(t.id)) fitOne(t);
  }
  function toggleFit() {
    fitOn = !fitOn; setPref('fit', fitOn ? '1' : '0'); view.setFit(fitOn); fitAll();
    view.say(fitOn ? '已展開：PAP 的診斷、Assessment、Plan 依內容拉高；空的 Brief Summary of yesterday 收成一行' : '已回到 HIS 原本的欄位高度', 'done');
  }
  // 用 execCommand 寫入，Ctrl+Z 才復原得回來，HIS 自己掛的 input 事件也收得到
  function typeInto(ta, s, e, text) {
    // 試跑（__pnw.dryRun）用的假欄位：直接改字，不碰頁面上的任何欄位
    if (ta.__dry) { ta.value = ta.value.slice(0, s) + text + ta.value.slice(e); return; }
    typing = true;
    try {
      ta.focus();
      ta.setSelectionRange(s, e);
      if (!document.execCommand('insertText', false, text)) { ta.setRangeText(text, s, e, 'end'); ta.dispatchEvent(new Event('input', { bubbles: true })); }
    } finally { typing = false; }
    pos.set(ta, { s: ta.selectionStart, e: ta.selectionEnd });
  }
  function insert(text, label) {
    if (!text) { view.say('這一列沒有可以插入的內容', 'warn'); return; }
    const ta = editor(label); if (!ta) return;
    const at = pos.get(ta) || { s: ta.value.length, e: ta.value.length };
    const v = ta.value;
    let t = String(text);
    const before = v.slice(0, at.s), after = v.slice(at.e);
    if (before && !before.endsWith('\n')) t = '\n' + t;
    if (after && !after.startsWith('\n')) t += '\n';
    typeInto(ta, at.s, at.e, t);
    view.say(`已插入${where(ta)}：${label}（Ctrl+Z 可復原；還沒存檔）`, 'done');
  }

  /** 把 note 裡 [Lab] 最後日期之後的新結果補進去：同名表格接在下面，沒有的表格新增在 [Lab] 段尾 */
  const hasLab = (t) => /^\s*\[Lab\]/im.test(t.value) && !t.readOnly && !t.disabled;
  function labMerge() {
    // 有 [Lab] 段的欄位優先（結構化 note 通常寫在 Assessment 裡）；都沒有就退回游標所在的欄位
    const focused = shown(picked) ? picked : null;
    const ta = (focused && hasLab(focused) ? focused : fields().find(hasLab)) || editor('[Lab]');
    if (!ta) return;
    const r = labMergeInto(ta);
    if (r.insert) { insert(r.insert, '新的 Lab（找不到 [Lab] 段，改插在游標處）'); return; }
    // 培養與病原檢驗跟著 Lab 一起補，但寫在 [Pathogen] 段
    const pa = datedMergeInto(ta, pathogenEntries(), PATHOGEN, ta.id !== ED);
    const parts = [r.done.length ? '[Lab]：' + r.done.join('、') : '', pa.added || pa.updated || pa.moved ? '[Pathogen]：' + datedMsg(pa, '結果') : ''].filter(Boolean);
    if (!parts.length) { view.say(r.why, 'warn'); return; }
    view.say(`已補進${fieldName(ta) ? `「${fieldName(ta)}」` : ''} ${parts.join('；')}（Ctrl+Z 可復原；還沒存檔）`, 'done');
  }
  /** Lab 表格一列開頭的日期（與時間）。跨年：月份比現在大超過 6 個月就當作去年 */
  function rowKey(line) {
    const m = String(line).trim().match(/^(\d{1,2})\/(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?(?!\d)/);
    if (!m) return null;
    const now = new Date(), mon = +m[1];
    const y = now.getFullYear() - (mon - (now.getMonth() + 1) > 6 ? 1 : 0);
    const hm = m[3] != null ? +m[3] * 60 + +m[4] : null;
    const day = new Date(y, mon - 1, +m[2]).getTime();
    return { day, hm, ms: day + (hm == null ? 0 : hm * 60000) };
  }
  // Lab 的狀態字：整天一行「12/11  pending (HbA1c…)」，或表格裡的一格
  const STATUS = /^(?:pending|not received|rejected|not collected)$/i;
  const STATUS_LINE = /^\s*(\d{1,2})\/(\d{1,2})\s+(pending|not received|rejected|not collected)\b/i;
  /**
   * [Lab] 段裡已經不成立的狀態：帳本（未發送頁與醫囑都有載入）近 7 天沒有那一天、那個狀態的檢驗了。
   * 回傳 { drop: 整天那一行的行號, also: { MMDD: [要重新帶結果的項目…] }, states: 拿掉的那幾行的狀態 }。超過 7 天的不動（帳本只留一週，看不出來）
   */
  function staleLab(lines) {
    const L = M.ledger ? M.ledger() : null, out = { drop: [], also: {}, states: [] };
    if (!L || !L.pendingLoaded) return out;
    const labAt = lines.findIndex((l) => /^\s*\[Lab\]/i.test(l));
    if (labAt < 0) return out;
    const today = HIS.dayStart(+new Date());
    const still = (day, state) => (/not collected/i.test(state) ? !L.ordersLoaded || L.uncollected.some((u) => u.kind === 'lab' && u.day === day)
      : L.labPend.some((e) => e.day === day && e.res.toLowerCase() === state.toLowerCase()));
    const add = (day, names) => { if (names.length) out.also[day] = [...new Set([...(out.also[day] || []), ...names])]; };
    let head = null;                                         // 目前這張表的表頭（欄位名稱與位置）
    for (let i = labAt + 1; i < lines.length; i++) {
      if (/^\s*\[[A-Za-z]/.test(lines[i]) || /^\s*==/.test(lines[i])) break;
      const k = rowKey(lines[i]);
      if (!k) { head = /^\s+\S/.test(lines[i]) ? [...lines[i].matchAll(/\S+/g)].map((x) => ({ k: x[0], at: x.index })) : /^#\./.test(lines[i].trim()) ? null : head; continue; }
      if (k.day < today - 7 * DAY) continue;
      const day = numOf(k.day), m = lines[i].match(STATUS_LINE);
      if (m) {
        // 「12/11  pending (HbA1c, Cortisol DL…)」：括號裡的項目（「等 N 項」不算）
        // pending 的日子是登記日，前一晚抽的檢體（12/10 20:57 抽、12/11 登記）結果在前一天，前一天也帶
        if (!still(day, m[3])) {
          const ns = ((lines[i].match(/\(([^)]*)\)\s*$/) || [])[1] || '').replace(/\s*等\s*\d+\s*項$/, '').split(/,\s*/).filter(Boolean);
          out.drop.push(i); out.states.push(m[3]); add(day, ns); add(numOf(k.day - DAY), ns);
        }
        continue;
      }
      // 表格裡寫 pending 的格子：那一欄的名稱
      if (!head) continue;
      for (const sm of lines[i].matchAll(/\b(pending|not received|rejected|not collected)\b/gi)) {
        if (still(day, sm[1])) continue;
        const col = head.filter((c) => c.at <= sm.index).pop();
        if (col) add(day, [col.k]);
      }
    }
    return out;
  }
  /** 把新結果併進 ta 的 [Lab] 段。回傳 { done: 補了哪些表, why: 沒補的原因, insert: 找不到 [Lab] 段時可另外插入的文字 }，不自己顯示訊息 */
  function labMergeInto(ta) {
    const labText = view.labText();
    if (!labText) return { done: [], why: '檢驗資料還沒載入，或近 14 天沒有檢驗' };
    const now = new Date();
    const pacsAll = (M.pacs || []).map((p) => { const d = new Date(p.ms); return { day: (d.getMonth() + 1) * 100 + d.getDate(), title: p.title }; });
    const lines = ta.value.replace(/\r/g, '').split('\n');
    // note 裡還寫著 pending／not received…、但檢驗帳本已經沒有這個狀態（結果出來了、或已重抽）：
    // 整天的那一行拿掉、那天的結果補進來；表格裡寫 pending 的格子換成結果（使用者 2026-12-14：「12/11  pending (HbA1c…)」結果早就出了）
    const st = staleLab(lines);
    for (const i of st.drop.slice().reverse()) lines.splice(i, 1);
    // 工作畫面「項目」裡隱藏的檢驗不帶；表頭勾了哪幾天就只帶那幾天（沒改過勾選時＝上一篇 [Lab] 之後的全部）
    const res = window.PNLab.process(labText, ta.value, (M.orders && M.orders.rows) || [], pacsAll, (now.getMonth() + 1) * 100 + now.getDate(), { hide: view.labHidden(), days: view.labPicked(), also: st.also, unconfirmed: unconfirmedList(), pacsDone: pacsDone(), ledger: M.ledger() });
    // res.lab 只有檢驗表格；影像與培養另外由 datedMergeInto() 寫進 [Image]、[Pathogen] 段
    if (!res.lab && !st.drop.length) return { done: [], why: '[Lab] 已經是最新的，沒有可以補的結果' };
    const sections = (res.lab || '').split(/\n(?=#\. )/).filter((blk) => blk.trim()).map((blk) => { const ls = blk.split('\n'); return { title: ls[0].replace(/^#\.\s*/, '').replace(/:\s*$/, ''), lines: ls.slice(1) }; });
    const labAt = lines.findIndex((l) => /^\s*\[Lab\]/i.test(l));
    if (labAt < 0) return { done: [], why: '找不到 [Lab] 段', insert: res.lab };
    const secEnd = () => { let e = labAt + 1; while (e < lines.length && !/^\s*\[[A-Za-z]/.test(lines[e]) && !/^\s*==/.test(lines[e])) e++; while (e > labAt + 1 && !lines[e - 1].trim()) e--; return e; };
    const done = [];
    for (const sec of sections) {
      const isTable = sec.lines.length > 1 && /^\s/.test(sec.lines[0]);
      const end0 = secEnd();
      let hAt = -1;
      for (let i = labAt + 1; i < end0; i++) if (lines[i].trim().replace(/:\s*$/, '') === `#. ${sec.title}`) { hAt = i; break; }
      if (hAt < 0) {
        // 表格放在 Culture／Image 之前，其餘放段尾
        let at = end0;
        if (isTable) for (let i = labAt + 1; i < end0; i++) if (/^#\.\s*(Culture|Image)/i.test(lines[i].trim())) { at = i; break; }
        lines.splice(at, 0, `#. ${sec.title}${isTable ? '' : ':'}`, ...sec.lines);
        done.push(sec.title);
        continue;
      }
      let end = hAt + 1;
      while (end < secEnd() && !/^#\.\s/.test(lines[end].trim())) end++;
      while (end > hAt + 1 && !lines[end - 1].trim()) end--;
      if (!isTable) {
        const have = new Set(lines.slice(hAt + 1, end).map((l) => l.trim()));
        const add = sec.lines.filter((l) => l.trim() && !have.has(l.trim()));
        if (add.length) { lines.splice(end, 0, ...add); done.push(sec.title); }
        continue;
      }
      const head = lines[hAt + 1] || '';
      const cols = [...head.matchAll(/\S+/g)].map((m) => ({ k: m[0], at: m.index }));
      const newCols = sec.lines[0].trim().split(/\s{2,}/);
      const same = newCols.every((c) => cols.some((x) => x.k === c));
      const old = lines.slice(hAt + 2, end);
      const have = new Set(old.map((l) => l.trim().split(/\s{2,}/)[0]));
      // 同一天已經有一列（不管有沒有寫時間）就不再加，避免「12/01」出現兩次
      const dup = (l) => { const k = rowKey(l); return !!k && old.some((o) => { const q = rowKey(o); return q && q.day === k.day && (q.hm == null || k.hm == null || q.hm === k.hm); }); };
      // 同一天已經有一列、裡面寫 pending 的格子：同一個欄位現在有結果就換掉（只換那一格）
      let filled = 0;
      if (st.drop.length || Object.keys(st.also).length) {
        const cellAt = (l, j) => l.slice(cols[j].at, j + 1 < cols.length ? cols[j + 1].at : undefined).trim();
        for (let i = hAt + 2; i < end; i++) {
          const k = rowKey(lines[i]);
          if (!k || !cols.length || !cols.some((c, j) => STATUS.test(cellAt(lines[i], j)))) continue;
          // 同一天可能有好幾列（18:28、20:57 各抽一次）：取那一欄第一個有值的
          const nls = sec.lines.slice(1).filter((l) => { const q = rowKey(l); return q && q.day === k.day; }).map((l) => l.trim().split(/\s{2,}/)).filter((p) => p.length === newCols.length + 1);
          if (!nls.length) continue;
          let row = lines[i].slice(0, cols[0].at).replace(/\s+$/, ''), n = 0;
          cols.forEach((c, j) => {
            let v = cellAt(lines[i], j);
            const ni = newCols.findIndex((x) => window.PNLab.sameColName(x, c.k));
            const nv = ni < 0 ? '' : (nls.map((p) => p[ni + 1]).find((x) => x && !STATUS.test(x) && x !== '-') || '');
            if (STATUS.test(v) && nv) { v = nv; n++; }
            row = row.padEnd(Math.max(c.at, row.length + (j ? 2 : 1))) + (v || '-');
          });
          if (n) { lines[i] = row; filled += n; }
        }
      }
      const rows = sec.lines.slice(1).filter((l) => l.trim() && !have.has(l.trim().split(/\s{2,}/)[0]) && !dup(l));
      if (filled && !rows.length) done.push(sec.title);
      if (!rows.length) continue;
      // 照日期（與時間）插在對的位置：11/29、12/01 之間補 11/30，而不是接在 12/01 後面
      const putSorted = (row) => {
        const k = rowKey(row);
        let at = end;
        if (k) for (let i = hAt + 2; i < end; i++) { const q = rowKey(lines[i]); if (q && q.ms > k.ms) { at = i; break; } }
        lines.splice(at, 0, row); end++;
      };
      if (same) {
        const out = rows.map((l) => {
          const parts = l.trim().split(/\s{2,}/);
          if (parts.length !== newCols.length + 1) return l;            // 例如「11/15  pending」整列
          let row = parts[0];
          cols.forEach((c) => { const i = newCols.indexOf(c.k); row = row.padEnd(Math.max(c.at, row.length + 2)) + (i >= 0 ? parts[i + 1] : '-'); });
          return row;
        });
        out.sort((a, b) => ((rowKey(a) || { ms: Infinity }).ms - (rowKey(b) || { ms: Infinity }).ms)).forEach(putSorted);
      } else {
        // 欄位不一樣（多了新項目）：整張新表接在原表後面，由使用者決定怎麼併
        lines.splice(end, 0, sec.lines[0], ...rows);
      }
      done.push(sec.title);
    }
    if (st.drop.length) done.push(`拿掉 ${st.drop.length} 行已出結果的 ${[...new Set(st.states)].join('／')}`);
    if (!done.length) return { done: [], why: '新的結果已經都在 [Lab] 裡了' };
    const top = ta.scrollTop;
    typeInto(ta, 0, ta.value.length, lines.join('\n'));
    const at = lines.slice(0, labAt + 1).join('\n').length;
    ta.setSelectionRange(at, at); ta.scrollTop = top;
    pos.set(ta, { s: at, e: at });
    return { done };
  }

  /* ---------- 一鍵帶入：把今天要更新的資料放進這篇 note 對應的地方 ---------- */
  // 原則：只填空的地方、只加不刪。唯一會取代舊內容的情況是「那一段每一行都是 V/S 數值」
  // （前一篇帶過來的舊數值，本來就要換掉）；夾了別的字就不動。
  const VS_LINE = /^\s*(?:\d{4}\/\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2}\s+)?(?:T\s*[:：]|BP\s*[:：]|SpO2\s*[:：]|體重\s*[:：])/i;
  const onlyVs = (text) => { const ls = text.split('\n').filter((l) => l.trim()); return ls.length > 0 && ls.every((l) => VS_LINE.test(l)); };
  // HIS 開新 note 時 Objective 會自己帶「T: … P: … R: …／BP: …／Pain: 0 分」。Pain 不是生命徵象頁的資料，保留在後面
  const KEEP_LINE = /^\s*(?:Pain|疼痛)\s*[:：]/i;
  /** 換成新的 V/S 之後的整段文字；有 V/S 與 Pain 以外的內容就回 null（不動） */
  function vsSwap(cur, vs) {
    const ls = cur.replace(/\r/g, '').split('\n').filter((l) => l.trim());
    if (!ls.length) return vs;
    if (!ls.every((l) => VS_LINE.test(l) || KEEP_LINE.test(l))) return null;
    return [vs, ...ls.filter((l) => KEEP_LINE.test(l))].join('\n');
  }
  // 段落標題：[V/S]、[Lab]、[Image]… 或 ===Plan===。「[11/14] Sputum: …」這種日期開頭的是內容，不是標題
  const SEC_HEAD = /^\s*(?:\[(?!\d{1,2}\/\d{1,2}\])[^\]\n]+\]|={2,})/;
  /** 在 free note 裡找 [名稱] 段：內容是 lines[from..to)，不含段尾的空行 */
  function block(lines, re) {
    const head = lines.findIndex((l) => re.test(l));
    if (head < 0) return null;
    let to = head + 1; while (to < lines.length && !SEC_HEAD.test(lines[to])) to++;
    while (to > head + 1 && !lines[to - 1].trim()) to--;
    return { head, from: head + 1, to };
  }
  function setBlock(ta, lines, b, text) {
    lines.splice(b.from, b.to - b.from, ...text.split('\n'));
    const top = ta.scrollTop;
    typeInto(ta, 0, ta.value.length, lines.join('\n'));
    ta.scrollTop = top;
  }
  const linesOf = (ta) => ta.value.replace(/\r/g, '').split('\n');

  /* ---------- 影像與病原：各自一段（[Image]、[Pathogen]），一筆一行「<MM/DD> 名稱: 結果」 ---------- */
  const pad2 = (n) => String(n).padStart(2, '0');
  const mdOf = (ms) => { const d = new Date(ms); return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`; };
  const normTitle = (s) => String(s).replace(/^Spu\/C\b/i, 'Sp/C').replace(/\(Indication.*$/i, '').replace(/\(入院檢查\)/g, '').replace(/\s+/g, '').toLowerCase();
  const DATED = /^\s*[\[<](\d{1,2})\/(\d{1,2})[\]>]\s*(.*)$/;      // 新寫法 <11/10>；也認得舊寫法 [11/10]
  const dayKey = (md) => { const m = String(md).match(/(\d{1,2})\/(\d{1,2})/); return m ? +m[1] * 100 + +m[2] : -1; };
  const numOf = (ms) => { const d = new Date(ms); return (d.getMonth() + 1) * 100 + d.getDate(); };
  const pacsDays = () => (M.pacs || []).map((p) => ({ day: numOf(p.ms), title: p.title }));
  const sinceMs = () => HIS.dayStart(fin(M.base) ? M.base : (+new Date()) - DAY);
  // 未發報告頁有載入才拿來判斷「還沒收檢體」（not collected）；沒載入就照舊寫 pending
  const unconfirmedList = () => (M.loading.has('pending') || M.err.pending ? null : (M.pending || []).map((p) => ({ t: p.t, spec: p.spec })));
  // PACS 影像清單（實際做了的檢查）；沒載入或失敗就不給，影像 pending 照舊只看醫囑
  const pacsDone = () => (M.loading.has('pacsList') || M.err.pacsList || !M.pacsList ? null : M.pacsList.map((x) => ({ day: numOf(x.ms), title: x.name })));
  const pnProcess = (labText) => window.PNLab.process(labText || '', '', (M.orders && M.orders.rows) || [], pacsDays(), numOf(+new Date()), { unconfirmed: unconfirmedList(), pacsDone: pacsDone(), ledger: M.ledger() });
  /** 上一篇之後已出報告的影像，加上近 10 天有醫囑但還沒報告的 */
  function imageEntries() {
    const out = (M.pacs || []).filter((p) => p.ms >= sinceMs()).map((p) => ({ md: mdOf(p.ms), title: p.title, text: (p.imp || '').slice(0, 600) || '(no report text)', pending: false, fresh: true }));
    for (const e of pnProcess('').image) out.push({ md: e.md, title: e.title, text: 'pending', pending: true, fresh: true });
    return out.sort((x, y) => dayKey(x.md) - dayKey(y.md));
  }
  /** 培養與病原檢驗（含流感、新冠快篩）：近 14 天的結果與還沒發的。
   *  fresh（值得新增一行）＝還在 pending、上一篇之後才採檢，或採檢較早但上一篇之後才發報告（培養常常隔幾天才有結果） */
  function pathogenEntries() {
    const out = [];
    const base = fin(M.base) ? M.base : (+new Date()) - DAY;
    const lateDays = new Set((M.micro || []).filter((e) => fin(e.reported) && e.reported > base && fin(e.t)).map((e) => numOf(e.t)));
    const OPEN = /(?:^|\/)(?:pending|not collected|not received|rejected)(?:\/|$)|\((?:prelim|pending)\)(?:\/|$)/i;
    const raw = pnProcess(view.labText()).pathogen;
    // 同一天寫在一起、同類檢驗併一行（使用者 2026-12-14）；pathoGroups 已照日期與 B/C、U/C、Sp/C、其他排好
    const list = window.PNLedger && window.PNLedger.pathoGroups ? window.PNLedger.pathoGroups(raw) : raw.map((e) => ({ ...e, parts: [{ label: e.label, res: e.res }] }));
    for (const e of list) {
      const text = String(e.res || '').trim() || '-';
      const pending = (e.parts || [{ res: text }]).some((p) => OPEN.test(String(p.res || '').trim()));
      // fresh：一定要帶的（還沒出、或上一篇之後才發報告）。其他的看 note 的 [Pathogen] 段已經寫到哪一天（datedMergeInto）
      out.push({ md: e.md, title: String(e.label).trim(), text, body: e.body, keys: e.keys, group: e.group, open: !!e.open, pending, fresh: pending || !!e.open || lateDays.has(e.day) });
    }
    return out;
  }
  const IMAGE = {
    name: '[Image]', head: /^\s*\[Images?\]/i, legacy: /^#\.\s*Image:?\s*$/i, after: [/^\s*\[Lab\]/i],
    blockIf: /^\s*\[(?:CXR|CT|MRI|KUB|X-?ray|Echo|Sono)\b[^\]]*\]/i, blocked: 'note 用的是 [CXR] 這類段落，沒有 [Image] 段',
    none: '上一篇之後沒有新的影像', same: '[Image] 已經是最新的', noAnchor: 'note 裡沒有 [Lab] 段可以接',
  };
  const PATHOGEN = {
    name: '[Pathogen]', head: /^\s*\[Pathogens?\]/i, legacy: /^#\.\s*Culture:?\s*$/i, after: [/^\s*\[(?:Abx|Antibiotics?)\]/i, /^\s*\[Lab\]/i], loose: true, grouped: true,
    none: '上一篇之後沒有新的培養或病原檢驗', same: '[Pathogen] 已經是最新的', noAnchor: 'note 裡沒有 [Abx] 或 [Lab] 段可以接',
  };
  /**
   * 把 entries 併進 spec 那一段，沒有就新增（接在 spec.after 第一個找得到的段落後面；endOk 時可以放最後）。
   * 只加行。會改到既有文字的只有三種，內容都不會少：
   *   1. 原本寫 pending、現在有結果的那一行，換成結果；
   *   2. 舊寫法的日期 [MM/DD] 換成 <MM/DD>；
   *   3. 舊版放在 [Lab] 底下的「#. Culture:」「#. Image:」，整段都是日期開頭的行時，搬進這一段。
   * 回傳 { added, updated, moved, why }
   */
  function datedMergeInto(ta, entries, spec, endOk) {
    const lines = linesOf(ta);
    // [Pathogen]（spec.grouped）：沒有這一段時整個住院的都帶（使用者 2026-12-14：6-1 note 沒有這段，帶入只出現 5 行 pending）
    const fresh = spec.grouped && !block(lines, spec.head) ? entries : entries.filter((en) => en.fresh);
    const legacyAt = () => lines.findIndex((l) => spec.legacy.test(l.trim()));
    let li = legacyAt(), le = li;
    if (li >= 0) { le = li + 1; while (le < lines.length && DATED.test(lines[le])) le++; }
    const next = li >= 0 ? lines[le] : undefined;
    const movable = li >= 0 && le > li + 1 && (next === undefined || !next.trim() || SEC_HEAD.test(next) || /^#\./.test(next.trim()));
    let b = block(lines, spec.head);
    if (!b) {
      if (!fresh.length && !movable) return { added: 0, updated: 0, moved: 0, why: spec.none };
      if (spec.blockIf && lines.some((l) => spec.blockIf.test(l))) return { added: 0, updated: 0, moved: 0, why: spec.blocked };
      if (!spec.after.some((re) => block(lines, re)) && !endOk) return { added: 0, updated: 0, moved: 0, why: spec.noAnchor };
    }
    // 先把舊寫法那一段拿出來（之後原封不動放進新的段落，只換日期的括號）
    let carried = [];
    if (movable) carried = lines.splice(li, le - li).slice(1);
    // 沒搬走的舊段落（夾了別的字）：留在原地，但比對重複時要算進去
    const stay = []; li = legacyAt();
    if (li >= 0) for (let i = li + 1; i < lines.length && !SEC_HEAD.test(lines[i]) && !/^#\./.test(lines[i].trim()); i++) stay.push(lines[i]);
    b = block(lines, spec.head);
    if (!b) {
      let at = lines.length; while (at > 0 && !lines[at - 1].trim()) at--;
      for (const re of spec.after) { const x = block(lines, re); if (x) { at = x.to; break; } }
      lines.splice(at, 0, spec.name);
      b = { head: at, from: at + 1, to: at + 1 };
    }
    let moved = 0, reformatted = 0;
    for (const l of carried) { lines.splice(b.to, 0, l.replace(/^(\s*)\[(\d{1,2}\/\d{1,2})\]/, '$1<$2>')); b.to++; moved++; }
    for (let i = b.from; i < b.to; i++) { const n = lines[i].replace(/^(\s*)\[(\d{1,2}\/\d{1,2})\]/, '$1<$2>'); if (n !== lines[i]) { lines[i] = n; reformatted++; } }
    // 一行的日期：<MM/DD> 開頭，或縮排的續行（同一天只有第一行寫日期，使用者 2026-12-14）沿用上一行的日期
    const recs = () => {
      const out = []; let day = -1;
      for (let i = b.from; i < b.to; i++) {
        const l = lines[i], m = l.match(DATED);
        if (m) { day = +m[1] * 100 + +m[2]; out.push({ i, day, body: m[3], head: true }); }
        else if (/^\s+\S/.test(l) && day >= 0) out.push({ i, day, body: l.trim(), head: false });
        else if (l.trim()) day = -1;
      }
      return out;
    };
    const titleOf = (body) => String(body).split(/:\s/)[0];
    const word1 = (s) => String(s).trim().split(/\s+/)[0].toLowerCase();
    // 一行裡提到的各項（「Chlamydia, Mycoplasma: -」「Influenza A+B: Positive…, SARS-CoV-2: -」）的第一個字
    const segWords = (body) => String(body).split(/,\s+/).map((x) => word1(x.split(/:\s?/)[0])).filter(Boolean);
    const sameBody = (body, day, en) => {
      if (day !== dayKey(en.md)) return false;
      const have = normTitle(body), want = normTitle(en.title), label = have.split(':')[0];
      // B/C 一天只寫一行（各套部位寫在括號裡），部位組合會隨新的一套登記而變，舊寫法「B/C (peripheral)」也算同一行
      if (/^b\/c/.test(have) && /^b\/c/.test(want)) return true;
      // 併成一行的檢驗（Chlamydia, Mycoplasma…）：舊行提到其中任何一項就算同一行（舊寫法一項一行的也算）
      if (en.group) { const ws = new Set(titleOf(body).toLowerCase().split(/[\s,]+/).concat(segWords(body))); return (en.keys || []).some((k) => ws.has(word1(k))); }
      return have.startsWith(want) || (!!spec.loose && label.length >= 3 && want.startsWith(label));
    };
    const same = (line, en) => { const m = line.match(DATED); return !!m && sameBody(m[3], +m[1] * 100 + +m[2], en); };
    // 段落裡已經寫到哪一天：結果行（不算 pending／not collected 這類）最晚的日期。比它晚的都算新的，
    // 和 [Lab] 看最後日期一樣；段落裡只有 pending 行（或空的）就整個住院的都帶。上一篇之後才發報告的另外由 en.fresh 帶
    const OPEN_LINE = /(?:^|[:/,]\s*)(?:pending|not collected|not received|rejected)\)?\s*$/i;
    const nowNum0 = numOf(+new Date()), ordD = (d) => (d > nowNum0 + 1 ? d - 1300 : d);
    const cut = spec.grouped ? Math.max(-Infinity, ...recs().filter((r) => !OPEN_LINE.test(r.body.trim())).map((r) => ordD(r.day))) : null;
    const eligible = (en) => en.fresh || (cut !== null && ordD(dayKey(en.md)) > cut);
    const STAINY = /\bPMNs?\b|\bEpi\.|Squamous|\bG[PN][BC]\b|\bG[PN] coccobacilli|^AFS\b/;
    const rankOf = (t) => (window.PNLedger && window.PNLedger.pathoRank ? window.PNLedger.pathoRank(t) : 0);
    const nowNum = numOf(+new Date());
    const ordDay = (d) => (d > nowNum + 1 ? d - 1300 : d);              // 比今天晚的月日是去年
    let added = 0, updated = 0;
    // 已經對上某一筆的行：同一天兩套 Sp/C 標題一樣，第二筆要對第二行（使用者 2026-12-15），
    // 不然第二筆會把第一行換掉。插入新行時，後面的行號跟著加一
    let taken = [];
    const ins = (at, s) => { lines.splice(at, 0, s); taken = taken.map((i) => (i >= at ? i + 1 : i)); taken.push(at); };
    for (const en of entries) {
      const body = en.body || `${en.title}: ${en.text}`;
      const line = `<${en.md}> ${body}`;
      const rs = recs();
      const hits = rs.filter((r) => !taken.includes(r.i) && sameBody(r.body, r.day, en));
      // 同一天同標題有好幾行：內容一樣的那行優先，再來是還沒出的（pending），最後照順序
      const hit = hits.find((r) => r.body.trim() === body) || hits.find((r) => /(?:pending|not collected)\)?\s*$/i.test(r.body.trim())) || hits[0];
      if (hit) taken.push(hit.i);
      if (!hit) {
        // 同一天同標題的另一套已經寫在 note 裡（兩套 Sp/C 只寫了一行）：這一套也補上
        const twin = spec.grouped && entries.some((o) => o !== en && o.md === en.md && o.title === en.title) && rs.some((r) => r.day === dayKey(en.md) && normTitle(titleOf(r.body)) === normTitle(en.title));
        if ((!eligible(en) && !twin) || stay.some((l) => same(l, en))) continue;
        const d = dayKey(en.md), pad = ' '.repeat(`<${en.md}> `.length);
        const dayRs = spec.grouped ? rs.filter((r) => r.day === d) : [];
        if (dayRs.length) {
          // 同一天已經有幾行：照 B/C、U/C、Sp/C、其他的順序插進去，日期只留在第一行
          const nxt = dayRs.find((r) => rankOf(titleOf(r.body)) > rankOf(en.title));
          if (nxt && nxt.head) {
            // 排在這一天的第一行前面：新的這行寫日期，原本的第一行改成縮排的續行（舊寫法每行都有日期的，只是插一行有日期的）
            if (nxt === dayRs[0]) { const m = lines[nxt.i].match(/^(\s*)([\[<]\d{1,2}\/\d{1,2}[\]>]\s*)/); lines[nxt.i] = m[1] + ' '.repeat(m[2].length) + lines[nxt.i].slice(m[0].length); }
            ins(nxt.i, line);
          } else if (nxt) ins(nxt.i, pad + body);
          else { let at = dayRs[dayRs.length - 1].i + 1; while (at < b.to && /^\s+\S/.test(lines[at]) && !DATED.test(lines[at])) at++; ins(at, pad + body); }
        } else {
          // 新的一天：照日期插（舊的寫法一行一個日期，也照日期找位置）
          const later = spec.grouped ? rs.find((r) => r.head && ordDay(r.day) > ordDay(d)) : null;
          ins(later ? later.i : b.to, line);
        }
        b.to++; added++;
        continue;
      }
      const old = hit.body.trim();
      const pending = /(?:pending|not collected)\)?\s*$/i.test(old);
      const segs = segWords(old);
      const ownLine = !!en.group && segs.length > 0 && segs.every((w) => (en.keys || []).some((k) => word1(k) === w));
      // 這次多出來的項目，note 同一天另一行已經寫了（舊寫法一項一行）：不換，免得重複
      const grew = ownLine && (en.keys || []).length > segs.length
        && !(en.keys || []).filter((k) => !segs.includes(word1(k))).every((k) => rs.some((r) => r !== hit && r.day === hit.day && segWords(r.body).includes(word1(k))));
      const swap =
        // 原本寫 pending／not collected、現在有結果；或原本 not collected、現在已收檢體（pending）
        (!en.pending && pending) || (/^pending$/i.test(en.text) && /not collected\)?\s*$/i.test(old))
        || (/^B\/C/.test(en.title) && /(?:^|\/|:\s*)(?:pending|not collected)(?:\/|\)?\s*$)/i.test(old) && old !== body)
        // 併成一行的檢驗：舊行只寫這一組的項目，而且還有 pending、或這次多了項目
        || (ownLine && old !== body && (/pending|not collected/i.test(old) || grew))
        // 培養還沒出時寫的是染色結果（Sp/C: GNB 1+…）；培養出來了就換成培養結果
        || (/\/C\b/.test(en.title) && !en.open && !en.pending && old !== body && STAINY.test(old.split(/:\s/).slice(1).join(': ')))
        // 舊行只寫「Sp/C: Mixed flora」，現在多了 GS 與「品質差」（新的一行開頭就是舊行，換了不會少字）
        || (/\/C\b/.test(en.title) && !en.pending && body.length > old.length && body.startsWith(old) && /^[;,]/.test(body.slice(old.length)));
      if (!swap) continue;
      const pre = (lines[hit.i].match(hit.head ? /^\s*[\[<]\d{1,2}\/\d{1,2}[\]>]\s*/ : /^\s*/) || [''])[0];
      lines[hit.i] = pre + body; updated++;
    }
    if (!added && !updated && !moved && !reformatted) return { added: 0, updated: 0, moved: 0, why: fresh.length || b.to > b.from ? spec.same : spec.none };
    const top = ta.scrollTop;
    typeInto(ta, 0, ta.value.length, lines.join('\n'));
    ta.scrollTop = top;
    return { added, updated, moved: moved + reformatted };
  }
  const datedMsg = (r, what) => [r.added ? '新增 ' + r.added + ' 筆' : '', r.updated ? r.updated + ' 筆 pending 換成' + what : '', r.moved ? '改成新寫法 ' + r.moved + ' 行' : ''].filter(Boolean).join('、');
  function fillAll() {
    const all = fields().filter((t) => !t.readOnly && !t.disabled);
    if (!all.length) { view.say('還沒有開啟可以編輯的 note：先在左邊清單選一篇，或按 HIS 的新增按鈕', 'warn'); return; }
    if (['tpr', 'labs', 'tubes', 'abx'].some((k) => M.loading.has(k))) { view.say('資料還在載入，等狀態列顯示「資料已更新」再按一次', 'warn'); return; }
    const by = (re) => all.find((t) => re.test(t.id));
    const free = all.find((t) => t.id === ED);
    const nm = (t) => fieldName(t) || 'note';
    const done = [], skip = [];
    const vs = view.vsText(), tubes = view.tubesText();

    // 1. V/S：free note 的 [V/S] 段；結構化 Progress 的 Objective（On-service 是 Physical Exam and Assessment）
    if (!vs.text) skip.push('V/S：沒有生命徵象資料');
    else if (free) {
      const lines = linesOf(free), b = block(lines, /^\s*\[V\/S\]/i);
      const cur = b ? lines.slice(b.from, b.to).join('\n') : '';
      const next = b ? vsSwap(cur, vs.text) : null;
      if (!b) skip.push('V/S：note 裡沒有 [V/S] 段');
      else if (next != null && cur.trim() === next.trim()) skip.push('V/S：已經是這組數值');
      else if (next != null) { setBlock(free, lines, b, next); done.push(`[V/S]（${cur.trim() ? '換成' : '填入'}${vs.when}）`); }
      else skip.push('V/S：[V/S] 段有數值以外的內容');
    } else {
      const o = by(/txbObject$/) || by(/PhysicalExamAndAssessment$/);
      const next = o ? vsSwap(o.value, vs.text) : null;
      if (!o) skip.push('V/S：這種 note 沒有放生命徵象的欄位');
      else if (next != null && o.value.trim() === next.trim()) skip.push(`V/S：${nm(o)} 已經是這組數值`);
      else if (next != null) { const was = o.value.trim(); typeInto(o, 0, o.value.length, next); done.push(`${nm(o)}（${was ? '換成' : '填入'}${vs.when}的 V/S${/Pain/i.test(next) ? '，Pain 保留' : ''}）`); }
      else skip.push(`V/S：${nm(o)} 已有其他內容`);
    }

    // 1b. [O2]／[Resp]：有這一段才更新（給氧狀態那一行換成最近一筆 SpO2 的，手寫的其他行保留）
    const o2Ta = all.find((t) => linesOf(t).some((l) => O2_HEAD.test(l)));
    if (o2Ta) { const r = o2MergeInto(o2Ta); if (r.why) skip.push('O2：' + r.why); else done.push(`${free ? '' : nm(o2Ta) + ' 的 '}[O2]（${o2Msg(r)}）`); }

    // 2. 管路：free note 的 [Tube] 段、結構化 note 的 Assessment of Catheterization。
    // 已經寫的那一行只換「since MM/DD (Dn)」，手寫的部位、說明保留；沒寫的接在段尾；HIS 沒有了的（可能已拔）不刪，只在狀態列提
    const tubeTa = tubeField(all, free);
    if (tubeTa) { const r = tubeMergeInto(tubeTa); if (r.why) skip.push('管路：' + r.why); else done.push(`${tubeWhere(tubeTa)}（${tubeMsg(r)}）`); }
    else if (free && tubes.n) skip.push('管路：note 裡沒有 [Tube] 段');

    // 3. Lab：有 [Lab] 段就把新結果接在既有表格後面；結構化 note 沒有 [Lab] 段時，在 Assessment 最後加一段
    const target = free || by(/txbAssessment\d+$/);
    if (!target) skip.push('Lab：找不到 Assessment 欄');
    else if (hasLab(target)) {
      const r = labMergeInto(target);
      if (r.done.length) done.push(`${free ? '' : nm(target) + ' 的 '}[Lab]（${r.done.join('、')}）`); else skip.push('Lab：' + r.why);
    } else {
      const lab = view.labNewText();
      if (!lab.text) skip.push('Lab：上一篇之後沒有新的抽血結果');
      else if (free) skip.push('Lab：note 裡沒有 [Lab] 段');
      else { const v = target.value; typeInto(target, v.length, v.length, (v && !v.endsWith('\n') ? '\n' : '') + '[Lab]\n' + lab.text + '\n'); done.push(`${nm(target)}（新增 [Lab] ${lab.days}）`); }
    }

    // 3b. [Abx]：有這一段才更新（已經寫的行換成最新的劑量與天數，手寫說明保留）
    const abxTa = all.find((t) => linesOf(t).some((l) => ABX_HEAD.test(l)));
    if (abxTa) { const r = abxMergeInto(abxTa); if (r.why) skip.push('Abx：' + r.why); else done.push(`${free ? '' : nm(abxTa) + ' 的 '}[Abx]（${[r.updated ? `更新 ${r.updated} 行` : '', r.added ? `新增 ${r.added} 行` : ''].filter(Boolean).join('、')}）`); }

    // 3c. [Nutrition]：有這一段才補（膳食醫令＋含糖點滴與靜脈營養）
    const nuTa = all.find((t) => linesOf(t).some((l) => NUTRI_HEAD.test(l)));
    if (nuTa) { const r = nutriMergeInto(nuTa); if (r.why) skip.push('Nutrition：' + r.why); else done.push(`${free ? '' : nm(nuTa) + ' 的 '}[Nutrition]（${nutriMsg(r)}）`); }

    // 4. 影像、5. 病原：跟 Lab 同一個欄位，各自一段。[Image] 接在 [Lab] 後面；[Pathogen] 接在 [Abx] 後面，沒有 [Abx] 就接在 [Lab] 後面
    if (target) {
      const pre = free ? '' : nm(target) + ' 的 ';
      const im = datedMergeInto(target, imageEntries(), IMAGE, !free);
      if (im.added || im.updated || im.moved) done.push(`${pre}[Image]（${datedMsg(im, '報告')}）`); else skip.push('影像：' + im.why);
      const pa = datedMergeInto(target, pathogenEntries(), PATHOGEN, !free);
      if (pa.added || pa.updated || pa.moved) done.push(`${pre}[Pathogen]（${datedMsg(pa, '結果')}）`); else skip.push('病原：' + pa.why);
    }

    view.say((done.length ? '已帶入：' + done.join('；') : '沒有可以帶入的內容') + (skip.length ? '｜沒動：' + skip.join('；') : '') + (done.length ? '（Ctrl+Z 可復原；還沒存檔）' : ''), done.length ? 'done' : 'warn');
  }

  /* ---------- [Abx]：已經寫的那一行更新劑量與天數（保留「| Emp. for PnA」這類手寫的說明），沒寫的補上 ---------- */
  const ABX_HEAD = /^\s*\[(?:Abx|Antibiotics?|抗生素)\]/i;
  function abxMergeInto(ta) {
    const list = view.abxItems().list;
    if (!list.length) return { why: M.loading.has('abx') ? '抗生素還在載入' : '這次住院沒有抗生素紀錄' };
    const lines = linesOf(ta);
    let b = block(lines, ABX_HEAD);
    if (!b) return { why: 'note 裡沒有 [Abx] 段' };
    const key = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const baseMs = fin(M.base) ? M.base : (+new Date()) - DAY;
    let updated = 0, added = 0;
    const used = new Set();
    // 同一個藥有兩段療程時，note 裡那一行要對到最近的那段：新的先對
    for (const a of list.slice().sort((x, y) => (y.live - x.live) || ((y.end ?? Infinity) - (x.end ?? Infinity)))) {
      const names = [a.name, a.generic.split(/\s+/)[0]].map(key).filter((k) => k.length >= 4);
      let hit = -1;
      for (let i = b.from; i < b.to; i++) {
        if (used.has(i)) continue;
        const body = key(lines[i].replace(/^\s*[-.•*#]+\s*/, '').split(/\s/)[0]);
        if (body && names.some((n) => body.startsWith(n) || n.startsWith(body) && body.length >= 4)) { hit = i; break; }
      }
      if (hit >= 0) {
        used.add(hit);
        const l = lines[hit], lead = (l.match(/^\s*(?:[-.•*]\s*)?/) || [''])[0], bar = l.indexOf('|');
        const next = lead + a.text + (bar >= 0 ? ' ' + l.slice(bar).trimEnd() : '');
        if (next !== l) { lines[hit] = next; updated++; }
      } else if (a.live || (a.end != null && a.end >= HIS.dayStart(baseMs))) {
        // 還在用的，或上一篇之後才停的：接在段尾
        lines.splice(b.to, 0, a.text); used.add(b.to); b = { ...b, to: b.to + 1 }; added++;
      }
    }
    if (!updated && !added) return { why: '[Abx] 已經是最新的' };
    const top = ta.scrollTop;
    typeInto(ta, 0, ta.value.length, lines.join('\n'));
    ta.scrollTop = top;
    return { updated, added };
  }
  function abxMerge() {
    const ta = (shown(picked) && ABX_HEAD.test(picked.value.split('\n').find((l) => ABX_HEAD.test(l)) || '') ? picked : null) || fields().find((t) => linesOf(t).some((l) => ABX_HEAD.test(l)) && !t.readOnly && !t.disabled);
    if (!ta) { view.say('note 裡沒有 [Abx] 段', 'warn'); return; }
    const r = abxMergeInto(ta);
    view.say(r.why || `已更新${where(ta)} [Abx]：${[r.updated ? `更新 ${r.updated} 行` : '', r.added ? `新增 ${r.added} 行` : ''].filter(Boolean).join('、')}（手寫的「| …」說明保留；Ctrl+Z 可復原；還沒存檔）`, r.why ? 'warn' : 'done');
  }

  /* ---------- 管路：已經寫的那一行更新「since MM/DD (Dn)」（手寫的部位、說明保留），沒寫的補上 ---------- */
  const TUBE_HEAD = /^\s*\[(?:Tubes?|Lines?|Catheters?|管路)\]/i;
  const isBsi = (t) => /BSIBundle$/.test(t.id);
  /** 放管路的欄位：free note 要有 [Tube] 段；結構化 note 是 Assessment of Catheterization，沒有這欄才找有 [Tube] 段的欄位 */
  function tubeField(all, free) {
    if (free) return linesOf(free).some((l) => TUBE_HEAD.test(l)) ? free : null;
    return all.find(isBsi) || all.find((t) => linesOf(t).some((l) => TUBE_HEAD.test(l))) || null;
  }
  const tubeWhere = (ta) => (ta.id === ED ? '[Tube]' : TUBE_HEAD.test(ta.value) && !isBsi(ta) ? `${fieldName(ta) || 'note'} 的 [Tube]` : fieldName(ta) || '管路');
  // 管路名稱的比對鍵：括號（部位）拿掉，只留英數與中文
  const tubeKey = (s) => String(s || '').replace(/[（(][^）)]*[）)]?/g, '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, '');
  const TUBE_SINCE = /since\s+(\d{1,2})\/(\d{1,2})(?:\s*\(D\d+\))?/i;
  // HIS 的中文管路名稱 → note 常寫的簡稱（2026-12-23 在 11D 看到：尿路導管、鼻胃管(Nasal-gastric tube)、中心靜脈導管(CVC)、人工動靜脈廔管）
  const TUBE_ALIAS = [
    [/尿路導管|導尿管|尿管/, ['Foley', 'urinary catheter']], [/鼻胃管/, ['NG', 'NGT', 'NG tube']], [/鼻腸管/, ['NJ', 'NDT']],
    [/中心靜脈/, ['CVC', 'CVP']], [/動脈導管|動脈管路/, ['A-line', 'Aline', 'arterial line']], [/人工動靜脈|動靜脈廔管/, ['AVG', 'AVF']],
    [/氣管內管|氣管插管/, ['ETT', 'Endo']], [/氣切/, ['Trach', 'Tracheostomy']], [/胸管|胸腔引流/, ['Chest tube', 'CT']],
    [/豬尾巴/, ['Pigtail']], [/腎造廔|腎造口/, ['PCN']], [/胃造廔|胃造口/, ['PEG', 'Gastrostomy']], [/膽道引流/, ['PTCD', 'PTGBD', 'ENBD']],
    [/周邊置入中心|PICC/i, ['PICC']], [/血液透析|雙腔導管|透析導管/, ['DLC', 'Permcath', 'Double lumen']],
  ];
  function tubeMergeInto(ta) {
    if (M.loading.has('tubes')) return { why: '管路還在載入' };
    if (M.err.tubes) return { why: '管路讀取失敗' };
    const list = view.tubesText().lines;
    const lines = ta.value.trim() ? linesOf(ta) : [];
    let b = block(lines, TUBE_HEAD);
    if (!b) {
      if (!isBsi(ta)) return { why: 'note 裡沒有 [Tube] 段' };
      let to = lines.length; while (to > 0 && !lines[to - 1].trim()) to--;
      b = { head: -1, from: 0, to };
    }
    const nameOf = (l) => tubeKey(l.replace(/^\s*[-.•*#]+\s*/, '').split(/\bsince\b|\(D\d+\)|\d{1,2}\/\d{1,2}/i)[0]);
    const sameKey = (a, k) => !!a && !!k && (a === k || (Math.min(a.length, k.length) >= 2 && (a.startsWith(k) || k.startsWith(a))));
    // HIS 的名稱像「豬尾巴(Pig-tail)」：中文名或括號裡的英文名對上都算
    const sameName = (a, ks) => ks.some((k) => sameKey(a, k));
    const sinceOf = (l) => { const m = String(l).match(TUBE_SINCE); return m ? +m[1] * 100 + +m[2] : -1; };
    const used = new Set();
    let updated = 0, added = 0, same = 0;
    // 先對名稱與日期都一樣的，再對只有名稱一樣的（重新放置），最後對只有日期一樣的（自己取的名字）
    const want = list.map((t) => ({ ...t, k: [tubeKey(t.label), ...[...String(t.name || '').matchAll(/[（(]([^）)]+)[）)]/g)].map((m) => tubeKey(m[1])), ...TUBE_ALIAS.filter(([re]) => re.test(t.name || t.label)).flatMap(([, ks]) => ks.map(tubeKey))].filter(Boolean), d: sinceOf(t.text), hit: -1 }));
    const pass = (ok) => {
      for (const t of want) {
        if (t.hit >= 0) continue;
        for (let i = b.from; i < b.to; i++) if (!used.has(i) && lines[i].trim() && ok(t, lines[i])) { t.hit = i; used.add(i); break; }
      }
    };
    pass((t, l) => sameName(nameOf(l), t.k) && t.d >= 0 && sinceOf(l) === t.d);
    pass((t, l) => sameName(nameOf(l), t.k));
    pass((t, l) => t.d >= 0 && sinceOf(l) === t.d && !want.some((o) => o !== t && sameName(nameOf(l), o.k)));
    for (const t of want) {
      if (t.hit < 0) continue;
      const l = lines[t.hit], fresh = (t.text.match(/since .*$/) || [''])[0];
      let next = l;
      if (fresh && TUBE_SINCE.test(l)) next = l.replace(TUBE_SINCE, fresh);
      else if (fresh) { const day = fresh.match(/\(D\d+\)/); if (day && /\(D\d+\)/.test(l)) next = l.replace(/\(D\d+\)/, day[0]); }
      if (next !== l) { lines[t.hit] = next; updated++; } else same++;
    }
    // 沒寫的接在段尾（照 HIS 的順序）
    for (const t of want) if (t.hit < 0) { lines.splice(b.to, 0, t.text); used.add(b.to); b = { ...b, to: b.to + 1 }; added++; }
    // 有「since MM/DD」、但 HIS 已經沒有這條（可能已拔）：不刪，告訴使用者
    const gone = [];
    for (let i = b.from; i < b.to; i++) if (!used.has(i) && TUBE_SINCE.test(lines[i])) gone.push(lines[i].replace(/^\s*[-.•*#]+\s*/, '').split(TUBE_SINCE)[0].trim() || lines[i].trim());
    if (!updated && !added) return { why: !list.length ? `HIS 沒有留置管路紀錄${gone.length ? `；note 裡的 ${gone.join('、')} 可能已拔，沒動` : ''}` : `已經是最新的${gone.length ? `；${gone.join('、')} HIS 已經沒有（可能已拔），沒動` : ''}` };
    const top = ta.scrollTop;
    typeInto(ta, 0, ta.value.length, lines.join('\n'));
    ta.scrollTop = top;
    return { updated, added, gone };
  }
  const tubeMsg = (r) => [r.updated ? `更新 ${r.updated} 行` : '', r.added ? `新增 ${r.added} 條` : '', r.gone.length ? `${r.gone.join('、')} HIS 已經沒有（可能已拔），沒動` : ''].filter(Boolean).join('、');
  function tubeMerge() {
    const ok = (t) => t && !t.readOnly && !t.disabled && (isBsi(t) || linesOf(t).some((l) => TUBE_HEAD.test(l)));
    const ta = (shown(picked) && ok(picked) ? picked : null) || fields().find(ok);
    if (!ta) { view.say('note 裡沒有 [Tube] 段', 'warn'); return; }
    const r = tubeMergeInto(ta);
    view.say(r.why || `已更新${where(ta)}管路：${tubeMsg(r)}（手寫的部位、說明保留；Ctrl+Z 可復原；還沒存檔）`, r.why ? 'warn' : 'done');
  }

  /* ---------- [O2]／[Resp]：最近一筆 SpO2 的給氧與 SpO2，一行「HFNC(30%,30L) SpO2: 99%」（使用者 2026-12-15） ---------- */
  // 段落標題和交班單的別名一樣（handoff-core.js 的 KIND 'o2'）
  const O2_HEAD = /^\s*\[(?:O2(?:\s+demand)?|Oxygen|Resp(?:iratory|iration)?|Ventilat(?:ion|or))\]/i;
  // 只有裝置、設定、SpO2 的行才算「給氧狀態」，換成新的；「keep HFNC, wean FiO2」這類手寫的保留。
  // U+FFFD：HIS 存檔把「%,」弄壞的殘字（2026-12-15 看到「HFNC(30�000 000030L)」），也當成狀態行換掉
  const O2_DEV_WORD = /\b(?:HFNC|N\/?C|NC|NRM|Mask|BiPAP|CPAP|Vent(?:ilator)?|MV|Collar|Trach|T-?piece|Venturi|VCR|RA|room\s+air|cannula|O2)\b/gi;
  const o2Status = (l) => {
    const t = String(l).trim();
    if (!t) return false;
    const rest = t.replace(/SpO2\s*[:：]?\s*\d{2,3}\s*%?/gi, '').replace(O2_DEV_WORD, '').replace(/\b(?:FiO2|IPAP|EPAP|PEEP|IP)\b/gi, '')
      .replace(/\d+(?:\.\d+)?\s*(?:%|L(?:\/min)?|lpm)?/gi, '').replace(/[\s(),/:：;=-]|\uFFFD/g, '');
    return rest === '';
  };
  /** 換掉段落裡的給氧狀態行（放在第一個狀態行的位置），沒有狀態行就加在段首；其他行不動 */
  function o2MergeInto(ta) {
    if (M.loading.has('tpr') || M.loading.has('orders')) return { why: '生命徵象或醫囑還在載入' };
    const o2 = view.o2Text();
    if (!o2.text) return { why: '沒有 SpO2 紀錄' };
    const lines = linesOf(ta);
    const b = block(lines, O2_HEAD);
    if (!b) return { why: 'note 裡沒有 [O2]／[Resp] 段' };
    const cur = lines.slice(b.from, b.to);
    const hit = cur.map((l, i) => (o2Status(l) ? i : -1)).filter((i) => i >= 0);
    if (hit.length === 1 && cur[hit[0]].trim() === o2.text) return { why: '[O2] 已經是最新的' };
    // 第一個狀態行之前的都是手寫的行，新的一行放在它們後面；其他狀態行拿掉
    const at = hit.length ? hit[0] : 0;
    const rest = cur.filter((_, i) => !hit.includes(i));
    lines.splice(b.from, b.to - b.from, ...rest.slice(0, at), o2.text, ...rest.slice(at));
    const top = ta.scrollTop;
    typeInto(ta, 0, ta.value.length, lines.join('\n'));
    ta.scrollTop = top;
    return { text: o2.text, from: o2.from, when: o2.when, swapped: hit.length > 0 };
  }
  const o2Msg = (r) => `${r.swapped ? '換成' : '填入'} ${r.when} 的 ${r.text}${r.from === '醫囑' ? '，裝置依醫囑' : r.from === '流量' ? '，依流量推測 HFNC' : ''}`;
  function o2Merge() {
    const ta = (shown(picked) && linesOf(picked).some((l) => O2_HEAD.test(l)) && !picked.readOnly && !picked.disabled ? picked : null) || fields().find((t) => linesOf(t).some((l) => O2_HEAD.test(l)) && !t.readOnly && !t.disabled);
    if (!ta) { view.say('note 裡沒有 [O2]／[Resp] 段', 'warn'); return; }
    const r = o2MergeInto(ta);
    view.say(r.why || `已更新${where(ta)} [O2]：${o2Msg(r)}（Ctrl+Z 可復原；還沒存檔）`, r.why ? 'warn' : 'done');
  }

  /* ---------- [Nutrition]：膳食醫令＋今天的含糖點滴與靜脈營養（和交班單同一套寫法） ---------- */
  // 只加不刪：已經有的那一行不動；同一種點滴（品名相同）劑量或頻率變了就換掉那一行；「IV ≈N kcal/d」總和換成新的；其餘接在段尾
  const NUTRI_HEAD = /^\s*\[(?:Nutrition|Nutri|Diet|營養|飲食)\]/i;
  const nutriItems = () => PNW_HANDOFF_CORE.nutritionLines(M.diet, (M.meds && M.meds.today) || []);
  const nutriKey = (l) => { const t = String(l).replace(/^\s*[-.•*]\s*/, '').trim(); return /^IV\s*≈/i.test(t) ? 'IV≈' : /^[A-Za-z]/.test(t) ? t.split(/\s+\d/)[0].toLowerCase().replace(/\s+/g, ' ') : ''; };
  const nutriMsg = (r) => [r.updated ? `更新 ${r.updated} 行` : '', r.added ? `新增 ${r.added} 行` : ''].filter(Boolean).join('、');
  function nutriMergeInto(ta) {
    if (M.loading.has('diet') || M.loading.has('meds')) return { why: '飲食醫令或給藥紀錄還在載入' };
    const want = nutriItems();
    if (!want.length) return { why: M.err.diet && M.err.meds ? '飲食醫令與給藥紀錄都抓不到' : '沒有飲食醫令，也沒有含糖點滴或靜脈營養' };
    const lines = linesOf(ta);
    let b = block(lines, NUTRI_HEAD);
    if (!b) return { why: 'note 裡沒有 [Nutrition] 段' };
    const norm = (x) => String(x).replace(/^\s*[-.•*]\s*/, '').replace(/\s+/g, ' ').trim().toLowerCase();
    let updated = 0, added = 0;
    for (const w of want) {
      const cur = lines.slice(b.from, b.to);
      if (cur.some((l) => norm(l) === norm(w))) continue;
      const k = nutriKey(w);
      const hit = k ? cur.findIndex((l) => nutriKey(l) === k) : -1;
      if (hit >= 0) { const l = lines[b.from + hit]; lines[b.from + hit] = (l.match(/^\s*(?:[-.•*]\s*)?/) || [''])[0] + w; updated++; }
      else { lines.splice(b.to, 0, w); b = { ...b, to: b.to + 1 }; added++; }
    }
    if (!updated && !added) return { why: '[Nutrition] 已經是最新的' };
    const top = ta.scrollTop;
    typeInto(ta, 0, ta.value.length, lines.join('\n'));
    ta.scrollTop = top;
    return { updated, added };
  }
  function nutriMerge() {
    const ta = (shown(picked) && linesOf(picked).some((l) => NUTRI_HEAD.test(l)) && !picked.readOnly && !picked.disabled ? picked : null) || fields().find((t) => linesOf(t).some((l) => NUTRI_HEAD.test(l)) && !t.readOnly && !t.disabled);
    if (!ta) { view.say('note 裡沒有 [Nutrition] 段', 'warn'); return; }
    const r = nutriMergeInto(ta);
    view.say(r.why || `已更新${where(ta)} [Nutrition]：${nutriMsg(r)}（Ctrl+Z 可復原；還沒存檔）`, r.why ? 'warn' : 'done');
  }

  /* ---------- 帶入列：游標停在哪一段，就把那一段用得到的資料放在工作畫面最上面 ---------- */
  const SEC_KIND = [
    [/^(?:Abx|Antibiotics?|抗生素)$/i, 'abx'], [/^Labs?$/i, 'lab'], [/^(?:Pathogens?|Cultures?|Cul|C\/S)$/i, 'pathogen'],
    [/^(?:Images?|CXR|CT|MRI|KUB|X-?ray|Echo|Sono|Imaging)$/i, 'image'], [/^(?:V\/S|VS|Vital signs?)$/i, 'vs'], [/^(?:Tubes?|Lines?|Catheters?|管路)$/i, 'tube'],
    [/^(?:Meds?|Medications?|用藥)$/i, 'med'], [/^(?:I\/O|IO)$/i, 'io'], [/^Events?$/i, 'event'], [/^(?:Nutrition|Nutri|Diet|營養|飲食)$/i, 'nutrition'],
    [/^(?:O2(?:\s+demand)?|Oxygen|Resp(?:iratory|iration)?|Ventilat(?:ion|or))$/i, 'o2'],
  ];
  /** 游標所在的段落：往上找最近的 [名稱] 標題（日期 [11/14] 不算）；碰到 ==…== 就停 */
  function sectionAt(ta) {
    const at = (pos.get(ta) || { s: ta.selectionStart }).s;
    const ls = ta.value.slice(0, at).replace(/\r/g, '').split('\n');
    for (let i = ls.length - 1; i >= 0; i--) {
      const m = ls[i].match(/^\s*\[([^\]\n]+)\]/);
      if (m && !/^\d{1,2}\/\d{1,2}$/.test(m[1].trim())) return m[1].trim();
      if (/^\s*={2,}/.test(ls[i])) return '';
    }
    return '';
  }
  const kindOf = (name) => { for (const [re, k] of SEC_KIND) if (re.test(name)) return k; return ''; };
  const notebookOf = (t) => !!t && /^\s*==\s*Timeline\s*==\s*$/im.test(t.value);
  function mergeSection(spec, list, what) {
    const ta = shown(picked) ? picked : null;
    if (!ta || ta.readOnly || ta.disabled) { view.say('先在要補的欄位裡點一下', 'warn'); return; }
    const r = datedMergeInto(ta, list(), spec, ta.id !== ED);
    view.say(r.added || r.updated || r.moved ? `已補進${where(ta)} ${spec.name}：${datedMsg(r, what)}（Ctrl+Z 可復原；還沒存檔）` : r.why, r.added || r.updated || r.moved ? 'done' : 'warn');
  }
  function ctxModel(ta) {
    if (notebookOf(ta)) return eventModel(ta);
    const sec = sectionAt(ta);
    let kind = kindOf(sec);
    if (!kind && !sec) kind = /txbObject$|PhysicalExamAndAssessment$/.test(ta.id) ? 'vs' : /BSIBundle$/.test(ta.id) ? 'tube' : '';
    const vs = view.vsText(), tubes = view.tubesText();
    switch (kind) {
      case 'abx': { const a = view.abxItems(); return a.items.length ? { title: '[Abx]', items: [{ label: '更新 [Abx]', act: abxMerge, main: true, tip: '已經寫的那一行換成最新的劑量與天數，「| Emp. for PnA」這類說明保留；還在用但沒寫的補上' }, { label: '整個住院期間', text: a.all }, ...a.items] } : { title: '[Abx]', hint: M.loading.has('abx') ? '抗生素載入中…' : '這次住院沒有抗生素紀錄' }; }
      case 'lab': return { title: '[Lab]', items: [{ label: '補進 [Lab]（照日期排）', act: labMerge, main: true, tip: '把 [Lab] 最後日期之後的新結果（或在 Lab 表頭勾的抽血日）照日期插進表格' }, { label: '新抽血日的表格', text: () => view.labNewText().text }], hint: '要補較早的日子：在右邊 Lab 表頭「帶入」勾那一天' };
      case 'pathogen': { const es = pathogenEntries(); return { title: '[Pathogen]', items: [{ label: '補進 [Pathogen]', act: () => mergeSection(PATHOGEN, pathogenEntries, '結果'), main: true }, ...es.slice(-14).map((e) => ({ label: `${e.md} ${e.body || `${e.title}: ${e.text}`}`, text: `<${e.md}> ${e.body || `${e.title}: ${e.text}`}` }))] }; }
      case 'image': { const es = imageEntries(); const all = (M.pacs || []).slice(0, 8).map((p) => ({ label: `${mdOf(p.ms)} ${p.title}`, text: `<${mdOf(p.ms)}> ${p.title}: ${(p.imp || '').slice(0, 600)}` })); return { title: '[Image]', items: [{ label: '補進 [Image]', act: () => mergeSection(IMAGE, imageEntries, '報告'), main: true }, ...all], hint: es.length ? '' : '上一篇之後沒有新的影像' }; }
      case 'vs': return { title: 'V/S', items: [vs.text && { label: `V/S（${vs.when.trim()}）`, text: vs.text, main: true }, { label: 'I/O', text: () => view.ioText() }].filter(Boolean) };
      case 'tube': return tubes.n ? { title: '管路', items: [{ label: '更新管路', act: tubeMerge, main: true, tip: '已經寫的那一行換成最新的「since MM/DD (Dn)」，手寫的部位、說明保留；沒寫的接在段尾；HIS 已經沒有的不刪，狀態列會提' }, { label: `全部 ${tubes.n} 條`, text: tubes.text }, ...tubes.lines] } : { title: '管路', hint: M.loading.has('tubes') ? '管路載入中…' : '沒有留置管路紀錄' };
      case 'med': { const ms = view.medItems(); return { title: '[Meds]', items: [ms.length && { label: `全部 ${ms.length} 項`, text: ms.map((m) => m.text).join('\n'), main: true }, ...ms].filter(Boolean) }; }
      case 'io': return { title: 'I/O', items: [{ label: 'I/O 近 4 天', text: () => view.ioText(), main: true }] };
      case 'nutrition': { const ls = nutriItems(); return ls.length ? { title: '[Nutrition]', items: [{ label: '更新 [Nutrition]', act: nutriMerge, main: true, tip: '飲食醫令與今天的含糖點滴、PPN／TPN：沒寫的接在段尾，同一種點滴劑量或頻率變了就換掉那一行；其他手寫的不動' }, { label: '全部', text: ls.join('\n') }, ...ls.map((l) => ({ label: l, text: l }))] } : { title: '[Nutrition]', hint: M.loading.has('diet') || M.loading.has('meds') ? '飲食醫令與給藥紀錄載入中…' : '沒有飲食醫令，也沒有含糖點滴或靜脈營養' }; }
      case 'o2': { const o = view.o2Text(); return o.text ? { title: '[O2]', items: [{ label: '更新 [O2]', act: o2Merge, main: true, tip: '給氧狀態那一行換成最近一筆 SpO2 的裝置、設定與 SpO2（時間軸有選時間點就用那個時間）；手寫的其他行不動' }, { label: `${o.when}${o.from === '醫囑' ? '（裝置依醫囑）' : ''}`, text: o.text }] } : { title: '[O2]', hint: M.loading.has('tpr') ? '生命徵象載入中…' : '沒有 SpO2 紀錄' }; }
      case 'event': return { title: '[Event]', hint: '寫好、存檔之後打開左上角的筆記「Timeline; Course」，這裡會出現「接上 [Event]」' };
      default: return null;
    }
  }
  let trayOpen = false;
  function updateCtx() {
    if (trayOpen) return;
    const ta = shown(picked) ? picked : null;
    let model = null;
    try { model = ta ? ctxModel(ta) : null; } catch (e) { console.warn('[pn-workspace] 帶入列', e); }
    view.showCtx(model);
  }

  /* ---------- [Event] → 左上角筆記「Timeline; Course」的 ==Timeline== 底下 ---------- */
  // 腳本不存筆記：只把文字放進筆記的文字框，使用者自己按筆記的儲存
  const EVH = /^\s*[-‧•]\s*\d{1,2}\/\d{1,2}\b/;               // 一筆事件的開頭：「- 12/02 …」
  const norm = (x) => String(x).replace(/\s+/g, ' ').trim();
  let evCap = null;                                           // 最近在 note 裡看到的 [Event] 段：{ text, at }
  function eventText(text) {
    const lines = String(text || '').replace(/\r/g, '').split('\n');
    const head = lines.findIndex((l) => /^\s*(?:A:\s*)?\[Events?\]\s*$/i.test(l));
    if (head < 0) return '';
    let to = head + 1;
    while (to < lines.length && !SEC_HEAD.test(lines[to]) && !/^(?:#\d+ |  [AP]: )/.test(lines[to])) to++;
    while (to > head + 1 && !lines[to - 1].trim()) to--;
    return lines.slice(head + 1, to).join('\n');
  }
  function captureEvent(t) {
    if (!t || notebookOf(t)) return;
    const ev = eventText(t.value);
    if (ev.trim()) evCap = { text: ev, at: (+new Date()) };
  }
  /** [Event] 段切成一筆一筆：{ head, body }。開頭不是「- MM/DD」的行併進上一筆 */
  function eventGroups(text) {
    const out = [];
    for (const l of String(text).split('\n')) {
      if (EVH.test(l) || (!out.length && l.trim())) out.push({ head: l, body: [] });
      else if (out.length) out[out.length - 1].body.push(l);
    }
    for (const g of out) while (g.body.length && !g.body[g.body.length - 1].trim()) g.body.pop();
    return out;
  }
  /** 算出接上之後的筆記：已經有的那一筆只補缺的細節行，沒有的整筆接在 ==Timeline== 最後一行下面 */
  function eventMerge(nbText, groups) {
    const lines = nbText.replace(/\r/g, '').split('\n');
    const t = lines.findIndex((l) => /^\s*==\s*Timeline\s*==\s*$/i.test(l));
    if (t < 0) return null;
    let e = t + 1; while (e < lines.length && !/^\s*==[^=].*==\s*$/.test(lines[e])) e++;
    let end = e; while (end > t + 1 && !lines[end - 1].trim()) end--;
    let added = 0, extended = 0;
    for (const g of groups) {
      let hi = -1; for (let i = t + 1; i < end; i++) if (norm(lines[i]) === norm(g.head)) { hi = i; break; }
      if (hi < 0) { lines.splice(end, 0, g.head, ...g.body); end += 1 + g.body.length; added++; continue; }
      let he = hi + 1; while (he < end && !EVH.test(lines[he])) he++;
      while (he > hi + 1 && !lines[he - 1].trim()) he--;
      const have = new Set(lines.slice(hi + 1, he).map(norm).filter(Boolean));
      const miss = have.size ? g.body.filter((l) => l.trim() && !have.has(norm(l))) : g.body;
      if (miss.some((l) => l.trim())) { lines.splice(he, 0, ...miss); end += miss.length; extended++; }
    }
    return { text: lines.join('\n'), added, extended };
  }
  let evFetch = null;                                         // 沒在這頁看到 [Event] 時，去讀最新一篇 note
  function eventSource() {
    if (evCap) return evCap.text;
    if (!evFetch) {
      evFetch = S.latestNote().then((r) => { const ev = r ? eventText(r.text) : ''; if (ev.trim() && !evCap) evCap = { text: ev, at: (+new Date()), from: r.n }; return ev; })
        .catch(() => '').finally(() => setTimeout(updateCtx, 0));
    }
    return '';
  }
  function eventModel(nb) {
    const src = eventSource();
    if (!src.trim()) return { title: '筆記', hint: evFetch && !evCap ? '找 [Event] 中…（讀最新一篇 note）' : '這次沒有在 note 裡看到 [Event] 段' };
    const r = eventMerge(nb.value, eventGroups(src));
    if (!r) return { title: '筆記', hint: '這篇筆記沒有 ==Timeline== 這一行' };
    const n = r.added + r.extended;
    return { title: '筆記 Timeline', items: n ? [{ label: `接上 [Event]（新 ${r.added} 筆${r.extended ? `、補細節 ${r.extended} 筆` : ''}）`, act: () => eventApply(nb), main: true, tip: '接在 ==Timeline== 最後一行下面；已經有的不重複加。不會存檔' }] : [], hint: n ? (evCap && evCap.from ? `來源：${mdOf(evCap.from.ms)} 的 note` : '來源：剛才 note 的 [Event]') : '[Event] 的內容都已經在 Timeline 裡了' };
  }
  function eventApply(nb) {
    if (!nb.isConnected || nb.readOnly || nb.disabled) { view.say('筆記目前不能編輯', 'warn'); return; }
    const r = eventMerge(nb.value, eventGroups(eventSource()));
    if (!r || !(r.added + r.extended)) { view.say('沒有可以接上的事件', 'warn'); return; }
    const top = nb.scrollTop;
    typeInto(nb, 0, nb.value.length, r.text);
    nb.scrollTop = top;
    view.say(`已接到 ==Timeline==：新 ${r.added} 筆${r.extended ? `、補細節 ${r.extended} 筆` : ''}（Ctrl+Z 可復原；請自己按筆記的儲存）`, 'done');
    updateCtx();
  }

  /* ---------- 交班匣：每位病人最新的 note＋目前資料，最後一次複製全部貼給 Codex ---------- */
  // 存在這台電腦瀏覽器的 localStorage（跨分頁共用），20 小時後自動丟掉；按「清空」立刻刪除
  const TRAY = 'pnw.tray', TRAY_TTL = 20 * 3600e3;
  function trayGet() {
    let v = {}; try { v = JSON.parse(localStorage.getItem(TRAY) || '{}') || {}; } catch (e) { v = {}; }
    const now = (+new Date());
    for (const k of Object.keys(v)) if (!(now - v[k].at < TRAY_TTL)) delete v[k];
    return v;
  }
  function traySet(v) { try { if (Object.keys(v).length) localStorage.setItem(TRAY, JSON.stringify(v)); else localStorage.removeItem(TRAY); } catch (e) { view.say('交班匣存不進瀏覽器：' + ((e && e.message) || e), 'warn'); } view.setTrayN(Object.keys(v).length); }
  const onStorage = (e) => { if (e.key === TRAY) { view.setTrayN(Object.keys(trayGet()).length); if (trayOpen) showTray(); } };
  window.addEventListener('storage', onStorage);
  const bedKey = (b) => String(b || '').split('-').map((x) => (/^\d+$/.test(x) ? x.padStart(4, '0') : x.padStart(6, ' '))).join('-');
  async function trayAdd() {
    if (M.loading.size) { view.say('資料還在載入，等狀態列顯示「資料已更新」再按一次', 'warn'); return; }
    view.say('讀最新一篇 note…');
    let note = null, err = '';
    try { note = await S.latestNote(); } catch (e) { err = (e && e.message) || String(e); }
    const d = new Date(), today = `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    const [ward, room, bed] = String(P.bed || '').split('-');
    const sec = (name, body) => (String(body || '').trim() ? `[${name}]\n${String(body).trim()}` : '');
    const vs = view.vsText(), a = view.abxItems();
    const pacs = (M.pacs || []).filter((p) => p.ms > (+new Date()) - 14 * DAY).reverse().map((p) => `<${mdOf(p.ms)}> ${p.title}: ${(p.imp || '').slice(0, 400)}`).join('\n');
    const nt = note ? `【最新 note】${mdOf(note.n.ms)} ${new Date(note.n.ms).toTimeString().slice(0, 5)} ${note.n.title}\n${note.text}` : `【最新 note】讀取失敗${err ? '：' + err : '（這次住院沒有 progress 類 note）'}`;
    const text = [
      `===== ${[ward, room, bed].filter(Boolean).join(' ')} ${P.name} ${P.chart} ${P.sex} ${P.age} 入院 ${P.adm} =====`,
      nt,
      `【工作畫面資料，${today} 擷取】`,
      sec('V/S', vs.text), sec('I/O', view.ioText()), sec('Abx', a.all),
      sec('Pathogen', window.PNLedger.pathoLines(pathogenEntries()).join('\n')),
      sec('Tube', view.tubesText().text), sec('Image', pacs), sec('Meds', view.medItems().map((m) => m.text).join('\n')),
      sec('Lab', view.labText()),
    ].filter(Boolean).join('\n\n');
    const v = trayGet();
    v[P.chart || P.acct] = { at: (+new Date()), bed: P.bed, name: P.name, text };
    traySet(v);
    view.say(`已收進交班匣：${P.bed} ${P.name}${note ? '' : '（⚠ note 沒讀到，只有工作畫面資料）'}，目前 ${Object.keys(v).length} 位`, note ? 'done' : 'warn');
    showTray();
  }
  function trayText(v) {
    const list = Object.values(v).sort((x, y) => bedKey(x.bed).localeCompare(bedKey(y.bed)));
    return `以下是 ${list.length} 位病人的最新資料，請依交班單規則更新各自那一列（同一位病人只更新、不重複新增）。\n\n` + list.map((x) => x.text).join('\n\n\n');
  }
  async function trayCopy() {
    const v = trayGet(), n = Object.keys(v).length;
    if (!n) { view.say('交班匣是空的：先在每位病人的病程頁按「加入這位病人」', 'warn'); return; }
    const text = trayText(v);
    const ok = await copyText(text);
    view.say(ok ? `已複製 ${n} 位病人（${text.length} 字），到 Codex 貼上就好` : '複製失敗：瀏覽器不讓寫剪貼簿，再按一次試試', ok ? 'done' : 'warn');
  }
  function showTray() {
    trayOpen = true;
    const v = trayGet(), list = Object.values(v).sort((x, y) => bedKey(x.bed).localeCompare(bedKey(y.bed)));
    const mine = !!v[P.chart || P.acct];
    view.showCtx({ title: `交班匣 ${list.length} 位`, items: [
      { label: mine ? '更新這位病人' : '加入這位病人', act: trayAdd, main: true, tip: '讀最新一篇 note（含 PAP），加上 V/S、I/O、Abx、培養、管路、影像、用藥與 Lab' },
      list.length && { label: `複製全部 ${list.length} 位`, act: trayCopy, tip: '照床號排好，複製成一段文字，到 Codex 貼一次' },
      mine && { label: '移出這位', act: () => { const w = trayGet(); delete w[P.chart || P.acct]; traySet(w); showTray(); } },
      list.length && { label: '清空', act: () => { traySet({}); view.say('交班匣已清空', 'done'); showTray(); } },
      { label: '關閉', act: () => { trayOpen = false; view.showCtx(null); updateCtx(); } },
    ].filter(Boolean), hint: list.length ? list.map((x) => `${x.bed} ${x.name}`).join('、') : '還沒有病人' });
  }
  function toggleTray() { if (trayOpen) { trayOpen = false; view.showCtx(null); updateCtx(); } else showTray(); }
  /** 寫剪貼簿：先用 Clipboard API，不行再用 execCommand('copy') */
  async function copyText(text) {
    try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; } } catch (e) { /* 改用舊方法 */ }
    const ta = document.createElement('textarea');
    ta.id = 'pnwclip'; ta.value = text; ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;width:10px;height:10px;opacity:0';
    document.documentElement.appendChild(ta);
    const keep = document.activeElement;
    typing = true;
    try { ta.select(); return document.execCommand('copy'); } catch (e) { return false; } finally { ta.remove(); typing = false; if (keep && keep.focus) keep.focus(); }
  }

  /* ---------- 抓資料 ---------- */
  const KEYS = ['notes', 'tpr', 'io', 'labs', 'pending', 'abx', 'orders', 'nursing', 'handoff', 'pacs', 'pacsList', 'tubes', 'meds', 'diet'];
  function pickBase(notes) {
    if (!notes.length) return NaN;
    const today = HIS.dayStart((+new Date()));
    // 最新一篇是今天寫的（多半就是正在寫的這篇）→ 往前找昨天以前的那篇
    const prev = notes.find((n) => n.ms < today);
    return notes[0].ms >= today && prev ? prev.ms : notes[0].ms;
  }
  // 各來源各自載入、各自更新畫面。span：目前抓了幾天（時間軸或 Lab 的天數調大時只重抓需要的那幾個來源）
  let loadSeq = 0, S = HIS.sources(P), tLoad = 0;
  // 培養與病原檢驗抓到入院前 7 天（急診）為止，最少 14 天、最多 60 天：[Pathogen] 要整個住院的
  // （使用者 2026-12-14：6-1 住了七週，只抓 14 天時 11 月的 B/C、U/C 都帶不進來）。Lab 表格與 pending 照舊 14 天
  const admMs0 = HIS.tsOf(P.adm ? P.adm + ' 00:00' : '');
  const span = { vit: 7, lab: 14, patho: fin(admMs0) ? Math.max(14, Math.min(60, Math.ceil(((+new Date()) - admMs0) / DAY) + 8)) : 14 };
  const seqOf = {};
  function part(key, fn, apply) {
    const my = (seqOf[key] = (seqOf[key] || 0) + 1), gen = loadSeq;
    const live = () => seqOf[key] === my && gen === loadSeq;
    M.loading.add(key); delete M.err[key];
    return (async () => {
      try { const v = await fn(); if (live()) apply(v); } catch (e) { if (live()) M.err[key] = (e && e.message) || String(e); }
      if (!live()) return;
      M.loading.delete(key);
      view.render();
      if (!M.loading.size) {
        const bad = Object.keys(M.err);
        view.say(bad.length ? `${bad.length} 個來源抓取失敗（${bad.join('、')}），其餘已更新` : `資料已更新（${(((+new Date()) - tLoad) / 1000).toFixed(1)} 秒）· 插入後記得自己按 HIS 的暫存`, bad.length ? 'warn' : '');
      }
    })();
  }
  const PARTS = {
    notes: () => part('notes', S.notes, (v) => { M.notes = v; if (!fin(M.base) || !v.some((n) => n.ms === M.base)) M.base = pickBase(v); }),
    tpr: () => part('tpr', async () => {
      // 多天查詢（生命徵象頁的介面）不帶病人識別；近兩天的來源（OuterData）有帶。兩邊都抓，拿重疊的時段互相比對：
      // 對不上就表示多天查詢回的可能是別的病人（例如同時開了另一位的生命徵象頁），整份捨棄只用近兩天的
      const outerP = S.vitalsOuter().catch(() => null);
      let multi = null, note = '';
      try { multi = await S.tpr(span.vit); } catch (e) { note = (e && e.message) || String(e); }
      const outer = await outerP;
      if (multi && outer && outer.length) {
        const cmp = outer.filter((o) => o.temp != null || o.hr != null || o.sys != null);
        const same = (o, v) => Math.abs(v.t - o.t) <= 60000 && ((o.temp != null && v.temp === o.temp) || (o.hr != null && v.hr === o.hr) || (o.sys != null && v.sys === o.sys));
        const hit = cmp.filter((o) => multi.vitals.some((v) => same(o, v))).length;
        M.vitalsCheck = `${hit}/${cmp.length}`;
        if (cmp.length >= 2 && hit / cmp.length < 0.5) { note = `多天查詢回來的數值和這位病人近兩天的紀錄對不上（${hit}/${cmp.length}），已捨棄`; multi = null; }
      }
      if (multi) return { vitals: multi.vitals, weights: multi.weights, extra: multi.extra || null, note: '' };
      if (outer) return { vitals: outer, weights: [], extra: null, note: note || '多天查詢失敗' };
      throw new Error(note || '生命徵象抓取失敗');
    }, (v) => { M.vitals = v.vitals; M.weights = v.weights; M.vsx = v.extra; M.vitalsNote = v.note || ''; if (v.note) console.warn('[pn-workspace] 生命徵象只有近 2 天：', v.note); }),
    io: () => part('io', () => S.io(span.vit), (v) => { M.io = v; }),
    labs: () => part('labs', () => S.labs(span.lab, { pathoDays: span.patho }), (v) => { M.labs = v; M.micro = v.micro; }),
    pending: () => part('pending', S.pending, (v) => { M.pending = v; }),
    abx: () => part('abx', S.abx, (v) => { M.abx = v; }),
    orders: () => part('orders', S.orders, (v) => { M.orders = v; }),
    nursing: () => part('nursing', S.nursing, (v) => { M.nursing = v; }),
    handoff: () => part('handoff', S.handoff, (v) => { M.handoff = v; }),
    pacs: () => part('pacs', S.pacs, (v) => { M.pacs = v; }),
    pacsList: () => part('pacsList', () => S.pacsList(30), (v) => { M.pacsList = v; }),
    tubes: () => part('tubes', S.tubes, (v) => { M.tubes = v; }),
    diet: () => part('diet', S.diet, (v) => { M.diet = v; }),
    // 給藥紀錄至少抓昨天和今天（用藥清單每一列要畫兩天的給藥格）
    meds: () => part('meds', () => S.mar(Math.min(fin(M.base) ? M.base : (+new Date()), (+new Date()) - DAY)), (v) => { M.meds = v; }),
  };
  async function load() {
    loadSeq++;
    S = HIS.sources(P);
    M.now = (+new Date()); M.err = {}; M.loading = new Set(KEYS);
    tLoad = (+new Date());
    view.say('抓資料中…'); view.render();
    const pNotes = PARTS.notes();
    for (const k of KEYS) if (k !== 'notes' && k !== 'meds') PARTS[k]();
    await pNotes;
    PARTS.meds();
  }
  // 天數調大、超過已經抓的範圍時才重抓
  function need(kind, days, keys, label) {
    if (days <= span[kind]) return;
    span[kind] = days; tLoad = (+new Date());
    view.say(`${label}改抓近 ${days} 天…`);
    keys.forEach((k) => PARTS[k]());
    view.render();
  }

  const view = PNW_VIEW.create(root, M, {
    insert, labMerge, tubeMerge, fillAll, toggleFit, tray: toggleTray,
    reload: () => load(),
    needVitals: (days) => need('vit', days, ['tpr', 'io'], '生命徵象與 I/O'),
    needLabs: (days) => need('lab', days, ['labs'], '檢驗'),
    hide: (v) => { hidden = v; setPref('hidden', v ? '1' : '0'); layout(); fitAll(); },
    // 拖工作畫面左緣：w 是新的寬度（px），0 表示回到預設；done＝放開滑鼠
    setDockW: (w, done) => { setPref('dockW', String(w ? Math.round(w) : 0)); layout(); if (done) fitAll(); },
    toggleList: () => { const off = document.documentElement.classList.contains('pnw-nolist'); listMode = off ? 'show' : 'hide'; layout(); },
    setBase: (ms) => {
      M.base = ms; view.render();
      PARTS.meds();
    },
  });

  // UpdatePanel 會把文字框整個換掉：出現時把編輯區捲到最上面
  let hadEditor = false, moTimer = 0;
  const onDom = () => {
    const all = fields();
    const has = all.length > 0;
    fitAll();
    for (const t of all) captureEvent(t);
    if (picked && !shown(picked)) picked = null;
    updateCtx();
    if (has !== hadEditor) {
      hadEditor = has; layout();
      if (has && !hidden) { const pnl = all[0].closest('[id*="Pnl"]') || all[0]; pnl.scrollIntoView({ block: 'start' }); }
    }
  };
  // 文字框平常就在頁面裡、只是面板沒顯示，所以除了節點增減，也要看 style／class 的變化
  const mo = new MutationObserver(() => { clearTimeout(moTimer); moTimer = setTimeout(onDom, 120); });
  mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });

  view.setFit(fitOn); view.setTrayN(Object.keys(trayGet()).length);
  layout(); onDom();
  load();
  const destroy = () => {
    loadSeq++; mo.disconnect(); clearTimeout(moTimer);
    window.removeEventListener('resize', onResize);
    clearTimeout(ctxTimer);
    CARET_EVENTS.forEach((ev) => document.removeEventListener(ev, saveCaret, true));
    window.removeEventListener('storage', onStorage);
    for (const t of document.querySelectorAll('textarea[data-pnw-h]')) { t.style.height = t.dataset.pnwS || ''; t.style.boxSizing = t.dataset.pnwB || ''; delete t.dataset.pnwH; }
    for (const t of document.querySelectorAll('textarea.pnw-fold')) t.classList.remove('pnw-fold');
    host.remove(); style.remove();
    document.documentElement.classList.remove('pnw-on', 'pnw-nolist');
    document.documentElement.style.removeProperty('--pnw-w');
  };
  // 試跑「補進 [Lab]」＋[Pathogen]：用一份文字的複本，不碰頁面上的欄位（院內驗證用）
  // bsi：當成結構化 note 的 Assessment of Catheterization 欄（只跑管路）
  function dryRun(text, { bsi = false } = {}) {
    const ta = { __dry: true, value: String(text || ''), id: bsi ? 'dryBSIBundle' : 'dry', scrollTop: 0, readOnly: false, disabled: false, setSelectionRange() {} };
    if (bsi) { const tube = tubeMergeInto(ta); return { tube, text: ta.value }; }
    const lab = labMergeInto(ta);
    const pa = datedMergeInto(ta, pathogenEntries(), PATHOGEN, true);
    const o2 = o2MergeInto(ta);
    const tube = tubeMergeInto(ta);
    return { lab, pa, o2, tube, text: ta.value };
  }
  window.__pnw = { M, destroy, dryRun, src: () => S, imagePreview: () => imageEntries(), pathogenPreview: () => pathogenEntries(), reload: load, render: () => view.render(), debug: () => view.debug(), nameOf: fieldName, fields: () => fields().map((t) => ({ id: t.id, name: fieldName(t), ro: t.readOnly || t.disabled })), eventMerge, eventGroups, eventText, rowKey, trayText: () => trayText(trayGet()), abxMerge, version: '0.8.2' };
})();
