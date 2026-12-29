// 全病房交班單的整理規則（純函式，不碰 HIS、不碰畫面）：段落名稱對照、timeline 解析與合併、
// 診斷與計畫段落、Lab 表格只留最近 3 列、ChatGPT 指令與回覆。資料怎麼抓在 handoff.js。
// 段落名稱的別名是 2026-12-06 看過 11D 全部 28 位病人的 note 後整理的。
const PNW_HANDOFF_CORE = (() => {
  'use strict';
  const pad2 = (n) => String(n).padStart(2, '0');
  const DAY = 86400000;

  /* ---------- 段落名稱 → 交班單的位置 ---------- */
  const KIND = [
    ['event', /^(?:today'?s?\s+|interval\s+|recent\s+)?(?:events?|timeline|(?:hospital\s+|clinical\s+)?course)(?:\s*\/\s*timeline)?$/i],
    ['abx', /^(?:abx|anti|anti-?biotics?|antibotics|antimicrobials?)$/i],
    ['pathogen', /^(?:pathogens?|patho|cultures?|cx|microbiology|positive\s+cultures?)$/i],
    ['lab', /^(?:lab(?:oratory)?(?:\s+(?:data|summary))?|labs)$/i],
    ['pacs', /^(?:images?(?:\s+reports?)?|imaging|cxr|ct|mri|kub|x-?ray|brain\s+ct|chest\s+ct)$/i],
    ['exam', /^(?:(?:cardiac\s+|neuro\s+|heart\s+)?echo|ekg|ecg|eeg|pocus|sono|other\s+examinations?|pft|ncs|emg)$/i],
    ['nutrition', /^(?:nutrition|nutri|diet)$/i],
    ['o2', /^(?:resp(?:iratory|iration)?|ventilat(?:ion|or)|o2(?:\s+demand)?|oxygen)$/i],
    ['cir', /^(?:cir(?:culation)?|cv|cvs|hemodynamics?|vasopressors?|inotropes?)$/i],
    ['tube', /^(?:tubes?|lines?|catheters?|管路)$/i],
    ['pe', /^(?:pe|focused\s+pe|exam|pe\s*\/\s*ne|ne|physical\s+exam(?:ination)?)$/i],
    ['vs', /^(?:v\/s|vs|vitals?|vital\s+signs?)$/i],
    ['meds', /^(?:meds?|medications?|用藥)$/i],
    ['io', /^(?:i\/o|io)$/i],
    ['code', /^(?:code(?:\s*\/\s*key\s+person)?|key\s+person|caregiver|dnr)$/i],
    ['diag', /^(?:(?:active|underlying|inactive|resolved)(?:\s+(?:problems?|diseases?|diagnos[ie]s))?|past\s+history|diagnos[ie]s)$/i],
  ];
  const kindOf = (h) => { const t = String(h || '').replace(/[:：]\s*$/, '').trim(); for (const [k, re] of KIND) if (re.test(t)) return k; return 'plan'; };

  /** 把一段文字切成段落：[X]、==X==、<X>（字母開頭）、----[X]---- 都算標題；[11/14] 這種日期不算 */
  const SHORT_KIND = new Set(['code', 'nutrition', 'o2', 'cir', 'tube', 'pe', 'vs', 'io', 'meds']);
  function sections(text) {
    const out = [];
    let cur = { h: '', kind: 'pre', lines: [] };
    out.push(cur);
    for (const raw of String(text || '').replace(/\r/g, '').split('\n')) {
      const l = raw.replace(/^\s*[AP]:\s(?=\s*\[)/, '');
      let m = l.match(/^\s*-*\s*\[([^\]\n]{1,40})\]\s*-*\s*(.*)$/);
      if (m && /^\d{1,2}\/\d{1,2}$/.test(m[1].trim())) m = null;
      // timeline 裡縮排的續行「       [POCUS] no PE, IVC 15mm」是行內標記，不是段落標題（使用者 2026-12-09：20-03 的事件跑進 [POCUS]）
      if (m && /^(?:\t|\s{2,})/.test(l) && m[2] && m[2].trim()) m = null;
      if (!m) { const e = l.match(/^\s*={2,}\s*([^=\n]{1,40}?)\s*={2,}\s*$/); if (e) m = [e[0], e[1], '']; }
      if (!m) { const e = l.match(/^\s*<([A-Za-z][^>\n]{0,30})>\s*(.*)$/); if (e) m = [e[0], e[1], e[2]]; }
      if (!m) { const e = l.match(/^\s*\{([^}\n]{1,30})\}\s*$/); if (e) m = [e[0], e[1], '']; }
      // 「# Fournier's gangrene」「# AKI & PE:」：一個 # 加空白再接字（「#. 診斷」「#1 …」不算）；[Active] 底下的「# 診斷」也不算
      if (!m && cur.kind !== 'diag') { const e = l.match(/^\s*#{1,2}\s+([A-Za-z][^\n]{0,60}?)\s*:?\s*$/); if (e) m = [e[0], e[1], '']; }
      // [Code/Key person]、[Nutrition] 這類短欄位後面常直接接問題列表（「#. Septic shock」「#. CAP」）沒有標題；
      // 看到「#」開頭的行就結束短欄位，後面算計畫（使用者 2026-12-09：22-01 的 Code、20-03 的 Nutrition 吃進了 A/P）
      if (!m && SHORT_KIND.has(cur.kind) && /^\s*#/.test(l)) { cur = { h: '', kind: 'plan', lines: [raw] }; out.push(cur); continue; }
      if (m) {
        cur = { h: m[1].trim(), kind: kindOf(m[1]), lines: [] };
        if (m[2] && m[2].trim()) cur.lines.push(m[2].trim());
        out.push(cur);
        continue;
      }
      cur.lines.push(raw);
    }
    for (const s of out) { while (s.lines.length && !s.lines[s.lines.length - 1].trim()) s.lines.pop(); while (s.lines.length && !s.lines[0].trim()) s.lines.shift(); }
    return out.filter((s) => s.kind !== 'pre' || s.lines.length);
  }

  /* ---------- 日期 ---------- */
  // 一行開頭的日期：2026/12/01、12/1、<12/01>、1120、092X、0603–0911。回傳 { mo, d, dx, mo2, d2, rest }
  function headDate(line) {
    const s = String(line || '');
    let m = s.match(/^\s*(?:[-‧•*]\s*)?[<(\[]?(\d{4})[/-](\d{1,2})[/-](\d{1,2})[>)\]]?(?:\s*[-–~]\s*(?:\d{4}[/-])?(\d{1,2})[/-](\d{1,2}))?\s*[:：,]?\s*(.*)$/);
    if (m) return ok(+m[2], m[3], m[4] && +m[4], m[5], m[6]);
    m = s.match(/^\s*(?:[-‧•*]\s*)?[<(\[]?(\d{1,2})\/(\d{1,2}|[0-3]X)[>)\]]?(?:\s*[-–~]\s*(\d{1,2})\/(\d{1,2}))?(?![\d/])\s*[:：,]?\s*(.*)$/i);
    if (m) return ok(+m[1], m[2], m[3] && +m[3], m[4], m[5]);
    m = s.match(/^\s*(?:[-‧•*]\s*)?(0[1-9]|1[0-2])([0-3][0-9X])(?:\s*[-–~]\s*(0[1-9]|1[0-2])([0-3][0-9]))?(?![\d:])\s*[:：,]?\s*(.*)$/i);
    if (m) return ok(+m[1], m[2], m[3] && +m[3], m[4], m[5]);
    return null;
    function ok(mo, dRaw, mo2, d2, rest) {
      const dx = /X/i.test(dRaw);
      const d = dx ? +String(dRaw)[0] * 10 + 5 : +dRaw;
      if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return null;
      if (!dx && +dRaw === 0) return null;
      if (mo2 && !(mo2 >= 1 && mo2 <= 12 && +d2 >= 1 && +d2 <= 31)) return null;
      return { mo, d, dx: dx ? String(dRaw).toUpperCase() : '', mo2: mo2 || 0, d2: d2 ? +d2 : 0, rest: String(rest || '').trim() };
    }
  }
  /** 沒寫年份的月日：取不超過 now 後兩天的最近那一年 */
  function msOf(mo, d, now) {
    const y = new Date(now).getFullYear();
    let t = new Date(y, mo - 1, d).getTime();
    // course 記的是已經發生的事：比今天晚兩天以上的月日是去年（例如 12 月看到過去病史的「12/16 化療」）
    if (t > now + 2 * DAY) t = new Date(y - 1, mo - 1, d).getTime();
    return t;
  }
  const mdText = (h) => (h.dx ? `${pad2(h.mo)}/${h.dx}` : `${pad2(h.mo)}/${pad2(h.d)}`) + (h.mo2 ? `–${pad2(h.mo2)}/${pad2(h.d2)}` : '');

  /* ---------- timeline ---------- */
  const cleanCont = (l) => l.trim().replace(/^[-‧•*]\s+/, '').replace(/^>\s*/, '→ ');
  /**
   * 從幾行文字抓出日期開頭的事件。日期下面的縮排行、> 或 → 開頭的行，接在同一筆後面（用「; 」接）。
   * 沒有日期、出現在第一筆之前的行不收。回傳 [{ ms, md, text }]
   */
  const indentOf = (l) => (String(l).match(/^[ \t]*/)[0].replace(/\t/g, '    ')).length;
  // 續行：比日期行縮排深、或 > → - 開頭；緊接在下面（沒空行）的短行也算。
  // 空行後頂格的句子、「Medical:」「PT:」這種小標、超過 150 字的長段落都是 timeline 後面另寫的敘述，不接
  const isCont = (raw, cur, gap) => {
    const t = raw.trim();
    if (/^#/.test(t)) return false; // 「#. 診斷」：問題清單，不是這一筆的內容
    if (indentOf(raw) >= cur.indent + 2 || /^(?:>|→|[-‧•*]\s)/.test(t)) return t.length <= 300;
    if (gap || t.length > 150) return false;
    return !/^[A-Za-z][\w /&.-]{0,30}[:：]$/.test(t);
  };
  function entries(lines, now) {
    const out = [];
    let cur = null, gap = false;
    for (const raw of lines) {
      if (!raw.trim()) { gap = true; continue; }
      if (/^\s*[=\-~_*]{3,}\s*$/.test(raw)) continue;
      const wasGap = gap; gap = false;
      const h = headDate(raw);
      // 比這一筆的日期行縮排更深的行算續行，即使它也是日期開頭（「1117 …」底下的「     11/13 broncho …」）
      if (h && (h.rest || h.mo2) && !(cur && indentOf(raw) >= cur.indent + 3)) {
        cur = { ms: msOf(h.mo, h.d, now), md: mdText(h), text: h.rest, indent: indentOf(raw) };
        out.push(cur);
        continue;
      }
      if (!cur) continue;
      if (!isCont(raw, cur, wasGap)) { cur = null; continue; } // 敘述開始：到下一個日期行之前都不接
      const c = cleanCont(raw); if (c) cur.text = cur.text ? `${cur.text}; ${c}` : c;
    }
    return out.map((e) => ({ ms: e.ms, md: e.md, text: e.text.replace(/\s*[=]{3,}\s*$/, '').replace(/\s+/g, ' ').replace(/^[:：,;\s]+/, '').trim() })).filter((e) => e.text);
  }
  /** 一份來源裡的 timeline：Event 類段落；都沒有而且 whole 為真時，看開頭沒有標題的那一段 */
  function timelineOf(text, now, whole) {
    const secs = sections(text);
    const ev = secs.filter((s) => s.kind === 'event');
    let es = ev.flatMap((s) => entries(s.lines, now));
    if (!es.length && whole) es = entries((secs.find((s) => s.kind === 'pre') || { lines: [] }).lines, now);
    return es;
  }
  /** 沒寫日期的「Today event」：整段當作 note 那天的一筆（最多兩行） */
  function todayEvent(text, noteMs) {
    for (const s of sections(text)) {
      if (s.kind !== 'event' || !/today|interval|recent/i.test(s.h)) continue;
      const ls = s.lines.map((l) => l.trim()).filter(Boolean);
      if (!ls.length || ls.some((l) => headDate(l))) continue;
      const d = new Date(noteMs);
      return [{ ms: new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(), md: `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`, text: ls.slice(0, 2).map(cleanCont).join('; ') }];
    }
    return [];
  }
  const words = (t) => new Set(String(t).toLowerCase().replace(/[^a-z0-9一-鿿]+/g, ' ').split(' ').filter((w) => w.length > 1));
  function similar(a, b) {
    const A = words(a), B = words(b);
    if (!A.size || !B.size) return a.trim() === b.trim();
    let n = 0; for (const w of A) if (B.has(w)) n++;
    return n / Math.min(A.size, B.size) >= 0.6;
  }
  /** 幾份來源的事件合在一起：同一天、內容相近的只留字多的那筆；照日期排 */
  function mergeEntries(lists) {
    const out = [];
    for (const list of lists) for (const e of list) {
      const dup = out.find((x) => x.md === e.md && similar(x.text, e.text));
      if (dup) { if (e.text.length > dup.text.length) dup.text = e.text; continue; }
      out.push({ ...e });
    }
    return out.sort((a, b) => a.ms - b.ms);
  }
  /** 交班單的 course：只留入院前 14 天以後、最多 30 筆；略掉的寫一行說明 */
  function courseText(es, admMs, max = 30) {
    let list = es;
    const notes = [];
    if (Number.isFinite(admMs)) {
      const old = list.filter((e) => e.ms > -Infinity && e.ms < admMs - 14 * DAY);
      if (old.length) { list = list.filter((e) => !old.includes(e)); notes.push(`入院兩週前的 ${old.length} 筆`); }
    }
    if (list.length > max) { notes.push(`較早的 ${list.length - max} 筆`); list = list.slice(-max); }
    // 同一天的併成一行（使用者 2026-12-09：同一天拆兩行很佔空間）；沒有日期的照舊各一行
    const days = [];
    for (const e of list) {
      const last = days[days.length - 1];
      if (last && last.md === e.md && e.md !== '??/??') last.text += `; ${e.text}`;
      else days.push({ md: e.md, text: e.text });
    }
    return [notes.length ? `（略：${notes.join('、')}）` : '', ...days.map((e) => `- ${e.md} ${tidy(e.text)}`)].filter(Boolean).join('\n');
  }
  // 「--------------night shift--------------------;」這種行內分隔 →「night shift:」
  const tidy = (t) => String(t).replace(/(?:;\s*)?-{4,}\s*([^-;]{1,30}?)\s*-{4,}\s*;?\s*/g, (m, w, i) => `${i ? '; ' : ''}${w}: `).trim();

  /* ---------- 敘述型 course 是不是要交給 ChatGPT ---------- */
  function isNarrative(text) {
    const ls = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
    if (!ls.length) return false;
    const long = ls.filter((l) => l.length > 120).length;
    return String(text).length > 200 && long >= 1 && long >= ls.length * 0.3;
  }

  /* ---------- 診斷 ---------- */
  /** [Active]…[Underlying] 那一段（含其他診斷類標題），到下一個不是診斷的標題為止 */
  function diagnosisOf(text) {
    const secs = sections(text);
    const i = secs.findIndex((s) => /^active\b/i.test(s.h));
    if (i < 0) {
      // 沒有 [Active]，只有「[Diagnosis]」底下一串 #.（free note 的寫法）
      const d = secs.find((s) => /^diagnos[ie]s$/i.test(s.h) && /^\s*#/.test(s.lines.join('\n').trim()));
      return d ? d.lines.join('\n').trim() : '';
    }
    const out = [];
    for (let k = i; k < secs.length && secs[k].kind === 'diag' && !/^diagnos[ie]s$/i.test(secs[k].h); k++) {
      const body = secs[k].lines.join('\n').trim();
      const h = /^active/i.test(secs[k].h) ? 'Active' : /^underlying/i.test(secs[k].h) ? 'Underlying' : secs[k].h;
      if (body) out.push(`[${h}]\n${body}`);
    }
    return out.join('\n\n');
  }
  /** admission note 的大標題「臆斷(Tentative Diagnosis)」與「S：」「P：」換成 ==…== 段落標題，之後就能用 sections() 切 */
  function admNorm(text) {
    return String(text || '').split('\n').map((l) => {
      const m = l.match(/^\s*[^\n[\]#:：]{1,20}\(\s*([A-Za-z][A-Za-z &/-]{2,40}?)\s*\)\s*$/);
      if (m) return `==${m[1]}==`;
      const s = l.match(/^\s*([SOAP])\s*[：:]\s*$/);
      return s ? `==${s[1]}==` : l;
    }).join('\n');
  }
  /** admission note 的病史（HPI）：去掉開頭那串 #. 過去病史，只留敘述段落 */
  function hpiOf(adm) {
    const t = String(adm || '');
    const m = t.match(/(?:病史\s*\(\s*Brief History\s*\)|Present\s+illness[^\n]*)\n([\s\S]*?)(?=\n[^\n]{0,20}\((?:Past|Personal|Family|Review|Physical|Allerg|Travel|Medication|Social|Occupation)[^)]*\)|\n\s*(?:過去病史|個人史|家族史|理學檢查|Past\s+(?:medical\s+)?history\s*[:：]?\s*\n)|$)/i);
    if (!m) return '';
    const out = [];
    let skip = false;
    for (const l of m[1].split('\n')) {
      if (/^\s*#/.test(l)) { skip = true; continue; }
      if (skip && (/^\s+\S/.test(l) || /^\s*-\s/.test(l))) continue;
      if (!l.trim()) { skip = false; out.push(''); continue; }
      skip = false;
      if (/^\s*[[【]?\s*(?:present illness|history of present illness)\s*[\]】]?\s*:?\s*$/i.test(l)) continue;
      // 「History taken by M6…, revised by Y2…」：醫師姓名不送 ChatGPT
      if (/^\s*History taken by\b/i.test(l)) continue;
      out.push(l.trim());
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  /* ---------- 計畫與其他段落 ---------- */
  // note 裡只有「======」「-----」的分隔線不帶進交班單
  const secText = (s) => { const b = s.lines.filter((l) => !/^\s*[=\-_~*]{3,}\s*$/.test(l)).join('\n').trim(); return (s.h ? `[${s.h}]\n${b}` : b).trim(); };
  /** note 裡各段落依交班單位置分好：{ plan:[], pe:[], o2:[], ... }（各是 [X] 段落文字） */
  function bucket(text) {
    const b = {};
    for (const s of sections(text)) {
      if (s.kind === 'pre' || !s.lines.join('').trim()) continue;
      (b[s.kind] = b[s.kind] || []).push(secText(s));
    }
    return b;
  }

  /* ---------- 等寬字型下的顯示寬度：中日韓字（「危」「住」）佔兩格 ---------- */
  const WIDE = /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/;
  const dw = (s) => { let n = 0; for (const ch of String(s)) n += WIDE.test(ch) ? 2 : 1; return n; };
  const pad = (s, w) => String(s) + ' '.repeat(Math.max(0, w - dw(s)));

  /* ---------- Lab：交班用的精簡表格 ---------- */
  // 每組一張表：表頭第一欄寫組名（不另起「#. 組名」與 Date 行），組與組之間不空行。
  // opt.keep：每張表最多幾列；opt.keepRow(md)：這一列的日期要不要留（例如最後一次抽血前 7 天內）；
  // opt.keepPending(md)：整天 pending 的那行要不要留；opt.drop：不要的組（預設 DC）；opt.cell：單格最多幾個字
  const LAB_SHORT = { hemogram: 'CBC', 'renal & e-': 'Renal', coagulation: 'Coag', 'tumor marker': 'Tumor', 'pleural effusion': 'Pleural', pancreas: 'Panc', others: 'Other', thyroid: 'Thyroid' };
  const labShort = (t) => LAB_SHORT[t.toLowerCase()] || (t.length > 8 ? t.split(/[\s&,(]/)[0].slice(0, 8) : t);
  // opt.level(欄名, 列的日期標籤, 原始值) → 'hi'｜'lo'｜null：有給時，高的值後面加「↑」、低的加「↓」
  // （使用者 2026-12-09 要高低上色；Google Sheet 貼上做不到一格裡部分上色，改用標記，Sheet 端的 Apps Script 依標記上色）
  function trimLab(labText, opt = {}) {
    const { keep = 3, keepRow = () => true, keepPending = () => true, drop = /^DC$/i, cell = 14, level = null } = opt;
    const out = [];
    const groups = [];
    let g = null;
    for (const line of String(labText || '').replace(/\r/g, '').split('\n')) {
      const m = line.match(/^#\.\s*(.+?):?\s*$/);
      if (m) { g = { name: m[1].trim(), blocks: [], extra: [] }; groups.push(g); continue; }
      if (!g || !line.trim()) continue;
      if (/^\s/.test(line)) { g.blocks.push({ head: line, rows: [] }); continue; }
      // 「12/05  pending (CBC)」：整天還沒出結果的那一行，不是表格列。
      // 「12/04  pending  pending  -  2.40」是第一格剛好 pending 的表格列，要留在表裡
      if (/^\d{1,2}\/\d{1,2}\s{2,}(?:pending|not collected|not received|rejected)(?:\s+\([^)]*\))?\s*$/i.test(line)) { if (keepPending(line.trim().split(/\s/)[0])) g.extra.push(line.trim().replace(/\s{2,}/, ' ')); continue; }
      if (g.blocks.length) g.blocks[g.blocks.length - 1].rows.push(line); else g.extra.push(line.trim());
    }
    for (const gr of groups) {
      if (drop && drop.test(gr.name)) continue;
      const label = labShort(gr.name);
      // 組名放在第一張還有資料的表（寬的組會拆成兩張表，例如 A gas、Urine）
      const tables = [];
      for (const b of gr.blocks) {
        const t = rebuild(b.head, b.rows.filter((r) => keepRow(r.trim().split(/\s/)[0])).slice(-keep), tables.length ? '' : label, cell, level);
        if (t) tables.push(t);
      }
      if (!tables.length && !gr.extra.length) continue;
      out.push(...tables, ...gr.extra.map((x) => (tables.length ? x : `${label} ${x}`)));
    }
    return out.join('\n');
  }
  // 檢驗整理的表格用 2 格欄距、靠左對齊：「所有列在該位置都是空白」的地方就是欄界（表頭第一欄是空白）
  function cutter(lines) {
    const w = Math.max(...lines.map((l) => l.length));
    const blank = [];
    for (let i = 0; i < w; i++) blank[i] = lines.every((l) => (l[i] || ' ') === ' ');
    const cuts = [0];
    // 欄距至少 2 格；「11/30 21:37」這種日期加時間的標籤中間只有 1 格，不切開
    for (let i = 2; i < w; i++) if (!blank[i] && blank[i - 1] && blank[i - 2]) cuts.push(i);
    return (l) => cuts.map((s, k) => (l.slice(s, k + 1 < cuts.length ? cuts[k + 1] : undefined) || '').trim());
  }
  // 抗藥性基因篩檢（CRE 的 IMP／NDM／VIM／KPC／OXA-48、CTX-M、vanA 等）不放 Lab，搬到 [Pathogen]。
  // 回傳拿掉那幾欄後的檢驗整理文字（格式不變，給 trimLab 用），和每次的結果 { md, label, res }
  const RESIST = /^(?:IMP|NDM|VIM|KPC|OXA-?48(?:-like)?|CTX-M|mecA|vanA|vanB)$/i;
  const NIL = (c) => !c || c === '-';
  function pullLab(labText, re = RESIST) {
    const src = String(labText || '').replace(/\r/g, '').split('\n');
    const out = [], hits = [];
    for (let i = 0; i < src.length;) {
      const line = src[i];
      if (!/^\s+\S/.test(line)) { out.push(line); i++; continue; }
      // 一張表：空白開頭的表頭，加上後面以日期開頭的列
      let j = i + 1;
      while (j < src.length && /^\d{1,2}\/\d{1,2}\s/.test(src[j]) && !/^\d{1,2}\/\d{1,2}\s{2,}(?:pending|not collected|not received|rejected)(?:\s+\([^)]*\))?\s*$/i.test(src[j])) j++;
      const rows = src.slice(i + 1, j);
      const cut = cutter([line, ...rows]);
      const H = cut(line), R = rows.map(cut);
      const pick = H.map((h, k) => k > 0 && re.test(h));
      if (!pick.some(Boolean)) { out.push(line, ...rows); i = j; continue; }
      for (const r of R) {
        const got = H.map((h, k) => (pick[k] && !NIL(r[k]) ? [h, r[k]] : null)).filter(Boolean);
        if (!got.length) continue;
        const vals = [...new Set(got.map((g) => g[1]))];
        hits.push(vals.length === 1
          ? { md: r[0].split(/\s/)[0], label: got.map((g) => g[0]).join('/'), res: vals[0] }
          : { md: r[0].split(/\s/)[0], label: 'Resistance gene', res: got.map((g) => g.join(' ')).join(', ') });
      }
      const keepK = H.map((_, k) => k).filter((k) => !pick[k]);
      const rest = R.filter((r) => keepK.slice(1).some((k) => !NIL(r[k])));
      if (keepK.length > 1 && rest.length) {
        const cw = keepK.map((k) => Math.max(dw(H[k]), ...rest.map((r) => dw(r[k] || '-'))));
        const fmt = (cells) => keepK.map((k, n) => pad(cells[k] || (n ? '-' : ''), cw[n])).join('  ').replace(/\s+$/, '');
        out.push(fmt(H), ...rest.map(fmt)); // 表頭第一欄是空白，開頭照樣是空格
      }
      i = j;
    }
    return { lab: out.join('\n'), hits };
  }
  function rebuild(head, rows, label = 'Date', cell = 0, level = null) {
    if (!rows.length) return '';
    const cut = cutter([head, ...rows]);
    const short = (c) => (cell && c.length > cell ? c.slice(0, cell - 1) + '…' : c);
    const H = cut(head);
    const mark = (r, k) => { const lv = level && !NIL(r[k]) ? level(H[k], r[0], r[k]) : null; return lv === 'hi' ? '↑' : lv === 'lo' ? '↓' : ''; };
    const R = rows.map(cut).map((r) => r.map((c, k) => (k ? short(c) + mark(r, k) : c)));
    const keepCol = H.map((h, k) => k === 0 || R.some((r) => r[k] && r[k] !== '-'));
    const cols = H.map((_, k) => k).filter((k) => keepCol[k]);
    if (cols.length < 2) return '';
    const H2 = H.map((h, k) => (k === 0 ? label : h));
    const cw = cols.map((k) => Math.max(dw(H2[k]), ...R.map((r) => dw(r[k] || '-'))));
    const line = (cells) => cols.map((k, j) => pad(cells[k] || (j ? '-' : ''), cw[j])).join(' ').replace(/\s+$/, '');
    return [line(H2), ...R.map(line)].join('\n');
  }

  /* ---------- 培養／病原檢驗的結果是不是陽性（交班單粗體上色用） ---------- */
  // 陰性的寫法；「Acid fast bacilli - negative」「MRSA not detected」這種結尾是陰性的也算（使用者 2026-12-09：AFS 陰性被標成陽性）
  const NEG_RES = /^(?:-|\(-\)|neg(?:ative)?\.?|not detected|not found|undetectable|non-?reactive|no growth.*|no\s.*|N\/?A|<\s*\d[\d.]*|.*[\s:-]neg(?:ative)?\.?|.*\s\(-\)|.*\bnot (?:detected|found))$/i;
  const NOT_YET = /^(?:pending|not received|not collected|rejected)$/i;
  // 檢驗帳本在培養只長正常菌叢時，把 GS 接在後面、品質不良的痰最後寫「, 品質差」（2026-12-15）：
  // 「Sp/C: Mixed flora; GPB 3+; Epi. (>25/LPF); PMNs (>25/LPF), 品質差」。判斷陰陽性時 GS 與「品質差」不算
  const POOR_TAIL = /,\s*品質差\s*$/;
  const STAIN_PART = /\bPMNs?\b|\bEpi\.|Squamous|\bG[PN][BC]\b|\bG[PN] coccobacilli|^[LHO]PF\)$/;
  const floraFirst = (ps) => (ps.some((p) => FLORA.test(p)) ? ps.filter((p) => !STAIN_PART.test(p)) : ps);
  const resParts = (res) => floraFirst(String(res || '').replace(POOR_TAIL, '').replace(/\((?:prelim|pending)\)/gi, ' ').trim().split(/\s*[;/]\s*/).map((x) => x.trim()).filter(Boolean));
  /** 結果全是陰性（或只有正常菌叢）：交班單的陰性只留近 7 天 */
  const allNeg = (res) => { const ps = resParts(res); return ps.length > 0 && ps.every((p) => NEG_RES.test(p) || FLORA.test(p)); };
  // 正常菌叢（Normal mixed flora、Normal throat flora…）也不算陽性（使用者 2026-12-09）
  const FLORA = /\b(?:normal|mixed|commensal|oral|throat|skin|fecal|intestinal|upper\s+respiratory(?:\s+tract)?)\b[\w\s-]*\bflora\b/i;
  function pathoPositive(label, res) {
    const s = String(res || '').replace(POOR_TAIL, '').replace(/\((?:prelim|pending)\)/gi, ' ').trim();
    const parts = s.split(/\s*[;/]\s*/).map((x) => x.trim()).filter(Boolean);
    if (/\/C\b/.test(String(label || '')) && parts.some((p) => FLORA.test(p)) && floraFirst(parts).every((p) => NEG_RES.test(p) || FLORA.test(p))) return false;
    if (!parts.some((p) => !NEG_RES.test(p) && !NOT_YET.test(p) && !FLORA.test(p))) return false;
    // 染色（GS、AFS）只有看到菌、酵母菌、菌絲才算陽性；只有 PMN、上皮細胞不算
    // 培養還沒出、那一行寫的是染色結果（Sp/C: PMNs…、TB/C: AFS Neg.，檢驗帳本 2026-12-14）也照染色判斷
    const stainy = /^AFS\b|\bPMNs?\b|\bEpi\.|Squamous|\bG[PN][BC]\b/.test(s);
    if (stainy || /\bGS\b|gram|stain|\bAFS\b|acid/i.test(String(label || ''))) return /\bG[PN][CB]|cocci|bacill|yeast|budding|hyph|fung|\bAFB\b|organism/i.test(s);
    return true;
  }

  /* ---------- 常見醫學名詞縮寫（使用者 2026-12-09：交班單看得眼花，能縮寫的縮寫） ---------- */
  // 只換整個詞組（前後不是字母），長的詞組先換；「Type 2 diabetes mellitus (T2DM)」換完會變「T2DM」
  const ABBR = [
    ['T2DM', 'type 2 diabetes mellitus|type II diabetes mellitus|diabetes mellitus,? type 2|diabetes mellitus,? type II|type 2 DM|type II DM|DM,? type 2|DM,? type II'],
    ['T1DM', 'type 1 diabetes mellitus|type I diabetes mellitus|diabetes mellitus,? type 1|type 1 DM'],
    ['DM', 'diabetes mellitus'], ['DKA', 'diabetic ketoacidosis'], ['HHS', 'hyperosmolar hyperglycemic state'],
    ['HCVD', 'hypertensive cardiovascular disease'], ['HHD', 'hypertensive heart disease'], ['PH', 'pulmonary hypertension'], ['HTN', 'hypertension'],
    ['HLD', 'hyperlipidemia'], ['DLP', 'dyslipidemia'],
    ['CAD', 'coronary artery disease'], ['ACS', 'acute coronary syndrome'],
    ['NSTEMI', 'non-ST[- ]?(?:segment )?elevation myocardial infarction'], ['STEMI', 'ST[- ]?(?:segment )?elevation myocardial infarction'],
    ['AMI', 'acute myocardial infarction'], ['MI', 'myocardial infarction'],
    ['PCI', 'percutaneous coronary intervention'], ['CABG', 'coronary artery bypass graft(?:ing)?'],
    ['HFrEF', 'heart failure with reduced ejection fraction'], ['HFmrEF', 'heart failure with mildly reduced ejection fraction'], ['HFpEF', 'heart failure with preserved ejection fraction'],
    ['CHF', 'congestive heart failure'], ['ADHF', 'acute decompensated heart failure'], ['HF', 'heart failure'],
    ['LVEF', 'left ventricular ejection fraction'], ['EF', 'ejection fraction'],
    ['AF', 'atrial fibrillation'], ['AFL', 'atrial flutter'], ['RVR', 'rapid ventricular response'], ['PSVT', 'paroxysmal supraventricular tachycardia'],
    ['VT', 'ventricular tachycardia'], ['VF', 'ventricular fibrillation'], ['SSS', 'sick sinus syndrome'], ['CAVB', 'complete (?:atrioventricular|AV) block'],
    ['PPM', 'permanent pacemaker'], ['ICD', 'implantable cardioverter[- ]defibrillator'],
    ['AS', 'aortic (?:valve )?stenosis'], ['AR', 'aortic (?:valve )?regurgitation'], ['MR', 'mitral (?:valve )?regurgitation'], ['TR', 'tricuspid (?:valve )?regurgitation'],
    ['PAOD', 'peripheral arterial occlusive disease'], ['PAD', 'peripheral arter(?:y|ial) disease'], ['AAA', 'abdominal aortic aneurysm'],
    ['DVT', 'deep vein thrombosis|deep venous thrombosis'], ['PE', 'pulmonary embolism'], ['VTE', 'venous thromboembolism'],
    ['CPR', 'cardiopulmonary resuscitation'], ['ROSC', 'return of spontaneous circulation'], ['IHCA', 'in-hospital cardiac arrest'], ['OHCA', 'out-of-hospital cardiac arrest'],
    ['AECOPD', 'acute exacerbation of chronic obstructive pulmonary disease|acute exacerbation of COPD'], ['COPD', 'chronic obstructive pulmonary disease'],
    ['ARDS', 'acute respiratory distress syndrome'], ['OSA', 'obstructive sleep apnea'], ['ILD', 'interstitial lung disease'], ['IPF', 'idiopathic pulmonary fibrosis'],
    ['HAP', 'hospital[- ]acquired pneumonia'], ['CAP', 'community[- ]acquired pneumonia'], ['VAP', 'ventilator[- ]associated pneumonia'], ['HCAP', 'health ?care[- ]associated pneumonia'],
    ['PJP', 'pneumocystis(?: jirovecii)? pneumonia'], ['URI', 'upper respiratory (?:tract )?infection'],
    ['PNA', 'pneumonia'], // 使用者 2026-12-09；HAP、CAP 這些較長的先換
    ['T1RF', 'type (?:1|I) respiratory failure|type (?:1|I) RF'], ['T2RF', 'type (?:2|II) respiratory failure|type (?:2|II) RF'],
    ['T3RF', 'type (?:3|III) respiratory failure|type (?:3|III) RF'], ['T4RF', 'type (?:4|IV) respiratory failure|type (?:4|IV) RF'],
    ['ETT', 'endotracheal tube'], ['HFNC', 'high[- ]flow nasal cannula'], ['NIPPV', 'non-?invasive positive pressure ventilation'],
    ['CKD', 'chronic kidney disease'], ['ESRD', 'end[- ]stage renal disease'], ['ESKD', 'end[- ]stage kidney disease'], ['AKI', 'acute kidney injury'],
    ['CRRT', 'continuous renal replacement therapy'], ['CVVH', 'continuous veno-?venous hemofiltration'], ['HD', 'hemodialysis'],
    ['CAUTI', 'catheter[- ]associated urinary tract infection'], ['UTI', 'urinary tract infection'], ['APN', 'acute pyelonephritis'],
    ['BPH', 'benign prostatic (?:hyperplasia|hypertrophy)'],
    ['UGIB', 'upper gastrointestinal (?:bleeding|hemorrhage)|upper GI (?:bleeding|hemorrhage)'], ['LGIB', 'lower gastrointestinal (?:bleeding|hemorrhage)|lower GI (?:bleeding|hemorrhage)'],
    ['GIB', 'gastrointestinal (?:bleeding|hemorrhage)|GI (?:bleeding|hemorrhage)'], ['GI', 'gastrointestinal'],
    ['PUD', 'peptic ulcer disease'], ['GERD', 'gastro-?esophageal reflux disease'], ['IBD', 'inflammatory bowel disease'], ['SBO', 'small bowel obstruction'],
    ['HCC', 'hepatocellular carcinoma'], ['LC', 'liver cirrhosis'], ['HE', 'hepatic encephalopathy'], ['SBP', 'spontaneous bacterial peritonitis'],
    ['CHB', 'chronic hepatitis B'], ['CHC', 'chronic hepatitis C'], ['HBV', 'hepatitis B virus'], ['HCV', 'hepatitis C virus'],
    ['EGD', 'esophagogastroduodenoscopy'], ['ERCP', 'endoscopic retrograde cholangiopancreatography'], ['EUS', 'endoscopic ultrasound'],
    ['PTGBD', 'percutaneous transhepatic gall ?bladder drainage'], ['PTBD', 'percutaneous transhepatic biliary drainage'], ['PTCD', 'percutaneous transhepatic cholangi(?:al|o) drainage'],
    ['TACE', 'trans-?arterial chemoembolization'], ['RFA', 'radiofrequency ablation'], ['PEG', 'percutaneous endoscopic gastrostomy'], ['NGT', 'nasogastric tube'],
    ['IAI', 'intra-?abdominal infection'], ['CDI', 'clostridi(?:oides|um) difficile infection'],
    ['CVA', 'cerebrovascular accident'], ['TIA', 'transient ischemic attack'], ['ICH', 'intracerebral hemorrhage|intracranial hemorrhage'],
    ['SAH', 'subarachnoid hemorrhage'], ['SDH', 'subdural (?:hemorrhage|hematoma)'], ['EDH', 'epidural hematoma'], ['TBI', 'traumatic brain injury'],
    ['IICP', 'increased intracranial pressure'], ['GCS', 'glasgow coma scale'], ['PD', "parkinson'?s disease|parkinson disease"],
    ['MRSA', 'methicillin[- ]resistant staphylococcus aureus'], ['MSSA', 'methicillin[- ](?:sensitive|susceptible) staphylococcus aureus'],
    ['VRE', 'vancomycin[- ]resistant enterococc(?:us|i)'], ['CRAB', 'carbapenem[- ]resistant acinetobacter baumannii'], ['CRKP', 'carbapenem[- ]resistant klebsiella pneumoniae'],
    ['CRPA', 'carbapenem[- ]resistant pseudomonas aeruginosa'], ['CRE', 'carbapenem[- ]resistant enterobacter(?:iaceae|ales)'], ['ESBL', 'extended[- ]spectrum beta[- ]lactamase'],
    ['CRBSI', 'catheter[- ]related blood ?stream infection'], ['CLABSI', 'central line[- ]associated blood ?stream infection'], ['BSI', 'blood ?stream infection'],
    ['SSTI', 'skin and soft tissue infection'], ['IE', 'infective endocarditis'], ['FUO', 'fever of unknown origin'],
    ['CMV', 'cytomegalovirus'], ['EBV', 'epstein[- ]barr virus'], ['HIV', 'human immunodeficiency virus'], ['HSV', 'herpes simplex virus'], ['VZV', 'varicella[- ]zoster virus'],
    ['NTM', 'non-?tuberculous mycobacteri(?:a|um)'], ['TB', 'tuberculosis'], ['DIC', 'disseminated intravascular coagulation'], ['SIRS', 'systemic inflammatory response syndrome'],
    ['AML', 'acute myeloid leukemia'], ['ALL', 'acute lymphoblastic leukemia'], ['CML', 'chronic myeloid leukemia'], ['CLL', 'chronic lymphocytic leukemia'],
    ['MDS', 'myelodysplastic syndromes?'], ['MM', 'multiple myeloma'], ['DLBCL', 'diffuse large B[- ]cell lymphoma'], ['NHL', 'non-?hodgkin lymphoma'],
    ['NSCLC', 'non-small[- ]cell lung (?:cancer|carcinoma)'], ['SCLC', 'small[- ]cell lung (?:cancer|carcinoma)'], ['SCC', 'squamous cell carcinoma'],
    ['IDA', 'iron deficiency anemia'], ['ITP', 'immune thrombocytopenia|idiopathic thrombocytopenic purpura'], ['TTP', 'thrombotic thrombocytopenic purpura'],
    ['HLH', 'hemophagocytic lymphohistiocytosis'], ['GVHD', 'graft[- ]versus[- ]host disease'], ['HSCT', 'hematopoietic stem cell transplantation'],
    ['CCRT', 'concurrent chemoradiotherapy|concurrent chemoradiation(?: therapy)?'], ['RT', 'radiotherapy|radiation therapy'],
    ['SLE', 'systemic lupus erythematosus'], ['RA', 'rheumatoid arthritis'], ['SIADH', 'syndrome of inappropriate antidiuretic hormone(?: secretion)?'],
    ['DNR', 'do not resuscitate|do-not-resuscitate'], ['ICU', 'intensive care unit'], ['ED', 'emergency department'],
    ['CT', 'computed tomography'], ['MRI', 'magnetic resonance imaging'], ['CXR', 'chest x-?ray|chest radiograph(?:y)?'],
    ['SOB', 'shortness of breath'], ['DOE', 'dyspnea on exertion'], ['N/V', 'nausea (?:and|&) vomiting'], ['ADL', 'activities of daily living'],
    ['RUL', 'right upper lobe'], ['RML', 'right middle lobe'], ['RLL', 'right lower lobe'], ['LUL', 'left upper lobe'], ['LLL', 'left lower lobe'],
    ['s/p', 'status post'],
    /* 使用者 2026-12-09 第二批，加上同類的 */
    // 血管：「middle cerebral artery」「middle cerebral a.」→ MCA
    ...[['MCA', 'middle cerebral'], ['ACA', 'anterior cerebral'], ['PCA', 'posterior cerebral'], ['ICA', 'internal carotid'], ['ECA', 'external carotid'], ['CCA', 'common carotid'],
      ['VA', 'vertebral'], ['BA', 'basilar'], ['PICA', 'posterior inferior cerebellar'], ['AICA', 'anterior inferior cerebellar'], ['SCA', 'superior cerebellar'],
      ['AComA', 'anterior communicating'], ['PComA', 'posterior communicating'], ['RCA', 'right coronary'], ['LMCA', 'left main coronary'],
      ['SMA', 'superior mesenteric'], ['IMA', 'inferior mesenteric'], ['SFA', 'superficial femoral'], ['CFA', 'common femoral']]
      .map(([ab, w]) => [ab, `${w} (?:artery|arteries|a\\.)`]),
    ['LAD', 'left anterior descending(?: (?:artery|a\\.))?'], ['LCX', 'left circumflex(?: (?:artery|a\\.))?'], ['PDA', 'posterior descending (?:artery|a\\.)'],
    ['IJV', 'internal jugular vein'], ['SVC', 'superior vena cava'], ['IVC', 'inferior vena cava'], ['PVT', 'portal vein thrombosis'],
    // 菌名：全名與檢驗帳本的「K. pneumoniae」寫法都換；有抗藥性的長詞組先換（CRKP）
    ['CRKP', 'carbapenem[- ]resistant (?:klebsiella pneumoniae|K\\. ?pneumoniae|Kp)'], ['CRPA', 'carbapenem[- ]resistant (?:pseudomonas aeruginosa|P\\. ?aeruginosa|PsA)'],
    ['CRAB', 'carbapenem[- ]resistant (?:acinetobacter baumannii|A\\. ?baumannii)(?: complex)?'], ['CR', 'carbapenem[- ]resistant'],
    ['ECC', 'enterobacter cloacae complex|E\\. ?cloacae complex'], ['BCC', 'burkholderia cepacia complex|B\\. ?cepacia complex'],
    ['MAC', 'mycobacterium avium(?:[- ]intracellulare)? complex|M\\. ?avium complex'], ['MTBC', 'mycobacterium tuberculosis complex|M\\. ?tuberculosis complex'],
    ['Kp', 'klebsiella pneumoniae|K\\. ?pneumoniae'], ['PsA', 'pseudomonas aeruginosa|P\\. ?aeruginosa'], ['AB', 'acinetobacter baumannii(?: complex)?|A\\. ?baumannii(?: complex)?'],
    ['CoNS', 'coagulase[- ]negative staphylococc(?:i|us)'], ['WT', 'wild[- ]type'],
    ['B/C', 'blood cultures?'], ['U/C', 'urine cultures?'], ['Sp/C', 'sputum cultures?'], ['CSF/C', 'CSF cultures?|cerebrospinal fluid cultures?'],
    // 給藥
    ['pIF', 'prolonged infusion'], ['cIF', 'continuous infusion'], ['ChTx', 'chemotherapy'],
    ['DAPT', 'dual antiplatelet therapy'], ['SAPT', 'single antiplatelet therapy'], ['DOAC', 'direct oral anticoagulants?'],
    ['NOAC', 'novel oral anticoagulants?|non-vitamin K (?:antagonist )?oral anticoagulants?'], ['LMWH', 'low[- ]molecular[- ]weight heparin'], ['UFH', 'unfractionated heparin'],
    // 心臟
    ['HFrEF', 'heart failure with reduced EF'], ['HFmrEF', 'heart failure with mildly reduced EF'], ['HFpEF', 'heart failure with preserved EF'],
    ['HFimEF', 'heart failure with improved (?:ejection fraction|EF)'], ['PAF', 'paroxysmal atrial fibrillation'], ['MS', 'mitral (?:valve )?stenosis'],
    ['LVH', 'left ventricular hypertrophy'], ['PAH', 'pulmonary arterial hypertension'], ['TAVI', 'transcatheter aortic valve (?:implantation|replacement)'],
    ['ASD', 'atrial septal defect'], ['VSD', 'ventricular septal defect'], ['PFO', 'patent foramen ovale'],
    ['DES', 'drug[- ]eluting stents?'], ['BMS', 'bare[- ]metal stents?'], ['DCB', 'drug[- ]coated balloons?'], ['POBA', 'plain old balloon angioplasty'],
    ['CPCR', 'cardiopulmonary cerebral resuscitation'],
    ['VA-ECMO', 'veno-?arterial (?:extracorporeal membrane oxygenation|ECMO)|VA ECMO'], ['VV-ECMO', 'veno-?venous (?:extracorporeal membrane oxygenation|ECMO)|VV ECMO'],
    ['ECMO', 'extracorporeal membrane oxygenation'], ['HoTN', 'hypotension'],
    // 神經
    ['EVT', 'endovascular thrombectomy'], ['IVT', 'intravenous thrombolysis'], ['AIS', 'acute ischemic stroke'], ['LVO', 'large vessel occlusion'],
    ['NIHSS', 'national institutes? of health stroke scale'], ['mRS', 'modified rankin scale'], ['H&Y', 'hoehn (?:and|&) yahr'],
    ['SE', 'status epilepticus'], ['MG', 'myasthenia gravis'], ['ALS', 'amyotrophic lateral sclerosis'], ['NPH', 'normal pressure hydrocephalus'],
    ['PRES', 'posterior reversible encephalopathy syndrome'], ['HIVD', 'herniated intervertebral discs?|herniation of intervertebral discs?'],
    ['LSS', 'lumbar spinal stenosis'], ['SCI', 'spinal cord injury'], ['OA', 'osteoarthritis'], ['fx', 'fractures?'],
    // 消化、腫瘤、其他
    ['AGE', 'acute gastroenteritis'], ['GU', 'gastric ulcers?'], ['DU', 'duodenal ulcers?'], ['CBD', 'common bile duct'],
    ['CRC', 'colorectal (?:cancer|carcinoma)'], ['NPC', 'nasopharyngeal carcinoma'], ['HNC', 'head and neck cancer'], ['FN', 'febrile neutropenia'],
    ['ECOG', 'eastern cooperative oncology group'], ['CVC', 'central venous catheters?'], ['PICC', 'peripherally inserted central (?:venous )?catheters?'],
    ['BAL', 'bronchoalveolar lavage'], ['MV', 'mechanical ventilation'], ['NF', 'necrotizing fasciitis'], ['f/u', 'follow[- ]up'],
  ];
  // 詞組裡的空白、連字號都可以是任何空白或連字號；每個別名各自一條規則，最長的先換
  // 字元集 [...] 裡的不動；「-?」「 ?」是可有可無
  const loose = (a) => {
    let out = '', inSet = false;
    for (let i = 0; i < a.length; i++) {
      const c = a[i];
      if (c === '[' ) inSet = true; else if (c === ']') inSet = false;
      if (!inSet && (c === ' ' || c === '-')) { if (a[i + 1] === '?') { out += '[\\s-]*'; i++; } else out += '[\\s-]+'; continue; }
      out += c;
    }
    return out;
  };
  // 只切最外層的「|」（括號裡的是同一個別名的變化）
  const topAlts = (s) => { const out = ['']; let depth = 0; for (const c of s) { if (c === '(') depth++; else if (c === ')') depth--; if (c === '|' && !depth) out.push(''); else out[out.length - 1] += c; } return out; };
  const ABBR_RE = ABBR.flatMap(([ab, alts]) => topAlts(alts).map((a) => ({ ab, len: a.length, re: new RegExp(`(?<![A-Za-z])(?:${loose(a)})(?![A-Za-z])`, 'gi') })))
    .sort((a, b) => b.len - a.len);
  function abbreviate(text) {
    let t = String(text || '');
    for (const { ab, re } of ABBR_RE) t = t.replace(re, ab);
    // 「T2DM (T2DM)」「(HAP) HAP」這種原本就附縮寫的，只留一個
    return t.replace(/\b([A-Za-z][\w/]{1,6})\s*\(\s*\1\s*\)/g, '$1');
  }

  /* ---------- 影像的短名稱（使用者 2026-12-09）：X 光寫 CXR、KUB，CT 這類寫 CT-Abdomen、CT-Brain ---------- */
  const REGION = [
    ['Brain', /brain|\bhead\b|skull|cranial|\bIAC\b/i], ['C-spine', /C-?spine|cervical\s+spine/i], ['T-spine', /T-?spine|thoracic\s+spine/i],
    ['L-spine', /L-?spine|LS-?spine|lumbar/i], ['Spine', /\bspine\b|spinal/i], ['Neck', /\bneck\b|larynx|pharynx/i], ['Sinus', /sinus|\bPNS\b/i],
    ['Orbit', /orbit/i], ['Face', /facial|\bface\b|mandible|nasal\s+bone|maxill/i], ['Coronary', /coronary/i], ['Aorta', /aorta|aortic/i],
    ['Chest', /chest|thorax|thoracic|\blung|\bCXR\b/i], ['Abdomen', /abdomen|abdominal|\babd\b|\bKUB\b/i],
    ['Liver', /liver|hepat/i], ['Pancreas', /pancrea/i], ['Kidney', /kidney|renal/i], ['Pelvis', /pelvis|pelvic/i],
    ['Hip', /\bhip/i], ['Knee', /knee/i], ['Shoulder', /shoulder/i], ['Elbow', /elbow/i], ['Wrist', /wrist/i], ['Hand', /\bhand|finger/i],
    ['Ankle', /ankle/i], ['Foot', /\bfoot|\bfeet|\btoe/i], ['Femur', /femur|thigh/i], ['Leg', /tibia|fibula|\bleg\b/i], ['Arm', /humerus|forearm|\barm\b/i],
    ['Thyroid', /thyroid/i], ['Breast', /breast/i], ['Scrotum', /scrot|testi/i], ['Carotid', /carotid/i], ['Heart', /heart|cardiac/i], ['Extremity', /extremit|limb/i],
  ];
  const LIMB = new Set(['Hip', 'Knee', 'Shoulder', 'Elbow', 'Wrist', 'Hand', 'Ankle', 'Foot', 'Femur', 'Leg', 'Arm', 'Extremity']);
  /** 報告標題 → { name, xray, kind }。xray 為真的是一般 X 光（交班單每種只留最近 3 次）；
   *  kind 是交班單的分類段落：CXR、KUB、X-ray、CT、MRI、Sono、Echo、Image（使用者 2026-12-09：影像要分類） */
  const IMG_KIND = { CT: 'CT', CTA: 'CT', MRI: 'MRI', MRA: 'MRI', Sono: 'Sono', Echo: 'Echo', TEE: 'Echo' };
  function imgName(title) {
    const r = imgName0(title);
    return { ...r, kind: r.xray ? (r.name === 'CXR' || r.name === 'KUB' ? r.name : 'X-ray') : IMG_KIND[r.mod] || 'Image', mod: undefined };
  }
  function imgName0(title) {
    const t = String(title || '').replace(/\s+/g, ' ').trim();
    const mod = /\bPET\b/i.test(t) ? 'PET'
      : /\bCTA\b|\bCT\s*angio/i.test(t) ? 'CTA'
        : /\bCT\b|computed\s+tomograph/i.test(t) ? 'CT'
          : /\bMRA\b/i.test(t) ? 'MRA'
            : /\bMRI?\b|magnetic\s+resonance/i.test(t) ? 'MRI'
              : /\bTEE\b|trans-?esophageal\s+echo/i.test(t) ? 'TEE'
                : /echocardiog|\becho\b/i.test(t) ? 'Echo'
                  : /sono|ultraso|doppler|\bUS\b/i.test(t) ? 'Sono'
                    : /scan|scintig|SPECT|nuclear|angiog|emboli[sz]ation|fluoro|esophagogram|barium|\bUGI\b|cholangiog|venogra|series|study|guided|drainage|biopsy|\bDSA\b|mammogra|densitometry|\bBMD\b/i.test(t) ? ''
                      : 'XR';
    if (mod === '') return { name: t.length > 40 ? t.slice(0, 39) + '…' : t, xray: false, mod };
    if (mod === 'PET' || mod === 'Echo' || mod === 'TEE') return { name: mod, xray: false, mod };
    let regs = REGION.filter(([, re]) => re.test(t)).map(([r]) => r);
    if (regs.includes('Abdomen')) regs = regs.filter((r) => !['Liver', 'Pancreas', 'Kidney', 'Pelvis'].includes(r)); // CT abdomen 本來就含骨盆
    if (regs.some((r) => /^[CTL]-spine$/.test(r))) regs = regs.filter((r) => r !== 'Spine');
    if (regs.includes('Chest') && !/chest|thorax|\blung|\bCXR\b/i.test(t)) regs = regs.filter((r) => r !== 'Chest'); // 只有「thoracic spine」
    regs = regs.slice(0, 2);
    const side = /\b(?:bil(?:ateral)?|both)\b/i.test(t) ? 'Bil ' : /\b(?:rt|right|R't)\b/i.test(t) ? 'Rt ' : /\b(?:lt|left|L't)\b/i.test(t) ? 'Lt ' : '';
    const reg = regs.map((r) => (LIMB.has(r) ? side + r : r)).join('/');
    if (mod === 'XR') {
      if (!reg) return { name: t.length > 40 ? t.slice(0, 39) + '…' : t, xray: true };
      if (reg === 'Chest') return { name: 'CXR', xray: true };
      if (reg === 'Abdomen') return { name: 'KUB', xray: true };
      if (/^[CTL]-spine$|^Spine$/.test(reg)) return { name: reg, xray: true };
      return { name: 'XR-' + reg, xray: true };
    }
    return { name: reg ? `${mod}-${reg}` : mod, xray: false, mod };
  }

  /* ---------- 對齊的小表格（Abx、Meds） ---------- */
  function align(rows) {
    const n = Math.max(0, ...rows.map((r) => r.length));
    const w = [];
    for (let k = 0; k < n - 1; k++) w[k] = Math.max(...rows.map((r) => dw(r[k] || '')));
    return rows.map((r) => r.map((c, k) => (k < r.length - 1 ? pad(c || '', w[k]) : String(c || ''))).join(' ').replace(/\s+$/, '')).join('\n');
  }

  /* ---------- ChatGPT ---------- */
  function hash(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(36) + s.length.toString(36);
  }
  /** 去識別：病歷號、身分證字號、病人姓名。病史裡的醫院與醫師名字保留（使用者 2026-12-09：要知道之前在哪裡看誰，才好調病歷） */
  function deidentify(text, names) {
    let t = String(text || '').replace(/\b[A-Z][12]\d{8}\b/g, '<ID>').replace(/\b\d{7,10}\b/g, '<No>');
    for (const n of names || []) if (n && n.length >= 2) t = t.split(n).join('病人');
    return t;
  }
  // 使用者 2026-12-10：Course 要像以前 Codex 寫的那樣言簡意賅（一天一行速記，只留轉折與決定）；v0.9.17 的「不刪內容」又雜又長，
  // 已收回。仍然要留：家屬意見、DNR（會影響 plan）；fluid status 正在調的只寫怎麼調。檢驗、影像、用藥、抗生素在別欄，不重複
  const PROMPT_HEAD = `把下面每位病人的住院經過濃縮成交班單的 Course：接手的人一眼看完、知道發生過什麼轉折的 timeline，不要逐日抄病程。規則：
1. 格式：每位病人先照抄「### 代號」那一行，下面每個日期一行「- MM/DD 事件」，由舊到新。同一天併成一行，用「; 」分隔；連續幾天是同一件事就寫「- MM/DD–MM/DD 事件」。
2. 篇幅：每位 4–12 行，住院超過兩週最多 15 行。每行最多 3 件事，約 80 個半形字以內（一個中文字算 2 個）。沒有轉折的日子整天略過。
3. 只留這些：
   - 入院原因、新的或改變的診斷、病情惡化與處理（desat、插管、shock、出血、轉 ICU）與明顯好轉（拔管、脫離升壓藥、退燒）
   - 手術與侵入性處置；抗生素開始、更換、停用與理由；關鍵病原；改變處置的檢查結論
   - 會診的結論；code status、DNR、家屬的決定與意見
   - 呼吸器、管路、飲食階段的改變；正在調整的治療（fluid、利尿劑、UF、steroid taper）只寫怎麼調與原因
   - 還沒做的排程（寫 scheduled）
4. 不要寫：穩定或正常的結果、例行抽血與追蹤、每天的 V/S、I/O、BW、檢驗數值（交班單別欄有；改變處置時才寫，寫成「CRP 17→4」）、影像報告的細節、藥物劑量、例行照護與衛教、討論過程與推理、考慮過但沒做的事、已經過去又沒做的待辦。
5. 寫法：像速記，用片語，不寫完整句子；用常用縮寫、「→」、「+」。藥名、菌名、病名、檢查名稱寫英文，其他看中文或英文哪個短。不補充、不推測、不加註記；原文不確定的（suspected、r/o）要保留。
6. 原文標記：「(v)」是做完了，「()」是還沒做，「(x)」是沒做成；記號本身不要寫出來。「【timeline】」是條列，其他段落是敘述，合成同一份，日期照原文；重要但沒有日期的事件寫「- ??/?? 事件」，放最前面。
7. 標「【入院前】」的段落寫成 1–3 行放最前面：症狀開始、就醫經過、急診的重要發現與處置。只有相對時間（例如 3 days ago）時日期寫 ??/??，保留相對時間。之前看診的醫院、診所與醫師名字保留。
8. 只輸出結果，不要前言或說明。全部放在同一個 \`\`\`text 程式碼區塊裡，代號那行就寫「### P01」，不要加粗或其他 Markdown 格式。

範例（假資料）
原文：
- 11/16 (v) try collar 4hr BID -> AM failed due to desaturation; keep ventilator; I/O 2100/1850, BW 56.2; K 3.6, Mg 2.0
- 11/17 Vital signs stable, keep current treatment; (v) f/u CXR: stationary; () consider diuretics
- 11/18 Fever 38.9 with hypotension, Levophed 5mL/hr given; B/C, Sp/C sent; discussed with ID, suspected VAP, shift Tazocin to Mepem 1g Q8H; family meeting, DNR signed
寫成：
- 11/16 試 collar 失敗（desat）→ 續 ventilator
- 11/18 Fever + HoTN → Levophed; suspected VAP，Tazocin → Mepem（ID）; 家屬簽 DNR

以下是病人：`;
  function prompt(items) {
    return PROMPT_HEAD + '\n\n' + items.map((it) => `### ${it.key}\n${it.text.trim()}`).join('\n\n');
  }
  /** 病人太多時分批：每批病人內容合計約 budget 字，單一位超過的自己一批。濃縮後的回覆很短，所以一批可以放多一點（v0.9.17 逐日改寫時是 1 萬字） */
  function prompts(items, budget = 24000) {
    const out = [];
    let cur = [], n = 0;
    for (const it of items) {
      const len = it.text.length;
      if (cur.length && n + len > budget) { out.push(cur); cur = []; n = 0; }
      cur.push(it); n += len;
    }
    if (cur.length) out.push(cur);
    return out.map((b) => ({ keys: b.map((it) => it.key), text: prompt(b) }));
  }
  /** ChatGPT 的回覆：依「### 代號」切開，回傳 { 代號: timeline 文字 } */
  // ChatGPT 的回覆可能被改過格式（使用者 2026-12-09）：代號加粗成「### **P28**」、
  // 直接選取畫面文字複製時「###」與「- 」都不見、清單符號變成「•」「1.」。這些都要讀得到
  const REPLY_HEAD = /^\s*(?:#{1,6}\s*)?[*_]*\s*(P\d{2,3})\s*[*_]*\s*[:：]?\s*$/;
  const REPLY_DATE = /^(?:\?\?\/\?\?|\d{1,2}\/(?:\d{1,2}|\?\?)|\d{4}\b)/;
  function parseReply(text) {
    const out = {};
    let key = null;
    for (const raw of String(text || '').replace(/\r/g, '').split('\n')) {
      const m = raw.match(REPLY_HEAD);
      if (m) { key = m[1]; out[key] = []; continue; }
      if (!key || !raw.trim()) continue;
      const l = raw.replace(/\*\*|__/g, '').trim().replace(/^(?:[-*•‧·]|\d{1,2}[.)])\s+/, '');
      if (REPLY_DATE.test(l)) out[key].push('- ' + l);
    }
    for (const k of Object.keys(out)) out[k] = out[k].join('\n');
    return out;
  }
  /** ChatGPT 給的 timeline 文字 → 事件（給 mergeEntries 用） */
  function entriesFromCourse(text, now) {
    const out = [];
    for (const l of String(text || '').split('\n')) {
      const m = l.match(/^\s*-\s*(\?\?\/\?\?|\S+)\s+(.*)$/);
      if (!m) continue;
      const h = headDate(m[1] + ' x');
      out.push(h ? { ms: msOf(h.mo, h.d, now), md: mdText(h), text: m[2].trim() } : { ms: -Infinity, md: '??/??', text: m[2].trim() });
    }
    return out;
  }

  /* ---------- 輸出成可貼進 Google Sheet 的 TSV ---------- */
  const tsvCell = (s) => { const t = String(s == null ? '' : s).replace(/\r/g, '').replace(/\t/g, '    ').replace(/\s+$/, ''); return /["\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const tsv = (rows) => rows.map((r) => r.map(tsvCell).join('\t')).join('\n');

  /* ---------- 同一份內容的 HTML：用 Google Sheet 自己的剪貼簿格式 ---------- */
  // 一般 Ctrl+V 貼上就帶格式：靠上、自動換行、字小一點，表格欄（Abx、Lab、Meds）用等寬字型才對得齊。
  // 2026-12-06 在 Google Sheet 試過：要有 <google-sheets-html-origin> 才會保留連續空白，
  // 儲存格裡的換行要寫成真正的換行字元（只寫 <br> 會被吃掉）。
  const SHEET_FONT = 'Arial', SHEET_MONO = 'Roboto Mono';
  function sheetHtml(rows, opt = {}) {
    const { size = 8, mono = [5, 6, 7] } = opt;
    const esc = (s) => String(s == null ? '' : s).replace(/\r/g, '').replace(/\s+$/, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const td = (s, k) => `<td style="vertical-align:top;font-family:${mono.includes(k) ? SHEET_MONO : SHEET_FONT};font-size:${size}pt;wrap-strategy:4;white-space:normal;word-wrap:break-word;">${esc(s)}</td>`;
    return '<google-sheets-html-origin><style type="text/css"><!--td {border: 1px solid #cccccc;overflow: hidden;padding: 2px 3px 2px 3px;vertical-align: top;}br {mso-data-placement:same-cell;}--></style>'
      + `<table xmlns="http://www.w3.org/1999/xhtml" cellspacing="0" cellpadding="0" dir="ltr" border="1" style="table-layout:fixed;font-size:${size}pt;font-family:${SHEET_FONT};width:0px;border-collapse:collapse;border:none" data-sheets-root="1"><tbody>`
      + rows.map((r) => '<tr>' + r.map(td).join('') + '</tr>').join('') + '</tbody></table>';
  }

  // ---- 含糖點滴與靜脈營養的熱量 ----
  // 糖與胺基酸都用 4 kcal/g，跟 Bfluid 仿單的 420 kcal/1000 mL（Glucose 7.5%＋Amino acid 3%）一致；脂肪乳劑 10% 1.1、20% 2.0 kcal/mL。
  // 濃度從學名（「Amino Acid 3%, Glucose 7.5%」「Dextrose 50%」）、藥名（D5W、G10W、Vitagen 50%）或下表的品名取得。
  // 台大五號：Taiwan FDA 許可證每 mL 含 dextrose anhydrous 100 mg（10%）；台大一號、二號分別是 3.8%、3.3%。
  const KCAL_G = 4;
  const KNOWN_GLU = [[/taita\s*no\.?\s*5\b|台大?\s*5|台大五號/i, 10], [/taita\s*no\.?\s*1\b|台大?\s*1\b|台大一號/i, 3.8], [/taita\s*no\.?\s*2\b|台大?\s*2\b|台大二號/i, 3.3]];
  const PER_DAY = (f) => {
    const s = String(f || '').toUpperCase().replace(/\s+/g, '');
    if (/^(?:QD|DAILY|QAM|QPM|HS|QN)$/.test(s)) return 1;
    if (/^(?:BID|Q12H)$/.test(s)) return 2;
    if (/^(?:TID|Q8H)$/.test(s)) return 3;
    if (/^(?:QID|Q6H)$/.test(s)) return 4;
    if (/^QOD$/.test(s)) return 0.5;
    const h = s.match(/^Q(\d{1,2})H$/); if (h && +h[1] > 0) return 24 / +h[1];
    return null;
  };
  const pct = (s, re) => { const m = String(s || '').match(re); return m ? parseFloat(m[1]) : 0; };
  function fluidKcal(m) {
    const name = String(m.name || ''), gen = String(m.generic || '');
    const mlOf = (s) => { const x = String(s || '').match(/([\d.]+)\s*(?:mL|ml|cc)\b/); return x ? parseFloat(x[1]) : 0; };
    let ml = mlOf(m.dose);
    if (!ml) { const n = String(m.dose || '').match(/^\s*([\d.]+)\s*(?:bag|btl|bot|瓶|袋)/i); const v = mlOf((name.match(/[\d.]+\s*mL\s*\/\s*(?:bag|btl|bot)/i) || [])[0]); if (n && v) ml = parseFloat(n[1]) * v; }
    const per = PER_DAY(m.freq);
    // 三合一袋（Kabiven、Olimel…）學名的濃度是各腔室的，不能直接相加；沒有可靠的總熱量就不寫
    if (!ml || !per || /kabiven|olimel|nutriflex|clinimix|omegaflex/i.test(name)) return null;
    let glu = pct(gen, /(?:glucose|dextrose)[^,;%]*?([\d.]+)\s*%/i)
      || pct(name, /^\s*(?:\([^)]*\)\s*)?[DG](\d{1,2}(?:\.\d)?)\s*(?:W|S|NS|\/|\s|$)/i)
      || ((/glucose|dextrose/i.test(gen) || /vitagen|dextrose|glucose/i.test(name)) && pct(name, /([\d.]+)\s*%/));
    if (!glu) { const k = KNOWN_GLU.find(([re]) => re.test(name)); if (k) glu = k[1]; }
    const aa = pct(gen, /amino\s*acids?[^,;%]*?([\d.]+)\s*%/i);
    const fat = pct(gen, /(?:soybean|fish|olive|lipid|fat|triglycerides?)[^,;%]*?(10|20|30)\s*%/i);
    const perMl = (glu + aa) / 100 * KCAL_G + ({ 10: 1.1, 20: 2, 30: 3 }[fat] || 0);
    return perMl ? Math.round(ml * per * perMl / 10) * 10 : null;
  }

  /* ---------- Nutrition：膳食醫令＋含糖點滴與靜脈營養（交班單與病程頁的帶入共用） ---------- */
  // 給藥紀錄的藥名「DOSIN 10 mg/tab」「(管4) Limadol Inj 50 mg/1 mL 2 mL/amp」→ 去掉規格
  const medName = (s) => String(s || '').replace(/^\s*\((?:管\s*\d*|PPN|TPN)\)\s*/i, '').replace(/^[\d.]+\s+(?=[A-Za-z])/, '').replace(/\s+\d[\d.,]*\s*(?:mg|mcg|µg|g|mL|ml|L|IU|U|%|mEq|mmol|unit)\b.*$/i, '').trim();
  // 含糖點滴與靜脈營養（使用者 2026-12-09：Nutrition 除了膳食醫令，也列 D5W、Taita No.5、Bfluid (PPN)、TPN 這類）。
  // 認法：名稱開頭（D5W、G5W、Taita、Bfluid、(PPN)、(TPN)、Kabiven…）、學名含 Glucose／Dextrose、或 ATC B05BA（靜脈營養）／B05BB02（含醣電解質液）。
  // PRN、STAT、ONCE（低血糖打的 D50 這類）與口服不算
  const NUTRI_NAME = /^\s*(?:\((?:PPN|TPN)\)|D\d{1,2}(?:W|S|NS|\/|\s)|G\d{1,2}W\b|dextrose|glucose|taita|b-?fluid|kabiven|smof|olimel|clinimix|nutriflex|aminoplasmal|lipofundin|intralipid|omegaven)/i;
  // 洗腎室的「AS ORDER」Vitagen 20 mL 也不算
  const isNutri = (m) => !/PRN|STAT|^ST$|ONCE|AS\s*ORDER/i.test(m.freq || '') && !/^(?:PO|SL|TOP|EXT|IH|NG)/i.test(m.route || '')
    && (NUTRI_NAME.test(m.name) || /glucose|dextrose/i.test(m.generic || '') || (m.atc || []).some((c) => /^B05BA|^B05BB02/.test(c)));
  // 「(PPN) Bfluid 1000 mL/bag」→「Bfluid (PPN) 1000 mL QD ≈420 kcal/d」；濃度在品名裡的保留（Vitagen 50%），流速不寫（使用者 2026-12-09）
  const nutriName = (s) => String(s || '').replace(/^\s*\((?:PPN|TPN)\)\s*/i, '').replace(/^[^\x00-\x7F]+\s*/, '')
    .replace(/\s+[\d.]+\s*(?:mL|ml|L)\s*\/\s*\S+.*$/, '').replace(/\s*\([^)]*\)\s*$/, '').replace(/\bInj(?:ection)?\.?\s*/i, '').replace(/\s+/g, ' ').trim();
  const nutriLines = (list) => {
    const kc = list.map((m) => fluidKcal(m));
    const lines = list.map((m, i) => {
      const tag = (String(m.name).match(/^\s*\((PPN|TPN)\)/i) || [])[1];
      return [nutriName(m.name) || medName(m.name) || m.name, tag && `(${tag.toUpperCase()})`, m.dose, m.freq, kc[i] && `≈${kc[i]} kcal/d`].filter(Boolean).join(' ');
    });
    const known = kc.filter(Boolean);
    if (known.length > 1) lines.push(`IV ≈${known.reduce((a, b) => a + b, 0)} kcal/d`);
    return lines;
  };
  // diet：飲食醫令的每一行（his.js diet()）；today：今天的給藥紀錄（his.js mar().today）
  const nutritionLines = (diet, today) => [...(diet || []), ...nutriLines((today || []).filter(isNutri))];

  /* ---------- Abx 為什麼用／換（使用者 2026-12-09） ---------- */
  // 先找 note [Abx] 裡提到這個藥、有「|」的那行，取「|」之後；沒有的話，從 note 其他地方（計畫、Course）
  // 找提到這個藥、而且有理由字眼（for、due to、escalate、→、改…）的那一句，取最後一次提到的（最新）。
  // keys：藥名與學名第一個字（4 個字以上），比對不分大小寫
  const REASON = /\b(?:for|due to|d\/t|because|r\/o|cover(?:age|ing)?|emp(?:iric)?|def(?:initive)?|escalat\w*|de-?escalat\w*|switch\w*|shift\w*|upgrad\w*|downgrad\w*|chang\w*|replac\w*|stop\w*|discontinu\w*|hold|DC)\b|→|->|>|改|換|因|升級|降階|停/i;
  // 病房 30 人看下來，assessment／筆記的抗生素清單常這樣寫（使用者 2026-12-09：這種先抓）：
  //   「Tazocin 3000mg IF Q6H 11/28-11/30 emp. for HAP」「HD Brosym 1119-1202 def. wtAB」「Brosym 1204- emp.」
  //   「Ceftriaxone emp. 11/29-12/07」「11/18-12/02 Ceftriaxone emp. for CAP/UTI」「Brosym: 12/05- emp.」
  //   「11/28-30 Tazocin(Supecef意識差)」
  // 同一個藥用過兩次時，靠清單上的開始日對到 HIS 的那一段（差 2 天內）
  const LIST_WHY = /\b(?:emp(?:iric)?|def(?:initive)?|for|due to|d\/t|cover(?:ing|age)?|prophyla\w*|r\/o)\b/i;
  const LIST_DATE = /(?:\d{4}\/)?(\d{1,2})\/(\d{1,2})|\b(\d{2})(\d{2})(?=\s*[-–~])/g;
  // 範圍的後半段：「-11/30」「-30」「-1202」「-(12/13)」；左括號在日期前面的（「(11/28-11/30)」）右括號留給後面一起拿掉
  const LIST_RANGE_TAIL = /^\s*[-–~]\s*(?:\(\s*(?:\d{4}\/)?\d{1,2}(?:\/\d{1,2}|\d{2})?\s*\)|(?:\d{4}\/)?\d{1,2}(?:\/\d{1,2}|\d{2})?)?/;
  // 理由收尾：只留第一句（句點後接大寫、「;」、「, and」處切開；「emp. For」這種縮寫的點不切），括號配好、頭尾的標點拿掉
  const tidyWhy = (s) => {
    let t = String(s).split(/(?<!(?:^|\s)[A-Z])(?<!\b(?:[Ee]mp|EMP|[Dd]ef|DEF|[Ss]us|[Ss]usp|r\/o|R\/O|Dr|vs|ie|eg|e\.g|i\.e|St|spp?|cf))\.\s+(?=[A-Z])|[;；。]|,\s+(?:and|with|then)\s/)[0];
    for (let o = (t.match(/\(/g) || []).length, c = (t.match(/\)/g) || []).length; c > o && /\)\s*$/.test(t); c--) t = t.replace(/\)\s*$/, '');
    let depth = 0, cut = -1;
    for (let i = 0; i < t.length; i++) { if (t[i] === '(') { if (!depth) cut = i; depth++; } else if (t[i] === ')' && depth) depth--; }
    // 沒配好的左括號：後面只剩日期（「shift to Cefepime (12/9-」）就切掉，有字就補右括號
    if (depth) t = cut >= 3 && !/[A-Za-z\u4e00-\u9fff]/.test(t.slice(cut)) ? t.slice(0, cut) : t + ')'.repeat(depth);
    t = t.replace(/^[\s,;:|]+|[\s,;:]+$/g, '').trim(); // 「emp.」的點留著
    return t.length > 90 ? t.slice(0, 89) + '…' : t;
  };
  const LIST_NOISE = /\b\d+(?:\.\d+)?\s*(?:mg|g|gm|mcg|ug|u|iu|ml|mu|miu)\b(?:\/kg\b|(?!\/))|\b(?:IV|IF|IVF|IVD|IVA|IVP|PO|IM|SC|INH|HD|Q\d+H|QD|BID|TID|QID|QOD|STAT|HS)\b|\(?\bD\d{1,3}\)?/gi;
  function listReason(texts, ks, start, now, latest) {
    let undated = '';
    for (const text of texts) {
      for (const raw of String(text || '').split('\n')) {
        if (raw.includes('|')) continue; // 「|」那種另外處理
        const l = raw.replace(/^\s*(?:[-‧•*>#.]+|\(?\d{1,2}[.)])\s*/, '');
        const low = l.toLowerCase();
        const kpos = Math.min(...ks.map((k) => { const i = low.indexOf(k); return i < 0 ? Infinity : i; }));
        if (!Number.isFinite(kpos) || kpos > 25) continue;
        // 藥名那個字整個拿掉（「Tazocin(Supecef意識差)」的括號留下）
        let ke = kpos; while (ke < l.length && /[\w-]/.test(l[ke])) ke++;
        let ks0 = kpos; while (ks0 > 0 && /[\w-]/.test(l[ks0 - 1])) ks0--;
        // 日期先找藥名後面的（50 字內）；沒有再看行首（「11/18-12/02 Ceftriaxone emp.」）。理由只從藥名後面找
        const before = l.slice(0, ks0);
        let rest = l.slice(ke).replace(/^\s*:/, '');
        const valid = (m) => { const mo = +(m[1] || m[3]), d = +(m[2] || m[4]); return mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? { m, mo, d } : null; };
        let dm = [...rest.matchAll(LIST_DATE)].map(valid).find(Boolean) || null;
        let inRest = !!dm;
        if (dm && dm.m.index > 50) { dm = null; inRest = false; }
        // 藥名前面的日期：行首的，或緊貼在藥名前（「Tazocin (10/17 換 Brosym due to diarrhea)」的 Brosym）
        if (!dm) {
          const bs = [...before.matchAll(LIST_DATE)].map(valid).filter(Boolean);
          const near = bs.filter((x) => ks0 - (x.m.index + x.m[0].length) <= 6).pop();
          dm = (bs[0] && bs[0].m.index <= 2 ? bs[0] : near) || null;
        }
        if (dm) {
          if (start != null && Math.abs(msOf(dm.mo, dm.d, now) - new Date(start).setHours(0, 0, 0, 0)) > 2.5 * DAY) continue;
          if (inRest) rest = rest.slice(0, dm.m.index) + ' ' + rest.slice(dm.m.index + dm.m[0].length).replace(LIST_RANGE_TAIL, '');
        } else if (kpos > 4 || undated || !latest) continue; // 沒寫日期的只給這個藥最近的那段療程
        rest = rest.replace(LIST_NOISE, ' ').replace(/\(\s*\)/g, ' ').replace(/\s+/g, ' ').trim();
        const w = rest.match(LIST_WHY);
        // 「Tazocin (10/16-10/17) → Brosym (…) due to diarrhea」：箭頭後面的理由是下一個藥的
        const arrow = rest.search(/→|->|>|＞|換|改|\b(?:shift|switch|chang)\w*\s+to\b/i);
        let why = w && (arrow < 0 || w.index < arrow) ? rest.slice(w.index) : '';
        // 「Tazocin(Supecef意識差)」：藥名後面括號裡的話（要有中文或理由字眼；HIS 帶進來的「(based on piperacillin content)」不算）
        if (!why) { const par = rest.match(/^\(([^)]{2,60})\)/); if (par && (/[\u4e00-\u9fff]/.test(par[1]) || REASON.test(par[1]))) why = par[1]; }
        why = tidyWhy(why);
        if (!why) continue;
        if (dm) return why;
        undated = why;
      }
    }
    return undated;
  }
  // opt.texts：assessment、筆記、入摘這些另外要翻的文字（照優先順序）；opt.start：HIS 上這段療程的開始時間；
  // opt.latest：false 表示同一個藥後來還有一段療程（沒寫日期的清單行不給它）
  // opt.course：筆記的 Course／Timeline（最後一步才翻，行首日期要落在 opt.start～opt.end 裡）
  function abxReason(abxText, body, keys, opt = {}) {
    const ks = (keys || []).filter((k) => k && k.length >= 4).map((k) => k.toLowerCase());
    if (!ks.length) return '';
    const has = (l) => { const s = l.toLowerCase(); return ks.some((k) => s.includes(k)); };
    const listed0 = listReason([body, abxText, ...(opt.texts || [])], ks, opt.start, opt.now != null ? opt.now : (+new Date()), opt.latest !== false);
    if (listed0) return `| ${listed0}`;
    // 「|」之後要像理由（有理由字眼、日期或中文）；「| based on piperacillin content」「| tenofovir alafenamide」這種劑量說明不算
    const line = String(abxText || '').split('\n').find((l) => {
      if (!has(l) || !l.includes('|')) return false;
      const after = l.slice(l.indexOf('|') + 1);
      return !/^\s*based on \w+ content/i.test(after) && (REASON.test(after) || /\d{1,2}\/\d{1,2}|\b\d{4}\b|[\u4e00-\u9fff]/.test(after));
    });
    if (line) { const t = tidyWhy(line.slice(line.indexOf('|') + 1)); if (t) return `| ${t}`; }
    // [Abx] 裡沒寫「|」的那行（「Cefuroxime 11/23-12/03 DC」）只是用藥清單，不當理由
    const listed = new Set(String(abxText || '').split('\n').map((l) => l.trim()).filter(Boolean));
    const DATE = /^\s*[-‧•*.]?\s*(\d{1,2}\/\d{1,2}(?:[-–]\d{0,2}\/?\d{0,2})?)\s*:?\s*/;
    // 別段療程的清單行（「Cefepime … 11/25-11/27 emp. … changed to Tazocin …」）也不當這段的理由
    const LISTISH = /^\s*(?:[-‧•*>#.]+|\(?\d{1,2}[.)])?\s*[A-Za-z][\w/-]*[\s:(].{0,40}?(?:\d{1,2}\/\d{1,2}|\b\d{4})\s*[-–~]/;
    // 筆記 Course 的日期要落在這段療程裡（前後各 2 天）：先看這一句裡的日期（「2026/11/13」「10/14 換 …」），沒有再看行首（「1028 UTI …」）
    const LEAD = /^\s*[-‧•*.>]*\s*(\d{2})(\d{2})(?=[\s:：])/;
    const ANY = /(?:\b\d{4}\/)?\b(\d{1,2})\/(\d{1,2})\b/g;
    const now = opt.now != null ? opt.now : (+new Date());
    const dateIn = (t) => {
      for (const m of String(t).matchAll(ANY)) if (+m[1] >= 1 && +m[1] <= 12 && +m[2] >= 1 && +m[2] <= 31) return [+m[1], +m[2]];
      const m = String(t).match(LEAD);
      return m && +m[1] >= 1 && +m[1] <= 12 && +m[2] >= 1 && +m[2] <= 31 ? [+m[1], +m[2]] : null;
    };
    const inCourse = (c, l) => {
      const md0 = dateIn(c) || dateIn((l.match(/^\s*[-‧•*.>]*\s*\d[\d/]*\s/) || [''])[0]);
      if (!md0) return opt.latest !== false; // 沒寫日期的只給這個藥最近的那段療程
      if (opt.start == null) return true;
      const t = msOf(md0[0], md0[1], now), s0 = new Date(opt.start).setHours(0, 0, 0, 0);
      return t >= s0 - 2 * DAY && t <= (opt.end != null ? opt.end : now) + 2 * DAY;
    };
    const scan = (text, course) => {
      let hit = '';
      for (const l of String(text || '').split('\n')) {
        if (l.includes('|') || !has(l) || listed.has(l.trim()) || LISTISH.test(l)) continue;
        // 行首的日期留著（Course 那種一天一行），句子只取提到這個藥的那句：「;」「。」或句點後接大寫字母處切開
        const dm = l.match(DATE);
        const rest = dm ? l.slice(dm[0].length) : l;
        // 「(1)… (2)…」這種待辦清單一項一項切開；有問號的是待確認事項（「DC Baktar?」），不是理由
        for (const c of rest.split(/[;；。]\s*|\.\s+(?=[A-Z])|\s*\(\d{1,2}\)\s*/)) {
          if (!has(c) || !REASON.test(c) || /[?？]/.test(c)) continue;
          if (course && !inCourse(c, l)) continue;
          const t = c.replace(/^[\s.\-‧•*>#]+/, '').replace(/\.\s*$/, '').trim();
          if (!t) continue;
          const s = tidyWhy((dm ? `${dm[1]} ` : '') + t);
          if (s) hit = s;
        }
      }
      return hit;
    };
    // 先看最新 note；沒有再翻筆記的 Course（使用者 2026-12-09），取最後一次提到的
    let hit = scan(body, false);
    if (!hit) for (const t of opt.course || []) hit = scan(t, true) || hit;
    return hit ? `| ${hit}` : '';
  }

  /* ---------- Meds 分類：ATC 第一碼（使用者 2026-12-09） ---------- */
  const ATC_GROUP = [['A', '腸胃與代謝'], ['B', '血液'], ['C', '心血管'], ['H', '荷爾蒙'], ['J', '抗感染'], ['L', '抗腫瘤與免疫'], ['N', '神經'], ['R', '呼吸'],
    ['M', '肌肉骨骼'], ['G', '泌尿生殖'], ['D', '皮膚'], ['S', '眼耳'], ['P', '抗寄生蟲'], ['V', '其他']];
  // items：{ atc: [ATC 碼], start: ms, ... } → [{ name, items }]，分類照上表的順序，類內照開始時間（早的在前）
  function medGroups(items) {
    const keyOf = (x) => { const c = String((x.atc || [])[0] || '').trim().charAt(0).toUpperCase(); return ATC_GROUP.some(([k]) => k === c) ? c : 'V'; };
    const t = (x) => (Number.isFinite(x.start) ? x.start : Infinity);
    return ATC_GROUP.map(([k, name]) => ({ name, items: items.filter((x) => keyOf(x) === k).sort((a, b) => t(a) - t(b)) })).filter((g) => g.items.length);
  }

  /* ---------- 給氧：裝置、醫囑、一筆紀錄的設定（工作畫面的給氧列與「Codex 交班」共用） ---------- */
  const O2DEV = [[/HFNC|high\s*flow|HFO/i, 'HFNC', 4], [/NRM|non-?rebreath/i, 'NRM', 3], [/venturi|V\/?M\b/i, 'Venturi', 2], [/Bi-?PAP|NIV|NIPPV/i, 'BiPAP', 5], [/CPAP/i, 'CPAP', 5], [/ventilator|呼吸器|\bMV\b|\bvent\b|endo|ETT/i, 'Vent', 6], [/collar/i, 'Collar', 2], [/trach|T-?piece/i, 'Trach', 2], [/VCR/, 'VCR', 2], [/mask|面罩/i, 'Mask', 2], [/N\/?C\b|cannula|nasal|鼻/i, 'N/C', 1]];
  const devOf = (s) => O2DEV.find(([re]) => re.test(s)) || null;
  // 給氧醫囑：只看「特殊醫囑」與括號前的本名（心臟超音波這類檢查醫囑的括號裡也會寫「mask > 5 L/min」）。items＝his.js orders().items
  function o2Orders(items) {
    const list = [], open = new Map();
    for (const o of (items || []).slice().sort((a, b) => a.ms - b.ms)) {
      const head = String(o.name || '').replace(/\s*特殊醫囑[\s\S]*$/, '').split(/[(（]/)[0].trim();
      if (!/^(?:On\b|Humidified|O2\b|Oxygen)/i.test(head) || /SpO2|monitor/i.test(head)) continue;
      const d = devOf(head); if (!d) continue;
      const nm = o.name;
      const num = (re) => +((nm.match(re) || [])[1] || 0) || null;
      const fio2 = num(/(?:選項|FiO2)\s*[:：]?\s*[^%)]*?(\d{2,3})\s*%/i), flow = num(/(\d+(?:\.\d+)?)\s*L(?:\s*\/\s*min)?\b/i);
      const ipap = num(/IPAP\s*[:：=]?\s*(\d+)/i), epap = num(/EPAP\s*[:：=]?\s*(\d+)/i), ip = num(/\bIP\s*[:：=]?\s*(\d+)/), peep = num(/PEEP\s*[:：=]?\s*(\d+)/i);
      const prn = /Frequency\s*:\s*PRN/i.test(nm);
      const txt = [d[1], fio2 && fio2 + '%', flow && flow + 'L', ipap && `IPAP ${ipap}`, epap && `EPAP ${epap}`, ip && `IP ${ip}`, peep && `PEEP ${peep}`].filter(Boolean).join(' ');
      const key = d[1] + '|' + txt;
      if (/刪除/.test(o.act)) {
        // 刪掉的那筆：同設定的先關，沒有就關同裝置最早開的那筆
        const k = open.has(key) ? key : [...open.keys()].find((x) => x.startsWith(d[1] + '|'));
        if (k) { open.get(k).b = o.ms; open.delete(k); }
        continue;
      }
      if (open.has(key)) continue;   // ReNew、修改但設定沒變
      const r = { a: o.ms, b: null, dev: d[1], rank: d[2], fio2, flow, ipap, epap, ip, peep, prn, txt: txt + (prn ? ' PRN' : ''), name: head };
      list.push(r); open.set(key, r);
    }
    return list;
  }
  const o2OrdersAt = (list, t) => list.filter((r) => r.a <= t && (r.b == null || r.b > t));
  // 同時有好幾筆給氧醫囑時，代表的那筆：常規的優先於 PRN，再取裝置等級高的
  const o2OrderMain = (list, t) => o2OrdersAt(list, t).sort((p, q) => (p.prn - q.prn) || (q.rank - p.rank))[0] || null;
  // v：{ t, o2, o2dev }；orders＝o2Orders() 的結果。回傳 { on, rank, est, dev, from, txt }
  const o2Of = (v, orders = []) => {
    const raw = String((v && v.o2) || '').replace(/^[\s,，]+|[\s,，]+$/g, '');
    const recDev = v && v.o2dev ? devOf(v.o2dev) || [null, v.o2dev, 2] : null;
    if (!recDev && (!raw || /^(?:RA|room\s*air|-+)$/i.test(raw))) return { on: false, rank: 0, est: 21, txt: 'RA' };
    const fio2 = +((raw.match(/(\d{2,3})\s*%/) || [])[1] || 0) || null;
    const flow = +((raw.match(/(\d+(?:\.\d+)?)\s*(?:L|lpm)\b/i) || [])[1] || 0) || null;
    let dev = '', rank = null, from = '';
    if (recDev) { dev = recDev[1]; rank = recDev[2]; from = '紀錄'; }
    else {
      const t = devOf(raw);
      if (t) { dev = t[1]; rank = t[2]; from = '紀錄'; }
      // 流量 ≥ 20 L 時低流量裝置（N/C、面罩，等級 < HFNC）的醫囑不拿來補：鼻導管給不到 30 L，照下面依流量推測 HFNC（2026-12-15）
      else if (v && v.t != null && (fio2 || flow)) { const o = o2OrderMain(orders, v.t); if (o && !o.prn && !(flow >= 20 && o.rank < 4)) { dev = o.dev; rank = o.rank; from = '醫囑'; } }
    }
    if (!dev && flow >= 20) { dev = 'HFNC'; rank = 4; from = '流量'; }
    if (!fio2 && !flow && !dev) return { on: !/^21\s*%?$/.test(raw), rank: null, est: null, txt: raw };
    if (fio2 === 21 && !flow && !dev) return { on: false, rank: 0, est: 21, txt: 'RA' };
    const est = fio2 || (flow ? Math.min(90, 21 + 4 * flow) : 30);
    return { on: true, rank, est, from, dev, fio2, flow, txt: [dev, fio2 && fio2 + '%', flow && flow + 'L'].filter(Boolean).join(' ') };
  };
  /**
   * 病程 note 的 [O2]／[Resp] 一行：「HFNC(30%,30L) SpO2: 99%」（使用者 2026-12-15 照自己 note 的寫法）。
   * v＝有 SpO2 的那一筆生命徵象 { t, spo2, o2, o2dev }；orders＝o2Orders() 的結果。
   * 裝置以紀錄為準；紀錄只有數字時用當時有效的常規給氧醫囑補；紀錄完全沒填給氧寫 RA（BiPAP、CPAP、呼吸器的常規醫囑例外，照醫囑寫）。
   * 回傳 { text, from }：from＝'紀錄'｜'醫囑'｜'流量'（依流量推測 HFNC）｜''（RA 或沒有資料）
   */
  function o2Line(v, orders = []) {
    if (!v || v.spo2 == null) return { text: '', from: '' };
    // 護理紀錄的「%,1.0L,Cannula」「-%,-L」：只剩單位、沒有數字的格子拿掉
    const raw = String(v.o2 || '').split(/\s*,\s*/).map((x) => x.trim()).filter((x) => x && !/^-?(?:%|L|L\/min)?$/i.test(x)).join(' ');
    const sets = (fio2, flow, o) => [fio2 && fio2 + '%', flow && flow + 'L', o && o.ipap && `IPAP ${o.ipap}`, o && o.epap && `EPAP ${o.epap}`, o && o.ip && `IP ${o.ip}`, o && o.peep && `PEEP ${o.peep}`].filter(Boolean);
    const head = (dev, ss) => (ss.length ? `${dev || 'O2'}(${ss.join(',')})` : dev || 'RA');
    const tail = ` SpO2: ${v.spo2}%`;
    if (!raw && !v.o2dev) {
      // 紀錄沒填給氧＝room air（和時間軸的給氧色條同一個判讀）。N/C、面罩、HFNC 的醫囑常在停氧後還留著
      // （20-01 停了氧，12/17 的 N/C 3L with titration 沒刪，2026-12-29），只有 BiPAP、CPAP、呼吸器的醫囑拿來補
      const o = o2OrderMain(orders, v.t);
      return o && !o.prn && o.rank >= 5 ? { text: head(o.dev, sets(o.fio2, o.flow, o)) + tail, from: '醫囑' } : { text: 'RA' + tail, from: '' };
    }
    const s = o2Of({ t: v.t, o2: raw, o2dev: v.o2dev }, orders);
    if (!s.on) return { text: (s.txt || 'RA') + tail, from: s.txt === 'RA' ? '' : '紀錄' };
    // 紀錄沒寫的設定（BiPAP 的 IPAP／EPAP、只勾了裝置沒填流量）用同一種裝置的常規給氧醫囑補
    const m = o2OrderMain(orders, v.t), o = m && !m.prn && m.dev === s.dev ? m : null;
    const noNum = !s.fio2 && !s.flow;
    return { text: head(s.dev, sets(noNum && o ? o.fio2 : s.fio2, noNum && o ? o.flow : s.flow, o)) + tail, from: s.from || '紀錄' };
  }

  return { o2Orders, o2OrdersAt, o2OrderMain, o2Of, abxReason, medGroups, kindOf, sections, headDate, msOf, entries, timelineOf, todayEvent, mergeEntries, courseText, isNarrative, diagnosisOf, hpiOf, admNorm, bucket, trimLab, pullLab, align, hash, deidentify, prompt, prompts, parseReply, entriesFromCourse, tsv, sheetHtml, dw, abbreviate, imgName, pathoPositive, FLORA, allNeg, o2Line, fluidKcal, medName, isNutri, nutriLines, nutritionLines };
})();
if (typeof module !== 'undefined') module.exports = PNW_HANDOFF_CORE; else window.PNW_HANDOFF_CORE = PNW_HANDOFF_CORE;
