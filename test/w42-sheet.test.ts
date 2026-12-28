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
