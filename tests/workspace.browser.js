// 在 prototype/his-mock 頁面 evaluate 此檔；只使用合成資料，禁止在 HIS 執行。
(async () => {
  if (!['localhost', '127.0.0.1'].includes(location.hostname) || !location.pathname.includes('/prototype/his-mock/')) throw new Error('只能在假資料模擬頁執行');
  const w = window.__pnw, M = w.M, root = document.getElementById('pnw-host').shadowRoot;
  if (M.loading.size) throw new Error('請先等模擬頁載入完成');
  const checks = [], check = (name, ok) => checks.push({ name, pass: !!ok });
  const render = async () => { w.render(); await new Promise(requestAnimationFrame); };
  const now = (+new Date()), d = new Date(now), day = `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
  const cols = ['Acinetobacter calcoaceticus baumannii complex', 'AMY', 'Lip', 'LDH'], vals = ['>=1.0E+06 copies/mL', '48', '22', '180'];
  const widths = cols.map((c, i) => Math.max(c.length, vals[i].length));
  const line = (label, values) => label.padEnd(5) + values.map((v, i) => '  ' + v.padEnd(widths[i])).join('');
  const saved = { ...M };
  const fields = w.fields(), editor = document.getElementById(fields.find((f) => /Assessment|BlankContnt/.test(f.id))?.id);
  if (!editor) throw new Error('找不到模擬頁的 note 欄位');
  const textBefore = editor.value;
  try {
    Object.assign(M, { now, base: now - 86400000, micro: [], pending: [], orders: { items: [], rows: [] }, labs: { summary: {
      text: `#. Others\n${line('', cols)}\n${line(day, vals)}\n#. Culture:\n[${day}] Influenza A+B: -`,
      blood: { dates: [day], items: cols.map((name, i) => ({ name, vals: [vals[i]], level: [null], unit: '', ref: '' })) },
      groups: [], special: {}, attach: {}, others: [],
    } } });
    await render();
    const button = [...root.querySelectorAll('button')].find((b) => b.textContent === 'Pathogen');
    check('沒有培養時仍有 Pathogen 整批插入鈕', button);
    editor.value = '[Lab]\n\n[Abx]\n\n[Pathogen]\n'; editor.focus(); editor.setSelectionRange(editor.value.length, editor.value.length);
    editor.dispatchEvent(new Event('click', { bubbles: true }));
    if (button) button.click();
    check('整批 Pathogen 帶入 PCR 與快篩', editor.value.includes('Acinetobacter') && editor.value.includes('Influenza A+B: -'));
    check('Lab 顯示 Pancreas 分組', root.querySelector('#col2').textContent.includes('Pancreas'));
    check('PCR 不留在 Lab Others', !root.querySelector('#col2').textContent.includes('Acinetobacter'));
    const preview = w.pathogenPreview();
    check('一鍵帶入的資料來源也包含 PCR', preview.some((e) => e.text.includes('Acinetobacter')));
    M.micro = [{ no: 'SYNTHETIC', spec: 'SPUTUM', t: now, reported: now, stain: [], orgs: [], neg: ['No growth'], prelim: false, sens: [] }];
    // 插入的文字來自檢驗帳本：給報告頁的假檢體（痰培養、流感快篩）
    const sp = (no, dept, spec, name, val) => ({ no, dept, spec, t: now - 3600000, rep: now, items: [{ name, val, unit: '', ref: '', remark: '' }] });
    M.labs.specimens = [sp('SYNTHETIC', 'B3', 'SPUTUM (EXPECTORATED)', 'ID+DS Sputum Culture #1', 'No growth'), sp('SYNTHETIC2', 'VF', 'Nasopharyngeal Swab', 'Influenza A+B Rapid Screening Test', 'Negative')];
    await render();
    check('培養清單的痰簡稱為 Sp/C', root.querySelector('#col3').textContent.includes('Sp/C'));
    const combined = [...root.querySelectorAll('button')].find((b) => b.textContent === 'Pathogen');
    editor.value = ''; editor.focus(); editor.setSelectionRange(0, 0); editor.dispatchEvent(new Event('click', { bubbles: true }));
    if (combined) combined.click();
    check('整批 Pathogen 同時保留培養與病原檢驗', editor.value.includes('Sp/C: -') && editor.value.includes('Acinetobacter') && editor.value.includes('Influenza A+B: -'));
    M.labs.summary.text += `\n[${day}] Spu/C: -`;
    await render();
    editor.value = `[Lab]\n\n[Abx]\n\n[Pathogen]\n<${day}> Spu/C: pending\n`;
    editor.focus(); editor.setSelectionRange(editor.value.length, editor.value.length); editor.dispatchEvent(new Event('click', { bubbles: true }));
    root.querySelector('#btnLabMerge').click();
    check('舊 Spu/C pending 換成 Sp/C 結果且不重複', !editor.value.includes('Spu/C: pending') && (editor.value.match(/Spu?\/C:/g) || []).length === 1 && editor.value.includes('Sp/C: -'));
    const once = editor.value;
    root.querySelector('#btnLabMerge').click();
    check('補進 Lab 與 Pathogen 重按不重複', editor.value === once);
    // 檢驗帳本：同一天各部位的 B/C 寫成一行，原本的「B/C: pending」換掉、不另加一行
    const bc = (no, site, val) => ({ no, dept: 'B2', spec: 'BLOOD ' + site, t: now - 3600000, rep: now, items: [{ name: 'ID+DS Blood. #1', val, unit: '', ref: '', remark: '' }] });
    M.labs.specimens = [bc('261201000001', 'Peripheral', 'No growth after 5 days'), bc('261201000002', 'CVC', 'Escherichia coli')];
    await render();
    editor.value = `[Lab]

[Abx]

[Pathogen]
<${day}> B/C: pending
`;
    editor.focus(); editor.setSelectionRange(editor.value.length, editor.value.length); editor.dispatchEvent(new Event('click', { bubbles: true }));
    root.querySelector('#btnLabMerge').click();
    check('同一天的 B/C 寫成一行 B/C (peri/CVC): -/E. coli，取代原本的 pending', (editor.value.match(/B\/C/g) || []).length === 1 && /B\/C \(peri\/CVC\): -\/E\. coli/.test(editor.value));
    const once2 = editor.value;
    root.querySelector('#btnLabMerge').click();
    check('B/C 重按不重複', editor.value === once2);
    // 同一天日期寫一次、Sp/C 在前；痰 GS 併進還沒出的 Sp/C；同類檢驗併一行（使用者 2026-12-14）
    const S = (no, dept, spec, items) => ({ no, dept, spec, t: now - 3600000, rep: now, items: items.map(([name, val]) => ({ name, val, unit: '', ref: '', remark: '' })) });
    M.labs.specimens = [
      S('261201000011', 'B3', 'SPUTUM (EXPECTORATED)', [["Gram's(GS)#1", 'Gram (-) rods 1+']]),
      S('261201000012', 'SF', 'BLOOD', [['Chlamydia pneumoniae IgM', 'Negative'], ['Mycoplasma pneumoniae IgM', 'Negative']]),
      S('261201000013', 'B2', 'BLOOD Peripheral', [['ID+DS Blood. #1', 'Escherichia coli']]),
    ];
    M.pending = [{ no: '261201000011', dept: 'B3', spec: 'SPUTUM (EXPECTORATED)', t: now - 3000000, items: [{ name: 'ID+DS Sputum Culture', spec: '報告未完成', state: '' }] }];
    await render();
    editor.value = `[Lab]\n\n[Abx]\n\n[Pathogen]\n<${day}> Sp/C: pending\n`;
    editor.focus(); editor.setSelectionRange(editor.value.length, editor.value.length); editor.dispatchEvent(new Event('click', { bubbles: true }));
    root.querySelector('#btnLabMerge').click();
    const pz = editor.value.split('[Pathogen]\n')[1].split('\n').filter((l) => l.trim());
    check('同一天的日期只寫一次、B/C 排在 Sp/C 前面、Sp/C 換成 GS 的結果', pz[0] === `<${day}> B/C (peri): E. coli` && pz[1] === '        Sp/C: GNB 1+' && pz.filter((l) => l.startsWith('<')).length === 1);
    check('Chlamydia、Mycoplasma 併一行（留 IgM）', pz.some((l) => /^ {8}Chlamydia IgM, Mycoplasma IgM: -$/.test(l)));
    const once3 = editor.value;
    root.querySelector('#btnLabMerge').click();
    check('併過的寫法重按不重複', editor.value === once3);
    // 培養出來了：還是寫 GS 結果的那一行換成培養結果
    M.labs.specimens[0].items.push({ name: 'ID+DS Sputum Culture #1', val: 'Klebsiella pneumoniae 2+', unit: '', ref: '', remark: '' });
    M.pending = [];
    await render();
    root.querySelector('#btnLabMerge').click();
    check('Sp/C 的 GS 結果換成培養結果', / {8}Sp\/C: (?:K\.|Klebsiella) pneumoniae 2\+/.test(editor.value) && !/GNB 1\+/.test(editor.value));
  } finally {
    editor.value = textBefore;
    Object.assign(M, saved); await render();
  }
  return { checks, pass: checks.every((c) => c.pass), dateNowReturnsDate: Date.now() instanceof Date };
})();
