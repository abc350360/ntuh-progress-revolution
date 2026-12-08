// 全病房交班單（Google Sheet 端）：依交班單文字裡的標記上色。
//   值後面的「↑」：那個值紅色粗體；「↓」：藍色粗體（和工作畫面 Lab 表格同一組顏色）
//   行首的「★」：陽性病原，整行紅色粗體
// 貼上（一般 Ctrl+V，或經 Citrix 帶過來的純文字）會觸發 onEdit 自動上色；
// 也可以用選單「交班單 → 整張工作表重新上色」。只改文字顏色與粗細，不改內容。
// 安裝：交班用的 Google Sheet →「擴充功能 → Apps Script」，整段貼上取代原本的內容，按儲存。見 README。
const PNW_HI = '#ad1f2d';
const PNW_LO = '#1a59a0';
const PNW_MARK = /[↑↓★]/;

function onOpen() {
  SpreadsheetApp.getUi().createMenu('交班單').addItem('整張工作表重新上色', 'pnwColorSheet').addToUi();
}

function onEdit(e) {
  if (e && e.range) pnwColorRange(e.range);
}

function pnwColorSheet() {
  pnwColorRange(SpreadsheetApp.getActiveSheet().getDataRange());
}

function pnwColorRange(range) {
  const vals = range.getDisplayValues();
  if (!vals.some((row) => row.some((v) => PNW_MARK.test(v)))) return;
  const rich = range.getRichTextValues();
  const hi = SpreadsheetApp.newTextStyle().setForegroundColor(PNW_HI).setBold(true).build();
  const lo = SpreadsheetApp.newTextStyle().setForegroundColor(PNW_LO).setBold(true).build();
  vals.forEach((row, i) => row.forEach((t, j) => {
    const rt = rich[i][j];
    if (!rt || !PNW_MARK.test(t)) return;
    const b = rt.copy();
    let m;
    const val = /\S+([↑↓])/g; // 12.3↑、<0.5↓
    while ((m = val.exec(t))) b.setTextStyle(m.index, m.index + m[0].length, m[1] === '↑' ? hi : lo);
    const pos = /^★.*$/gm;
    while ((m = pos.exec(t))) if (m[0].length) b.setTextStyle(m.index, m.index + m[0].length, hi);
    range.getCell(i + 1, j + 1).setRichTextValue(b.build());
  }));
}
