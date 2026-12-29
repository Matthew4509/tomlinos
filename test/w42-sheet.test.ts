// Spreadsheet re-walk faults: a data bar or colour scale whose lowest and highest points carry val="0" is plain; an
// .xlsx with more merged blocks than a sheet holds says so when it opens; a paste, fill or Paste special onto a
// PivotTable is refused like typing there. No browser needed. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseXml } from '../src/core/xml.ts';
import { parseCellRef } from '../src/apps/sheet/refs.ts';
import { keyOf, Workbook } from '../src/apps/sheet/workbook.ts';
import { openXlsx, saveXlsx } from '../src/apps/sheet/xlsx.ts';
import { newPartsReport, readCf } from '../src/apps/sheet/xlsx-parts.ts';

const put = (wb: Workbook, cells: Record<string, string>, s = 0) => {
  for (const [a, v] of Object.entries(cells)) {
    const r = parseCellRef(a)!;
    wb.setInput(s, r.col, r.row, v);
  }
};

test('W42-3: a data bar written as min val=0 / max val=0 has no end points of its own', () => {
  const ws = parseXml('<worksheet><conditionalFormatting sqref="A1:A10"><cfRule type="dataBar" priority="1"><dataBar><cfvo type="min" val="0"/><cfvo type="max" val="0"/><color rgb="FF638EC6"/></dataBar></cfRule></conditionalFormatting></worksheet>');
  const report = newPartsReport();
  assert.equal(readCf(ws, [], [], report).length, 1);
  assert.equal(report.cfPoints, 0);
});

test('W42-3: a 3-colour scale written as min val=0 / percentile 50 / max val=0 is plain', () => {
  const ws = parseXml('<worksheet><conditionalFormatting sqref="A1:A10"><cfRule type="colorScale" priority="1"><colorScale><cfvo type="min" val="0"/><cfvo type="percentile" val="50"/><cfvo type="max" val="0"/><color rgb="FFF8696B"/><color rgb="FFFFEB84"/><color rgb="FF63BE7B"/></colorScale></cfRule></conditionalFormatting></worksheet>');
  const report = newPartsReport();
  readCf(ws, [], [], report);
  assert.equal(report.cfPoints, 0);
});

test('W42-3: a data bar from a number of its own is still counted', () => {
  const ws = parseXml('<worksheet><conditionalFormatting sqref="A1:A10"><cfRule type="dataBar" priority="1"><dataBar><cfvo type="num" val="5"/><cfvo type="max" val="0"/><color rgb="FF638EC6"/></dataBar></cfRule></conditionalFormatting></worksheet>');
  const report = newPartsReport();
  readCf(ws, [], [], report);
  assert.equal(report.cfPoints, 1);
});

test('W42-1: an .xlsx with 25,000 merged blocks opens with 20,000 and says the rest were not merged', async () => {
  const wb = new Workbook();
  put(wb, { A1: 'x' });
  for (let i = 0; i < 25_000; i++) wb.sheets[0].merges.push({ c0: 0, r0: i * 2, c1: 1, r1: i * 2 });
  const back = new Workbook();
  const report = await openXlsx(back, await saveXlsx(wb));
  assert.equal(back.sheets[0].merges.length, 20_000);
  assert.match(JSON.stringify(report), /5,000 merged blocks/);
});

const withPivot = () => {
  const wb = new Workbook();
  put(wb, { A1: 'Region', B1: 'Amount', A2: 'North', B2: '1', A3: 'South', B3: '2', D1: 'noted' });
  wb.setNote(0, 3, 0, 'my note');
  wb.addSheet();
  const p = wb.addPivot(1, 'Sheet1!$A$1:$B$3', { col: 0, row: 0 });
  wb.setPivot(1, p, { rows: [0], values: [{ field: 1, agg: 'sum' }] });
  return wb;
};
const refused = (go: () => void) => assert.throws(go, /part of the PivotTable “PivotTable1”, which writes its own cells/);

test('W42-2: pasting a cell with a note onto a PivotTable is refused, and nothing lands there', () => {
  const wb = withPivot();
  const before = JSON.stringify([...wb.sheets[1].cells]);
  refused(() => wb.copyBlock(1, { c0: 3, r0: 0, c1: 3, r1: 0 }, { col: 0, row: 1 }, { fromSheet: 0 }));
  refused(() => wb.copyBlock(1, { c0: 3, r0: 0, c1: 3, r1: 0 }, { col: 0, row: 1 }, { fromSheet: 0, cut: true }));
  // Paste special: values, formats, transposed.
  refused(() => wb.copyBlock(1, { c0: 3, r0: 0, c1: 3, r1: 0 }, { col: 1, row: 2 }, { fromSheet: 0, what: 'values' }));
  refused(() => wb.copyBlock(1, { c0: 3, r0: 0, c1: 3, r1: 0 }, { col: 0, row: 0 }, { fromSheet: 0, what: 'formats' }));
  // A block that only reaches into the report from outside it.
  refused(() => wb.copyBlock(1, { c0: 0, r0: 0, c1: 3, r1: 0 }, { col: 1, row: 3 }, { fromSheet: 0, transpose: true }));
  assert.equal(JSON.stringify([...wb.sheets[1].cells]), before);
  assert.equal(wb.sheets[1].cells.get(keyOf(0, 1))?.n, undefined);
});

test('W42-2: text from another program, copied cells from another window, and a fill are refused on a PivotTable', () => {
  const wb = withPivot();
  const before = JSON.stringify([...wb.sheets[1].cells]);
  refused(() => wb.importText(1, 0, 1, 'a\tb', '\t'));
  refused(() => wb.pasteCells(1, { col: 1, row: 1 }, wb.copiedCells(0, { c0: 3, r0: 0, c1: 3, r1: 0 })!));
  wb.setInput(1, 5, 0, '7');
  refused(() => wb.fill(1, { c0: 5, r0: 0, c1: 5, r1: 0 }, { c0: 0, r0: 0, c1: 5, r1: 0 }));
  wb.setInput(1, 5, 0, '');
  assert.equal(JSON.stringify([...wb.sheets[1].cells]), before);
  // Beside the report, a paste still works.
  wb.copyBlock(1, { c0: 3, r0: 0, c1: 3, r1: 0 }, { col: 4, row: 1 }, { fromSheet: 0 });
  assert.equal(wb.sheets[1].cells.get(keyOf(4, 1))?.n, 'my note');
  // Typing says the same.
  refused(() => wb.setInput(1, 0, 1, 'x'));
});
