// 病房清單（OpenWard.aspx）的「全病房交班單」：勾好的病人（沒勾就全部）逐一讀 HIS，整理成格式統一的交班單，
// 複製成 Google Sheet 可以直接貼上的表格（每位一列、A–H 八欄）。只讀資料，不寫病歷。
// 欄位照使用者 2026/12 交班單的 12/04 版：A 基本資料、B 診斷、C Course、D Condition／影像／其他檢查、E 住院計畫、
// F Abx／Pathogen、G Lab、H Meds。每位病人的 Course 都另外產生 ChatGPT 指令（去識別），濃縮成言簡意賅的 timeline
// （只有敘述的順便轉成條列）；回覆貼回來後依內容雜湊記在這台電腦，同一段 course 下次不用再送。
(() => {
  'use strict';
  if (!/\/OpenWard\.aspx$/i.test(location.pathname)) return;
  if (window.top !== window) return;
  if (document.getElementById('pnw-ho-btn')) return;
  const HIS = PNW_HIS, C = PNW_HANDOFF_CORE;
  const DAY = 86400000;
  const txt = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const pad2 = (n) => String(n).padStart(2, '0');
  const md = (ms) => { const d = new Date(ms); return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`; };
  const hm = (ms) => { const d = new Date(ms); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
  const fin = Number.isFinite;
  const SESSION = new URLSearchParams(location.search).get('SESSION') || '';
  // v0.9.18 換名字：v0.9.17 逐日改寫（又長又雜）的暫存不再用
  const CACHE = 'pnw.handoff.course2';
  try { localStorage.removeItem('pnw.handoff.course'); } catch (e) { /* 刪不掉就算了 */ }
  const CACHE_TTL = 60 * DAY;

  /* ---------- 病人清單 ---------- */
  function personIds() {
    const pid = {};
    const ck = document.cookie.split('; ').find((c) => c.startsWith('Page_Session_InPatientPatientListSessionKey=')) || '';
    ck.slice(ck.indexOf('=') + 1).split('&').forEach((part) => {
      const i = part.indexOf('=');
      if (i < 0 || !/^Pat\d+$/.test(part.slice(0, i))) return;
      let v = part.slice(i + 1).replace(/%u([0-9a-f]{4})/gi, (m, h) => String.fromCharCode(parseInt(h, 16)));
      try { v = decodeURIComponent(v.replace(/\+/g, ' ')); } catch (e) { /* 保留原字串 */ }
      const id = (v.split('|')[1] || '').split('_');
      if (id.length >= 4) pid[id[id.length - 1].trim()] = id.slice(2, -1).join('_').trim();
    });
    return pid;
  }
  function patients() {
    const table = document.querySelector('[id$="DataGridAccountList"]');
    if (!table) throw new Error('找不到病人清單表格');
    const headRow = [...table.querySelectorAll('tr.tableTitle')].find((r) => r.closest('table') === table);
    const H = headRow ? [...headRow.cells].map((c) => c.textContent.replace(/\s+/g, '')) : [];
    const col = (re) => H.findIndex((h) => re.test(h));
    // 11D 的表頭是縮寫：姓名、性、齡、主治、住院（2026-12-06 看過）
    const iName = col(/^姓名$/), iSex = col(/^性(?:別)?$/), iAge = col(/^(?:年)?齡$/), iVS = col(/^主治/), iR = col(/^住院(?:醫師)?$|^R$/);
    const pid = personIds();
    const rows = [...table.querySelectorAll('tr')].filter((r) => r.closest('table') === table && r.querySelector('[id$="PatChartNo"]'));
    const checked = rows.filter((r) => r.querySelector('input[type=checkbox]:checked'));
    return { all: rows.length, checked: checked.length, list: (checked.length ? checked : rows).map((r) => {
      const g = (s) => txt(r.querySelector(`[id$="${s}"]`));
      const cell = (i) => (i >= 0 && r.cells[i] ? txt(r.cells[i]) : '');
      const acct = ((r.querySelector('[id$="NEWSLabel"]') || { getAttribute: () => '' }).getAttribute('caseno') || '').trim();
      const sex = cell(iSex);
      return {
        name: cell(iName), ward: g('WardLabel'), room: g('RoomLabel'), bed: g('BedLabel'), chart: g('PatChartNo'), acct,
        personId: pid[acct] || '', adm: (r.innerText.match(/\d{4}\/\d{2}\/\d{2}/) || [''])[0],
        sex: /^男|^M/i.test(sex) ? 'M' : /^女|^F/i.test(sex) ? 'F' : sex, age: cell(iAge), vs: cell(iVS), r: cell(iR), SESSION,
      };
    }), headers: H };
  }

  /* ---------- 一位病人 ---------- */
  const STRUCT = ['progress', 'weekly', 'onservice', 'offservice'];
  const settle = async (p) => { try { return { v: await p }; } catch (e) { return { err: (e && e.message) || String(e) }; } };
  const REST = ['labs', 'abx', 'mar', 'pacs', 'pacsList', 'tubes', 'vit', 'diet', 'orders', 'pending'];
  // 分兩段讀（使用者 2026-12-10：「交班複製」點了要很久）。第一段只讀 note 與筆記，Course 的 ChatGPT 指令就能先複製；
  // 檢驗、用藥、影像這些慢的放第二段，等 ChatGPT 回覆的時候在背景讀
  const baseOf = (p) => {
    const d = { p, S: HIS.sources({ ...p, ward: p.ward }), now: (+new Date()), admMs: HIS.tsOf(p.adm + ' 00:00'), took: {} };
    for (const k of REST) d[k] = {};
    return d;
  };
  async function collectNotes(p, d = baseOf(p)) {
    const t0 = performance.now();
    const { S } = d;
    const [notes, nb] = await Promise.all([settle(S.notes(30)), settle(S.notebooks())]);
    const list = notes.v || [];
    const pick = (f) => list.find(f);
    const latestStruct = pick((n) => STRUCT.includes(n.type));
    const latestFree = pick((n) => n.type === 'blank');
    const latestBrief = pick((n) => n.type === 'offservice' || n.type === 'weekly');
    const adm = pick((n) => n.type === 'admission');
    const want = [...new Set([latestStruct, latestFree, latestBrief, adm].filter(Boolean))];
    const parts = new Map();
    await Promise.all(want.map(async (n) => { const r = await settle(S.noteParts(n)); parts.set(n, r.v || { content: '', brief: '', pap: [], err: r.err }); }));
    d.took.notes = performance.now() - t0;
    return Object.assign(d, { notes, nb, latestStruct, latestFree, latestBrief, adm, parts });
  }
  async function collectRest(d, keys = REST) {
    const { S, now, admMs } = d;
    const labDays = fin(admMs) ? Math.min(45, Math.max(14, Math.ceil((now - admMs) / DAY) + 2)) : 14;
    const ask = { labs: () => S.labs(labDays), abx: () => S.abx(), mar: () => S.mar(now), pacs: () => S.pacs(), pacsList: () => S.pacsList(21), tubes: () => S.tubes(), vit: () => S.vitalsOuter(), diet: () => S.diet(), orders: () => S.orders(), pending: () => S.pending() };
    await Promise.all(keys.map(async (k) => { const t0 = performance.now(); d[k] = await settle(ask[k]()); d.took[k] = performance.now() - t0; }));
    return d;
  }
  const collect = async (p) => collectRest(await collectNotes(p));

  /* ---------- 整理成八欄 ---------- */
  const dayNo = (start, now) => Math.round((HIS.dayStart(now) - HIS.dayStart(start)) / DAY) + 1;
  const numOf = (ms) => { const d = new Date(ms); return (d.getMonth() + 1) * 100 + d.getDate(); };
  const sec = (name, body) => (String(body || '').trim() ? `[${name}]\n${String(body).trim()}` : '');
  const join = (...xs) => xs.filter((x) => String(x || '').trim()).join('\n\n');
  const VASO = /norepinephrine|levophed|epinephrine|bosmin|dopamine|dobutamine|vasopressin|pitressin|milrinone|phenylephrine|terlipressin|glypressin/i;
  const isVaso = (m) => !/^(?:PO|SL|IH|TOP|EXT)/i.test(m.route || '') && (VASO.test(`${m.name} ${m.generic}`) || m.atc.some((c) => /^C01C[AE]|^H01BA0[14]/.test(c)));
  // 藥歷的「抗生素」分類也有 Plaquenil、Salazine 這類風濕免疫用藥（his.js 已先排除）；給藥紀錄有 ATC 時再排除 P01B（抗瘧藥）
  const notAbx = (a, today) => /plaquenil|hydroxychloroquine|salazine|sulfasalazine|salazopyrin/i.test(`${a.name} ${a.generic}`) || today.some((m) => m.name.toLowerCase().includes(a.name.toLowerCase()) && m.atc.length && m.atc.every((c) => /^P01B/.test(c)));
  // 藥名去規格、含糖點滴與靜脈營養的認法與寫法：和病程頁的帶入共用（handoff-core.js）
  const { medName, isNutri } = C;
  // 護理紀錄的給氧「%,1.0L,Cannula」「-%,-L」→「1.0L Cannula」；只剩單位、沒有數字或設備的當作沒給氧
  const o2Text = (s) => String(s || '').split(/\s*,\s*/).map((x) => x.trim()).filter((x) => x && !/^-?(?:%|L|L\/min)?$/i.test(x)).join(' ');

  // 最近一筆 SpO2 的給氧：{ short: 'N/C 2L', long: 加上裝置從哪裡來的說明 }。裝置以紀錄為準，紀錄只有數字時用當時的給氧醫囑補，
  // 都沒有就寫沒記錄，不猜（判讀和工作畫面的給氧列同一份）
  function o2Info(vO, items, noOrders) {
    if (!vO) return { short: '', long: '' };
    const orders = C.o2Orders(items), raw = o2Text(vO.o2);
    if (!raw) {
      const o = C.o2OrderMain(orders, vO.t);
      return o && !o.prn && o.rank >= 5 ? { short: `醫囑 ${o.txt}`, long: `紀錄沒填給氧；醫囑 ${o.txt}` } : { short: 'RA', long: `RA（紀錄沒填給氧${o && !o.prn ? `；醫囑還有 ${o.txt}` : noOrders ? '，醫囑沒讀到' : ''}）` };
    }
    const s = C.o2Of({ t: vO.t, o2: raw }, orders);
    const why = s.from === '醫囑' ? '（裝置依醫囑）' : s.from === '流量' ? '（依流量推測）' : s.on && !s.dev && /\d/.test(s.txt) ? `（裝置沒記錄${noOrders ? '，醫囑沒讀到' : ''}）` : '';
    return { short: s.txt, long: s.txt + why };
  }

  function noteBlob(d, n) {
    const x = n && d.parts.get(n);
    if (!x) return { problem: '', ap: '', plan: '', content: '', brief: '' };
    return { problem: x.pap.map((r) => r.problem).join('\n'), ap: x.pap.map((r) => r.assessment + '\n' + r.plan).join('\n'), plan: x.pap.map((r) => r.plan).join('\n'), assess: x.pap.map((r) => r.assessment).join('\n'), content: x.content, brief: x.brief };
  }

  // opt.mine：「交班複製」做的自己的病人。和全病房同一套欄位與格式，另外 Course 前面放入院前的 presentation
  // （入摘的病史，交給 ChatGPT 濃縮）、入院兩週前的事件不略過、計畫不截短（使用者 2026-12-09）
  function build(d, opt = {}) {
    const { p, now } = d;
    const mine = !!opt.mine;
    const src = [];
    const S = noteBlob(d, d.latestStruct), F = noteBlob(d, d.latestFree), B = noteBlob(d, d.latestBrief), A = noteBlob(d, d.adm);
    // 結構化 note 與 free note 取比較新的那篇當「最新 note」
    const useFree = d.latestFree && (!d.latestStruct || d.latestFree.ms > d.latestStruct.ms) && /\[[A-Za-z]/.test(F.content);
    // admission note：「S：」「P：」與「臆斷(Tentative Diagnosis)」這些大標題換成段落標題；P 段就是計畫
    const Aview = C.admNorm(A.content);
    const aSecs = C.sections(Aview);
    const admP = ((aSecs.find((s) => s.h === 'P') || aSecs.find((s) => /Care Plan/i.test(s.h)) || { lines: [] }).lines.join('\n')).trim().slice(0, mine ? Infinity : 2500);
    const L = useFree ? { n: d.latestFree, body: F.content, plan: F.content }
      // A/P 前面加段落標題：沒加時會被併進 note 內容的最後一段（例如 [Code/Key person] 底下跑出整段 Plan）
      : d.latestStruct ? { n: d.latestStruct, body: S.content + '\n==Assessment/Plan==\n' + S.ap, plan: S.plan.trim() ? S.plan : S.ap }
        : { n: d.adm, body: Aview, plan: admP };
    const notesB = d.nb.v || [];

    /* A：基本資料 */
    const colA = [p.ward, p.room, p.bed, p.name, p.chart, p.sex, p.age, p.vs, p.r, p.adm].filter(Boolean).join(' ');

    /* B：診斷 */
    let colB = '';
    for (const [label, t] of [['最新 note', S.problem], ['free note', F.content], ['筆記', (notesB.find((n) => /\[Active\]/i.test(n.text)) || {}).text], ['admission note', Aview]]) {
      const dx = C.diagnosisOf(t || '');
      if (dx) { colB = dx; src.push('診斷：' + label); break; }
    }
    if (!colB && A.content) { const m = A.content.match(/(?:Impression|Diagnosis|Assessment)\s*[:：]?\s*\n([\s\S]{0,1500}?)(?:\n\s*\n\s*(?:Plan|Plans|Treatment)\b|$)/i); if (m) { colB = m[1].trim(); src.push('診斷：admission note Impression'); } }

    /* C：Course */
    const lists = [], tl = [];
    for (const n of notesB) {
      const whole = /time\s*line|course|event/i.test(n.title);
      const es = C.timelineOf(n.text, now, whole);
      if (es.length >= 2) { lists.push(es); tl.push(`筆記「${n.title}」`); }
    }
    for (const [label, n, body] of [['最新 note', L.n, L.body], ['Weekly/Off-service', d.latestBrief, B.brief + '\n' + B.ap]]) {
      if (!n) continue;
      const es = C.timelineOf(body, now, false);
      const briefEs = label !== '最新 note' ? C.entries(B.brief.split('\n'), now) : [];
      const all = [...es, ...(briefEs.length >= 3 ? briefEs : [])];
      if (all.length) { lists.push(all); tl.push(`${label} ${md(n.ms)}`); }
      if (label === '最新 note') { const te = C.todayEvent(body, n.ms); if (te.length) { lists.push(te); tl.push(`最新 note Today event ${md(n.ms)}`); } }
    }
    const scriptEs = C.mergeEntries(lists);
    // 敘述型：筆記裡的 Course/Summary 段落、Weekly/Off-service 的 Brief summary；都沒有就用 admission note 的病史
    const narr = [];
    for (const n of notesB) if (/course|summary|primary/i.test(n.title) && C.isNarrative(n.text)) narr.push(n.text);
    if (d.latestBrief && B.brief.trim().length > 150 && C.entries(B.brief.split('\n'), now).length < 3) narr.push(B.brief);
    const hpi = A.content ? C.hpiOf(A.content) : '';
    if (!mine && !narr.length && hpi.length > 100) narr.push(hpi);
    // 腳本整理得出 3 筆以上、而且最後一筆在最新 note 的一週內，就不用 ChatGPT
    const lastMs = scriptEs.length ? scriptEs[scriptEs.length - 1].ms : -Infinity;
    const fresh = scriptEs.length >= 3 && lastMs >= ((L.n && L.n.ms) || now) - 7 * DAY;
    let narrative = fresh ? '' : narr.join('\n\n').slice(0, 8000).trim();
    // 自己的病人：入摘的病史一律交給 ChatGPT 濃縮成 presentation，放在 timeline 最前面
    if (mine && hpi.length > 40) narrative = `【入院前】\n${hpi.slice(0, 4000)}` + (narrative ? `\n\n【住院經過】\n${narrative}` : '');

    /* D：Condition／影像／其他檢查 */
    const bk = C.bucket(L.body || '');
    // 各項取最後一筆有量的（同一時間不一定每項都有量）
    const vits = d.vit.v || [];
    const lastOf = (f) => [...vits].reverse().find(f);
    const vT = lastOf((x) => x.temp != null || x.hr), vB = lastOf((x) => x.sys), vO = lastOf((x) => x.spo2);
    const day24 = vits.filter((x) => x.t > now - DAY && x.temp);
    const tmax = day24.length ? Math.max(...day24.map((x) => x.temp)) : null;
    const at = (x) => `(${md(x.t)} ${hm(x.t)})`;
    // SpO2 那一行括號裡的給氧：交班單照紀錄原文；Codex 交班寫成裝置＋設定（見 o2Info）
    const vsLines = (o2) => [
      vT && [vT.temp != null && `T ${vT.temp}`, vT.hr && `P ${vT.hr}`, vT.rr && `R ${vT.rr}`].filter(Boolean).join(' ') + ' ' + at(vT),
      vB && `BP ${vB.sys}/${vB.dia}${vB.map ? ` (${vB.map})` : ''} ${vB === vT ? '' : at(vB)}`.trim(),
      vO && `SpO2 ${vO.spo2}%${o2 ? ` (${o2})` : ''} ${vO === vT || vO === vB ? '' : at(vO)}`.trim(),
      tmax != null && tmax >= 37.5 ? `Tmax(24h) ${tmax}` : '',
    ].filter(Boolean).join('\n');
    const vs = vsLines(vO && o2Text(vO.o2));
    const o2 = o2Info(vO, d.orders.v && d.orders.v.items, !!d.orders.err);
    const codexVs = join(sec('V/S', vsLines(o2.short)), sec('O2', vO ? `${o2.long} ${at(vO)}，SpO2 ${vO.spo2}%` : ''));
    const lastO2 = [...(d.vit.v || [])].reverse().find((x) => o2Text(x.o2));
    const today = (d.mar.v && d.mar.v.today) || [];
    const vaso = today.filter(isVaso);
    const tubes = (d.tubes.v || []).map((t) => `${t.name.replace(/[（(].*$/, '').trim() || t.name}${fin(t.since) ? ` since ${md(t.since)} (D${dayNo(t.since, now)})` : ''}`);
    const fromNote = (k) => (bk[k] || []).map((s) => s.replace(/^\[[^\]]*\]\n?/, '')).join('\n').trim();
    const pnRes = labsProcessed(d);
    // 影像（使用者 2026-12-09）：一般 X 光每種只留最近 3 次，名稱寫 CXR、KUB；CT、MRI、超音波這類整個住院期間都留，
    // 名稱寫 CT-Abdomen、CT-Brain。依類別分段（[CXR]、[CT]…），段內照日期排
    const imgFrom = (fin(d.admMs) ? d.admMs : now - 21 * DAY) - 2 * DAY;
    const imgs = [];
    for (const x of d.pacs.v || []) if (x.ms >= imgFrom) imgs.push({ ms: x.ms, md: md(x.ms), ...C.imgName(x.title), res: (x.imp || '').slice(0, 300) });
    for (const x of pnRes ? pnRes.image : []) { const m = String(x.md).match(/^(\d{1,2})\/(\d{1,2})/); imgs.push({ ms: m ? C.msOf(+m[1], +m[2], now) + DAY - 1 : now, md: x.md, ...C.imgName(x.title), res: 'pending' }); }
    imgs.sort((a, b) => a.ms - b.ms);
    const seenImg = new Set();
    const imgU = imgs.filter((x) => { const key = `${x.md}|${x.name}|${x.res}`; if (seenImg.has(key)) return false; seenImg.add(key); return true; });
    const imgKeep = imgU.filter((x, i) => !x.xray || imgU.slice(i + 1).filter((y) => y.xray && y.name === x.name).length < 3);
    // 依類別分段（使用者 2026-12-09）：[CXR]、[KUB] 底下名稱和類別一樣就不重寫，[CT] 底下寫 CT-Abdomen 這種
    const imgSecs = ['CXR', 'KUB', 'X-ray', 'CT', 'MRI', 'Sono', 'Echo', 'Image'].map((k) => sec(k, imgKeep.filter((x) => x.kind === k)
      .map((x) => `<${x.md}> ${x.name === k ? '' : x.name + ': '}${x.res}`).join('\n')));
    const colD = join(
      sec('V/S', vs),
      sec('PE', fromNote('pe').slice(0, 800)),
      sec('O2', [lastO2 && `${md(lastO2.t)} ${o2Text(lastO2.o2)}`, fromNote('o2')].filter(Boolean).join('\n')),
      sec('Cir', [...vaso.map((m) => `${medName(m.name)} ${m.dose} ${m.route} ${m.freq}`.replace(/\s+/g, ' ').trim()), fromNote('cir')].filter(Boolean).join('\n')),
      sec('Tube', tubes.join('\n') || (d.tubes.err ? '' : '-')),
      sec('Nutrition', [...C.nutritionLines(d.diet.v, today), fromNote('nutrition')].filter(Boolean).join('\n')),
      ...imgSecs,
      // [Code/Key person] 只有幾行：到第一個空行為止，後面接著寫的計畫不帶進來
      ...(bk.exam || []), ...(bk.code || []).map((s) => s.split(/\n[ \t]*\n/)[0].split('\n').slice(0, 6).join('\n')),
    );

    /* E：住院計畫（最新 note 裡不是資料類的段落，照原文） */
    const pb = C.bucket(L.plan || '');
    const colE = (pb.plan || []).join('\n\n') || (L.plan && !/\[[A-Za-z]/.test(L.plan) ? L.plan.trim().slice(0, mine ? Infinity : 3000) : '');

    /* F：Abx／Pathogen */
    const noteAbx = (bk.abx || []).join('\n');
    // 用／換的理由（使用者 2026-12-09）：先找 assessment、Weekly、筆記、入摘裡的抗生素清單（「Tazocin 11/28- emp. for HAP」），
    // 開始日要對得上；再來是 note [Abx] 的「|」；都沒有就從 note 的計畫與 Course 找提到這個藥的理由句
    // 筆記的 Course／Timeline／Event／Summary：前面都找不到理由時才翻
    const abxCourse = notesB.filter((n) => /course|time\s*line|event|summary/i.test(n.title)).map((n) => n.text);
    const abxTexts = [S.content + '\n' + S.ap, F.content, B.brief + '\n' + B.ap, ...notesB.map((n) => n.text), Aview];
    const abxAll = (d.abx.v || []).filter((a) => (a.end == null || !fin(d.admMs) || a.end >= d.admMs - 2 * DAY) && !notAbx(a, today)).sort((a, b) => a.start - b.start);
    const memo = (a) => C.abxReason(noteAbx, L.body, [a.name, (a.generic || '').split(/\s+/)[0]],
      { texts: abxTexts, course: abxCourse, start: a.start, end: a.end, now, latest: !abxAll.some((b) => b !== a && b.name === a.name && b.start > a.start) });
    const abxRow = (a) => [a.name, a.dose, a.end != null ? `${md(a.start)}-${md(a.end)}` : `${md(a.start)}- D${dayNo(a.start, now)}`, memo(a)];
    const live = abxAll.filter((a) => a.end == null), ended = abxAll.filter((a) => a.end != null);
    const abxText = [live.length ? C.align(live.map(abxRow)) : '', ended.length ? C.align(ended.map(abxRow)) : ''].filter(Boolean).join('\n---\n');
    // 急診可能待好幾天才住進來：入院前 7 天內的病原算這次住院（和檢驗帳本同一個規則）
    const admNum = fin(d.admMs) ? numOf(d.admMs - 7 * DAY) : 0;
    const ord = (n) => Math.floor(n / 100) * 31 + n % 100;
    const todayOrd = ord(numOf(now));
    const inAdm = (day) => { const o = ord(day); const a = ord(admNum); return a <= todayOrd ? o >= a && o <= todayOrd + 1 : o >= a || o <= todayOrd + 1; };
    // 陽性與 pending 全留；陰性只留近 7 天的。同一格裡重複的結果只寫一次
    // 只長正常菌叢（Normal mixed flora）也當陰性：只留近 7 天
    const isNeg = (s) => C.allNeg(s);
    const dedupe = (s) => [...new Set(String(s).split(/;\s*/))].join('; ');
    // 檢驗整理把抗藥性基因篩檢（IMP／NDM／KPC…）放在 Others 表裡；交班放 [Pathogen]，Lab 不重複
    const pulled = C.pullLab(pnRes && pnRes.lab);
    const dayNum = (mdS) => { const m = String(mdS).match(/^(\d{1,2})\/(\d{1,2})$/); return m ? +m[1] * 100 + +m[2] : NaN; };
    const sortOrd = (day) => { const o = ord(day); return o > todayOrd + 1 ? o - 372 : o; };
    const pathoAll = pnRes ? [...pnRes.pathogen, ...pulled.hits.map((h) => ({ ...h, day: dayNum(h.md) })).filter((h) => fin(h.day))].sort((a, b) => sortOrd(a.day) - sortOrd(b.day)) : [];
    const pathoE = pathoAll.filter((e) => (!admNum || inAdm(e.day)) && (!isNeg(e.res) || ord(e.day) >= todayOrd - 7));
    // 陽性的那一行開頭加「★」（使用者 2026-12-09 要粗體上色；Sheet 端的 Apps Script 依 ★ 把整行改成紅色粗體）
    // 病原各行也換縮寫（K. pneumoniae → Kp、P. aeruginosa → PsA）；上面的 Abx 表不動，免得對不齊
    // 同一天只寫一次日期、同類檢驗併一行、照 B/C、U/C、Sp/C、其他排（使用者 2026-12-14）。★ 看併進來的每一項
    const pg = window.PNLedger.pathoGroups(pathoE.map((e) => ({ ...e, res: C.abbreviate(dedupe(e.res)) })));
    const patho = window.PNLedger.pathoLines(pg, { mark: (e) => (e.parts || [e]).some((p) => C.pathoPositive(p.label, p.res)) });
    const abxSec = sec('Abx', abxText || (d.abx.err ? '' : '-'));
    const colF = join(abxSec, sec('Pathogen', patho.join('\n')));

    /* G：Lab */
    // 整天還沒出結果的 pending／rejected／not collected 只留近 7 天（使用者 2026-12-08：Lab pending 留一週）
    // 最後一列超過 14 天的表不放（交班看不到這麼舊的）
    const mdOrd = (mdS) => { const m = String(mdS).match(/^(\d{1,2})\/(\d{1,2})$/); return m ? ord(+m[1] * 100 + +m[2]) : NaN; };
    const within = (mdS, n) => { const o = mdOrd(mdS); return !fin(o) || (o <= todayOrd + 1 ? o >= todayOrd - n : o - 372 >= todayOrd - n); };
    // 每組只留最後一次抽血往前 7 天內的列（最多 3 列）；最後一次抽血超過 14 天就整段不放
    const yOrd = (mdS) => { const o = mdOrd(mdS); return o > todayOrd + 1 ? o - 372 : o; }; // 比今天晚的月日是去年
    const labDays = pnRes && pnRes.lab ? [...String(pulled.lab).matchAll(/^(\d{1,2}\/\d{1,2})\s/gm)].map((m) => yOrd(m[1])).filter(fin) : [];
    const lastDraw = labDays.length ? Math.max(...labDays) : NaN;
    // 高的值後面加「↑」、低的加「↓」（使用者 2026-12-09；Sheet 端的 Apps Script 依標記上色）。
    // 判定用檢驗整理給工作畫面的同一份（項目、抽血日、值都對上才標）
    const labTxt = fin(lastDraw) && lastDraw >= todayOrd - 14
      ? C.trimLab(pulled.lab, { keep: 3, keepPending: (x) => within(x, 7), keepRow: (x) => { const o = yOrd(x); return !fin(o) || (o <= lastDraw && o >= lastDraw - 7); }, level: labLevel(d) })
      : '';
    const colG = pnRes && pnRes.lab ? '[Lab]\n' + (labTxt || '-') : '';

    /* H：Meds（抗生素放 [Abx]） */
    const abxList = d.abx.v || [];
    // 含糖點滴與靜脈營養已經放在 [Nutrition]，Meds 不重複
    const meds = today.filter((m) => !(abxList.length && m.atc.some((c) => /^J0[1245]/.test(c))) && !isNutri(m));
    // 依 ATC 第一碼分類，類內照開始時間排（使用者 2026-12-09）；分類名稱一行「---------荷爾蒙---------」（使用者 2026-12-09：原本的 =荷爾蒙= 在 Sheet 上不好看），不空行。整欄一起對齊
    const grouped = C.medGroups(meds.map((m) => ({ atc: m.atc, start: m.start, row: [medName(m.name) || m.name, m.dose, m.route, m.freq, fin(m.start) ? `${md(m.start)}-` : ''] })));
    const medText = (() => { const lines = C.align(grouped.flatMap((g) => g.items.map((x) => x.row))).split('\n'); let i = 0; return grouped.map((g) => [`---------${g.name}---------`, ...g.items.map(() => lines[i++])].join('\n')).join('\n'); })();
    const colH = meds.length ? '[Meds]\n' + medText : '';

    const errs = ['notes', 'nb', 'labs', 'abx', 'mar', 'pacs', 'tubes', 'vit', 'diet', 'orders', 'pending'].filter((k) => d[k].err).map((k) => `${k}: ${d[k].err}`);
    // 檢驗對帳：每個檢體單號都要有去處；對不上的、帳本沒建起來的，都列出來（不猜）
    const audit = d.ledger ? d.ledger.audit.map((a) => `No ${a.no} ${a.dept}：${a.msg}`) : (d.labs.v ? ['檢驗帳本沒有建立，Pathogen 與 pending 可能不完整'] : []);
    if (pnRes && pnRes.warn) audit.push(...pnRes.warn);
    return { mine, codexVs, abx: abxSec, labOk: !!pnRes, nutri: C.nutriLines(today.filter(isNutri)), cols: [colA, colB, '', colD, colE, colF, colG, colH], scriptEs, narrative, admMs: d.admMs, src, tl, errs, audit, ledgerRows: d.ledger ? d.ledger.rows : [], useFree, latest: L.n && `${md(L.n.ms)} ${L.n.title}` };
  }
  // 檢驗整理的結構化資料（工作畫面 Lab 表格上色用的同一份）：欄名＋抽血日＋值 → 'hi'｜'lo'｜null
  function labLevel(d) {
    const s = d.labs.v && d.labs.v.summary;
    if (!s) return null;
    const by = new Map();
    for (const set of [s.blood, ...Object.values(s.special || {})]) {
      if (!set) continue;
      for (const it of set.items) set.dates.forEach((k, i) => {
        const v = it.vals[i]; if (!v) return;
        const key = `${it.name}|${String(k).split(' ')[0]}`;
        if (!by.has(key)) by.set(key, []);
        by.get(key).push({ k: String(k), v: String(v).trim(), lv: it.level[i] });
      });
    }
    return (col, rowLabel, val) => {
      const [day, tm] = String(rowLabel).split(' ');
      let hit = (by.get(`${col}|${day}`) || []).filter((x) => x.v === String(val).trim());
      if (tm && hit.some((x) => x.k.endsWith(tm))) hit = hit.filter((x) => x.k.endsWith(tm));
      const lv = hit.map((x) => x.lv).find((l) => l === 'high' || l === 'low');
      return lv === 'high' ? 'hi' : lv === 'low' ? 'lo' : null;
    };
  }
  function labsProcessed(d) {
    const sum = d.labs.v && d.labs.v.summary;
    if (!sum || !window.PNLab) return null;
    const pacsDays = (d.pacs.v || []).map((x) => ({ day: numOf(x.ms), title: x.title }));
    const unconfirmed = d.pending.v ? d.pending.v.map((x) => ({ t: x.t, spec: x.spec })) : null;
    const pacsDone = d.pacsList.v ? d.pacsList.v.map((x) => ({ day: numOf(x.ms), title: x.name })) : null;
    // 檢驗帳本：未發送頁或醫囑讀取失敗時傳 null，帳本就不寫 pending／not collected（不猜）
    const ledger = HIS.ledger(d.labs.v, d.pending.err ? null : d.pending.v, d.orders.err || !d.orders.v ? null : d.orders.v.rows, d.now, d.admMs);
    d.ledger = ledger;
    try { return window.PNLab.process(sum.text || '', '', (d.orders.v && d.orders.v.rows) || [], pacsDays, numOf(d.now), { unconfirmed, pacsDone, ledger }); } catch (e) { console.warn('[pnw-handoff] Lab 整理失敗', e); return null; }
  }

  /* ---------- Course 的暫存（ChatGPT 的回覆） ---------- */
  function cacheGet() { try { return JSON.parse(localStorage.getItem(CACHE) || '{}') || {}; } catch (e) { return {}; } }
  function cacheSet(v) {
    const now = (+new Date());
    for (const k of Object.keys(v)) if (!(now - v[k].at < CACHE_TTL)) delete v[k];
    try { localStorage.setItem(CACHE, JSON.stringify(v)); } catch (e) { /* 記不住就下次再問 */ }
  }
  // 全病房：入院兩週前的事件略過、最多 30 筆；自己的病人：入院前的 presentation 要留，不略過、最多 40 筆
  const span = (r) => (r.mine ? [NaN, 40] : [r.admMs, 30]);
  // 送 ChatGPT 的內容（每位病人的 course 都請 ChatGPT 濃縮）：敘述照舊，
  // 腳本整理好的 timeline 放在「【timeline】」底下，請 ChatGPT 和敘述合成一份
  function gptInput(r) {
    const tl = C.courseText(r.scriptEs, ...span(r)).split('\n').filter((l) => /^- /.test(l)).join('\n');
    return [r.narrative, tl && `【timeline】\n${tl}`].filter(Boolean).join('\n\n');
  }
  function courseOf(r) {
    const now = (+new Date());
    const script = C.courseText(r.scriptEs, ...span(r));
    const input = gptInput(r);
    if (!input) return { text: '', how: 'none' };
    const hit = cacheGet()[C.hash(input)];
    if (hit) {
      // ChatGPT 的回覆已經含腳本的 timeline，直接用；腳本略掉的筆數照舊寫在第一行
      let text = C.courseText(C.entriesFromCourse(hit.text, now), ...span(r));
      const skip = script.match(/^（略：[^\n]*）/);
      if (skip && !/^（略：/.test(text)) text = `${skip[0]}\n${text}`;
      return { text, how: 'gpt' };
    }
    if (!r.narrative) return { text: script, how: 'script' };
    return { text: (r.scriptEs.length ? script + '\n' : '') + '（以下敘述尚未轉成 timeline）\n' + r.narrative.slice(0, 3000), how: 'pending' };
  }

  /* ---------- 畫面 ---------- */
  // 兩個鈕共用同一套整理與面板：「全病房交班單」做勾選的（沒勾就全部）；「交班複製」只做勾選的（自己的病人），
  // Course 多放入院前的 presentation（見 build 的 opt.mine）。2026-12-09 起「交班複製」不再把 note 交給 Codex 改寫
  const BTN_CSS = 'position:fixed;left:12px;z-index:2147483000;padding:7px 12px;border:1px solid #0b6676;border-radius:6px;background:#0f3540;color:#eef5f6;font:600 13px "Segoe UI","Microsoft JhengHei UI",sans-serif;box-shadow:0 2px 6px rgba(0,0,0,.25);cursor:pointer';
  const MODES = {
    all: { id: 'pnw-ho-btn', name: '全病房交班單', bottom: 104, mine: false,
      title: '勾好要交班的病人（沒勾就做全部）後按這裡：逐一讀 note、筆記與 HIS 資料，整理成 A–H 八欄，複製後貼到 Google Sheet。只讀資料。' },
    mine: { id: 'pnw-ward-btn', name: '交班複製', bottom: 64, mine: true,
      title: '勾好自己的病人後按這裡：和全病房交班單同一套欄位與格式，Course 另外放入院前的 presentation（入摘病史，經 ChatGPT 濃縮）。只讀資料。' },
  };
  const btns = {};
  for (const [k, m] of Object.entries(MODES)) {
    const b = document.createElement('button');
    b.id = m.id; b.type = 'button'; b.textContent = m.name; b.title = m.title;
    b.style.cssText = `${BTN_CSS};bottom:${m.bottom}px`;
    btns[k] = b;
  }
  const panel = document.createElement('div');
  panel.id = 'pnw-ho-panel'; panel.hidden = true;
  panel.style.cssText = 'position:fixed;left:12px;bottom:186px;z-index:2147483000;width:460px;max-height:70vh;overflow:auto;padding:12px;border:1px solid #0b6676;border-radius:8px;background:#f6fafb;color:#10262c;font:13px/1.5 "Segoe UI","Microsoft JhengHei UI",sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.25)';
  // state：面板目前顯示的那一份；states：兩個鈕各自最近一次的結果
  let state = null, busy = false;
  const states = { all: null, mine: null };
  const label = (k, s) => { btns[k].textContent = s; };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // html 有給時，剪貼簿同時放純文字與 HTML：Google Sheet 一般 Ctrl+V 用 HTML（帶格式），其他地方用純文字
  async function copyText(text, html) {
    if (html) {
      let done = false;
      const onCopy = (e) => { e.clipboardData.setData('text/plain', text); e.clipboardData.setData('text/html', html); e.preventDefault(); done = true; };
      document.addEventListener('copy', onCopy, true);
      try { document.execCommand('copy'); } catch (e) { /* 改用 Clipboard API */ } finally { document.removeEventListener('copy', onCopy, true); }
      if (done) return true;
      try {
        if (navigator.clipboard && window.ClipboardItem && window.isSecureContext) {
          await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([text], { type: 'text/plain' }), 'text/html': new Blob([html], { type: 'text/html' }) })]);
          return true;
        }
      } catch (e) { /* 退回只複製純文字 */ }
    }
    try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; } } catch (e) { /* 改用舊方法 */ }
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta); ta.select();
    try { return document.execCommand('copy'); } catch (e) { return false; } finally { ta.remove(); }
  }

  function needGpt() { return state.rows.filter((r) => r.res && /^(?:pending|script)$/.test(courseOf(r.res).how)); }
  // 給 ChatGPT 的指令：只有代號（P01…）與去識別後的 course，不帶床號、姓名、病歷號。病人多時分批（見 C.prompts）
  const gptBatches = () => C.prompts(needGpt().map((r) => ({ key: r.key, text: C.deidentify(gptInput(r.res), [r.p.name, r.p.chart]) })));
  const gptPrompt = () => gptBatches().map((b) => b.text).join('\n\n');
  function applyReply(text) {
    const got = C.parseReply(text);
    const c = cacheGet(); let n = 0;
    for (const r of state.rows) {
      const input = r.res && gptInput(r.res);
      if (!input || !got[r.key]) continue;
      c[C.hash(input)] = { at: (+new Date()), text: got[r.key] };
      n++;
    }
    cacheSet(c);
    return n;
  }
  function sheetRows() {
    return state.rows.map((r) => {
      if (!r.res) return [[r.p.ward, r.p.room, r.p.bed, r.p.name, r.p.chart].join(' '), '', `讀取失敗：${r.err}`, '', '', '', '', ''];
      const cols = r.res.cols.slice();
      const c = courseOf(r.res);
      cols[2] = c.text;
      // 診斷、Course、Condition、計畫：常見醫學名詞換成縮寫（T2DM、HAP…）；表格欄（Abx、Lab、Meds）不動，免得對不齊
      for (const k of [1, 2, 3, 4]) cols[k] = C.abbreviate(cols[k]);
      return cols;
    });
  }
  function render() {
    const rows = state.rows, gpt = needGpt();
    const bad = rows.filter((r) => !r.res).length;
    const audited = rows.filter((r) => r.res && r.res.audit.length);
    const how = (r) => { if (!r.res) return '⚠ 讀取失敗'; const c = courseOf(r.res).how; return c === 'script' ? `course：${r.res.tl.join('、') || '腳本'}（還沒濃縮）` : c === 'gpt' ? 'course：ChatGPT 濃縮（暫存）' : c === 'pending' ? 'course：只有敘述，等 ChatGPT' : 'course：沒有找到'; };
    const batches = gpt.length ? gptBatches() : [];
    const narr = gpt.filter((r) => courseOf(r.res).how === 'pending').length;
    const left = state.loading ? rows.filter((r) => !r.full && !r.err).length : 0;
    // 背景讀完會重畫面板：貼到一半的回覆與游標留著
    const old = panel.querySelector('#pnw-ho-reply');
    const keep = old && { v: old.value, a: old.selectionStart, b: old.selectionEnd, on: document.activeElement === old };
    const sec1 = (ms) => `${(ms / 1000).toFixed(1)} 秒`;
    const took = (r) => { const t = r.took; if (!t) return ''; const slow = Object.entries(t).filter(([k]) => k !== 'notes').sort((a, b) => b[1] - a[1]).slice(0, 3); return `；note ${sec1(t.notes)}${slow.length ? `，其他最慢的 ${slow.map(([k, v]) => `${k} ${sec1(v)}`).join('、')}` : ''}`; };
    panel.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px"><b>${MODES[state.mode].name}：${rows.length} 位</b><button type="button" data-act="close" style="border:0;background:none;font-size:16px;cursor:pointer" aria-label="關閉">×</button></div>
      <p style="margin:0 0 8px">${bad ? `⚠ ${bad} 位讀取失敗。` : ''}${state.loading ? '' : audited.length ? `⚠ ${audited.length} 位的檢驗對帳有對不上的檢體（見下方「檢驗對帳」）。` : '檢驗對帳：每個檢體都有對上。'}${gpt.length ? `${gpt.length} 位的 course 要請 ChatGPT 濃縮${narr ? `（其中 ${narr} 位只有敘述）` : ''}：` : 'course 都已經濃縮好。'}</p>
      ${gpt.length ? `<ol style="margin:0 0 8px 18px;padding:0">
        <li>${batches.length > 1 ? `分 ${batches.length} 批（一次回太長 ChatGPT 會截斷），每批各自送出：` : ''}${batches.map((b, i) => `<button type="button" data-act="prompt" data-batch="${i}">複製 ChatGPT 指令${batches.length > 1 ? ` 第 ${i + 1} 批（${esc(b.keys[0])}–${esc(b.keys[b.keys.length - 1])}，${b.keys.length} 位）` : `（${b.keys.length} 位）`}，已去識別</button>`).join(' ')}，到 ChatGPT 貼上送出。</li>
        <li>複製 ChatGPT 的整段回覆，貼在下面，按「套用」（每批分開貼、或幾批的回覆接在一起貼都可以）。</li></ol>
        <textarea id="pnw-ho-reply" rows="5" style="width:100%;box-sizing:border-box;font:12px Consolas,monospace" placeholder="### P01&#10;- 11/26 ..."></textarea>
        <div style="margin:4px 0 10px"><button type="button" data-act="apply">套用</button> <span id="pnw-ho-msg"></span></div>` : ''}
      <div style="margin:6px 0 10px"><button type="button" data-act="copy" style="font-weight:600"${state.loading ? ' disabled' : ''}>${state.loading ? `檢驗、用藥、影像讀取中，還有 ${left} 位…` : `複製交班單（${rows.length} 列）`}</button>
        <span style="color:#4a6066">到 Google Sheet 點 A2，按 Ctrl+V 貼上（帶格式：8pt、靠上、自動換行，Abx／Lab／Meds 用等寬字型）。想沿用工作表原本的格式就按 Ctrl+Shift+V。經 Citrix 貼到院外的 Sheet 只會帶純文字：先把 A–H 欄設好格式（或複製前一天的分頁），再貼就會沿用。</span></div>
      ${audited.length ? `<details open><summary>檢驗對帳（${audited.length} 位）</summary><ul style="margin:4px 0 0 18px;padding:0">${audited.map((r) => `<li>${esc(`${r.p.ward}-${r.p.room}-${r.p.bed}`)}：${esc(r.res.audit.join('；'))}</li>`).join('')}</ul></details>` : ''}
      <details><summary>每位病人的來源</summary><ul style="margin:4px 0 0 18px;padding:0">${rows.map((r) => `<li>${esc(`${r.p.ward}-${r.p.room}-${r.p.bed}`)}：${esc(how(r))}${r.res && r.res.latest ? `；最新 note ${esc(r.res.latest)}` : ''}${esc(took(r))}${r.res && r.res.errs.length ? `<br><span style="color:#a33">${esc(r.res.errs.join('；'))}</span>` : ''}${r.err ? `<br><span style="color:#a33">${esc(r.err)}</span>` : ''}</li>`).join('')}</ul></details>`;
    panel.hidden = false;
    const ta = keep && panel.querySelector('#pnw-ho-reply');
    if (ta) { ta.value = keep.v; if (keep.on) { ta.focus(); ta.setSelectionRange(keep.a, keep.b); } }
  }
  panel.addEventListener('click', async (e) => {
    const act = e.target && e.target.getAttribute && e.target.getAttribute('data-act');
    if (!act) return;
    const msg = (s) => { const el = panel.querySelector('#pnw-ho-msg'); if (el) el.textContent = s; };
    if (act === 'close') { panel.hidden = true; return; }
    if (act === 'prompt') {
      const b = gptBatches()[+e.target.getAttribute('data-batch') || 0];
      if (!b) return;
      const ok = await copyText(b.text);
      e.target.textContent = ok ? `已複製 ✓（${b.keys[0]}–${b.keys[b.keys.length - 1]}）` : '複製失敗，再按一次';
      return;
    }
    if (act === 'apply') {
      const box = panel.querySelector('#pnw-ho-reply');
      const n = applyReply(box.value);
      if (n) box.value = '';
      render();
      msg(n ? `已套用 ${n} 位` : '回覆裡沒有找到「### P01」這種代號');
      return;
    }
    if (act === 'copy') {
      if (state.loading) return;
      const rows = sheetRows();
      const ok = await copyText(C.tsv(rows), C.sheetHtml(rows));
      e.target.textContent = ok ? `已複製 ✓（${state.rows.length} 列）` : '複製失敗，再按一次';
    }
  });

  for (const k of Object.keys(MODES)) btns[k].addEventListener('click', async () => {
    // 背景還在讀：面板關掉了可以再打開，不重做
    if (busy) { if (states[k] && (panel.hidden || state !== states[k])) { state = states[k]; render(); } return; }
    // 這個鈕做過、面板沒在顯示它的結果：打開上次的結果；面板正顯示它的結果時再按一次就重做
    if (states[k] && (panel.hidden || state !== states[k])) { state = states[k]; render(); return; }
    let pl;
    try { pl = patients(); } catch (err) { alert(err.message); return; }
    if (!pl.list.length) { alert('清單上沒有病人'); return; }
    if (MODES[k].mine) {
      if (pl.list.length === pl.all && !pl.checked) { alert('還沒有勾選病人：先在清單勾自己的病人'); return; }
    } else if (pl.list.length === pl.all && !confirm(`沒有勾選病人，要做全部 ${pl.all} 位嗎？大約需要 ${Math.ceil(pl.all * 6 / 60)} 分鐘。`)) return;
    await runAll(pl, k);
  });
  const bedKey = (p) => [p.ward, p.room, p.bed].map((x) => (/^\d+$/.test(x) ? x.padStart(4, '0') : String(x).padStart(6, ' '))).join('-');
  const sortBeds = (list) => list.slice().sort((a, b) => bedKey(a).localeCompare(bedKey(b)));
  async function runAll(pl, k = 'all') {
    const opt = { mine: MODES[k].mine };
    busy = true; panel.hidden = true;
    const rows = sortBeds(pl.list).map((p, i) => ({ p, key: 'P' + pad2(i + 1) }));
    // 一次兩位，不要一次灌爆院內主機
    const pool = async (list, what, job) => {
      let next = 0, done = 0;
      label(k, `${what} 0/${list.length}…`);
      const work = async () => {
        while (next < list.length) {
          const r = list[next++];
          try { await job(r); } catch (err) { r.res = null; r.err = (err && err.message) || String(err); console.warn('[pnw-handoff]', r.p.bed, err); }
          label(k, `${what} ${++done}/${list.length}…`);
        }
      };
      await Promise.all([work(), work()]);
    };
    states[k] = null;
    // 第一段：note 與筆記。讀完就打開面板，可以先複製 ChatGPT 指令
    await pool(rows, '讀 note', async (r) => { r.d = await collectNotes(r.p); r.took = r.d.took; r.res = build(r.d, opt); });
    const st = state = states[k] = { mode: k, rows, loading: true, at: (+new Date()), headers: pl.headers };
    render();
    // 第二段：檢驗、用藥、影像…，在背景讀
    await pool(rows.filter((r) => !r.err), '交班單', async (r) => {
      r.res = build(await collectRest(r.d), opt); r.full = true; delete r.d;
      const b = state === st && panel.querySelector('[data-act="copy"]');
      if (b) b.textContent = `檢驗、用藥、影像讀取中，還有 ${rows.filter((x) => !x.full && !x.err).length} 位…`;
    });
    st.loading = false;
    busy = false;
    label(k, MODES[k].name);
    if (state === st) render();
    return st;
  }

  /* ---------- 「Codex 交班」 ---------- */
  // 以前的「交班複製」（v0.9.13 之前的 ward.js，使用者 2026-12-10 要留著獨立一個鈕）：每位最新一篇 note 複製成一段文字，
  // 貼給 Codex 照 Documents/ChatGPT/交班單 的規則更新 Sheet。[V/S]、[O2]、[Abx]、[Lab]、[Meds] 用這裡整理的，
  // 請 Codex 逐字貼（使用者 2026-12-10 加上 [V/S]、[O2]，以及字型與上色）。醫囑除了 [Lab] 的 pending，也用來補給氧的裝置
  const CODEX_KEYS = ['vit', 'labs', 'abx', 'mar', 'orders', 'pending'];
  function codexText(d, r, latest) {
    const p = d.p, bad = (...ks) => ks.filter((k) => d[k].err).map((k) => `${k}：${d[k].err}`).join('；');
    const part = (head, body, err) => `【${head}】\n${err ? `⚠ 讀取失敗（${err}），這一段照 note 寫` : body || '（沒有資料）'}`;
    const lab = r.cols[6];
    const labWarn = bad('orders', 'pending');
    const labErr = bad('labs') || (r.labOk ? '' : '檢驗整理不出來');
    return [
      `===== ${p.ward} ${p.room} ${p.bed} ${p.name} ${p.chart} 入院 ${p.adm} =====`,
      part('D 欄 [V/S]、[O2]', r.codexVs, bad('vit')),
      part('F 欄 [Abx]', r.abx, bad('abx')),
      part('G 欄 [Lab]', lab, labErr) + (labWarn && !labErr ? `\n⚠ ${labWarn}：pending／not collected 可能不完整` : ''),
      part('H 欄 [Meds]', r.cols[7], bad('mar')) + (r.nutri.length ? `\n（點滴營養不列在 [Meds]，放 [Nutri]：${r.nutri.join('；')}）` : ''),
      latest,
    ].join('\n\n');
  }
  async function codexOne(p) {
    const d = baseOf(p);
    // note 與檢驗、用藥同時讀；醫囑、未發送是 [Lab] 的 pending 要用的
    await Promise.all([collectNotes(p, d), collectRest(d, CODEX_KEYS)]);
    const n = (d.notes.v || [])[0];
    let latest;
    if (d.notes.err) latest = `【最新 note】讀取失敗：${d.notes.err}`;
    else if (!n) latest = '【最新 note】這次住院沒有 progress 類 note';
    else { const f = await settle(d.S.noteFull(n)); latest = f.err ? `【最新 note】讀取失敗：${f.err}` : `【最新 note】${md(n.ms)} ${hm(n.ms)} ${n.title}\n${f.v}`; }
    const r = build(d, { mine: true });
    return { text: codexText(d, r, latest), bad: !!d.notes.err || CODEX_KEYS.some((k) => d[k].err) || /^【最新 note】讀取失敗/.test(latest) };
  }
  const codexHead = (n) => `以下是 ${n} 位病人的最新 note，請依交班單規則更新各自那一列（同一位病人只更新、不重複新增）。
每位病人的【D 欄 [V/S]、[O2]】【F 欄 [Abx]】【G 欄 [Lab]】【H 欄 [Meds]】已經整理好：逐字貼進那一欄，取代那一欄原本的同一段，空格、換行都照抄，不要改寫、重排、換縮寫或增減列（note 裡的同名段落不用；D 欄其他小節保留、照 note 更新；H 欄照貼、不用再加分隔線）。F 欄的 [Pathogen] 與其他欄位照交班單規則從 note 整理，[Pathogen] 每筆結果一行，陽性的那行開頭加「★」。標「⚠ 讀取失敗」的那一段才照 note 寫。
格式照專案的 docs/sheet-format.md：全部 8pt，A–E 欄 Arial、F–H 欄 Roboto Mono；G 欄帶 ↑ 的值紅色粗體、↓ 藍色粗體，★ 的那行整行紅色粗體，上完色把箭頭與 ★ 拿掉。縮寫照 docs/medical-abbreviations.md。`;
  const cb = document.createElement('button');
  cb.id = 'pnw-codex-btn'; cb.type = 'button'; cb.textContent = 'Codex 交班';
  cb.title = '勾好自己的病人後按這裡：複製每位最新一篇 note，加上整理好的 [V/S]、[O2]、[Abx]、[Lab]、[Meds]，到 Codex 貼上。只讀資料。';
  cb.style.cssText = `${BTN_CSS};bottom:144px`;
  let codexReady = '';
  async function runCodex(list) {
    const out = new Array(list.length);
    let next = 0, done = 0, bad = 0;
    cb.textContent = `Codex 交班 0/${list.length}…`;
    const work = async () => {
      while (next < list.length) {
        const i = next++, p = list[i];
        try { const x = await codexOne(p); out[i] = x.text; if (x.bad) bad++; } catch (err) { bad++; out[i] = `===== ${p.ward} ${p.room} ${p.bed} ${p.name} ${p.chart} 入院 ${p.adm} =====\n⚠ 讀取失敗：${(err && err.message) || err}`; }
        cb.textContent = `Codex 交班 ${++done}/${list.length}…`;
      }
    };
    await Promise.all([work(), work()]);
    return { text: `${codexHead(list.length)}\n\n${out.join('\n\n\n')}`, bad };
  }
  cb.addEventListener('click', async () => {
    // 抓完時瀏覽器不讓寫剪貼簿（要在按鈕的當下）：再按一次直接複製
    if (codexReady) { const ok = await copyText(codexReady); cb.textContent = ok ? '已複製 ✓（再按重抓）' : '複製失敗，再按一次'; if (ok) codexReady = ''; return; }
    if (busy) { if (!/…$/.test(cb.textContent)) { cb.textContent = '另一份還在讀，等一下'; setTimeout(() => { if (cb.textContent === '另一份還在讀，等一下') cb.textContent = 'Codex 交班'; }, 2500); } return; }
    let pl;
    try { pl = patients(); } catch (err) { alert(err.message); return; }
    if (!pl.checked) { alert('還沒有勾選病人：先在清單勾自己的病人'); return; }
    busy = true;
    try {
      const { text, bad } = await runCodex(sortBeds(pl.list));
      const warn = bad ? `（${bad} 位有 ⚠）` : '';
      if (await copyText(text)) cb.textContent = `已複製 ${pl.list.length} 位 ✓${warn}`;
      else { codexReady = text; cb.textContent = `抓好了，按這裡複製（${pl.list.length} 位）${warn}`; }
    } finally { busy = false; }
  });
  document.body.appendChild(cb);

  for (const b of Object.values(btns)) document.body.appendChild(b);
  document.body.appendChild(panel);
  // 除錯與院外測試用：run() 不問確認，直接做勾選的（沒勾就全部）病人；run('mine') 是交班複製
  window.__pnwHandoff = { state: () => state, core: C, patients, collect, collectNotes, collectRest, build, courseOf, run: (k = 'all') => runAll(patients(), k), codex: () => runCodex(sortBeds(patients().list)), prompt: () => (state ? gptPrompt() : ''), applyReply, sheetRows: () => (state ? sheetRows() : []) };
})();
