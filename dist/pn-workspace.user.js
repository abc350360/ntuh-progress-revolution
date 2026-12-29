// ==UserScript==
// @name         NTUH Progress note 工作畫面
// @namespace    local.ntuh-progress-note
// @version      0.11.3
// @description  在病程頁右側顯示生命徵象時間軸、I/O、用藥與醫囑變動、Lab、培養與藥敏、影像報告，並可把內容插入 note。只讀資料，不會自己儲存病歷。
// @match        *://*.ntuh.gov.tw/WebApplication/InPatient/Ward/InsertProgressNoteContent.aspx*
// @match        *://*.ntuh.gov.tw/WebApplication/InPatient/Ward/OpenWard.aspx*
// @grant        none
// @run-at       document-idle
// ==/UserScript==
(() => {
// ---- src/pn-lab.js ----
// 檢驗整理（表格＋緊湊）輸出的後處理：合併 Renal & e-、去 eGFR/Glucose、只留上一篇 note 之後的新列、標 pending。
// 輸出的寫法（使用者 2026-11-16）：培養與病原檢驗放 [Pathogen] 段、影像放 [Image] 段，都不在 [Lab] 底下；
// 這兩段一筆一行，日期寫 <MM/DD>（方括號留給段落標題）。輸入（檢驗整理）仍是「#. Culture:」＋[MM/DD]。
const PNLab = (() => {
  const DROP_COLS = new Set(['eGFR', 'Glucose']);
  const COL_GAP = 2, MAX_COLS = 8, EMPTY = '-';
  const dayOf = (label) => String(label).split(' ')[0];
  const dayNum = (d) => { const m = String(d).match(/^(\d{1,2})\/(\d{1,2})/); return m ? +m[1] * 100 + +m[2] : -1; };
  const timeNum = (label) => { const m = String(label).match(/(\d{1,2}):(\d{2})/); return m ? +m[1] * 60 + +m[2] : -1; };
  const cmpLabel = (a, b) => (dayNum(a) - dayNum(b)) || (timeNum(a) - timeNum(b));

  // 以「所有行在該位置都是空白、且連續 ≥2 格」切欄（檢驗整理用 2 格欄距＋補齊對齊）
  function parseBlock(lines) {
    const w = Math.max(...lines.map((l) => l.length));
    const blank = [];
    for (let i = 0; i < w; i++) blank[i] = lines.every((l) => (l[i] || ' ') === ' ');
    const starts = [];
    for (let i = 0; i < w; i++) {
      if (blank[i]) continue;
      if (i === 0 || (blank[i - 1] && (i < 2 || blank[i - 2]))) starts.push(i);
    }
    // 表頭第一欄（日期欄）是空白，所以日期欄起點固定為 0
    if (starts[0] !== 0) starts.unshift(0);
    const cut = (l) => starts.map((s, k) => (l.slice(s, k + 1 < starts.length ? starts[k + 1] : undefined) || '').trim());
    const head = cut(lines[0]).slice(1);
    const rows = lines.slice(1).map(cut).map((c) => ({ label: c[0], vals: Object.fromEntries(head.map((h, k) => [h, c[k + 1] || EMPTY])) }));
    return { cols: head, rows };
  }

  function parse(text) {
    const groups = []; let g = null; let block = [];
    const flush = () => { if (g && block.length) { const b = parseBlock(block); for (const c of b.cols) if (!g.cols.includes(c)) g.cols.push(c); for (const r of b.rows) { const ex = g.rows.find((x) => x.label === r.label); if (ex) Object.assign(ex.vals, r.vals); else g.rows.push(r); } } block = []; };
    for (const line of String(text || '').replace(/\r/g, '').split('\n')) {
      const m = line.match(/^#\.\s*(.+?):?\s*$/);
      if (m) { flush(); g = { name: m[1], cols: [], rows: [], culture: /^Culture$/i.test(m[1]), lines: [] }; groups.push(g); continue; }
      if (!g || !line.trim()) continue;
      if (g.culture) { g.lines.push(line.trim()); continue; }
      if (/^\s/.test(line)) flush();          // 表頭（日期欄空白）＝新的一段表格
      block.push(line);
    }
    flush();
    return groups;
  }

  function buildTable(title, cols, rows) {
    if (!cols.length || !rows.length) return null;
    const labelW = Math.max(...rows.map((r) => r.label.length));
    const blocks = [];
    for (let s = 0; s < cols.length; s += MAX_COLS) {
      const idx = cols.slice(s, s + MAX_COLS);
      const rr = rows.filter((r) => idx.some((c) => r.vals[c] && r.vals[c] !== EMPTY));
      if (!rr.length) continue;
      const cw = idx.map((c) => Math.max(c.length, ...rr.map((r) => (r.vals[c] || EMPTY).length)));
      const line = (label, get) => (label.padEnd(labelW) + idx.map((c, k) => ' '.repeat(COL_GAP) + get(c).padEnd(cw[k])).join('')).replace(/\s+$/, '');
      blocks.push([line('', (c) => c), ...rr.map((r) => line(r.label, (c) => r.vals[c] || EMPTY))].join('\n'));
    }
    return blocks.length ? `#. ${title}\n${blocks.join('\n')}` : null;
  }

  // 同一天若只剩一列就只顯示日期；日期列與時間列並存時，把日期列併進當天第一個不衝突的時間列
  function tidyRows(rows) {
    const byDay = new Map();
    for (const r of rows) { const d = dayOf(r.label); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d).push(r); }
    const out = [];
    for (const [d, rs] of byDay) {
      const plain = rs.filter((r) => r.label === d), timed = rs.filter((r) => r.label !== d).sort((a, b) => cmpLabel(a.label, b.label));
      for (const p of plain) {
        const has = (r) => Object.entries(r.vals).some(([, v]) => v && v !== EMPTY);
        const tgt = timed.find((t) => Object.entries(p.vals).every(([k, v]) => !v || v === EMPTY || !t.vals[k] || t.vals[k] === EMPTY));
        if (tgt) { for (const [k, v] of Object.entries(p.vals)) if (v && v !== EMPTY) tgt.vals[k] = v; } else if (has(p)) timed.push(p);
      }
      const keep = (timed.length ? timed : plain).filter((r) => Object.values(r.vals).some((v) => v && v !== EMPTY));
      if (keep.length === 1) keep[0].label = d;
      out.push(...keep);
    }
    return out.sort((a, b) => cmpLabel(a.label, b.label));
  }

  // 上一篇 note 的 [Lab] 段最後一個日期；沒有 [Lab] 段回 -1（＝全部列出）
  function lastNoteLabDay(note) {
    const lines = String(note || '').replace(/\r/g, '').split('\n');
    const i = lines.findIndex((l) => /^\s*\[Lab\]/i.test(l));
    if (i < 0) return -1;
    let last = -1;
    for (let k = i + 1; k < lines.length; k++) {
      if (/^\s*\[[A-Za-z]/.test(lines[k]) || /^\s*==/.test(lines[k])) break;
      const m = lines[k].trim().match(/^(\d{1,2})\/(\d{1,2})\b/);
      if (m) last = Math.max(last, +m[1] * 100 + +m[2]);
    }
    return last;
  }

  // 醫囑項目 → 檢驗整理的類別與欄位（pending 填回各類別用）
  const LAB_MAP = [
    [/CBC/i, 'Hemogram', ['WBC', 'Hb', 'MCV', 'Plt']], [/WBC Classification|WBC D\/C/i, 'Hemogram', ['Seg']],
    [/CRP/i, 'Hemogram', ['CRP']], [/Procalcitonin/i, 'Hemogram', ['PCT']],
    [/^UN\b|\bBUN\b|Urea/i, 'Renal & e-', ['BUN']], [/Creatinine/i, 'Renal & e-', ['CRE']], [/Uric/i, 'Renal & e-', ['UA']],
    [/Sodium|\bNa\b/i, 'Renal & e-', ['Na']], [/Potassium|\bK\b/, 'Renal & e-', ['K']], [/Chloride|\bCl\b/, 'Renal & e-', ['Cl']],
    [/Calcium|\bCa\b/, 'Renal & e-', ['Ca']], [/Phosph|^P(?=\s*(?:\(|$))/i, 'Renal & e-', ['P']], [/Magnesium|\bMg\b/, 'Renal & e-', ['Mg']],
    [/\bALT\b|GPT/i, 'Liver', ['ALT']], [/\bAST\b|GOT/i, 'Liver', ['AST']], [/Bilirubin[-,]?\s*(?:T\b|total)|T-Bil|\bBIL\.?\s*T\b/i, 'Liver', ['T-Bil']],
    [/Bilirubin[-,]?\s*(?:D\b|direct)|D-Bil|\bBIL\.?\s*D\b/i, 'Liver', ['D-Bil']], [/Total\s*Protein|^TP\b/i, 'Liver', ['TP']], [/Albumin/i, 'Liver', ['Alb']], [/\bALP\b|Alkaline/i, 'Liver', ['ALP']], [/GGT/i, 'Liver', ['GGT']],
    [/\bPT\b|Prothrombin/i, 'Coagulation', ['PT', 'INR']], [/a\.?P\.?T\.?T|\bPTT\b/i, 'Coagulation', ['aPTT']], [/\bFDP\b|Fibrin(?:ogen)? degradation/i, 'Coagulation', ['FDP']],
    [/\bACTH\b|Adrenocorticotropic/i, 'Adrenal', ['ACTH']], [/Cortisol/i, 'Adrenal', ['Cortisol']],
    [/NT-?pro/i, 'Cardiac', ['NT-proBNP']], [/CK-MB/i, 'Cardiac', ['CK-MB']], [/\bCK\b/, 'Cardiac', ['CK']], [/Troponin/i, 'Cardiac', ['TnT']],
    [/Amylase|\bAMY\b/i, 'Pancreas', ['AMY']], [/Lipase|\bLip\b/i, 'Pancreas', ['Lip']],
  ];
  // 藥物濃度（TDM）：在 [Lab] 裡自成一組「#. Drug」（使用者 2026-11-17）
  const DRUGS = [
    [/tacrolimus|FK-?506/i, 'Tacrolimus'], [/sirolimus|rapamycin/i, 'Sirolimus'], [/everolimus|certican/i, 'Everolimus'], [/cyclosporin|ciclosporin/i, 'Cyclosporine'],
    [/vancomycin/i, 'Vancomycin'], [/digoxin/i, 'Digoxin'], [/amikacin/i, 'Amikacin'], [/gentamicin/i, 'Gentamicin'], [/teicoplanin/i, 'Teicoplanin'], [/voriconazole/i, 'Voriconazole'],
    [/phenytoin/i, 'Phenytoin'], [/valpro/i, 'Valproic acid'], [/carbamazepine/i, 'Carbamazepine'], [/phenobarb/i, 'Phenobarbital'], [/theophylline/i, 'Theophylline'], [/lithium/i, 'Lithium'], [/methotrexate/i, 'Methotrexate'],
  ];
  const drugOf = (s) => { const d = DRUGS.find(([re]) => re.test(String(s))); return d ? d[1] : ''; };
  const pancreasOf = (s) => /^(?:AMY|Amylase)$/i.test(String(s).trim()) ? 'AMY' : /^(?:Lip|Lipase)$/i.test(String(s).trim()) ? 'Lip' : '';
  // 病原檢驗但檢驗整理把它排成表格欄位的：Multiplex PCR panel 的各個目標、抹片染色。這些屬於 [Pathogen]，不留在 Lab 表格裡
  const PANEL_COL = /^(?:Staphylococcus aureus|Streptococcus (?:pneumoniae|pyogenes|agalactiae)|Haemophilus influenzae|Moraxella catarrhalis|Klebsiella (?:pneumoniae(?: group)?|aerogenes|oxytoca)|Pseudomonas aeruginosa|Serratia marcescens|E\. ?coli|Escherichia coli|Acinetobacter calcoaceticus-baumannii complex|Entero?bacter cloacae complex|Proteus spp\.?|Mycoplasma pneumoniae|Legionella pne\w+|Chlamydia pneumoniae|Bordetella \w+|Influenzae? [AB]\b.*|Coronavirus.*|Respiratory Syncytial virus|Parainfluenzae? Virus.*|Adenovirus|Human Rhinovirus\/Enterovirus|Human Metapneumovirus|MERS.*)$/i;
  const PANEL_BACT = /Staphylococcus|Streptococcus|Haemophilus|Moraxella|Klebsiella|Pseudomonas|Serratia|coli|Acinetobacter|bacter cloacae|Proteus|Legionella/i;
  const STAIN_COL = /^(?:AF Stain|Acid fast stain|Gram'?s? stain|KOH|India ink)/i;
  // HIS 來源也出現 calcoacceticus（多一個 c）；連字號／空白、單號附加的 #1 同樣不改變分類。
  const panelCol = (c) => PANEL_COL.test(String(c).trim()) || /^Acinetobacter(?:\s+(?:(?:calcoaceticus|calcoacceticus)[-–\s]+)?baumannii)?(?:\s+complex)?(?:\s*#\d+)?$/i.test(String(c).trim());
  // 不是培養、但屬於 [Pathogen] 的單項病原檢驗（使用者 2026-12-03：TB PCR、Chlamydiae Antigen 這類被漏掉）。
  // 清單取自使用者個人套餐（ntuh-orders）裡放在「培養／其他 Pathogen」段的檢驗。醫囑名稱與 Lab 表格欄位都用這張表對到同一個名稱，
  // pending 才能被之後出來的結果換掉。HBsAg、Anti-HCV 這類肝炎篩檢不在這裡，留在 Lab 的 Serology。
  const PATHO_TESTS = [
    [/\bTB\b.*PCR|MTB.*PCR|M\.?\s*tuberculosis.*(?:PCR|DNA)|Mycobacterium tuberculosis complex/i, 'TB PCR'],
    [/QuantiFERON|\bIGRA\b|T-?SPOT/i, 'IGRA'],
    [/Chlamyd\w*\s+(?:pneumoniae\s+)?IgM/i, 'Chlamydia pneumoniae IgM'], [/Chlamyd\w*\s+(?:pneumoniae\s+)?IgG/i, 'Chlamydia pneumoniae IgG'],
    [/Chlamyd\w*.*(?:\bAg\b|Antigen)/i, 'Chlamydia Ag'],
    [/Mycoplasma.*IgM/i, 'Mycoplasma IgM'], [/Mycoplasma.*IgG/i, 'Mycoplasma IgG'], [/Mycoplasma.*(?:PCR|DNA)/i, 'Mycoplasma PCR'],
    [/Legionella/i, 'Legionella urine Ag'], [/Pneumococ\w*.*(?:\bAg\b|antigen|screen)|Urinary pneumococcal/i, 'Pneumococcal urine Ag'],
    [/Aspergillus.*IgG/i, 'Aspergillus IgG'], [/Aspergillus|Galactomannan/i, 'Aspergillus Ag'],
    [/beta-?\s*D-?\s*glucan|\b1,?3-?β|β-?D-?glucan/i, 'β-D-glucan'],
    [/Cryptococ/i, 'Cryptococcal Ag'], [/India\s*ink/i, 'India ink'],
    [/(?:CMV|Cytomegalo\w*).*(?:Viral\s*Load|DNA|PCR)/i, 'CMV viral load'], [/(?:CMV|Cytomegalo\w*).*IgM/i, 'CMV IgM'], [/(?:CMV|Cytomegalo\w*).*IgG/i, 'CMV IgG'], [/(?:CMV|Cytomegalo\w*).*(?:pp65|antigen)/i, 'CMV Ag'],
    [/(?:EBV|Epstein).*(?:Viral\s*Load|DNA|PCR)/i, 'EBV viral load'],
    [/HIV.*(?:Viral\s*Load|RNA)/i, 'HIV viral load'], [/HIV/i, 'HIV Ag/Ab'],
    [/HBV.*(?:Viral\s*Load|DNA)/i, 'HBV DNA'], [/HCV.*(?:Viral\s*Load|RNA)/i, 'HCV RNA'],
    [/Pneumocystis|\bPJP\b/i, 'PJP PCR'],
    [/difficile|C\.\s*diff/i, 'C. difficile'], [/Rotavirus/i, 'Rotavirus Ag'], [/Norovirus/i, 'Norovirus'],
    [/Respiratory syncytial|\bRSV\b/i, 'RSV'], [/Parainfluenza\w*\s*(?:Ag)?[-\s]*(\d)/i, 'Parainfluenza $1'],
    [/Varicella|\bVZV\b/i, 'VZV'], [/Herpes simplex|\bHSV\b/i, 'HSV'], [/Toxoplasma/i, 'Toxoplasma'],
    [/Dengue|\bNS1\b/i, 'Dengue'], [/Malaria/i, 'Malaria'], [/Leptospira/i, 'Leptospira'], [/Scrub typhus|Tsutsugamushi/i, 'Scrub typhus'], [/Rickettsia|Q fever/i, 'Rickettsia'],
    [/Virus isolation/i, 'Virus isolation'],
    // 梅毒篩檢歸 [Pathogen]（使用者 2026-12-08）
    [/Syphilis|S\.T\.S|VDRL|\bRPR\b|TPPA|TPHA|Treponem/i, 'Syphilis'],
  ];
  // EBV 的抗體（VCA、EA、EBNA）各自一項，名稱照原本的寫
  const pathoKey = (name) => {
    const s = String(name || '');
    if (/Occult|Multistix|Sediment|Urinalysis|PFA|glucometer/i.test(s)) return '';
    for (const [re, k] of PATHO_TESTS) { const m = s.match(re); if (m) return k.replace('$1', m[1] || ''); }
    if (/\bEBV\b|EBNA|Epstein/i.test(s)) return s.replace(/\(.*$/, '').replace(/\s*#\d+\s*$/, '').trim();
    return '';
  };
  const SPEC_NAME = { SPU: 'sputum', SP1: 'sputum', BAL: 'BAL', BRO: 'bronchial wash', BRW: 'bronchial wash', BBR: 'bronchial brush', PLE: 'pleural', ASC: 'ascites', CSF: 'CSF', URI: 'urine', UR1: 'urine', STO: 'stool', NPS: 'NP swab', NAS: 'nasal swab', THR: 'throat swab' };
  const pathoLabel = (name) => {
    const k = pathoKey(name); if (!k) return '';
    const code = (String(name).match(/Specimen:\s*([A-Z]{2}[A-Z0-9])/) || [])[1] || (String(name).match(/\b(SPUTUM|URINE|STOOL|CSF|PLEURAL|BAL)\b/i) || [])[1];
    const sp = code ? (SPEC_NAME[code.toUpperCase()] || code.toLowerCase()) : '';
    return sp && !new RegExp(sp, 'i').test(k) && !/urine/i.test(k) ? `${k} (${sp})` : k;
  };
  const isPathogenCol = (c) => panelCol(c) || STAIN_COL.test(String(c).trim()) || !!pathoKey(c);
  const NEG = /^(?:neg|negative|not detected|undetected|-)$/i;
  // 痰的檢體代碼是 SPU／SP1，後面常直接接「SITE:」，所以 pus 要用整個字比對，不然「SPUSITE」會被當成傷口
  const cultureType = (s) => (/multiplex|pcr test panel|pneumonia pcr/i.test(s) ? (/pneumonia/i.test(s) ? 'Pneumonia PCR' : 'Multiplex PCR')
    : /influenza/i.test(s) ? 'Influenza A+B' : /sars-cov|covid/i.test(s) ? 'SARS-CoV-2' : /acid fast|\bAFS\b|AF stain/i.test(s) ? 'AFS'
    : /blood|\bB\/C|^B2/i.test(s) ? 'B/C' : /urine|\bU\/C|^B3/i.test(s) ? 'U/C' : /sputum|\bSpu?\/C|\bS\/C|Specimen:\s*SP[U1]|respiratory specimen/i.test(s) ? 'Sp/C'
    : /cvc|cvp|picc|catheter tip|Cath/i.test(s) ? 'Tip/C' : /wound|\bpus\b|W\/C/i.test(s) ? 'W/C' : /stool/i.test(s) ? 'Stool/C' : 'Cul');

  // labText：檢驗整理表格＋緊湊輸出；note：上一篇 note；orderRows：醫囑簽收（全部）；pacsAll：已出報告影像
  // opts.hide：使用者在工作畫面設成不帶的檢驗項目，表格與 pending 都不帶（使用者 2026-11-22）。
  // 寫「欄位名稱」是每一組都不帶，寫「組名|欄位名稱」只在那一組不帶（A gas 的 SO2 這類，2026-12-16）
  function process(labText, note, orderRows, pacsAll, todayNum, opts) {
    const hidden = new Set((opts && opts.hide) || []);
    // opts.ledger：檢驗帳本（src/lab-ledger.js）。有給時，病原結果、pending、rejected、not collected 都以帳本為準，
    // 醫囑只剩影像在用；labText 應該只有 Lab 科室的檢體（病原科室的檢體在 his.js 先拿掉了）
    const L = opts && opts.ledger && Array.isArray(opts.ledger.patho) ? opts.ledger : null;
    const warn = [];
    const isHidden = (c, grp) => hidden.has(c) || (grp != null && hidden.has(grp + '|' + c));
    const dropCol = (c, grp) => DROP_COLS.has(c) || isHidden(c, grp);
    const pickDays = opts && Array.isArray(opts.days) ? new Set(opts.days) : null;
    // opts.also：{ MMDD: [項目名…] }。note 裡還寫著 pending、現在已經有結果的那幾項：那天、有這些欄位的表也一起帶（工作畫面的「補進 [Lab]」）
    const colKey = (c) => String(c).replace(/[^a-z0-9]/gi, '').toLowerCase();
    const sameCol = (a, b) => { const x = colKey(a), y = colKey(b); return x.length >= 2 && y.length >= 2 && (x === y || (Math.min(x.length, y.length) >= 3 && (x.startsWith(y) || y.startsWith(x)))); };
    const also = new Map(Object.entries((opts && opts.also) || {}).map(([d, ns]) => [+d, ns]));
    const groups = parse(labText);
    const cutoff = lastNoteLabDay(note);
    const allDays = new Set();
    for (const g of groups) for (const r of g.rows) allDays.add(dayNum(dayOf(r.label)));
    // 合併 Renal + Electrolytes
    const ren = groups.find((g) => g.name === 'Renal'), ele = groups.find((g) => g.name === 'Electrolytes');
    if (ren || ele) {
      const m = { name: 'Renal & e-', cols: [...(ren ? ren.cols : []), ...(ele ? ele.cols : [])], rows: [] };
      for (const src of [ren, ele]) if (src) for (const r of src.rows) m.rows.push({ label: r.label, vals: { ...r.vals } });
      // 同一 label 合併
      const by = new Map(); for (const r of m.rows) { if (by.has(r.label)) Object.assign(by.get(r.label).vals, Object.fromEntries(Object.entries(r.vals).filter(([, v]) => v !== EMPTY))); else by.set(r.label, r); }
      m.rows = [...by.values()];
      const at = groups.indexOf(ren || ele);
      groups.splice(at, 1, m);
      if (ren && ele) groups.splice(groups.indexOf(ele), 1);
    }
    // 藥物濃度：不管檢驗整理把它放在哪一組（多半是 Others），集中成「Drug」，排在 Others 前面
    const drug = { name: 'Drug', cols: [], rows: [] };
    const pancreas = { name: 'Pancreas', cols: [], rows: [] };
    // 病原檢驗的欄位：每個日期整理成一行（有驗出的列出來，全陰性寫 -），從 Lab 表格拿掉
    const colEntries = [];
    for (const g of groups) {
      if (g.culture) continue;
      const dCols = g.cols.filter((c) => drugOf(c)), pCols = g.cols.filter(panelCol), sCols = g.cols.filter((c) => STAIN_COL.test(c.trim()));
      const tCols = g.cols.filter((c) => !drugOf(c) && !panelCol(c) && !STAIN_COL.test(c.trim()) && pathoKey(c));
      // 只搬血液生化的 Others；體液 AMY 仍留在原本檢體那組。
      const aCols = g.name === 'Others' ? g.cols.filter(pancreasOf) : [];
      if (!dCols.length && !pCols.length && !sCols.length && !aCols.length && !tCols.length) continue;
      const has = (r, c) => r.vals[c] && r.vals[c] !== EMPTY;
      for (const c of dCols) if (!drug.cols.includes(c)) drug.cols.push(c);
      for (const c of aCols) if (!pancreas.cols.includes(pancreasOf(c))) pancreas.cols.push(pancreasOf(c));
      for (const r of g.rows) {
        const day = dayNum(dayOf(r.label)), md = dayOf(r.label);
        if (dCols.some((c) => has(r, c))) {
          let ex = drug.rows.find((x) => x.label === r.label); if (!ex) { ex = { label: r.label, vals: {} }; drug.rows.push(ex); }
          for (const c of dCols) if (has(r, c)) ex.vals[c] = r.vals[c];
        }
        if (aCols.some((c) => has(r, c))) {
          let ex = pancreas.rows.find((x) => x.label === r.label); if (!ex) { ex = { label: r.label, vals: {} }; pancreas.rows.push(ex); }
          for (const c of aCols) if (has(r, c)) ex.vals[pancreasOf(c)] = r.vals[c];
        }
        const pv = pCols.filter((c) => has(r, c));
        if (pv.length) {
          const hit = pv.filter((c) => !NEG.test(r.vals[c].trim())).map((c) => `${c.trim()} ${r.vals[c].replace(/^Detected\s*/i, '').replace(/^Bin\s*/i, '').trim()}`.trim());
          colEntries.push({ day, md, label: pv.some((c) => PANEL_BACT.test(c)) ? 'Pneumonia PCR' : 'Multiplex PCR', res: hit.join('; ') || '-' });
        }
        for (const c of sCols) if (has(r, c)) colEntries.push({ day, md, label: /AF|acid/i.test(c) ? 'AFS' : c.replace(/\s*#\d+\s*$/, '').trim(), res: r.vals[c].trim() });
        for (const c of tCols) if (has(r, c)) colEntries.push({ day, md, label: pathoKey(c), key: pathoKey(c), res: r.vals[c].trim() });
        for (const c of [...dCols, ...pCols, ...sCols, ...aCols, ...tCols]) delete r.vals[c];
      }
      g.cols = g.cols.filter((c) => !dCols.includes(c) && !pCols.includes(c) && !sCols.includes(c) && !aCols.includes(c) && !tCols.includes(c));
    }
    if (drug.cols.length) { const at = groups.findIndex((g) => g.name === 'Others' || g.culture); groups.splice(at < 0 ? groups.length : at, 0, drug); }
    if (pancreas.cols.length) {
      const existing = groups.find((g) => g.name === 'Pancreas');
      if (existing) { existing.cols = [...new Set([...existing.cols, ...pancreas.cols])]; existing.rows.push(...pancreas.rows); }
      else { const at = groups.findIndex((g) => g.name === 'Drug' || g.name === 'Others' || g.culture); groups.splice(at < 0 ? groups.length : at, 0, pancreas); }
    }
    // 培養：新的採檢日，或上一篇寫 pending 的那筆
    const cul = groups.find((g) => g.culture);
    const notePending = new Set();
    for (const l of String(note || '').split('\n')) {
      if (!/pending|not collected/i.test(l)) continue;
      const m = l.match(/\[?(\d{1,2})\/?(\d{2})\]?/); if (m) notePending.add(+m[1] * 100 + +m[2] + '|' + cultureType(l));
    }
    const culEntries = [];
    if (L && cul && cul.lines.length) warn.push(`Lab 資料裡還有 ${cul.lines.length} 行培養（帳本模式不採用）：${cul.lines.slice(0, 2).join(' / ')}`);
    if (L) for (const e of L.patho) culEntries.push({ day: e.day, md: e.md, label: e.label, type: cultureType(e.label), res: e.res, key: pathoKey(e.label), ledger: true, no: e.no, ...(e.open ? { open: true } : {}) });
    if (cul && !L) for (const l of cul.lines) { const m = l.match(/^\[(\d{1,2})\/(\d{1,2})\]\s*(.+?):\s*(.*)$/); if (m) culEntries.push({ day: +m[1] * 100 + +m[2], md: `${m[1]}/${m[2]}`, label: m[3].replace(/^Spu\/C\b/i, 'Sp/C'), type: cultureType(m[3]), res: m[4], line: l }); }
    for (const e of colEntries) culEntries.push({ ...e, type: cultureType(e.label) });
    const stillOpen = (r) => /(?:^|\/)(?:pending|not collected|not received|rejected)(?:\/|$)|\((?:prelim|pending)\)(?:\/|$)/i.test(String(r || '').trim());
    // open：帳本把染色結果寫在還沒出的培養那一行（Sp/C: GNB 1+…），培養其實還沒出
    const newCul = culEntries.filter((e) => e.day > cutoff || notePending.has(e.day + '|' + e.type) || (e.ledger && (stillOpen(e.res) || e.open)));
    // pending：醫囑有開、報告還沒出；抽血依項目放回各檢驗類別，培養與病原檢驗放 [Pathogen]，影像放 [Image]
    const labPend = new Map();   // group → Map(day → { md, cols:Set, names:Set })
    // res：帳本給的狀態（pending／rejected／not collected）；醫囑推的（沒有帳本時）用 nc 判斷
    const addPend = (grp, day, md, cols0, name, res) => {
      // 對應的欄位全被隱藏時，這筆不列；沒有對應欄位的（Others、Urine）照列
      const cols = cols0.filter((c) => !isHidden(c, grp));
      if (cols0.length && !cols.length) return null;
      if (!labPend.has(grp)) labPend.set(grp, new Map());
      const m = labPend.get(grp), k = day + '|' + (res || '');
      if (!m.has(k)) m.set(k, { day, md, cols: new Set(), names: new Set(), nc: true, res: res || '' });
      const e = m.get(k); for (const c of cols) e.cols.add(c); if (name) e.names.add(name);
      return e;
    };
    const addLabPend = (grp, o, cols0, name) => {
      const e = addPend(grp, o.startDay, o.startMd, cols0, name, '');
      if (e && !notCollected(o)) e.nc = false;
    };
    // 還沒收到檢體（診療頁狀態「報到」）：醫囑頁看不到這個狀態，改用未發報告頁推斷（使用者 2026-11-22）。
    // 檢體已收的檢驗會出現在未發報告頁；同種檢體在開立前一天到之後三天內都沒有登記，就當作還沒收檢體。
    // opts.unconfirmed 沒給（未發報告頁沒載入或失敗）、或認不出檢體代碼時，照舊寫 pending。
    const SPEC = { BLO: /blood|serum|plasma|血/i, VOM: /vomit|嘔吐/i, STO: /stool|feces|糞/i, URI: /urine|尿/i, SPU: /sputum|痰/i, SP1: /sputum|痰/i, BRO: /bronch/i, BRW: /bronch/i, BAL: /lavage|\bBAL\b|bronch/i, PLE: /pleural|胸水/i, ASC: /ascit|腹水/i, CSF: /CSF|cerebrospinal|腦脊/i };
    const ordD = (n) => Math.floor(n / 100) * 31 + n % 100;
    const unconf = opts && Array.isArray(opts.unconfirmed) ? opts.unconfirmed.map((u) => { const d = new Date(u.t); return { day: ordD((d.getMonth() + 1) * 100 + d.getDate()), spec: String(u.spec || '') }; }) : null;
    // 已經有報告的檢體不會留在未發報告頁。抽血那天（或隔天）血液檢驗已有任何結果，就是有抽到，最多算 pending（使用者 2026-11-22：有資料卻寫 not collected）
    const NON_BLOOD = /urine|stool|pleural|ascit|csf|fluid|sputum|\bBAL\b|dialys|vomit|gastric/i;
    const bloodDays = new Set();
    for (const g of groups) if (!g.culture && !NON_BLOOD.test(g.name)) for (const r of g.rows) if (Object.values(r.vals).some((v) => v && v !== EMPTY)) bloodDays.add(ordD(dayNum(dayOf(r.label))));
    function notCollected(o) {
      if (!unconf) return false;
      const code = (String(o.name).match(/Specimen:\s*([A-Z]{2}[A-Z0-9])/) || [])[1];   // 「BLOSITE:」「SPUSITE:」只取前三碼
      const re = SPEC[code];
      if (!re) return false;
      const d = ordD(o.startDay);
      if (code === 'BLO' && (bloodDays.has(d) || bloodDays.has(d + 1))) return false;
      return !unconf.some((u) => re.test(u.spec) && u.day >= d - 1 && u.day <= d + 3);
    }
    const culPend = [], imgPend = [];
    const seen = new Set();
    // 醫囑名稱後面常帶「(Indication:…小部位:…)」「(入院檢查)」，報告標題沒有；比對前先拿掉
    const norm = (s) => String(s).replace(/\[[^\]]*\]/g, '').replace(/\(V\d+\)/g, '').replace(/特殊醫囑.*$/, '').replace(/\(Specimen.*$/, '').replace(/\(Indication.*$/i, '').replace(/\(入院檢查\)/g, '').replace(/\s+/g, '').toLowerCase();
    // 同一項檢查：名稱相同，或其中一邊是另一邊的開頭（醫囑名稱比報告標題多了附註時）
    const sameExam = (a, b) => a === b || (a.length >= 6 && b.length >= 6 && (a.startsWith(b) || b.startsWith(a)));
    const delKeys = new Set((orderRows || []).filter((o) => /刪除/.test(o.act)).map((o) => o.startDay + '|' + norm(o.name)));
    // 影像醫囑被停用、取消（不只刪除）也不算 pending
    const imgOff = new Set((orderRows || []).filter((o) => /影醫/.test(o.type) && /刪除|停用|取消|作廢|\bDC\b/i.test(o.act)).map((o) => norm(o.name)));
    // 同一個部位的同一種檢查改開（CT With Contrast → CT With/Without Contrast）：只留最後開的那筆（使用者 2026-12-03）
    const imgFamily = (s) => norm(s).replace(/\(.*$/, '').replace(/with\/?without|without|with|contrast|-/g, '');
    // opts.pacsDone：PACS 影像清單（實際做了的檢查，報告還沒發的也在）[{ day: MMDD, title }]。沒給就只看醫囑
    const pacsDone = opts && Array.isArray(opts.pacsDone) ? opts.pacsDone.filter((x) => x && x.day > 0 && x.title) : null;
    // 培養醫囑被「修改」到比較晚的日期時（例如隔天才留到痰），原本那天不算 pending
    const movedTo = new Map();
    for (const o of orderRows || []) if (/修改/.test(o.act) && o.startDay) { const k = norm(o.name); movedTo.set(k, Math.max(movedTo.get(k) || 0, o.startDay)); }
    // 抽血醫囑也一樣：11/19 開、11/20「修改」成 11/20 抽，結果在 11/20，11/19 不算 pending（使用者 2026-11-22）。只認 3 天內的改期
    const ordN = (n) => Math.floor(n / 100) * 31 + n % 100;
    const movedLater = (o) => /新增/.test(o.act) && (orderRows || []).some((x) => /修改/.test(x.act) && x.startDay && ordN(x.startDay) > ordN(o.startDay) && ordN(x.startDay) - ordN(o.startDay) <= 3 && norm(x.name) === norm(o.name));
    // 糞便潛血常隔天才留到檢體。先配同日醫囑；隔日結果只配給唯一尚未完成的前日醫囑，不能一份報告抵兩筆。
    const isStoolOB = (o) => /檢驗/.test(o.type) && /Occult\s*blood|(?:stool|fecal|faecal).*\bO\.?\s*B\b/i.test(o.name) && !/urine|vomit|gastric|Specimen:\s*(?:URI|VOM|GAS)/i.test(o.name);
    const orderKey = (o) => o.startDay + '|' + norm(o.name);
    const obCol = (c) => /^(?:O\.?B\.?|Occult\s*blood)$/i.test(c);
    const stool = groups.find((g) => g.name === 'Stool');
    const obReports = (stool ? stool.rows : []).filter((r) => (stool.cols || []).some((c) => obCol(c) && r.vals[c] && r.vals[c] !== EMPTY && !/^pending$/i.test(r.vals[c]))).map((r) => ({ day: dayNum(dayOf(r.label)) }));
    const obOrders = [...new Map((orderRows || []).filter((o) => isStoolOB(o) && o.startDay && o.startDay <= todayNum && !/刪除/.test(o.act) && !delKeys.has(orderKey(o)) && !(/新增/.test(o.act) && (movedTo.get(norm(o.name)) || 0) > o.startDay)).map((o) => [orderKey(o), o])).values()];
    const obDone = new Set(), usedOB = new Set();
    for (const o of obOrders) {
      const i = obReports.findIndex((r, i) => r.day === o.startDay && !usedOB.has(i));
      if (i >= 0) { usedOB.add(i); obDone.add(orderKey(o)); }
    }
    const nextDay = (n) => { const d = new Date(2000, Math.floor(n / 100) - 1, n % 100 + 1); return (d.getMonth() + 1) * 100 + d.getDate(); };
    obReports.forEach((r, i) => {
      if (usedOB.has(i)) return;
      const candidates = obOrders.filter((o) => !obDone.has(orderKey(o)) && nextDay(o.startDay) === r.day);
      if (candidates.length === 1) { usedOB.add(i); obDone.add(orderKey(candidates[0])); }
    });
    for (const o of orderRows || []) {
      if (/刪除/.test(o.act) || !o.startDay || o.startDay > todayNum || delKeys.has(o.startDay + '|' + norm(o.name))) continue;
      const ord = (n) => Math.floor(n / 100) * 31 + n % 100; if (ord(o.startDay) < ord(todayNum) - 10) continue;
      if (L && !/影醫/.test(o.type)) continue;
      if (/影醫/.test(o.type)) {
        if (!/新增/.test(o.act) || imgOff.has(norm(o.name))) continue;
        const key = 'img|' + o.startDay + '|' + norm(o.name); if (seen.has(key)) continue; seen.add(key);
        // 日期：起日、開立日、之後「修改」改到的日子，取最晚的（11/30 開的單，12/01 改開或改期就寫 12/01）
        let day = o.startDay;
        for (const d of [o.orderDay, ...(orderRows || []).filter((x) => /修改/.test(x.act) && norm(x.name) === norm(o.name)).map((x) => x.startDay)]) if (d && ordN(d) > ordN(day) && ordN(d) - ordN(o.startDay) <= 7) day = d;
        const done = (pacsAll || []).some((p) => sameExam(norm(p.title), norm(o.name)) && p.day >= o.startDay - 1 && p.day <= day + 3);
        if (done) continue;
        // PACS 清單上已經做了同部位同種的檢查：以 PACS 那筆為準（下面另外列），醫囑不再重複寫（使用者 2026-12-03）
        if (pacsDone && pacsDone.some((x) => imgFamily(x.title) === imgFamily(o.name) && ordN(x.day) >= ordN(o.startDay) - 1 && ordN(x.day) <= ordN(day) + 7)) continue;
        imgPend.push({ day, md: day === o.startDay ? o.startMd : `${Math.floor(day / 100)}/${day % 100}`, fam: imgFamily(o.name), sd: o.startDay, at: Number.isFinite(o.at) ? o.at : 0, idx: imgPend.length, title: o.name.replace(/\[[^\]]*\]/g, '').replace(/特殊醫囑.*$/, '').replace(/\s*\(Indication.*$/i, '').replace(/\(入院檢查\)/g, '').trim() });
      // 抗藥性菌篩檢（「Screening for Vancomycin-resistant entercocci」）也是病原檢驗；要排在藥物濃度之前，
      // 不然名稱裡的 Vancomycin 會被當成 #. Drug 的 pending（2026-11-30 實測）
      } else if (/檢驗/.test(o.type) && /culture|ID\+DS|培養|Gram|AFS|Acid fast|Fungus|Influenza|SARS-CoV|Multiplex|PCR Test Panel|Screening for|resistant/i.test(o.name)) {
        if (/新增/.test(o.act) && (movedTo.get(norm(o.name)) || 0) > o.startDay) continue;
        const type = cultureType(o.name);
        const key = 'cul|' + o.startDay + '|' + type; if (seen.has(key)) continue; seen.add(key);
        if (!culEntries.some((e) => e.day === o.startDay && e.type === type)) culPend.push({ day: o.startDay, md: o.startMd, label: type, res: notCollected(o) ? 'not collected' : 'pending' });
      } else if (/檢驗/.test(o.type) && pathoKey(o.name)) {
        if (movedLater(o)) continue;
        const k = pathoKey(o.name), key = 'pat|' + o.startDay + '|' + k; if (seen.has(key)) continue; seen.add(key);
        // 結果（Lab 表格的欄位，或培養段的一行）在開單前一天到之後 7 天內出來就不算 pending
        const d0 = ordD(o.startDay);
        const done = culEntries.some((e) => (e.key === k || pathoKey(e.label) === k) && ordD(e.day) >= d0 - 1 && ordD(e.day) <= d0 + 7);
        if (!done) culPend.push({ day: o.startDay, md: o.startMd, label: pathoLabel(o.name), res: notCollected(o) ? 'not collected' : 'pending' });
      } else if (/檢驗/.test(o.type) && !/ABO|Rh blood|Antibody|Blood Type|備血|cross|\bE[CK]G\b|Specimen:\s*ECG/i.test(o.name) && (o.startDay > cutoff || o.startDay === todayNum)) {
        // 心電圖在醫囑清單裡的類別也是「檢驗」，但它不是 Lab，上面那行已排除
        if (movedLater(o)) continue;
        if (/Urinalysis|\bU\/A\b|Specimen:\s*URI|urine/i.test(o.name)) { addLabPend('Urine', o, [], ''); continue; }
        if (/Occult\s*blood/i.test(o.name) && !isStoolOB(o)) { const sp = (o.name.match(/Specimen:\s*([A-Z]+)/) || [])[1]; addLabPend('Others', o, [], 'Occult blood' + (sp ? ` (${sp === 'VOM' ? 'vomitus' : sp})` : '')); continue; }
        if (isStoolOB(o)) {
          if (/新增/.test(o.act) && (movedTo.get(norm(o.name)) || 0) > o.startDay) continue;
          if (!obDone.has(orderKey(o))) addLabPend('Stool', o, [(stool && stool.cols.find(obCol)) || 'OB'], 'OB');
          continue;
        }
        if (drugOf(o.name)) { addLabPend('Drug', o, [drugOf(o.name)], drugOf(o.name)); continue; }
        // 醫囑叫 Blood gas／Lactic acid，報告欄位則是 A gas／V gas 與 LA。
        const gasOrder = /Blood\s*gas|\b[AV]\s*gas\b|\b[AV]BG\b/i.test(o.name), laOrder = /Lactic\s*acid|Lactate|\bLA\b/i.test(o.name);
        if (gasOrder || laOrder) {
          const kind = /\bABG\b|\bA\s*gas\b|arterial/i.test(o.name) ? 'A gas' : /\bVBG\b|\bV\s*gas\b|venous/i.test(o.name) ? 'V gas' : '';
          const candidates = groups.filter((g) => kind ? g.name === kind : /^(?:[AV] gas|Gas)$/.test(g.name));
          const cols = gasOrder ? ['pH', 'PCO2', 'HCO3'] : ['LA'];
          const hasResult = (g, keys) => g.rows.some((r) => dayNum(dayOf(r.label)) === o.startDay && keys.some((c) => r.vals[c] && r.vals[c] !== EMPTY && !/^pending$/i.test(r.vals[c])));
          if (!candidates.some((g) => hasResult(g, cols))) {
            const target = kind || (candidates.find((g) => hasResult(g, ['pH', 'PCO2', 'HCO3', 'LA'])) || {}).name || (gasOrder ? 'Gas' : 'V gas');
            addLabPend(target, o, cols, gasOrder ? 'Blood gas' : 'LA');
          }
          continue;
        }
        const hits = LAB_MAP.filter(([re]) => re.test(o.name));
        if (hits.length) for (const [, grp, cols] of hits) addLabPend(grp, o, cols, '');
        else {
          // 對照表沒有的項目：任何一組當天有同名欄位的結果（例如 HbA1c）就不算 pending
          const nm = o.name.replace(/特殊醫囑.*$/, '').replace(/\(.*$/, '').trim(), key = nm.replace(/[^a-z0-9]/gi, '').toLowerCase();
          const done = key.length >= 2 && groups.some((g) => !g.culture && g.cols.some((c) => c.replace(/[^a-z0-9]/gi, '').toLowerCase() === key && g.rows.some((r) => dayNum(dayOf(r.label)) === o.startDay && r.vals[c] && r.vals[c] !== EMPTY)));
          if (!done) addLabPend('Others', o, [], nm);
        }
      }
    }
    if (L) {
      // 欄位名稱比對不分大小寫與空白；在哪一組有這個欄位就放哪一組
      const ck = (c) => String(c).replace(/\s+/g, '').toLowerCase();
      const findCol = (col) => { for (const g of groups) { if (g.culture) continue; const hit = g.cols.find((c) => ck(c) === ck(col)); if (hit) return [g.name, hit]; } return null; };
      const fixGroup = (g) => (/^(?:Renal|Electrolytes)$/.test(g) ? 'Renal & e-' : g || 'Others');
      const SPEC_GROUP = (spec) => (/Arterial/i.test(spec) ? 'A gas' : /Venous|Capillary/i.test(spec) ? 'V gas' : /URINE/i.test(spec) ? 'Urine' : /STOOL|FECES/i.test(spec) ? 'Stool'
        : /C\.?\s*S\.?\s*F/i.test(spec) ? 'CSF' : (String(spec).match(/(ASCITES|PLEURAL EFFUSION|PLEURAL|PERICARDIAL|PERITONEAL|SYNOVIAL|BILE|PUS|DRAINAGE)/i) || [])[1] || '');
      for (const e of L.labPend) {
        const sg = SPEC_GROUP(e.spec || '');
        const byGrp = new Map();
        for (const col of e.cols) {
          let grp, name = col;
          if (drugOf(col)) grp = 'Drug';
          else if (pancreasOf(col) && !sg) { grp = 'Pancreas'; name = pancreasOf(col); }
          else if (sg) { grp = /^[A-Z ]+$/.test(sg) ? sg.charAt(0) + sg.slice(1).toLowerCase() : sg; const g = groups.find((x) => ck(x.name) === ck(grp)); if (g) { grp = g.name; name = g.cols.find((c) => ck(c) === ck(col)) || col; } }
          else { const hit = findCol(col); if (hit) [grp, name] = hit; else grp = fixGroup(e.group); }
          if (!byGrp.has(grp)) byGrp.set(grp, []);
          byGrp.get(grp).push(name);
        }
        for (const [grp, cols] of byGrp) {
          const pe = addPend(grp, e.day, e.md, grp === 'Others' ? [] : cols, '', e.res);
          if (pe) for (const n of cols) pe.names.add(n);
        }
      }
      for (const u of L.uncollected) {
        if (u.kind === 'patho') { culPend.push({ day: u.day, md: u.md, label: u.label, res: 'not collected' }); continue; }
        const nm = u.name.replace(/特殊醫囑.*$/, '').replace(/\(.*$/, '').trim();
        if (/Urinalysis|\bU\/A\b|Specimen:\s*URI|urine/i.test(u.name)) { addPend('Urine', u.day, u.md, [], nm, 'not collected'); continue; }
        if (isStoolOB({ type: '檢驗', name: u.name })) { addPend('Stool', u.day, u.md, [], 'OB', 'not collected'); continue; }
        if (drugOf(u.name)) { addPend('Drug', u.day, u.md, [drugOf(u.name)], drugOf(u.name), 'not collected'); continue; }
        const hits = LAB_MAP.filter(([re]) => re.test(u.name));
        if (hits.length) for (const [, grp, cols] of hits) addPend(grp, u.day, u.md, cols, nm, 'not collected');
        else addPend('Others', u.day, u.md, [], nm, 'not collected');
      }
    }
    // 依類別輸出：有結果的列照常；同一天已有列 → 缺的欄填 pending；整天都還沒出 → 「日期  pending」
    const out = [];
    const order = groups.filter((g) => !g.culture).map((g) => g.name);
    for (const grp of labPend.keys()) if (!order.includes(grp)) order.push(grp);
    for (const name of order) {
      const g = groups.find((x) => x.name === name) || { name, cols: [], rows: [] };
      g.cols = g.cols.filter((c) => !dropCol(c, name));
      const allRows = tidyRows(g.rows.map((r) => ({ label: r.label, vals: Object.fromEntries(g.cols.map((c) => [c, r.vals[c] || EMPTY])) })));
      // opts.days：使用者在 Lab 表頭勾選要帶入的抽血日（MMDD 數字）；沒給就是上一篇 [Lab] 最後日期之後的全部
      const alsoHit = (d) => also.has(d) && g.cols.some((c) => also.get(d).some((n) => sameCol(c, n)));
      const rows = allRows.filter((r) => { const d = dayNum(dayOf(r.label)); return pickDays ? pickDays.has(d) : d > cutoff || alsoHit(d); });
      const whole = [];
      // 骨髓這類一次幾十項的分子檢驗：名字只列前 4 個
      const nameList = (set) => { const a = [...set]; return a.length > 4 ? `${a.slice(0, 4).join(', ')} 等 ${a.length} 項` : a.join(', '); };
      for (const e of [...(labPend.get(name) || new Map()).values()].sort((a, b) => a.day - b.day)) {
        const day = e.day, state = e.res || (e.nc ? 'not collected' : 'pending');
        // 那天已有結果、且上一篇 note 已涵蓋（day ≤ cutoff）→ 不是 pending（2026-10-16 實測：當天結果已寫進 note 卻被標 pending）
        // 沒勾選要帶入的抽血日同理：那天有結果但這次不帶，就不另列 pending
        if (allRows.some((r) => dayNum(dayOf(r.label)) === day) && !rows.some((r) => dayNum(dayOf(r.label)) === day)) continue;
        const sameDay = rows.filter((r) => dayNum(dayOf(r.label)) === day);
        if (sameDay.length && e.cols.size) {
          for (const c0 of e.cols) {
            // Drug：醫囑寫「Tacrolimus, FK-506」，表格欄位可能叫別的名字，用同一種藥來對
            const c = name === 'Drug' ? (g.cols.find((x) => drugOf(x) === c0) || c0) : c0;
            if (dropCol(c, name) || sameDay.some((r) => r.vals[c] && r.vals[c] !== EMPTY)) continue;
            if (!g.cols.includes(c)) g.cols.push(c);
            sameDay[sameDay.length - 1].vals[c] = e.res || 'pending';
          }
        } else if (!sameDay.length) whole.push(`${e.md}  ${state}${e.names.size ? ' (' + nameList(e.names) + ')' : ''}`);
        // 同一天已有列、但沒有欄位可以標（例如 Others 的項目名）：另起一行，不要悄悄不見
        else if (e.res && e.names.size) whole.push(`${e.md}  ${state} (${nameList(e.names)})`);
      }
      const cols = g.cols.filter((c) => rows.some((r) => r.vals[c] && r.vals[c] !== EMPTY));
      const t = buildTable(name, cols, rows);
      if (t || whole.length) out.push((t || `#. ${name}`) + (whole.length ? '\n' + whole.join('\n') : ''));
    }
    const pad = (md) => String(md).split('/').map((x) => x.padStart(2, '0')).join('/');
    const pathogen = [...newCul.map((e) => ({ day: e.day, md: pad(e.md), label: e.label, res: e.res || '-', ...(e.no ? { no: e.no } : {}), ...(e.open ? { open: true } : {}) })), ...culPend.map((e) => ({ ...e, md: pad(e.md) }))].sort((a, b) => a.day - b.day);
    // PACS 上 10 天內做了、還沒有報告的檢查：日期與名稱照 PACS 寫
    if (pacsDone) {
      const ord = (n) => Math.floor(n / 100) * 31 + n % 100;
      for (const x of pacsDone) {
        if (ord(x.day) < ord(todayNum) - 10 || ord(x.day) > ord(todayNum)) continue;
        if ((pacsAll || []).some((p) => sameExam(norm(p.title), norm(x.title)) && Math.abs(ord(p.day) - ord(x.day)) <= 1)) continue;
        const key = 'img|' + x.day + '|' + norm(x.title); if (seen.has(key)) continue; seen.add(key);
        imgPend.push({ day: x.day, md: `${Math.floor(x.day / 100)}/${x.day % 100}`, fam: '', sd: x.day, at: 0, idx: imgPend.length, title: x.title.trim() });
      }
    }
    // 同一項檢查改開：同部位同種類、起日同一天的，只留最後開的那筆
    const imgKeep = imgPend.filter((e) => !imgPend.some((x) => x !== e && x.fam === e.fam && e.fam && x.sd === e.sd && (x.at > e.at || (x.at === e.at && x.idx > e.idx))));
    const image = imgKeep.map(({ fam, sd, at, idx, ...e }) => ({ ...e, md: pad(e.md) })).sort((a, b) => a.day - b.day);
    const lab = out.join('\n');
    const parts = [lab];
    if (pathogen.length) parts.push('[Pathogen]\n' + pathogen.map((e) => `<${e.md}> ${e.label}: ${e.res}`).join('\n'));
    if (image.length) parts.push('[Image]\n' + image.map((e) => `<${e.md}> ${e.title}: pending`).join('\n'));
    // text：整份（給批次輸出）；lab／pathogen／image：分開的三部分（給病程頁工作畫面各自併進對應的段落）
    return { text: parts.filter(Boolean).join('\n') || '（上一篇之後沒有新的檢驗結果）', cutoff, lab, pathogen, image, warn };
  }
  const sameColName = (a, b) => { const k = (c) => String(c).replace(/[^a-z0-9]/gi, '').toLowerCase(); const x = k(a), y = k(b); return x.length >= 2 && y.length >= 2 && (x === y || (Math.min(x.length, y.length) >= 3 && (x.startsWith(y) || y.startsWith(x)))); };
  return { sameColName, parse, process, lastNoteLabDay, cultureType, drugOf, pancreasOf, isPathogenCol, pathoKey, panelCol, pathoLabel };
})();
if (typeof module !== 'undefined') module.exports = PNLab; else window.PNLab = PNLab;

// ---- src/lab-ledger.js ----
// 檢驗帳本：以「檢體單號」為單位，把三個來源對起來（使用者 2026-12-08 定的規則）。
//   報告頁（MedicalReportContent）：已出的結果。日期一律用「採檢」時間。
//   未發送檢驗進度（UnConfirmedLabReportOpen）：已收到檢體、報告還沒出（日期用「登記」時間）；「退件」寫 rejected。
//   醫囑：只用來找「有開、但兩邊都沒有檢體」的 → not collected。
// Lab／Pathogen 的分類看「科室」：細菌室 B1–B6、黴菌室 MY、病毒 VF/VH/VI/VR/VS、P2 整個檢體都是病原；
// 其他科室的檢體只有 HIV、梅毒、Aspergillus Ag 這類病原項目（PNLab.pathoKey）拆到病原，其餘是 Lab。
// 每個檢體最後都要有去處（Lab、Pathogen、或明確略過），對不上的列進 audit，不猜。
// 純函式，不碰網路與 DOM；名稱正規化等工具由呼叫端傳入（deps）。
const PNLedger = (() => {
  const DAY = 86400000;
  const PATHO_DEPT = new Set(['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'MY', 'VF', 'VH', 'VI', 'VR', 'VS', 'P2']);
  // 2026-12-08 在 11D 整個病房看過的其他科室。沒看過的科室照 Lab 處理，但會列進 audit
  const LAB_DEPT = new Set(['HE', 'BC', 'CT', 'OP', 'RL', 'SF', 'SE', 'SA', 'SB', 'M1', 'M5', 'M6', 'YM', 'PO', 'BK', 'CY', 'HR', 'HO', 'N1', 'N2']);
  // 血糖機、血庫：不寫進 Lab，也不當成漏掉
  const SKIP_DEPT = new Set(['PO', 'BK']);
  const LAB_KEEP_DAYS = 7;
  const ADM_BACK_DAYS = 7;          // 入院前幾天的檢體算這次住院（急診）          // Lab 的 pending／rejected 只留一週（使用者 2026-12-08）

  const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const baseName = (n) => clean(n).replace(/\s*#\s*\d+\s*$/, '').replace(/\.\s*$/, '').trim();
  const two = (n) => String(n).padStart(2, '0');
  const mdOf = (ms) => { const d = new Date(ms); return `${two(d.getMonth() + 1)}/${two(d.getDate())}`; };
  const numOf = (ms) => { const d = new Date(ms); return (d.getMonth() + 1) * 100 + d.getDate(); };
  const dayStart = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const fin = Number.isFinite;
  // 檢體單號前六碼是條碼日期（YYMMDD）。未發送頁「登記: *」（SCC入站、還沒登記）沒有時間，就用這一天
  const noDay = (no) => { const m = String(no || '').match(/^(\d{2})(\d{2})(\d{2})\d{4,}$/); return m ? new Date(2000 + +m[1], +m[2] - 1, +m[3]).getTime() : NaN; };

  const SYPHILIS = /syphilis|S\.T\.S|VDRL|\bRPR\b|TPPA|TPHA|treponem/i;
  const CULT = /ID\+DS|^ID C\.|^ID Campy|^Anaerobic|Blood Culture|^Fungus|AFS\s*\+\s*Culture|^Identification|Culture/i;
  const STAIN = /Gram'?s|\(GS\)|AF Stain|^AFS$|Acid\s*Fast|\bKOH\b|India ink/i;
  // 緊急檢驗組（RL）也做體液的 Gram stain 與 Acid fast（2026-12-08 實測），所以染色與培養項目不論科室都算病原
  const isPathoItem = (name, D) => SYPHILIS.test(name) || STAIN.test(name) || CULT.test(name) || !!(D.pathoKey && D.pathoKey(name));
  const isPathoSpec = (dept) => PATHO_DEPT.has(String(dept || '').toUpperCase());

  /* ---------- 病原：項目分桶 ---------- */
  // 藥敏細項（DS、抗黴菌藥）屬於培養本身，Lab 與 Pathogen 都不另寫一行
  const SKIP_ITEM = /^DS\b|^DS MIC|Fluconazole|echinocandin|Fluorocytosine|Amphotericin|Voriconazole|Itraconazole|Posaconazole|Isavuconazole|Caspofungin|Micafungin|Anidulafungin|Specimen Adequacy/i;
  const GENES = /^(?:IMP|NDM|VIM|KPC|OXA-?48(?:-like)?|CTX-M)$/i;
  const NEG = /^(?:-|neg(?:ative)?|not detected|undetect(?:ed|able)|non-?reactive|no growth.*|no\s.*)$/i;
  // 正常菌叢（Mixed flora、Normal throat flora…）
  const FLORA = /\b(?:normal|mixed|commensal|oral|throat|skin|fecal|intestinal|upper\s+respiratory(?:\s+tract)?)\b[\w\s-]*\bflora\b/i;
  const floraOnly = (r) => { const ps = String(r).replace(/\s*\(prelim\)$/i, '').split(/;\s*/).filter(Boolean); return ps.length > 0 && ps.every((p) => FLORA.test(p)); };
  const OPEN_ONE = /^(?:pending|rejected|not collected|not received)$/i;
  const POOR = /品質不良/;
  const POOR_TAG = ', 品質差';
  const TEST_LABEL = [
    [/SARS-CoV-2.*(?:PCR|RNA)/i, 'SARS-CoV-2 PCR'], [/SARS-CoV-2/i, 'SARS-CoV-2'],
    [/Influenza A\s*\+\s*B/i, 'Influenza A+B'], [/Influenza A.*(?:PCR|RNA)/i, 'Influenza A PCR'], [/Influenza B.*(?:PCR|RNA)/i, 'Influenza B PCR'],
    [/\b(VRE|MRSA|CRAB|CRPA|CRE|CRKP)\s+screening/i, '$1 screening'],
    [/difficile|C\.\s*diff/i, 'C. difficile'], [/黴漿菌|Mycoplasma.*PCR/i, 'Mycoplasma PCR'],
  ];

  function specShort(spec) {
    const s = String(spec || '').toUpperCase();
    if (/SPUTUM/.test(s)) return 'sputum'; if (/URINE/.test(s)) return 'urine'; if (/BLOOD|SERUM|PLASMA/.test(s)) return 'blood';
    if (/ASCITES|PERITONEAL/.test(s)) return 'ascites'; if (/PLEURAL/.test(s)) return 'pleural'; if (/C\.?\s*S\.?\s*F|CEREBRO/.test(s)) return 'CSF';
    if (/LAVAGE|\bBAL\b/.test(s)) return 'BAL'; if (/BRONCH/.test(s)) return 'bronchial wash'; if (/STOOL|FECES/.test(s)) return 'stool';
    if (/NASOPHAR/.test(s)) return 'NP swab'; if (/THROAT/.test(s)) return 'throat swab';
    // 傷口要先認：「SURGICAL WOUND perianal abscess」不是肛門拭子
    if (/WOUND|PUS|ABSCESS/.test(s)) return 'wound'; if (/RECT|\bANAL\b/.test(s)) return 'rectal swab';
    if (/\bIV\s*LINE/.test(s)) return 'IV line'; if (/^CVP\b/.test(s)) return 'CVP';
    if (/\bTIP\b|CATHETER/.test(s)) return 'tip'; if (/BILE/.test(s)) return 'bile';
    if (/DRAIN|DISCHARGE/.test(s)) return 'drain'; if (/BODY FLUID/.test(s)) return 'fluid';
    const w = String(spec || '').match(/[A-Za-z]+/g) || [];
    return w.length ? w[0].toLowerCase() : 'other';
  }
  // 培養的簡稱：B/C (peripheral)、U/C (cath)、Sp/C、Ascites/C…（和檢驗整理原本的寫法一致）
  function cultureBase(spec) {
    const sh = specShort(spec), s = clean(spec);
    if (sh === 'blood') { const m = s.match(/BLOOD\s+([A-Za-z]+)/i); return 'B/C' + (m && !/^(?:culture)$/i.test(m[1]) ? ` (${m[1].toLowerCase()})` : ''); }
    if (sh === 'urine') return 'U/C' + (/cath/i.test(s) ? ' (cath)' : /void|midstream|clean/i.test(s) ? ' (void)' : '');
    if (sh === 'sputum') return 'Sp/C';
    if (sh === 'IV line') return 'IV line/C';
    const word = sh.split(' ')[0];
    return (/^[A-Z]+$/.test(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)) + '/C';
  }
  // 一個項目屬於哪一桶：{ key, label, type: 'cul'|'stain'|'panel'|'genes'|'test' }；藥敏細項回 null
  function bucketOf(item, spec, dept, D) {
    const n = baseName(item);
    if (!n || SKIP_ITEM.test(n)) return null;
    const sh = specShort(spec);
    if (CULT.test(n)) {
      if (/^Fungus|Blood Culture/i.test(n) && (String(dept).toUpperCase() === 'MY' || /^Fungus/i.test(n))) return { key: 'fungus', label: `Fungus/C (${sh})`, type: 'cul' };
      if (/AFS\s*\+\s*Culture|^Identification/i.test(n) || String(dept).toUpperCase() === 'B4') return { key: 'tb', label: `TB/C (${sh})`, type: 'cul' };
      return { key: 'cul', label: cultureBase(spec), type: 'cul' };
    }
    if (STAIN.test(n)) {
      const af = /AF|acid/i.test(n) && !/Gram/i.test(n);
      const k = af ? 'AFS' : /KOH/i.test(n) ? 'KOH' : /India/i.test(n) ? 'India ink' : 'GS';
      return { key: 'stain:' + k, label: `${k} (${sh})`, type: 'stain' };
    }
    if (GENES.test(n)) return { key: 'genes', label: 'IMP/NDM/VIM/CTX-M/KPC/OXA-48-like', type: 'genes' };
    if (/^mec\s*A/i.test(n)) return { key: 'mrsa', label: 'MRSA PCR', type: 'test' };
    // 流感快篩、新冠這類單項先認，不然「Influenza A+B Rapid Screening」會被當成 panel 的目標
    for (const [re, lab] of TEST_LABEL) { const m = n.match(re); if (m) return { key: 'test:' + lab.replace('$1', (m[1] || '').toUpperCase()), label: lab.replace('$1', (m[1] || '').toUpperCase()), type: 'test' }; }
    if (D.panelCol && D.panelCol(n)) return { key: 'panel', label: 'Multiplex PCR', type: 'panel' };
    // 梅毒：篩檢抗體、RPR/VDRL、TPPA 是不同的檢驗，分開寫
    if (SYPHILIS.test(n) || /syphilis/i.test(n)) {
      const k = /RPR|VDRL|S\.T\.S/i.test(n) ? 'RPR/VDRL' : /TPPA|TPHA/i.test(n) ? 'TPPA' : 'Syphilis Ab';
      return { key: 'test:' + k, label: k, type: 'test' };
    }
    const pk = D.pathoKey ? D.pathoKey(n) : '';
    const k = pk || (SYPHILIS.test(n) ? 'Syphilis' : n.replace(/\s*\(.*$/, '').trim() || n);
    const withSp = sh !== 'blood' && !new RegExp(sh.split(' ')[0], 'i').test(k) && !/urine/i.test(k);
    return { key: 'test:' + k, label: withSp ? `${k} (${sh})` : k, type: 'test' };
  }

  // 「Gram (+) rods 3+」→「GPB 3+」、「Gram (+) cocci in chains」→「GPC in chains」（使用者 2026-12-09：省空間）
  const gramAbbr = (v) => String(v).replace(/\bGram\s*(?:\(\s*([+-])\s*\)|[- ]?(pos(?:itive)?|neg(?:ative)?)\.?)\s*(coccobacill(?:i|us)|cocci|coccus|rods?|bacill(?:i|us))\b/gi, (m, sign, word, shape) => {
    const pn = (sign || word.charAt(0)) === '+' || /^p/i.test(sign || word) ? 'P' : 'N';
    return /^coccobacill/i.test(shape) ? `G${pn} coccobacilli` : `G${pn}${/^cocc/i.test(shape) ? 'C' : 'B'}`;
  });
  // 「Epithelial cell」→「Epi.」；「Acid fast bacilli」→「AFB」，「Acid fast bacilli - negative」整格寫「Neg.」（使用者 2026-12-09）
  const tidyStain = (v) => gramAbbr(clean(v).replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').replace(/\s+\//g, '/')).replace(/\bEpithelial(?:\s+cells?)?(?![\w.])/gi, 'Epi.')
    .replace(/\bacid[- ]fast\s+bacill(?:i|us)\b/gi, 'AFB').replace(/^AFB\s*[-:]?\s*(?:negative|not found)\.?$/i, 'Neg.');
  function cultureValue(it, D) {
    const val = clean(it.val);
    const flat = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
    if (!val) return '';
    if (/no growth|no aerobic\s+pathogen|no anaerobic\s+pathogen|^Undetectable$|^Negative$|^No Fungus$/i.test(val) || /^No\s/i.test(val) || (!!it.ref && flat(val) === flat(it.ref))) return '-';
    let v = val.replace(/Multiple colonial morphotypes present[;,]\s*/i, '');
    if (D.abbrValue) v = D.abbrValue(v);
    if (D.abbrGenus) v = D.abbrGenus(v);
    v = gramAbbr(v); // 血液培養初報的「Gram (+) cocci in clusters」
    const mark = ['Carbapenem-resistant', 'ESBL', 'MRSA', 'VRE', 'MDR'].find((k) => String(it.remark || '').includes(k));
    return v + (mark ? ` (${mark === 'Carbapenem-resistant' ? 'CR' : mark})` : '');
  }
  // 一桶的結果文字
  function bucketText(b, D) {
    // N/A：前一項陰性就不做（MRSA PCR 的 mecA、抗藥基因的 OXA-48），不寫
    const vals = b.items.filter((it) => clean(it.val) && !/^N\/?A$/i.test(clean(it.val)) && !(b.type === 'stain' && clean(it.val) === '-'));
    if (!vals.length) return '';
    if (b.type === 'cul') {
      const rs = [...new Set(vals.map((it) => cultureValue(it, D)).filter(Boolean))];
      const pos = rs.filter((r) => r !== '-');
      return pos.length ? pos.join('; ') : '-';
    }
    if (b.type === 'stain') {
      const rs = [...new Set(vals.map((it) => tidyStain(it.val)))];
      // 菌在前，再來 Epi.，最後 PMNs（使用者 2026-12-14 的寫法：GNB 1+; GPB 4+; Epi. (>25/LPF); PMNs (>25/LPF)）
      const cell = (x) => (/Epi(?:thelial|\.)|Squam/i.test(x) ? 1 : /PMN|Mononuclear/i.test(x) ? 2 : 0);
      rs.sort((a, c) => cell(a) - cell(c));
      return rs.join('; ');
    }
    if (b.type === 'panel' || b.type === 'genes') {
      const hit = vals.filter((it) => !NEG.test(clean(it.val)) && !(it.ref && clean(it.val).toLowerCase() === clean(it.ref).toLowerCase()));
      // 有細菌目標的是肺炎 PCR panel（陽性與否都一樣），只有病毒的叫 Multiplex PCR
      if (b.type === 'panel' && vals.some((it) => /Staphylococcus|Streptococcus|Haemophilus|Moraxella|Klebsiella|Pseudomonas|Serratia|coli|Acinetobacter|bacter|Proteus|Legionella/i.test(it.name))) b.label = 'Pneumonia PCR';
      return hit.length ? hit.map((it) => `${baseName(it.name)} ${clean(it.val).replace(/^Detected\s*/i, '').replace(/^Bin\s*/i, '')}`.trim()).join('; ') : '-';
    }
    const one = (it) => { const v = clean(it.val); return NEG.test(v) ? '-' : /^(?:pos(?:itive)?|detected|reactive)$/i.test(v) ? '+' : v; };
    if (vals.length === 1) { const v = clean(vals[0].val); return NEG.test(v) ? '-' : v; }
    // C. difficile 兩項：toxin 與 GDH
    const short = (n) => (b.label === 'C. difficile' ? (/toxin/i.test(n) ? 'toxin' : /GDH|rapid test/i.test(n) ? 'GDH' : n) : n);
    const rs = vals.map((it) => `${short(baseName(it.name).replace(/\s*\(.*$/, ''))} ${one(it)}`);
    return vals.every((it) => one(it) === '-') ? '-' : rs.join('; ');
  }

  /* ---------- 醫囑 ---------- */
  const SPEC_RE = { BLO: /blood|serum|plasma/i, VOM: /vomit/i, STO: /stool|feces/i, URI: /urine/i, UR1: /urine/i, SPU: /sputum/i, SP1: /sputum/i, BRO: /bronch|lavage/i, BRW: /bronch|lavage/i, BAL: /lavage|\bBAL\b|bronch/i, PLE: /pleural/i, ASC: /ascit|peritoneal/i, CSF: /C\.?\s*S\.?\s*F|cerebro/i, NPS: /nasophar/i, THR: /throat/i };
  const SPEC_SHORT = { BLO: 'blood', STO: 'stool', URI: 'urine', UR1: 'urine', SPU: 'sputum', SP1: 'sputum', BRO: 'bronchial wash', BRW: 'bronchial wash', BAL: 'BAL', PLE: 'pleural', ASC: 'ascites', CSF: 'CSF', NPS: 'NP swab', THR: 'throat swab', VOM: 'vomitus' };
  const PATHO_ORDER = /culture|ID\+DS|培養|Gram|AFS|Acid fast|Fungus|Influenza|SARS-CoV|Multiplex|PCR Test Panel|Screening for|resistant|screening/i;
  const NOT_LAB = /ABO|Rh blood|Antibody screen|Blood Type|備血|cross|\bE[CK]G\b|Specimen:\s*ECG|one\s*touch|glucometer|血糖機/i;
  const famOfOrder = (name) => (/fungus/i.test(name) ? 'fungus' : /AFS|acid fast|\bTB\b|mycobact/i.test(name) && !/PCR/i.test(name) ? 'tb' : /culture|ID\+DS|培養|Gram/i.test(name) ? 'bact' : 'test');
  // 一個檢體能抵幾張培養醫囑：照它實際有的培養項目算（同一管糞便可以同時做 Salmonella/Shigella 與 Campylobacter）。
  // 只有染色、沒有培養的（單獨開的 Gram stain、AFS）抵一張同類的
  function capOf(items, spec, dept, D) {
    const cap = { bact: 0, fungus: 0, tb: 0 }, seenN = new Set();
    let gs = false, afs = false;
    for (const it of items) {
      const n = baseName(it.name);
      if (!n || seenN.has(n) || /^Identification/i.test(n)) continue;
      const bk = bucketOf(n, spec, dept, D);
      if (!bk) continue;
      if (bk.type === 'stain') { if (bk.key === 'stain:GS') gs = true; if (bk.key === 'stain:AFS') afs = true; continue; }
      if (bk.type !== 'cul') continue;
      seenN.add(n); cap[bk.key === 'fungus' ? 'fungus' : bk.key === 'tb' ? 'tb' : 'bact']++;
    }
    if (gs && !cap.bact) cap.bact = 1;
    if (afs && !cap.tb) cap.tb = 1;
    return cap;
  }
  // 醫囑的起日（MMDD）換成時間；比今天晚一天以上的算去年
  function orderMs(day, now) {
    const y = new Date(now).getFullYear();
    let ms = new Date(y, Math.floor(day / 100) - 1, day % 100).getTime();
    if (ms > now + DAY) ms = new Date(y - 1, Math.floor(day / 100) - 1, day % 100).getTime();
    return ms;
  }
  const normOrder = (s) => String(s).replace(/\[[^\]]*\]/g, '').replace(/\(V\d+\)/g, '').replace(/特殊醫囑.*$/, '').replace(/\(Specimen.*$/, '').replace(/\(採檢時機.*$/, '').replace(/\((?:STAT|急)\)/gi, '').replace(/\s+/g, '').toLowerCase();

  /**
   * specimens：報告頁每個檢體 { no, dept, spec, t, rep, items:[{ name, val, ref, remark }] }
   * pending：未發送檢驗進度 [{ no, dept, spec, t(登記), items:[{ name, spec(檢體狀態), state }] }]；null＝沒載入
   * orders：醫囑簽收的 rows（PNLab 用的那份）；null＝沒載入
   * adm：入院日（ms）。病原的結果與 pending 只留這次住院（含入院前 7 天的急診）的；沒給就全部留
   * deps：{ pathoKey, panelCol, pathoLabel, normalize(raw)→Lab 欄位名, abbrGenus, abbrValue }
   */
  function build({ specimens, pending, orders, now, adm, deps }) {
    const D = deps || {};
    now = fin(now) ? now : (+new Date());   // 病程頁的 Date.now() 回傳 Date 物件
    const audit = [], rows = [];
    if (pending) pending = pending.map((p) => (fin(p.t) ? p : { ...p, t: noDay(p.no), noReg: true }));
    const patho = [];                 // { day, md, ms, label, res, no }
    const labPend = [];               // { day, md, ms, spec, specClass, cols, names, res, no }
    const uncollected = [];           // { kind, day, md, label, name, code }
    const pendByNo = new Map((pending || []).map((p) => [p.no, p]));
    const repByNo = new Map((specimens || []).map((s) => [s.no, s]));
    const pathoSpecs = [];            // 實際有病原內容的檢體（給醫囑對 not collected）：{ ms, spec, cap:{ bact, fungus, tb } }
    const labSpecs = [];              // { ms, spec }
    const itemPatho = (sp, name) => isPathoSpec(sp.dept) || isPathoItem(name, D);
    // 未發送頁一個項目的狀態：退件 → rejected；「已採檢」超過一天還沒送到檢驗科 → not received；其他 → pending
    const stateOf = (it, t) => (/退件/.test(`${it.spec || ''} ${it.state || ''}`) ? 'rejected'
      : /已採檢/.test(it.spec || '') && fin(t) && now - t > DAY ? 'not received' : 'pending');

    // 一個檢體的病原分桶（報告的結果＋同單號未發送的項目）
    function pathoBuckets(rep, pend) {
      const src = rep || pend;
      const spec = (rep && rep.spec) || (pend && pend.spec) || '';
      const map = new Map();
      const get = (bk) => { if (!map.has(bk.key)) map.set(bk.key, { ...bk, items: [], pend: [], rej: [], nr: [] }); return map.get(bk.key); };
      // MRSA PCR（mec A/C and MREJ＋Staphylococcus aureus）是同一組，不是 panel
      const mrsa = [...(rep ? rep.items : []), ...(pend ? pend.items : [])].some((it) => /^mec\s*A/i.test(baseName(it.name)));
      const bucket = (name, dept) => (mrsa && /^Staphylococcus aureus$/i.test(baseName(name)) ? { key: 'mrsa', label: 'MRSA PCR', type: 'test' } : bucketOf(name, spec, dept, D));
      for (const it of (rep ? rep.items : [])) {
        if (!itemPatho(src, it.name)) continue;
        const bk = bucket(it.name, src.dept); if (bk) get(bk).items.push(it);
      }
      for (const it of (pend ? pend.items : [])) {
        if (!itemPatho(pend, it.name)) continue;
        const bk = bucket(it.name, pend.dept); if (!bk) continue;
        const b = get(bk);
        const st = stateOf(it, pend.t);
        (st === 'rejected' ? b.rej : st === 'not received' ? b.nr : b.pend).push(it.name);
      }
      return [...map.values()];
    }

    // 1) 報告頁的每個檢體
    for (const s of specimens || []) {
      const dept = String(s.dept || '').toUpperCase();
      const row = { no: s.no, dept, spec: s.spec, t: s.t, reg: null, rep: s.rep, where: [], state: '已報告' };
      rows.push(row);
      if (!dept) audit.push({ no: s.no, dept, msg: '報告頁讀不到科室' });
      else if (!PATHO_DEPT.has(dept) && !LAB_DEPT.has(dept)) audit.push({ no: s.no, dept, msg: `沒看過的科室 ${dept}，先當 Lab` });
      const pend = pendByNo.get(s.no);
      if (pend) { row.reg = pend.t; row.state = '部分報告'; }
      const hasPatho = isPathoSpec(dept) || s.items.some((it) => isPathoItem(it.name, D));
      const hasLab = !isPathoSpec(dept) && s.items.some((it) => !isPathoItem(it.name, D) && clean(it.val));
      if (hasPatho) {
        const bs = pathoBuckets(s, pend);
        if (fin(s.t)) pathoSpecs.push({ ms: s.t, spec: s.spec, cap: capOf([...s.items, ...(pend ? pend.items : [])], s.spec, dept, D), no: s.no });
        let wrote = 0;
        const outs = [];
        for (const b of bs) {
          const txt = bucketText(b, D);
          let res = txt;
          if (!txt || (txt === '-' && b.pend.length)) res = b.pend.length ? 'pending' : b.nr.length ? 'not received' : b.rej.length ? 'rejected' : '';
          else if (b.pend.length) res = txt + (b.type === 'cul' ? ' (prelim)' : ' (pending)');
          if (res) outs.push({ b, res });
        }
        // 培養只長正常菌叢（Mixed flora）：同一個檢體的 GS 接在後面，GS 那一行不另寫（使用者 2026-12-15：
        // 11-02 12/03 兩套痰都是 Mixed flora，GS 其實有 GPC in cluster 這類可以參考）
        const gs = outs.find((x) => x.b.key === 'stain:GS' && !OPEN_ONE.test(x.res) && x.res !== '-');
        const flora = outs.find((x) => x.b.type === 'cul' && x.b.key === 'cul' && floraOnly(x.res));
        if (gs && flora) { flora.res = `${flora.res}; ${gs.res}`; outs.splice(outs.indexOf(gs), 1); }
        // 說明欄寫「痰檢體品質不良建議重新送檢」：這個檢體的培養與 GS 那一行最後寫「品質差」
        const poor = s.items.some((it) => POOR.test(String(it.remark || '')));
        for (const { b, res } of outs) {
          patho.push({ day: numOf(s.t), md: mdOf(s.t), ms: s.t, label: b.label, type: b.type, res, no: s.no, sh: specShort(s.spec), ...(poor && (b.key === 'cul' || b.key === 'stain:GS') ? { poor: true } : {}) });
          row.where.push(`Pathogen ${b.label}`); wrote++;
        }
        if (!wrote && isPathoSpec(dept) && s.items.some((it) => clean(it.val) && !SKIP_ITEM.test(baseName(it.name)))) audit.push({ no: s.no, dept, msg: '病原科室的檢體沒有寫出任何一行' });
      }
      if (hasLab) {
        if (SKIP_DEPT.has(dept)) row.where.push('略過（' + dept + '）');
        else { row.where.push('Lab'); if (fin(s.t)) labSpecs.push({ ms: s.t, spec: s.spec, no: s.no, items: s.items.map((it) => it.name) }); }
      }
      if (!row.where.length) row.where.push(s.items.length && s.items.every((it) => SKIP_ITEM.test(baseName(it.name))) ? '藥敏細項（併在培養）' : '沒有結果');
    }

    // 2) 未發送檢驗進度：報告頁沒有這個單號的（整個檢體都還沒出）＋報告頁有、但 Lab 項目還沒出的
    for (const p of pending || []) {
      const dept = String(p.dept || '').toUpperCase();
      const rep = repByNo.get(p.no);
      const ms = rep && fin(rep.t) ? rep.t : p.t;
      let row = rows.find((r) => r.no === p.no);
      if (!row) { row = { no: p.no, dept, spec: p.spec, t: null, reg: p.t, rep: null, where: [], state: '未發' }; rows.push(row); }
      if (!dept) audit.push({ no: p.no, dept, msg: '未發送頁讀不到科室' });
      if (!fin(p.t)) audit.push({ no: p.no, dept, msg: '未發送頁沒有登記時間，單號也看不出日期' });
      if (p.noReg) row.reg = '未登記（用單號日期）';
      else if (!rep && !PATHO_DEPT.has(dept) && !LAB_DEPT.has(dept)) audit.push({ no: p.no, dept, msg: `沒看過的科室 ${dept}，先當 Lab` });
      const pItems = p.items.filter((it) => itemPatho(p, it.name));
      const lItems = p.items.filter((it) => !itemPatho(p, it.name));
      if (pItems.length) {
        if (fin(p.t) && !rep) pathoSpecs.push({ ms: p.t, spec: p.spec, cap: capOf(p.items, p.spec, dept, D), no: p.no });
        if (!rep) {
          for (const b of pathoBuckets(null, p)) {
            const res = b.pend.length ? 'pending' : b.nr.length ? 'not received' : 'rejected';
            patho.push({ day: numOf(ms), md: mdOf(ms), ms, label: b.label, type: b.type, res, no: p.no, sh: specShort(p.spec) });
            row.where.push(`Pathogen ${b.label} ${res}`);
          }
        }
      }
      if (lItems.length && !SKIP_DEPT.has(dept)) {
        if (fin(p.t)) labSpecs.push({ ms: p.t, spec: p.spec, no: p.no, items: lItems.map((it) => it.name) });
        const groups = new Map();
        for (const it of lItems) {
          const res = stateOf(it, p.t);
          const raw = baseName(it.name);
          // 檢體適當性、Comments 這類附屬欄位不是一項檢驗
          if (SKIP_ITEM.test(raw) || /^Comments?$/i.test(raw)) continue;
          const col = D.normalize ? D.normalize(raw) : raw;
          if (col === '__SKIP__') continue;
          if (!groups.has(res)) groups.set(res, { cols: [], names: [] });
          const g = groups.get(res); if (!g.cols.includes(col)) g.cols.push(col); if (!g.names.includes(raw)) g.names.push(raw);
        }
        if (!groups.size) row.where.push('略過（只有附屬欄位）');
        for (const [res, g] of groups) {
          if (!fin(ms) || ms < dayStart(now) - LAB_KEEP_DAYS * DAY) { row.where.push(`Lab ${res}（超過 ${LAB_KEEP_DAYS} 天不列）`); continue; }
          // 退件、或採了沒送到（not received）之後重抽、而且已經有結果：不再寫。
          // 17-01 12/09 有一管血氧標了「已採檢」一直沒送，同一天另外抽的血氧已經有結果（2026-12-14）
          if (res === 'rejected' || res === 'not received') {
            const redo = (specimens || []).some((s) => s.no !== p.no && fin(s.t) && s.t >= p.t - 12 * 3600000 && s.items.some((it) => g.names.some((n) => baseName(it.name).toLowerCase() === n.toLowerCase()) && clean(it.val)));
            if (redo) { row.where.push(`Lab ${res}（已重抽）`); continue; }
          }
          labPend.push({ day: numOf(ms), md: mdOf(ms), ms, spec: p.spec, cols: g.cols, names: g.names, res, no: p.no, group: D.groupOf ? D.groupOf(g.cols[0], p.spec) : '' });
          row.where.push(`Lab ${res}`);
        }
      }
      // 只剩藥敏（DS、抗黴菌藥）還沒出的單號：藥敏併在原本的培養，不另寫一行
      if (!row.where.length && p.items.length && p.items.every((it) => SKIP_ITEM.test(baseName(it.name)))) row.where.push('藥敏細項（併在培養）');
      if (!row.where.length) { row.where.push('沒有可列的項目'); audit.push({ no: p.no, dept, msg: '未發送頁的檢體沒有放進任何一段' }); }
    }

    // 3) not collected：醫囑有開，但同種檢體在開立前一天到之後 3 天內，報告頁與未發送頁都沒有
    if (orders && pending) {
      const off = new Set(orders.filter((o) => /刪除|停用|取消|作廢|\bDC\b/i.test(o.act || '')).map((o) => o.startDay + '|' + normOrder(o.name)));
      const lastMod = new Map();
      for (const o of orders) if (/修改/.test(o.act || '') && o.startDay) { const k = normOrder(o.name); lastMod.set(k, Math.max(lastMod.get(k) || 0, orderMs(o.startDay, now))); }
      const want = orders.filter((o) => /檢驗/.test(o.type || '') && /新增/.test(o.act || '') && o.startDay && !NOT_LAB.test(o.name) && !off.has(o.startDay + '|' + normOrder(o.name)))
        .map((o) => ({ o, ms: orderMs(o.startDay, now) })).filter((x) => x.ms <= now && x.ms >= dayStart(now) - 7 * DAY)
        .sort((a, b) => a.ms - b.ms);
      const seen = new Set();
      const nth = new Map();                                  // 同一天同一張醫囑開了幾套
      for (const { o, ms: ms0 } of want) {
        const code = (String(o.name).match(/Specimen:\s*([A-Z]{2}[A-Z0-9])/) || [])[1];
        const re = SPEC_RE[code];
        if (!re) continue;                                    // 認不出檢體種類就不判斷
        // 之後被「修改」改到 3 天內的另一天：以改過的日子為準
        const mod = lastMod.get(normOrder(o.name));
        let ms = mod && mod > ms0 && mod - ms0 <= 3 * DAY ? mod : ms0;
        // 痰 AFS＋TB 培養一次開三套，是連續三天各留一套：第 k 套算在開立後第 k 天，那天過完還沒有才算 not collected
        const nk = o.startDay + '|' + normOrder(o.name), k = nth.get(nk) || 0; nth.set(nk, k + 1);
        if (k && famOfOrder(o.name) === 'tb') { ms += k * DAY; if (ms >= dayStart(now)) continue; }
        if (ms > now) continue;                               // 改到明天以後的：還沒到採檢的日子
        const lo = ms - DAY, hi = ms + 4 * DAY;
        const patho = PATHO_ORDER.test(o.name) || isPathoItem(o.name, D);
        let ok;
        if (patho) {
          const fam = famOfOrder(o.name);
          // 培養要同一種（細菌／黴菌／結核）；PCR、抗原這類檢驗只要同種檢體有病原檢體就算收到（Cryptococcal Ag 在黴菌室）
          const fit = (s) => s.ms >= lo && s.ms < hi && re.test(s.spec);
          if (fam === 'test') ok = pathoSpecs.some(fit);
          // 取時間最早、還沒被抵掉的那個檢體（醫囑照時間排）。原本取報告頁的第一個（最新的），
          // 12/10 的痰培養醫囑抵掉 12/13 的痰，12/13 的醫囑就變成 not collected（2026-12-14 17-01）
          else { const s = pathoSpecs.filter((x) => fit(x) && x.cap[fam] > 0).sort((a, b) => a.ms - b.ms)[0]; ok = !!s; if (s) s.cap[fam]--; }
        } else ok = labSpecs.some((s) => s.ms >= lo && s.ms < hi && re.test(s.spec));
        if (ok) continue;
        const day = numOf(ms);
        let label;
        if (patho) {
          const fam = famOfOrder(o.name), sh = SPEC_SHORT[code] || code.toLowerCase();
          label = fam === 'fungus' ? `Fungus/C (${sh})` : fam === 'tb' ? `TB/C (${sh})`
            : fam === 'bact' ? (/^Gram/i.test(o.name) ? `GS (${sh})` : cultureBase(sh === 'blood' ? 'BLOOD' : sh.toUpperCase()))
              : ((D.pathoLabel && D.pathoLabel(o.name)) || o.name.replace(/\s*\(.*$/, '').trim());
        }
        // 同一天同一種只寫一行（例如痰 AFS 一次開三套、只收到一套：剩下兩套寫一行 not collected）
        const key = (patho ? 'p|' + label : 'l|' + normOrder(o.name)) + '|' + day;
        if (seen.has(key)) continue; seen.add(key);
        uncollected.push({ kind: patho ? 'patho' : 'lab', day, md: mdOf(ms), ms, label: label || '', name: o.name, code });
      }
    }
    // 同一天的 B/C 各套照部位寫成一行（使用者 2026-12-08）：B/C (peri/CVC/portA): -/K. pneumoniae; S. aureus/-
    // 每一套一格，用 / 分開；各套結果都一樣就只寫一次，部位都一樣寫 peri ×2
    const BC_SITE = { peripheral: 'peri', cvc: 'CVC', cvp: 'CVP', port: 'portA', picc: 'PICC', arterial: 'A-line', double: 'DL' };
    const bcDays = new Map();
    for (let i = patho.length - 1; i >= 0; i--) {
      const m = String(patho[i].label).match(/^B\/C(?: \((.+)\))?$/);
      if (!m) continue;
      const e = patho.splice(i, 1)[0];
      if (!bcDays.has(e.day)) bcDays.set(e.day, []);
      bcDays.get(e.day).push({ ...e, site: m[1] ? BC_SITE[m[1].toLowerCase()] || m[1] : '' });
    }
    for (const sets of bcDays.values()) {
      sets.sort((a, b) => (a.site !== 'peri') - (b.site !== 'peri') || a.ms - b.ms || String(a.no).localeCompare(String(b.no)));
      const sites = sets.map((s) => s.site), same = (a) => a.every((x) => x === a[0]);
      // 未發送頁的 B/C 沒寫部位：B/C ×2
      // 「×」存進 HIS 會變成亂碼（2026-12-14 note 裡看到「B/C (peri �2)」），寫 x
      const siteTxt = !sites.some(Boolean) ? '' : same(sites) && sets.length > 1 ? `${sites[0]} x${sets.length}` : sites.map((s) => s || '?').join('/');
      const res = same(sets.map((s) => s.res)) ? sets[0].res : sets.map((s) => s.res).join('/');
      patho.push({ day: sets[0].day, md: sets[0].md, ms: Math.min(...sets.map((s) => s.ms)), label: siteTxt ? `B/C (${siteTxt})` : sets.length > 1 ? `B/C x${sets.length}` : 'B/C', type: 'cul', res, no: sets.map((s) => s.no).join(','), sh: 'blood' });
    }
    // 同一天同一種併成一行：有長菌的寫菌，都還沒出的寫 pending，都陰性寫 -
    const OPEN = /^(?:pending|rejected|not collected|not received)$/i;
    const merged = new Map();
    const solid = (r) => r !== '-' && !OPEN.test(r);
    for (const e of patho) {
      // 同一天兩個檢體、結果不一樣，分開寫：兩套痰的 GS 混在一起看不出哪套是哪套；
      // 培養也一樣，11-02 12/03 兩套痰各自的 GS 不同，要寫成兩行（使用者 2026-12-15）
      let k = e.day + '|' + e.label;
      for (let i = 1; (e.type === 'stain' || e.type === 'test' || e.type === 'cul') && solid(e.res) && merged.has(k) && merged.get(k).parts.some((r) => solid(r) && r !== e.res); i++) k = `${e.day}|${e.label}|${i}`;
      if (!merged.has(k)) merged.set(k, { ...e, parts: [], nos: [] });
      const m = merged.get(k); m.parts.push(e.res); m.nos.push(e.no); m.ms = Math.min(m.ms, e.ms); if (e.poor) m.poor = true;
    }
    patho.length = 0;
    for (const m of merged.values()) {
      const pos = [...new Set(m.parts.filter((r) => r !== '-' && !OPEN.test(r)))];
      const res = pos.length ? pos.join('; ') : m.parts.find((r) => /^pending$/i.test(r)) || m.parts.find((r) => OPEN.test(r)) || '-';
      patho.push({ day: m.day, md: m.md, ms: m.ms, label: m.label, type: m.type, sh: m.sh, res, no: m.nos.join(','), ...(m.poor ? { poor: true } : {}) });
    }
    // 染色併進同一天、同一種檢體的培養（使用者 2026-12-14）：痰 GS 併進 Sp/C，AFS 併進 TB/C。
    // 培養有結果（含初報）就只寫培養；培養還沒出、染色有結果，培養那一行寫染色的結果（Sp/C: GNB 1+; GPB 4+…，
    // TB/C (sputum): AFS Neg.），標 open（培養還沒出，note 裡這一行之後要換成培養結果）。
    // 培養被退件時兩行都留；沒有同一天的培養時染色照舊自己一行
    for (let i = patho.length - 1; i >= 0; i--) {
      const e = patho[i];
      const k = e.type === 'stain' && (/^GS\b/.test(e.label) ? 'bact' : /^AFS\b/.test(e.label) ? 'tb' : '');
      if (!k) continue;
      const famOf = (l) => (/^TB\/C/.test(l) ? 'tb' : /^Fungus\/C/.test(l) ? 'fungus' : 'bact');
      // 同一天有兩套時，先找同一個檢體單號的那一套
      const cands = patho.filter((x) => x !== e && x.type === 'cul' && x.day === e.day && x.sh === e.sh && famOf(x.label) === k);
      const eNos = String(e.no).split(',');
      const c = cands.find((x) => String(x.no).split(',').some((n) => eNos.includes(n))) || cands[0];
      if (!c || /^rejected$/i.test(c.res)) continue;
      if (/^(?:pending|not received)$/i.test(c.res) && solid(e.res)) { c.res = (k === 'tb' ? 'AFS ' : '') + e.res; c.open = true; }
      else if (OPEN.test(c.res) && !/^(?:pending|not received)$/i.test(c.res)) continue;
      c.no = [...new Set(`${c.no},${e.no}`.split(','))].join(',');
      if (e.poor) c.poor = true;
      patho.splice(i, 1);
    }
    // 病原只留這次住院的（使用者 2026-12-08：病原 pending 住院期間都留）。前一次住院還沒出的 TB 培養不算；
    // 急診可能待好幾天才住進來，入院前 7 天內的算這次
    if (fin(adm)) for (let i = patho.length - 1; i >= 0; i--) {
      const e = patho[i];
      if (e.ms >= adm - ADM_BACK_DAYS * DAY) continue;
      patho.splice(i, 1);
      for (const no of String(e.no).split(',')) { const r = rows.find((x) => x.no === no); if (r) r.where.push(`Pathogen ${e.label}（入院前，不列）`); }
    }
    // 病原的 rejected：之後同一種檢體已經重送（有結果或 pending）就不寫；沒重送的留一週
    const base = (l) => l.replace(/\s*\(.*\)$/, '');
    for (let i = patho.length - 1; i >= 0; i--) {
      const e = patho[i];
      if (e.res !== 'rejected') continue;
      const redo = patho.some((x) => x !== e && x.res !== 'rejected' && x.ms > e.ms && base(x.label) === base(e.label));
      const old = e.ms < dayStart(now) - LAB_KEEP_DAYS * DAY;
      if (redo || old) {
        patho.splice(i, 1);
        for (const no of String(e.no).split(',')) { const r = rows.find((x) => x.no === no); if (r) r.where.push(redo ? `Pathogen ${e.label} rejected（已重送）` : `Pathogen ${e.label} rejected（超過 ${LAB_KEEP_DAYS} 天不列）`); }
      }
    }
    for (const e of patho) if (e.poor && !OPEN.test(e.res) && !e.res.endsWith(POOR_TAG)) e.res += POOR_TAG;
    patho.sort((a, b) => a.ms - b.ms);
    if (!pending) audit.push({ no: '-', dept: '', msg: '未發送檢驗進度沒有載入：病原 pending、rejected 與 not collected 都沒有判斷' });
    else if (!orders) audit.push({ no: '-', dept: '', msg: '醫囑沒有載入：not collected 沒有判斷' });
    return { patho, labPend, uncollected, audit, rows, pendingLoaded: !!pending, ordersLoaded: !!orders };
  }

  // Lab 的對帳：報告頁每個 Lab 檢體的採檢日，都要在 Lab 表格裡有一列。沒有就列進 audit
  function checkLab(ledger, labText, specimens) {
    const days = new Set();
    for (const l of String(labText || '').split('\n')) { const m = l.match(/^(\d{1,2})\/(\d{1,2})(?=\s|$)/); if (m) days.add(+m[1] * 100 + +m[2]); }
    for (const s of specimens || []) {
      const row = ledger.rows.find((r) => r.no === s.no);
      if (!row || !row.where.includes('Lab') || !fin(s.t)) continue;
      if (!days.has(numOf(s.t))) ledger.audit.push({ no: s.no, dept: row.dept, msg: `Lab 檢體 ${mdOf(s.t)}（${s.items.slice(0, 3).map((it) => baseName(it.name)).join(', ')}）沒有出現在 Lab 表格` });
    }
    return ledger;
  }

  /* ---------- [Pathogen] 的寫法：同一天寫在一起、同類檢驗併一行（使用者 2026-12-14） ---------- */
  // 一天的順序：B/C、U/C、Sp/C、其他培養、單獨的染色、PCR panel，再來是下面各組
  const RANK = [/^B\/C/, /^U\/C/, /^Sp\/C/, /\/C\b/, /^(?:GS|AFS|KOH|India ink)\b/, /PCR$|^Multiplex|^Pneumonia PCR/];
  // 同類的單項檢驗同一天寫成一行。short：併在一行時的短名稱（Chlamydia pneumoniae IgM → Chlamydia）
  const GROUPS = [
    // order：組內的順序（照使用者寫的順序）
    { key: 'resp', re: /^(?:Influenza|SARS-CoV-2|RSV)\b/i, short: (l) => l, order: [/^Influenza A\+B/i, /^Influenza A/i, /^Influenza/i, /^SARS-CoV-2 PCR/i, /^SARS/i, /^RSV/i] },
    { key: 'atyp', re: /^(?:Chlamyd|Mycoplasma|Pneumococc|Streptococcus pneumoniae|Legionella)/i, order: [/^Chlamyd/i, /^Mycoplasma/i, /^Pneumococc|^Streptococcus/i, /^Legionella/i] },
    { key: 'mdro', re: /^(?:CRPA|CRAB|CRE|CRKP|VRE|MRSA) screening$/i, short: (l) => l.replace(/\s+screening$/i, ''), tail: ' screening', order: [/^CRPA/i, /^CRAB/i, /^CRE/i, /^CRKP/i, /^VRE/i, /^MRSA/i] },
    { key: 'virus', re: /^(?:CMV|EBV)\b/i, order: [/^CMV/i, /^EBV/i] },
    { key: 'fungal', re: /^(?:Cryptococc|Aspergillus|(?:β|beta)-?D-?glucan|PJP|Pneumocystis)/i, order: [/^Cryptococc/i, /^Aspergillus/i, /glucan/i, /^PJP|^Pneumocystis/i] },
  ];
  // 併在一行時的短名稱：只拿掉不影響判讀的字（Chlamydia pneumoniae IgM → Chlamydia IgM、Pneumococcal urine Ag → Pneumococcal Ag、
  // CMV viral load → CMV）。IgM／IgG／Ag／Ab／PCR 是不同的檢驗，要留（使用者 2026-12-14）
  const shortOf = (l) => String(l).replace(/^(Chlamydi\w*|Mycoplasma)\s+pneumoniae\b/i, '$1').replace(/\s+urine\s+(Ag|antigen)\b/i, ' Ag').replace(/\s+viral load$/i, '').trim();
  const OPEN_RES = /^(?:pending|rejected|not collected|not received)$/i;
  /**
   * entries：PNLab.process(...).pathogen 這類 [{ day, md, label, res, no?, open? }]（照日期排好）。
   * 回傳同樣形狀的陣列，多了 body（這一行日期後面的全部文字）、parts（併進來的各項 { label, res }）、keys（比對 note 舊行用的字）。
   * 同一組的單項檢驗併成一筆：結果都一樣寫「Chlamydia, Mycoplasma, Pneumococcal, Legionella: -」，
   * 不一樣寫「Influenza A+B: Positive…, SARS-CoV-2: -」。只有一項的照原本的名稱。
   */
  function pathoGroups(entries) {
    const days = new Map();
    for (const e of entries || []) { const k = e.md; if (!days.has(k)) days.set(k, []); days.get(k).push(e); }
    const out = [];
    for (const list of days.values()) {
      const one = [], grp = new Map();
      for (const e of list) {
        const g = GROUPS.find((x) => x.re.test(String(e.label)));
        if (!g) { one.push({ ...e, body: `${e.label}: ${e.res}`, parts: [{ label: e.label, res: e.res }], keys: [String(e.label)] }); continue; }
        if (!grp.has(g.key)) grp.set(g.key, { g, list: [] });
        grp.get(g.key).list.push(e);
      }
      const rank = (e) => { const i = RANK.findIndex((re) => re.test(String(e.label))); return i < 0 ? RANK.length : i; };
      one.sort((a, b) => rank(a) - rank(b));   // 各組接在後面
      for (const { g, list: ms0 } of [...grp.values()].sort((x, y) => GROUPS.indexOf(x.g) - GROUPS.indexOf(y.g))) {
        const at = (e) => { const i = (g.order || []).findIndex((re) => re.test(String(e.label))); return i < 0 ? 99 : i; };
        const ms = ms0.slice().sort((a, b) => at(a) - at(b));
        // 短名稱撞在一起（Mycoplasma IgM 與 IgG）就那幾項寫回原名，只拿掉 pneumoniae
        const sh0 = (l) => (g.short ? g.short(l) : shortOf(l));
        const dup = new Set(ms.map((e) => sh0(e.label)).filter((x, i, a) => a.indexOf(x) !== i));
        const sh = (l) => (dup.has(sh0(l)) ? String(l).replace(/^(\w+)\s+pneumoniae\b/i, '$1') : sh0(l));
        if (ms.length === 1) { const e = ms[0]; one.push({ ...e, body: `${e.label}: ${e.res}`, parts: [{ label: e.label, res: e.res }], keys: [sh(e.label)], group: g.key }); continue; }
        const same = ms.every((e) => e.res === ms[0].res);
        const body = same ? `${ms.map((e) => sh(e.label)).join(', ')}${g.tail || ''}: ${ms[0].res}` : ms.map((e) => `${sh(e.label)}: ${e.res}`).join(', ');
        const res = same ? ms[0].res : ms.map((e) => e.res).join(', ');
        const label = same ? body.slice(0, body.length - ms[0].res.length - 2) : sh(ms[0].label);
        one.push({ ...ms[0], label, res, body, no: ms.map((e) => e.no).filter(Boolean).join(','), open: ms.some((e) => e.open) || undefined,
          parts: ms.map((e) => ({ label: e.label, res: e.res })), keys: ms.map((e) => sh(e.label)), group: g.key, pendingAny: ms.some((e) => OPEN_RES.test(e.res)) });
      }
      out.push(...one);
    }
    return out;
  }
  // 一行的排序位置（工作畫面把新的一行插進 note 裡同一天那幾行時用）
  const pathoRank = (title) => { const t = String(title || ''); if (GROUPS.some((g) => g.re.test(t) || g.re.test(t.split(/,\s*/)[0]))) return RANK.length + 1; const i = RANK.findIndex((re) => re.test(t)); return i < 0 ? RANK.length : i; };
  /**
   * 寫成文字：同一天只有第一行寫 <MM/DD>，其他行縮排對齊（使用者 2026-12-14）。
   * opts.mark(e) 為真的那一行行首加「★」（交班單的陽性；續行是 ★ 加縮排，Sheet 拿掉 ★ 之後仍然對齊）；
   * opts.after(e) 回傳要接在那一行底下的行（藥敏），前面多縮排兩格。
   */
  function pathoLines(groups, opts) {
    const o = opts || {}, out = [];
    let last = null;
    for (const e of groups || []) {
      const head = `<${e.md}> `, pad = ' '.repeat(head.length);
      const first = e.md !== last; last = e.md;
      out.push(`${o.mark && o.mark(e) ? '★' : ''}${first ? head : pad}${e.body || `${e.label}: ${e.res}`}`);
      if (o.after) for (const l of o.after(e) || []) out.push(pad + '  ' + String(l).replace(/^\s+/, ''));
    }
    return out;
  }

  return { pathoGroups, pathoLines, pathoRank, build, checkLab, ADM_BACK_DAYS, isPathoSpec, isPathoItem, bucketOf, cultureBase, specShort, PATHO_DEPT, LAB_DEPT, LAB_KEEP_DAYS };
})();
if (typeof module !== 'undefined') module.exports = PNLedger; else window.PNLedger = PNLedger;

// ---- vendor: NTUH-helper lab-summary.user.js（去掉進入點，匯出文字與結構化資料） ----
(function () {
    'use strict';

    // 新竹分院 LU 科室的項目名是中英混寫，且**空格有無不一致**：
    //   「BUN 血中尿素氮」「Creatinine肌酸酐」「Na 鈉」「MCV平均血球體積」
    // 中文若原樣流下去會把表格欄寬撐爆。用通則砍掉中文，而不是逐條列舉——
    // 分院會一直冒出新的混寫，列舉漏掉時是**靜默**的（沒有錯誤，只是排版壞掉）。
    const CJK_RE = /[\u2E80-\u2FDF\u3000-\u303F\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]+/g;
    function stripCJK(s) {
        return String(s || '').replace(CJK_RE, ' ').replace(/\s+/g, ' ').trim();
    }

    // 查表鍵：去括號 → 去中文 → 去標點空白 → 小寫。
    // 讓「Aty. lymphocyte」對得到 NAME_MAP 裡的「Aty.Lymphocyte」這種
    // 只差空格/大小寫的寫法，不必為每個變體各列一條。
    function nameKey(s) {
        return stripCJK(String(s || '').replace(/\(.*?\)/g, ' '))
            .replace(/[\s.\-_]/g, '').toLowerCase();
    }

    // ====== 分類定義 ======

    // 呈現方式：table＝日期為列的對齊表格，trend＝單行段落（值以 → 串接）。
    // 存 localStorage 讓下次開啟沿用；背景 worker 也讀同一把 key，
    // 兩者都跑在 MedicalReportContent.aspx 同源，不需另外傳遞。
    const VIEW_KEY = 'ntuh_lab_view_mode';
    const VIEW_TABLE = 'table';
    const VIEW_TREND = 'trend';
    const VIEW_INTERPRET = 'interpret';   // 判讀：最近兩次採檢的臨床解讀
    const OUTPUT_KEY = 'ntuh_lab_output_spacing';
    const OUTPUT_COMPACT = 'compact';
    const OUTPUT_SPACIOUS = 'spacious';

    function getViewPref() {
        try {
            const v = localStorage.getItem(VIEW_KEY);
            return (v === VIEW_TREND || v === VIEW_INTERPRET) ? v : VIEW_TABLE;
        } catch (e) {
            return VIEW_TABLE;
        }
    }
    function setViewPref(v) {
        try { localStorage.setItem(VIEW_KEY, v); } catch (e) { /* noop */ }
    }
    // 背景 worker 要一次算出四種組合（趨勢/表格 × 緊湊/寬鬆）給 progress-note-filler
    // 即時切換用。疏密是在各 format 函式內部讀 getOutputPref()，所以用一個暫時覆寫值
    // 包起來，而不是把 spacing 一路傳參數穿過整條格式化鏈。
    let outputOverride = null;
    function withOutputPref(v, fn) {
        const prev = outputOverride;
        outputOverride = v;
        try { return fn(); } finally { outputOverride = prev; }
    }

    function getOutputPref() {
        if (outputOverride) return outputOverride;
        try {
            return localStorage.getItem(OUTPUT_KEY) === OUTPUT_COMPACT ? OUTPUT_COMPACT : OUTPUT_SPACIOUS;
        } catch (e) {
            return OUTPUT_SPACIOUS;
        }
    }
    function setOutputPref(v) {
        try { localStorage.setItem(OUTPUT_KEY, v); } catch (e) { /* noop */ }
    }

    // 只在血液檢體套用（尿液 / 體液的同名項目走各自的對應表）
    const IGNORE = ['HCT', 'Hct', 'MCH', 'MCHC', 'RDW-CV', 'PS', 'RBC', 'Sugar',
        'Auer body', 'Others', 'Reference Comment'];

    const RARE_DIFF = ['Blast', 'Promyl.', 'Myelo.', 'Meta', 'Aty.Lym.', 'PlasmaCell', 'Normobl.'];

    // Hemogram 與感染指標一起看：WBC(Seg) Hb(MCV) Plt CRP PCT
    const HEMOGRAM_MAIN = ['WBC', 'Hb', 'Plt', 'CRP', 'PCT'];
    // 差別計數（Seg 已附在 WBC 後面，這裡放其餘的）獨立成一段
    const HEMOGRAM_EXT = ['Band', 'Eos.', 'Baso.', 'Lym.', 'Mono.'];
    const LIVER = ['AST', 'ALT', 'ALP', 'GGT', 'T-Bil', 'D-Bil', 'Alb', 'TP', 'NH3']; // 使用者 2026-12-15 的順序（ntuh-progress-revolution 的複本）
    const RENAL = ['BUN', 'CRE', 'eGFR', 'UA'];
    const ELECTROLYTES = ['Na', 'K', 'Cl', 'Ca', 'P', 'Mg'];
    const CARDIAC = ['CK', 'CK-MB', 'TnT', 'NT-proBNP', 'BNP'];
    const LIPID = ['T-CHO', 'TG', 'LDL-C', 'HDL-C'];
    const TUMOR_MARKER = ['CgA', 'CEA', 'CA19-9', 'AFP', 'PSA', 'CA-125', 'CA15-3', 'SCC', 'NSE'];
    const SEROLOGY = ['HBsAg', 'Anti-HBs', 'Anti-HBc', 'Anti-HCV', 'HIV', 'VDRL']; // Anti-HBc：使用者 2026-12-15（ntuh-progress-revolution 的複本）
    const THYROID = ['TSH', 'Free T4', 'T4', 'T3'];
    const ADRENAL = ['Cortisol', 'ACTH']; // 使用者 2026-12-16（ntuh-progress-revolution 的複本）
    const OTHERS = ['Glucose', 'HbA1c', 'LDH', 'AMY', 'Lip', 'VIT. B12', 'Folic Acid', 'LA'];
    // VBG 的 PO2 沒有臨床意義，只有 ABG 才看；LA 併進氣體分析一起呈現
    const VGAS_ORDER = ['pH', 'PCO2', 'HCO3', 'BE', 'LA'];
    const AGAS_ORDER = ['pH', 'PCO2', 'PO2', 'HCO3', 'BE', 'LA', 'SO2', 'FiO2']; // LA 接在 BE 下：使用者 2026-12-16（ntuh-progress-revolution 的複本）
    const COAG = ['PT', 'INR', 'aPTT', 'PTT', 'D-dimer', 'FDP', 'Fibrinogen']; // FDP：使用者 2026-12-16（ntuh-progress-revolution 的複本）
    const STOOL_ORDER = ['WBC', 'RBC', 'OB'];

    // 只會出現在血氣報告的項目名（血液生化單不會有這些）
    const GAS_ITEM_NAMES = ['PH', 'pH', 'PCO2', 'pCO2', 'PO2', 'pO2',
        'HCO3', 'HCO3-', 'BaseExcess', 'Base Excess', 'BE'];

    // 血氧分析：動脈（機器直讀）與靜脈（生化機）項目名寫法不同
    const GAS_NAME_MAP = {
        'PH': 'pH', 'pH': 'pH', 'pCO2': 'PCO2', 'PCO2': 'PCO2',
        'pO2': 'PO2', 'PO2': 'PO2', 'HCO3-': 'HCO3', 'HCO3': 'HCO3',
        'Base Excess': 'BE', 'BaseExcess': 'BE', 'BE': 'BE',
        'LacticAcid': 'LA', 'Lactate': 'LA',
        'Cl-': 'Cl', 'K+': 'K', 'Na+': 'Na', 'Free Ca2+': 'iCa',
        'Hb': 'Hb', 'FiO2': 'FiO2', 'SO2': 'SO2', 'Glucose': 'Glucose',
    };
    const FLUID_ORDER = ['TNC', 'RBC', 'Neu%', 'Lym%', 'Meso%', 'Eos%', 'Alb', 'TP', 'Glucose', 'LDH', 'AMY', 'Adequacy', 'Cytology'];

    const CULTURE_KEYS = ["Gram's", 'ID+DS', 'Anaerobic', 'ID C.', 'ID Campy.',
        'Blood Culture',
        'VRE screening', 'CRE screening', 'MRSA screening', 'CRAB screening',
        'CMV viral load', 'Aspergillus Ag', 'EBV viral load',
        'Fungus', 'AFS+Culture', 'AFS +Culture',
        'SARS-CoV-2 Antigen', 'Influenza A+B'];

    const SPECIAL_CULTURE_MAP = {
        'CMV': 'CMV', 'EBV': 'EBV', 'Aspergillus': 'Aspergillus Ag',
        'AFS': 'AFS', 'Fungus': 'Fungus',
        'SARS-CoV-2 Antigen': 'SARS-CoV-2', 'Influenza A+B': 'Influenza A+B',
    };

    const PCR_MAP = {
        'SARS-CoV-2 RNA PCR': 'COVID PCR',
        'Influenza A RT-PCR Detection': 'Influenza A PCR',
        'Influenza B RT-PCR Detection': 'Influenza B PCR',
        'RSV RT-PCR Detection': 'RSV PCR',
    };

    // 血液分組的唯一來源：formatTrend 依這張表產生段落，
    // 「有沒有被任何一組收走」也依這張表判斷，兩邊不會再各寫一份而走鐘。
    const BLOOD_GROUPS = [
        ['Hemogram', HEMOGRAM_MAIN, []],
        ['DC', HEMOGRAM_EXT, RARE_DIFF],
        ['Liver', LIVER, []],
        ['Renal', RENAL, []],
        ['Electrolytes', ELECTROLYTES, []],
        ['Cardiac', CARDIAC, []],
        ['Coagulation', COAG, []],
        ['Lipid', LIPID, []],
        ['Tumor marker', TUMOR_MARKER, []],
        ['Thyroid', THYROID, []],
        ['Adrenal', ADRENAL, []],
        ['Serology', SEROLOGY, []],
    ];

    const ATTACH = { WBC: 'Seg', Hb: 'MCV', CRE: 'eGFR' };
    const ATTACHED = new Set(['Seg', 'MCV', 'eGFR']);

    const HEMO_EXT_RANGE = {
        'Eos.': [0, 8], 'Baso.': [0, 2], 'Band': [0, 5],
        'Lym.': [20, 45], 'Mono.': [2, 10],
    };

    const URINE_ALWAYS_SHOW = ['RBC', 'WBC', 'Bac', 'U-Cre', 'U-UN', 'U-Na'];

    // CSF：顯示順序（未列到的項目接在後面）
    const CSF_ORDER = ['WBC', 'L/N', 'RBC', 'TP', 'Glucose', 'Lactate', 'LDH', 'ADA'];
    const CSF_NAME_MAP = {
        'WBC': 'WBC', 'RBC': 'RBC', 'L/N': 'L/N',
        'TP(CSF)': 'TP', 'Glucose(CSF)': 'Glucose',
        'Lactate(CSF)': 'Lactate', 'LDH(CSF)': 'LDH', 'ADA(CSF)': 'ADA',
    };

    // 同一個檢驗在不同科室（HE / LH / WB / RL…）名稱不同，一律正規化成同一個顯示名，
    // 名稱直接用縮寫，表格才不會被撐寬。
    const NAME_MAP = {
        // CBC：HE 科室的短名 + LH 科室的中英混寫
        'HB': 'Hb', 'Hb': 'Hb', 'Hgb 血紅素': 'Hb',
        'PLT': 'Plt', 'Platelet 血小板': 'Plt',
        'WBC': 'WBC', 'W.B.C 白血球': 'WBC',
        'MCV': 'MCV', 'MCV平均血球體積': 'MCV',
        'R.B.C 紅血球': 'RBC', 'Hct 血球比容積': 'HCT',
        'MCH平均血球血紅素': 'MCH', 'MCHC平均血色素比容積': 'MCHC',
        // DC：HE 用縮寫、LH 用全名
        'Seg': 'Seg', 'Neutrophil': 'Seg',
        'Eos.': 'Eos.', 'Eosinophil': 'Eos.',
        'Baso.': 'Baso.', 'Basophil': 'Baso.',
        'Band': 'Band', 'Band neutrophil': 'Band',
        'Lym.': 'Lym.', 'Lymphocyte': 'Lym.',
        'Mono': 'Mono.', 'Mono.': 'Mono.', 'Monocyte': 'Mono.',
        'Promyl.': 'Promyl.', 'Promyelocyte': 'Promyl.',
        'Myelo.': 'Myelo.', 'Myelocyte': 'Myelo.',
        'Meta': 'Meta', 'Metamyelocyte': 'Meta',
        'Aty.Lym.': 'Aty.Lym.', 'Aty.Lymphocyte': 'Aty.Lym.',
        'PlasmaCell': 'PlasmaCell', 'Plasma Cell': 'PlasmaCell',
        'Normobl.': 'Normobl.', 'Normoblast': 'Normobl.',
        // 生化
        'Alb': 'Alb', 'ALB': 'Alb', 'Albumin': 'Alb',
        'T-BIL': 'T-Bil', 'D-BIL': 'D-Bil',
        'AST': 'AST', 'ALT': 'ALT', 'ALP': 'ALP',
        'UN': 'BUN', 'BUN': 'BUN', 'CRE': 'CRE', 'UA': 'UA',
        // LU 科室（新竹）用英文全名，非中文問題，需列舉
        'Creatinine': 'CRE', 'Uric Acid': 'UA', 'RDW-CV': 'RDW', 'RDW': 'RDW',
        'Na': 'Na', 'K': 'K', 'Mg': 'Mg', 'Ca': 'Ca', 'P': 'P', 'Cl': 'Cl',
        'CRP': 'CRP', 'hsCRP': 'CRP',
        'Procalcitonin': 'PCT',
        'LacticAcid': 'LA', 'Lactate': 'LA',
        'pH': 'pH', 'pCO2': 'PCO2', 'pO2': 'PO2',
        'HCO3-': 'HCO3', 'Base Excess': 'BE',
        'HbA1c': 'HbA1c', 'HbA1c糖化血色素': 'HbA1c',
        'GLU AC': 'Glucose', 'Glucose': 'Glucose', 'Sugar': 'Glucose',
        'NT-pro BNP': 'NT-proBNP', 'BNP': 'BNP',
        'PT': 'PT', 'PT INR': 'INR', 'PTT': 'PTT',
        'D-dimer': 'D-dimer', 'Fibrinogen': 'Fibrinogen',
        'FDP': 'FDP', 'F.D.P.': 'FDP', 'FDP(STAT)': 'FDP',
        // 腎上腺
        'Cortisol DL': 'Cortisol', 'Cortisol': 'Cortisol', 'ACTH': 'ACTH',
        'aPTT': 'aPTT',
        'Ammonia N': 'NH3', 'Ammonia': 'NH3',
        'CK': 'CK', 'CK-MB': 'CK-MB', 'Troponin-T': 'TnT', 'Troponin-I': 'TnI',
        'TP': 'TP', 'LDH': 'LDH', 'AMY': 'AMY', 'Amylase': 'AMY',
        'Lipase': 'Lip', 'GGT': 'GGT',
        'T-CHO': 'T-CHO', 'TG': 'TG', 'LDL-C': 'LDL-C', 'HDL-C': 'HDL-C',
        // 腫瘤標記
        'Chromogranin A': 'CgA', 'CEA': 'CEA', 'AFP': 'AFP', 'PSA': 'PSA',
        'CA19-9': 'CA19-9', 'CA-125': 'CA-125', 'CA15-3': 'CA15-3',
        // 甲狀腺
        'hsTSH': 'TSH', 'TSH': 'TSH', 'Free T4': 'Free T4', 'T4': 'T4', 'T3': 'T3',
        // 血清學（B/C 肝、HIV、梅毒）
        'HBsAg': 'HBsAg', 'Anti-HBs': 'Anti-HBs', 'Anti-HBc': 'Anti-HBc', 'Anti-HCV Ab': 'Anti-HCV',
        'Anti-HCV': 'Anti-HCV',
        'HIV Ag/Ab Combo -for screening test': 'HIV', 'HIV Ag/Ab Combo': 'HIV',
        'S.T.S.': 'VDRL',
    };

    const URINE_NAME_MAP = {
        'Protein(Dipstick)': 'Protein', 'Protein(C)': 'Protein',
        'Glu.(Dipstick)': 'Glucose', 'Glu.(C)': 'Glucose',
        'Ketone(Dipstick)': 'Ketone', 'Ketones(C)': 'Ketone',
        'O.B.(Dipstick)': 'OB', 'O.B.(C)': 'OB',
        'Urobil.(Dipstick)': 'Urobilinogen', 'Urobil.(C)': 'Urobilinogen',
        'Bil.(Dipstick)': 'Bil', 'Bil.(C)': 'Bil',   // 與 URINE_PLAIN_MAP 的 'Bilirubin':'Bil' 統一，
        // 否則同一個項目在總院顯示 Bilirubin、新竹顯示 Bil，兩院資料並存時會變成兩列
        'Nitrite(Dipstick)': 'Nitrite', 'Nitrite(C)': 'Nitrite',
        'WBC esterase (Dipstick)': 'Esterase', 'Leukocyte esterase': 'Esterase',
        'RBC (Sediment)': 'RBC', 'RBC(S)': 'RBC',
        'WBC (Sediment)': 'WBC', 'WBC(S)': 'WBC',
        'Epith. (Sediment)': 'Epi', 'EpithCell(S)': 'Epi',
        'Cast (Sediment)': 'Cast', 'Cast(S)': 'Cast',
        'Crystal (Sediment)': 'Crystal', 'Crystal(S)': 'Crystal',
        'Bacteria (Sediment)': 'Bac', 'Others (Sediment)': 'Others', 'Others(S)': 'Others',
        'Sp. Gr.(Dipstick)': 'Sp.Gr.', 'Sp. Gr.(C)': 'Sp.Gr.',
        'pH(Dipstick)': 'pH', 'pH(C)': 'pH',
        'Alb.(Dipstick)': 'Albumin', 'Albumin(Dipstick)': 'Albumin',
        'Creatinine(Dipstick)': 'Creatinine',
        'Alb./Cre.(Dipstick)': 'ACR', 'Albumin/Creatinine(Dipstick)': 'ACR',
        // LO 科室（新竹）用英文全名，非中文問題，需列舉
        'Epithelial cell': 'Epi', 'Albumin/CREA Ratio(Dipstick)': 'ACR',
    };

    // 註：尿液 dipstick 的白蛋白/肌酸酐/ACR 原本整組濾掉，2026-09-10 起保留——
    // 蛋白尿定量在腎功能追蹤是實用資訊。（新竹本來就因為名稱不同而濾不到，
    // 與其讓兩院輸出不一致，不如兩邊都顯示。）故此處不再有排除清單。

    // 舊式尿液鏡檢（M6 科室）：項目名沒有 (Dipstick)/(Sediment) 後綴，
    // 且 Protein / Glucose / Blood / Bacteria 這些名字和血液項目撞名，
    // 所以只在「檢體是尿液」時才套用這張表。
    const URINE_PLAIN_MAP = {
        'WBC/HPF': 'WBC', 'RBC/HPF': 'RBC', 'Epi Cell/HPF': 'Epi',
        'Bacteria': 'Bac', 'RBC(morphology)': 'RBC morph',
        'Urobilinogen': 'Urobilinogen', 'PH': 'pH', 'pH': 'pH',
        'Ketone': 'Ketone', 'Others': 'Others', 'Blood': 'OB',
        'Bilirubin': 'Bil', 'Crystals': 'Crystal', 'Crystal': 'Crystal',
        'Protein': 'Protein', 'Glucose': 'Glucose', 'Cast': 'Cast',
        'Nitrite': 'Nitrite', 'Sp. Gr.': 'Sp.Gr.',
    };

    // 尿液項目名同樣有分院的中英混寫（「Protein 蛋白質(Dipstick)」「R.B.C 紅血球」
    // 「Creatinine肌酸酐(Dipstick)」）。尿液走的是自己的對照表、不經過 normalizeName，
    // 所以這裡要各自建一份正規化索引，否則中文會原樣進表頭把欄寬撐爆。
    // 查表順序沿用原本的 URINE_NAME_MAP → CHEM → PLAIN。
    function buildKeyIndex(...maps) {
        const idx = {};
        for (const m of maps) {
            for (const [k, v] of Object.entries(m)) {
                const kk = nameKey(k);
                if (kk && !(kk in idx)) idx[kk] = v;
            }
        }
        return idx;
    }

    // 尿液生化（算 FeNa / FeUrea 用），跟血中同名，一樣只在尿液檢體套用
    const URINE_CHEM_MAP = {
        'CRE(U)': 'U-Cre', 'UN(U)': 'U-UN', 'Na(U)': 'U-Na',
        'K(U)': 'U-K', 'Cl(U)': 'U-Cl', 'Osm(U)': 'U-Osm',
        'TP(U)': 'U-TP', 'Alb(U)': 'U-Alb',
    };

    function normalizeUrineName(rawName, cleanName) {
        return URINE_NAME_MAP[rawName] || URINE_CHEM_MAP[rawName]
            || URINE_PLAIN_MAP[rawName] || URINE_PLAIN_MAP[cleanName]
            || URINE_MAP_BY_KEY[nameKey(rawName)]
            // 沒登錄過的項目就用原名，不要丟掉（不然會不知道漏了什麼），但中文要先砍掉
            || stripCJK(cleanName) || cleanName;
    }

    const STOOL_NAME_MAP = {
        'Stool WBC': 'WBC', 'Stool RBC': 'RBC', 'Occult Blood': 'OB',
        'Occult blood': 'OB',
    };

    // 腹水 / 胸水 / 其他體液
    const FLUID_NAME_MAP = {
        'Total nucleated cells': 'TNC', 'RBC count': 'RBC',
        'Sediment-Neu': 'Neu%', 'Sediment-Lym': 'Lym%',
        'Sediment-Mesothelial cell & Histiocyte': 'Meso%',
        'Sediment-Eosin': 'Eos%', 'Sediment-Note': '__SKIP__',
        'ALB': 'Alb', 'Alb': 'Alb', 'TP': 'TP', 'Glucose': 'Glucose',
        'LDH': 'LDH', 'AMY': 'AMY', 'Amylase': 'AMY',
        'Specimen Adequacy': 'Adequacy',
    };

    // ── 名稱正規化索引：所有對照表集中在這裡建，確保在任何 map 定義之後 ──
    // 每一種檢體都有自己的對照表，但**中英混寫是全院區共通的問題**，
    // 所以每張表都要有正規化索引 + 去中文 fallback，不能只修其中一條路徑。
    const NAME_MAP_BY_KEY  = buildKeyIndex(NAME_MAP);
    const URINE_MAP_BY_KEY = buildKeyIndex(URINE_NAME_MAP, URINE_CHEM_MAP, URINE_PLAIN_MAP);
    const GAS_MAP_BY_KEY   = buildKeyIndex(GAS_NAME_MAP);
    const CSF_MAP_BY_KEY   = buildKeyIndex(CSF_NAME_MAP);
    const STOOL_MAP_BY_KEY = buildKeyIndex(STOOL_NAME_MAP);
    const FLUID_MAP_BY_KEY = buildKeyIndex(FLUID_NAME_MAP);

    // 通用解析：直接比對 → 去括號比對 → 正規化鍵 → 去中文的原名（保底，不丟資料）
    function lookupName(rawName, cleanName, direct, byKey) {
        return direct[rawName] || direct[cleanName]
            || byKey[nameKey(rawName)]
            || stripCJK(cleanName) || cleanName;
    }

    // 文字結果的縮寫（不只項目名，值也要縮）
    const VALUE_ABBR = [
        [/^Negative$/i, 'Neg'],
        [/^Positive$/i, 'Pos'],
        [/^Non-Reactive$/i, 'NR'],
        [/^Reactive$/i, 'R'],
        [/^Not Detected$/i, 'Neg'],
        [/^Not found$/i, 'Neg'],
        [/^Satisfactory for evaluation$/i, 'Satisfactory'],
        [/^Negative for malignant cells$/i, 'Neg for malignancy'],
        [/^Suspicious for malignant cells$/i, 'Suspicious'],
        [/^Positive for malignant cells$/i, 'Malignant cells (+)'],
        [/^Normal$/i, 'Nl'],
        [/Yeast-like organism/i, 'Yeast'],
        [/Gram pos\. coccus/i, 'GPC'],
        [/Gram neg\. bacill(i|us)/i, 'GNB'],
        [/Gram pos\. bacill(i|us)/i, 'GPB'],
        [/Gram neg\. coccus/i, 'GNC'],
        [/Renal tubular epithelium/i, 'RTE'],
        [/Squamous epithelial cells?/i, 'Squam. epi'],
    ];

    function abbrValue(val) {
        if (!val) return val;
        let v = val;
        for (const [re, short] of VALUE_ABBR) {
            if (re.test(v)) v = v.replace(re, short);
        }
        return v;
    }

    // 檢體種類：決定這張表的每一列要走哪一組規則。
    // 舊版只看項目名，所以尿液的 PH 會被當成血氧分析的 pH、尿液 CRE(U) 會蓋掉血中 CRE。
    function specimenClass(headerText) {
        // 表頭的分隔可能是 &nbsp; 或連續空白，先壓成單一空格再比對，
        // 不然 /Venous Blood/ 這種字面空格會比不到
        const h = (headerText || '').replace(/\s+/g, ' ');
        if (/Arterial\s+Blood/i.test(h)) return 'agas';
        if (/Venous\s+Blood|Capillary\s+Blood/i.test(h)) return 'vgas';
        if (/C\.\s*S\.\s*F\.|\bCSF\b/i.test(h)) return 'csf';
        if (/URINE/i.test(h)) return 'urine';
        if (/STOOL|FECES/i.test(h)) return 'stool';
        if (/ASCITES|PLEURAL|PERICARDIAL|PERITONEAL|SYNOVIAL|EFFUSION|BILE|PUS|DRAINAGE/i.test(h)) return 'fluid';
        return 'blood';
    }

    // 體液的分組標題直接用檢體名（ASCITES → Ascites）
    function fluidGroupName(headerText) {
        const m = (headerText || '').replace(/\s+/g, ' ')
            .match(/(ASCITES|PLEURAL EFFUSION|PLEURAL|PERICARDIAL|PERITONEAL|SYNOVIAL|BILE|PUS|DRAINAGE)/i);
        if (!m) return 'Body fluid';
        const raw = m[1].toLowerCase();
        return raw.charAt(0).toUpperCase() + raw.slice(1);
    }

    const SKIP_KEYWORDS = [
        '檢驗項目', '計算', '採檢', '登入', '最後', '本尿',
        'High >', 'Low <', 'Average', '七日',
        'BLOOD', 'Peripheral', 'URINE', 'OTHER',
        'Venous', 'Catheter', 'Random', 'RANDOM',
        'Special Instructions',
        'RH', 'ABO Typing', 'antibody screen',
        'Reference Comment',
    ];

    // 「整列名稱剛好等於」才濾掉的項目。SKIP_KEYWORDS 是子字串比對，
    // 像 'Others' 這種通用字放進去會誤殺任何含該字的項目名，故獨立一組精確比對。
    //   Others / Auto DC：新竹 LU 科室 CBC 的末列，只是註記「這份 DC 由儀器自動判讀」，
    //   不是檢驗值，會多佔一個欄位。
    const SKIP_EXACT = new Set(['Others']);

    function shouldSkipRow(rawName) {
        const n = String(rawName || '').trim();
        if (!n) return true;
        if (SKIP_EXACT.has(n)) return true;
        return SKIP_KEYWORDS.some((kw) => n.indexOf(kw) > -1);
    }

    const GENUS_ABBR = [
        'Enterococcus', 'Staphylococcus', 'Streptococcus', 'Klebsiella',
        'Pseudomonas', 'Escherichia', 'Acinetobacter', 'Stenotrophomonas',
        'Bacteroides', 'Eggerthella', 'Eubacterium', 'Clostridioides',
        'Candida', 'Serratia', 'Proteus', 'Citrobacter', 'Morganella',
    ];

    const COMPLEX_ABBR = { 'Enterobacter cloacae complex': 'ECC' };

    function abbrGenus(text) {
        for (const [full, abbr] of Object.entries(COMPLEX_ABBR)) {
            if (text.indexOf(full) > -1) text = text.split(full).join(abbr);
        }
        for (const g of GENUS_ABBR) {
            if (text.indexOf(g) > -1) text = text.split(g).join(g.charAt(0) + '.');
        }
        return text;
    }

    // ====== 工具函式 ======

    function normalizeName(raw) {
        // WB 科室寫成 eGFR(MDRD)（沒空格），舊版只比對有空格的字串，
        // 結果 MDRD 值先卡位、CKD-EPI 就被丟掉了
        if (/eGFR\s*\(MDRD\)/i.test(raw)) return '__SKIP__';
        if (/eGFR\s*\(CKD-EPI\)/i.test(raw)) return 'eGFR';
        const clean = raw.replace(/\(.*?\)/g, '').trim();
        if (NAME_MAP[raw]) return NAME_MAP[raw];
        if (NAME_MAP[clean]) return NAME_MAP[clean];
        const byKey = NAME_MAP_BY_KEY[nameKey(raw)];
        if (byKey) return byKey;
        // 表裡沒有對應時，至少要把中文拿掉再顯示，別讓中英混寫撐爆欄寬
        return stripCJK(clean) || clean;
    }

    function parseGreenItemName(raw) {
        return raw.replace(/\(.*?\)/g, '').trim();
    }

    function cleanGreenValue(val) {
        // 值裡面的換行/連續空白（例如 Ca 1.54 跟 (危) 分屬不同節點）壓成單一空格，
        // 不然整欄會被撐開
        return val.replace(/\(Manual\s*checked\)/i, '').replace(/\(Manual\)/i, '')
            .replace(/\s+/g, ' ').trim();
    }

    function isUrineAbnormal(val) {
        if (!val || val === '-') return false;
        if (val.startsWith('≦') || val.startsWith('≤')) return false;
        if (/^(normal|negative|neg|nil|none|0)$/i.test(val.trim())) return false;
        if (val.toLowerCase().startsWith('normal')) return false;
        if (/\([0-9]*\+*\)/.test(val.replace(/\s+/g, ''))) return true;   // (2+) / ( +++ )
        if (/^[0-9]*\+$/.test(val)) return true;
        if (/^\++$/.test(val.replace(/[\s()]/g, ''))) return true;
        if (val.startsWith('≧') || val.startsWith('>=')) return true;
        if (/numerous|many|packed|gross/i.test(val)) return true;
        // 「Gr(3-5)」「Yeast(2+)」「Renal tubular epithelium(+)」等文字描述
        if (/[A-Za-z]/.test(val) && !/^(neg|nl|nr)$/i.test(val)) return true;
        return false;
    }

    // ( +++ ) → 3+；Protein 100 (2+) → 2+
    function displayUrineVal(val) {
        const compact = val.replace(/\s+/g, '');
        const pm = compact.match(/\(([0-9]+\+)\)/);
        if (pm) return pm[1];
        const plus = compact.match(/^\(?(\++)\)?$/);
        if (plus) return plus[1].length + '+';
        const tail = compact.match(/^\((\++)\)-(.+)$/);   // ( + )-Granular / ( +++ )-300 mg/dl
        if (tail) {
            const grade = tail[1].length + '+';
            // 後面只是把 + 號換算成數值（300 mg/dl），沒有額外資訊就不留
            return /^[0-9.]+(mg\/d[lL]|mg\/L|\/HPF)?$/.test(tail[2]) ? grade : grade + ' ' + tail[2];
        }
        return val.replace(/\s+/g, ' ').trim();
    }

    // 每個值的單位與參考範圍。判讀模式要靠它算正常/偏高/偏低，但趨勢與表格
    // 兩種呈現完全用不到——所以**不改 store 的值形狀**（仍是字串），而是掛一份
    // 平行的 meta，既有格式化程式碼一行都不必動。
    // 結構：STORE_META.get(store)[name][idx] = { unit, ref }
    const STORE_META = new WeakMap();
    function setStoreMeta(store, name, idx, meta) {
        if (!meta || (!meta.unit && !meta.ref)) return;
        let m = STORE_META.get(store);
        if (!m) { m = {}; STORE_META.set(store, m); }
        if (!m[name]) m[name] = [];
        m[name][idx] = meta;
    }
    function getStoreMeta(store, name, idx) {
        return STORE_META.get(store)?.[name]?.[idx] || null;
    }

    // 從一列的 td 取單位（cells[2]）與參考值（cells[3]）
    function rowMeta(cells) {
        return {
            unit: cells[2] ? (cells[2].textContent || '').replace(/\s+/g, ' ').trim() : '',
            ref: cells[3] ? (cells[3].textContent || '').replace(/\s+/g, ' ').trim() : '',
        };
    }

    function pushToStore(store, name, idx, val, meta) {
        if (!store[name]) store[name] = [];
        while (store[name].length <= idx) store[name].push('');
        const isFirst = !store[name][idx];
        if (isFirst) store[name][idx] = val;
        // **meta 不綁「誰先寫到值」**。同一個項目在同一天可能出現在多張表，
        // 其中有些是精簡欄位（沒有單位/參考值欄）。若精簡的那張先寫到值，
        // 舊版會連帶跳過 meta，之後欄位完整的表因為值已存在而整筆不寫，
        // 參考值就永遠補不上——判讀整個失效的真正原因。
        // 改為：只要目前還沒有 meta，任何一次帶著 meta 的寫入都補上去。
        if (meta && (meta.unit || meta.ref)) {
            if (!getStoreMeta(store, name, idx)) setStoreMeta(store, name, idx, meta);
        }
    }

    function padData(dataMap, len) {
        for (const nm of Object.keys(dataMap)) {
            while (dataMap[nm].length < len) dataMap[nm].push('');
        }
    }

    // 列的鍵是「MM/DD HH:MM」：同一天抽兩次以上時才分得開，
    // 只有日期的舊格式（沒有時間）也吃得下
    function dayPart(key) {
        return String(key || '').split(' ')[0];
    }
    function timeValue(key) {
        const m = String(key || '').match(/(\d{1,2}):(\d{2})/);
        return m ? Number(m[1]) * 60 + Number(m[2]) : -1;
    }
    function dateKeyOrder(key) {
        const [mo, dd] = dayPart(key).split('/').map(Number);
        return [mo || 0, dd || 0, timeValue(key)];
    }

    function sortByDate(dArr, dataMap) {
        if (dArr.length <= 1) return;
        const order = dArr.map((d, i) => i);
        order.sort((a, b) => {
            const ka = dateKeyOrder(dArr[a]);
            const kb = dateKeyOrder(dArr[b]);
            for (let i = 0; i < ka.length; i++) {
                if (ka[i] !== kb[i]) return ka[i] - kb[i];
            }
            return 0;
        });
        const sortedDates = order.map(i => dArr[i]);
        for (let i = 0; i < sortedDates.length; i++) dArr[i] = sortedDates[i];
        // 參考值（STORE_META）是照欄位索引存的，要跟著值一起搬。
        // 沒搬的話，只有部分日期有抽的項目（ALP、GGT、ALT…）參考值會留在舊位置，
        // 高低判讀拿不到參考值、↑↓ 不標（2026-12-09 22-01 實測）
        const meta = STORE_META.get(dataMap);
        for (const nm of Object.keys(dataMap)) {
            const old = dataMap[nm].slice();
            for (let i = 0; i < order.length; i++) dataMap[nm][i] = old[order[i]] || '';
            if (meta && meta[nm]) {
                const oldM = meta[nm].slice();
                meta[nm] = order.map((o) => oldM[o]);
            }
        }
    }

    function specimenLabel(headerText) {
        if (/BLOOD/i.test(headerText)) {
            const srcM = headerText.match(/BLOOD\s+(\S+)\s+採檢/);
            return 'B/C (' + (srcM ? srcM[1].toLowerCase() : 'blood') + ')';
        }
        if (/URINE/i.test(headerText)) {
            const srcM = headerText.match(/URINE\s+(.*?)\s+採檢/);
            let src = 'urine';
            if (srcM) {
                const s = srcM[1].toLowerCase();
                if (s.indexOf('void') > -1) src = 'void';
                else if (s.indexOf('cath') > -1) src = 'cath';
                else src = s;
            }
            return 'U/C (' + src + ')';
        }
        if (/SPUTUM/i.test(headerText)) return 'Spu/C';
        const specM = headerText.match(/No:\S+\s+(.*?)\s*採檢/);
        let specDesc = '';
        if (specM) {
            const raw = specM[1].trim();
            if (/[一-鿿]/.test(raw)) {
                specDesc = raw.replace(/^[A-Z()\s\/]+/, '').trim() || raw;
            } else {
                const words = raw.split(/\s+/).filter(w => /^[A-Z]+$/.test(w));
                const last = words.length ? words[words.length - 1] : raw.split(/\s+/)[0];
                specDesc = last.charAt(0).toUpperCase() + last.slice(1).toLowerCase();
            }
        }
        return specDesc ? specDesc + '/C' : 'Other/C';
    }

    function cultureKeysMatch(rawName) {
        const lower = rawName.toLowerCase();
        return CULTURE_KEYS.some(ck => lower.indexOf(ck.toLowerCase()) > -1);
    }

    // ====== 清單版 DOM 讀取 ======

    function getReportDocument() {
        const frame = document.getElementById('Reportifrm');
        if (!frame) return document;

        try {
            const reportDoc = frame.contentDocument;
            if (!reportDoc || reportDoc.readyState !== 'complete' || reportDoc.URL === 'about:blank' || !reportDoc.body) {
                return null;
            }
            return reportDoc;
        } catch (e) {
            return null;
        }
    }

    function readListView(reportDoc, view) {
        const tables = reportDoc.querySelectorAll('table.DetailedSheet');
        if (!tables.length) return null;

        const dates = [];
        const trendData = {};
        const urineData = {};
        const urineDates = [];
        const aGasData = {};
        const aGasDates = [];
        const vGasData = {};
        const vGasDates = [];
        const csfData = {};
        const csfDates = [];
        const stoolData = {};
        const stoolDates = [];
        const fluidGroups = {};
        const cultureItems = [];
        const structuredCultures = [];
        let collectDate = '';   // MM/DD HH:MM，同日多次抽血要分得開
        let collectDay = '';    // MM/DD，培養報告用
        let headerText = '';

        const AGAS_SKIP = ['Hct'];

        tables.forEach(table => {
            let prev = table.previousElementSibling;
            while (prev && prev.tagName !== 'TABLE') {
                const txt = prev.textContent || '';
                const dm = txt.match(/採檢:(\d{4})\/(\d{2})\/(\d{2})(?:\s+(\d{1,2}):(\d{2}))?/);
                if (dm) {
                    collectDay = dm[2] + '/' + dm[3];
                    collectDate = collectDay + (dm[4] ? ' ' + ('0' + dm[4]).slice(-2) + ':' + dm[5] : '');
                    headerText = txt;
                    break;
                }
                prev = prev.previousElementSibling;
            }

            const sClass = specimenClass(headerText);

            if (sClass === 'agas') {
                if (!aGasDates.includes(collectDate)) aGasDates.push(collectDate);
                const gDateIdx = aGasDates.indexOf(collectDate);

                const rows = table.querySelectorAll('tr');
                rows.forEach(row => {
                    const cells = row.querySelectorAll('td');
                    if (cells.length < 2) return;
                    const rawName = (cells[0].textContent || '').trim();
                    const rawVal = (cells[1].textContent || '').trim();
                    if (!rawName || !rawVal) return;
                    if (shouldSkipRow(rawName)) return;
                    const cleanName = parseGreenItemName(rawName);
                    if (AGAS_SKIP.includes(cleanName) || IGNORE.includes(cleanName)) return;
                    const gasName = lookupName(rawName, cleanName, GAS_NAME_MAP, GAS_MAP_BY_KEY);
                    pushToStore(aGasData, gasName, gDateIdx, cleanGreenValue(rawVal), rowMeta(cells));
                });
                return;
            }

            if (collectDate && !dates.includes(collectDate)) dates.push(collectDate);
            const dateIdx = dates.indexOf(collectDate);

            const rows = table.querySelectorAll('tr');
            rows.forEach(row => {
                const cells = row.querySelectorAll('td');
                if (cells.length < 2) return;

                const rawName = (cells[0].textContent || '').trim();
                const rawVal = (cells[1].textContent || '').trim();

                if (!rawName || !rawVal) return;
                if (/^\d{2}:\d{2}/.test(rawName)) return;
                if (shouldSkipRow(rawName)) return;

                const cleanName = parseGreenItemName(rawName);

                // CSF 檢體：獨立分組，不套用 IGNORE / 血液項目對應
                if (sClass === 'csf' && !cultureKeysMatch(rawName)) {
                    const csfName = lookupName(rawName, cleanName, CSF_NAME_MAP, CSF_MAP_BY_KEY);
                    if (!csfName) return;
                    if (!csfDates.includes(collectDate)) csfDates.push(collectDate);
                    pushToStore(csfData, csfName, csfDates.indexOf(collectDate), cleanGreenValue(rawVal), rowMeta(cells));
                    return;
                }

                const val = cleanGreenValue(rawVal);

                if (cultureKeysMatch(rawName)) {
                    if (/Epithelial cell|PMN/i.test(val)) return;
                    if (/No bacteria visible/i.test(val)) return;
                    // 結果和參考值一樣（例：No Salmonella & Shigella）也算陰性
                    const refCell = cells[3] ? (cells[3].textContent || '').trim() : '';
                    const flat = (s) => s.replace(/\s+/g, '').toLowerCase();
                    const isNeg = /no growth|no aerobic\s+pathogen|no anaerobic\s+pathogen|^Undetectable$|^Negative$|^No Fungus$/i.test(val)
                        || /^No\s/i.test(val)
                        || (!!refCell && flat(val) === flat(refCell));
                    const remark = cells[4] ? (cells[4].textContent || '').trim() : '';
                    let cResult = isNeg ? '-' : abbrValue(val.replace(/Multiple colonial morphotypes present[;,]\s*/i, ''));
                    if (!isNeg && remark) {
                        const rMap = {
                            'Carbapenem-resistant': 'CR', 'ESBL': 'ESBL',
                            'MRSA': 'MRSA', 'VRE': 'VRE', 'MDR': 'MDR',
                        };
                        for (const [pattern, abbr] of Object.entries(rMap)) {
                            if (remark.indexOf(pattern) > -1) { cResult += ' (' + abbr + ')'; break; }
                        }
                    }
                    let specialMatched = false;
                    for (const [key, label] of Object.entries(SPECIAL_CULTURE_MAP)) {
                        if (rawName.toLowerCase().indexOf(key.toLowerCase()) > -1) {
                            structuredCultures.push({ date: collectDay, label: label, result: cResult });
                            specialMatched = true;
                            break;
                        }
                    }
                    if (specialMatched) {
                        // handled above
                    } else if (/screening/i.test(rawName)) {
                        const scrType = rawName.match(/^(\S+)\s+screening/i);
                        const scrName = scrType ? scrType[1].toUpperCase() : rawName;
                        const scrRef = cells[3] ? (cells[3].textContent || '').trim() : '';
                        const scrNeg = (scrRef && val.toLowerCase() === scrRef.toLowerCase()) || /^No\s/i.test(val);
                        const specM2 = headerText.match(/No:\S+\s+(.*?)\s*採檢/);
                        let scrLabel = 'Swab';
                        if (specM2) {
                            const raw2 = specM2[1].trim();
                            const words2 = raw2.split(/\s+/).filter(w => /^[A-Z]+$/.test(w));
                            if (words2.length) scrLabel = words2[words2.length - 1].charAt(0).toUpperCase() + words2[words2.length - 1].slice(1).toLowerCase();
                        }
                        structuredCultures.push({ date: collectDay, label: scrLabel, result: scrName + ' (' + (scrNeg ? '-' : '+') + ')' });
                    } else if (/ID\+DS|ID C\.|ID Campy\.|^Anaerobic|^Gram's|^Blood Culture/i.test(rawName)) {
                        structuredCultures.push({ date: collectDay, label: specimenLabel(headerText), result: cResult });
                    } else {
                        cultureItems.push((collectDay ? '[' + collectDay + '] ' : '') + rawName + ': ' + val);
                    }
                    return;
                }

                const pcrName = PCR_MAP[rawName];
                if (pcrName) {
                    const pcrResult = (val === 'Not Detected' || val === 'Negative') ? '-' : '+';
                    cultureItems.push((collectDay ? '[' + collectDay + '] ' : '') + pcrName + ' ' + pcrResult);
                    return;
                }

                // 以下依「檢體種類」分流。舊版只看項目名，所以尿液的 PH 會被當成
                // 靜脈血氣的 pH、CRE(U)/UN(U) 會蓋掉血中 CRE/BUN。
                if (sClass === 'vgas') {
                    if (AGAS_SKIP.includes(cleanName)) return;
                    const gasName = lookupName(rawName, cleanName, GAS_NAME_MAP, GAS_MAP_BY_KEY);
                    if (!vGasDates.includes(collectDate)) vGasDates.push(collectDate);
                    pushToStore(vGasData, gasName, vGasDates.indexOf(collectDate), val, rowMeta(cells));
                    return;
                }

                if (sClass === 'urine') {
                    // 沒登錄過的項目就用原名，不要丟掉（不然會不知道漏了什麼）
                    const uName = normalizeUrineName(rawName, cleanName);
                    if (!uName) return;
                    if (!urineDates.includes(collectDate)) urineDates.push(collectDate);
                    pushToStore(urineData, uName, urineDates.indexOf(collectDate), abbrValue(val), rowMeta(cells));
                    return;
                }

                if (sClass === 'stool') {
                    const sName = lookupName(rawName, cleanName, STOOL_NAME_MAP, STOOL_MAP_BY_KEY);
                    if (!sName) return;
                    if (!stoolDates.includes(collectDate)) stoolDates.push(collectDate);
                    pushToStore(stoolData, sName, stoolDates.indexOf(collectDate), abbrValue(val), rowMeta(cells));
                    return;
                }

                if (sClass === 'fluid') {
                    const fName = FLUID_NAME_MAP[rawName] || FLUID_NAME_MAP[cleanName]
                        || FLUID_MAP_BY_KEY[nameKey(rawName)]
                        || (/Cytology/i.test(rawName) ? 'Cytology'
                            : (stripCJK(cleanName) || cleanName));
                    if (!fName || fName === '__SKIP__') return;
                    if (fName === 'Adequacy' && /satisfactory/i.test(val)) return;
                    if (/^N\/A$/i.test(val)) return;
                    const gName = fluidGroupName(headerText);
                    if (!fluidGroups[gName]) fluidGroups[gName] = { dates: [], data: {} };
                    const g = fluidGroups[gName];
                    if (!g.dates.includes(collectDate)) g.dates.push(collectDate);
                    pushToStore(g.data, fName, g.dates.indexOf(collectDate), abbrValue(val), rowMeta(cells));
                    return;
                }

                // 血液檢體。表頭寫法各院區不一致，萬一 Venous Blood 沒被認出來，
                // 就用項目名兜底當成靜脈血氣（尿液/糞便/體液前面已經分流掉，
                // 不會再發生尿液 PH 蓋掉血氣 pH 的事）；動脈血的表頭才會寫 Arterial。
                if (GAS_ITEM_NAMES.includes(rawName) || GAS_ITEM_NAMES.includes(cleanName)) {
                    const gasName = lookupName(rawName, cleanName, GAS_NAME_MAP, GAS_MAP_BY_KEY);
                    if (!vGasDates.includes(collectDate)) vGasDates.push(collectDate);
                    pushToStore(vGasData, gasName, vGasDates.indexOf(collectDate), val, rowMeta(cells));
                    return;
                }

                if (IGNORE.includes(cleanName)) return;
                const nm = normalizeName(rawName);
                if (nm === '__SKIP__' || IGNORE.includes(nm)) return;
                if (/^N\/A$/i.test(val)) return;

                const isG2 = RARE_DIFF.includes(nm);
                if (isG2 && (parseFloat(val) === 0 || !val)) return;

                pushToStore(trendData, nm, dateIdx, abbrValue(val), rowMeta(cells));
            });
        });

        if (!dates.length && !aGasDates.length && !vGasDates.length && !cultureItems.length && !structuredCultures.length) return null;

        // Lactate 是生化機驗的（跟血氣不同單），但臨床上要跟酸鹼一起看，
        // 所以把血液欄位裡的 LA 併進氣體分析那張表（有動脈血就掛動脈）。
        // 血氣機自己驗的 LA 留在該張氣體分析表（動脈就在動脈）；
        // 另外送檢驗科的 LacticAcid 一律掛到 VBG 欄位。
        // 同一天已有靜脈血氣、採檢時間又相近（90 分鐘內）就併到同一列，不另開一列。
        if (trendData.LA) {
            trendData.LA.forEach((v, i) => {
                if (!v) return;
                const dt = dates[i];
                let best = null;
                let bestGap = Infinity;
                vGasDates.forEach((k, ki) => {
                    if (dayPart(k) !== dayPart(dt)) return;
                    if (vGasData.LA && vGasData.LA[ki]) return;   // 該列已經有 LA 了
                    const ta = timeValue(k);
                    const tb = timeValue(dt);
                    const gap = (ta < 0 || tb < 0) ? 0 : Math.abs(ta - tb);
                    if (gap <= 90 && gap < bestGap) { best = k; bestGap = gap; }
                });
                if (!best) { best = dt; vGasDates.push(best); }
                // 值是從 trendData 搬過來的，meta 也要跟著搬，否則判讀模式會看不到 LA 的參考值
                pushToStore(vGasData, 'LA', vGasDates.indexOf(best), v, getStoreMeta(trendData, 'LA', i));
            });
            delete trendData.LA;
        }

        padData(trendData, dates.length);
        padData(urineData, urineDates.length);
        padData(csfData, csfDates.length);
        padData(stoolData, stoolDates.length);
        padData(aGasData, aGasDates.length);
        padData(vGasData, vGasDates.length);
        for (const g of Object.values(fluidGroups)) padData(g.data, g.dates.length);

        sortByDate(dates, trendData);
        sortByDate(aGasDates, aGasData);
        sortByDate(vGasDates, vGasData);
        sortByDate(urineDates, urineData);
        sortByDate(csfDates, csfData);
        sortByDate(stoolDates, stoolData);
        for (const g of Object.values(fluidGroups)) sortByDate(g.dates, g.data);

        const specialGroups = {};
        if (Object.keys(aGasData).length) {
            specialGroups['A gas'] = { dates: aGasDates, data: aGasData };
        }
        if (Object.keys(vGasData).length) {
            specialGroups['V gas'] = { dates: vGasDates, data: vGasData };
        }
        if (Object.keys(urineData).length) {
            specialGroups.Urine = { dates: urineDates, data: urineData };
        }
        if (Object.keys(stoolData).length) {
            specialGroups.Stool = { dates: stoolDates, data: stoolData };
        }
        for (const [gName, g] of Object.entries(fluidGroups)) {
            if (Object.keys(g.data).length) specialGroups[gName] = g;
        }
        if (Object.keys(csfData).length) {
            specialGroups.CSF = { dates: csfDates, data: csfData };
        }

        const cGroups = [];
        const cGroupMap = {};
        for (const c of structuredCultures) {
            const key = c.date + '||' + c.label;
            if (!cGroupMap[key]) {
                cGroupMap[key] = { date: c.date, label: c.label, results: [] };
                cGroups.push(cGroupMap[key]);
            }
            cGroupMap[key].results.push(c.result);
        }
        const cByDate = {};
        const cDateOrder = [];
        cGroups.sort((a, b) => {
            const [am, ad] = a.date.split('/').map(Number);
            const [bm, bd] = b.date.split('/').map(Number);
            return am !== bm ? am - bm : ad - bd;
        });
        for (const g of cGroups) {
            if (!cByDate[g.date]) { cByDate[g.date] = []; cDateOrder.push(g.date); }
            const allNeg = g.results.every(r => r === '-');
            const display = allNeg ? '-' : abbrGenus(g.results.filter(r => r !== '-').join('; '));
            cByDate[g.date].push(g.label + ': ' + display);
        }
        for (const dt of cDateOrder) {
            cultureItems.push('[' + dt + '] ' + cByDate[dt].join('\n[' + dt + '] '));
        }

        if (view === VIEW_INTERPRET) {
            const gasKind = Object.keys(aGasData).length ? 'agas' : 'vgas';
            const gasData = Object.keys(aGasData).length ? aGasData : vGasData;
            const gasDates = Object.keys(aGasData).length ? aGasDates : vGasDates;
            return buildInterpretView(dates, trendData, urineData, urineDates, gasData, gasDates, gasKind);
        }

        let result = formatTrend(dates, trendData, Object.keys(specialGroups).length ? specialGroups : null, view);
        if (cultureItems.length) {
            const sectionSep = getOutputPref() === OUTPUT_SPACIOUS ? '\n\n' : '\n';
            result = (result || '') + (result ? sectionSep : '') + '#. Culture:\n' + cultureItems.join('\n');
        }
        return result;
    }

    // ====== 綠單版 DOM 讀取 ======

    const GREEN_SECTION_MAP = {
        'Complete Blood Cell Count': 'CBC',
        'Blood Biochemistry': 'Biochemistry',
        'General BioChemistry': 'Biochemistry',
        'Coagulation Profile': 'Coagulation',
        'Blood Gas': 'Gas',
        'Urine examination': 'Urine',
        'Stool examination': 'Stool',
        'Punctate examination': 'Punctate',
    };

    function readGreenSheetView(reportDoc, view) {
        const fieldsets = reportDoc.querySelectorAll('fieldset');
        if (!fieldsets.length) return null;

        const dates = [];
        const data = {};
        const specialGroups = {};
        const groupOrder = [];
        let datesCollected = false;

        fieldsets.forEach(fs => {
            const legend = fs.querySelector('legend');
            if (!legend) return;
            const legendText = legend.textContent.trim();

            let sectionType = null;
            let specialName = null;
            for (const [keyword, type] of Object.entries(GREEN_SECTION_MAP)) {
                if (legendText.indexOf(keyword) > -1) {
                    sectionType = type;
                    if (['Urine', 'Stool'].includes(type)) {
                        specialName = type;
                    } else if (type === 'Punctate') {
                        const pm = legendText.match(/Punctate examination\s+(.*)/);
                        specialName = pm ? pm[1].trim() : 'Punctate';
                        if (/C\.\s*S\.\s*F\.|\bCSF\b/i.test(specialName)) specialName = 'CSF';
                    }
                    break;
                }
            }
            if (!sectionType) sectionType = 'Other';

            const tables = fs.querySelectorAll('table');
            tables.forEach(table => {
                const rows = table.querySelectorAll('tr');
                if (rows.length < 2) return;

                const headerCells = rows[0].querySelectorAll('td, th');
                if (headerCells.length < 2) return;

                const sectionDates = [];
                for (let j = 1; j < headerCells.length; j++) {
                    const txt = headerCells[j].textContent.trim();
                    const dm = txt.match(/\d{4}\/(\d{2})\/(\d{2})/);
                    sectionDates.push(dm ? dm[1] + '/' + dm[2] : '');
                }

                const isSpecial = specialName !== null;
                if (isSpecial) {
                    if (!specialGroups[specialName]) {
                        specialGroups[specialName] = { dates: sectionDates, data: {} };
                        groupOrder.push(specialName);
                    }
                } else if (!datesCollected) {
                    for (const d of sectionDates) dates.push(d);
                    datesCollected = true;
                }

                const targetData = isSpecial ? specialGroups[specialName].data : data;
                const targetDates = isSpecial ? specialGroups[specialName].dates : dates;

                for (let i = 1; i < rows.length; i++) {
                    const cells = rows[i].querySelectorAll('td, th');
                    if (cells.length < 2) continue;

                    const rawName = (cells[0].textContent || '').trim();
                    if (!rawName) continue;

                    if (/^\d{2}:\d{2}/.test(rawName)) continue;
                    if (shouldSkipRow(rawName)) continue;

                    const cleanName = parseGreenItemName(rawName);
                    if (IGNORE.includes(cleanName)) continue;

                    if (isSpecial && specialName === 'Urine') {
                        const uName = URINE_NAME_MAP[rawName] || URINE_NAME_MAP[cleanName]
                            || URINE_MAP_BY_KEY[nameKey(rawName)] || null;
                        if (!uName) continue;
                        const vals = [];
                        for (let j = 1; j < cells.length && j <= targetDates.length; j++) {
                            vals.push(cleanGreenValue(cells[j].textContent.trim()));
                        }
                        while (vals.length < targetDates.length) vals.push('');
                        if (!targetData[uName]) {
                            targetData[uName] = vals;
                        } else {
                            for (let j = 0; j < targetDates.length; j++) {
                                if (!targetData[uName][j] && vals[j]) targetData[uName][j] = vals[j];
                            }
                        }
                        continue;
                    }

                    const nm = normalizeName(rawName);
                    if (nm === '__SKIP__') continue;

                    const isG2 = RARE_DIFF.includes(nm);

                    const vals = [];
                    for (let j = 1; j < cells.length && j <= targetDates.length; j++) {
                        vals.push(cleanGreenValue(cells[j].textContent.trim()));
                    }
                    while (vals.length < targetDates.length) vals.push('');

                    if (isG2) {
                        const hasNonZero = vals.some(v => v && parseFloat(v) !== 0);
                        if (!hasNonZero) continue;
                    }

                    if (!targetData[nm]) {
                        targetData[nm] = vals;
                    } else {
                        for (let j = 0; j < targetDates.length; j++) {
                            if (!targetData[nm][j] && vals[j]) targetData[nm][j] = vals[j];
                        }
                    }
                }
            });
        });

        if (!dates.length && !Object.keys(specialGroups).length) return null;

        return formatTrend(dates, data, specialGroups, view);
    }

    // ====== 表格式趨勢格式化 ======

    const COL_GAP = 2;    // 欄與欄之間的空格數
    const MAX_COLS = 8;   // 單一表格最多幾欄，超過就再開一段表格（避免過寬）
    const EMPTY = '-';    // 該日無此項目時填的符號

    // 以顯示寬度計（中文/全形算 2 格），純 ASCII 算 1 格
    function dispWidth(s) {
        let w = 0;
        for (const ch of String(s)) {
            w += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹯＀-｠￠-￦]/.test(ch) ? 2 : 1;
        }
        return w;
    }

    function padCell(s, w) {
        return s + ' '.repeat(Math.max(0, w - dispWidth(s)));
    }

    function fmtDateLabel(d) {
        return String(d || '');
    }

    // 該分組裡同一天只有一筆就只顯示 MM/DD，有兩筆以上才把時間帶出來，
    // 這樣常見的「一天抽一次」維持原本的緊湊樣子
    function rowLabelsFor(keys) {
        const perDay = {};
        for (const k of keys) {
            const d = dayPart(k);
            perDay[d] = (perDay[d] || 0) + 1;
        }
        return keys.map(k => (perDay[dayPart(k)] > 1 ? fmtDateLabel(k) : dayPart(k)));
    }

    // colNames: 欄位名陣列；rowLabels: 每列的日期；cells[列][欄]: 值
    function buildTable(title, colNames, rowLabels, cells) {
        if (!colNames.length || !rowLabels.length) return null;

        const labelW = Math.max(...rowLabels.map(dispWidth));
        const blocks = [];

        for (let start = 0; start < colNames.length; start += MAX_COLS) {
            const idx = [];
            for (let c = start; c < Math.min(start + MAX_COLS, colNames.length); c++) idx.push(c);

            // 欄位太多要換第二張表時，只列這幾欄真的有值的日期，
            // 不然第二張表會是一整片「-」
            const rowIdx = [];
            for (let r = 0; r < rowLabels.length; r++) {
                if (idx.some(c => cells[r][c] && cells[r][c] !== EMPTY)) rowIdx.push(r);
            }
            if (!rowIdx.length) continue;

            const colW = idx.map(c => Math.max(
                dispWidth(colNames[c]),
                ...rowIdx.map(r => dispWidth(cells[r][c]))
            ));

            const line = (label, get) => (
                padCell(label, labelW) +
                idx.map((c, k) => ' '.repeat(COL_GAP) + padCell(get(c), colW[k])).join('')
            ).replace(/\s+$/, '');

            const lines = [line('', c => colNames[c])];
            rowIdx.forEach(r => lines.push(line(rowLabels[r], c => cells[r][c])));
            blocks.push(lines.join('\n'));
        }
        if (!blocks.length) return null;

        const blockSep = getOutputPref() === OUTPUT_SPACIOUS ? '\n\n' : '\n';
        return (title ? title + '\n' : '') + blocks.join(blockSep);
    }

    function findActiveIdx(refDates, allKeys, dd2) {
        const activeIdx = [];
        for (let i = 0; i < refDates.length; i++) {
            for (const nm of allKeys) {
                if (dd2[nm] && dd2[nm][i]) { activeIdx.push(i); break; }
            }
        }
        return activeIdx;
    }

    // 值以 → 串接；中間有沒抽的日期就多一個箭頭表示間隔（段落模式用）
    function compactTrend(vals) {
        const filled = vals.filter(x => x);
        if (filled.length === 0) return null;
        if (filled.length === 1) return filled[0];
        const parts = [];
        for (let i = 0; i < vals.length; i++) {
            if (!vals[i]) continue;
            if (parts.length > 0) {
                const prevIdx = vals.lastIndexOf(parts[parts.length - 1].val, i - 1);
                const gap = i - prevIdx - 1;
                parts.push({ val: vals[i], arrow: '→'.repeat(gap + 1) });
            } else {
                parts.push({ val: vals[i], arrow: '' });
            }
        }
        return parts.map((p, i) => i === 0 ? p.val : p.arrow + p.val).join('');
    }

    // 兩種呈現共用同一套分組流程，差別只在「單一群組怎麼畫」：
    //   VIEW_TABLE → 日期為列、檢驗項目為欄的等寬對齊表格
    //   VIEW_TREND → 單行段落（原作者格式）
    // 分組清單與 #. 前綴都只寫一次。先前前綴由各群組自帶時，上游新加的 CSF
    // 分組就漏掉了前綴，集中處理可避免再發生。
    let __pnwCap = null;
    function formatTrend(dates, data, specialGroups, view) {
        __pnwCap = { dates, data, specialGroups };
        const isTable = view !== VIEW_TREND;
        const spacious = getOutputPref() === OUTPUT_SPACIOUS;
        const headingSep = spacious ? ':\n' : ': ';
        const sectionSep = spacious ? '\n\n' : '\n';

        function isAbnormal(nm, vals) {
            const range = HEMO_EXT_RANGE[nm];
            if (!range) return true;
            for (const v of vals) {
                if (!v) continue;
                const n = parseFloat(v);
                if (isNaN(n)) continue;
                if (n < range[0] || n > range[1]) return true;
            }
            return false;
        }

        function fmtItem(nm, dd2) {
            const v = dd2[nm];
            if (!v) return null;
            if (HEMO_EXT_RANGE[nm] && !isAbnormal(nm, v)) return null;
            const trend = compactTrend(v);
            if (!trend) return null;
            let s = nm + ' ' + trend;
            if (ATTACH[nm]) {
                const ank = ATTACH[nm];
                const av = dd2[ank];
                if (av) {
                    const aTrend = compactTrend(av);
                    if (aTrend) s += ' (' + ank + ' ' + aTrend + ')';
                }
            }
            return s;
        }

        function buildGroup(title, keys, extKeys, dt, customDates) {
            const dd2 = dt || data;
            const refDates = customDates || dates;
            const allKeys = [...keys, ...(extKeys || [])];
            const activeIdx = findActiveIdx(refDates, allKeys, dd2);
            if (!activeIdx.length) return null;

            if (!isTable) {
                const filtered = {};
                for (const nm of allKeys) {
                    if (!dd2[nm]) continue;
                    filtered[nm] = activeIdx.map(i => dd2[nm][i] || '');
                }
                const items = [];
                for (const nm of allKeys) {
                    if (ATTACHED.has(nm)) continue;
                    const s = fmtItem(nm, filtered);
                    if (s) items.push(s);
                }
                if (!items.length) return null;
                const gd = rowLabelsFor(activeIdx.map(i => refDates[i]));
                return title + ' [' + gd.join(', ') + ']' + headingSep + items.join(', ');
            }

            // 欄位順序：附屬項目（Seg / MCV / eGFR）緊接在主項目後面
            const colKeys = [];
            for (const nm of allKeys) {
                if (ATTACHED.has(nm)) continue;
                if (!colKeys.includes(nm)) colKeys.push(nm);
                const an = ATTACH[nm];
                if (an && !colKeys.includes(an)) colKeys.push(an);
            }

            const cols = colKeys.filter(nm => {
                const v = dd2[nm];
                if (!v) return false;
                if (!activeIdx.some(i => v[i])) return false;
                // Eos./Baso./Band/Lym./Mono. 全在正常範圍就不列
                if (HEMO_EXT_RANGE[nm] && !isAbnormal(nm, activeIdx.map(i => v[i]))) return false;
                return true;
            });
            if (!cols.length) return null;

            const rowLabels = rowLabelsFor(activeIdx.map(i => refDates[i]));
            const cells = activeIdx.map(i => cols.map(nm => dd2[nm][i] || EMPTY));
            return buildTable(title, cols, rowLabels, cells);
        }

        function buildUrine(sg) {
            const dt = sg.data;
            const uDates = sg.dates || [];
            const cols = [];
            const colVals = [];
            for (const k of Object.keys(dt)) {
                const always = URINE_ALWAYS_SHOW.includes(k);
                const pts = dt[k].map(v => {
                    if (always) return v || EMPTY;
                    return (v && isUrineAbnormal(v)) ? displayUrineVal(v) : EMPTY;
                });
                if (pts.every(p => p === EMPTY)) continue;
                cols.push(k);
                colVals.push(pts);
            }
            if (!cols.length) return null;
            if (!isTable) {
                return 'Urine [' + rowLabelsFor(uDates).join(', ') + ']' + headingSep
                    + cols.map((k, c) => k + ' ' + colVals[c].join('→')).join(', ');
            }
            const rowLabels = rowLabelsFor(uDates);
            const cells = uDates.map((d, i) => colVals.map(v => v[i] || EMPTY));
            return buildTable('Urine', cols, rowLabels, cells);
        }

        const groups = [];
        const push = (g) => { if (g) groups.push(g); };

        // Hemogram 只放追感染/貧血會一起看的那幾項，其餘 DC 自成一段
        for (const [title, keys, ext] of BLOOD_GROUPS) push(buildGroup(title, keys, ext));

        // 沒被任何一組收走的項目一律進 Others。舊版是比對 ALL_KNOWN 清單，
        // 「在 ALL_KNOWN 裡但不屬於任何分組」的項目（例如血氣的 PCO2/HCO3
        // 落到血液欄位時）會兩邊都不收、無聲消失。改成只認實際分組。
        const claimed = new Set([...ATTACHED, ...OTHERS, ...IGNORE]);
        for (const [, keys, ext] of BLOOD_GROUPS) {
            for (const k of [...keys, ...ext]) claimed.add(k);
        }
        const leftover = Object.keys(data).filter(k => !claimed.has(k));
        push(buildGroup('Others', OTHERS, leftover));

        if (specialGroups) {
            for (const [sgName, sgData] of Object.entries(specialGroups)) {
                if (sgName === 'Urine') {
                    push(buildUrine(sgData));
                    continue;
                }
                // 各分組的欄位順序表；沒列到的項目接在後面
                const order = sgName === 'CSF' ? CSF_ORDER
                    : sgName === 'Stool' ? STOOL_ORDER
                    : sgName === 'V gas' ? VGAS_ORDER
                    : (sgName === 'A gas' || sgName === 'Gas') ? AGAS_ORDER
                    : FLUID_ORDER;
                const extra = Object.keys(sgData.data).filter(k => {
                    if (order.includes(k)) return false;
                    // VBG 的 PO2 沒有臨床意義（只有 ABG 才看），直接不列
                    if (sgName === 'V gas' && k === 'PO2') return false;
                    return true;
                });
                push(buildGroup(sgName, order, extra, sgData.data, sgData.dates));
            }
        }

        if (!groups.length) return null;

        // #. 前綴集中在這裡加，兩種模式都吃得到
        return groups.map(g => '#. ' + g).join(sectionSep);
    }

    // ====== 橫式版 DOM 讀取 ======

    function readHorizontalView(reportDoc, view) {
        const allTables = reportDoc.querySelectorAll('table');
        if (!allTables.length) return null;

        const dates = [];
        const data = {};
        const datesSet = new Set();

        allTables.forEach(table => {
            const rows = table.querySelectorAll('tr');
            if (rows.length < 2) return;

            let headerCells = rows[0].cells;
            if (!headerCells.length) return;

            const firstHeader = (headerCells[0].textContent || '').trim();
            if (!firstHeader.match(/\(\d+\/\d+\)/)) return;

            // 實際橫式頁的第一列表頭只有群組名，第二列才是檢驗項目。
            // 仍兼容群組名與項目位於同一列的舊格式。
            let itemStart = 1;
            let dataStart = 1;
            if (headerCells.length === 1) {
                headerCells = rows[1].cells;
                itemStart = 0;
                dataStart = 2;
            }
            if (headerCells.length <= itemStart) return;

            const itemNames = [];
            for (let j = itemStart; j < headerCells.length; j++) {
                itemNames.push((headerCells[j].textContent || '').trim());
            }

            for (let i = dataStart; i < rows.length; i++) {
                const cells = rows[i].cells;
                if (cells.length < 2) continue;

                const dateCell = (cells[0].textContent || '').trim();
                const dm = dateCell.match(/\d{4}\/(\d{2})\/(\d{2})/);
                if (!dm) continue;
                const dateLabel = dm[1] + '/' + dm[2];

                if (!datesSet.has(dateLabel)) {
                    datesSet.add(dateLabel);
                    dates.push(dateLabel);
                }
                const dateIdx = dates.indexOf(dateLabel);

                for (let j = 1; j < cells.length && j <= itemNames.length; j++) {
                    const rawItemName = itemNames[j - 1];
                    const val = cleanGreenValue((cells[j].textContent || '').trim());
                    if (!val) continue;

                    const cleanName = parseGreenItemName(rawItemName);
                    if (IGNORE.includes(cleanName)) continue;

                    const nm = normalizeName(rawItemName);
                    if (nm === '__SKIP__') continue;

                    // 綠單趨勢版的表格是「一列一項目、各欄為日期」，沒有單位/參考值欄，
                    // 拿不到 meta → 這種頁面不支援判讀模式（UI 會退回趨勢/表格）
                    pushToStore(data, nm, dateIdx, val);
                }
            }
        });

        if (!dates.length) return null;

        padData(data, dates.length);

        return formatTrend(dates, data, null, view);
    }

    // ====== 偵測目前的樣式（清單/橫式/直式/綠單） ======

    function detectViewMode(reportDoc) {
        const MODE_MAP = { '清單': 'list', '橫式': 'horizontal', '直式': 'vertical', '綠單': 'green' };
        const radios = reportDoc.querySelectorAll('input[type="radio"][id*="LabRangeSlider1_rbn"]');
        for (const r of radios) {
            if (!r.checked) continue;
            const label = reportDoc.querySelector('label[for="' + r.id + '"]');
            const txt = label ? label.textContent.trim() : (r.nextSibling?.textContent?.trim() || '');
            for (const [key, mode] of Object.entries(MODE_MAP)) {
                if (txt.indexOf(key) > -1) return mode;
            }
        }
        return 'list';
    }

    // ====== 主流程 ======

    // 依目前 view mode 讀出整理後文字（無資料回 null）。worker 與 run() 共用。
    // view：VIEW_TABLE / VIEW_TREND，決定輸出格式；mode 是頁面本身的檢視樣式，兩者無關
    function computeReport(view, reportDoc) {
        const mode = detectViewMode(reportDoc);
        // 判讀需要參考值欄，只有清單版的表格有；其餘版面回 null 讓 UI 退回趨勢/表格
        if (mode === 'green') return view === VIEW_INTERPRET ? null : readGreenSheetView(reportDoc, view);
        if (mode === 'list') return readListView(reportDoc, view);
        if (mode === 'horizontal') return view === VIEW_INTERPRET ? null : readHorizontalView(reportDoc, view);
        return '（直式模式不支援，請切換至清單、橫式或綠單）';
    }

    function run() {
        const reportDoc = getReportDocument();
        if (!reportDoc) {
            alert('報告尚未載入，請稍後再試');
            return;
        }

        // 兩種格式各算一次存起來，之後切換只換 textContent，不必重讀 DOM
        const texts = {};
        texts[VIEW_TABLE] = computeReport(VIEW_TABLE, reportDoc);
        texts[VIEW_TREND] = computeReport(VIEW_TREND, reportDoc);
        texts[VIEW_INTERPRET] = computeReport(VIEW_INTERPRET, reportDoc);
        if (!texts[VIEW_TABLE] && !texts[VIEW_TREND]) {
            alert('未偵測到檢驗項目');
            return;
        }
        showResult(texts);
    }

    // ====== 背景 worker：被 progress-note-data-helper 以 ntuh_token 開頁時 ======
    // 頁面預設清單、開頁即有資料 → 輪詢 computeReport 到非空 →
    // 寫 localStorage['ntuh_data_'+token]（與 data-helper 同信封）→ 關頁。
    function runReportWorker(token) {
        const KEY = 'ntuh_data_' + token;
        const done = (obj) => {
            try { localStorage.setItem(KEY, JSON.stringify(obj)); } catch (e) { /* noop */ }
            setTimeout(() => window.close(), 150);
        };
        const t0 = performance.now();
        const iv = setInterval(() => {
            let res = null;
            const reportDoc = getReportDocument();
            try { if (reportDoc) res = computeReport(getViewPref(), reportDoc); } catch (e) { /* 尚未就緒 */ }
            if (res) {
                clearInterval(iv);
                // 四種呈現組合一次算完隨結果帶走：filler 端切換排版就不必重開背景分頁。
                // key 格式 `${view}_${spacing}`，與 filler 的 LAB_VARIANT_KEY 對應。
                const variants = {};
                for (const view of [VIEW_TREND, VIEW_TABLE, VIEW_INTERPRET]) {
                    for (const sp of [OUTPUT_COMPACT, OUTPUT_SPACIOUS]) {
                        try {
                            const t = withOutputPref(sp, () => computeReport(view, reportDoc));
                            if (t) variants[view + '_' + sp] = t;
                        } catch (e) { /* 單一組合失敗不影響其他組合 */ }
                    }
                }
                done({ ok: true, text: res, variants });
                return;
            }
            // 防呆：頁面就緒（view-mode radio 出現）但 computeReport 仍無資料 → 回「無檢驗資料」，避免空等逾時。
            // 就緒後給 8s 寬限（背景分頁被瀏覽器節流時，DetailedSheet 表格 render 可能 >3s，太短會誤判空）；最終 20s 也回無資料訊息而非 error。
            const pageReady = !!reportDoc?.querySelector('input[type="radio"][id*="LabRangeSlider1_rbn"]');
            if ((pageReady && performance.now() - t0 > 8000) || performance.now() - t0 > 20000) {
                clearInterval(iv);
                done({ ok: true, text: '(無檢驗資料)' });
            }
        }, 400);
    }

    // ══════════════════════════════════════════════════════════
    // 判讀引擎（純函式：吃 [{name, val, unit, ref}]，吐字串，不碰 DOM）
    // 一律以「資料附的參考值」判斷高低，寫死的閾值只在沒有 ref 時當後備——
    // 各院區/科室的參考範圍不同（總院 vs 新竹 LU），寫死會判錯。
    // ══════════════════════════════════════════════════════════

    // ── 內建參考範圍（頁面抓不到時的後備）────────────────────
    // 只收錄**實際在 NTUH 報告頁出現過**的範圍，不自行編造——錯的參考值
    // 會產出錯的臨床判讀，比沒有判讀更糟。沒收錄的項目維持「只顯示值、
    // 不下判斷」。頁面若有給參考值一律優先用頁面的（那是依性別給的，較準）。
    // 來源：新竹 LU/LH 科室報告頁實測 dump（2026-09）。
    const BUILTIN_REF = {
        WBC: [3.25, 9.16], MCV: [80.9, 99.3], MCH: [25.5, 33.2], MCHC: [31.0, 34.9],
        Plt: [150, 378], RDW: [11.6, 15.0],
        Seg: [41.6, 74.4], 'Lym.': [18.0, 48.8], 'Mono.': [3.3, 8.9],
        'Eos.': [0.3, 7.9], 'Baso.': [0.2, 1.6], Band: [0, 5],
        BUN: [7, 25], Na: [136, 145], K: [3.5, 5.1], Mg: [0.78, 1.11],
        'T-Bil': [0.3, 1], AST: [8, 31], aPTT: [25.6, 32.6],
        CRP: [0, 1.0],            // hs-CRP，頁面寫 <1.0(評估感染或發炎性疾病)
        Glucose: [0, 100],        // Sugar(One touch)，頁面寫 <100
        // 依性別不同的項目：頁面有給就用頁面的，這裡只是後備
        Hb: { M: [13.5, 17.5], F: [11.0, 15.2] },
        HCT: { M: [41.0, 53.0], F: [34.8, 46.3] },
        RBC: { M: [4.4, 5.9], F: [3.78, 5.25] },
        CRE: { M: [0.7, 1.3], F: [0.6, 1.3] },
    };

    // 病人性別：報告/病歷頁的病人橫幅常見「王素真(F,1955/12/07,70y9m)」。
    // 抓不到時不猜——性別相異的項目就退回「只顯示值」，不用可能錯的範圍下判斷。
    let patientSex = '';
    function detectPatientSex(doc) {
        try {
            const t = (doc || document).documentElement.innerText || '';
            const m = t.match(/\(\s*([MF])\s*,\s*\d{4}\//);
            patientSex = m ? m[1] : '';
        } catch (e) { patientSex = ''; }
        return patientSex;
    }

    // 參考範圍解析：頁面的優先，其次內建
    function refFor(item) {
        const fromPage = parseRef(item && item.ref);
        if (fromPage) return fromPage;
        const b = BUILTIN_REF[item && item.name];
        if (!b) return null;
        if (Array.isArray(b)) return { lo: b[0], hi: b[1], builtin: true };
        if (!patientSex || !b[patientSex]) return null;   // 性別未知就不猜
        return { lo: b[patientSex][0], hi: b[patientSex][1], builtin: true };
    }

    // 參考值字串 → { lo, hi }。認得 a~b / a-b / ≦x / ≧x / Normal(<30) 等寫法；
    // 「本項結果屬計算值」這種說明文字回 null（＝無法判定高低）。
    // 2026-12-09 22-01 實測的寫法：
    //   「<1 (評估感染…)；…Low < 0.1, Average 0.1~0.3…」→ 取最前面的 <1，不是後面說明裡的 0.1~0.3
    //   「成人(< 60 years) : 0.8 - 2.4 mg/L」→ 年齡條件先拿掉，取 0.8-2.4
    //   「serum: 635-1741」「-2-+3」「0.36–0.75」（en dash）「0.92‑1.68」（不斷行連字號）
    function parseRef(ref) {
        if (!ref) return null;
        const s = String(ref).replace(/\s+/g, '').replace(/[‐-―−]/g, '-')
            .replace(/[(（]?[<>≦≧≤≥]=?\d+(?:\.\d+)?(?:years?|y\/?o|歲)[)）]?/gi, '');
        const N = '-?\\d+(?:\\.\\d+)?', P = '\\+?(\\d+(?:\\.\\d+)?)';
        const pats = [
            [new RegExp(`(${N})[~～]${P}`), (m) => ({ lo: +m[1], hi: +m[2] })],
            // a-b：a 前面不能是數字或小數點（避免切到 2024.09.30 這種）
            [new RegExp(`(?:^|[^\\d.])(${N})-${P}`), (m) => ({ lo: +m[1], hi: +m[2] })],
            [new RegExp(`[≦≤<]=?(${N})`), (m) => ({ lo: -Infinity, hi: +m[1] })],
            [new RegExp(`[≧≥>]=?(${N})`), (m) => ({ lo: +m[1], hi: Infinity })],
        ];
        let best = null;
        for (const [re, mk] of pats) {
            const m = s.match(re);
            if (m && (!best || m.index < best.at)) best = { at: m.index, r: mk(m) };
        }
        return best ? best.r : null;
    }

    // 值字串 → 數字。「100 (2+)」→100、「≧300 (2+)」→300、「>150」→150；
    // 「3-5」這種區間與「Auto DC」這種文字回 null（不能拿去比大小）。
    function numVal(val) {
        if (val === null || val === undefined) return null;
        const s = String(val).replace(/,/g, '').trim();
        if (/^\d+(?:\.\d+)?\s*-\s*\d/.test(s)) return null;   // 區間
        const m = s.match(/-?\d+(?:\.\d+)?/);
        return m ? +m[0] : null;
    }

    // 邊界值算正常（BUN 23.9 而參考值 7~25 → normal）
    const cmp = (n, r) => (n < r.lo ? 'low' : n > r.hi ? 'high' : 'normal');

    function levelOf(item) {
        if (!item) return null;
        const n = numVal(item.val);
        if (n === null) return null;
        const fromPage = parseRef(item.ref);
        if (fromPage) return cmp(n, fromPage);
        const b = BUILTIN_REF[item.name];
        if (!b) return null;
        if (Array.isArray(b)) return cmp(n, { lo: b[0], hi: b[1] });
        if (patientSex && b[patientSex]) return cmp(n, { lo: b[patientSex][0], hi: b[patientSex][1] });
        // 性別未知：男女範圍各算一次，**結論一致就採用**（如 Cre 0.37 不論男女都偏低），
        // 結論不同才放棄（如 Hb 11.4 對女性正常、對男性偏低）。
        const lm = b.M && cmp(n, { lo: b.M[0], hi: b.M[1] });
        const lf = b.F && cmp(n, { lo: b.F[0], hi: b.F[1] });
        return lm && lf && lm === lf ? lm : null;
    }

    // 判讀輸出用的顯示名（store 內部名沿用縮寫表，這裡只做臨床習慣的微調）
    const DISPLAY_NAME = { Plt: 'PLT', CRE: 'Cre' };
    const dispName = (n) => DISPLAY_NAME[n] || n;

    // eGFR 不顯示單位（protocol 9(2)）
    function fmtItem(it) {
        if (!it) return '';
        if (it.name === 'eGFR') return dispName(it.name) + ': ' + it.val;
        return dispName(it.name) + ': ' + it.val + (it.unit ? ' ' + it.unit : '');
    }
    const fmtVal = (it) => (it.name === 'eGFR' ? it.val : it.val + (it.unit ? ' ' + it.unit : ''));
    // 一條「發現」。改成物件而非字串，兩個時間點才比對得起來：
    //   id        比對用的鍵（同一個 id 才算同一條發現）
    //   desc      描述（Hypokalemia / normal K / Normocytic anemia）
    //   items     這條發現引用到的檢驗值
    //   showNames 括號內要不要標項目名（protocol 9(1) 的兩種格式）
    //   abnormal  是否為異常發現（決定排序與 improved/worsen）
    const F = (id, desc, items, showNames, abnormal) =>
        ({ id, desc, items: items.filter(Boolean), showNames, abnormal });
    const withItems = (desc, items, id) => F(id || desc, desc, items, true, true);
    const withVal = (desc, it, id) => F(id || (it && it.name) || desc, desc, [it], false, true);
    const normalOf = (desc, items, showNames, id) =>
        F(id || (items[0] && items[0].name) || desc, desc, items, showNames, false);

    // 一段的組裝：異常在前、正常在後（protocol 9(4)）
    // 異常在前、正常在後（protocol 9(4)）
    function joinFindings(abnormal, normal, unknown) {
        return abnormal.concat(normal, unknown || []).filter(Boolean);
    }

    // 沒有可解析的參考值時，仍要把值列出來（標 ?），不要讓項目憑空消失。
    // 判讀模式曾經因為抓不到參考值而整段不見，只剩唯一有後路的 Others——
    // 資料消失比判讀不出來嚴重得多。
    const unknownOf = (it) => F(it.name, dispName(it.name), [it], false, false);

    function pickItems(items) {
        const by = {};
        items.forEach((it) => { if (it && it.val && !by[it.name]) by[it.name] = it; });
        return by;
    }

    // ── #. Hemogram ────────────────────────────────────────────
    function interpretHemogram(by) {
        const hb = by.Hb, mcv = by.MCV, wbc = by.WBC, plt = by.Plt;
        if (!hb && !wbc && !plt) return [];
        const lHb = levelOf(hb), lWbc = levelOf(wbc), lPlt = levelOf(plt);
        const ab = [], nl = [], unk = [];

        if (lHb === 'low' && lWbc === 'low' && lPlt === 'low') {
            return [withItems('Pancytopenia', [hb, wbc, plt], 'CBC')];
        }
        if (lHb === 'normal' && lWbc === 'normal' && lPlt === 'normal') {
            return [normalOf('Normal hemogram', [hb, wbc, plt], true, 'CBC')];
        }

        if (lHb === 'low') {
            const lMcv = levelOf(mcv);
            const kind = lMcv === 'low' ? 'Microcytic'
                : lMcv === 'high' ? 'Macrocytic'
                    : lMcv === 'normal' ? 'Normocytic' : '';
            ab.push(withItems((kind ? kind + ' anemia' : 'Anemia'), kind ? [hb, mcv] : [hb], 'Hb'));
        } else if (lHb === 'high') {
            ab.push(withVal('elevated Hb', hb));
        } else if (lHb === 'normal') { nl.push(normalOf('normal Hb', [hb], false)); }
        else if (hb) { unk.push(unknownOf(hb)); }

        if (lWbc === 'high') ab.push(withItems('Leukocytosis', [wbc], 'WBC'));
        else if (lWbc === 'low') ab.push(withItems('Leukopenia', [wbc], 'WBC'));
        else if (lWbc === 'normal') nl.push(normalOf('normal WBC', [wbc], false));
        else if (wbc) unk.push(unknownOf(wbc));

        if (lPlt === 'high') ab.push(withItems('Thrombocytosis', [plt], 'Plt'));
        else if (lPlt === 'low') ab.push(withItems('Thrombocytopenia', [plt], 'Plt'));
        else if (lPlt === 'normal') nl.push(normalOf('normal PLT', [plt], false));
        else if (plt) unk.push(unknownOf(plt));

        return joinFindings(ab, nl, unk);
    }

    // ── #. BCS（肝腎）──────────────────────────────────────────
    const LIVER_KEYS = ['Alb', 'AST', 'ALT', 'ALP', 'GGT', 'T-Bil', 'D-Bil'];
    const KIDNEY_KEYS = ['CRE', 'BUN', 'eGFR'];

    function ckdStage(egfr) {
        if (egfr === null) return '';
        if (egfr >= 90) return 'Stage 1';
        if (egfr >= 60) return 'Stage 2';
        if (egfr >= 45) return 'Stage 3a';
        if (egfr >= 30) return 'Stage 3b';
        if (egfr >= 15) return 'Stage 4';
        return 'Stage 5';
    }

    function interpretBCS(by) {
        const liver = LIVER_KEYS.map((k) => by[k]).filter(Boolean);
        const kidney = KIDNEY_KEYS.map((k) => by[k]).filter(Boolean);
        if (!liver.length && !kidney.length) return [];
        const ab = [], nl = [];

        // R value：肝細胞型與膽汁鬱積型酵素同時上升時才算。
        // 用標準式 (ALT/ULN) ÷ (ALP/ULN)，ULN 取自資料的參考值上限，
        // 跨院區 ULN 不同也不會失準（原 prompt 的 2.5*ALT/ALP 是固定 ULN 的簡化式）。
        const alt = by.ALT, alp = by.ALP;
        const hepUp = ['ALT', 'AST'].some((k) => levelOf(by[k]) === 'high');
        const choUp = ['ALP', 'GGT'].some((k) => levelOf(by[k]) === 'high');
        if (hepUp && choUp && alt && alp) {
            const rAlt = refFor(alt), rAlp = refFor(alp);
            const nAlt = numVal(alt.val), nAlp = numVal(alp.val);
            if (rAlt && rAlp && isFinite(rAlt.hi) && isFinite(rAlp.hi) && nAlp && rAlp.hi) {
                const R = (nAlt / rAlt.hi) / (nAlp / rAlp.hi);
                const pattern = R > 5 ? 'Hepatocellular pattern'
                    : R < 2 ? 'Cholestatic pattern' : 'Mixed pattern';
                ab.push(F('LiverPattern', pattern + ' (R = ' + R.toFixed(1) + ')', [alt, alp], true, true));
            }
        }

        // 膽紅素：T-Bil 上升才分直接/間接
        const tb = by['T-Bil'], db = by['D-Bil'];
        if (levelOf(tb) === 'high') {
            const nT = numVal(tb.val), nD = db ? numVal(db.val) : null;
            if (nT && nD !== null) {
                const ratio = nD / nT;
                ab.push(withItems((ratio > 0.15 ? 'Direct' : 'Indirect') + ' hyperbilirubinemia', [tb, db], 'T-Bil'));
            } else {
                ab.push(withItems('Hyperbilirubinemia', [tb], 'T-Bil'));
            }
        }

        // 其餘肝指標的個別異常（已經被 R value / 膽紅素講過的就不重複）
        const unk = [];
        const covered = new Set();
        if (hepUp && choUp) { covered.add('ALT'); covered.add('ALP'); }
        if (levelOf(tb) === 'high') { covered.add('T-Bil'); covered.add('D-Bil'); }
        LIVER_KEYS.forEach((k) => {
            if (covered.has(k) || !by[k]) return;
            const l = levelOf(by[k]);
            if (l === 'high') ab.push(withVal('elevated ' + k, by[k]));
            else if (l === 'low') ab.push(withVal('decreased ' + k, by[k]));
            else if (!l) unk.push(unknownOf(by[k]));
        });

        // 腎功能
        const lCre = levelOf(by.CRE), lBun = levelOf(by.BUN);
        if (lCre === 'high') ab.push(withVal('elevated Cre', by.CRE));
        else if (lCre === 'low') ab.push(withVal('decreased Cre', by.CRE));
        else if (by.CRE && !lCre) unk.push(unknownOf(by.CRE));
        if (lBun === 'high') ab.push(withVal('elevated BUN', by.BUN));
        else if (lBun === 'low') ab.push(withVal('decreased BUN', by.BUN));
        else if (by.BUN && !lBun) unk.push(unknownOf(by.BUN));
        // eGFR 沒有數值型參考值（欄位是說明文字），Cre 正常時本來就不顯示；
        // 但 Cre 也判不出來時，至少把 eGFR 的值列出來
        if (by.eGFR && !lCre) unk.push(unknownOf(by.eGFR));
        // Cre 正常就不必標 CKD 分期（protocol 4(4)）。
        // 只在 Cre **偏高**時標——Cre 偏低（如 0.37）配上高 eGFR 標「CKD Stage 1」
        // 是誤導的訊號，那不是慢性腎病，只是肌肉量少/稀釋。
        if (lCre === 'high' && by.eGFR) {
            const st = ckdStage(numVal(by.eGFR.val));
            if (st) ab.push(F('CKD', 'CKD ' + st, [by.eGFR], true, true));
        }

        // 全正常的收斂說法
        const liverAllNormal = liver.length && liver.every((it) => levelOf(it) === 'normal');
        const kidneyCore = ['CRE', 'BUN'].map((k) => by[k]).filter(Boolean);
        const kidneyAllNormal = kidneyCore.length && kidneyCore.every((it) => levelOf(it) === 'normal');
        if (liverAllNormal && kidneyAllNormal) {
            return [normalOf('Normal liver and kidney function', liver.concat(kidney), true, 'LiverKidney')];
        }
        // 整組「normal liver/kidney function」不成立時（有異常、或有項目判不出來），
        // 個別判定為正常的項目仍要列出來，否則會憑空消失。
        if (liverAllNormal) nl.push(normalOf('normal liver function', liver, true, 'Liver'));
        else liver.forEach((it) => { if (levelOf(it) === 'normal') nl.push(normalOf('normal ' + it.name, [it], false)); });
        if (kidneyAllNormal) nl.push(normalOf('normal kidney function', kidney, true, 'Kidney'));
        else kidneyCore.forEach((it) => { if (levelOf(it) === 'normal') nl.push(normalOf('normal ' + dispName(it.name), [it], false)); });
        if (!liver.length) nl.push(F('Liver', 'no liver profile', [], false, false));
        if (!kidney.length) nl.push(F('Kidney', 'no kidney profile', [], false, false));
        return joinFindings(ab, nl, unk);
    }

    // ── #. Electrolytes ────────────────────────────────────────
    const LYTE_KEYS = ['Na', 'K', 'Ca', 'Mg', 'Cl', 'P'];
    const LYTE_NAMED = { Na: ['Hypernatremia', 'Hyponatremia'], K: ['Hyperkalemia', 'Hypokalemia'] };

    function interpretLytes(by) {
        const present = LYTE_KEYS.map((k) => by[k]).filter(Boolean);
        if (!present.length) return [];
        const ab = [], nl = [], unk = [];
        LYTE_KEYS.forEach((k) => {
            const it = by[k];
            if (!it) return;
            const l = levelOf(it);
            if (l === 'high') {
                ab.push(LYTE_NAMED[k] ? withItems(LYTE_NAMED[k][0], [it], k) : withVal('elevated ' + k, it, k));
            } else if (l === 'low') {
                ab.push(LYTE_NAMED[k] ? withItems(LYTE_NAMED[k][1], [it], k) : withVal('decreased ' + k, it, k));
            } else if (l === 'normal') {
                nl.push(normalOf('normal ' + k, [it], false));
            } else {
                unk.push(unknownOf(it));
            }
        });
        return joinFindings(ab, nl, unk);
    }

    // ── #. Coagulation ─────────────────────────────────────────
    const COAG_KEYS = ['PT', 'INR', 'aPTT', 'PTT'];
    function interpretCoag(by) {
        const present = COAG_KEYS.map((k) => by[k]).filter(Boolean);
        if (!present.length) return [];
        const ab = [], unk = [];
        let allNormal = true;
        COAG_KEYS.forEach((k) => {
            const it = by[k];
            if (!it) return;
            const l = levelOf(it);
            if (l === 'high') { ab.push(withVal('prolonged ' + k, it)); allNormal = false; }
            else if (l === 'low') { ab.push(withVal('shortened ' + k, it)); allNormal = false; }
            else if (l !== 'normal') { allNormal = false; unk.push(unknownOf(it)); }
        });
        if (allNormal) return [normalOf('Normal coagulation function', present, true, 'Coag')];
        return joinFindings(ab, present.filter((it) => levelOf(it) === 'normal').map((it) => normalOf('normal ' + it.name, [it], false)), unk);
    }

    // ── #. Others ──────────────────────────────────────────────
    const OTHER_KEYS = ['CRP', 'PCT'];
    function interpretOthers(by) {
        const present = OTHER_KEYS.map((k) => by[k]).filter(Boolean);
        if (!present.length) return [];
        const ab = [], nl = [];
        present.forEach((it) => {
            const l = levelOf(it);
            if (l === 'high') ab.push(withVal('elevated ' + it.name, it));
            else if (l === 'low') ab.push(withVal('decreased ' + it.name, it));
            else if (l === 'normal') nl.push(normalOf('normal ' + it.name, [it], false));
            else nl.push(unknownOf(it));
        });
        return joinFindings(ab, nl);
    }

    // ── #. Urine ───────────────────────────────────────────────
    // 只留 protocol 6(1) 指定的七項，其餘尿液項目不顯示
    const URINE_DIPSTICK = [
        ['Protein', 'Proteinuria'], ['ACR', 'Albuminuria'], ['Glucose', 'Glycosuria'],
    ];
    const URINE_SEDIMENT = [
        ['RBC', 'Hematuria', 'no hematuria'],
        ['WBC', 'Pyuria', 'no pyuria'],
        ['Epi', 'Poor specimen quality', 'good specimen quality'],
    ];

    // 「2+」「3+」「4+」算陽性；1+ 與 +/- 不算（protocol 6(2)）
    function plusGrade(val) {
        const m = String(val || '').match(/(\d)\s*\+/);
        return m ? +m[1] : 0;
    }
    // 「10-19」「20-29」「>100」→ 取下界 ≥10 算陽性；「0-2」「3-5」「6-9」不算
    function sedimentHigh(val) {
        const s = String(val || '').replace(/\s+/g, '');
        const m = s.match(/(\d+)/);
        if (!m) return false;
        if (/^[>≧≥]/.test(s)) return +m[1] >= 10;
        return +m[1] >= 10;
    }

    function interpretUrine(by) {
        const keys = URINE_DIPSTICK.map((x) => x[0])
            .concat(URINE_SEDIMENT.map((x) => x[0]), ['Bac']);
        if (!keys.some((k) => by[k])) return [];
        const ab = [], nl = [];

        URINE_DIPSTICK.forEach(([k, pos]) => {
            const it = by[k];
            if (!it) return;
            // 只顯示 + 級數（protocol 6(2) 的範例是 Proteinuria (3+)），
            // 不要把「100 (2+)」整串塞進括號變成括號套括號
            const g = plusGrade(it.val);
            const shown = g ? g + '+' : String(it.val).trim();
            const uIt = { name: k, val: shown, unit: '' };
            if (g >= 2) ab.push(F(k, pos, [uIt], false, true));
            else nl.push(F(k, 'no ' + pos.toLowerCase(), [uIt], false, false));
        });
        URINE_SEDIMENT.forEach(([k, pos, neg]) => {
            const it = by[k];
            if (!it) return;
            const sIt = { name: k, val: it.val, unit: '' };
            if (sedimentHigh(it.val)) ab.push(F(k, pos, [sIt], false, true));
            else nl.push(F(k, neg, [sIt], false, false));
        });
        const bac = by.Bac;
        if (bac) {
            const isNeg = /^[-–—]$/.test(String(bac.val).trim()) || /^(neg|none|nil)$/i.test(bac.val);
            const bIt = { name: 'Bac', val: bac.val, unit: '' };
            if (isNeg) nl.push(F('Bac', 'no bacteriuria', [bIt], false, false));
            else ab.push(F('Bac', 'Bacteriuria', [bIt], false, true));
        }
        return joinFindings(ab, nl);
    }

    // ── #. Blood gas ───────────────────────────────────────────
    // 參考範圍依檢體別：動脈與靜脈不同，原 protocol 只給了靜脈。
    const GAS_REF = {
        agas: { pH: [7.35, 7.45], PCO2: [35, 45], PO2: [80, 100], HCO3: [22, 26] },
        vgas: { pH: [7.31, 7.41], PCO2: [40, 50], PO2: [30, 50], HCO3: [24, 30] },
    };

    function interpretGas(by, kind) {
        const R = GAS_REF[kind] || GAS_REF.vgas;
        const g = (k) => (by[k] ? numVal(by[k].val) : null);
        const pH = g('pH'), pco2 = g('PCO2'), hco3 = g('HCO3'), po2 = g('PO2'), be = g('BE');
        if (pH === null && pco2 === null && hco3 === null) return '';
        const label = kind === 'agas' ? 'ABG' : 'VBG';
        const bits = [];

        let primary = '';
        if (pH !== null) {
            if (pH < R.pH[0]) primary = 'acidemia';
            else if (pH > R.pH[1]) primary = 'alkalemia';
        }
        const respHigh = pco2 !== null && pco2 > R.PCO2[1];
        const respLow = pco2 !== null && pco2 < R.PCO2[0];
        const metaLow = hco3 !== null && hco3 < R.HCO3[0];
        const metaHigh = hco3 !== null && hco3 > R.HCO3[1];

        // 先定出**原發**疾患，代償公式再依它分支。
        // 不能看「哪個值超出範圍」就套公式——呼吸性鹼中毒的低 HCO3 正是代償，
        // 誤判成原發代謝性酸中毒會去套 Winter，結論整個反掉。
        let dx = '';
        let primaryType = 'none';
        if (primary === 'acidemia') {
            if (metaLow && respHigh) { dx = 'mixed metabolic and respiratory acidosis'; primaryType = 'mixed'; }
            else if (metaLow) { dx = 'metabolic acidosis'; primaryType = 'met-acid'; }
            else if (respHigh) { dx = 'respiratory acidosis'; primaryType = 'resp-acid'; }
            else dx = 'acidemia';
        } else if (primary === 'alkalemia') {
            if (metaHigh && respLow) { dx = 'mixed metabolic and respiratory alkalosis'; primaryType = 'mixed'; }
            else if (metaHigh) { dx = 'metabolic alkalosis'; primaryType = 'met-alk'; }
            else if (respLow) { dx = 'respiratory alkalosis'; primaryType = 'resp-alk'; }
            else dx = 'alkalemia';
        } else if (respHigh || respLow || metaLow || metaHigh) {
            // pH 已回到範圍內＝代償後。原發看方向一致的那一組：
            // HCO3 低 + pCO2 低 → 原發代謝性酸中毒；HCO3 高 + pCO2 高 → 原發代謝性鹼中毒
            if (metaLow) { dx = 'compensated metabolic acidosis'; primaryType = 'met-acid'; }
            else if (metaHigh) { dx = 'compensated metabolic alkalosis'; primaryType = 'met-alk'; }
            else if (respHigh) { dx = 'compensated respiratory acidosis'; primaryType = 'resp-acid'; }
            else { dx = 'compensated respiratory alkalosis'; primaryType = 'resp-alk'; }
        } else {
            dx = 'no acid-base disturbance';
        }
        bits.push(label + ': ' + dx);

        // Anion gap（需要 Na 與 Cl，血氣單沒有就從血液生化補）
        const na = g('Na'), cl = g('Cl');
        if (na !== null && cl !== null && hco3 !== null) {
            const ag = na - (cl + hco3);
            bits.push('AG ' + ag.toFixed(1) + (ag > 12 ? ' (elevated)' : ag < 8 ? ' (low)' : ' (normal)'));
        }

        const near = (x) => Math.abs(hco3 - x) <= 2;
        const acuteChronic = (acute, chronic) => 'expected HCO3 ' + acute.toFixed(1) + ' (acute) / '
            + chronic.toFixed(1) + ' (chronic) vs actual ' + hco3
            + (near(acute) ? ' \u2192 acute pattern'
                : near(chronic) ? ' \u2192 chronic pattern'
                    : Math.min(acute, chronic) < hco3 && hco3 < Math.max(acute, chronic)
                        ? ' \u2192 between acute and chronic compensation'
                        : ' \u2192 outside expected compensation (concomitant metabolic disorder)');

        if (primaryType === 'met-acid' && pco2 !== null) {
            // Winter's formula 是以**動脈**值推導的；靜脈 pCO2 約高 5-8 mmHg，
            // 用 VBG 直接比會系統性偏向「代償不足」，故對靜脈血加註提醒。
            const exp = 1.5 * hco3 + 8;
            const d = pco2 - exp;
            bits.push('Winter expected pCO2 ' + exp.toFixed(0) + ' vs actual ' + pco2
                + (Math.abs(d) <= 2 ? ' \u2192 appropriate respiratory compensation'
                    : d > 2 ? ' \u2192 inadequate respiratory compensation'
                        : ' \u2192 excess respiratory compensation')
                + (kind === 'vgas' ? ' (venous; Winter derived from arterial)' : ''));
        } else if (primaryType === 'met-alk' && pco2 !== null) {
            const exp = 0.7 * (hco3 - 24) + 40;
            const d = pco2 - exp;
            bits.push('expected pCO2 ' + exp.toFixed(0) + ' vs actual ' + pco2
                + (Math.abs(d) <= 5 ? ' \u2192 appropriate respiratory compensation'
                    : d > 5 ? ' \u2192 more hypoventilation than expected'
                        : ' \u2192 less hypoventilation than expected'));
        } else if (primaryType === 'resp-acid' && hco3 !== null) {
            bits.push(acuteChronic(24 + 0.1 * (pco2 - 40), 24 + 0.35 * (pco2 - 40)));
        } else if (primaryType === 'resp-alk' && hco3 !== null) {
            // 原 prompt 寫 24 - 0.2*(pCO2-40)，pCO2<40 時反而預測 bicarb 上升（正負號寫反）
            bits.push(acuteChronic(24 - 0.2 * (40 - pco2), 24 - 0.4 * (40 - pco2)));
        }

        if (be !== null) bits.push('BE ' + be);
        if (po2 !== null) {
            bits.push('pO2 ' + po2 + (po2 < R.PO2[0] ? ' (low)' : po2 > R.PO2[1] ? ' (high)' : ' (normal)'));
        }
        return bits.join('; ');
    }

    // ══ 渲染：單一時間點 ══
    function renderFinding(f) {
        if (!f.items.length) return f.desc;
        if (f.showNames) return f.desc + ' (' + f.items.map(fmtItem).join(', ') + ')';
        return f.desc + ' (' + f.items.map(fmtVal).join(', ') + ')';
    }

    // ══ 渲染：兩時間點比較（值寫成 old → new）══
    // 「顯著變化」的定義（原 protocol 只說 significant，沒給標準）：
    //   1. 跨越正常/異常界線 → 一定標（異常→正常 improved、正常→異常 worsen）
    //   2. 兩次都異常 → 相對變化 ≥ CHANGE_PCT 才標，靠近參考範圍為 improved、遠離為 worsen
    // 這樣 MCV 92.4→90.2（-2.4%）與 PLT 204→214（+4.9%）不會被亂標，
    // 而 Hb 9.8→7.2（-26%）與 CRP 11.69→2.72（-77%）會標出來。
    const CHANGE_PCT = 0.2;

    function changeTag(oldIt, newIt) {
        if (!oldIt || !newIt) return '';
        const lo = levelOf(oldIt), ln = levelOf(newIt);
        const no = numVal(oldIt.val), nn = numVal(newIt.val);
        if (!lo || !ln) return '';
        if (lo !== 'normal' && ln === 'normal') return 'improved';
        if (lo === 'normal' && ln !== 'normal') return 'worsen';
        if (lo === 'normal' && ln === 'normal') return '';
        if (no === null || nn === null || !no) return '';
        if (Math.abs(nn - no) / Math.abs(no) < CHANGE_PCT) return '';
        // 兩次都異常：往正常方向走＝改善
        if (ln === 'low') return nn > no ? 'improved' : 'worsen';
        return nn < no ? 'improved' : 'worsen';
    }

    function renderPair(fOld, fNew) {
        const parts = fNew.items.map((it) => {
            const prev = fOld && fOld.items.find((o) => o.name === it.name);
            const vals = prev && prev.val !== it.val ? prev.val + ' \u2192 ' + it.val : it.val;
            const unit = it.name === 'eGFR' ? '' : (it.unit ? ' ' + it.unit : '');
            return (fNew.showNames ? dispName(it.name) + ': ' : '') + vals + unit;
        });
        const primaryNew = fNew.items[0];
        const primaryOld = fOld && fOld.items[0];
        const tag = changeTag(primaryOld, primaryNew);

        // 描述的選用：
        //  - 異常 → 正常：留**舊的**描述（改善的是那個 leukocytosis / hyponatremia，
        //    寫成 'improved normal WBC' 語意不通）
        //  - 兩次都異常：'improved elevated CRP' 冗贅，去掉 elevated/decreased 前綴，
        //    方向已由箭頭表達
        let desc = fNew.desc;
        if (tag === 'improved' && fOld && fOld.abnormal && !fNew.abnormal) {
            desc = fOld.desc;
        } else if (tag && /^(elevated|decreased) /.test(desc)) {
            desc = desc.replace(/^(elevated|decreased) /, '');
        }
        const body = desc + (parts.length ? ' (' + parts.join(', ') + ')' : '');
        return tag ? tag + ' ' + body : body;
    }

    // ── 組裝 ───────────────────────────────────────────────
    // 段落順序：Hemogram → BCS → Lyte → Coag → Gas → Urine → Others
    function sectionsFor(sets) {
        const by = pickItems(sets.blood || []);
        const uBy = pickItems(sets.urine || []);
        const gBy = pickItems((sets.gas || []).concat(
            ['Na', 'Cl'].map((k) => by[k]).filter(Boolean)   // 血氣單沒 Na/Cl 就借血液生化算 AG
        ));
        return [
            { title: 'Hemogram', findings: interpretHemogram(by) },
            { title: 'BCS', findings: interpretBCS(by) },
            { title: 'Electrolytes', findings: interpretLytes(by) },
            { title: 'Coagulation', findings: interpretCoag(by) },
            { title: 'Blood gas', text: interpretGas(gBy, sets.gasKind || 'vgas') },
            { title: 'Urine', findings: interpretUrine(uBy) },
            { title: 'Others', findings: interpretOthers(by) },
        ];
    }

    // 單一時間點
    function buildInterpretation(sets) {
        const out = [];
        sectionsFor(sets).forEach((sec) => {
            const body = typeof sec.text === 'string' ? sec.text
                : (sec.findings || []).map(renderFinding).join(', ');
            if (body) out.push('#. ' + body);
        });
        return out.join('\n');
    }

    // 兩時間點比較。規則（第二份 protocol）：
    //   1. 描述用新資料
    //   2. 舊有新無 → 刪掉（病人沒再驗就別留著舊值誤導）
    //   3. 新有舊無 → 另起一段標題列出（'#. New:'）
    //   4. 值寫成 old → new
    //   5. 顯著變化標 improved / worsen
    function buildComparison(oldSets, newSets, oldLabel, newLabel) {
        const oldSecs = sectionsFor(oldSets);
        const newSecs = sectionsFor(newSets);
        const out = [];
        if (oldLabel && newLabel) out.push('[Lab] ' + oldLabel + ' -> ' + newLabel);

        newSecs.forEach((sec, i) => {
            if (typeof sec.text === 'string') {
                if (sec.text) out.push('#. ' + sec.text);
                return;
            }
            const oldFs = (oldSecs[i].findings || []);
            const lines = (sec.findings || []).map((f) => {
                // 找不到前一筆就原地顯示單值（renderPair 會省略箭頭與 improved/worsen）。
                // 不另外歸到一段 "新項目"——只驗過一次的項目仍屬於它自己的段落。
                const prev = oldFs.find((o) => o.id === f.id);
                return renderPair(prev, f);
            });
            if (lines.length) out.push('#. ' + lines.join(', '));
        });
        return out.join('\n');
    }

    // ── 從 store + meta 組出判讀引擎要的 items ──────────────────
    function mkItem(store, nm, idx, date) {
        const m = getStoreMeta(store, nm, idx) || {};
        return { name: nm, val: store[nm][idx], unit: m.unit || '', ref: m.ref || '', date: date };
    }

    // **逐項目**取最近兩筆有值的紀錄，而不是逐「採檢時間」切快照。
    // 各套組是分開抽的（今天只抽生化、CBC 是昨天的），照欄位切會讓昨天的 CBC
    // 變成「舊有新無」而被整組刪掉——那是錯的，昨天的 CBC 仍是目前最新的 CBC。
    function itemsByRecency(store, ord) {
        const latest = [], prev = [];
        Object.keys(store || {}).forEach((nm) => {
            const hits = [];
            for (const o of ord) {
                if (store[nm] && store[nm][o.i]) hits.push(o);
                if (hits.length === 2) break;
            }
            if (!hits.length) return;
            latest.push(mkItem(store, nm, hits[0].i, hits[0].d));
            if (hits.length > 1) prev.push(mkItem(store, nm, hits[1].i, hits[1].d));
        });
        return { latest: latest, prev: prev };
    }

    // 日期鍵是 "MM/DD HH:MM"（沒有年份）。跨年時 12 月要排在 1 月前面，
    // 所以偵測到同時出現 12 月與 1 月就把 1 月當第 13 月。
    function orderNewestFirst(dates) {
        const months = new Set(dates.map((d) => +(d.match(/^(\d{2})/) || [])[1]));
        const wrap = months.has(12) && months.has(1);
        const key = (d) => {
            const m = d.match(/^(\d{2})\/(\d{2})(?:\s+(\d{2}):(\d{2}))?/);
            if (!m) return -1;
            let mo = +m[1];
            if (wrap && mo <= 6) mo += 12;
            return ((mo * 100 + +m[2]) * 100 + (+m[3] || 0)) * 100 + (+m[4] || 0);
        };
        return dates.map((d, i) => ({ d: d, i: i, k: key(d) })).sort((a, b) => b.k - a.k);
    }
    const dayLabel = (d) => String(d).split(/\s+/)[0];

    // 判讀呈現：每個項目各自跟自己的上一筆比。
    // 拿不到參考值（綠單/橫式頁面沒有該欄）就回 null，讓 UI 退回趨勢/表格。
    function buildInterpretView(dates, trendData, urineData, urineDates, gasData, gasDates, gasKind) {
        const ord = orderNewestFirst(dates || []);
        if (!ord.length) return null;
        detectPatientSex(document);
        const blood = itemsByRecency(trendData, ord);
        // 尿液與血氣採檢時間常與抽血不同步，各自取自己最新的一次，不做比較
        const uOrd = orderNewestFirst(urineDates || []);
        const gOrd = orderNewestFirst(gasDates || []);
        const urine = uOrd.length ? itemsByRecency(urineData || {}, uOrd).latest : [];
        const gas = gOrd.length ? itemsByRecency(gasData || {}, gOrd).latest : [];

        // 診斷探針：把引擎實際收到的 items（含單位/參考值）掛到 window，
        // 在報告頁 console 打 __ntuhLabItems 就能看到擷取層到底交出了什麼。
        // 判讀出問題時，這是唯一能分辨「沒抓到參考值」與「抓到但解析失敗」的方法。
        try {
            window.__ntuhLabItems = {
                dates: dates,
                latest: blood.latest, prev: blood.prev,
                urine: urine, gas: gas,
                patientSex: patientSex || '(未偵測到)',
                usedBuiltinRef: blood.latest.filter((it) => !parseRef(it.ref) && refFor(it))
                    .map((it) => it.name),
                stillUnknown: blood.latest.filter((it) => !refFor(it)).map((it) => it.name),
                noRef: blood.latest.filter((it) => !it.ref).map((it) => it.name),
                unparsedRef: blood.latest.filter((it) => it.ref && !parseRef(it.ref))
                    .map((it) => it.name + ' → "' + it.ref + '"'),
            };
        } catch (e) { /* noop */ }

        if (!blood.latest.length && !urine.length && !gas.length) return null;

        const newSets = { blood: blood.latest, urine: urine, gas: gas, gasKind: gasKind };
        if (!blood.prev.length) return buildInterpretation(newSets);

        // 標題的日期範圍取「實際被引用到的」最舊與最新，而不是報告頁的前兩欄——
        // 各項目的前一筆可能落在不同天。
        const used = blood.latest.concat(blood.prev).map((it) => it.date).filter(Boolean);
        const usedOrd = orderNewestFirst(used);
        const newest = usedOrd.length ? dayLabel(usedOrd[0].d) : '';
        const oldest = usedOrd.length ? dayLabel(usedOrd[usedOrd.length - 1].d) : '';
        const oldSets = { blood: blood.prev, urine: [], gas: [], gasKind: gasKind };
        return buildComparison(oldSets, newSets,
            oldest && oldest !== newest ? oldest : '', newest);
    }

    // ====== UI ======

    // texts: { table: '...', trend: '...' }
    function showResult(texts) {
        const old = document.getElementById('lab-summary-box');
        if (old) old.remove();

        // 記住的模式若剛好沒算出東西，就退到另一種，免得開出空白框
        let view = getViewPref();
        if (!texts[view]) view = view === VIEW_TABLE ? VIEW_TREND : VIEW_TABLE;
        const output = getOutputPref();

        const box = document.createElement('div');
        box.id = 'lab-summary-box';
        box.style.cssText = [
            'position:fixed', 'bottom:20px', 'right:20px', 'z-index:999999',
            'background:#fff', 'border:2px solid #1a6fa8', 'border-radius:6px',
            'box-shadow:0 4px 16px rgba(0,0,0,.25)', 'padding:0',
            'max-width:calc(100vw - 40px)',
            'font-family:sans-serif', 'font-size:13px', 'overflow:hidden',
        ].join(';');

        const header = document.createElement('div');
        header.style.cssText = 'background:#1a6fa8;color:#fff;padding:7px 10px 7px 12px;font-weight:500;display:flex;align-items:center;justify-content:space-between;gap:12px;';
        const title = document.createElement('span');
        title.textContent = '檢驗整理';

        // 呈現方式切換：放標題列，下方工具列留給「複製」「關閉」等動作
        const toggleButtonStyle = 'padding:3px 12px;border:none;border-radius:3px;cursor:pointer;font-size:12px;font-family:inherit;background:transparent;color:#bcd7ee;';
        const seg = document.createElement('span');
        seg.style.cssText = 'display:flex;background:#15537f;border-radius:4px;padding:2px;';
        const segBtns = {};
        [[VIEW_TREND, '趨勢'], [VIEW_TABLE, '表格'], [VIEW_INTERPRET, '判讀']].forEach(([v, label]) => {
            const b = document.createElement('button');
            b.textContent = label;
            b.style.cssText = toggleButtonStyle;
            b.onclick = () => { if (texts[v]) apply(v); };
            segBtns[v] = b;
            seg.appendChild(b);
        });

        const controls = document.createElement('span');
        controls.style.cssText = 'display:flex;align-items:center;gap:12px;';
        const outputSeg = document.createElement('span');
        outputSeg.style.cssText = 'display:flex;background:#15537f;border-radius:4px;padding:2px;';
        const outputBtns = {};
        [[OUTPUT_COMPACT, '緊湊'], [OUTPUT_SPACIOUS, '寬鬆']].forEach(([spacing, label]) => {
            const b = document.createElement('button');
            b.textContent = label;
            b.style.cssText = toggleButtonStyle;
            b.onclick = () => {
                if (spacing === output) return;
                setOutputPref(spacing);
                run();
            };
            outputBtns[spacing] = b;
            outputSeg.appendChild(b);
        });
        controls.appendChild(outputSeg);
        controls.appendChild(seg);

        header.appendChild(title);
        header.appendChild(controls);

        const content = document.createElement('div');
        content.id = 'lab-summary-text';

        // 兩種呈現共用等寬字型，約 64 字後換行。
        function apply(v) {
            view = v;
            setViewPref(v);
            box.style.width = 'min(64ch,calc(100vw - 40px))';
            content.style.cssText = [
                'padding:10px 14px', 'background:#f7f7f7',
                'max-height:70vh', 'overflow:auto',
                'font-family:Consolas,"Courier New",monospace',
                'font-size:12.5px', 'line-height:1.5',
                'white-space:pre-wrap', 'overflow-wrap:anywhere',
                'tab-size:4',
            ].join(';');
            content.textContent = texts[v];
            Object.entries(segBtns).forEach(([k, b]) => {
                const on = k === v;
                b.style.background = on ? '#fff' : 'transparent';
                b.style.color = on ? '#1a6fa8' : '#bcd7ee';
                b.disabled = !texts[k];
                b.style.cursor = texts[k] ? 'pointer' : 'not-allowed';
            });
            Object.entries(outputBtns).forEach(([k, b]) => {
                const on = k === output;
                b.style.background = on ? '#fff' : 'transparent';
                b.style.color = on ? '#1a6fa8' : '#bcd7ee';
            });
        }

        const toolbar = document.createElement('div');
        toolbar.style.cssText = 'padding:6px 12px 10px;background:#f7f7f7;display:flex;gap:8px;';

        const copyBtn = document.createElement('button');
        copyBtn.textContent = '複製';
        copyBtn.style.cssText = 'padding:3px 14px;border:1px solid #ccc;border-radius:4px;cursor:pointer;background:#fff;font-size:12px;';
        copyBtn.onclick = () => {
            navigator.clipboard.writeText(texts[view]).then(
                () => { copyBtn.textContent = '已複製 ✓'; setTimeout(() => copyBtn.textContent = '複製', 1500); },
                () => { copyBtn.textContent = '複製失敗'; }
            );
        };

        const closeBtn = document.createElement('button');
        closeBtn.textContent = '關閉';
        closeBtn.style.cssText = 'padding:3px 14px;border:1px solid #ccc;border-radius:4px;cursor:pointer;background:#fff;font-size:12px;';
        closeBtn.onclick = () => box.remove();

        toolbar.appendChild(copyBtn);
        toolbar.appendChild(closeBtn);
        box.appendChild(header);
        box.appendChild(content);
        box.appendChild(toolbar);
        apply(view);
        document.body.appendChild(box);
    }

    function addButton() {
        if (!document.body) { setTimeout(addButton, 100); return; }

        const btn = document.createElement('button');
        btn.id = 'lab-summary-btn';
        btn.textContent = '整理檢驗';
        btn.style.cssText = [
            'position:fixed', 'bottom:45px', 'right:60px', 'z-index:999999',
            'padding:6px 14px', 'background:#e67e22', 'color:#fff',
            'border:none', 'border-radius:4px', 'cursor:pointer',
            'font-family:sans-serif', 'font-weight:bold', 'font-size:13px',
        ].join(';');
        btn.onclick = run;
        document.body.appendChild(btn);
    }

    window.PNLabSummary = {
        // 檢驗帳本用：項目名正規化成表格欄位名、欄位屬於哪一組、菌名與結果的縮寫
        names: {
            normalize: (raw) => normalizeName(String(raw || '')),
            groupOf: (col) => { const g = BLOOD_GROUPS.find(([, a, b]) => a.includes(col) || b.includes(col)); return g ? g[0] : 'Others'; },
            abbrGenus: (t) => abbrGenus(String(t || '')),
            abbrValue: (t) => abbrValue(String(t || '')),
        },
        compute: (doc) => withOutputPref(OUTPUT_COMPACT, () => computeReport(VIEW_TABLE, doc)),
        structured: (doc, sex) => {
            __pnwCap = null;
            patientSex = sex === 'M' || sex === 'F' ? sex : '';
            const text = withOutputPref(OUTPUT_COMPACT, () => computeReport(VIEW_TABLE, doc));
            const cap = __pnwCap; __pnwCap = null;
            const pack = (dates, data) => ({
                dates: (dates || []).slice(),
                items: Object.keys(data || {}).map((name) => ({
                    name,
                    vals: data[name].slice(),
                    unit: (data[name].map((v, i) => (getStoreMeta(data, name, i) || {}).unit).find(Boolean)) || '',
                    ref: (data[name].map((v, i) => (getStoreMeta(data, name, i) || {}).ref).find(Boolean)) || '',
                    level: data[name].map((v, i) => (v ? levelOf({ name, val: v, ref: (getStoreMeta(data, name, i) || {}).ref }) : null)),
                })),
            });
            return {
                text: typeof text === 'string' ? text : '',
                blood: cap ? pack(cap.dates, cap.data) : null,
                special: cap && cap.specialGroups ? Object.fromEntries(Object.entries(cap.specialGroups).map(([k, g]) => [k, pack(g.dates, g.data)])) : {},
                groups: BLOOD_GROUPS.map(([t, a, b]) => [t, [...a, ...b]]),
                others: OTHERS.slice(), attach: Object.assign({}, ATTACH),
                // 特殊分組的欄位順序（和文字輸出同一張表）；Urine 自己有排法，不在這裡
                specialOrder: Object.fromEntries(Object.keys((cap && cap.specialGroups) || {}).filter((k) => k !== 'Urine').map((k) => [k,
                    (k === 'CSF' ? CSF_ORDER : k === 'Stool' ? STOOL_ORDER : k === 'V gas' ? VGAS_ORDER : (k === 'A gas' || k === 'Gas') ? AGAS_ORDER : FLUID_ORDER).slice()])),
            };
        },
    };
})();

// ---- src/workspace/his.js ----
// Progress note 工作畫面的資料層（唯讀）。在病程頁（InsertProgressNoteContent.aspx）執行，
// 只發查詢請求，不按任何會寫入病歷的按鈕。各來源的網址與格式見 README 與 batch.js。
const PNW_HIS = (() => {
  'use strict';
  const ORIGIN = location.origin;
  const base = ORIGIN + '/WebApplication/InPatient/';
  const SVC = base + 'Ward/ProgressNoteControl/Service/';
  const opt = { credentials: 'same-origin' };
  const DAY = 86400000;
  const two = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}/${two(d.getMonth() + 1)}/${two(d.getDate())}`;
  const txt = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const parse = (html) => new DOMParser().parseFromString(html, 'text/html');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const tsOf = (s) => {
    const m = String(s || '').match(/(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:[\sT]+(\d{1,2}):(\d{2}))?/);
    return m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)).getTime() : NaN;
  };
  const dayStart = (ms) => new Date(new Date(ms).setHours(0, 0, 0, 0)).getTime();
  // HTML 轉成保留換行的文字（admission note 的 HTMLTable 用）：放在畫面外量 innerText
  function htmlText(html) {
    const box = document.createElement('div');
    box.style.cssText = 'position:absolute;left:-99999px;top:0;width:900px;white-space:normal';
    box.innerHTML = String(html || '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, '');
    document.body.appendChild(box);
    const t = box.innerText;
    box.remove();
    return t;
  }
  const dec = (s) => [['A0010 0111', "'"], ['A0011 1100', '<'], ['A0011 1110', '>'], ['A0010 0110', '&'], ['A0101 1111', '_'], ['A0000 0000', ','], ['A0000 0001', '+']]
    .reduce((a, [e, r]) => a.split(e).join(r), String(s ?? ''));

  /** 從病程頁的網址與標題讀出這位病人 */
  function context() {
    const q = new URLSearchParams(location.search);
    const param = (name) => { for (const [k, v] of q) if (k.toLowerCase() === name.toLowerCase()) return v; return ''; };
    const title = document.title || '';
    const acct = param('AccountIDSE');
    let personId = param('PersonID');
    if (!personId) {
      const ck = document.cookie.split('; ').find((c) => c.startsWith('Page_Session_InPatientPatientListSessionKey=')) || '';
      ck.slice(ck.indexOf('=') + 1).split('&').forEach((part) => {
        const i = part.indexOf('=');
        if (i < 0 || !/^Pat\d+$/.test(part.slice(0, i))) return;
        let v = part.slice(i + 1).replace(/%u([0-9a-f]{4})/gi, (m, h) => String.fromCharCode(parseInt(h, 16)));
        try { v = decodeURIComponent(v.replace(/\+/g, ' ')); } catch (e) { /* 保留原字串 */ }
        const id = (v.split('|')[1] || '').split('_');
        if (id.length >= 4 && id[id.length - 1].trim() === acct) personId = id.slice(2, -1).join('_').trim();
      });
    }
    const bed = title.match(/床[:：]\s*\w+-(\w+)\s*-(\d+)-(\d+)/) || [];
    const who = title.match(/-([^(-]+)\(([MF]),(\d{4}\/\d{2}\/\d{2}),([^)]*)\)\s*(\d{6,8})/) || [];
    return {
      SESSION: param('SESSION'), acct, personId,
      chart: who[5] || (title.match(/\)\s*(\d{6,8})\b/) || [])[1] || '',
      name: (who[1] || '').trim(), sex: who[2] || '', age: who[4] || '',
      ward: bed[1] || '', bed: bed[1] ? `${bed[1]}-${bed[2]}-${bed[3]}` : '',
      adm: (title.match(/入[:：]\s*(\d{4}\/\d{2}\/\d{2})/) || [])[1] || '',
    };
  }

  async function getHtml(url, init) {
    const res = await fetch(url, { ...opt, ...init });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    if (/login/i.test(new URL(res.url).pathname)) throw new Error('登入逾時，請重新登入');
    const buf = await res.arrayBuffer();
    let cs = ((res.headers.get('content-type') || '').match(/charset=([\w-]+)/i) || [])[1];
    if (!cs) cs = (new TextDecoder('latin1').decode(buf.slice(0, 3000)).match(/charset=["']?([\w-]+)/i) || [])[1] || 'utf-8';
    let html;
    try { html = new TextDecoder(cs).decode(buf); } catch (e) { html = new TextDecoder('utf-8').decode(buf); }
    return { html, url: res.url };
  }
  async function postJson(url, body) {
    const res = await fetch(url, { ...opt, method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Requested-With': 'XMLHttpRequest' }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(url.split('/').pop() + ' HTTP ' + res.status);
    let v = JSON.parse(await res.text());
    if (v && typeof v === 'object' && 'd' in v) v = v.d;
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { /* 純字串 */ } }
    return v;
  }
  // WebForms postback：保留 hidden/text/select，不帶任何按鈕；radio/checkbox 只帶已勾的
  function formBody(doc, target, extra) {
    const form = doc.querySelector('form');
    if (!form || !form.querySelector('input[name="__VIEWSTATE"]')) throw new Error('讀不到表單');
    const body = new URLSearchParams();
    for (const el of form.querySelectorAll('input,textarea,select')) {
      if (!el.name || el.disabled || ['submit', 'button', 'image', 'reset', 'file'].includes(el.type)) continue;
      if (['checkbox', 'radio'].includes(el.type) && !el.hasAttribute('checked')) continue;
      if (el.tagName === 'SELECT') { const o = el.querySelector('option[selected]') || el.querySelector('option'); if (o) body.append(el.name, o.value); continue; }
      body.append(el.name, el.tagName === 'TEXTAREA' ? el.textContent : (el.getAttribute('value') ?? (el.type === 'checkbox' ? 'on' : '')));
    }
    body.set('__EVENTTARGET', target); body.set('__EVENTARGUMENT', '');
    for (const [k, v] of Object.entries(extra || {})) body.set(k, v);
    return { body, action: form.getAttribute('action') || '' };
  }
  const postForm = (url, body) => getHtml(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: body.toString() });
  // 伺服器靠「最後載入的頁面」記住病人的端點（管路、體重）要排隊
  let chain = Promise.resolve();
  const serial = (fn) => { const job = chain.then(fn, fn); chain = job.catch(() => {}); return job; };

  function sources(P) {
    const now = new Date();
    const outer = async (datatype) => {
      const v = await postJson(SVC + 'OuterData.asmx/GetOuterDataTable', { jsonstring: JSON.stringify({ AccountIdse: P.acct, PersonId: P.personId, ChartNo: P.chart, DeptCode: '', EmpDeptCode: '' }), datatype });
      return (v && v.Html) || '';
    };

    /* ---------- note 清單與內文 ---------- */
    const NOTE_TYPES = ['progress', 'weekly', 'onservice', 'offservice', 'admission', 'transfer'];
    const NOTE_TITLE = /^\s*(weekly|progress|on.?service|off.?service|transfer|admission)/i;
    async function notes(limit = 12) {
      const list = await postJson(SVC + 'Notes.asmx/GetMoreData', { jsonstring: JSON.stringify({
        ChartNo: P.chart, AccountNo: P.acct, LoginHospCode: 'T0', LoginEmpNo: '', _OnlyLatestVersion: 'Y', _IsShowWithoutCancel: 'Y',
        SortingType: 'desc', SessionKey: '', PatientClass: '', FullURLTitle: '', _DTStart: P.adm || ymd(new Date((+new Date()) - 30 * DAY)), _DTEnd: ymd(new Date((+new Date()) + DAY)),
      }) });
      if (!Array.isArray(list)) throw new Error('note 清單格式不符');
      const type = (n) => String(n.NoteType || '').toLowerCase().replace(/[\s_-]+/g, '');
      return list.map((n) => ({ seq: n.CaseSeqNo, ver: n.Version, type: type(n), rawType: n.NoteType, title: dec(n.HandleFullName), ms: tsOf(n.InsertDateTimeFullString) }))
        .filter((n) => Number.isFinite(n.ms) && (NOTE_TYPES.includes(n.type) || (n.type === 'blank' && NOTE_TITLE.test(n.title))))
        .slice(0, limit);
    }
    async function noteText(n) {
      if (n.type === 'admission') return '';
      const c = await postJson(SVC + 'Notes.asmx/GetNoteContent', { jsonstring: JSON.stringify({ AccountIdse: P.acct, CaseSeqNo: n.seq, Version: n.ver, StrInDate: P.adm ? P.adm + ' 00:00' : '', HospCode: 'T0', EmpNo: '', Status: '' }), notetype: n.rawType });
      return [dec(c && c.Content), dec(c && c.BriefSummary)].filter((s) => s.trim()).join('\n\n').replace(/\r/g, '');
    }
    /** 整篇 note 的文字（交班用）：結構化 note 另外接上 PAP；admission note 是 HTML 表格，轉成文字。和 ntuh-progress-writer 的 batch.js 同一套查詢 */
    const PAP_METHOD = { progress: 'GetProgressNotePAP', weekly: 'GetWeeklySummaryPAP', onservice: 'GetOnServicePAP', offservice: 'GetOffServicePAP' };
    async function noteFull(n) {
      if (n.type === 'admission') {
        const c = await postJson(SVC + 'Notes.asmx/GetNoteTableContent', { jsonstring: JSON.stringify({ AccountIdse: P.acct, CaseSeqNo: n.seq, Version: n.ver, EmpNo: '', EmrDocCode: '', CompleteFlag: '' }), notetype: 'admission' });
        return htmlText(dec(c && c.HTMLTable)).trim();
      }
      let text = await noteText(n);
      const m = PAP_METHOD[n.type];
      if (m) {
        try {
          const pap = await postJson(SVC + 'PAP.asmx/' + m, { jsonstring: JSON.stringify({ AccountNo: P.acct, SeqNo: n.seq, Version: n.ver }), notetype: n.rawType });
          const lines = (Array.isArray(pap) ? pap : []).flatMap((r, i) => [
            ...(r.Problem || []).map((x) => `#${i + 1} ${dec(x)}`), ...(r.Assessment || []).map((x) => `  A: ${dec(x)}`), ...(r.Plan || []).map((x) => `  P: ${dec(x)}`)]);
          if (lines.length) text += '\n\n[PAP]\n' + lines.join('\n');
        } catch (e) { text += '\n\n⚠ PAP 讀取失敗：' + ((e && e.message) || e); }
      }
      return text.replace(/\r/g, '').trim();
    }
    /** 一篇 note 拆開的各部分（全病房交班單用）：content、brief、PAP 每列的 problem／assessment／plan；admission note 是 HTML 轉成的文字 */
    async function noteParts(n) {
      if (n.type === 'admission') return { content: await noteFull(n), brief: '', pap: [] };
      const c = await postJson(SVC + 'Notes.asmx/GetNoteContent', { jsonstring: JSON.stringify({ AccountIdse: P.acct, CaseSeqNo: n.seq, Version: n.ver, StrInDate: P.adm ? P.adm + ' 00:00' : '', HospCode: 'T0', EmpNo: '', Status: '' }), notetype: n.rawType });
      const out = { content: dec(c && c.Content).replace(/\r/g, ''), brief: dec(c && c.BriefSummary).replace(/\r/g, ''), pap: [] };
      const m = PAP_METHOD[n.type];
      if (m) {
        const pap = await postJson(SVC + 'PAP.asmx/' + m, { jsonstring: JSON.stringify({ AccountNo: P.acct, SeqNo: n.seq, Version: n.ver }), notetype: n.rawType });
        out.pap = (Array.isArray(pap) ? pap : []).map((r) => ({ problem: (r.Problem || []).map(dec).join('\n').replace(/\r/g, ''), assessment: (r.Assessment || []).map(dec).join('\n').replace(/\r/g, ''), plan: (r.Plan || []).map(dec).join('\n').replace(/\r/g, '') }));
      }
      return out;
    }
    /** 左上角的筆記：病程頁裡 tblNoteBookList 的每一列，內容用 GetNoteContent 讀（note 清單查不到筆記）。
     *  只讀：下載病程頁的 HTML 再解析，不在畫面上打開。2026-12-06 在 HIS 看過格式 */
    async function notebooks() {
      const { html } = await getHtml(`${base}Ward/InsertProgressNoteContent.aspx?SESSION=${encodeURIComponent(P.SESSION)}&AccountIDSE=${encodeURIComponent(P.acct)}&PersonID=${encodeURIComponent(P.personId)}`);
      const t = parse(html).getElementById('tblNoteBookList');
      if (!t) throw new Error('病程頁沒有筆記清單');
      const rows = [...t.querySelectorAll('tr[caseseqno]')].filter((r) => r.getAttribute('caseseqno'));
      if (rows.some((r) => r.getAttribute('accountno') !== String(P.acct))) throw new Error('筆記清單與病人不符，已丟棄');
      const out = [];
      // 一次讀 3 則（每個請求都帶病人識別與筆記編號，不會拿錯）
      let k = 0;
      const work = async () => { while (k < rows.length) {
        const i = k++, r = rows[i];
        const cells = [...r.querySelectorAll('td')].filter((c) => !/display:\s*none/i.test(c.getAttribute('style') || '')).map(txt).filter(Boolean);
        const n = { seq: r.getAttribute('caseseqno'), ver: r.getAttribute('version'), rawType: r.getAttribute('notetype') || 'blank', title: cells[cells.length - 1] || '', ms: tsOf(r.getAttribute('insertdatetime')) };
        const c = await postJson(SVC + 'Notes.asmx/GetNoteContent', { jsonstring: JSON.stringify({ AccountIdse: P.acct, CaseSeqNo: n.seq, Version: n.ver, StrInDate: P.adm ? P.adm + ' 00:00' : '', HospCode: 'T0', EmpNo: '', Status: '' }), notetype: n.rawType });
        n.text = [dec(c && c.Content), dec(c && c.BriefSummary)].filter((s) => s.trim()).join('\n\n').replace(/\r/g, '');
        out[i] = n;
      } };
      await Promise.all([work(), work(), work()]);
      return out.sort((a, b) => b.ms - a.ms);
    }
    /** 飲食：Ward/DoctorDietMain.aspx 的現行供餐醫令（和 ntuh-progress-writer 的 batch.js 同一套） */
    async function diet() {
      const { html } = await getHtml(`${base}Ward/DoctorDietMain.aspx?SESSION=${encodeURIComponent(P.SESSION)}&PatClass=I&AccountIDSE=${encodeURIComponent(P.acct)}&PersonID=${encodeURIComponent(P.personId)}&Hosp=T0&Seed=&EMRPop=Y`);
      const tb = parse(html).getElementById('NTUHWeb1_dgValidDietOrder');
      if (!tb) return [];
      const dataRows = [...tb.rows].filter((r) => /tableText/i.test(r.className));
      const isYellow = (r) => /yellow/i.test(r.style.backgroundColor || '') || /yellow/i.test(r.getAttribute('bgcolor') || '');
      const use = dataRows.some(isYellow) ? dataRows.filter(isYellow) : dataRows;
      return use.map((r) => {
        const c = [...r.cells].map(txt);
        const detail = c[11] || '', parts = [];
        const get = (re) => ((detail.match(re) || [])[1] || '').trim();
        const supp = get(/營養品:\s*([^;；]+)/), conc = get(/濃度:\s*([^熱禁營額]+)/), cal = get(/熱量:\s*(\d+)/), salt = get(/額外加鹽:\s*([^禁營;；]+)/), avoid = get(/禁忌:\s*([^;；營]+)/);
        if (supp) parts.push(supp); if (conc) parts.push('濃度' + conc); if (cal) parts.push('熱量' + cal); if (salt) parts.push('加鹽' + salt); if (avoid) parts.push('禁' + avoid);
        const line = [(c[2] || '').replace(/\([^)]*管路[^)]*\)/, '').trim(), c[3] || ''].filter(Boolean).join(' ');
        return line + (parts.length ? ' (' + parts.join(', ') + ')' : '');
      }).filter(Boolean);
    }
    /** 最新一篇 progress 類 note（含 admission）：{ n, text }，沒有就 null */
    async function latestNote() {
      const list = await notes();
      if (!list.length) return null;
      return { n: list[0], text: await noteFull(list[0]) };
    }

    /* ---------- 生命徵象 ---------- */
    async function vitalsOuter() {
      const doc = parse(await outer('vitalsign'));
      let rows = [...doc.querySelectorAll('[id$="_Content"]')].map(txt);
      if (!rows.length) rows = [...doc.querySelectorAll('tr')].map(txt);
      const by = new Map();
      for (const t of rows) {
        const ms = tsOf(t);
        if (!Number.isFinite(ms) || ms < (+new Date()) - 40 * DAY) continue;
        if (!by.has(ms)) by.set(ms, { t: ms });
        const r = by.get(ms);
        let m;
        if ((m = t.match(/\bT:\s*([\d.]+)/))) r.temp = +m[1];
        if ((m = t.match(/\bP:\s*(\d+)/))) r.hr = +m[1];
        if ((m = t.match(/\bR:\s*(\d+)/))) r.rr = +m[1];
        if ((m = t.match(/BP:\s*(\d+)\s*\/\s*(\d+)(?:\s*\(\s*(\d+)\s*\))?/))) { r.sys = +m[1]; r.dia = +m[2]; if (m[3]) r.map = +m[3]; }
        if ((m = t.match(/SpO2:\s*(\d+)\s*%(?:\(([^)]*)\))?/i))) { r.spo2 = +m[1]; r.o2 = (m[2] || '').replace(/,\s*$/, ''); }
        if ((m = t.match(/Pain score:\s*(\d+)/i))) r.pain = +m[1];
      }
      return [...by.values()].filter((r) => (r.temp > 30 && r.temp < 45) || r.hr || r.sys || r.spo2 || r.rr).sort((a, b) => a.t - b.t);
    }

    /* ---------- I/O 總表（護理日 08:00–07:59） ---------- */
    async function io(spanDays) {
      const url = `${base}Nursing/Estimate_IO_Summery.aspx?AccountIDSE=${encodeURIComponent(P.acct)}&SESSION=${encodeURIComponent(P.SESSION)}`;
      const num = (s) => { const n = parseFloat(String(s).replace(/,/g, '')); return Number.isFinite(n) ? n : 0; };
      const tableOf = (doc) => {
        const mark = [...doc.querySelectorAll('td,th,span,label,a')].find((e) => /IO類別統計表/.test(e.textContent) && e.textContent.length < 60);
        return mark ? mark.closest('table') : null;
      };
      const days = new Map(), items = new Map();
      const day = (ms) => { if (!days.has(ms)) days.set(ms, { ms, shifts: {}, partial: true }); return days.get(ms); };
      function read(doc) {
        const t = tableOf(doc);
        const q = tsOf((doc.querySelector('[id$="tbx_QueryDate"]') || {}).getAttribute?.('value'));
        if (!t || !Number.isFinite(q) || /查無資料/.test(t.textContent) || t.rows.length < 3) return false;
        // 10 個數值欄：前天 白/小夜｜大夜/合計（屬前天的護理日）、昨天 白/小夜｜大夜/合計、今天 白/小夜
        const nd = [q - 2 * DAY, q - DAY, q].map(dayStart);
        const slot = [[0, 'd'], [0, 'e'], [0, 'n'], [0, 'total'], [1, 'd'], [1, 'e'], [1, 'n'], [1, 'total'], [2, 'd'], [2, 'e']];
        const body = [...t.rows].slice(2).map((r) => [...r.cells]).filter((c) => txt(c[0]) && c.length >= 11);
        const iIn = body.findIndex((c) => txt(c[0]) === '輸入合計');
        body.forEach((c, idx) => {
          const name = txt(c[0]);
          const vals = c.slice(1, 11).map((x) => num(txt(x)));
          const sum = name === '輸入合計' ? 'in' : name === '輸出合計' ? 'out' : /淨差/.test(name) ? 'net' : null;
          const kind = iIn >= 0 && idx < iIn ? 'in' : 'out';
          slot.forEach(([di, key], i) => {
            const d = day(nd[di]);
            if (sum) {
              if (key === 'total') { d[sum] = vals[i]; d.partial = false; } else { d.shifts[key] = d.shifts[key] || {}; d.shifts[key][sum] = vals[i]; }
            } else {
              const id = kind + '|' + name;
              if (!items.has(id)) items.set(id, { name, kind, by: {} });
              const it = items.get(id);
              it.by[nd[di]] = it.by[nd[di]] || {};
              it.by[nd[di]][key] = vals[i];
            }
          });
        });
        return true;
      }
      let { html, url: u } = await getHtml(url);
      let doc = parse(html);
      if (/查無資料/.test((tableOf(doc) || doc.body).textContent) && !doc.querySelector('[id$="cbItemCodeStatistic"]')) return { days: [], items: [] };
      const cb = doc.querySelector('[id$="cbItemCodeStatistic"]');
      const dateBox = doc.querySelector('[id$="tbx_QueryDate"]');
      if (!cb || !dateBox) throw new Error('I/O 總表頁面格式改變');
      const act = (d) => new URL(d.querySelector('form').getAttribute('action') || url, u).href;
      // 切到「種類統計表」，一條引流管一列
      let fb = formBody(doc, cb.name, { [cb.name]: 'on' });
      doc = parse((await postForm(act(doc), fb.body)).html);
      read(doc);
      // 每次查詢給 3 個護理日；往回每 2 天查一次，直到涵蓋要的天數（最多 30 天）
      const lastBack = Math.max(4, Math.min(30, spanDays || 7) - 3);
      for (let back = 2; back <= lastBack; back += 2) {
        const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
        fb = formBody(doc, dateBox.name, { [dateBox.name]: ymd(d), [cb.name]: 'on' });
        doc = parse((await postForm(act(doc), fb.body)).html);
        if (!read(doc)) break;
      }
      const list = [...days.values()].sort((a, b) => a.ms - b.ms).map((d) => {
        if (d.partial) {
          const s = Object.values(d.shifts);
          d.in = s.reduce((n, x) => n + (x.in || 0), 0); d.out = s.reduce((n, x) => n + (x.out || 0), 0); d.net = d.in - d.out;
        }
        d.in = d.in || 0; d.out = d.out || 0; d.net = d.net ?? d.in - d.out;
        return d;
      }).filter((d) => d.ms <= dayStart(now.getTime()));
      const tot = (it, ms, partial) => { const b = it.by[ms] || {}; return partial ? (b.d || 0) + (b.e || 0) + (b.n || 0) : (b.total ?? (b.d || 0) + (b.e || 0) + (b.n || 0)); };
      return { days: list, items: [...items.values()].map((it) => ({ name: it.name, kind: it.kind, vals: list.map((d) => tot(it, d.ms, d.partial)) })).filter((it) => it.vals.some((v) => v)) };
    }

    /* ---------- 檢驗（含培養與藥敏） ---------- */
    // 報告頁一個檢體一個 logInGroup：科室、單號、檢體、採檢、最後報告，後面接一張 DetailedSheet
    // summary 只用 Lab 科室的檢體做（病原科室的整個檢體、其他科室裡的 HIV／梅毒這類項目先拿掉），
    // 病原由檢驗帳本（PNLedger）照單號寫，培養不會再被分到 Lab
    // opts.pathoDays：培養與病原檢驗要抓多遠（工作畫面抓到入院，[Pathogen] 用）。Lab 的表格與帳本的 Lab 檢體照舊只到 days，
    // 比 days 早的檢體只留病原的部分（使用者 2026-12-14）
    async function labs(days, opts) {
      const labSpan = Math.max(14, Math.min(120, Math.round(days || 14)));
      const span = Math.max(labSpan, Math.min(120, Math.round((opts && opts.pathoDays) || 0)));
      const labFrom = dayStart((+new Date()) - (labSpan - 1) * DAY);
      const url = `${ORIGIN}/WebApplication/ElectronicMedicalReportViewer/MedicalReportContent.aspx?SESSION=${encodeURIComponent(P.SESSION)}&PatClass=I&WardCode=${encodeURIComponent(P.ward)}&ChartNo=${encodeURIComponent(P.chart)}&HospitalCode=T0&Seed=&IntervalDay=-${span - 1}`;
      const doc = parse((await getHtml(url)).html);
      const L0 = window.PNLedger, dep0 = { pathoKey: window.PNLab && window.PNLab.pathoKey };
      const specimens = specimensOf(doc).map((s) => (!(s.t < labFrom) || !L0 || L0.isPathoSpec(s.dept) ? s : { ...s, items: s.items.filter((it) => L0.isPathoItem(it.name, dep0)) })).filter((s) => s.items.length);
      const labDoc = window.PNLedger ? labOnly(doc, labFrom) : doc;
      const s = window.PNLabSummary ? window.PNLabSummary.structured(labDoc, P.sex) : null;
      return { summary: s, micro: micro(doc), specimens };
    }
    const sheetOf = (head) => {
      let sheet = head.nextElementSibling;
      while (sheet && !(sheet.tagName === 'TABLE' && /DetailedSheet/.test(sheet.className))) { if (/logInGroup/.test(sheet.className || '')) return null; sheet = sheet.nextElementSibling; }
      return sheet;
    };
    const sheetRows = (sheet) => (sheet ? [...sheet.querySelectorAll('tbody tr')].filter((r) => r.cells.length >= 2 && txt(r.cells[0]) && txt(r.cells[0]) !== '檢驗項目') : []);
    function specimensOf(doc) {
      return [...doc.querySelectorAll('div.logInGroup')].map((head) => {
        const h = txt(head);
        return {
          dept: (h.match(/科室:\s*(\S+)/) || [])[1] || '', no: (h.match(/No:\s*(\S+)/) || [])[1] || '',
          spec: (h.match(/No:\S+\s+(.*?)\s*採檢/) || [])[1] || txt(head.querySelector('.dlSpecimenName')),
          t: tsOf((h.match(/採檢:\s*([\d/]+\s+[\d:]+)/) || [])[1]), login: tsOf((h.match(/登入:\s*([\d/]+\s+[\d:]+)/) || [])[1]),
          rep: tsOf((h.match(/最後報告:\s*([\d/]+\s+[\d:]+)/) || [])[1]),
          items: sheetRows(sheetOf(head)).map((r) => { const c = [...r.cells].map(txt); return { name: c[0], val: c[1] || '', unit: c[2] || '', ref: c[3] || '', remark: c[4] || '' }; }),
        };
      });
    }
    // 拿掉病原的報告頁複本：病原科室的檢體整段刪掉（標頭到下一個標頭之前），其他科室只刪病原項目那幾列
    function labOnly(doc, labFrom) {
      const L = window.PNLedger, PL = window.PNLab;
      const dep = { pathoKey: PL && PL.pathoKey };
      const copy = doc.cloneNode(true);
      for (const head of [...copy.querySelectorAll('div.logInGroup')]) {
        const dept = (txt(head).match(/科室:\s*(\S+)/) || [])[1] || '';
        const sheet = sheetOf(head);
        // 比 Lab 的範圍早的檢體：整段不放進 Lab 表格（只為了病原才抓這麼遠）
        let drop = L.isPathoSpec(dept) || tsOf((txt(head).match(/採檢:\s*([\d/]+\s+[\d:]+)/) || [])[1]) < labFrom;
        if (!drop && sheet) {
          const rs = sheetRows(sheet), bad = rs.filter((r) => L.isPathoItem(txt(r.cells[0]), dep));
          bad.forEach((r) => r.remove());
          drop = bad.length > 0 && bad.length === rs.length;
        }
        if (!drop) continue;
        for (let n = head.nextElementSibling; n && !/logInGroup/.test(n.className || '');) { const next = n.nextElementSibling; n.remove(); n = next; }
        head.remove();
      }
      return copy;
    }
    const MICRO_RE = /Culture|ID\+DS|ID C\.|ID Campy|Anaerobic|Gram'?s|AF Stain|AFS|Fung|KOH|India ink|screening/i;
    const STAIN_RE = /Gram'?s|Stain|KOH|India ink/i;
    function micro(doc) {
      const out = [];
      for (const head of doc.querySelectorAll('div.logInGroup')) {
        let sheet = head.nextElementSibling;
        while (sheet && !(sheet.tagName === 'TABLE' && /DetailedSheet/.test(sheet.className))) { if (/logInGroup/.test(sheet.className || '')) { sheet = null; break; } sheet = sheet.nextElementSibling; }
        if (!sheet) continue;
        const rows = [...sheet.querySelectorAll('tbody tr')].map((r) => [...r.cells].map(txt)).filter((c) => c.length >= 2 && c[0] && c[0] !== '檢驗項目');
        if (!rows.some((c) => MICRO_RE.test(c[0]))) continue;
        const h = txt(head);
        const spec = txt(head.querySelector('.dlSpecimenName')) || (h.match(/No:\S+\s+(.*?)\s*採檢/) || [])[1] || '';
        const e = { no: (h.match(/No:\s*(\S+)/) || [])[1] || '', spec, t: tsOf((h.match(/採檢:\s*([\d/]+\s+[\d:]+)/) || [])[1]), reported: tsOf((h.match(/最後報告:\s*([\d/]+\s+[\d:]+)/) || [])[1]), stain: [], orgs: [], neg: [], prelim: false, sens: [] };
        for (const c of rows) {
          const [name, val, , ref, remark] = c;
          if (!MICRO_RE.test(name)) continue;
          if (/待確認/.test(remark || '')) e.prelim = true;
          if (STAIN_RE.test(name)) { if (!/Epithelial|PMN|Mononuclear/i.test(val)) e.stain.push(val); continue; }
          const flat = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
          const isNeg = /no growth|no aerobic\s+pathogen|no anaerobic\s+pathogen|^Undetectable$|^Negative$|^No Fungus$|normal flora|mixed flora/i.test(val) || /^No\s/i.test(val) || (!!ref && flat(val) === flat(ref));
          const mark = ['Carbapenem-resistant', 'ESBL', 'MRSA', 'VRE', 'MDR'].find((k) => (remark || '').includes(k));
          if (isNeg) e.neg.push(val); else e.orgs.push({ item: name, name: val.replace(/Multiple colonial morphotypes present[;,]\s*/i, ''), mark: mark === 'Carbapenem-resistant' ? 'CR' : mark || '' });
        }
        const ab = sheet.nextElementSibling;
        if (ab && ab.tagName === 'TABLE' && /labAntiBiotic/.test(ab.className)) {
          const groups = [...ab.rows[0].cells].slice(1).map((c) => txt(c));
          const drugs = [...ab.rows].slice(2).map((r) => [...r.cells].map(txt)).filter((c) => c[0]);
          groups.forEach((g, gi) => {
            const list = drugs.map((c) => { const [code, ...rest] = c[0].split(':'); return { code: code.trim(), drug: (rest.join(':') || code).trim(), sir: (c[1 + gi * 3] || '').trim(), mic: (c[2 + gi * 3] || '').trim(), note: (c[3 + gi * 3] || '').trim() }; }).filter((x) => x.sir || x.mic);
            const org = e.orgs.filter((o) => o.item === g).map((o) => o.name).join(' / ') || (e.orgs.length === 1 ? e.orgs[0].name : g);
            if (list.length) e.sens.push({ item: g, org, list });
          });
        }
        out.push(e);
      }
      return out.sort((a, b) => b.t - a.t);
    }

    /* ---------- 未發送檢驗進度 ---------- */
    async function pending() {
      const qs = new URLSearchParams({ SESSION: P.SESSION, hfdChartNo: P.chart, hfdPatName: '', hdfHospData: P.chart + '_T0', Personid: P.personId });
      const doc = parse((await getHtml(`${ORIGIN}/WebApplication/ElectronicMedicalReportViewer/ExternalPage/UnConfirmedLabReportOpen.aspx?${qs}`)).html);
      const out = [];
      for (const t of doc.querySelectorAll('table')) {
        if (t.querySelector('table') || !t.rows.length || t.rows[0].cells.length < 3 || !/檢驗項目/.test(t.rows[0].textContent)) continue;
        let headText = '';
        for (let n = t.previousSibling; n && !(n.nodeType === 1 && n.tagName === 'TABLE'); n = n.previousSibling) headText = (n.textContent || '') + ' ' + headText;
        if (!/登記/.test(headText)) headText = txt(t.parentElement).split('檢驗項目')[0];
        headText = headText.replace(/\s+/g, ' ');
        const reg = (headText.match(/登記:\s*([\d/]+\s+[\d:]+)/g) || []).pop() || '';
        out.push({
          dept: ((headText.match(/科室:\s*(\S+)/g) || []).pop() || '').replace(/^科室:\s*/, ''),
          t: tsOf(reg), spec: ((headText.match(/檢體:\s*(.+?)\s*科室:/g) || []).pop() || '').replace(/^檢體:\s*|\s*科室:$/g, ''),
          no: ((headText.match(/No:\s*(\S+)/g) || []).pop() || '').replace(/^No:\s*/, ''),
          items: [...new Map([...t.rows].slice(1).map((r) => [...r.cells].map(txt)).filter((c) => c[0]).map((c) => [c[0].replace(/\s*#\d+$/, ''), { name: c[0].replace(/\s*#\d+$/, ''), spec: c[1] || '', state: (c[2] || '').replace(/\(.*$/, '') }])).values()],
        });
      }
      return out.filter((e) => e.items.length).sort((a, b) => b.t - a.t);
    }

    /* ---------- 用藥：今日現行處方＋PRN 實際給藥＋每一筆給藥紀錄 ---------- */
    const realTs = (v0) => { const v = tsOf(v0); return Number.isFinite(v) && v > 946684800000 ? v : null; };
    // 給藥紀錄 Disposition 的代碼（0 是已給；和 ntuh-progress-writer 的 batch.js 同一份）
    const MAR_REASONS = ['', '拒絕', '檢查或手術', '暫停', '不適用', 'NPO', '外出自服', '缺藥', '睡覺', '提早給藥', '點滴續用', '其他藥品輸注中', '病人/照顧者表示已服藥', '病人/照顧者表示未服藥且已提醒服用'];
    // 2026-12-16 在 HIS 看過的格式（AsynchronousProcessHandler.ashx 的 XML）：
    //   ActiveDrugs > Pattern：24 個字元，第 h 個是 1 表示 h 點有排給藥（PRN、AS ORDER 是空的；有時比 24 短，後面補 0）
    //   ActiveDrugs > MAR > DrugGivenList：每種藥每天 24 格（每小時一格），IDSE 是 0 的是空格；
    //     有簽的那格：Hour＝排定的時段、ConfirmGiveDrugTime＝實際簽的時間、Disposition＝0 已給／其他是未給的原因（MAR_REASONS）
    //   自備藥：GenericName 是「自備藥」（藥師沒有核對，VerifyStatus 是空的）
    // recs：每一筆有簽的給藥紀錄 { id, day, ms（排定時段）, at（實際簽的時間）, given, reason, dose, remark }
    // sched：每種藥每天排定的時段 { id, day, hours }
    async function mar(fromMs) {
      const g = (el, k) => el.querySelector(':scope > ' + k)?.textContent?.trim() || '';
      const days = [];
      const first = Math.max(dayStart(fromMs || (+new Date())), dayStart((+new Date())) - 4 * DAY);
      for (let d = new Date(first); d.getTime() <= now.getTime(); d.setDate(d.getDate() + 1)) days.push(new Date(d));
      const given = [], recs = [], sched = []; let today = [];
      const hoursOf = (p) => (/^[01]+$/.test(p) ? [...p.padEnd(24, '0').slice(0, 24)].map((c, h) => (c === '1' ? h : -1)).filter((h) => h >= 0) : []);
      for (const d of days) {
        const qs = new URLSearchParams({ Mode: 'Query', AccountIDSE: P.acct, Personid: P.personId, Year: String(d.getFullYear()), Month: two(d.getMonth() + 1), Day: two(d.getDate()) });
        const res = await fetch(`${base}Ward/AsynchronousProcessHandler.ashx?${qs}`, opt);
        if (!res.ok) throw new Error('給藥紀錄 HTTP ' + res.status);
        const x = new DOMParser().parseFromString(await res.text(), 'text/xml');
        if (x.documentElement.localName !== 'ObjectSerializer') throw new Error('給藥紀錄格式不符');
        const drugs = [...x.querySelectorAll('Today > ActiveDrugs')].filter((el) => g(el, 'IsEmer') !== 'Y');
        if (d.toDateString() === now.toDateString()) {
          today = drugs.filter((el) => g(el, 'OrderStatus') !== 'D').map((el) => ({
            id: g(el, 'PhrOrderIdse'), name: g(el, 'TradeEngNameComplex') || g(el, 'TradeEngName'), generic: g(el, 'GenericName'),
            dose: (g(el, 'DoseAndUnit') || g(el, 'OrderDose') + ' ' + g(el, 'DoseUnit')).replace(/<[^>]*>[\s\S]*$/, '').trim(), route: g(el, 'RouteCode'), freq: g(el, 'RepeatPatternCode'),
            start: realTs(g(el, 'StartDateTime')) || realTs(g(el, 'StartDateTimeShowHH').replace(/(\d{4}\/\d{2}\/\d{2})\s+(\d{1,2})$/, '$1 $2:00')), end: realTs(g(el, 'EndDateTime')), special: g(el, 'SpecialOrder').replace(/^特殊醫囑:\s*/, ''),
            atc: [...el.querySelectorAll(':scope > DrugATCCodes > string')].map((s) => s.textContent.trim()).filter(Boolean),
          })).map((x) => ({ ...x, self: x.generic === '自備藥' || /^\s*\[自備藥\]/.test(x.name) }));
        }
        const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
        for (const el of drugs) {
          const freq = g(el, 'RepeatPatternCode'), id = g(el, 'PhrOrderIdse');
          const hours = hoursOf(g(el, 'Pattern'));
          if (hours.length && g(el, 'OrderStatus') !== 'D') sched.push({ id, day, hours });
          for (const r of el.querySelectorAll('MAR > DrugGivenList')) {
            const disp = g(r, 'Disposition');
            if (g(r, 'IDSE') === '0' || disp === 'Deleted') continue;
            const ms = new Date(d.getFullYear(), d.getMonth(), d.getDate(), +g(r, 'Hour') || 0, +g(r, 'Minute') || 0).getTime();
            const at = realTs(g(r, 'ConfirmGiveDrugTime'));
            const dose = (g(r, 'OrderDoseUsed') || g(el, 'OrderDose')) + g(el, 'DoseUnit');
            recs.push({ id, day, ms, at, given: disp === '0', reason: disp === '0' ? '' : (MAR_REASONS[+disp] || disp || '?'), dose, remark: g(r, 'Remark') });
            if (disp !== '0' || !/PRN|STAT|^ST$|ONCE/i.test(freq)) continue;
            given.push({ ms: at || ms, id, name: g(el, 'TradeEngNameComplex') || g(el, 'TradeEngName'), dose, freq, route: g(el, 'RouteCode') });
          }
        }
      }
      const seen = new Set();
      today = today.filter((x) => { const k = `${x.name}|${x.dose}|${x.freq}|${x.route}`; if (seen.has(k)) return false; seen.add(k); return true; });
      return { today, given: given.sort((a, b) => a.ms - b.ms), recs: recs.sort((a, b) => a.ms - b.ms), sched, from: first };
    }

    /* ---------- 抗生素日程（藥歷，近 31 天） ---------- */
    const NOT_ABX = /plaquenil|hydroxychloroquine|salazine|sulfasalazine|salazopyrin|mesalazine|mesalamine|pentasa|asacol/i;
    function abxBrand(full) {
      // 「Minocycline (HCl) (Menocik Inj 100 mg/vial)」：鹽類的括號不是商品名，先拿掉（使用者 2026-12-09）
      let s = String(full || '').replace(/^\s*\[自備藥\]\s*/, '').replace(/[（(]\s*管\s*\d+\s*[）)]/g, ' ').replace(/\(\s*as\b[^)]*\)/gi, ' ')
        .replace(/\(\s*(?:HCl|2HCl|di-?hydrochloride|hydrochloride|sodium|Na|disodium|potassium|K|calcium|Ca|sulfate|sulphate|mesylate|maleate|citrate|phosphate|acetate|lactobionate|ethylsuccinate|stearate|hyclate|pivoxil|axetil|besylate|tartrate|succinate|(?:mono|tri)hydrate)\s*\)/gi, ' ');
      const q = s.indexOf('('); if (q >= 0) s = s.slice(q + 1);
      const toks = s.replace(/[()（）]/g, ' ').trim().split(/\s+/);
      for (const t of toks) { if (!t || /^[一-鿿㐀-䶿]/.test(t) || /^\d/.test(t)) continue; return t.replace(/[,;]+$/, ''); }
      return toks.find(Boolean) || s.trim();
    }
    async function abx() {
      const url = `${ORIGIN}/WebApplication/OtherIndependentProj/MedicationHistory/Default.aspx?SESSION=${encodeURIComponent(P.SESSION)}&PersonID=${encodeURIComponent(P.personId)}`;
      let doc = parse((await getHtml(url)).html);
      const query = (d) => {
        const form = d.querySelector('form');
        const btn = d.querySelector('[id$="_btnQuery"]'), anti = d.querySelector('[id$="_ckbAntibiotics"]');
        const date = d.querySelector('[id$="_txbStartDate"]'), days = d.querySelector('[id$="_txbDays"]');
        const types = [...d.querySelectorAll('input[id*="_cblPatientType_"]')];
        if (!form || !btn || !anti || !date || !days || !types.length || !form.querySelector('input[name="__VIEWSTATE"]')) throw new Error('藥歷查詢表單讀不到');
        const body = new URLSearchParams();
        for (const el of form.querySelectorAll('input')) {
          if (!el.name || el.disabled || ['submit', 'button', 'checkbox', 'radio'].includes(el.type)) continue;
          body.append(el.name, el.getAttribute('value') ?? '');
        }
        body.set('__EVENTTARGET', ''); body.set('__EVENTARGUMENT', '');
        // 從今天往回查：至少 31 天；住院比較久就查到入院日再往前 14 天（入院前的急診留觀），上限 400 天
        const admMs = tsOf(P.adm ? P.adm + ' 00:00' : '');
        const back = Number.isFinite(admMs) ? Math.ceil((now.getTime() - admMs) / DAY) + 14 : 31;
        body.set(date.name, ymd(now)); body.set(days.name, String(Math.max(31, Math.min(400, back))));
        for (const el of types) body.set(el.name, el.getAttribute('value') ?? 'on');
        const all = d.querySelector('[id$="_ckbPatientTypeAll"]'); if (all) body.set(all.name, all.getAttribute('value') ?? 'on');
        body.set(anti.name, anti.getAttribute('value') ?? 'on'); body.set(btn.name, btn.getAttribute('value') ?? '');
        return body;
      };
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        doc = parse((await getHtml(url, { method: 'POST', body: query(doc) })).html);
        const sel = [...doc.querySelectorAll('input[type="checkbox"][checked]')].filter((el) => /_ckb/.test(el.id) && !/_ckbPatientTypeAll$/.test(el.id));
        ok = sel.length === 1 && sel[0].id.endsWith('_ckbAntibiotics');
      }
      if (!ok) throw new Error('藥歷未套用抗生素分類');
      const tb = doc.querySelector('[id$="_grvData"]');
      if (!tb) {
        if (txt(doc.querySelector('[id$="_lblMessage"]')).includes('查無')) return [];
        throw new Error('藥歷結果表讀不到');
      }
      const H = [...tb.rows[0].cells].map(txt);
      const [iStart, iStop, iName, iContent] = ['開始日', '停用日', '藥名', '處方內容'].map((n) => H.indexOf(n));
      if ([iStart, iStop, iName, iContent].some((i) => i < 0)) throw new Error('藥歷欄位格式改變');
      const today = dayStart(now.getTime());
      // 急診留觀時開的抗生素（藥歷類別「急」）算進這次住院：入院前那段急診一路接到入院日的才算，
      // 每一筆急診列的停用日不早於目前急診起點的前一天就往前延（使用者 2026-12-09：急診 12/05 開的 Tatumcef 寫成 12/07-）。
      // 更早另一次急診（中間回家過）不算；門診列不收
      const rowsAll = [...tb.rows].slice(1).map((tr) => ({ tr, type: txt(tr.cells[0]), s: tsOf(txt(tr.cells[iStart])), st: tsOf(txt(tr.cells[iStop])) }));
      const admDay = dayStart(tsOf(P.adm ? P.adm + ' 00:00' : ''));
      let edFrom = admDay;
      if (Number.isFinite(admDay)) {
        for (let moved = true; moved;) {
          moved = false;
          for (const r of rowsAll) {
            if (r.type !== '急' || !Number.isFinite(r.s) || dayStart(r.s) >= edFrom) continue;
            if ((Number.isFinite(r.st) ? dayStart(r.st) : today) >= edFrom - DAY) { edFrom = dayStart(r.s); moved = true; }
          }
        }
      }
      const groups = new Map();
      for (const { tr, type, s, st } of rowsAll) {
        if (type !== '住' && !(type === '急' && Number.isFinite(edFrom) && dayStart(s) >= edFrom)) continue;
        if (!Number.isFinite(s) || s > today) continue;
        const raw = txt(tr.cells[iName]);
        // 藥歷的「抗生素」分類也有風濕免疫、IBD 用的藥（Plaquenil、Salazine），不算抗生素（使用者 2026-12-09）
        if (NOT_ABX.test(raw)) continue;
        const brand = abxBrand(raw);
        const name = (brand && !/^\d/.test(brand) ? brand : raw.split('(')[0].trim()).slice(0, 40);
        if (!groups.has(name)) groups.set(name, []);
        groups.get(name).push({ s, e: Number.isFinite(st) ? st : null, generic: raw.split('(')[0].trim(), rx: txt(tr.cells[iContent]) });
      }
      // 同一個藥照時間切成幾段療程：停藥後隔了一整天以上才又開，就是新的一段（11/01–11/10、11/25–12/02 寫兩行），
      // 不再用最早的開始日接最晚的停用日
      const courses = [];
      for (const [name, os] of groups) {
        let cur = null;
        for (const o of os.slice().sort((a, b) => a.s - b.s)) {
          const open = o.e === null || o.e >= today;
          if (cur && (cur.open || dayStart(o.s) - dayStart(cur.e) <= DAY)) { cur.os.push(o); if (open) cur.open = true; else cur.e = Math.max(cur.e, o.e); }
          else { cur = { name, os: [o], open, e: open ? -Infinity : o.e }; courses.push(cur); }
        }
      }
      // 劑量與頻率取哪一筆：療程裡有常規醫囑就取最新的常規醫囑，STAT／ONCE 這種單次追加的不取
      // （使用者 2026-12-09：打了好幾天的療程頻率卻寫 STAT、ONCE，因為最後一筆剛好是追加的單次）。
      // 整段都是單次醫囑（例如洗腎病人每次透析開一次 Vancomycin ONCE）就寫最新那筆，後面加「×次數」
      const ONE_TIME = /(?:^|\s)(?:STAT|ONCE|ST|NOW)(?:\s|$)/i;
      // 「2000 mg IV Q8H keep 流速:100mL/時」「… in NS 100 mL」：稀釋與流速不寫（使用者 2026-12-09，工作畫面的帶入與交班單共用）
      // 「750 mg IF QOD in 無 keep …」的「in 無」、口服藥尾巴的給藥天數「1 cap PO TID 5天」也不寫
      const doseOf = (rx) => rx.replace(/\s*for\s.*$/i, '').replace(/\s*分\s*\d+\s*天.*$/, '')
        .replace(/[\s,;，、]*(?:\bkeep\b|\bin\s+(?:NS|N\/S|D5W|G5W|Water)\b|\bin\s*無|流速).*$/i, '').replace(/\s+\d+\s*天\s*$/, '').replace(/\s+/g, ' ').trim().slice(0, 60);
      return courses.map(({ name, os }) => {
        const live = os.filter((o) => o.e === null || o.e >= today);
        const pool = live.length ? live : os;
        const regular = pool.filter((o) => !ONE_TIME.test(o.rx));
        const regAll = os.filter((o) => !ONE_TIME.test(o.rx));
        const byNew = (list) => list.slice().sort((a, b) => b.s - a.s)[0];
        const newest = byNew(regular.length ? regular : regAll.length ? regAll : pool);
        const onceOnly = !regAll.length && os.length > 1;
        return {
          name, generic: newest.generic, start: Math.min(...os.map((o) => o.s)), end: live.length ? null : Math.max(...os.map((o) => o.e)),
          dose: doseOf(newest.rx) + (onceOnly ? ` ×${os.length}` : ''),
        };
      }).sort((a, b) => (a.end === null) === (b.end === null) ? b.start - a.start : a.end === null ? -1 : 1);
    }

    /* ---------- 醫囑變更 ---------- */
    async function orders() {
      const url = `${base}Nursing/WorkList_OrderCheck.aspx?SESSION=${encodeURIComponent(P.SESSION)}&PatClass=I&AccountIDSE=${encodeURIComponent(P.acct)}&PersonID=${encodeURIComponent(P.personId)}&Hosp=T0&Seed=&EMRPop=Y`;
      let { html, url: u } = await getHtml(url); let doc = parse(html);
      const checked = (d) => (d.querySelector('input[type="radio"][name$="rbl_SignStatus"][checked]') || {}).value;
      if (checked(doc) !== 'A') {
        const all = doc.querySelector('input[type="radio"][name$="rbl_SignStatus"][value="A"]');
        if (!all) throw new Error('醫囑簽收頁讀不到「全部」選項');
        const idx = (all.id.match(/_(\d+)$/) || [])[1];
        const { body, action } = formBody(doc, `${all.name}$${idx}`, { [all.name]: 'A' });
        ({ html } = await getHtml(new URL(action, u).href, { method: 'POST', body })); doc = parse(html);
        if (checked(doc) !== 'A') throw new Error('沒有切到「全部」');
      }
      const acct = txt(doc.querySelector('[id$="lbl_CaseNo"]')) || txt(doc.querySelector('[id$="lblCaseNo"]'));
      if (acct && acct !== P.acct) throw new Error('醫囑簽收頁與病人不符，已丟棄');
      const tb = doc.querySelector('[id$="gv_OrderList"]'); if (!tb) return { items: [], rows: [] };
      const head = tb.querySelector('thead tr') || tb.rows[0];
      const H = [...head.cells].map((c) => txt(c).replace(/\s+/g, '')); const col = (n) => H.indexOf(n);
      const [iType, iAct, iStart, iEnd, iName] = ['類別', '狀態', '起日', '迄日', '醫令名稱'].map(col);
      const items = [], rows = [];
      for (const tr of tb.querySelectorAll('tr')) {
        if (tr === head || tr.querySelector('th')) continue;
        const c = tr.cells, title = tr.getAttribute('title') || '';
        if (c.length !== H.length) continue;
        const om = title.match(/開立日\s*[:：]\s*(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/);
        const cell = c[iName].cloneNode(true); for (const b of cell.querySelectorAll('b')) b.before(' ');
        const name = txt(cell).replace(/\s*計價別\s*[:：].*$/, '');
        const sd = (iStart >= 0 && txt(c[iStart]).match(/^(?:\d{4}\/)?(\d{1,2})\/(\d{1,2})/)) || (om && [null, om[1], om[2]]);
        // orderDay／at：開立日（滑鼠停留說明裡的「開立日」）。影像改開時用來判斷哪一張是最後開的、寫哪一天
        if (sd) rows.push({ type: iType >= 0 ? txt(c[iType]) : '', act: txt(c[iAct]), startDay: +sd[1] * 100 + +sd[2], startMd: `${sd[1].padStart(2, '0')}/${sd[2].padStart(2, '0')}`, name,
          orderDay: om ? +om[1] * 100 + +om[2] : null, at: om ? (+om[1] * 100 + +om[2]) * 1440 + +om[3] * 60 + +om[4] : NaN });
        if (!om) continue;
        const sm = title.match(/簽收日\s*[:：]\s*(\d{4})\/(\d{1,2})/);
        const y = sm ? +sm[1] - (+om[1] > +sm[2] ? 1 : 0) : now.getFullYear();
        let ms = new Date(y, om[1] - 1, +om[2], +om[3], +om[4]).getTime(); if (!sm && ms > (+new Date())) ms = new Date(y - 1, om[1] - 1, +om[2], +om[3], +om[4]).getTime();
        const end = iEnd >= 0 ? txt(c[iEnd]) : '';
        items.push({ ms, type: iType >= 0 ? txt(c[iType]) : '', act: txt(c[iAct]), name, end: end && !/長期/.test(end) ? end : '' });
      }
      return { items: items.sort((a, b) => a.ms - b.ms), rows, paged: !!doc.querySelector('a[href*="Page$"]') };
    }

    /* ---------- 護理過程紀錄 ---------- */
    async function nursing() {
      const url = `${base}Nursing/NursingProgressNote.aspx?SESSION=${encodeURIComponent(P.SESSION)}&AccountIDSE=${encodeURIComponent(P.acct)}`;
      let { html, url: u } = await getHtml(url); let doc = parse(html);
      let grid = doc.querySelector('[id$="gv_List"]');
      if (!grid || grid.rows.length <= 1) {
        const lab = [...doc.querySelectorAll('label')].find((l) => /顯示紀錄/.test(l.textContent));
        const cb = lab && doc.getElementById(lab.getAttribute('for'));
        if (!cb) throw new Error('找不到「顯示紀錄」');
        const { body, action } = formBody(doc, cb.name, { [cb.name]: 'on' });
        ({ html } = await getHtml(new URL(action, u).href, { method: 'POST', body })); doc = parse(html);
        grid = doc.querySelector('[id$="gv_List"]');
      }
      if (!grid || grid.rows.length <= 1) return [];
      const out = [];
      for (const tr of [...grid.rows].slice(1)) {
        const c = [...tr.cells].map((x) => x.textContent.replace(/\s+/g, ' ').trim());
        const m = (c[0] || '').match(/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/); if (!m) continue;
        let ms = new Date(now.getFullYear(), m[1] - 1, +m[2], +m[3], +m[4]).getTime(); if (ms > (+new Date()) + DAY) ms = new Date(now.getFullYear() - 1, m[1] - 1, +m[2], +m[3], +m[4]).getTime();
        out.push({ ms, text: [c[1], c[2], c[3]].filter(Boolean).join('｜') });
      }
      return out.sort((a, b) => b.ms - a.ms);
    }

    /* ---------- 護理交班筆記（Ward/OffDutyNurV2.aspx 的 txbMsgNote，只讀） ---------- */
    async function handoff() {
      const { html } = await getHtml(`${base}Ward/OffDutyNurV2.aspx?SESSION=${encodeURIComponent(P.SESSION)}&InQuerySortMode=QByEmp&AccountIDSE=${encodeURIComponent(P.acct)}&Type=Nur`);
      const el = parse(html).querySelector('textarea[id$="txbMsgNote"]');
      if (!el) throw new Error('頁面沒有交班筆記欄');
      return el.textContent.replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
    }

    /* ---------- 影像報告 ---------- */
    async function pacs() {
      const doc = parse(await outer('pacs'));
      const out = [];
      for (const tr of doc.querySelectorAll('tbody tr')) {
        const content = [...tr.querySelectorAll('td')].map((td) => td.textContent).find((t) => t.includes('@@@'));
        if (!content) continue;
        const seg = content.split('@@@').map((s) => s.replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim());
        const ms = tsOf(seg[0]); if (!Number.isFinite(ms)) continue;
        const body = (seg[2] || seg[1] || '').trim();
        const imp = (body.match(/\b(?:impression|imp|conclusion)\b\s*[:：]\s*([\s\S]+)$/i) || body.match(/\bfindings?\b\s*[:：]\s*([\s\S]+)$/i) || [])[1] || '';
        out.push({ ms, title: seg[0].replace(/^\d{4}\/\d{2}\/\d{2}\s*/, '').replace(/\s*\(V\d+\)\s*$/, ''), body, imp: (imp.trim() || body).replace(/\s+/g, ' ') });
      }
      return out.sort((a, b) => b.ms - a.ms);
    }

    /* ---------- PACS 影像清單：實際做了哪些檢查（報告還沒發的也在） ---------- */
    // ElectronicMedicalReportViewer/PACSImageShowList.aspx（病房清單每列的「Pacs」）：欄位 病歷號／單號／檢查日（YYYYMMDD）／檢查名稱／儀器。
    // 只讀；網址帶 PersonID。2026-12-03 在 HIS 看過一位病人的清單格式
    async function pacsList(days = 30) {
      if (!P.personId) throw new Error('沒有 PersonID');
      const { html } = await getHtml(`${ORIGIN}/WebApplication/ElectronicMedicalReportViewer/PACSImageShowList.aspx?SESSION=${encodeURIComponent(P.SESSION)}&PersonID=${encodeURIComponent(P.personId)}&Seed=`);
      const doc = parse(html);
      const norm = (s) => txt(s).replace(/\s+/g, '');
      let out = null;
      for (const tb of doc.querySelectorAll('table')) {
        const head = [...tb.rows].find((r) => [...r.cells].some((c) => norm(c) === '檢查日') && [...r.cells].some((c) => norm(c) === '檢查名稱'));
        if (!head) continue;
        const H = [...head.cells].map(norm);
        const [iDay, iName, iMod, iChart] = ['檢查日', '檢查名稱', '儀器', '病歷號'].map((n) => H.indexOf(n));
        out = [];
        for (const tr of tb.rows) {
          if (tr === head || tr.cells.length !== H.length) continue;
          const m = txt(tr.cells[iDay]).match(/^(\d{4})(\d{2})(\d{2})$/);
          if (!m) continue;
          out.push({ ms: new Date(+m[1], +m[2] - 1, +m[3]).getTime(), name: txt(tr.cells[iName]), mod: iMod >= 0 ? txt(tr.cells[iMod]) : '', chart: iChart >= 0 ? txt(tr.cells[iChart]) : '' });
        }
        break;
      }
      if (!out) throw new Error('PACS 清單讀不到表格');
      if (P.chart && out.length && !out.some((x) => x.chart === P.chart) && !html.includes(P.chart)) throw new Error('PACS 清單與病人不符，已丟棄');
      const from = dayStart((+new Date()) - days * DAY);
      return out.filter((x) => x.ms >= from).sort((a, b) => b.ms - a.ms);
    }

    /* ---------- 管路、體重（伺服器記住目前病人，要排隊） ---------- */
    const tubes = () => serial(() => patientLock(async () => {
      await getHtml(`${base}Nursing/CatheterCare.aspx?session=${encodeURIComponent(P.SESSION)}&AccountIDSE=${encodeURIComponent(P.acct)}&PatClass=I`);
      const res = await fetch(`${base}Nursing/CatheterCare_Handler.aspx?aa=${(+new Date())}&mode=getCatheterRecord&catherStatus=UnRemovedOnly`, opt);
      const x = new DOMParser().parseFromString(await res.text(), 'text/xml');
      const tt = (n, t) => (n.getElementsByTagName(t)[0] || {}).textContent?.trim() || '';
      const decs = [...x.getElementsByTagName('decorate')];
      if (decs.some((d) => tt(d, 'caseno') !== String(P.acct))) throw new Error('管路資料與病人不符，已丟棄');
      return decs.map((d) => ({ name: tt(d, 'CatheterName'), since: tsOf(tt(d, 'CatheterInsertDateTime')) })).filter((s) => s.name && !/留置針|IV\s*Catheter/i.test(s.name));
    }));
    // 生命徵象頁的查詢介面：TPR、血壓、SpO2、體重都能指定日期範圍。
    // 不帶病人識別，伺服器回「最後載入 TPR 頁的病人」，所以要排隊
    // 生命徵象與管路的查詢都不帶病人識別（伺服器回「最後載入那一頁的病人」）。同一個瀏覽器開了兩位病人的分頁時，
    // 兩邊的「載入頁面→查詢」不能交錯，所以用跨分頁的 Web Lock 包起來（瀏覽器不支援就只剩同頁排隊）
    const patientLock = (fn) => (navigator.locks && navigator.locks.request ? navigator.locks.request('pnw-nursing-session', fn) : fn());
    // 生命徵象頁的其他欄位（2026-12-16 在 HIS 看過，畫面上的欄名＝Kind@Group）：
    //   昏迷指數 Coma@ComaIndex：「E@~sub~@4@~/sub~@M@~sub~@6@~/sub~@V@~sub~@T@~/sub~@」＝E4M6VT
    //   排便次數 VitalSign@StoolFrequencyYesterday：早上記「昨天」解了幾次，數字
    //   血糖 PatCondition@BloodSugar：「266(STAT)」，括號是時機（AC、PC、HS、STAT…）
    //   小便量 PatCondition@Urine：看過的病人都沒有紀錄，格式未確認，先取第一個數字
    // 這幾項是附加的：查不到（欄位不存在、格式不符）就略過，不影響 TPR 與血壓
    async function extraGroups(query, span) {
      const out = { gcs: [], stool: [], glu: [], urine: [], ok: [] };
      const tryQ = async (group, kind) => { try { const r = await query(group, span, kind); out.ok.push(group); return r; } catch (e) { return []; } };
      for (const r of await tryQ('ComaIndex', 'Coma')) {
        const v = r.v.replace(/@~\/?sub~@/g, '').replace(/\s+/g, '');
        const m = v.match(/E(\d)/i), mm = v.match(/M(\d)/i), vv = v.match(/V(\d|T|E|A)/i);
        if (!m && !mm && !vv) continue;
        const e = m ? +m[1] : null, mo = mm ? +mm[1] : null, ve = vv ? vv[1].toUpperCase() : null;
        const sum = e != null && mo != null && /^\d$/.test(ve || '') ? e + mo + +ve : null;
        out.gcs.push({ t: r.ms, e, v: ve, m: mo, sum, txt: `E${e ?? '?'}V${ve ?? '?'}M${mo ?? '?'}` });
      }
      for (const r of await tryQ('StoolFrequencyYesterday', 'VitalSign')) { const m = r.v.match(/\d+/); if (m) out.stool.push({ t: r.ms, n: +m[0], day: dayStart(r.ms) - DAY }); }
      for (const r of await tryQ('BloodSugar', 'PatCondition')) { const m = r.v.match(/^\s*(\d+(?:\.\d+)?)\s*(?:\(([^)]*)\))?/); if (m) out.glu.push({ t: r.ms, v: +m[1], tag: (m[2] || '').trim() }); else if (/HI|LO/i.test(r.v)) out.glu.push({ t: r.ms, v: /HI/i.test(r.v) ? 600 : 20, tag: r.v.trim().slice(0, 12), raw: true }); }
      for (const r of await tryQ('Urine', 'PatCondition')) { const m = r.v.match(/\d+(?:\.\d+)?/); out.urine.push({ t: r.ms, v: m ? +m[0] : null, raw: r.v.slice(0, 30) }); }
      return out;
    }
    const tpr = (days) => serial(() => patientLock(async () => {
      const span = Math.max(7, Math.min(60, Math.round(days || 7)));
      const tprUrl = `${base}Nursing/VitalSign_TPR.aspx?session=${encodeURIComponent(P.SESSION)}&AccountIDSE=${encodeURIComponent(P.acct)}`;
      const rangeStr = (d, hms) => `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}-${hms}`;
      const query = async (group, daysBack, kind = 'VitalSign') => {
        const n = new Date(); const from = new Date(n); from.setDate(from.getDate() - daysBack);
        const start = rangeStr(from, '00:00:00'), end = rangeStr(n, '23:59:59');
        const cur = `${n.getFullYear()}/${n.getMonth() + 1}/${n.getDate()} ${n.getHours()}:${n.getMinutes()}:${n.getSeconds()}`;
        const qs = `check=${encodeURIComponent(n.toString())}&SerialNo=undefined&RecordAreaID=${encodeURIComponent(`${kind}_${group}_${start}_${end}`)}&Kind=${kind}&Group=${group}`
          + `&StartDateTime=${encodeURIComponent(start)}&EndDateTime=${encodeURIComponent(end)}&CurrentDateTime=${encodeURIComponent(cur)}&Type=init`;
        const res = await fetch(`${base}Nursing/VitalSign_getPopupWindowData.aspx?${qs}`, opt);
        if (!res.ok) throw new Error('生命徵象 HTTP ' + res.status);
        const xml = await res.text();
        if (/^\s*並未將物件參考/.test(xml)) throw new Error('伺服器未鎖定病人');
        if (!new RegExp(`FieldGroup=['"]${group}['"]`).test(xml)) throw new Error('生命徵象資料格式不符');
        const recs = [];
        for (const m of xml.matchAll(/<TableRecordContent\b[^>]*>([\s\S]*?)<\/TableRecordContent>/g)) {
          const tag = (k) => { const x = m[1].match(new RegExp('<' + k + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + k + '>')); return x ? x[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim() : ''; };
          const ms = tsOf(tag('attTime')), st = tag('attStatus');
          if (Number.isFinite(ms) && !/^D/i.test(st)) recs.push({ ms, v: tag('attValue'), st, id: tag('attId') });
        }
        // 同一時間有多個版本時只留狀態 N（正常）的那筆
        const by = new Map();
        for (const r of recs) { const o = by.get(r.ms); if (!o || (o.st !== 'N' && r.st === 'N')) by.set(r.ms, r); }
        return [...by.values()].sort((x, y) => x.ms - y.ms);
      };
      const O2_EQUIP = { 1: 'N/C', 2: 'Mask', 3: 'NRM', 4: 'VCR', 5: 'HFNC', 6: 'Collar', 7: 'BiPAP' };
      const o2Device = async (id) => {
        // attId：VitalSign_SpO2_{區段起}_{區段迄}_{紀錄時間}_{序號}
        const [kind, group, a, b, cur, serial] = id.split('_');
        const qs = `check=${encodeURIComponent(new Date().toString())}&SerialNo=${encodeURIComponent(serial)}&RecordAreaID=${encodeURIComponent(`${kind}_${group}_${a}_${b}`)}&Kind=${kind}&Group=${group}`
          + `&StartDateTime=${encodeURIComponent(a)}&EndDateTime=${encodeURIComponent(b)}&CurrentDateTime=${encodeURIComponent(cur)}&Type=getdata`;
        const xml = await (await fetch(`${base}Nursing/VitalSign_getPopupWindowData.aspx?${qs}`, opt)).text();
        const m = xml.match(/OxygenSupplyEquipment_(\d+)['"]\s+ElementValue\s*=\s*['"]true['"]/);
        return m ? O2_EQUIP[m[1]] || '' : '';
      };
      await (await fetch(tprUrl, opt)).arrayBuffer();
      await (await fetch(`${base}Nursing/VitalSign_arrangeFieldGroupHandler.aspx?aa=${encodeURIComponent(new Date().toString())}`, opt)).text();
      const collect = async () => {
        const by = new Map();
        const at = (ms) => { if (!by.has(ms)) by.set(ms, { t: ms }); return by.get(ms); };
        for (const r of await query('TPR', span)) {
          const m = r.v.match(/^\s*([\d.]+)?\s*\/\s*(\d+)?\s*\/\s*(\d+)?/); if (!m) continue;
          const o = at(r.ms);
          if (m[1] && +m[1] > 30 && +m[1] < 45) o.temp = +m[1];
          if (m[2]) o.hr = +m[2];
          if (m[3]) o.rr = +m[3];
        }
        // 護理紀錄的血壓是「109/62(78)N--」，括號裡是 MAP
        for (const r of await query('BloodPressure', span)) { const m = r.v.match(/(\d+)\s*\/\s*(\d+)(?:\s*\(\s*(\d+)\s*\))?/); if (m) { const o = at(r.ms); o.sys = +m[1]; o.dia = +m[2]; if (m[3]) o.map = +m[3]; } }
        const sp = [];
        for (const r of await query('SpO2', span)) { const m = r.v.match(/(\d+)\s*%(?:\(([^)]*)\))?/); if (m) { const o = at(r.ms); o.spo2 = +m[1]; o.o2 = (m[2] || '').replace(/-%|,?-L|,\s*$/g, ''); sp.push({ o, id: r.id }); } }
        // 「供氧設備」（Cannula、Mask、HFNC…）只在單筆明細裡：跟原生頁點開一筆紀錄一樣用 Type=getdata 查（只讀）。
        // 一筆一個請求太多，所以只查「數字跟前一筆不一樣」的那筆（還有最後一筆），同樣數字的後續紀錄沿用同一個設備
        // （數字沒變、只換設備的情況就看不出來）。最多 60 筆、4 個一起查；查不到就只用數字
        const norm = (s) => String(s || '').replace(/(\d)\.0(?=\D|$)/g, '$1');
        const runs = [];
        sp.forEach((x, i) => {
          if (!x.o.o2) return;
          const prev = sp[i - 1];
          if (!prev || norm(prev.o.o2) !== norm(x.o.o2) || !runs.length) runs.push([x]); else runs[runs.length - 1].push(x);
        });
        const need = runs.map((r) => r[0]).filter((x) => x.id.split('_').length === 6);
        const lastRec = sp.filter((x) => x.o.o2).pop();
        if (lastRec && !need.includes(lastRec) && lastRec.id.split('_').length === 6) need.push(lastRec);
        const ask = need.slice(-60);
        let k = 0;
        const worker = async () => { while (k < ask.length) { const x = ask[k++]; try { const d = await o2Device(x.id); if (d) x.dev = d; } catch (e) { /* 只用數字 */ } } };
        await Promise.all([worker(), worker(), worker(), worker()]);
        // 一段的第一筆沒勾設備（常見）就再查那段的最後一筆
        const more = runs.filter((r) => r.length > 1 && !r[0].dev && !r[r.length - 1].dev && r[r.length - 1].id.split('_').length === 6).map((r) => r[r.length - 1]).slice(-30);
        ask.splice(0, ask.length, ...more); k = 0;
        await Promise.all([worker(), worker(), worker(), worker()]);
        // 段內沿用：前面沒查到的，用這段裡第一個查到的設備
        for (const r of runs) { let d = (r.find((x) => x.dev) || {}).dev || ''; for (const x of r) { if (x.dev) d = x.dev; if (d) x.o.o2dev = d; } }
        const weights = (await query('PhysicalWeight', Math.max(14, span))).map((r) => ({ ms: r.ms, kg: parseFloat(r.v) })).filter((r) => r.kg > 0);
        return { vitals: [...by.values()].sort((x, y) => x.t - y.t), weights, extra: await extraGroups(query, span) };
      };
      try { return await collect(); } catch (e) { if (!/未鎖定病人/.test(String(e && e.message))) throw e; }
      // 這個登入階段還沒開過生命徵象頁時，上面的查詢會回「並未將物件參考…」。
      // 跟批次腳本一樣：用隱藏 iframe 把 TPR 頁完整載入一次（只是開頁面，不送出任何東西），再查一次
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const fr = document.createElement('iframe');
      fr.style.cssText = 'position:fixed;left:-3000px;top:0;width:1200px;height:900px;visibility:hidden';
      fr.setAttribute('aria-hidden', 'true'); fr.tabIndex = -1;
      fr.src = tprUrl;
      try {
        document.body.appendChild(fr);
        const t0 = (+new Date());
        for (;;) {
          await sleep(300);
          let ready = false;
          try { const d = fr.contentDocument; ready = !!(d && d.readyState === 'complete' && d.body && d.body.innerHTML.length > 1000); } catch (e) { /* 載入中 */ }
          if (ready) break;
          if ((+new Date()) - t0 > 20000) throw new Error('生命徵象頁載入逾時');
        }
        // 頁面載完後，它自己的程式還要再跟伺服器要幾次資料才算初始化完成：每秒重試，最多 8 次
        let last;
        for (let i = 0; i < 8; i++) {
          await sleep(i ? 1000 : 800);
          try { return await collect(); } catch (e) { if (!/未鎖定病人/.test(String(e && e.message))) throw e; last = e; }
        }
        throw last;
      } finally { fr.remove(); }
    }));

    return { notes, noteText, noteFull, noteParts, notebooks, diet, latestNote, pacsList, tpr, vitalsOuter, io, labs, pending, mar, abx, orders, nursing, handoff, pacs, tubes };
  }

  /** 檢驗帳本：labsV＝sources().labs() 的結果，pendingV＝pending()（失敗時給 null），orderRows＝orders().rows（失敗時 null） */
  function ledger(labsV, pendingV, orderRows, now, admMs) {
    const L = window.PNLedger, PL = window.PNLab, LS = window.PNLabSummary;
    if (!L || !PL || !labsV || !labsV.specimens) return null;
    const N = (LS && LS.names) || {};
    const led = L.build({
      specimens: labsV.specimens, pending: pendingV || null, orders: orderRows || null, now, adm: admMs,
      deps: { pathoKey: PL.pathoKey, panelCol: PL.panelCol, pathoLabel: PL.pathoLabel, normalize: N.normalize, groupOf: N.groupOf, abbrGenus: N.abbrGenus, abbrValue: N.abbrValue },
    });
    return L.checkLab(led, labsV.summary && labsV.summary.text, labsV.specimens);
  }

  return { context, sources, tsOf, dayStart, DAY, ledger };
})();
if (typeof window !== 'undefined') window.PNW_HIS = PNW_HIS;

const PNW_CSS = ":host {\n  all: initial;\n  --shell: #0f3540; --shell-2: #1a4855; --shell-line: #2c5b68; --on-shell: #eef5f6; --on-shell-dim: #b3cbd0;\n  --ground: #e6ecec; --panel: #ffffff; --head: #f1f5f5; --line: #cfd9da; --line-soft: #e4eaeb;\n  --ink: #12282e; --ink-2: #41585f; --ink-3: #5a7078;\n  --accent: #0b6676; --accent-ink: #084c58; --accent-bg: #dceef1; --since: #eaf5f6;\n  --hi: #ad1f2d; --hi-bg: #fde6e8; --lo: #1a59a0; --lo-bg: #e1edfa;\n  --ok: #1c6f37; --ok-bg: #dff2e3; --warn: #7d5200; --warn-bg: #fbecc8; --mute-bg: #e9eeee;\n  --ui: \"Segoe UI Variable Text\", \"Segoe UI\", \"Microsoft JhengHei UI\", \"PingFang TC\", system-ui, sans-serif;\n  --ease: cubic-bezier(.16, 1, .3, 1);\n}\n*, *::before, *::after { box-sizing: border-box; }\n* { scrollbar-width: thin; scrollbar-color: #b4c3c6 transparent; }\n::selection { background: #b9dfe6; color: var(--ink); }\nbutton, select { font: inherit; color: inherit; cursor: pointer; }\n:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; border-radius: 3px; }\nh2, p, ul { margin: 0; padding: 0; }\nul { list-style: none; }\n.ic { width: 16px; height: 16px; flex: none; }\n\n.dock {\n  position: fixed; top: 0; right: 0; bottom: 0; width: var(--dock-w, 1220px); z-index: 2147483000;\n  display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: auto auto auto auto minmax(0, 1fr);\n  background: var(--ground); color: var(--ink); border-left: 1px solid #7f979c;\n  font: 13px/1.45 var(--ui); font-variant-numeric: tabular-nums; -webkit-font-smoothing: antialiased; text-align: left;\n}\n.dock[hidden] { display: none; }\n.reopen {\n  position: fixed; right: 0; top: 40%; z-index: 2147483000; writing-mode: vertical-rl;\n  padding: 10px 5px; border: 0; border-radius: 6px 0 0 6px; background: var(--shell); color: var(--on-shell); font: 600 13px var(--ui); letter-spacing: .1em;\n}\n.reopen[hidden] { display: none; }\n\n/* 工具列 */\n.bar { display: flex; align-items: center; gap: 10px; height: 38px; min-width: 0; padding: 0 8px 0 12px; background: var(--shell); color: var(--on-shell); white-space: nowrap; }\n.bar > * { flex: none; }\n.bar :focus-visible { outline-color: #9fe0ea; }\n.bar b { font-size: 14px; font-weight: 650; }\n.bar .dim { color: var(--on-shell-dim); font-size: 12px; }\n.bar .status { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--on-shell-dim); font-size: 12.5px; }\n.bar .status.done { color: #c9f1c9; font-weight: 600; }\n.bar .status.warn { color: #ffd98a; font-weight: 600; }\n.bar select { height: 26px; max-width: 210px; border: 1px solid var(--shell-line); border-radius: 5px; background: var(--shell-2); color: var(--on-shell); font-size: 12.5px; padding: 0 4px; }\n.seg { display: flex; border: 1px solid var(--shell-line); border-radius: 5px; overflow: hidden; }\n.seg button { border: 0; background: none; color: var(--on-shell-dim); padding: 3px 9px; font-size: 12.5px; }\n.seg button + button { border-left: 1px solid var(--shell-line); }\n.seg button:hover { color: var(--on-shell); background: var(--shell-2); }\n.seg button[aria-pressed=\"true\"] { background: var(--on-shell); color: var(--shell); font-weight: 600; }\n.bar-btn { display: flex; align-items: center; gap: 5px; height: 26px; padding: 0 8px; border: 1px solid var(--shell-line); border-radius: 5px; background: none; color: var(--on-shell); font-size: 12.5px; }\n.bar-btn:hover { background: var(--shell-2); }\n.bar-btn[aria-pressed=\"true\"] { background: var(--shell-2); border-color: #5d8d99; }\n\n/* 時間軸 */\n.tl { display: grid; grid-template-columns: 224px minmax(0, 1fr); align-items: start; background: var(--panel); border-bottom: 1px solid var(--line); overflow-y: auto; overflow-x: hidden; }\n.tl-legend { background: var(--head); border-right: 1px solid var(--line); }\n.tl-leg { display: flex; align-items: center; gap: 7px; padding: 0 6px 0 10px; border-top: 1px solid var(--line-soft); white-space: nowrap; overflow: hidden; }\n.tl-leg:first-child { border-top: 0; }\n.tl-leg .n { width: 38px; color: var(--ink-2); font-size: 12px; flex: none; }\n.tl-leg .v { font-size: 14px; font-weight: 650; }\n.tl-leg .v.hi { color: var(--hi); }\n.tl-leg .v.lo { color: var(--lo); }\n.tl-leg .s { color: var(--ink-3); font-size: 12px; overflow: hidden; text-overflow: ellipsis; }\n.tl-leg.abx { flex-direction: column; align-items: stretch; justify-content: center; gap: 0; padding-top: 2px; }\n.tl-leg.abx div { display: flex; gap: 8px; height: 17px; align-items: center; font-size: 12px; overflow: hidden; }\n.tl-leg.abx b { font-weight: 600; overflow: hidden; text-overflow: ellipsis; }\n.tl-leg.axis { justify-content: space-between; color: var(--ink-3); font-size: 12px; }\n.tl-leg .ib { margin-left: auto; }\n.tl-leg.wrap { flex-wrap: wrap; align-content: center; row-gap: 1px; column-gap: 6px; }\n.tl-leg.wrap .s { flex: 1 1 0; min-width: 0; }\n.tl-leg .sub { flex-basis: 100%; padding-left: 45px; color: var(--ink-3); font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; }\n.tl-leg .v small { font-size: 12px; font-weight: 600; }\n/* 嚴重度：1 黃、2 橘、3 紅（NEWS2 的分段） */\n.tl-leg .v.sv1 { color: #8a6200; }\n.tl-leg .v.sv2 { color: #b34a00; }\n.tl-leg .v.sv3 { color: var(--hi); }\n.tl-leg .d { font-size: 11.5px; color: var(--ink-3); font-variant-numeric: tabular-nums; flex: none; }\n.tl-leg .d.big { color: #fff; background: var(--hi); border-radius: 3px; padding: 0 4px; font-weight: 700; }\n.tl-leg .v.nv { min-width: 20px; text-align: center; border-radius: 3px; padding: 0 4px; }\n.tl-leg .v.nv.n0 { background: var(--mute-bg); color: var(--ink-2); }\n.tl-leg .v.nv.n1 { background: #fbe7a6; color: #6b4b00; }\n.tl-leg .v.nv.n2 { background: #f6a86a; color: #4a1d00; }\n.tl-leg .v.nv.n3 { background: var(--hi); color: #fff; }\n.tl-leg .v.o2v { font-size: 13px; overflow: hidden; text-overflow: ellipsis; max-width: 150px; }\n.tl-leg .v.o2v.o0 { color: var(--ink-2); font-weight: 600; }\n.tl-leg .v.o2v.o3, .tl-leg .v.o2v.o4 { color: var(--hi); }\n.tl-leg .fev { flex-basis: 100%; color: var(--ink-3); font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; }\n.tl-leg .fev.hi { color: var(--hi); font-weight: 600; }\n.tl-plot { position: relative; min-width: 0; }\n#tlSvg { display: block; width: 100%; }\n#tlSvg text { font-family: var(--ui); font-size: 11px; fill: var(--ink-3); font-variant-numeric: tabular-nums; }\n.tl-since { fill: var(--since); }\n.tl-sep { stroke: var(--line-soft); }\n.tl-day { stroke: var(--line); }\n.tl-tick { stroke: var(--line-soft); }\n.tl-thr { stroke: var(--hi); stroke-dasharray: 3 3; opacity: .55; }\n.tl-z.z1 { fill: #f2c94c; opacity: .2; }\n.tl-z.z2 { fill: #f2994a; opacity: .22; }\n.tl-z.z3 { fill: #eb5757; opacity: .18; }\n.tl-thr.map { stroke: var(--hi); stroke-dasharray: none; opacity: .3; }\n.tl-bprib { fill: #6f8f98; opacity: .22; }\n.tl-line.map { stroke: var(--ink-2); stroke-width: 1.2; stroke-dasharray: 4 2; opacity: .8; }\n.tl-news.n0 { fill: #dfe7e8; }\n.tl-news.n1 { fill: #f7d774; }\n.tl-news.n2 { fill: #f08a3c; }\n.tl-news.n3 { fill: #c4232f; }\n#tlSvg text.news { font-size: 10px; font-weight: 700; fill: #3b2a00; }\n#tlSvg text.news.n2 { fill: #3a1600; }\n#tlSvg text.news.n3 { fill: #fff; }\n.tl-o2.o0 { fill: #c9d4d6; }\n.tl-o2.o1 { fill: #cfe6ee; }\n.tl-o2.o2 { fill: #9fd0df; }\n.tl-o2.o3 { fill: #f6b37a; }\n.tl-o2.o4 { fill: #e0606b; }\n.tl-o2.ox { fill: #e3e3e3; }\n.tl-o2chg { stroke: var(--ink-2); stroke-width: 1.2; }\n.tl-o2chg.up { stroke: var(--hi); stroke-width: 2; }\n.tl-o2chg.ord { stroke: var(--ink-3); stroke-width: 1; }\n.tl-o2ord { stroke-width: 3; stroke-linecap: butt; }\n.tl-o2ord.o1 { stroke: #7fb6c8; } .tl-o2ord.o2 { stroke: #4f97b0; } .tl-o2ord.o3 { stroke: #e08a45; } .tl-o2ord.o4 { stroke: #c4232f; }\n.tl-o2ord.prn { stroke-dasharray: 3 3; opacity: .7; }\n#tlSvg text.o2ord { font-size: 10px; fill: var(--ink-2); }\n#tlSvg text.o2 { font-size: 10.5px; font-weight: 600; fill: var(--ink); }\n#tlSvg text.o2.up { fill: var(--hi); font-weight: 700; }\n.tl-gut { fill: var(--head); }\n#tlSvg text.ax, #tlSvg text.lab { paint-order: stroke; stroke: var(--panel); stroke-width: 3px; stroke-linejoin: round; }\n#tlSvg text.ax { font-size: 10px; fill: var(--ink-3); }\n#tlSvg text.lo { fill: var(--lo); font-weight: 650; }\n.tl-line.sys { stroke: #3d5a62; stroke-width: 1.8; }\n.tl-line { fill: none; stroke: var(--ink-2); stroke-width: 1.5; stroke-linejoin: round; }\n.tl-line.t { stroke: #7a4a16; stroke-width: 1.7; }\n.tl-dot { fill: var(--panel); stroke: var(--ink-2); stroke-width: 1.3; }\n.tl-dot.t { stroke: #7a4a16; }\n.tl-dot.hi { fill: var(--hi); stroke: var(--hi); }\n.tl-dot.lo { fill: var(--lo); stroke: var(--lo); }\n.tl-bp { stroke: #6f8f98; stroke-width: 1; opacity: .7; }\n.tl-dot.s0 { fill: var(--panel); stroke: #6c8288; stroke-width: 1.1; }\n.tl-dot.s1 { fill: #e6b422; stroke: #9c7300; stroke-width: 1; }\n.tl-dot.s2 { fill: #ec7a2a; stroke: #a54700; stroke-width: 1; }\n.tl-dot.s3 { fill: var(--hi); stroke: #7a0e18; stroke-width: 1.2; }\n#tlSvg text.s1 { fill: #7a5600; font-weight: 650; }\n#tlSvg text.s2 { fill: #a54100; font-weight: 700; }\n#tlSvg text.s3 { fill: var(--hi); font-weight: 700; }\n.tl-in { fill: #7fb9c4; }\n.tl-out { fill: #53666d; }\n#tlSvg text.net { fill: var(--ink); font-weight: 600; }\n#tlSvg text.net.neg { fill: var(--lo); }\n#tlSvg text.val { fill: var(--ink); }\n#tlSvg text.hi { fill: var(--hi); font-weight: 650; }\n.tl-abx { fill: var(--accent); }\n.tl-abx.ended { fill: #9aaeb3; }\n.tl-abx.alt { fill: #5b4a9c; }\n#tlSvg text.abx { fill: #fff; font-weight: 600; }\n.tl-cx { cursor: pointer; }\n.tl-cx path { stroke-width: 1.4; }\n.tl-cx.grown path { fill: var(--hi); stroke: var(--hi); }\n.tl-cx.pending path { fill: var(--warn-bg); stroke: var(--warn); }\n.tl-cx.ng path { fill: var(--mute-bg); stroke: var(--ink-3); }\n#tlSvg tspan.grown { fill: var(--hi); font-weight: 650; }\n#tlSvg tspan.pending { fill: var(--warn); font-weight: 600; }\n#tlSvg tspan.ng { fill: var(--ink-3); }\n#tlSvg text.since { fill: var(--accent-ink); font-weight: 600; }\n.tl-cross { stroke: var(--ink); stroke-width: 1; opacity: .55; pointer-events: none; }\n.tl-dayhi { fill: var(--accent); opacity: .12; pointer-events: none; }\n.tl-read { position: absolute; top: 6px; z-index: 5; pointer-events: none; min-width: 168px; padding: 7px 10px; border-radius: 5px; background: var(--ink); color: #f0f6f7; font-size: 12px; line-height: 1.5; box-shadow: 0 6px 18px -4px rgba(9, 32, 38, .45); }\n.tl-read[hidden] { display: none; }\n.tl-read b { font-weight: 600; }\n.tl-read .k { color: #a9c2c7; display: inline-block; width: 42px; }\n.tl-read .hot { color: #ffb3ba; font-weight: 650; }\n.tl-read hr { border: 0; border-top: 1px solid #36525a; margin: 4px 0; }\n\n/* 參考區 */\n.ref { display: grid; grid-template-columns: var(--cols, minmax(0, 0.93fr) 8px minmax(0, 1.07fr) 8px minmax(0, 1fr)); gap: 0; padding: 0 8px 8px; min-height: 0; }\n.col { background: var(--panel); border: 1px solid var(--line); border-radius: 6px; min-height: 0; overflow-y: auto; overflow-x: hidden; }\n.sec + .sec { border-top: 1px solid var(--line); }\n.sec-h { position: sticky; top: 0; z-index: 3; display: flex; align-items: center; gap: 8px; min-height: 30px; padding: 3px 6px 3px 10px; background: var(--head); border-bottom: 1px solid var(--line); }\n.sec-h h2 { font-size: 13px; font-weight: 650; }\n.sec-h .meta { color: var(--ink-3); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }\n.sec-h .sp { flex: 1; }\n.note { padding: 8px 10px; color: var(--ink-3); font-size: 12.5px; }\n.note.err { color: var(--hi); }\n.ib { display: inline-grid; place-items: center; width: 24px; height: 20px; flex: none; border: 0; border-radius: 4px; background: none; color: #8498a0; padding: 0; }\n.ib:hover, .ib:focus-visible { background: var(--accent-bg); color: var(--accent-ink); }\n.ib-text { width: auto; display: inline-flex; gap: 4px; padding: 0 7px 0 4px; height: 22px; color: var(--accent-ink); font-size: 12px; font-weight: 600; white-space: nowrap; }\n.row { display: flex; align-items: baseline; gap: 8px; padding: 2px 4px 2px 10px; min-height: 23px; border-top: 1px solid var(--line-soft); }\n.row:first-child { border-top: 0; }\n.row:hover { background: #f6f9f9; }\n.row .ib { align-self: center; }\n.row .main { flex: 1; min-width: 0; overflow-wrap: anywhere; }\n.row .sub { color: var(--ink-3); font-size: 12px; white-space: nowrap; }\n.row .dose { color: var(--ink-2); font-size: 12px; }\n.grp { padding: 4px 10px 1px; font-size: 12px; color: var(--ink-3); background: #fafcfc; border-top: 1px solid var(--line-soft); }\n.tag { flex: none; min-width: 34px; text-align: center; padding: 0 5px; border-radius: 3px; font-size: 12px; font-weight: 600; background: var(--mute-bg); color: var(--ink-2); white-space: nowrap; }\n.tag.new { background: var(--ok-bg); color: var(--ok); }\n.tag.stop { background: var(--hi-bg); color: var(--hi); }\n.tag.edit, .tag.pending { background: var(--warn-bg); color: var(--warn); }\n.tag.prn, .tag.send { background: var(--lo-bg); color: var(--lo); }\n.tag.rep { background: var(--accent-bg); color: var(--accent-ink); }\n.tag.day { background: var(--accent); color: #fff; min-width: 0; }\n.tag.grown { background: var(--hi-bg); color: var(--hi); }\n.dot-new { display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: var(--accent); margin-left: 5px; vertical-align: 2px; }\n.flash-row { animation: rowflash 1.6s var(--ease); }\n@keyframes rowflash { from { background: #bfe3ea; } to { background: transparent; } }\n\ntable { width: 100%; border-collapse: collapse; table-layout: fixed; font: inherit; color: inherit; }\nth { font-weight: 500; }\ntd, th { padding: 0 4px; height: 21px; text-align: right; white-space: nowrap; overflow: hidden; }\ntd:first-child, th:first-child { text-align: left; padding-left: 10px; text-overflow: ellipsis; }\nthead th { position: sticky; z-index: 2; background: var(--panel); color: var(--ink-2); font-size: 12px; }\nthead tr:last-child th { border-bottom: 1px solid var(--line); }\n.since { background: var(--since); }\nthead th.since { background: var(--since); color: var(--accent-ink); font-weight: 650; }\ntbody tr { border-top: 1px solid var(--line-soft); }\n.nil { color: #a9b8bc; }\n\n.io td, .io th { height: 22px; }\n.io thead th { top: 30px; }\n.io .tot td { font-weight: 650; }\n.io .part td:first-child { padding-left: 22px; color: var(--ink-2); }\n.io .part td { color: var(--ink-2); font-size: 12px; }\n.io .net td { border-top: 1px solid var(--line); font-weight: 650; }\n.io .neg { color: var(--lo); }\n.io small { color: var(--ink-3); font-size: 11px; font-weight: 400; }\n\n.lab-tools { display: flex; align-items: center; gap: 8px; padding: 5px 8px 5px 10px; border-bottom: 1px solid var(--line-soft); }\n.lab-tools .meta { color: var(--ink-3); font-size: 12px; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.btn { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; padding: 2px 8px; border: 1px solid var(--line); border-radius: 5px; background: var(--panel); color: var(--ink); font-size: 12px; }\n.btn:hover { border-color: #9fb3b7; background: var(--head); }\n.btn[aria-pressed=\"true\"] { background: var(--accent-bg); border-color: #8ec3cc; color: var(--accent-ink); }\n.lab thead th { top: 30px; }\n.lab thead tr:nth-child(2) th { top: 51px; font-size: 11px; color: var(--ink-3); }\n.lab thead tr.pickrow th { top: 72px; height: 20px; font-size: 11px; font-weight: 400; color: var(--ink-3); }\n.lab thead tr.pickrow input { margin: 0; vertical-align: middle; cursor: pointer; }\n.lab .g td { background: var(--head); color: var(--ink-2); font-size: 12px; font-weight: 650; height: 22px; text-align: left; }\n.lab .g td:last-child { text-align: right; padding: 0 1px; }\n.lab .k { all: unset; cursor: pointer; display: flex; align-items: baseline; gap: 5px; width: 100%; color: var(--ink); font: inherit; }\n.lab .k:hover { color: var(--accent-ink); text-decoration: underline; text-underline-offset: 2px; }\n.lab .k:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }\n.lab .k small { color: var(--ink-3); font-size: 11px; min-width: 0; overflow: hidden; text-overflow: ellipsis; }\n.lab td.v { color: var(--ink-2); padding: 0 2px; }\n.lab td.v.last { color: var(--ink); font-weight: 650; }\n.lab td:last-child, .lab th:last-child { padding: 0 1px; }\n.lab .c { display: inline-block; padding: 0 4px; border-radius: 3px; line-height: 17px; max-width: 100%; overflow: hidden; text-overflow: ellipsis; vertical-align: middle; }\n.lab .c.hi { background: var(--hi-bg); color: var(--hi); font-weight: 650; }\n.lab .c.lo { background: var(--lo-bg); color: var(--lo); font-weight: 650; }\n.lab sup { font-size: 9px; color: var(--ink-3); margin-left: 1px; }\n.lab .d { color: var(--ink-3); font-size: 12px; }\n.lab tr.hide { display: none; }\n.lab tr.open { background: #f6f9f9; }\n.lab tr.trend td { padding: 0; height: auto; background: #f6f9f9; text-align: left; }\n.lab tr.trend svg { display: block; width: 100%; height: 66px; }\n.lab tr.trend text { font-size: 11px; fill: var(--ink-2); font-family: var(--ui); }\n.lab .band { fill: #dfeaeb; }\n.lab .ln { fill: none; stroke: var(--ink-2); stroke-width: 1.5; }\n.lab .pt { fill: var(--panel); stroke: var(--ink-2); stroke-width: 1.4; }\n.lab .pt.hi { fill: var(--hi); stroke: var(--hi); }\n.lab .pt.lo { fill: var(--lo); stroke: var(--lo); }\n\n.cover { padding: 6px 10px 7px; border-bottom: 1px solid var(--line-soft); display: grid; gap: 4px; }\n.cover div { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; }\n.cover b { font-weight: 650; }\n.cover .sub { color: var(--ink-3); font-size: 12px; }\n.days td, .days th { height: 20px; font-size: 12px; }\n.days thead th { top: 30px; }\n.days td:nth-child(2), .days th:nth-child(2) { text-align: left; text-overflow: ellipsis; }\n.days tr.g1 td { background: #fdf1f2; }\n.daybtn, .linkbtn { all: unset; cursor: pointer; color: var(--accent-ink); font: inherit; font-size: 12px; text-decoration: underline; text-decoration-style: dotted; text-underline-offset: 2px; }\n.daybtn:focus-visible, .linkbtn:focus-visible { outline: 2px solid var(--accent); }\n.days .n-g { color: var(--hi); font-weight: 650; }\n.days .n-p { color: var(--warn); font-weight: 650; }\n.sub-h { padding: 5px 10px 2px; font-size: 12px; font-weight: 650; color: var(--ink-2); border-top: 1px solid var(--line); background: #fafcfc; display: flex; gap: 6px; align-items: baseline; }\n.sub-h span { font-weight: 400; color: var(--ink-3); }\n.org { font-weight: 650; color: var(--hi); }\n.stain { display: block; }\n.abg thead th { position: static; height: auto; vertical-align: bottom; padding: 3px 4px; white-space: normal; line-height: 1.2; overflow-wrap: anywhere; }\n.abg thead th small { display: block; color: var(--ink-3); font-size: 11px; font-weight: 400; }\n.abg td { height: 22px; }\n.abg .mic { color: var(--ink-3); font-size: 12px; display: inline-block; min-width: 34px; }\n.abg .sir { display: inline-block; width: 20px; text-align: center; border-radius: 3px; font-weight: 700; font-size: 12px; line-height: 17px; }\n.abg .S { background: var(--ok-bg); color: var(--ok); }\n.abg .I, .abg .SDD { background: var(--warn-bg); color: var(--warn); }\n.abg .R { background: var(--hi-bg); color: var(--hi); }\n.abg tr.using td { background: var(--since); }\n.abg tr.using td:first-child { font-weight: 650; color: var(--accent-ink); }\n.rep .imp { color: var(--ink); }\n.rep .full { padding: 4px 30px 8px 10px; color: var(--ink-2); font-size: 12.5px; line-height: 1.55; background: #f6f9f9; border-top: 1px solid var(--line-soft); white-space: pre-wrap; overflow-wrap: anywhere; }\n.rep .full[hidden] { display: none; }\n.rep .toggle { all: unset; cursor: pointer; flex: 1; min-width: 0; display: flex; gap: 8px; align-items: baseline; font: inherit; }\n.rep .toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }\n.rep .toggle .imp { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }\n.nurse .row { align-items: flex-start; }\n.nurse .sub { width: 76px; flex: none; padding-top: 1px; }\n[hidden] { display: none !important; }\n\n.dock.narrow .ref { grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr); gap: 8px; overflow-y: auto; align-content: start; }\n.dock.narrow .split-v { display: none; }\n.dock.narrow .col { overflow: visible; }\n.dock.narrow .col3 { grid-column: 1 / -1; }\n.dock.narrow .sec-h, .dock.narrow thead th { position: static; }\n@media (prefers-reduced-motion: reduce) { .flash-row { animation: none; } }\n\n/* 區塊收合、Lab 項目編輯、護理交班 */\n.fold { all: unset; display: inline-grid; place-items: center; width: 20px; height: 20px; margin-left: -6px; border-radius: 4px; cursor: pointer; color: var(--ink-2); flex: none; }\n.fold:hover { background: var(--line-soft); color: var(--ink); }\n.fold:focus-visible { outline: 2px solid var(--accent); }\n.fold .ic { width: 14px; height: 14px; transition: transform .12s; }\n.sec.folded .fold .ic { transform: rotate(-90deg); }\n.sec.folded .sec-b { display: none; }\n.sec.folded .sec-h { border-bottom: 0; }\n.lab tr:not(.g) td:first-child:has(.labck) { display: flex; align-items: center; }\n.lab tr.g .labck { vertical-align: -2px; }\n.labck { margin: 0 6px 0 0; flex: none; accent-color: var(--accent); }\n.lab tr.off .k, .lab tr.off td.v, .lab tr.off .d { opacity: .42; }\n.handoff { margin: 0; padding: 8px 10px; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; font-size: 13px; line-height: 1.55; color: var(--ink); }\n/* 窄版：兩欄依內容長高，整個參考區一起捲（不然矮螢幕會把欄壓扁、互相蓋住） */\n.dock.narrow .ref { grid-auto-rows: max-content; }\n.dock.narrow .col { min-height: max-content; }\n@media (prefers-reduced-motion: reduce) { .fold .ic { transition: none; } }\n/* 窄版的工具列放不下狀態訊息：訊息自己佔第二行，按鈕可以換行 */\n.dock.narrow .bar { flex-wrap: wrap; height: auto; min-height: 38px; row-gap: 4px; padding-top: 6px; padding-bottom: 6px; }\n.dock.narrow .bar .status { order: 9; flex: 1 1 320px; }\n/* 窄的時候第二行：狀態＋時間軸的放大／精簡＋清單、重抓、收起 */\n.dock.narrow #btnScale, .dock.narrow #btnCompact, .dock.narrow #btnList, .dock.narrow #btnReload, .dock.narrow #btnHide { order: 10; }\n.dock.narrow #barWho, .dock.narrow .bar label:not(.range-n) { display: none; }\n.dock.narrow .bar select { max-width: 128px; }\n.dock.narrow .bar { column-gap: 6px; }\n/* 自訂天數（時間軸、Lab）、選取的時間點、Lab 翻頁 */\n.range-n { display: inline-flex; align-items: center; gap: 4px; font-size: 12.5px; white-space: nowrap; }\n.range-n[hidden] { display: none; }\n.range-n input { width: 44px; height: 24px; padding: 0 2px 0 5px; border: 1px solid var(--shell-line); border-radius: 5px; background: var(--shell-2); color: var(--on-shell); font: inherit; font-variant-numeric: tabular-nums; }\n.lab-n { color: var(--ink-2); }\n.lab-n input { height: 22px; border-color: var(--line); background: var(--panel); color: var(--ink); }\n.range-n input:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }\n.pager { display: inline-flex; gap: 2px; }\n.pager .btn { padding: 0 7px; font-size: 14px; line-height: 20px; }\n.btn:disabled { opacity: .4; cursor: default; }\n.tl-pin { stroke: var(--accent); stroke-width: 1.5; }\n.tl-plot { cursor: crosshair; }\n.tl-leg.pinned .v { color: var(--accent-ink); }\n.tl-leg.pinned .v.hi { color: var(--hi); }\n.tl-leg.pinned .v.lo { color: var(--lo); }\n.tl-leg.pinned .v.sv1 { color: #8a6200; }\n.tl-leg.pinned .v.sv2 { color: #b34a00; }\n.tl-leg.pinned .v.sv3, .tl-leg.pinned .v.o2v.o3, .tl-leg.pinned .v.o2v.o4 { color: var(--hi); }\n.tl-leg.pinned .v.nv.n0 { color: var(--ink-2); }\n.tl-leg.pinned .v.nv.n1 { color: #6b4b00; }\n.tl-leg.pinned .v.nv.n2 { color: #4a1d00; }\n.tl-leg.pinned .v.nv.n3 { color: #fff; }\n.tl-leg.axis .linkbtn { overflow: hidden; text-overflow: ellipsis; }\n.lab-tools { flex-wrap: wrap; row-gap: 4px; }\n.tl-leg.axis .lim { color: var(--warn); }\n\n/* 一鍵帶入：工具列上唯一的主要動作 */\n.bar-btn.primary { background: #e6f4f6; border-color: #e6f4f6; color: #0b3c46; font-weight: 650; }\n.bar-btn.primary:hover { background: #fff; border-color: #fff; }\n/* 窄版：其餘按鈕只留圖示（title 有說明），把位置讓給「帶入」與天數輸入框 */\n.dock.narrow .bar-btn .t { display: none; }\n.dock.narrow .bar-btn { padding: 0 7px; }\n.dock.narrow .bar-btn.primary { padding: 0 9px; }\n/* 窄版的狀態訊息自己一行：一鍵帶入的結果比較長，讓它最多排兩行 */\n.dock.narrow .bar .status { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; line-height: 1.35; }\n\n/* 隔離：床號旁邊，要一眼看得到 */\n.iso { display: inline-flex; align-items: center; gap: 4px; padding: 2px 4px 2px 7px; border-radius: 5px; background: #8a2330; color: #fff; font-size: 12px; white-space: nowrap; }\n.iso[hidden] { display: none; }\n.iso b { font-size: 12.5px; font-weight: 650; padding: 0 5px; border-radius: 3px; background: rgba(255, 255, 255, .18); line-height: 19px; }\n\n/* 帶入列：游標停在 note 的 [Abx]、[Lab]、[Pathogen]… 段落時，那一段可以帶入的資料 */\n.ctx { display: flex; flex-wrap: wrap; align-items: center; gap: 5px 6px; max-height: 92px; overflow-y: auto; padding: 6px 10px; background: #fff8e1; border-bottom: 1px solid #e2cf96; font-size: 12.5px; }\n.ctx[hidden] { display: none; }\n.ctx > b { color: var(--warn); font-weight: 650; margin-right: 2px; }\n.ctx button { display: inline-flex; align-items: center; gap: 4px; max-width: 340px; height: 24px; padding: 0 8px; border: 1px solid #d8c48a; border-radius: 5px; background: #fff; color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.ctx button:hover { background: var(--accent-bg); border-color: var(--accent); }\n.ctx button.main { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 600; }\n.ctx button.main:hover { background: var(--accent-ink); }\n.ctx button .ic { width: 13px; height: 13px; color: var(--accent); }\n.ctx button.main .ic { color: #fff; }\n.ctx .hint { color: var(--ink-3); }\n.bar-btn .cnt:not(:empty) { min-width: 16px; padding: 0 4px; border-radius: 8px; background: #ffd98a; color: var(--shell); font-size: 11px; font-weight: 700; text-align: center; }\n\n/* 拖曳分隔：工作畫面左緣（寬度）、時間軸與下方三欄之間（高度）、三欄之間（欄寬） */\n.split-dock { position: absolute; left: -4px; top: 0; bottom: 0; width: 8px; z-index: 20; cursor: col-resize; touch-action: none; }\n.split-dock:hover, .split-dock.drag { background: linear-gradient(90deg, transparent 3px, var(--accent) 3px, var(--accent) 5px, transparent 5px); }\n.split-h { height: 8px; cursor: row-resize; touch-action: none; position: relative; }\n.split-h::after { content: \"\"; position: absolute; left: 50%; top: 2px; width: 44px; height: 4px; margin-left: -22px; border-radius: 2px; background: #b9c8cb; }\n.split-h:hover::after, .split-h.drag::after { background: var(--accent); width: 88px; margin-left: -44px; }\n.split-v { cursor: col-resize; touch-action: none; position: relative; }\n.split-v::after { content: \"\"; position: absolute; top: 50%; left: 2px; width: 4px; height: 44px; margin-top: -22px; border-radius: 2px; background: #c3d0d3; }\n.split-v:hover::after, .split-v.drag::after { background: var(--accent); height: 88px; margin-top: -44px; }\n.dock.dragging, .dock.dragging * { user-select: none !important; }\n.dock.dragging .tl-plot { cursor: inherit; }\n.tl.folded { display: block; overflow: hidden; }\n.tl.folded .tl-legend, .tl.folded .tl-plot { display: none; }\n#btnVs .ic { transition: transform .12s; }\n#btnVs[aria-pressed=\"false\"] .ic { transform: rotate(-90deg); }\n/* 收合時的一行摘要：只留最新數值 */\n.tl-sum { display: flex; flex-wrap: wrap; align-items: center; gap: 3px 14px; padding: 5px 12px; background: var(--head); font-size: 12.5px; white-space: nowrap; }\n.tl-sum[hidden] { display: none; }\n.tl-sum .si { display: inline-flex; align-items: baseline; gap: 5px; }\n.tl-sum .n { color: var(--ink-3); font-size: 12px; }\n.tl-sum .v { font-weight: 650; font-size: 13.5px; }\n.tl-sum .v small { font-weight: 600; }\n.tl-sum .v.sv1 { color: #8a6200; } .tl-sum .v.sv2 { color: #b34a00; } .tl-sum .v.sv3 { color: var(--hi); }\n.tl-sum .v.nv { border-radius: 3px; padding: 0 4px; }\n.tl-sum .v.nv.n0 { background: var(--mute-bg); } .tl-sum .v.nv.n1 { background: #fbe7a6; } .tl-sum .v.nv.n2 { background: #f6a86a; } .tl-sum .v.nv.n3 { background: var(--hi); color: #fff; }\n.tl-sum .d { font-size: 11.5px; color: var(--ink-3); }\n.tl-sum .d.big { color: #fff; background: var(--hi); border-radius: 3px; padding: 0 4px; font-weight: 700; }\n.tl-sum .t { color: var(--ink-3); font-size: 11.5px; }\n/* 新的時間軸列：GCS、血糖、尿量、排便 */\n.tl-gcs { stroke-width: 3; stroke-linecap: butt; }\n.tl-gcs.s0 { stroke: #c9d4d6; } .tl-gcs.s1 { stroke: #e6b422; } .tl-gcs.s2 { stroke: #ec7a2a; } .tl-gcs.s3 { stroke: var(--hi); }\n#tlSvg text.gcs { font-size: 10.5px; font-weight: 650; fill: var(--ink-2); }\n#tlSvg text.gcs.s2, #tlSvg text.gcs.s3 { fill: var(--hi); }\n.tl-line.glu { stroke: #6b4e9b; stroke-width: 1.4; }\n.tl-ins { fill: #6b4e9b; }\n#tlSvg text.ins { font-size: 9.5px; fill: #6b4e9b; font-weight: 600; }\n.tl-uo { fill: #d3a93a; }\n.tl-uo.low { fill: var(--hi); }\n#tlSvg text.uo { fill: var(--ink); font-weight: 600; font-size: 10.5px; }\n#tlSvg text.uo.low { fill: var(--hi); }\n#tlSvg text.st { font-size: 10.5px; fill: #6d4c2f; font-weight: 600; }\n#tlSvg text.st.none { fill: var(--ink-3); font-weight: 400; }\n/* 用藥：每一列底下是昨天與今天的給藥格 */\n.tag.self { background: #efe6f7; color: #5b3a85; }\n.mar { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 3px; margin-top: 1px; font-size: 11px; line-height: 15px; }\n.mar .md { color: var(--ink-3); margin: 0 1px 0 4px; }\n.mar .md:first-child { margin-left: 0; }\n.mk { display: inline-block; padding: 0 3px; border-radius: 3px; border: 1px solid transparent; font-variant-numeric: tabular-nums; white-space: nowrap; }\n.mk.ok { background: var(--ok-bg); color: var(--ok); }\n.mk.no { background: var(--warn-bg); color: var(--warn); font-weight: 600; }\n.mk.miss { background: var(--hi-bg); color: var(--hi); font-weight: 600; }\n.mk.plan { border-color: var(--line); color: var(--ink-3); }\n.mk.prn { background: var(--lo-bg); color: var(--lo); }\n.mar .none { color: var(--ink-3); }\n.tl-sum .s, .tl-sum .sub, .tl-sum .fev, .tl-sum .ib { display: none; }\n#tlSvg text.lab.s0 { fill: var(--ink-2); }\n";

// ---- src/workspace/handoff-core.js ----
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

// ---- src/workspace/view.js ----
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

// ---- src/workspace/page.js ----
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

// ---- src/workspace/handoff.js ----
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

})();
