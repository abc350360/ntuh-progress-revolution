// 全病房交班單（Google Sheet 端）：依交班單文字裡的標記上色，上完色把標記拿掉。
//   [Lab] 格子裡值後面的「↑」：那個值紅色粗體；「↓」：藍色粗體（和工作畫面 Lab 表格同一組顏色）。
//     箭頭換成空白，不是刪掉：刪掉的話同一列後面的值會往左移一格，表格就對不齊了。
//   [Pathogen] 段落裡行首的「★」：陽性病原，整行紅色粗體，★ 刪掉。
// 只動開頭是 [Lab] 的格子和 [Pathogen] 段落，其他欄位（例如 Course 裡自己寫的「Cr↑」）不動。
// 貼上（一般 Ctrl+V，或經 Citrix 帶過來的純文字）會觸發 onEdit 自動上色；也可以用選單「交班單 → 整張工作表重新上色」。
// 標記拿掉之後再按一次不會有變化（顏色已經在了）。
// 安裝：交班用的 Google Sheet →「擴充功能 → Apps Script」，整段貼上取代原本的內容，按儲存。見 README。
const PNW_HI = '#ad1f2d';
const PNW_LO = '#1a59a0';

function onOpen() {
  SpreadsheetApp.getUi().createMenu('交班單').addItem('整張工作表重新上色', 'pnwColorSheet').addToUi();
}

function onEdit(e) {
  if (e && e.range) pnwColorRange(e.range);
}

function pnwColorSheet() {
  pnwColorRange(SpreadsheetApp.getActiveSheet().getDataRange());
}

/**
 * 純文字的處理（不碰 SpreadsheetApp，可以單獨測）：回傳拿掉標記後的文字、舊位置對到新位置的 map，
 * 和要上色的範圍（舊文字的位置）。沒有要處理的標記時回傳 null。
 */
function pnwPlan(src) {
  const hi = [], lo = [], pos = [];
  const isLab = /^\s*\[Lab\]/.test(src);
  if (isLab) {
    const re = /([^\s↑↓]+)([↑↓])/g;
    let m;
    while ((m = re.exec(src))) (m[2] === '↑' ? hi : lo).push([m.index, m.index + m[1].length]);
  }
  // [Pathogen] 段落：到下一個 [X] 標題為止
  let inPatho = false, at = 0;
  const star = [];
  for (const line of src.split('\n')) {
    if (/^\[[^\]]+\]\s*$/.test(line)) inPatho = /^\[Pathogen\]/.test(line);
    else if (inPatho && line.charAt(0) === '★') { star.push(at); pos.push([at, at + line.length]); }
    at += line.length + 1;
  }
  if (!hi.length && !lo.length && !star.length) return null;
  const starAt = new Set(star);
  let text = '';
  const map = [];
  for (let i = 0; i < src.length; i++) {
    map[i] = text.length;
    const c = src.charAt(i);
    if (starAt.has(i)) continue;
    if (isLab && (c === '↑' || c === '↓')) {
      // 行尾的直接刪掉（後面沒有欄位要對齊），中間的換成空白
      const next = src.charAt(i + 1);
      if (next !== '' && next !== '\n') text += ' ';
      continue;
    }
    text += c;
  }
  map[src.length] = text.length;
  return { text, map, hi, lo, pos };
}

function pnwColorRange(range) {
  const vals = range.getDisplayValues();
  if (!vals.some((row) => row.some((v) => /[↑↓★]/.test(v)))) return;
  const rich = range.getRichTextValues();
  const hi = SpreadsheetApp.newTextStyle().setForegroundColor(PNW_HI).setBold(true).build();
  const lo = SpreadsheetApp.newTextStyle().setForegroundColor(PNW_LO).setBold(true).build();
  vals.forEach((row, i) => row.forEach((t, j) => {
    const rt = rich[i][j];
    if (!rt || !/[↑↓★]/.test(t)) return;
    const src = rt.getText();
    const p = pnwPlan(src);
    if (!p) return;
    const b = SpreadsheetApp.newRichTextValue().setText(p.text);
    // 原本的格式（字型、大小）照搬到新位置
    for (const run of rt.getRuns()) {
      const s = p.map[run.getStartIndex()], e = p.map[run.getEndIndex()];
      if (e > s) b.setTextStyle(s, e, run.getTextStyle());
    }
    const put = (list, style) => list.forEach(([s, e]) => { if (p.map[e] > p.map[s]) b.setTextStyle(p.map[s], p.map[e], style); });
    put(p.hi, hi); put(p.lo, lo); put(p.pos, hi);
    range.getCell(i + 1, j + 1).setRichTextValue(b.build());
  }));
}

if (typeof module !== 'undefined') module.exports = { pnwPlan };
