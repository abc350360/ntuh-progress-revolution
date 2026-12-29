// node tests/handoff-core.test.js — 全病房交班單整理規則的測試（假資料）
const assert = require('assert');
const C = require('../src/workspace/handoff-core.js');
const now = new Date(2026, 11, 6, 10, 0).getTime();
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok', name); };

t('段落名稱對照', () => {
  for (const [h, k] of [['Event', 'event'], ['Today event', 'event'], ['Interval Events', 'event'], ['Timeline', 'event'], ['Antibotics', 'abx'], ['Anti', 'abx'],
    ['Cx', 'pathogen'], ['Microbiology', 'pathogen'], ['Positive culture', 'pathogen'], ['Lab summary', 'lab'], ['Cardiac Echo', 'exam'], ['POCUS', 'exam'],
    ['Diet', 'nutrition'], ['O2 demand', 'o2'], ['Respiration', 'o2'], ['circulation', 'cir'], ['Cir', 'cir'], ['Tubes', 'tube'], ['focused PE', 'pe'], ['PE/NE', 'pe'],
    ['Code/Key person', 'code'], ['Pneumonia', 'plan'], ['Diagnostic', 'plan'], ['Active', 'diag'], ['Underlying', 'diag']]) assert.strictEqual(C.kindOf(h), k, h);
});

t('行首日期的各種寫法', () => {
  const f = (s) => { const h = C.headDate(s); return h && [h.mo, h.d, h.dx, h.mo2, h.d2, h.rest]; };
  assert.deepStrictEqual(f('12/1: Fever'), [12, 1, '', 0, 0, 'Fever']);
  assert.deepStrictEqual(f('- 12/04 CRP 35>17'), [12, 4, '', 0, 0, 'CRP 35>17']);
  assert.deepStrictEqual(f('1120 Admitted'), [11, 20, '', 0, 0, 'Admitted']);
  assert.deepStrictEqual(f('092X Persistent fever'), [9, 25, '2X', 0, 0, 'Persistent fever']);
  assert.deepStrictEqual(f('0603–0911 Recurrent syncope'), [6, 3, '', 9, 11, 'Recurrent syncope']);
  assert.deepStrictEqual(f('2026/12/01: Echo done'), [12, 1, '', 0, 0, 'Echo done']);
  assert.deepStrictEqual(f('<11/26> CT'), [11, 26, '', 0, 0, 'CT']);
  assert.strictEqual(C.headDate('1. Inf. control'), null);
  assert.strictEqual(C.headDate('1000 kcal'), null);
  assert.strictEqual(C.headDate('12/03 18:15').rest, '18:15');
});

t('沒寫年份的日期：比今天晚兩天以上的是去年（過去病史），11 月是今年', () => {
  assert.strictEqual(new Date(C.msOf(11, 20, now)).getFullYear(), 2026);
  assert.strictEqual(new Date(C.msOf(12, 7, now)).getFullYear(), 2026);
  assert.strictEqual(new Date(C.msOf(12, 16, now)).getFullYear(), 2025);
  assert.strictEqual(new Date(C.msOf(12, 30, now)).getFullYear(), 2025);
  const jan = new Date(2027, 0, 3).getTime();
  assert.strictEqual(new Date(C.msOf(12, 28, jan)).getFullYear(), 2026);
});

t('Event 段：續行接在同一筆、倒序寫也照日期排', () => {
  const text = ['[Active]', '#. Pneumonia', '', '[Event]', '1118 Discuss with ID', '     add acyclovir', '1117 Try collar then desaturation', '     > back to ventilator', '[Plan]', '- keep'].join('\n');
  const es = C.mergeEntries([C.timelineOf(text, now, false)]);
  assert.strictEqual(C.courseText(es), '- 11/17 Try collar then desaturation; → back to ventilator\n- 11/18 Discuss with ID; add acyclovir');
});

t('筆記 ==Timeline==：只讀那一段', () => {
  const nb = '==Timeline==\n- 11/26 CT: diverticulitis\n- 11/27 Admitted\n==Course==\nlong text';
  assert.deepStrictEqual(C.timelineOf(nb, now, true).map((e) => e.md), ['11/26', '11/27']);
});

t('標題像 timeline 的筆記沒有段落標題：讀開頭那段，遇到 [Pathogen] 停', () => {
  const nb = '10/04 Fever to ED\n      > Rapiacta\n10/16 Fever, suspect HAP\n\n[Pathogen]\n10/07 S/C(-)';
  assert.deepStrictEqual(C.timelineOf(nb, now, true).map((e) => `${e.md} ${e.text}`), ['10/04 Fever to ED; → Rapiacta', '10/16 Fever, suspect HAP']);
});

t('Today event 沒寫日期：算 note 那天', () => {
  const es = C.todayEvent('[Today event]\n- fair spirit\n- paracentesis', new Date(2026, 10, 30, 9).getTime());
  assert.deepStrictEqual(es.map((e) => `${e.md} ${e.text}`), ['11/30 fair spirit; paracentesis']);
});

t('合併：同一天內容相近的只留一筆', () => {
  const a = [{ ms: 1, md: '12/01', text: 'CT: perforation. Contact CRS' }];
  const b = [{ ms: 1, md: '12/01', text: 'CT perforation, contact CRS' }, { ms: 2, md: '12/02', text: 'Fever' }];
  assert.strictEqual(C.mergeEntries([a, b]).length, 2);
});

t('診斷：[Active] 到 [Underlying] 結束', () => {
  const p = '[Active]\n#. Pneumonia\n#. AKI\n\n[Underlying]\n#. HTN\n\n[Plan]\n- abx';
  assert.strictEqual(C.diagnosisOf(p), '[Active]\n#. Pneumonia\n#. AKI\n\n[Underlying]\n#. HTN');
  assert.strictEqual(C.diagnosisOf('{Diagnosis}\n[Active]\n#. X'), '[Active]\n#. X');
});

t('分段：問題段落進計畫，資料段落分開', () => {
  const b = C.bucket('[Pneumonia]\n- Brosym\n[Lab]\n12/01 WBC 10\n[Diet]\nNPO\n[Cardiac Echo]\nEF 60%');
  assert.deepStrictEqual(Object.keys(b).sort(), ['exam', 'lab', 'nutrition', 'plan']);
  assert.strictEqual(b.plan[0], '[Pneumonia]\n- Brosym');
});

t('Lab：每張表留最近 3 列，整欄空的拿掉', () => {
  const lab = ['#. Hemogram', '       WBC    Hb    CRP', '11/28  9.1    10.2  -', '11/30  10.21  11.4  14.78', '12/02  12.12  11.5  35.65', '12/04  9.78   10.9  17.92',
    '#. Liver', '       ALT  T-Bil', '11/20  -    1.2', '12/04  8    -', '12/05  pending (Liver)'].join('\n');
  assert.strictEqual(C.trimLab(lab), ['CBC   WBC   Hb   CRP', '11/30 10.21 11.4 14.78', '12/02 12.12 11.5 35.65', '12/04 9.78  10.9 17.92',
    'Liver ALT T-Bil', '11/20 -   1.2', '12/04 8   -', '12/05 pending (Liver)'].join('\n'));
});

t('Lab：不放 DC、只留指定日期的列、整組沒列就不放、中文字算兩格寬、太長的格子截短', () => {
  const lab = ['#. DC', '       Lym.', '12/04  12.7',
    '#. Cardiac', '       TnT          NT-proBNP', '11/29  101.00 (危)  556.00', '12/04  98.40        -',
    '#. Coagulation', '       PT', '11/14  10.7',
    '#. Others', '       PCR', '12/03  Mycoplasma pneumoniae(肺炎黴漿菌): Negative'].join('\n');
  const keepRow = (md) => md >= '12/01';
  assert.strictEqual(C.trimLab(lab, { keepRow }), ['Cardiac TnT', '12/04   98.40', 'Other PCR', '12/03 Mycoplasma pn…'].join('\n'));
  assert.strictEqual(C.trimLab(lab, { drop: null }).split('\n').slice(0, 5).join('\n'), ['DC    Lym.', '12/04 12.7', 'Cardiac TnT         NT-proBNP', '11/29   101.00 (危) 556.00', '12/04   98.40       -'].join('\n'));
  assert.strictEqual(C.dw('(危)'), 4);
});

t('交班單 HTML：Sheet 剪貼簿格式、換行用真的換行字元、表格欄用等寬字型', () => {
  const h = C.sheetHtml([['A1', 'x<y\nz', '', '', '', '[Abx]\nBrosym  2 g', '', '']]);
  assert.ok(h.startsWith('<google-sheets-html-origin>'));
  assert.ok(h.includes('>x&lt;y\nz</td>'));
  assert.ok(/font-family:Roboto Mono;[^>]*>\[Abx\]\nBrosym  2 g<\/td>/.test(h));
  assert.ok(/font-family:Arial;font-size:8pt;wrap-strategy:4/.test(h));
});

t('ChatGPT：去識別、指令、回覆切回各病人', () => {
  assert.strictEqual(C.deidentify('王小明 A123456789 chart 1234567 on 2026/11/12', ['王小明']), '病人 <ID> chart <No> on 2026/11/12');
  // 醫院與醫師名字保留（使用者要知道之前在哪裡看誰）
  assert.strictEqual(C.deidentify('brought to Family medicine Dr. Wang OPD at 某某醫院', []), 'brought to Family medicine Dr. Wang OPD at 某某醫院');
  const pr = C.prompt([{ key: 'P01', text: 'After admission...' }]);
  assert.ok(pr.includes('### P01\nAfter admission...'));
  const got = C.parseReply('好的：\n### P01\n- 11/26 CT\n* 11/27 Admitted\n\n### P02\n- ??/?? Fever\n說明文字');
  assert.deepStrictEqual(got, { P01: '- 11/26 CT\n- 11/27 Admitted', P02: '- ??/?? Fever' });
  // 代號加粗、程式碼區塊、直接選取畫面文字複製（沒有 ### 與 -）、• 與 1. 清單、行內粗體
  assert.deepStrictEqual(C.parseReply('```text\n### **P28**\n\n- ??/?? Poor intake for 2 weeks\n- 12/03 **NTUH ER**; Af RVR\n```'), { P28: '- ??/?? Poor intake for 2 weeks\n- 12/03 NTUH ER; Af RVR' });
  assert.deepStrictEqual(C.parseReply('P03\n??/?? Fever\n12/08 Cefmetazole → Tazocin\nP04:\n• 11/27 Admitted\n1. 11/28–11/30 Tazocin'), { P03: '- ??/?? Fever\n- 12/08 Cefmetazole → Tazocin', P04: '- 11/27 Admitted\n- 11/28–11/30 Tazocin' });
  const es = C.entriesFromCourse(got.P02 + '\n- 11/20 X', now);
  assert.deepStrictEqual(es.map((e) => e.md), ['??/??', '11/20']);
});

t('ChatGPT：濃縮成言簡意賅的指令、分批', () => {
  const pr = C.prompt([{ key: 'P01', text: '【timeline】\n- 11/16 (v) try collar' }]);
  assert.ok(/一眼看完/.test(pr) && /不要寫：/.test(pr) && /家屬的決定與意見/.test(pr) && !/不刪內容/.test(pr));
  // 指令裡的範例不能被當成回覆的一位病人
  assert.deepStrictEqual(Object.keys(C.parseReply(pr)), ['P01']);
  assert.ok(pr.includes('```text') && pr.endsWith('### P01\n【timeline】\n- 11/16 (v) try collar'));
  const items = [{ key: 'P01', text: 'a'.repeat(15000) }, { key: 'P02', text: 'b'.repeat(15000) }, { key: 'P03', text: 'c'.repeat(8000) }, { key: 'P04', text: 'd'.repeat(30000) }];
  assert.deepStrictEqual(C.prompts(items).map((b) => b.keys), [['P01'], ['P02', 'P03'], ['P04']]);
  assert.ok(C.prompts(items)[1].text.includes('### P02\n') && C.prompts(items)[1].text.includes('### P03\n'));
});

t('course：同一天併成一行、行內分隔線', () => {
  const ms = (d) => new Date(2026, 10, d).getTime();
  const es = [{ ms: ms(17), md: '11/17', text: 'try collar' }, { ms: ms(17) + 1, md: '11/17', text: 'Consider laxis' }, { ms: ms(18), md: '11/18', text: 'HoTN; --------------night shift--------------------; desat' }];
  assert.strictEqual(C.courseText(es), '- 11/17 try collar; Consider laxis\n- 11/18 HoTN; night shift: desat');
  const und = [{ ms: -Infinity, md: '??/??', text: 'a' }, { ms: -Infinity, md: '??/??', text: 'b' }];
  assert.strictEqual(C.courseText(und), '- ??/?? a\n- ??/?? b');
});

t('敘述型判斷', () => {
  assert.ok(C.isNarrative('After admission, empirical antibiotic therapy with Brosym was initiated for suspected pneumonia. Hematology consultation was arranged due to elevated uric acid and LDH levels.'.repeat(2)));
  assert.ok(!C.isNarrative('- 11/26 CT\n- 11/27 Admitted\n- 11/28 Fever'));
});

t('TSV：有換行或引號的格子加引號', () => {
  assert.strictEqual(C.tsv([['a', 'b\nc', 'd"e']]), 'a\t"b\nc"\t"d""e"');
});

t('對齊', () => {
  assert.strictEqual(C.align([['Brosym', '2000 mg', '11/23- D14'], ['Vancomycin', '1 g', '12/01- D6']]), 'Brosym     2000 mg 11/23- D14\nVancomycin 1 g     12/01- D6');
});

t('比日期行縮排更深的日期行算續行', () => {
  const es = C.entries(['1117 try collar', '     11/13 broncho HSV-1', '1118 add acyclovir'], now);
  assert.deepStrictEqual(es.map((e) => `${e.md} ${e.text}`), ['11/17 try collar; 11/13 broncho HSV-1', '11/18 add acyclovir']);
  assert.strictEqual(C.entries(['- 12/05 Stable ======'], now)[0].text, 'Stable');
});

t('course：入院兩週前的略掉、最多 30 筆', () => {
  const adm = new Date(2026, 10, 20).getTime();
  const es = [{ ms: new Date(2026, 5, 1).getTime(), md: '06/01', text: 'old' }, { ms: new Date(2026, 10, 21).getTime(), md: '11/21', text: 'new' }];
  assert.strictEqual(C.courseText(es, adm), '（略：入院兩週前的 1 筆）\n- 11/21 new');
  const many = Array.from({ length: 35 }, (_, i) => ({ ms: adm + i * 3600000, md: '11/20', text: 'e' + i }));
  assert.ok(C.courseText(many, adm).startsWith('（略：較早的 5 筆）\n- 11/20 e5'));
});

t('admission note 的病史：去掉 #. 過去病史', () => {
  const adm = 'Admission Note\n主訴(Chief Complaint)\nFever\n病史(Brief History)\nThis 87-year-old woman has past history of:\n\n#. Fracture, s/p ORIF\n   on 2026/10/31\n#. DM\n\n  She was well until 5 days ago.\n\n  Fever since 11/30.\n過去病史(Past History)\nnone';
  assert.strictEqual(C.hpiOf(adm), 'This 87-year-old woman has past history of:\n\nShe was well until 5 days ago.\n\nFever since 11/30.');
});

t('Lab：日期加時間的標籤不切開、舊的整天 pending 不留', () => {
  const lab = ['#. Hemogram', '             WBC    Hb', '11/30 21:37  10.21  11.4', '12/02        12.12  11.5', '11/27  pending (Flu)', '12/05  pending (CBC)'].join('\n');
  assert.strictEqual(C.trimLab(lab, { keepPending: (md) => md >= '12/03' }), 'CBC         WBC   Hb\n11/30 21:37 10.21 11.4\n12/02       12.12 11.5\n12/05 pending (CBC)');
});

t('timeline 後面另寫的敘述段落不接進最後一筆', () => {
  const long = 'The CVC was removed on 10/14 due to lack of further indication. Increased sputum production with rhonchi was noted on 10/15 without respiratory distress.';
  const lines = ['- 11/25 Insomnia', '- 11/26 Suspected ileus > NPO, IVF', '  CT: mild hydronephrosis', '', 'After admission, intensive PT/OT/ST programs were initiated.',
    'Medical:', long, 'PT:', 'Muscle strength improved.', '- 11/27 Foley insertion', '> removed later', '- 11/28 on Tazocin', '#. Mycoplasma pneumonia, on Cravit', '#. Hypertension'];
  const es = C.entries ? C.entries(lines, new Date(2026, 11, 8).getTime()) : null;
  const got = (es || C.timelineOf('[Course]\n' + lines.join('\n'), new Date(2026, 11, 8).getTime(), true)).map((e) => `${e.md} ${e.text}`);
  assert.deepStrictEqual(got, ['11/25 Insomnia', '11/26 Suspected ileus > NPO, IVF; CT: mild hydronephrosis', '11/27 Foley insertion; → removed later', '11/28 on Tazocin']);
});

t('Lab：抗藥性基因篩檢搬到 Pathogen，其他欄留在表裡', () => {
  const lab = ['#. Others', '       IMP  NDM  KPC  Blood Ketone', '12/03  -    -    -    0.2', '12/06  Neg  Neg  Neg  -', '12/04  pending (Ammonia)',
    '#. Micro', '       IMP  NDM', '12/05  Pos  Neg'].join('\n');
  const { lab: rest, hits } = C.pullLab(lab);
  assert.deepStrictEqual(hits, [{ md: '12/06', label: 'IMP/NDM/KPC', res: 'Neg' }, { md: '12/05', label: 'Resistance gene', res: 'IMP Pos, NDM Neg' }]);
  assert.strictEqual(rest, ['#. Others', '       Blood Ketone', '12/03  0.2', '12/04  pending (Ammonia)', '#. Micro'].join('\n'));
  assert.strictEqual(C.trimLab(rest), 'Other Blood Ketone\n12/03 0.2\n12/04 pending (Ammonia)');
});

t('Lab：第一格剛好 pending 的表格列留在表裡', () => {
  const lab = ['#. Renal & e-', '       BUN      CRE      Mg', '12/03  53.0     3.90     -', '12/04  pending  pending  2.40', '12/04  pending'].join('\n');
  assert.strictEqual(C.trimLab(lab), 'Renal BUN     CRE     Mg\n12/03 53.0    3.90    -\n12/04 pending pending 2.40\n12/04 pending');
});

t('診斷：[Active problem] 與只有 [Diagnosis] 的 free note', () => {
  assert.strictEqual(C.diagnosisOf('[Active problem]\n#. CAP\n[Underlying disease]\n#. CKD'), '[Active]\n#. CAP\n\n[Underlying]\n#. CKD');
  assert.strictEqual(C.diagnosisOf('-----[Plans]-----\n[Epididymitis]\n#. Tazocin\n-----[Diagnosis]-----\n#. Epididymitis\n#. CKD'), '#. Epididymitis\n#. CKD');
});

t('admission note：大標題與 S/O/A/P 變成段落，診斷取 A 段、計畫取 P 段', () => {
  const adm = C.admNorm('臆斷(Tentative Diagnosis)\nUTI\n醫療需求與治療計畫(Medical Needs and Care Plan)\n*87F, UTI\nA：\n[Active]\n#. UTI\n\n[Underlying]\n#. DM\n\n\nP：\n#. UTI\n. Ceftriaxone\n出院規劃(Discharge Planning)\n管路');
  assert.strictEqual(C.diagnosisOf(adm), '[Active]\n#. UTI\n\n[Underlying]\n#. DM');
  assert.strictEqual(C.sections(adm).find((s) => s.h === 'P').lines.join('\n'), '#. UTI\n. Ceftriaxone');
});

t('「# 問題」當段落標題，「#. 診斷」不算', () => {
  const b = C.bucket("# AKI & PE\n- Lasix\n# Mycoplasma pneumonia:\n- Cravit\n#. not a header");
  assert.deepStrictEqual(b.plan, ['[AKI & PE]\n- Lasix', '[Mycoplasma pneumonia]\n- Cravit\n#. not a header']);
  assert.strictEqual(C.diagnosisOf('[Active]\n# Pneumonia\n# AKI\n[Underlying]\n# HTN'), '[Active]\n# Pneumonia\n# AKI\n\n[Underlying]\n# HTN');
});

t('常見醫學名詞縮寫', () => {
  assert.strictEqual(C.abbreviate('#. Type 2 diabetes mellitus with nephropathy\n#. Hospital-acquired pneumonia\n#. Hypertension'), '#. T2DM with nephropathy\n#. HAP\n#. HTN');
  assert.strictEqual(C.abbreviate('Diabetes mellitus, type 2 (T2DM); Pulmonary hypertension; end stage renal disease on hemodialysis'), 'T2DM; PH; ESRD on HD');
  assert.strictEqual(C.abbreviate('Non-ST elevation myocardial infarction s/p PCI; Atrial fibrillation with rapid ventricular response'), 'NSTEMI s/p PCI; AF with RVR');
  assert.strictEqual(C.abbreviate('Catheter-associated urinary tract infection; upper GI bleeding; status post TACE'), 'CAUTI; UGIB; s/p TACE');
  // 單字的一部分不換
  assert.strictEqual(C.abbreviate('Hypertensive urgency; antihypertension'), 'Hypertensive urgency; antihypertension');
});

t('影像短名稱：X 光 CXR／KUB，CT 寫部位', () => {
  const f = (s) => { const r = C.imgName(s); return `${r.name}${r.xray ? ' xr' : ''}`; };
  assert.strictEqual(f('Chest : AP View (Supine)'), 'CXR xr');
  assert.strictEqual(f('Chest PA (portable)'), 'CXR xr');
  assert.strictEqual(f('KUB'), 'KUB xr');
  assert.strictEqual(f('Abdomen : Supine'), 'KUB xr');
  assert.strictEqual(f('L-spine : AP & Lateral'), 'L-spine xr');
  assert.strictEqual(f('Knee (Rt) : AP & Lateral'), 'XR-Rt Knee xr');
  assert.strictEqual(f('Chest CT without contrast'), 'CT-Chest');
  assert.strictEqual(f('CT of abdomen and pelvis with/without contrast'), 'CT-Abdomen');
  assert.strictEqual(f('Brain CT without contrast'), 'CT-Brain');
  assert.strictEqual(f('MRI of brain with contrast'), 'MRI-Brain');
  assert.strictEqual(f('Sonography of abdomen'), 'Sono-Abdomen');
  assert.strictEqual(f('Echocardiography (TTE)'), 'Echo');
});

t('病原陽性判斷', () => {
  assert.strictEqual(C.pathoPositive('B/C (peri/CVC)', '-/K. pneumoniae (CR)'), true);
  assert.strictEqual(C.pathoPositive('B/C ×2', '-/-'), false);
  assert.strictEqual(C.pathoPositive('U/C', 'pending'), false);
  assert.strictEqual(C.pathoPositive('Sp/C', 'P. aeruginosa (prelim)'), true);
  assert.strictEqual(C.pathoPositive('GS (sputum)', 'PMN (3+); Epithelial (<10)'), false);
  assert.strictEqual(C.pathoPositive('GS (sputum)', 'GNB (2+); PMN (3+)'), true);
  assert.strictEqual(C.pathoPositive('IMP/NDM/VIM', 'Neg'), false);
  assert.strictEqual(C.pathoPositive('Syphilis', 'Non-reactive'), false);
});

t('Lab 高低標記：高的值後面 ↑、低的 ↓，欄寬跟著標記算', () => {
  const lab = '#. Hemogram:\n       WBC   Hb   PLT\n12/05  12.3  9.1  250\n12/06  8.0   7.2  90';
  const lv = { 'WBC|12/05|12.3': 'hi', 'Hb|12/06|7.2': 'lo', 'PLT|12/06|90': 'lo' };
  assert.strictEqual(C.trimLab(lab, { level: (c, d, v) => lv[`${c}|${d}|${v}`] || null }), 'CBC   WBC   Hb   PLT\n12/05 12.3↑ 9.1  250\n12/06 8.0   7.2↓ 90↓');
  assert.strictEqual(C.trimLab(lab), 'CBC   WBC  Hb  PLT\n12/05 12.3 9.1 250\n12/06 8.0  7.2 90');
});

t('2026-12-09 第二輪：PNA、T1–4RF、正常菌叢不算陽性、影像分類', () => {
  assert.strictEqual(C.abbreviate('Hospital-acquired pneumonia; Aspiration pneumonia; Klebsiella pneumoniae; Type II respiratory failure; type 1 RF'), 'HAP; Aspiration PNA; Kp; T2RF; T1RF');
  assert.strictEqual(C.pathoPositive('Sp/C', 'Normal mixed flora'), false);
  assert.strictEqual(C.pathoPositive('Throat/C', 'Normal throat flora (prelim)'), false);
  assert.strictEqual(C.pathoPositive('Sp/C', 'K. pneumoniae; Normal mixed flora'), true);
  // 帳本把 GS 接在 Mixed flora 後面、品質不良寫「品質差」（2026-12-15）：仍然不算陽性、算陰性
  const mf = 'Mixed flora; GPC in cluster, GPC in chains 2+; GPB, GNB 4+; Epi. (>25/LPF); PMNs (10-25/LPF), 品質差';
  assert.strictEqual(C.pathoPositive('Sp/C', mf), false);
  assert.strictEqual(C.allNeg(mf), true);
  assert.strictEqual(C.pathoPositive('Sp/C', 'K. pneumoniae 3+, 品質差'), true);
  assert.strictEqual(C.pathoPositive('Sp/C', 'GNB 1+; PMNs (>25/LPF), 品質差'), true);
  const k = (s) => C.imgName(s).kind;
  assert.deepStrictEqual(['Chest PA', 'KUB', 'L-spine AP', 'CT of abdomen', 'Brain MRI', 'Echocardiography', 'Sonography of abdomen', 'PET/CT'].map(k), ['CXR', 'KUB', 'X-ray', 'CT', 'MRI', 'Echo', 'Sono', 'Image']);
});

t('AFS 陰性不標 ★（使用者 2026-12-09）；陰性判斷給 7 天規則用', () => {
  assert.strictEqual(C.pathoPositive('AFS (sputum)', 'Acid fast bacilli - negative'), false);
  assert.strictEqual(C.pathoPositive('AFS (sputum)', 'Neg.'), false);
  assert.strictEqual(C.pathoPositive('AFS (sputum)', 'AFB - positive (1+)'), true);
  assert.strictEqual(C.pathoPositive('MRSA PCR', 'MRSA not detected'), false);
  assert.strictEqual(C.pathoPositive('Influenza', 'Influenza A (-); Influenza B (-)'), false);
  assert.strictEqual(C.allNeg('Neg.'), true);
  assert.strictEqual(C.allNeg('-/-'), true);
  assert.strictEqual(C.allNeg('Normal mixed flora'), true);
  assert.strictEqual(C.allNeg('pending'), false);
  assert.strictEqual(C.allNeg('-/pending'), false);
  assert.strictEqual(C.allNeg('-/K. pneumoniae'), false);
});

t('含糖點滴與靜脈營養的熱量', () => {
  const k = (name, generic, dose, freq) => C.fluidKcal({ name, generic, dose, freq });
  assert.strictEqual(k('(PPN) Bfluid 1000 mL/bag', 'Amino Acid 3%, Glucose 7.5%, Electrolyte', '1000 mL', 'QD'), 420);
  assert.strictEqual(k('Taita No.5 400 mL/bag (台5)', 'Dextrose and Electrolyte Solution', '800 mL', 'QD'), 320);
  assert.strictEqual(k('警瓶 Vitagen Inj 50% 500 mL/btl', 'Dextrose', '250 mL', 'QD'), 500);
  assert.strictEqual(k('D5W 500 mL/bag', '', '500 mL', 'Q12H'), 200);
  assert.strictEqual(k('(PPN) Bfluid 1000 mL/bag', 'Amino Acid 3%, Glucose 7.5%, Electrolyte', '1 bag', 'QD'), 420);
  assert.strictEqual(k('Lipofundin 20% 250 mL/btl', 'Soybean oil 20%', '250 mL', 'QD'), 500);
  assert.strictEqual(k('Kabiven 1440 mL/bag', 'Glucose 11%, Amino acids', '1440 mL', 'QD'), null);
  assert.strictEqual(k('Taita No.5 400 mL/bag', '', '400 mL', 'AS ORDER'), null);
});

t('2026-12-09 第三批縮寫：血管、菌名、給藥、心臟、神經', () => {
  const a = C.abbreviate;
  assert.strictEqual(a('Left middle cerebral artery infarction s/p endovascular thrombectomy; right middle cerebral a. stenosis; basilar artery occlusion'), 'Left MCA infarction s/p EVT; right MCA stenosis; BA occlusion');
  assert.strictEqual(a('Left anterior descending artery 90% stenosis s/p drug-eluting stent, on dual antiplatelet therapy'), 'LAD 90% stenosis s/p DES, on DAPT');
  assert.strictEqual(a('Carbapenem-resistant Klebsiella pneumoniae; Pseudomonas aeruginosa wild type; Enterobacter cloacae complex; Burkholderia cepacia complex'), 'CRKP; PsA WT; ECC; BCC');
  assert.strictEqual(a('-/K. pneumoniae; P. aeruginosa/-'), '-/Kp; PsA/-');
  assert.strictEqual(a('Carbapenem-resistant ECC'), 'CR ECC');
  assert.strictEqual(a('Meropenem prolonged infusion via central venous catheter; chemotherapy'), 'Meropenem pIF via CVC; ChTx');
  assert.strictEqual(a('Hypotension; Acute gastroenteritis; Herniated intervertebral disc; Left hip fracture'), 'HoTN; AGE; HIVD; Left hip fx');
  assert.strictEqual(a('Cardiopulmonary cerebral resuscitation then venoarterial extracorporeal membrane oxygenation; VV ECMO; extracorporeal membrane oxygenation'), 'CPCR then VA-ECMO; VV-ECMO; ECMO');
  assert.strictEqual(a('Heart failure with improved ejection fraction; heart failure with reduced EF; Heart failure'), 'HFimEF; HFrEF; HF');
  assert.strictEqual(a('Direct oral anticoagulants; Blood culture x2; urine culture; sputum culture'), 'DOAC; B/C x2; U/C; Sp/C');
  assert.strictEqual(a("Parkinson's disease, Hoehn and Yahr stage 3"), 'PD, H&Y stage 3');
});

t('短欄位遇到「#」問題列表就結束；Meds 依 ATC 分類、照開始時間排', () => {
  const b = C.bucket('[Code/Key person]\nAggressive/brother and sister\n#. Septic shock #. T1RF #. AKI\n#. HAP, CRPsA\n- Keep Polymyxin B\n\n[Nutrition]\n- Diet: Fluid restriction < 1500ml/d\n#. CAP\n- Empirical ceftriaxone');
  assert.deepStrictEqual(b.code, ['[Code/Key person]\nAggressive/brother and sister']);
  assert.deepStrictEqual(b.nutrition, ['[Nutrition]\n- Diet: Fluid restriction < 1500ml/d']);
  assert.deepStrictEqual(b.plan, ['#. Septic shock #. T1RF #. AKI\n#. HAP, CRPsA\n- Keep Polymyxin B', '#. CAP\n- Empirical ceftriaxone']);
  const g = C.medGroups([{ n: 'Takepron', atc: ['A02BC03'], start: 3 }, { n: 'Cortisone', atc: ['H02AB10'], start: 2 }, { n: 'Glucobay', atc: ['A10BF01'], start: 1 }, { n: 'X', atc: [], start: 1 }]);
  assert.deepStrictEqual(g.map((x) => [x.name, x.items.map((i) => i.n)]), [['腸胃與代謝', ['Glucobay', 'Takepron']], ['荷爾蒙', ['Cortisone']], ['其他', ['X']]]);
});

t('timeline 裡縮排的 [POCUS] 是行內標記，不是段落', () => {
  const txt = '[Timeline]\n11/20  [POCUS] mild left pleural effusion\n       => keep diuretics\n11/23  WBC(-)\n       [POCUS] no PE, IVC 15mm\n11/24  Add Zanadip for HTN\n\n[Antibotics]\n11/18- Ceftriaxone';
  const b = C.bucket(txt);
  assert.strictEqual(b.exam, undefined);
  assert.ok(/11\/24  Add Zanadip/.test(b.event[0]) && /\[POCUS\] no PE/.test(b.event[0]));
  assert.ok(b.abx[0].includes('Ceftriaxone'));
  assert.strictEqual(C.bucket('[POCUS]\nno PE, IVC 15mm').exam[0], '[POCUS]\nno PE, IVC 15mm');
});

t('[Nutrition]：飲食醫令＋含糖點滴與靜脈營養（交班單與病程頁共用）', () => {
  const today = [
    { name: '(PPN) Bfluid 1000 mL/bag', generic: 'Amino acids 3%, Glucose 7.5%', dose: '1000 mL', route: 'IV', freq: 'QD', atc: ['B05BA10'] },
    { name: 'Taita No.5 500 mL/btl', generic: 'Glucose', dose: '500 mL', route: 'IV', freq: 'QD', atc: [] },
    { name: 'Glucose 50% 20 mL', generic: 'Glucose', dose: '40 mL', route: 'IV', freq: 'STAT', atc: [] },
    { name: 'Brosym 1 g', generic: 'Cefoperazone', dose: '2 g', route: 'IV', freq: 'Q12H', atc: ['J01DD62'] },
  ];
  const ls = C.nutritionLines(['管灌飲食 (營養品X, 熱量1500)'], today);
  assert.strictEqual(ls[0], '管灌飲食 (營養品X, 熱量1500)');
  assert.ok(/^Bfluid \(PPN\) 1000 mL QD ≈\d+ kcal\/d$/.test(ls[1]), ls[1]);
  assert.ok(/^Taita No\.5 500 mL QD/.test(ls[2]), ls[2]);
  assert.ok(/^IV ≈\d+ kcal\/d$/.test(ls[3]) && ls.length === 4, ls.join('|'));
  assert.deepStrictEqual(C.nutritionLines(null, null), []);
});

t('藥歷劑量不寫 keep／流速／稀釋液', () => {
  const his = require('fs').readFileSync(require('path').join(__dirname, '../src/workspace/his.js'), 'utf8');
  const src = his.match(/const doseOf = \(rx\) => ([\s\S]*?\.slice\(0, 60\));/)[1];
  const doseOf = new Function('rx', 'return ' + src);
  assert.strictEqual(doseOf('2000 mg IV Q8H keep 流速:100mL/時'), '2000 mg IV Q8H');
  assert.strictEqual(doseOf('1 g IV Q8H 流速:100mL/時'), '1 g IV Q8H');
  assert.strictEqual(doseOf('1 g IV Q8H,流速:100mL/時 for 7 days'), '1 g IV Q8H');
  assert.strictEqual(doseOf('500 mg IV QD in NS 100 mL'), '500 mg IV QD');
  assert.strictEqual(doseOf('100 mg PO BID'), '100 mg PO BID');
});

t('Abx 理由：先用 note [Abx] 的「|」，沒有再從計畫／Course 找理由句', () => {
  const abx = 'Supecef 2000mg IV Q12H 12/02- D3 | Emp. for cholecystitis\nCefuroxime IV 1500 mg Q8H 11/23-12/03 DC';
  const body = [
    '- 11/27 Admitted. Persistent mild fever → Flumarin upgraded to Tazocin. Defervescence.',
    '- 12/02 Fever last night, Tazocin> Mepem; CRP 35>17',
    '[Abx]', 'Cefuroxime IV 1500 mg Q8H 11/23-12/03 DC',
    '#. UTI', '. Cefuroxime 11/23-12/03 completed',
    '. Keep Tazocin 4.5g q6h',
  ].join('\n');
  assert.strictEqual(C.abxReason(abx, body, ['Supecef', 'Cefoperazone']), '| Emp. for cholecystitis');
  // 最新一次提到、有理由字眼的那一句；同一行用「;」分開的其他句子不帶
  assert.strictEqual(C.abxReason(abx, body, ['Tazocin', 'Piperacillin']), '| 12/02 Fever last night, Tazocin> Mepem');
  assert.strictEqual(C.abxReason(abx, body, ['Flumarin', 'Flomoxef']), '| 11/27 Persistent mild fever → Flumarin upgraded to Tazocin');
  // [Abx] 清單裡沒有「|」的那行、沒有理由字眼的句子都不算
  assert.strictEqual(C.abxReason(abx, body, ['Cefuroxime', 'Cefuroxime']), '');
  assert.strictEqual(C.abxReason('', '', ['Abc']), '');
  // 待辦清單裡帶問號的項目不是理由；同一行的其他項目切開來看
  assert.strictEqual(C.abxReason('', '12/10 check: (1)BiPAP休3hr? (2)CVC換PICC? (4)DC Baktar? (5)pursue adrenal profile', ['Baktar']), '');
  assert.strictEqual(C.abxReason('', '1209 Fever, DC brosym for no infection sign', ['Brosym']), '| 1209 Fever, DC brosym for no infection sign');
});

t('Abx 理由：assessment／筆記的抗生素清單（emp./def./for）先抓，同藥多段靠開始日對', () => {
  const now = new Date(2026, 11, 9).getTime();
  const at = (m, d) => new Date(2026, m - 1, d, 10).getTime();
  const ap = [
    '#. HAP',
    '- Cefepime 2000mg IF QD 11/25-11/27 emp. for HAP D/C and changed to Tazocin due to suspected encephalopathy',
    '- Tazocin 3000mg IF Q6H 11/28-11/30 emp. for HAP',
    '- HD Brosym 1119-1202 def. wtAB',
    '- Brosym 1204- emp.',
    '. Ceftriaxone emp. 11/29-12/07',
    '. 11/18-12/02 Clarithromycin emp. for CAP/UTI',
    '1. Diflucan 12/03-(12/13) def. 11/27 U/C: Candida albicans',
    '. Cefuroxime 11/23-12/03 completed',
  ].join('\n');
  const R = (keys, m, d, texts) => C.abxReason('', ap, keys, { start: at(m, d), now, texts });
  assert.strictEqual(R(['Maxipime', 'Cefepime'], 11, 25), '| emp. for HAP D/C and changed to Tazocin due to suspected encephalopathy');
  assert.strictEqual(R(['Tazocin', 'Piperacillin'], 11, 28), '| emp. for HAP');
  // 同一個藥兩段：各對各的開始日
  assert.strictEqual(R(['Brosym', 'Cefoperazone'], 11, 19), '| def. wtAB');
  assert.strictEqual(R(['Brosym', 'Cefoperazone'], 12, 4), '| emp.');
  assert.strictEqual(R(['Rocephin', 'Ceftriaxone'], 11, 29), '| emp.');
  assert.strictEqual(R(['Klaricid', 'Clarithromycin'], 11, 18), '| emp. for CAP/UTI');
  assert.strictEqual(R(['Diflucan', 'Fluconazole'], 12, 3), '| def. 11/27 U/C: Candida albicans');
  // 清單上的日期對不到 HIS 這段療程就不用
  assert.strictEqual(R(['Tazocin', 'Piperacillin'], 12, 8), '');
  assert.strictEqual(R(['Cefuroxime'], 11, 23), '');
  // 筆記的寫法
  assert.strictEqual(R(['Tazocin', 'Piperacillin'], 11, 28, ['']), '| emp. for HAP');
  assert.strictEqual(C.abxReason('', '', ['Tazocin'], { start: at(11, 28), now, texts: ['抗生素歷程\n11/28-30 Tazocin(Supecef意識差)'] }), '| Supecef意識差');
  assert.strictEqual(C.abxReason('', '', ['Brosym'], { start: at(12, 5), now, texts: ['Brosym: 12/05- emp.'] }), '| emp.');
  // 括號裡的日期、拖到下一句的敘述
  assert.strictEqual(C.abxReason('', '', ['Tazocin'], { start: at(10, 16), now, texts: ['Tazocin (10/16-10/17) → Brosym (10/17-10/24) due to diarrhea)'] }), '');
  assert.strictEqual(C.abxReason('', '', ['Brosym'], { start: at(10, 17), now, texts: ['Tazocin (10/16-10/17) → Brosym (10/17-10/24) due to diarrhea)'] }), '| due to diarrhea');
  assert.strictEqual(C.abxReason('', '', ['Flumarin'], { start: at(11, 26), now, texts: ['Flumarin was started on 11/26 due to fever (38.8°C), with subsequent defervescence. Bronchodilator was given.'] }), '| due to fever (38.8°C)');
  assert.strictEqual(C.abxReason('', '', ['Mepem'], { start: at(11, 8), now, texts: ['Mepem 11/08-11/11 def. PsA with CTX-M. Then shift.'] }), '| def. PsA with CTX-M');
  // 「換」後面的理由是下一個藥的；沒寫日期的清單行只給最近那段療程
  assert.strictEqual(C.abxReason('', '', ['Tazocin'], { start: at(10, 16), now, texts: ['> Tazocin (10/17 換 Brosym due to diarrhea)'] }), '| 換 Brosym due to diarrhea');
  assert.strictEqual(C.abxReason('', '', ['Brosym'], { start: at(10, 17), now, latest: false, texts: ['- Brosym emp for HAP'] }), '');
  assert.strictEqual(C.abxReason('', '', ['Brosym'], { start: at(10, 17), now, latest: false, texts: ['> Tazocin (10/17 換 Brosym due to diarrhea)'] }), '| due to diarrhea');
  assert.strictEqual(C.abxReason('', '', ['Brosym'], { start: at(11, 20), now, texts: ['- Brosym emp for HAP'] }), '| emp for HAP');
  assert.strictEqual(C.abxReason('', 'CVC-related infection (S. capitis) > CVC replacement, Targocid', ['Targocid']), '| CVC-related infection (S. capitis) > CVC replacement, Targocid');
  assert.strictEqual(C.abxReason('', '12/9 Ceftriaxone, shift to Cefepime (12/9-', ['Cefepime']), '| 12/9 Ceftriaxone, shift to Cefepime');
  // HIS 帶進來的括號說明不是理由
  assert.strictEqual(C.abxReason('', 'Tazocin 2000 mg IF Q6H 12/08- (based on piperacillin content)\nVemlidy 1 tab PO QDPC 12/03- (tenofovir alafenamide)', ['Tazocin'], { start: at(12, 8), now }), '');
  assert.strictEqual(C.abxReason('', 'Tazocin 2000 mg IF Q6H 12/08- (based on piperacillin content)\nVemlidy 1 tab PO QDPC 12/03- (tenofovir alafenamide)', ['Vemlidy'], { start: at(12, 3), now }), '');
  // [Abx] 的「|」後面只是劑量說明就不算
  assert.strictEqual(C.abxReason('Tazocin 2000 mg IF Q6H | based on piperacillin content\nVemlidy 1 tab | tenofovir alafenamide', '', ['Tazocin']), '');
  assert.strictEqual(C.abxReason('Tazocin 2000 mg IF Q6H | based on piperacillin content\nVemlidy 1 tab | tenofovir alafenamide', '', ['Vemlidy']), '');
  // 沒寫日期的清單行：藥名要在行首
  assert.strictEqual(C.abxReason('', 'Doxycycline for Mycoplasma Ag +', ['Doxycycline'], { start: at(11, 29), now }), '| for Mycoplasma Ag +');
});

t('Abx 理由：最後翻筆記的 Course，行首日期要落在這段療程裡', () => {
  const now = new Date(2026, 11, 9).getTime();
  const at = (m, d) => new Date(2026, m - 1, d, 10).getTime();
  const course = ['> 0921 Aspiration pneumonia > Tazocin, HFNC', '> 1028 UTI (E. coli) > Ciprofloxacin → Cephalexin', '> 1110 Recurrent UTI > Cephalexin'].join('\n');
  const R = (keys, s, e, extra = {}) => C.abxReason('', '', keys, { course: [course], start: s, end: e, now, ...extra });
  assert.strictEqual(R(['Tazocin'], at(9, 21), at(9, 24)), '| 0921 Aspiration pneumonia > Tazocin, HFNC');
  // 同一個藥兩段：各拿自己期間的那行
  assert.strictEqual(R(['Cephalexin'], at(10, 30), at(11, 6)), '| 1028 UTI (E. coli) > Ciprofloxacin → Cephalexin');
  assert.strictEqual(R(['Cephalexin'], at(11, 10), at(11, 16)), '| 1110 Recurrent UTI > Cephalexin');
  // 期間外的不拿
  assert.strictEqual(R(['Tazocin'], at(12, 4), null), '');
  // 最新 note 有就用 note 的
  assert.strictEqual(C.abxReason('', '- 12/05 Fever → Tazocin', ['Tazocin'], { course: [course], start: at(12, 5), now }), '| 12/05 Fever → Tazocin');
  // 句中的日期也要落在療程裡
  const para = 'After admission on 2026/11/13, ceftriaxone and teicoplanin were given for cellulitis. Rapiacta + anidulafungin (10/14 換 fluconazole)';
  assert.strictEqual(C.abxReason('', '', ['Targocid', 'Teicoplanin'], { course: [para], start: at(12, 8), now }), '');
  assert.strictEqual(C.abxReason('', '', ['Targocid', 'Teicoplanin'], { course: [para], start: at(11, 13), end: at(11, 20), now }), '| After admission on 2026/11/13, ceftriaxone and teicoplanin were given for cellulitis');
  assert.strictEqual(C.abxReason('', '', ['Rapiacta'], { course: [para], start: at(11, 5), end: at(11, 5), now }), '');
  // 筆記裡沒寫日期的：只給最近那段療程
  assert.strictEqual(C.abxReason('', '', ['Brosym'], { course: ['Tazocin 換 Brosym due to diarrhea'], start: at(10, 17), end: at(10, 24), now, latest: false }), '');
  assert.strictEqual(C.abxReason('', '', ['Brosym'], { course: ['Tazocin 換 Brosym due to diarrhea'], start: at(11, 20), now }), '| Tazocin 換 Brosym due to diarrhea');
});

t('給氧判讀：裝置以紀錄為準，只有數字時用當時的常規給氧醫囑，都沒有就不猜', () => {
  const h = (x) => x * 3600e3;
  const ord = C.o2Orders([
    { ms: h(1), name: 'On O2 nasal cannula 特殊醫囑 2 L/min', act: '新增' },
    { ms: h(10), name: 'On O2 nasal cannula 特殊醫囑 2 L/min', act: '刪除' },
    { ms: h(10), name: 'HFNC 特殊醫囑', act: '新增' },          // 開頭不是 On／O2 的不收
    { ms: h(12), name: 'On O2 mask 特殊醫囑 6 L/min Frequency: PRN', act: '新增' },
  ]);
  assert.deepStrictEqual(ord.map((o) => [o.txt, o.b && o.b / 3600e3]), [['N/C 2L', 10], ['Mask 6L PRN', null]]);
  const f = (t, o2) => { const r = C.o2Of({ t: h(t), o2 }, ord); return [r.txt, r.from]; };
  assert.deepStrictEqual(f(5, '1.0L Cannula'), ['N/C 1L', '紀錄']);
  assert.deepStrictEqual(f(5, '3L'), ['N/C 3L', '醫囑']);
  assert.deepStrictEqual(f(11, '3L'), ['3L', '']);                // 醫囑已刪
  assert.deepStrictEqual(f(13, '3L'), ['3L', '']);                // PRN 的不拿來補
  assert.deepStrictEqual(f(13, '40% 40L'), ['HFNC 40% 40L', '流量']);
  assert.deepStrictEqual(C.o2Of({ t: h(5), o2: '' }, ord).txt, 'RA');
  assert.deepStrictEqual(C.o2Of({ t: h(5), o2: '2L' }).txt, '2L'); // 沒給醫囑
});

t('病程 note 的 [O2] 一行：HFNC(30%,30L) SpO2: 99%（使用者 2026-12-15）', () => {
  const h = (x) => x * 3600e3;
  const ord = C.o2Orders([
    { ms: h(1), name: 'On O2 nasal cannula 特殊醫囑 2 L/min', act: '新增' },
    { ms: h(10), name: 'On O2 nasal cannula 特殊醫囑 2 L/min', act: '刪除' },
    { ms: h(20), name: 'On BiPAP with facial mask 特殊醫囑 IPAP 12 EPAP 6 FiO2: 40%', act: '新增' },
  ]);
  const f = (t, o2, spo2 = 96, o2dev) => { const r = C.o2Line({ t: h(t), o2, spo2, o2dev }, ord); return [r.text, r.from]; };
  assert.deepStrictEqual(f(5, '30%,30L'), ['HFNC(30%,30L) SpO2: 96%', '流量']);
  assert.deepStrictEqual(f(5, '%,1.0L,Cannula'), ['N/C(1L) SpO2: 96%', '紀錄']);
  assert.deepStrictEqual(f(5, '3L'), ['N/C(3L) SpO2: 96%', '醫囑']);          // 只有數字：裝置依醫囑
  assert.deepStrictEqual(f(5, ''), ['RA SpO2: 96%', '']);                      // 紀錄沒填：RA，N/C 醫囑停氧後常沒刪（2026-12-29）
  assert.deepStrictEqual(f(21, ''), ['BiPAP(40%,IPAP 12,EPAP 6) SpO2: 96%', '醫囑']); // BiPAP／呼吸器的醫囑還是拿來補
  assert.deepStrictEqual(f(11, ''), ['RA SpO2: 96%', '']);                     // 醫囑已刪、紀錄沒填
  assert.deepStrictEqual(f(11, '3L'), ['O2(3L) SpO2: 96%', '紀錄']);          // 有數字、沒裝置也沒醫囑：不猜裝置
  assert.deepStrictEqual(f(21, '', 98, 'BiPAP'), ['BiPAP(40%,IPAP 12,EPAP 6) SpO2: 98%', '紀錄']); // 只勾裝置：設定用同裝置的醫囑
  assert.deepStrictEqual(f(11, '21%'), ['RA SpO2: 96%', '']);
  assert.deepStrictEqual(C.o2Line(null, ord), { text: '', from: '' });
});

t('入摘病史：去掉 History taken by 那行與 Present illness 標題', () => {
  const adm = '病史(Brief History)\nHistory taken by M6甲, revised by Y2乙\n\n【Present illness】\nThis is a 80-year-old male.\nFever since 12/04.\n個人史(Personal History)\nnil';
  assert.strictEqual(C.hpiOf(adm), 'This is a 80-year-old male.\nFever since 12/04.');
});

console.log(`${n} tests passed`);
