// 全部是合成資料，不連 HIS。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const PNLab = require(process.env.PN_LAB_MODULE || '../src/pn-lab');
const table = (name, cols, vals, day = '11/16') => {
  const widths = cols.map((c, i) => Math.max(c.length, vals[i].length));
  const line = (label, values) => label.padEnd(5) + values.map((v, i) => '  ' + v.padEnd(widths[i])).join('');
  return `#. ${name}\n${line('', cols)}\n${line(day, vals)}`;
};
const order = (name, day = 1116) => ({ name, type: '檢驗', act: '新增', startDay: day, startMd: `${Math.floor(day / 100)}/${day % 100}` });
const run = (text, orders = [], note = '') => PNLab.process(text, note, orders, [], 1117);

test('PCR 的 Acinetobacter 名稱變體全部進 Pathogen，其他 Lab 保留', () => {
  for (const name of ['Acinetobacter calcoaceticus-baumannii complex', 'Acinetobacter calcoacceticus-baumannii complex', 'Acinetobacter calcoaceticus baumannii complex', 'Acinetobacter baumannii complex']) {
    const r = run(table('Others', [name, 'LDH'], ['>=1.0E+06 copies/mL', '180']));
    assert.doesNotMatch(r.lab, /Acinetobacter/);
    assert.match(r.lab, /LDH/);
    assert.equal(r.pathogen.length, 1);
    assert.match(r.pathogen[0].res, /Acinetobacter/);
  }
});

test('Amylase 與 lipase 歸 Pancreas；體液 AMY 保持原分組', () => {
  const r = run(table('Others', ['AMY', 'Lip', 'LDH'], ['48', '22', '180']) + '\n' + table('Pleural', ['AMY'], ['80']), [order('Amylase'), order('Lipase')]);
  const groups = PNLab.parse(r.lab);
  assert.deepEqual(groups.find((g) => g.name === 'Pancreas')?.cols, ['AMY', 'Lip']);
  assert.deepEqual(groups.find((g) => g.name === 'Others')?.cols, ['LDH']);
  assert.deepEqual(groups.find((g) => g.name === 'Pleural')?.cols, ['AMY']);
  assert.doesNotMatch(r.lab, /pending/);
});

test('Spu/C 的結果與尚未發報告醫囑統一寫 Sp/C', () => {
  const r = run('#. Culture:\n[11/16] Spu/C: -', [order('Sputum Culture (Specimen: SPUSITE:)'), order('Sputum Culture (Specimen: SPUSITE:)', 1117)]);
  assert.deepEqual(r.pathogen.map((e) => e.label), ['Sp/C', 'Sp/C']);
  assert.equal(r.pathogen[0].res, '-');
  assert.equal(r.pathogen[1].res, 'pending');
});

test('Blood gas 與 Lactic acid 已有 V gas 結果，不再多出 Others pending', () => {
  const text = table('V gas', ['pH', 'PCO2', 'HCO3', 'BE', 'LA'], ['7.38', '44.2', '25.4', '0.8', '1.10']);
  const r = run(text, [order('Blood gas'), order('Lactic acid')]);
  assert.doesNotMatch(r.lab, /pending|Others/);
  assert.match(r.lab, /V gas/);
});

test('A gas 的結果也可完成 Blood gas 與 LA；另一日真正沒出仍保留 pending', () => {
  const text = table('A gas', ['pH', 'PCO2', 'HCO3', 'LA'], ['7.42', '39.1', '24.6', '1.20']);
  const r = run(text, [order('Blood gas'), order('Lactic acid'), order('Blood gas', 1117), order('Lactic acid', 1117)]);
  assert.doesNotMatch(r.lab, /11\/16\s+pending/);
  assert.match(r.lab, /11\/17\s+pending/);
  assert.doesNotMatch(r.lab, /Others/);
});

test('只有 LA 時不能當成 Blood gas 已出；血氣未含 LA 時仍標 LA pending', () => {
  const la = run(table('V gas', ['LA'], ['1.10']), [order('Blood gas')]);
  assert.match(la.lab, /pending/);
  const gas = run(table('A gas', ['pH', 'PCO2', 'HCO3'], ['7.42', '39.1', '24.6']), [order('Lactic acid')]);
  assert.match(gas.lab, /pending/);
});

test('明確的動脈血氣醫囑不能用靜脈血氣完成', () => {
  const text = table('V gas', ['pH', 'PCO2', 'HCO3', 'LA'], ['7.38', '44.2', '25.4', '1.10']);
  const r = run(text, [order('Blood gas (Specimen: ABG)'), order('Lactic acid')]);
  assert.match(r.lab, /#. A gas\n11\/16\s+pending/);
  assert.doesNotMatch(r.lab, /pending \(LA\)/);
});

test('Pancreas 新醫囑尚無結果時仍標 pending', () => {
  const r = run('', [order('Amylase'), order('Lipase')]);
  assert.match(r.lab, /#. Pancreas\n11\/16\s+pending/);
  assert.doesNotMatch(r.lab, /Others/);
});

test('既有 pending 對應正常且不變更 ECG 排除、Drug 與肝凝血分類', () => {
  const text = [table('Liver', ['T-Bil'], ['0.8']), table('Coagulation', ['aPTT'], ['31']), table('Others', ['Tacrolimus'], ['4.5'])].join('\n');
  const r = run(text, [order('BIL T'), order('PTT'), order('ECG routine'), order('Tacrolimus, FK-506')]);
  assert.doesNotMatch(r.lab, /pending|ECG|Others/);
  assert.match(r.lab, /#. Drug/);
});

test('stool OB 隔日才採到檢體：保留報告採檢日並解除前一日 pending', () => {
  const r = run(table('Stool', ['O.B.'], ['1+'], '11/17'), [order('Occult blood(o-tolidine) (Specimen:STO)')]);
  assert.doesNotMatch(r.lab, /pending|Others/);
  assert.match(r.lab, /11\/17\s+1\+/);
  assert.doesNotMatch(r.lab, /11\/16/);
});

test('P 與 P (STAT) 對應同日 Renal & e- 的 P', () => {
  for (const name of ['P', 'P (STAT) (Specimen:BLO)']) {
    const r = run(table('Electrolytes', ['P'], ['3.4'], '11/17'), [order(name, 1117)]);
    assert.doesNotMatch(r.lab, /pending|Others/);
    assert.match(r.lab, /Renal & e-/);
  }
});

test('stool OB 真正沒報告時仍在 Stool 標 pending', () => {
  const r = run('', [order('Occult blood(o-tolidine) (Specimen:STO)')]);
  assert.match(r.lab, /#. Stool\n11\/16\s+pending \(OB\)/);
  assert.doesNotMatch(r.lab, /Others/);
});

test('同份隔日 stool 報告不能同時完成兩天各開的一筆 OB', () => {
  const r = run(table('Stool', ['OB'], ['1+'], '11/17'), [order('Occult blood(o-tolidine) (Specimen:STO)'), order('Occult blood(o-tolidine) (Specimen:STO)', 1117)]);
  assert.match(r.lab, /11\/16\s+pending \(OB\)/);
  assert.doesNotMatch(r.lab, /11\/17\s+pending/);
});

test('兩個以上舊日期或其他 stool 項目不會被較晚 OB 結果任意解除', () => {
  const old = run(table('Stool', ['OB'], ['1+'], '11/17'), [order('Occult blood(o-tolidine) (Specimen:STO)', 1114)]);
  assert.match(old.lab, /11\/14\s+pending/);
  const other = run(table('Stool', ['WBC'], ['2-3'], '11/17'), [order('Occult blood(o-tolidine) (Specimen:STO)')]);
  assert.match(other.lab, /11\/16\s+pending/);
});

test('以前的 OB 報告不能完成新的醫囑；月末隔日仍能比對', () => {
  const earlier = run(table('Stool', ['OB'], ['1+']), [order('Occult blood (Specimen:STO)', 1117)]);
  assert.match(earlier.lab, /11\/17\s+pending/);
  const monthEnd = PNLab.process(table('Stool', ['OB'], ['1+'], '12/01'), '', [order('Occult blood (Specimen:STO)', 1130)], [], 1201);
  assert.doesNotMatch(monthEnd.lab, /pending/);
  assert.match(monthEnd.lab, /12\/01\s+1\+/);
});

test('Stool O.B. 寫法也算潛血；名稱裡碰巧有 ob 的 stool 檢查不算', () => {
  const ob = run(table('Stool', ['O.B.'], ['1+'], '11/17'), [order('Stool O.B. (Specimen:STO)')]);
  assert.doesNotMatch(ob.lab, /pending/);
  const other = run('', [order('Stool microbiology screen (Specimen:STO)')]);
  assert.doesNotMatch(other.lab, /#. Stool/);
});

test('P 真正缺結果時仍標在 Renal & e-；不誤認 PCT 或 PTT', () => {
  const r = run(table('Electrolytes', ['Na'], ['139'], '11/17'), [order('P (STAT) (Specimen:BLO)', 1117)]);
  const group = PNLab.parse(r.lab).find(g => g.name === 'Renal & e-');
  assert.equal(group?.rows[0].vals.P, 'pending');
  const other = run('', [order('Procalcitonin', 1117), order('PTT', 1117)]);
  assert.doesNotMatch(other.lab, /Renal & e-/);
});

test('抽血醫囑隔天被「修改」改期：原本那天不列 pending', () => {
  const moved = (name, day) => ({ ...order(name, day), act: '修改' });
  const text = table('Hemogram', ['WBC', 'Hb', 'MCV', 'Plt'], ['7.49', '9.7', '98.6', '206'], '11/20') + '\n' + table('Others', ['Tacrolimus'], ['6.1'], '11/20');
  const names = ['CBC & platelet (Specimen:BLO)', 'Tacrolimus, FK-506 (Specimen:BLO)'];
  const r = PNLab.process(text, '', [...names.map((n) => order(n, 1119)), ...names.map((n) => moved(n, 1120))], [], 1122);
  assert.doesNotMatch(r.lab, /11\/19/);
  assert.doesNotMatch(r.lab, /pending/);
  // 沒有改期的醫囑，真的缺結果仍列 pending
  const still = PNLab.process(text, '', [order('CBC & platelet (Specimen:BLO)', 1119)], [], 1122);
  assert.match(still.lab, /11\/19\s+pending/);
});

test('隱藏的項目不進表格、不列 pending；整組隱藏時整組不出現', () => {
  const text = table('Hemogram', ['WBC', 'Hb'], ['7.49', '9.7'], '11/20') + '\n' + table('DC', ['Lym.', 'Mono.'], ['13.4', '10.1'], '11/20');
  const r = PNLab.process(text, '', [order('CBC & platelet (Specimen:BLO)', 1121)], [], 1122, { hide: ['Lym.', 'Mono.', 'Hb', 'WBC', 'MCV', 'Plt'] });
  assert.doesNotMatch(r.lab, /#\. DC|Lym|Hb|WBC/);
  assert.doesNotMatch(r.lab, /pending/);
  const shown = PNLab.process(text, '', [], [], 1122);
  assert.match(shown.lab, /#\. DC/);
});

test('嘔吐物潛血不放 Stool，列在 Others 並標檢體', () => {
  const r = run(table('Stool', ['O.B.'], ['1+'], '11/16'), [order('Occult blood(o-tolidine) (Specimen:VOM)', 1117)]);
  assert.doesNotMatch(r.lab.split('#. Others')[0], /pending/);
  assert.match(r.lab, /#\. Others\n11\/17\s+pending \(Occult blood \(vomitus\)\)/);
});

test('未發報告頁沒有同種檢體登記：寫 not collected；有登記或沒載入：仍寫 pending', () => {
  const ms = (md, h = 10) => +new Date(2026, Math.floor(md / 100) - 1, md % 100, h);
  const orders = [order('Occult blood(o-tolidine) (Specimen:VOM)', 1119)];
  const bronch = [{ t: ms(1120), spec: 'BRONCHIAL WASHING' }];
  const nc = PNLab.process('', '', orders, [], 1122, { unconfirmed: bronch });
  assert.match(nc.lab, /11\/19\s+not collected \(Occult blood \(vomitus\)\)/);
  const got = PNLab.process('', '', orders, [], 1122, { unconfirmed: [...bronch, { t: ms(1119, 15), spec: 'Vomitus' }] });
  assert.match(got.lab, /11\/19\s+pending/);
  const unknown = PNLab.process('', '', orders, [], 1122);
  assert.match(unknown.lab, /11\/19\s+pending/);
  // 認不出檢體代碼時不猜
  const noSpec = PNLab.process('', '', [order('Some odd test', 1119)], [], 1122, { unconfirmed: [] });
  assert.match(noSpec.lab, /11\/19\s+pending/);
});

test('培養醫囑：同種檢體沒登記寫 not collected，上一篇的 not collected 下次仍會再帶', () => {
  const ms = (md) => +new Date(2026, Math.floor(md / 100) - 1, md % 100, 10);
  const orders = [order('Common aerobic pathogen culture (Specimen:SPUSITE:)', 1121)];
  const nc = PNLab.process('', '', orders, [], 1122, { unconfirmed: [{ t: ms(1120), spec: 'BRONCHIAL WASHING' }] });
  assert.deepEqual(nc.pathogen.map((e) => [e.label, e.res]), [['Sp/C', 'not collected']]);
  const got = PNLab.process('', '', orders, [], 1122, { unconfirmed: [{ t: ms(1121), spec: 'SPUTUM (EXPECTORATED)' }] });
  assert.equal(got.pathogen[0].res, 'pending');
  // BLOSITE: 這種寫法只取前三碼
  const blood = PNLab.process('', '', [order('CBC & platelet (Specimen:BLOSITE:)', 1121)], [], 1122, { unconfirmed: [] });
  assert.match(blood.lab, /11\/21\s+not collected/);
});

test('勾選帶入的抽血日：只帶勾選的日子；沒勾的日子有結果時不另列 pending', () => {
  const text = '#. Hemogram\n       WBC   Hb\n11/18  6.1   9.9\n11/20  7.49  9.7\n11/21  8.0   9.5';
  const r = PNLab.process(text, '', [order('CBC & platelet (Specimen:BLO)', 1121)], [], 1122, { days: [1118, 1120] });
  assert.match(r.lab, /11\/18/);
  assert.match(r.lab, /11\/20/);
  assert.doesNotMatch(r.lab, /11\/21/);
  const none = PNLab.process(text, '', [], [], 1122, { days: [] });
  assert.equal(none.lab, '');
  const dflt = PNLab.process(text, '[Lab]\n#. Hemogram\n       WBC\n11/18  6.1', [], [], 1122);
  assert.doesNotMatch(dflt.lab, /11\/18/);
  assert.match(dflt.lab, /11\/21/);
});

test('Bilirubin, total／direct、Total Protein 對到 Liver；有結果不列 pending 或 not collected', () => {
  const text = '#. Liver\n       ALT  T-Bil  D-Bil  TP\n11/18  20   1.2    0.4    -\n11/20  22   1.1    -      6.5\n#. Others\n       HbA1c\n11/19  6.1';
  const orders = [order('Bilirubin, direct (Specimen:BLOSITE:)', 1118), order('Bilirubin, total (SITE:Specimen:BLO)', 1118), order('Total Protein(STAT) (SITE:Specimen:BLO)', 1120), order('HbA1c (Specimen:BLO)', 1119)];
  const r = PNLab.process(text, '', orders, [], 1122, { unconfirmed: [] });
  assert.doesNotMatch(r.lab, /pending|not collected/);
});

test('當天血液已有結果：對照不到的抽血醫囑最多寫 pending，不寫 not collected', () => {
  const text = '#. Hemogram\n       WBC\n11/18  6.1';
  const r = PNLab.process(text, '', [order('Some rare assay (Specimen:BLO)', 1118)], [], 1122, { unconfirmed: [] });
  assert.match(r.lab, /11\/18\s+pending \(Some rare assay\)/);
});

test('抗藥性菌篩檢醫囑歸 Pathogen，不因名稱有 Vancomycin 變成 #. Drug pending', () => {
  const text = '#. Hemogram\n       WBC\n11/14  9.1\n#. Culture:\n[11/14] Swab: VRE (-)';
  const screen = order('Screening for Vancomycin-resistant entercocci(入院檢查) (Specimen:ANSSITE:)', 1114);
  const r = PNLab.process(text, '', [screen], [], 1115);
  assert.doesNotMatch(r.lab, /Drug|pending/);
  assert.deepEqual(r.pathogen.map((e) => e.res), ['VRE (-)']);
  const mrsa = PNLab.process('#. Hemogram\n       WBC\n11/17  9.1', '', [order('Screening for methicillin-resistant staphylococcus aureus (Specimen:NASSITE:)', 1117)], [], 1117);
  assert.doesNotMatch(mrsa.lab, /pending/);
  assert.equal(mrsa.pathogen.length, 1);
  assert.equal(mrsa.pathogen[0].res, 'pending');
  const trough = PNLab.process(text, '', [order('Vancomycin trough (Specimen:BLO)', 1114)], [], 1115);
  assert.match(trough.lab, /#\. Drug\n11\/14\s+pending \(Vancomycin\)/);
});

test('TB PCR、Chlamydiae Antigen 這類病原檢驗醫囑歸 Pathogen，不列在 Lab 的 Others', () => {
  const r = run('', [order('TB PCR (Specimen: SPUSITE:EXPECTORATED)'), order('Chlamydiae Antigen (Specimen: SPUSITE:EXPECTORATED)')]);
  assert.doesNotMatch(r.lab, /TB PCR|Chlamyd|pending/);
  assert.deepEqual(r.pathogen.map((e) => `${e.label}: ${e.res}`), ['TB PCR (sputum): pending', 'Chlamydia Ag (sputum): pending']);
});

test('病原檢驗的結果在 Lab 表格（Others 的 TB PCR 欄）：搬到 Pathogen，醫囑不再算 pending', () => {
  const r = run(table('Others', ['TB PCR', 'LDH'], ['Neg', '180']), [order('TB PCR (Specimen: SPUSITE:)', 1115)]);
  assert.doesNotMatch(r.lab, /TB PCR/);
  assert.match(r.lab, /LDH/);
  assert.deepEqual(r.pathogen.map((e) => `${e.label}: ${e.res}`), ['TB PCR: Neg']);
});

test('影像改開：同部位同種檢查只留最後開的那筆，日期寫開立日；停用的不算', () => {
  const img = (name, act, orderDay, hm) => ({ name, type: '影醫', act, startDay: 1130, startMd: '11/30', orderDay, at: orderDay * 1440 + hm });
  const rows = [img('CT With Contrast-Chest', '新增', 1130, 600), img('CT With/Without Contrast-Chest', '新增', 1201, 540), img('Chest : PA View', '新增', 1130, 500), img('Chest : PA View', '停用', 1130, 700)];
  const r = PNLab.process('', '', rows, [], 1203);
  assert.deepEqual(r.image.map((e) => `<${e.md}> ${e.title}`), ['<12/01> CT With/Without Contrast-Chest']);
});

test('不同天的追蹤影像各自保留', () => {
  const img = (day) => ({ name: 'Chest : AP View (Supine)', type: '影醫', act: '新增', startDay: day, startMd: `${Math.floor(day / 100)}/${day % 100}` });
  const r = PNLab.process('', '', [img(1201), img(1203)], [], 1203);
  assert.equal(r.image.length, 2);
});

test('PACS 清單為準：做了沒報告的照 PACS 寫日期與名稱，被 PACS 涵蓋的醫囑不重複，還沒做的醫囑照列', () => {
  const img = (name, day) => ({ name, type: '影醫', act: '新增', startDay: day, startMd: `${Math.floor(day / 100)}/${day % 100}` });
  const rows = [img('CT With Contrast-Chest', 1130), img('CT With/Without Contrast-Chest', 1130), img('Chest : AP View (Supine)', 1130), img('Chest : AP View (Supine)', 1203)];
  const reported = [{ day: 1130, title: 'Chest : AP View (Supine)' }];
  const pacsDone = [{ day: 1201, title: 'CT With/Without Contrast-Chest' }, { day: 1130, title: 'Chest : AP View (Supine)' }, { day: 1103, title: 'Transthoracic cardiac echo' }];
  const r = PNLab.process('', '', rows, reported, 1203, { pacsDone });
  assert.deepEqual(r.image.map((e) => `<${e.md}> ${e.title}`), ['<12/01> CT With/Without Contrast-Chest', '<12/03> Chest : AP View (Supine)']);
});

test('hide 寫「組名|欄位」只在那一組不帶：A gas 不帶 SO2、V gas 照帶 pH（使用者 2026-12-16）', () => {
  const text = table('A gas', ['pH', 'PCO2', 'PO2', 'SO2'], ['7.41', '38', '92', '97']) + '\n' + table('V gas', ['pH', 'PCO2'], ['7.35', '45']);
  const r = PNLab.process(text, '', [], [], 1117, { hide: ['A gas|SO2', 'A gas|pH'] });
  const groups = PNLab.parse(r.lab);
  assert.deepEqual(groups.find((g) => g.name === 'A gas')?.cols, ['PCO2', 'PO2']);
  assert.deepEqual(groups.find((g) => g.name === 'V gas')?.cols, ['pH', 'PCO2']);
});

test('醫囑 FDP 歸 Coagulation、ACTH 與 Cortisol 歸 Adrenal 的 pending（使用者 2026-12-16）', () => {
  const r = run(table('Hemogram', ['WBC'], ['8.1']), [order('FDP(STAT) (Specimen:BLO)'), order('Adrenocorticotropic hormone,ACTH (Specimen:BLO採檢時機:)'), order('Cortisol (Specimen:BLO採檢時機:)')]);
  assert.match(r.lab, /#\. Coagulation[\s\S]*pending/);
  assert.match(r.lab, /#\. Adrenal[\s\S]*pending/);
});
