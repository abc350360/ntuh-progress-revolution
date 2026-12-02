// 病房清單（OpenWard.aspx）的「交班複製」：勾好病人後一鍵讀每位最新一篇 note（含 PAP；admission note 轉成文字），
// 照床號排好複製成一段文字，貼給 Codex 做交班單。只讀資料，不寫病歷。
(() => {
  'use strict';
  if (!/\/OpenWard\.aspx$/i.test(location.pathname)) return;
  if (window.top !== window) return;
  if (document.getElementById('pnw-ward-btn')) return;
  const HIS = PNW_HIS;
  const txt = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const two = (n) => String(n).padStart(2, '0');
  const md = (ms) => { const d = new Date(ms); return `${two(d.getMonth() + 1)}/${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };
  const SESSION = new URLSearchParams(location.search).get('SESSION') || '';

  /** 勾選的病人（和 ntuh-progress-writer 的 PN 批次用同一張表） */
  function picked() {
    const table = document.querySelector('[id$="DataGridAccountList"]');
    if (!table) throw new Error('找不到病人清單表格');
    const headRow = [...table.querySelectorAll('tr.tableTitle')].find((r) => r.closest('table') === table);
    const nameCol = headRow ? [...headRow.cells].findIndex((c) => c.textContent.replace(/\s+/g, '') === '姓名') : -1;
    return [...table.querySelectorAll('tr')]
      .filter((r) => r.closest('table') === table && r.querySelector('input[type=checkbox]:checked') && r.querySelector('[id$="PatChartNo"]'))
      .map((r) => {
        const g = (s) => txt(r.querySelector(`[id$="${s}"]`));
        return {
          name: nameCol >= 0 ? txt(r.cells[nameCol]) : '',
          ward: g('WardLabel'), room: g('RoomLabel'), bed: g('BedLabel'),
          chart: g('PatChartNo'),
          acct: ((r.querySelector('[id$="NEWSLabel"]') || { getAttribute: () => '' }).getAttribute('caseno') || '').trim(),
          adm: (r.innerText.match(/\d{4}\/\d{2}\/\d{2}/) || [''])[0],
        };
      });
  }

  const btn = document.createElement('button');
  btn.id = 'pnw-ward-btn'; btn.type = 'button';
  btn.textContent = '交班複製';
  btn.title = '勾好要交班的病人後按這裡：讀每位最新一篇 note（含 PAP），照床號排好複製，到 Codex 貼一次就好。只讀資料。';
  btn.style.cssText = 'position:fixed;left:12px;bottom:64px;z-index:2147483000;padding:7px 12px;border:1px solid #0b6676;border-radius:6px;background:#0f3540;color:#eef5f6;font:600 13px "Segoe UI","Microsoft JhengHei UI",sans-serif;box-shadow:0 2px 6px rgba(0,0,0,.25);cursor:pointer';
  const label = (s) => { btn.textContent = s; };
  let ready = '', busy = false;

  async function copy(text) {
    try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; } } catch (e) { /* 改用舊方法 */ }
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta); ta.select();
    try { return document.execCommand('copy'); } catch (e) { return false; } finally { ta.remove(); }
  }

  btn.addEventListener('click', async () => {
    if (busy) return;
    // 上一次抓完但剪貼簿沒寫進去（瀏覽器要求要在按鈕的當下複製）：這次直接複製
    if (ready) { const ok = await copy(ready); label(ok ? '已複製 ✓（再按重抓）' : '複製失敗，再按一次'); if (ok) ready = ''; return; }
    let pats;
    try { pats = picked(); } catch (e) { alert(e.message); return; }
    if (!pats.length) { alert('還沒有勾選病人：先在清單勾要交班的病人'); return; }
    busy = true;
    const out = new Array(pats.length);
    let done = 0, bad = 0;
    label(`交班 0/${pats.length}…`);
    // 一次兩位，不要一次灌爆院內主機；note 查詢都帶病人識別，不靠「最後載入的病人」
    let next = 0;
    const work = async () => {
      while (next < pats.length) {
        const i = next++, p = pats[i];
        const head = `===== ${p.ward} ${p.room} ${p.bed} ${p.name} ${p.chart} 入院 ${p.adm} =====`;
        try {
          const r = await HIS.sources({ SESSION, acct: p.acct, chart: p.chart, adm: p.adm, personId: '' }).latestNote();
          out[i] = r ? `${head}\n【最新 note】${md(r.n.ms)} ${r.n.title}\n${r.text}` : `${head}\n【最新 note】這次住院沒有 progress 類 note`;
        } catch (e) { bad++; out[i] = `${head}\n【最新 note】讀取失敗：${(e && e.message) || e}`; }
        label(`交班 ${++done}/${pats.length}…`);
      }
    };
    await Promise.all([work(), work()]);
    busy = false;
    const text = `以下是 ${pats.length} 位病人的最新 note，請依交班單規則更新各自那一列（同一位病人只更新、不重複新增）。\n\n` + out.join('\n\n\n');
    const ok = await copy(text);
    if (ok) label(`已複製 ${pats.length} 位 ✓${bad ? `（${bad} 位失敗）` : ''}`);
    else { ready = text; label(`抓好了，按這裡複製（${pats.length} 位）`); }
  });
  document.body.appendChild(btn);
})();
