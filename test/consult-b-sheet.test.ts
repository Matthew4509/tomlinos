// Spreadsheet faults from the second consultant review: big batches, ranges at the sheet's edge, merges and long text
// that saved but did not reopen, notes on a PivotTable, Replace all in hidden rows, and the like. No browser needed.
// Run: node --test test/consult-b-sheet.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_ROWS, parseCellRef } from '../src/apps/sheet/refs.ts';
import { newValidation } from '../src/apps/sheet/validate.ts';
import { cutInWords, keyOf, Workbook } from '../src/apps/sheet/workbook.ts';

const reopen = (wb: Workbook): Workbook => {
  const back = new Workbook();
  back.load(JSON.parse(wb.serialize()));
  return back;
};
const put = (wb: Workbook, cells: Record<string, string>, s = 0) => {
  for (const [a, v] of Object.entries(cells)) {
    const r = parseCellRef(a)!;
    wb.setInput(s, r.col, r.row, v);
  }
};

test('a batch of more changes than a function call takes (Clear contents on 130,000 cells) is one Undo step (CB14)', () => {
  const wb = new Workbook();
  wb.undoLimit = Number.MAX_SAFE_INTEGER;
  wb.importText(0, 0, 0, Array.from({ length: 65_000 }, (_, i) => `${i},${i}`).join('\n'));
  assert.equal(wb.sheets[0].cells.size, 130_000);
  wb.batch(() => wb.clearContents(0, { c0: 0, r0: 0, c1: 1, r1: MAX_ROWS - 1 }));
  assert.equal(wb.sheets[0].cells.size, 0);
  wb.undo();
  assert.equal(wb.sheets[0].cells.size, 130_000);
});

test('inserting rows keeps a whole-column validation and a merge at the bottom inside the sheet, so they reopen (CB15)', () => {
  const wb = new Workbook();
  put(wb, { A1: '1' });
  wb.setValidation(0, { c0: 1, r0: 0, c1: 1, r1: MAX_ROWS - 1 }, { ...newValidation([]), type: 'whole', op: 'ge', f1: '0' });
  wb.merge(0, { c0: 2, r0: MAX_ROWS - 3, c1: 3, r1: MAX_ROWS - 3 }, 'all');
  wb.shiftAxis(0, 'row', 0, 2);
  assert.deepEqual(wb.sheets[0].dv[0].ranges, [{ c0: 1, r0: 2, c1: 1, r1: MAX_ROWS - 1 }]);
  assert.deepEqual(wb.sheets[0].merges, [{ c0: 2, r0: MAX_ROWS - 1, c1: 3, r1: MAX_ROWS - 1 }]);
  const back = reopen(wb);
  assert.equal(back.sheets[0].dv.length, 1);
  assert.equal(back.sheets[0].merges.length, 1);
  // A merge pushed wholly past the last row goes; one formula over the whole column stays to the last row.
  put(wb, { E1: `=SUM(A1:A${MAX_ROWS})` });
  wb.shiftAxis(0, 'row', 0, 1);
  assert.equal(wb.sheets[0].merges.length, 0);
  assert.equal(wb.editText(0, 4, 1), `=SUM(A2:A${MAX_ROWS})`);
});

test('Merge across more blocks than a file keeps is refused in words; filter lists longer than 20,000 reopen whole (CB16)', () => {
  const wb = new Workbook();
  assert.throws(() => wb.merge(0, { c0: 0, r0: 0, c1: 1, r1: 25_000 }, 'across'), /merged blocks/);
  assert.equal(wb.sheets[0].merges.length, 0);
  wb.merge(0, { c0: 0, r0: 0, c1: 1, r1: 999 }, 'across');
  assert.equal(reopen(wb).sheets[0].merges.length, 1000);
  const keep = Array.from({ length: 25_000 }, (_, i) => `v${i}`);
  wb.sheets[0].filter = { range: { c0: 5, r0: 0, c1: 5, r1: 30_000 }, cols: new Map([[5, keep]]) };
  assert.equal(reopen(wb).sheets[0].filter!.cols.get(5)!.length, 25_000);
});

test('a pasted or CSV field longer than a cell holds is cut to the limit and said, and a saved long cell reopens cut, not empty (CB17)', () => {
  const wb = new Workbook();
  wb.importText(0, 0, 0, 'a'.repeat(32_500) + '\tshort', '\t');
  assert.equal((wb.sheets[0].cells.get(keyOf(0, 0))!.v as string).length, 32_000);
  assert.match(cutInWords(wb.lastCut), /1 cell held more than 32,000 characters/);
  const back = reopen(wb);
  assert.equal((back.sheets[0].cells.get(keyOf(0, 0))!.v as string).length, 32_000);
  wb.importText(0, 0, 0, 'fine');
  assert.equal(cutInWords(wb.lastCut), '');
  // A file written elsewhere with a longer cell or note opens with it cut, not lost.
  const raw = JSON.parse(wb.serialize());
  raw.sheets[0].cells = [[0, 0, 'b'.repeat(33_000), null, 0, 'n'.repeat(33_000)]];
  const loaded = new Workbook();
  loaded.load(raw);
  const cell = loaded.sheets[0].cells.get(keyOf(0, 0))!;
  assert.equal((cell.v as string).length, 32_000);
  assert.equal(cell.n!.length, 32_000);
});

test('a note cannot be put on a PivotTable cell, as typing cannot: Refresh would wipe it (CB20)', () => {
  const wb = new Workbook();
  put(wb, { A1: 'Region', B1: 'Amount', A2: 'North', B2: '1', A3: 'South', B3: '2' });
  wb.addSheet();
  const p = wb.addPivot(1, 'Sheet1!$A$1:$B$3', { col: 0, row: 0 });
  wb.setPivot(1, p, { rows: [0], values: [{ field: 1, agg: 'sum' }] });
  assert.throws(() => wb.setNote(1, 0, 1, 'check this'), /PivotTable/);
  // Taking a note off still works (a note left from before the report).
  assert.doesNotThrow(() => wb.setNote(1, 0, 1, null));
  wb.setNote(1, 5, 5, 'outside');
  assert.equal(wb.sheets[1].cells.get(keyOf(5, 5))!.n, 'outside');
});

test('Replace all in view leaves hidden and filtered-out rows as they are, as Find next skips them (CB136)', () => {
  const wb = new Workbook();
  put(wb, { A1: 'cat', A2: 'cat', A3: 'cat', B1: 'cat' });
  wb.sheets[0].hiddenRows.add(1);
  wb.sheets[0].hiddenCols.add(1);
  const opts = { text: 'cat', inView: true };
  assert.equal(wb.findAll(0, opts).length, 2);
  assert.deepEqual(wb.replaceAll(0, opts, 'dog'), { changed: 2, skipped: 0 });
  assert.deepEqual([0, 1, 2].map(r => wb.display(0, 0, r)), ['dog', 'cat', 'dog']);
  assert.equal(wb.display(0, 1, 0), 'cat');
  // Without inView every cell is still found (the workbook's own default).
  assert.equal(wb.findAll(0, { text: 'cat' }).length, 2);
});

test('Page Setup shows a header with a literal & before D as it is, and OK writes it back unchanged, not as a date (CB121)', async () => {
  const { headerBoxes, headerCode, HEADER_PRESETS } = await import('../src/apps/sheet/print.ts');
  assert.deepEqual(headerBoxes('&CR&&D'), { l: '', c: 'R&&D', r: '' });
  for (const code of ['&CR&&D', '&LTom && Jerry&RPage &P of &N', '&C&&&P', '&LA&&', '&CR&&&&D', ...HEADER_PRESETS.map(p => p.code)]) {
    assert.equal(headerCode(headerBoxes(code)), code, code);
  }
  // A plain & typed in a box is printed; &D typed is today's date.
  assert.equal(headerCode({ l: 'Tom & Jerry', c: '&D', r: '' }), '&LTom && Jerry&C&D');
  // Sizes and typefaces are left out of the boxes, as when printed.
  assert.deepEqual(headerBoxes('&L&"Arial,Bold"&14Mid &P'), { l: 'Mid &P', c: '', r: '' });
});

test('a PivotTable too big to lay out says so at once, before working out every cell (CB124)', () => {
  const wb = new Workbook();
  wb.importText(0, 0, 0, ['Who,Where,Amount', ...Array.from({ length: 4000 }, (_, i) => `r${i},c${i},${i}`)].join('\n'));
  wb.addSheet();
  const p = wb.addPivot(1, 'Sheet1!$A$1:$C$4001', { col: 0, row: 0 });
  const start = performance.now();
  assert.throws(() => wb.setPivot(1, p, { rows: [0], cols: [1], values: [{ field: 2, agg: 'sum' }] }), /too big to lay out/);
  const took = performance.now() - start;
  assert.ok(took < 600, `took ${Math.round(took)} ms`);
});

test('colour scales and data bars with their own end points (numbers, percents) are counted for the save-over question (CB126)', async () => {
  const { parseXml } = await import('../src/core/xml.ts');
  const { newPartsReport, readCf } = await import('../src/apps/sheet/xlsx-parts.ts');
  const ws = (rules: string) => parseXml(`<worksheet><conditionalFormatting sqref="A1:A10">${rules}</conditionalFormatting></worksheet>`);
  const scale = (points: string, colours = 3) => `<cfRule type="colorScale" priority="1"><colorScale>${points}${'<color rgb="FFFF0000"/>'.repeat(colours)}</colorScale></cfRule>`;
  const bar = (points: string) => `<cfRule type="dataBar" priority="1"><dataBar>${points}<color rgb="FF638EC6"/></dataBar></cfRule>`;
  const plain = [
    scale('<cfvo type="min"/><cfvo type="percentile" val="50"/><cfvo type="max"/>'),
    scale('<cfvo type="min"/><cfvo type="max"/>', 2),
    bar('<cfvo type="min"/><cfvo type="max"/>'),
    bar('<cfvo type="num" val="0"/><cfvo type="max"/>'),
  ];
  for (const rule of plain) {
    const report = newPartsReport();
    assert.equal(readCf(ws(rule), [], [], report).length, 1);
    assert.equal(report.cfPoints, 0, rule);
  }
  const own = [
    scale('<cfvo type="num" val="0"/><cfvo type="num" val="50"/><cfvo type="num" val="100"/>'),
    scale('<cfvo type="min"/><cfvo type="percent" val="80"/>', 2),
    bar('<cfvo type="percentile" val="10"/><cfvo type="max"/>'),
  ];
  for (const rule of own) {
    const report = newPartsReport();
    assert.equal(readCf(ws(rule), [], [], report).length, 1);
    assert.equal(report.cfPoints, 1, rule);
  }
});

test('chart axis limits and number formats, trendlines, error bars and a second axis are said, not dropped quietly (CB127)', async () => {
  const { parseXml } = await import('../src/core/xml.ts');
  const { newPartsReport, readChartPart } = await import('../src/apps/sheet/xlsx-parts.ts');
  const ser = (extra = '') => `<c:ser><c:idx val="0"/><c:val><c:numRef><c:f>Sheet1!$B$1:$B$3</c:f></c:numRef></c:val>${extra}</c:ser>`;
  const ax = (name: string, id: number, extra = '') => `<c:${name}><c:axId val="${id}"/><c:scaling><c:orientation val="minMax"/>${extra}</c:scaling><c:axPos val="l"/></c:${name}>`;
  const chart = (serXml: string, axes: string) => parseXml(`<c:chartSpace xmlns:c="c"><c:chart><c:plotArea><c:lineChart><c:grouping val="standard"/>${serXml}</c:lineChart>${axes}</c:plotArea></c:chart></c:chartSpace>`);
  const said = (xml: ReturnType<typeof parseXml>) => {
    const report = newPartsReport();
    assert.ok(readChartPart(xml, [], report));
    return report.chartsOther;
  };
  assert.deepEqual(said(chart(ser(), ax('catAx', 1) + ax('valAx', 2))), []);
  assert.deepEqual(said(chart(ser('<c:trendline><c:trendlineType val="linear"/></c:trendline>'), ax('catAx', 1) + ax('valAx', 2))).length, 1);
  assert.deepEqual(said(chart(ser('<c:errBars><c:errValType val="stdErr"/></c:errBars>'), ax('catAx', 1) + ax('valAx', 2))).length, 1);
  assert.deepEqual(said(chart(ser(), ax('catAx', 1) + ax('valAx', 2, '<c:max val="100"/><c:min val="0"/>'))).length, 1);
  const fmt = `<c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="l"/><c:numFmt formatCode="0%" sourceLinked="0"/></c:valAx>`;
  assert.deepEqual(said(chart(ser(), ax('catAx', 1) + fmt)).length, 1);
  assert.deepEqual(said(chart(ser(), ax('catAx', 1) + ax('valAx', 2) + ax('catAx', 3) + ax('valAx', 4))).length, 1);
});

test('charts and colour scales saved here reopen with nothing said lost (CB126, CB127)', async () => {
  const { chartFromRange } = await import('../src/apps/sheet/chart.ts');
  const { openXlsx, saveXlsx } = await import('../src/apps/sheet/xlsx.ts');
  const wb = new Workbook();
  put(wb, { A1: 'Name', B1: 'One', C1: 'Two', A2: 'a', B2: '1', C2: '2', A3: 'b', B3: '3', C3: '4' });
  const R = { c0: 0, r0: 0, c1: 2, r1: 2 };
  const at = { at: { col: 4, row: 0, dx: 0, dy: 0 }, w: 300, h: 200 };
  for (const type of ['column', 'bar', 'line', 'scatter', 'pie', 'area'] as const) wb.addChart(0, { ...chartFromRange(wb, 0, R, type), ...at });
  wb.addChart(0, { ...chartFromRange(wb, 0, R, 'column'), group: 'percent', ...at });
  wb.addCf(0, { ranges: [{ c0: 1, r0: 1, c1: 1, r1: 2 }], rule: { t: 'scale', colours: ['#ff0000', '#ffff00', '#00ff00'] } });
  wb.addCf(0, { ranges: [{ c0: 2, r0: 1, c1: 2, r1: 2 }], rule: { t: 'bar', colour: '#638ec6' } });
  const back = new Workbook();
  const report = await openXlsx(back, await saveXlsx(wb));
  assert.equal(back.sheets[0].charts.length, 7);
  assert.deepEqual(report.dropped, []);
});

test('Format Cells over cells with different looks changes only the boxes that were changed (CB135)', async () => {
  const { lookPatch } = await import('../src/apps/sheet/format-ui.ts');
  // The screen opened on a plain cell; only Underline was ticked.
  const shown = { hz: '', vt: '', ind: '0', wrap: false, face: '', weight: '', size: '11', under: true, strike: false, colour: '' };
  const bigRed = { ff: 'Georgia', fs: 16, b: true, i: true, color: '#c00000', al: 'r' as const, wrap: true, ind: 2 };
  assert.deepEqual(lookPatch(bigRed, new Set(['under']), shown), { ...bigRed, u: true });
  // An alignment change moves the alignment only, not the cell's wrap or indent.
  assert.deepEqual(lookPatch(bigRed, new Set(['hz']), { ...shown, hz: 'c' }), { ...bigRed, al: 'c' });
  // Each box changed is written, as before.
  const all = new Set(['hz', 'vt', 'ind', 'wrap', 'face', 'weight', 'size', 'under', 'strike', 'colour']);
  assert.deepEqual(lookPatch(bigRed, all, { ...shown, under: false }), { ff: undefined, fs: undefined, b: undefined, i: undefined, color: undefined, al: undefined, va: undefined, wrap: undefined, ind: undefined, u: undefined, st: undefined });
});
