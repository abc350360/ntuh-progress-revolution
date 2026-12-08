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
  function sections(text) {
    const out = [];
    let cur = { h: '', kind: 'pre', lines: [] };
    out.push(cur);
    for (const raw of String(text || '').replace(/\r/g, '').split('\n')) {
      const l = raw.replace(/^\s*[AP]:\s(?=\s*\[)/, '');
      let m = l.match(/^\s*-*\s*\[([^\]\n]{1,40})\]\s*-*\s*(.*)$/);
      if (m && /^\d{1,2}\/\d{1,2}$/.test(m[1].trim())) m = null;
      if (!m) { const e = l.match(/^\s*={2,}\s*([^=\n]{1,40}?)\s*={2,}\s*$/); if (e) m = [e[0], e[1], '']; }
      if (!m) { const e = l.match(/^\s*<([A-Za-z][^>\n]{0,30})>\s*(.*)$/); if (e) m = [e[0], e[1], e[2]]; }
      if (!m) { const e = l.match(/^\s*\{([^}\n]{1,30})\}\s*$/); if (e) m = [e[0], e[1], '']; }
      // 「# Fournier's gangrene」「# AKI & PE:」：一個 # 加空白再接字（「#. 診斷」「#1 …」不算）；[Active] 底下的「# 診斷」也不算
      if (!m && cur.kind !== 'diag') { const e = l.match(/^\s*#{1,2}\s+([A-Za-z][^\n]{0,60}?)\s*:?\s*$/); if (e) m = [e[0], e[1], '']; }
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
    return [notes.length ? `（略：${notes.join('、')}）` : '', ...list.map((e) => `- ${e.md} ${e.text}`)].filter(Boolean).join('\n');
  }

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
      if (/^\s*(?:\[?present illness\]?|history of present illness)\s*:?\s*$/i.test(l)) continue;
      out.push(l.trim());
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  /* ---------- 計畫與其他段落 ---------- */
  const secText = (s) => `[${s.h}]\n${s.lines.join('\n').trim()}`.trim();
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
  function trimLab(labText, opt = {}) {
    const { keep = 3, keepRow = () => true, keepPending = () => true, drop = /^DC$/i, cell = 14 } = opt;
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
        const t = rebuild(b.head, b.rows.filter((r) => keepRow(r.trim().split(/\s/)[0])).slice(-keep), tables.length ? '' : label, cell);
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
  function rebuild(head, rows, label = 'Date', cell = 0) {
    if (!rows.length) return '';
    const cut = cutter([head, ...rows]);
    const short = (c) => (cell && c.length > cell ? c.slice(0, cell - 1) + '…' : c);
    const H = cut(head), R = rows.map((r) => cut(r).map((c, k) => (k ? short(c) : c)));
    const keepCol = H.map((h, k) => k === 0 || R.some((r) => r[k] && r[k] !== '-'));
    const cols = H.map((_, k) => k).filter((k) => keepCol[k]);
    if (cols.length < 2) return '';
    const H2 = H.map((h, k) => (k === 0 ? label : h));
    const cw = cols.map((k) => Math.max(dw(H2[k]), ...R.map((r) => dw(r[k] || '-'))));
    const line = (cells) => cols.map((k, j) => pad(cells[k] || (j ? '-' : ''), cw[j])).join(' ').replace(/\s+$/, '');
    return [line(H2), ...R.map(line)].join('\n');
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
  /** 去識別：病歷號、身分證字號、病人姓名 */
  function deidentify(text, names) {
    let t = String(text || '').replace(/\b[A-Z][12]\d{8}\b/g, '<ID>').replace(/\b\d{7,10}\b/g, '<No>');
    for (const n of names || []) if (n && n.length >= 2) t = t.split(n).join('病人');
    return t;
  }
  const PROMPT_HEAD = `把下面每位病人的住院經過改寫成交班單用的 timeline。規則：
1. 每位病人先照抄「### 代號」那一行，下面一個事件一行，格式「- MM/DD 事件」，由舊到新排。
2. 同一天的事件放在同一行，用「; 」分隔。日期範圍寫「- MM/DD–MM/DD 事件」。
3. 只用原文有的資訊，不要補充或推測。原文沒有日期的事件寫「- ??/?? 事件」，放在最前面。
4. 每行盡量短（120 字內），保留醫療英文、藥名、劑量、檢查結果數字。
5. 只輸出 timeline，不要前言、結語或其他說明。`;
  function prompt(items) {
    return PROMPT_HEAD + '\n\n' + items.map((it) => `### ${it.key}\n${it.text.trim()}`).join('\n\n');
  }
  /** ChatGPT 的回覆：依「### 代號」切開，回傳 { 代號: timeline 文字 } */
  function parseReply(text) {
    const out = {};
    let key = null;
    for (const raw of String(text || '').replace(/\r/g, '').split('\n')) {
      const m = raw.match(/^\s*#{2,4}\s*(P\d{2,3})\b/);
      if (m) { key = m[1]; out[key] = []; continue; }
      if (key && raw.trim()) out[key].push(raw.trim().replace(/^[*•]\s+/, '- '));
    }
    for (const k of Object.keys(out)) out[k] = out[k].filter((l) => /^-\s/.test(l)).join('\n');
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

  return { kindOf, sections, headDate, msOf, entries, timelineOf, todayEvent, mergeEntries, courseText, isNarrative, diagnosisOf, hpiOf, admNorm, bucket, trimLab, pullLab, align, hash, deidentify, prompt, parseReply, entriesFromCourse, tsv, sheetHtml, dw };
})();
if (typeof module !== 'undefined') module.exports = PNW_HANDOFF_CORE; else window.PNW_HANDOFF_CORE = PNW_HANDOFF_CORE;
