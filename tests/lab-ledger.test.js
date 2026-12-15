// 檢驗帳本（src/lab-ledger.js）的測試。全部是合成資料，不連 HIS。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const L = require('../src/lab-ledger');
const PNLab = require('../src/pn-lab');

const deps = { pathoKey: PNLab.pathoKey, panelCol: PNLab.panelCol, pathoLabel: PNLab.pathoLabel };
// 本地時間：T('12/08', '13:33')
const T = (md, hm = '08:00') => { const [m, d] = md.split('/').map(Number); const [h, mi] = hm.split(':').map(Number); return new Date(2026, m - 1, d, h, mi).getTime(); };
const NOW = T('12/08', '20:00');
let seq = 0;
const no = (md) => `26${md.replace('/', '')}${String(++seq).padStart(6, '0')}`;
const rep = (dept, spec, md, hm, items) => ({ no: no(md), dept, spec, t: T(md, hm), rep: T(md, '23:00'), items: items.map(([name, val, ref = '']) => ({ name, val, ref, unit: '', remark: '' })) });
const pend = (dept, spec, md, hm, items, state = '科室收檢') => ({ no: no(md), dept, spec, t: hm ? T(md, hm) : null, items: items.map((name) => ({ name, spec: state, state: '等待分派檢驗儀器' })) });
const order = (name, md, act = '新增') => ({ type: '檢驗', act, name, startDay: +md.replace('/', '') });
const build = (specimens, pending = [], orders = []) => L.build({ specimens, pending, orders, now: NOW, deps });
const line = (r, label) => r.patho.filter((e) => e.label === label).map((e) => `${e.md} ${e.res}`);

test('科室決定 Lab／Pathogen：細菌室整個檢體是病原，生化是 Lab，SF 的梅毒與 HIV 拆到病原', () => {
  const r = build([
    rep('B3', 'SPUTUM (EXPECTORATED)', '12/08', '13:33', [["Gram's(GS)#1", 'Gram (-) rods 2+'], ['ID+DS Sputum Culture #1', 'Klebsiella pneumoniae 1+']]),
    rep('BC', 'BLOOD', '12/07', '06:52', [['T-CHO', '194']]),
    rep('SF', 'BLOOD', '12/07', '06:52', [['Syphilis Ab (Immunoassay)', 'Positive'], ['HIV Ag/Ab', 'Nonreactive']]),
  ]);
  // 培養有結果：GS 併掉，只寫培養（使用者 2026-12-14）
  assert.deepEqual(line(r, 'GS (sputum)'), []);
  assert.deepEqual(line(r, 'Sp/C'), ['12/08 Klebsiella pneumoniae 1+']);
  assert.deepEqual(line(r, 'Syphilis Ab'), ['12/07 Positive']);
  assert.ok(r.patho.some((e) => /HIV/.test(e.label) && e.res === '-'));
  assert.deepEqual(r.rows.find((x) => x.dept === 'BC').where, ['Lab']);
  assert.deepEqual(r.audit, []);
});

test('緊急檢驗組做的體液 Gram stain 算病原，不進 Lab', () => {
  const r = build([rep('RL', 'ASCITES', '12/06', '10:00', [["Gram's(GS)", 'No bacteria visible'], ['WBC', '120']])]);
  assert.deepEqual(line(r, 'GS (ascites)'), ['12/06 No bacteria visible']);
  assert.deepEqual(r.rows[0].where, ['Pathogen GS (ascites)', 'Lab']);
});

test('日期用採檢時間，不用醫囑日；未發送頁用登記時間', () => {
  const r = build([rep('B3', 'RANDOM URINE Voided urine', '12/05', '00:38', [['ID+DS Urine #1', 'No aerobic pathogen']])],
    [pend('B2', 'BLOOD Peripheral', '12/06', '23:06', ['ID+DS Blood.'])], [order('Urine culture (Specimen:UR1SITE:Voided urine)', '12/04')]);
  assert.deepEqual(line(r, 'U/C (void)'), ['12/05 -']);
  assert.deepEqual(line(r, 'B/C (peri)'), ['12/06 pending']);
  assert.deepEqual(r.uncollected, []);
});

test('還沒登記（登記: *）的檢體用單號日期，算收到，不是 not collected', () => {
  const r = build([], [pend('B3', 'SPUTUM (SUCTION)', '12/08', null, ["Gram's(GS)", 'ID+DS Sputum Culture'], 'SCC入站')],
    [order('Sputum Culture + Gram Stain (Specimen:SP1是否白血球低下:否)', '12/08')]);
  assert.deepEqual(line(r, 'Sp/C'), ['12/08 pending']);
  assert.deepEqual(r.uncollected, []);
});

test('「已採檢」超過一天還沒送到：not received', () => {
  const r = build([], [pend('YM', 'BLOOD', '12/02', '09:00', ['PO2', 'FiO2'], '已採檢')]);
  assert.equal(r.labPend.length, 1);
  assert.equal(r.labPend[0].res, 'not received');
});

test('not collected：有開、兩邊都沒有；前一晚先抽的算收到；改到明天以後的不算', () => {
  const r = build([rep('RL', 'BLOOD', '12/06', '22:00', [['CRP', '4.48']])], [], [
    order('CRP(STAT) (Specimen:BLO)', '12/07'),
    order('Occult blood(o-tolidine) (Specimen:STO)', '12/07'),
    order('Urinalysis (Specimen:URI)', '12/07'), order('Urinalysis (Specimen:URI)', '12/09', '修改'),
  ]);
  assert.deepEqual(r.uncollected.map((u) => `${u.md} ${u.name.replace(/\s*\(.*$/, '')}`), ['12/07 Occult blood']);
});

test('痰 AFS 一次開三套是連續三天：第二、三套那天還沒過不算 not collected', () => {
  const a = 'Acid fast stain+Mycobacterium culture (Respiratory specimen) (Specimen:SPUSITE:)';
  const s = rep('B4', 'SPUTUM (EXPECTORATED)', '12/07', '10:39', [['AF Stain(AF) #1', 'Acid fast bacilli - negative']]);
  const r = build([s], [{ ...pend('B4', 'SPUTUM (EXPECTORATED)', '12/07', '13:27', ['AFS+Culture', 'Identification'], '報告未完成'), no: s.no }], [order(a, '12/07'), order(a, '12/07'), order(a, '12/07')]);
  assert.deepEqual(r.uncollected, []);
  // TB 培養還沒出：AFS 的結果寫在 TB/C 那一行（使用者 2026-12-14）
  assert.deepEqual(line(r, 'TB/C (sputum)'), ['12/07 AFS Neg.']);
  assert.deepEqual(line(r, 'AFS (sputum)'), []);
  assert.equal(r.patho.find((e) => e.label === 'TB/C (sputum)').open, true);
});

test('痰 AFS 三套：第一天有、之後兩天沒留，各寫在該留的那天', () => {
  const a = 'Acid fast stain+Mycobacterium culture (Respiratory specimen) (Specimen:SPUSITE:)';
  const r = build([], [pend('B4', 'SPUTUM (EXPECTORATED)', '12/05', '09:00', ['AFS+Culture', 'Identification'], '報告未完成')], [order(a, '12/05'), order(a, '12/05'), order(a, '12/05')]);
  assert.deepEqual(r.uncollected.map((u) => `${u.md} ${u.label}`), ['12/06 TB/C (sputum)', '12/07 TB/C (sputum)']);
});

test('同一天各部位的 B/C 寫成一行：部位與結果用 / 對應', () => {
  const r = build([
    rep('B2', 'BLOOD Peripheral', '12/03', '09:00', [['ID+DS Blood. #1', 'No growth after 5 days']]),
    rep('B2', 'BLOOD CVC', '12/03', '09:05', [['ID+DS Blood. #1', 'Klebsiella pneumoniae'], ['ID+DS Blood. #2', 'Staphylococcus aureus']]),
    rep('B2', 'BLOOD Port-A', '12/03', '09:10', [['ID+DS Blood. #1', 'No growth after 5 days']]),
  ], [pend('B2', 'BLOOD Peripheral', '12/06', '09:00', ['ID+DS Blood.']), pend('B2', 'BLOOD CVC', '12/06', '09:05', ['ID+DS Blood.'])]);
  const bc = r.patho.filter((e) => /^B\/C/.test(e.label)).map((e) => `${e.md} ${e.label}: ${e.res}`);
  assert.equal(bc.length, 2);
  assert.match(bc[0], /^12\/03 B\/C \(peri\/CVC\/portA\): -\/.*pneumoniae; .*aureus\/-$/);
  assert.equal(bc[1], '12/06 B/C (peri/CVC): pending');
});

test('not collected：一管糞便做兩種培養、另一管做 C. difficile，都算收到', () => {
  const r = build([rep('B1', 'STOOL', '12/06', '21:31', [['C. difficile toxin rapid test (ToxinA/B)', 'Negative'], ['C. difficile rapid test(GDH)', 'Negative']])],
    [pend('B1', 'STOOL', '12/07', '08:28', ['ID Campy.', 'ID+DS Sal. SHI'])], [
      order('Clostridium difficile rapid test(GDH) (Specimen:STO)', '12/06'), order('Clostridium difficile toxin rapid test(Toxin A/B) (Specimen:STO)', '12/06'),
      order('Stool culture: Salmonella & Shigella identification (Specimen:STO)', '12/06'), order('Stool Culture: Campylobacter (Specimen:STO)', '12/06'),
    ]);
  assert.deepEqual(r.uncollected, []);
  assert.deepEqual(line(r, 'C. difficile'), ['12/06 -']);
});

test('退件：之後重送就不寫；Lab 退件後重抽有結果也不寫', () => {
  const old = pend('B3', 'SPUTUM (EXPECTORATED)', '12/03', '09:00', ['ID+DS Sputum Culture'], '退件');
  const lab = pend('RL', 'BLOOD', '12/06', '09:00', ['PT', 'aPTT'], '退件');
  const r = build([
    rep('B3', 'SPUTUM (EXPECTORATED)', '12/05', '09:00', [['ID+DS Sputum Culture #1', 'Mixed flora']]),
    rep('RL', 'BLOOD', '12/06', '11:00', [['PT', '11.2'], ['aPTT', '30']]),
  ], [old, lab]);
  assert.deepEqual(line(r, 'Sp/C'), ['12/05 Mixed flora']);
  assert.deepEqual(r.labPend, []);
});

test('沒重送的退件：病原與 Lab 都寫 rejected', () => {
  const r = build([], [pend('B3', 'RANDOM URINE', '12/07', '09:00', ['ID+DS Urine'], '退件'), pend('RL', 'BLOOD', '12/07', '09:00', ['Ammonia'], '退件')]);
  assert.deepEqual(line(r, 'U/C'), ['12/07 rejected']);
  assert.equal(r.labPend[0].res, 'rejected');
});

test('Lab pending 超過一週不列；病原 pending 住院期間都留', () => {
  const r = build([], [pend('RL', 'BLOOD', '11/25', '09:00', ['Ammonia']), pend('B4', 'SPUTUM (EXPECTORATED)', '10/02', '09:00', ['AFS+Culture', 'Identification'], '報告未完成')]);
  assert.deepEqual(r.labPend, []);
  assert.deepEqual(line(r, 'TB/C (sputum)'), ['10/02 pending']);
});

test('MRSA PCR：S. aureus 陰性時 mecA 是 N/A，整行寫 -', () => {
  const r = build([rep('B5', 'NASAL SWAB', '12/06', '09:00', [['Staphylococcus aureus', 'Not detected'], ['mec A/C and MREJ', 'N/A']])]);
  assert.deepEqual(line(r, 'MRSA PCR'), ['12/06 -']);
});

test('同一天兩套痰的 GS 結果不同：分兩行；兩套 B/C 同結果：一行', () => {
  const r = build([
    rep('B3', 'SPUTUM (EXPECTORATED)', '12/07', '05:00', [["Gram's(GS)#1", 'Gram (-) rods 3+']]),
    rep('B3', 'SPUTUM (EXPECTORATED)', '12/07', '14:00', [["Gram's(GS)#1", 'Gram (+) cocci 1+']]),
    rep('B2', 'BLOOD Peripheral', '12/05', '09:00', [['ID+DS Blood. #1', 'No growth after 5 days']]),
    rep('B2', 'BLOOD Peripheral', '12/05', '09:00', [['ID+DS Blood. #1', 'No growth after 5 days']]),
  ]);
  assert.deepEqual(line(r, 'GS (sputum)'), ['12/07 GNB 3+', '12/07 GPC 1+']);
  assert.deepEqual(line(r, 'B/C (peri x2)'), ['12/05 -']);
});

test('同一天兩套痰都是 Mixed flora：各寫一行、GS 接在後面、品質不良寫「品質差」（使用者 2026-12-15）', () => {
  const poor = '痰檢體品質不良建議重新送檢';
  const a = rep('B3', 'SPUTUM (EXPECTORATED)', '12/03', '03:38', [["Gram's(GS)#3", 'Gram (+) rods 3+'], ["Gram's(GS)#1", 'PMNs ( >25 /LPF )'], ["Gram's(GS)#4", 'Gram (+) cocci 1+'], ["Gram's(GS)#2", 'Epithelial cells ( >25 /LPF )'], ['ID+DS Sputum Culture #1', 'Mixed flora']]);
  const b = rep('B3', 'SPUTUM (EXPECTORATED)', '12/03', '03:49', [["Gram's(GS)#4", 'Gram (+) cocci in cluster, Gram (+) cocci in chains 2+'], ["Gram's(GS)#2", 'Epithelial cells ( >25 /LPF )'], ["Gram's(GS)#1", 'PMNs ( 10-25 /LPF )'], ["Gram's(GS)#3", 'Gram (+) rods, Gram (-) rods 4+'], ['ID+DS Sputum Culture #1', 'Mixed flora']]);
  a.items[1].remark = poor; b.items[2].remark = poor;
  // 培養長菌：GS 照舊不寫，但仍然寫品質差；沒有品質不良的 Mixed flora 也接 GS
  const c = rep('B3', 'SPUTUM (SUCTION)', '12/05', '09:00', [["Gram's(GS)#1", 'Gram (-) rods 2+'], ['ID+DS Sputum Culture #1', 'Klebsiella pneumoniae 3+']]);
  c.items[0].remark = poor;
  const d = rep('B3', 'SPUTUM (SUCTION)', '12/06', '09:00', [["Gram's(GS)#1", 'Gram (+) cocci 1+'], ['ID+DS Sputum Culture #1', 'Normal mixed flora']]);
  const r = build([a, b, c, d]);
  assert.deepEqual(line(r, 'GS (sputum)'), []);
  assert.deepEqual(line(r, 'Sp/C'), [
    '12/03 Mixed flora; GPB 3+; GPC 1+; Epi. (>25/LPF); PMNs (>25/LPF), 品質差',
    '12/03 Mixed flora; GPC in cluster, GPC in chains 2+; GPB, GNB 4+; Epi. (>25/LPF); PMNs (10-25/LPF), 品質差',
    '12/05 Klebsiella pneumoniae 3+, 品質差',
    '12/06 Normal mixed flora; GPC 1+',
  ]);
  // 培養還沒出、GS 有結果：Sp/C 寫 GS，最後也寫品質差
  const e = rep('B3', 'SPUTUM (EXPECTORATED)', '12/07', '10:00', [["Gram's(GS)#1", 'Gram (-) rods 1+']]);
  e.items[0].remark = poor;
  const r2 = build([e], [{ ...pend('B3', 'SPUTUM (EXPECTORATED)', '12/07', '10:00', ['ID+DS Sputum Culture']), no: e.no }]);
  assert.deepEqual(line(r2, 'Sp/C'), ['12/07 GNB 1+, 品質差']);
});

test('C. difficile 兩項縮寫成 toxin／GDH', () => {
  const r = build([rep('B1', 'STOOL', '12/05', '09:00', [['C. difficile toxin rapid test (ToxinA/B)', 'Negative'], ['C. difficile rapid test(GDH)', 'Positive']])]);
  assert.deepEqual(line(r, 'C. difficile'), ['12/05 toxin -; GDH +']);
});

test('沒看過的科室與讀不到科室：列進 audit，不猜', () => {
  const r = build([rep('ZZ', 'BLOOD', '12/07', '09:00', [['Foo', '1']]), rep('', 'BLOOD', '12/07', '09:00', [['Bar', '1']])]);
  assert.equal(r.audit.length, 2);
});

test('未發送頁沒有載入：audit 寫明 pending 與 not collected 都沒判斷', () => {
  const r = L.build({ specimens: [], pending: null, orders: [], now: NOW, deps });
  assert.match(r.audit[0].msg, /未發送檢驗進度沒有載入/);
  assert.equal(r.pendingLoaded, false);
});

test('檢體簡稱', () => {
  assert.equal(L.cultureBase('SURGICAL WOUND perianal abscess'), 'Wound/C');
  assert.equal(L.cultureBase('ANAL SWAB'), 'Rectal/C');
  assert.equal(L.cultureBase('IV LINE'), 'IV line/C');
  assert.equal(L.cultureBase('OTHER DISCHARGE Penrose drain'), 'Drain/C');
  assert.equal(L.cultureBase('RANDOM URINE Catheterized urine'), 'U/C (cath)');
  assert.equal(L.cultureBase('BLOOD CVP'), 'B/C (cvp)');
});

test('PNLab.process 帶帳本：病原與 Lab 的 pending、not collected 都照帳本', () => {
  const ledger = build([rep('RL', 'BLOOD', '12/08', '06:00', [['Na', '138']])], [pend('B2', 'BLOOD Peripheral', '12/08', '07:00', ['ID+DS Blood.']), pend('RL', 'BLOOD', '12/08', '06:00', ['Ammonia'])],
    [order('Occult blood(o-tolidine) (Specimen:STO)', '12/08')]);
  const text = '#. Renal & e-\n       Na\n12/08  138';
  const r = PNLab.process(text, '', [], [], 1208, { ledger });
  assert.ok(r.pathogen.some((e) => /B\/C/.test(e.label) && e.res === 'pending'));
  assert.match(r.lab, /pending/);
  assert.match(r.lab, /not collected/);
});

test('病原只留這次住院：前一次住院還沒出的 TB 培養不列', () => {
  const r = L.build({ specimens: [], pending: [pend('B4', 'SPUTUM (EXPECTORATED)', '09/18', '09:00', ['AFS+Culture'], '報告未完成'), pend('B4', 'SPUTUM (EXPECTORATED)', '11/27', '09:00', ['AFS+Culture'], '報告未完成')], orders: [], now: NOW, adm: T('11/26', '00:00'), deps });
  assert.deepEqual(line(r, 'TB/C (sputum)'), ['11/27 pending']);
});

test('入院前 7 天內（急診）的病原算這次住院', () => {
  const r = L.build({ specimens: [rep('B6', 'Nasopharyngeal Swab', '11/26', '09:00', [['Mycoplasma IgM', 'Positive']])], pending: [], orders: [], now: NOW, adm: T('11/29', '00:00'), deps });
  assert.equal(r.patho.length, 1);
  assert.equal(r.patho[0].res, 'Positive');
});

test('Gram 染色縮寫成 GPC／GPB／GNC／GNB（使用者 2026-12-09）', () => {
  const r = build([
    rep('B3', 'SPUTUM (EXPECTORATED)', '12/06', '05:00', [["Gram's(GS)#1", 'Gram (+) rods 3+; Gram (+) cocci in chains 3+']]),
    rep('B3', 'SPUTUM (EXPECTORATED)', '12/07', '05:00', [["Gram's(GS)#1", 'Gram-negative bacilli 2+; Gram positive cocci in clusters 1+; Gram (-) cocci 1+']]),
    rep('B3', 'SPUTUM (EXPECTORATED)', '12/08', '05:00', [["Gram's(GS)#1", 'Gram (-) coccobacilli 1+; Yeast-like 1+']]),
  ]);
  assert.deepEqual(line(r, 'GS (sputum)'), ['12/06 GPB 3+; GPC in chains 3+', '12/07 GNB 2+; GPC in clusters 1+; GNC 1+', '12/08 GN coccobacilli 1+; Yeast-like 1+']);
});

test('Epithelial cell 寫 Epi.，排在菌的後面（使用者 2026-12-09）', () => {
  const r = build([
    rep('B3', 'SPUTUM (EXPECTORATED)', '12/06', '05:00', [["Gram's(GS)#1", 'Epithelial cell <10/LPF'], ["Gram's(GS)#2", 'Gram (-) rods 2+'], ["Gram's(GS)#3", 'Squamous epithelial cells 1+']]),
  ]);
  assert.deepEqual(line(r, 'GS (sputum)'), ['12/06 GNB 2+; Epi. <10/LPF; Squamous Epi. 1+']);
});

test('AFS 陰性寫 Neg.，陽性寫 AFB（使用者 2026-12-09）', () => {
  const r = build([
    rep('B4', 'SPUTUM (EXPECTORATED)', '11/07', '05:00', [['AF Stain', 'Acid fast bacilli - negative']]),
    rep('B4', 'SPUTUM (EXPECTORATED)', '11/08', '05:00', [['AF Stain', 'Acid fast bacilli - positive (1+)']]),
  ]);
  const res = r.patho.filter((e) => /^AFS/.test(e.label)).map((e) => `${e.md} ${e.res}`);
  assert.deepEqual(res, ['11/07 Neg.', '11/08 AFB - positive (1+)']);
});

test('痰培養還沒出、GS 有結果：Sp/C 那一行寫 GS 的結果（使用者 2026-12-14）', () => {
  const g = rep('B3', 'SPUTUM (EXPECTORATED)', '12/07', '10:00', [["Gram's(GS)#1", 'Gram (-) rods 1+'], ["Gram's(GS)#2", 'PMN (>25/LPF)']]);
  const r = build([g], [{ ...pend('B3', 'SPUTUM (EXPECTORATED)', '12/07', '11:00', ['ID+DS Sputum Culture'], '報告未完成'), no: g.no }]);
  assert.deepEqual(line(r, 'GS (sputum)'), []);
  assert.deepEqual(line(r, 'Sp/C'), ['12/07 GNB 1+; PMN (>25/LPF)']);
});

test('培養醫囑抵檢體取最早的：12/04 的醫囑不能抵掉 12/07 的痰（2026-12-14 17-01）', () => {
  const sp = 'Sputum Culture+Gram Stain (Specimen:SPU是否白血球低下:否)';
  const a = rep('B3', 'SPUTUM (EXPECTORATED)', '12/04', '10:00', [['ID+DS Sputum Culture #1', 'Normal flora']]);
  const b = rep('B3', 'SPUTUM (EXPECTORATED)', '12/07', '10:00', [["Gram's(GS)#1", 'Gram (-) rods 1+']]);
  const r = build([b, a], [], [order(sp, '12/04'), order(sp, '12/07')]);
  assert.deepEqual(r.uncollected, []);
});

test('Lab 採了沒送到（not received），同一天另外抽的已經有結果：不寫', () => {
  const r = build([rep('YM', 'Arterial Blood', '12/06', '22:35', [['pH', '7.40'], ['pCO2', '39']])],
    [{ no: '261206000001', dept: 'YM', spec: 'BLOOD', t: null, items: [{ name: 'pH', spec: '已採檢', state: '' }, { name: 'pCO2', spec: '已採檢', state: '' }, { name: 'TCO2', spec: '已採檢', state: '' }] }]);
  assert.deepEqual(r.labPend, []);
});

test('[Pathogen] 寫法：同一天日期寫一次、B/C、U/C、Sp/C 在前、同類檢驗併一行（使用者 2026-12-14）', () => {
  const E = (label, res) => ({ day: 1209, md: '12/09', label, res });
  const g = L.pathoGroups([
    E('U/C (void)', 'P. aeruginosa >100,000'), E('Sp/C', 'P. aeruginosa 3+; K. pneumoniae 1+'), E('Influenza A+B', 'Positive for Influenza virus type A'),
    E('SARS-CoV-2', '-'), E('B/C (peri x2)', '-'), E('Chlamydia pneumoniae IgM', '-'), E('Mycoplasma IgM', '-'), E('Pneumococcal urine Ag', '-'), E('Legionella urine Ag', '-'),
    { day: 1210, md: '12/10', label: 'CRPA screening', res: '-' }, { day: 1210, md: '12/10', label: 'CRAB screening', res: '-' }, { day: 1210, md: '12/10', label: 'MRSA screening', res: '-' },
    { day: 1210, md: '12/10', label: 'CMV viral load', res: '-' }, { day: 1210, md: '12/10', label: 'EBV viral load', res: '120' },
  ]);
  assert.deepEqual(L.pathoLines(g), [
    '<12/09> B/C (peri x2): -',
    '        U/C (void): P. aeruginosa >100,000',
    '        Sp/C: P. aeruginosa 3+; K. pneumoniae 1+',
    '        Influenza A+B: Positive for Influenza virus type A, SARS-CoV-2: -',
    '        Chlamydia IgM, Mycoplasma IgM, Pneumococcal Ag, Legionella Ag: -',
    '<12/10> CRPA, CRAB, MRSA screening: -',
    '        CMV: -, EBV: 120',
  ]);
  // 交班單的 ★：續行也是 ★ 在最前面，Sheet 拿掉 ★ 之後仍然對齊
  assert.deepEqual(L.pathoLines(g.slice(0, 2), { mark: (e) => /aeruginosa/.test(e.res) }), ['<12/09> B/C (peri x2): -', '★        U/C (void): P. aeruginosa >100,000']);
  assert.ok(L.pathoRank('B/C (peri x2)') < L.pathoRank('Sp/C') && L.pathoRank('Sp/C') < L.pathoRank('Fungus/C (blood)') && L.pathoRank('Fungus/C (blood)') < L.pathoRank('CRPA, CRAB screening'));
});

test('atypical 留 IgM／IgG／Ag（使用者 2026-12-14）；組內照固定順序（2026-12-14 6-1）', () => {
  const E = (label, res) => ({ day: 1203, md: '12/03', label, res });
  const g = L.pathoGroups([E('RSV (NP swab)', '-'), E('Influenza A+B', '-'), E('SARS-CoV-2', '-'), E('EBV viral load', '809'), E('CMV viral load', '552'),
    E('Chlamydia pneumoniae IgM', '-'), E('Mycoplasma IgM', '-'), E('Mycoplasma IgG', '-')]);
  assert.deepEqual(L.pathoLines(g), [
    '<12/03> Influenza A+B, SARS-CoV-2, RSV (NP swab): -',
    '        Chlamydia IgM, Mycoplasma IgM, Mycoplasma IgG: -',
    '        CMV: 552, EBV: 809',
  ]);
});
