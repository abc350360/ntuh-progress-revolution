// node tests/handoff-color.test.js — Google Sheet 端上色腳本（sheets/handoff-color.gs）的文字處理（假資料）
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const ctx = { module: { exports: {} } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../sheets/handoff-color.gs'), 'utf8'), ctx);
const pnwPlan = (s) => JSON.parse(JSON.stringify(ctx.module.exports.pnwPlan(s))); // vm 裡的陣列換成這邊的，deepStrictEqual 才比得了
const cut = (s, [a, b]) => s.slice(a, b);

// Lab：箭頭換成空白（對齊不變），上色範圍是值本身
const lab = '[Lab]\nCBC   WBC   Hb   PLT\n12/05 12.3↑ 9.1  250\n12/06 8.0   7.2↓ 90↓';
const p = pnwPlan(lab);
assert.strictEqual(p.text, '[Lab]\nCBC   WBC   Hb   PLT\n12/05 12.3  9.1  250\n12/06 8.0   7.2  90');
assert.deepStrictEqual(p.hi.map((r) => cut(lab, r)), ['12.3']);
assert.deepStrictEqual(p.lo.map((r) => cut(lab, r)), ['7.2', '90']);
assert.deepStrictEqual(p.hi.map(([a, b]) => p.text.slice(p.map[a], p.map[b])), ['12.3']);
// 中間欄的值位置不變（對齊）；行尾的箭頭直接刪掉，不留尾端空白
const L0 = lab.split('\n'), L1 = p.text.split('\n');
assert.strictEqual(L1[2].indexOf('9.1'), L0[2].indexOf('9.1'));
assert.strictEqual(L1[3].indexOf('90'), L0[3].indexOf('90'));
assert.ok(!/ $/m.test(p.text));

// Pathogen：★ 刪掉，整行上色；[Abx] 段落裡的 ★ 不動
const f = '[Abx]\n★memo\n\n[Pathogen]\n★<12/03> B/C: -/K. pneumoniae (CR)\n<12/04> U/C: -';
const q = pnwPlan(f);
assert.strictEqual(q.text, '[Abx]\n★memo\n\n[Pathogen]\n<12/03> B/C: -/K. pneumoniae (CR)\n<12/04> U/C: -');
assert.deepStrictEqual(q.pos.map(([a, b]) => q.text.slice(q.map[a], q.map[b])), ['<12/03> B/C: -/K. pneumoniae (CR)']);

// 同一天只寫一次日期（2026-12-14）：續行的 ★ 在縮排前面，拿掉之後和日期那行對齊
const g = pnwPlan('[Pathogen]\n<12/09> B/C (peri x2): -\n★        U/C (void): PsA >100,000');
assert.strictEqual(g.text, '[Pathogen]\n<12/09> B/C (peri x2): -\n        U/C (void): PsA >100,000');
assert.deepStrictEqual(g.pos.map(([a, b]) => g.text.slice(g.map[a], g.map[b])), ['        U/C (void): PsA >100,000']);

// 其他欄位（不是 [Lab] 開頭）的箭頭不動；處理過的格子再跑一次沒有變化
assert.strictEqual(pnwPlan('- 12/05 Cr↑ 2.1, CRP↓'), null);
assert.strictEqual(pnwPlan(p.text), null);
assert.strictEqual(pnwPlan(q.text.replace('★memo', 'memo')), null);
console.log('handoff-color: all passed');
