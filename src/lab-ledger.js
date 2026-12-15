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
