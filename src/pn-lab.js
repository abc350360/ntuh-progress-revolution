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
