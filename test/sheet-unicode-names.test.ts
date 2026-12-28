// Names in any alphabet: an Excel table called "Umsätze" is kept when the file is opened and its Umsätze[Betrag]
// formulas still work; the same rule holds for names, labels made into names and sheet names in formulas. Formulas
// and A1 addresses written in plain A-Z read exactly as before (AB12 is a cell, never a name).
// Run: node --test test/sheet-unicode-names.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readZip } from '../src/core/unzip.ts';
import { zipStore } from '../src/core/zip.ts';
import { isNameText, parseCellRef, quoteSheet, tokenize } from '../src/apps/sheet/refs.ts';
import { parseFormula } from '../src/apps/sheet/formula.ts';
import { nameRuleProblem, Workbook } from '../src/apps/sheet/workbook.ts';
import { labelName } from '../src/apps/sheet/formulas-ui.ts';
import { openXlsx, saveXlsx } from '../src/apps/sheet/xlsx.ts';

const put = (wb: Workbook, cells: Record<string, string>, s = 0) => {
  for (const [a, v] of Object.entries(cells)) {
    const r = parseCellRef(a)!;
    wb.setInput(s, r.col, r.row, v);
  }
};
const val = (wb: Workbook, a: string, s = 0) => {
  const r = parseCellRef(a)!;
  const v = wb.value(s, r.col, r.row);
  return v && typeof v === 'object' ? (v as { code: string }).code : v;
};

/** An .xlsx as Excel would write it for a table named `name`: the file saved here, with the table's name changed. */
async function excelFileWithTable(name: string): Promise<Uint8Array> {
  const wb = new Workbook();
  put(wb, { A1: 'Artikel', B1: 'Betrag', A2: 'Tee', B2: '4', A3: 'Kuchen', B3: '6', D1: '=SUM(Table1[Betrag])', D2: '=COUNTA(Table1[[#Data],[Artikel]])' });
  const parseRef = (a: string) => {
    const [x, y] = a.split(':').map(t => parseCellRef(t)!);
    return { c0: x.col, r0: x.row, c1: y.col, r1: y.row };
  };
  wb.addTable(0, parseRef('A1:B3'), { header: true });
  const bytes = await saveXlsx(wb);
  const entries = [];
  for (const e of readZip(bytes)) {
    const path = e.parts.join('/');
    let data = await e.read();
    if (path === 'xl/tables/table1.xml' || path === 'xl/worksheets/sheet1.xml') {
      data = new TextEncoder().encode(new TextDecoder().decode(data).replaceAll('Table1', name));
    }
    entries.push({ name: path, data, modified: 0 });
  }
  return zipStore(entries);
}

test('a table named in another alphabet is kept on opening, and its Table[Column] formulas work', async () => {
  for (const name of ['Umsätze', 'Ventes_é', '売上']) {
    const bytes = await excelFileWithTable(name);
    const tableXml = new TextDecoder().decode(await readZip(bytes).find(e => e.parts.join('/') === 'xl/tables/table1.xml')!.read());
    assert.match(tableXml, new RegExp(`displayName="${name}"`), 'the file really holds the name');
    const wb = new Workbook();
    const report = await openXlsx(wb, bytes);
    assert.equal(wb.sheets[0].tables.length, 1, `${name}: the table is kept`);
    assert.equal(wb.sheets[0].tables[0].name, name);
    assert.deepEqual([val(wb, 'D1'), val(wb, 'D2')], [10, 2], `${name}: formulas give the table's values`);
    assert.ok(!report.dropped.some(l => /table/i.test(l)), `${name}: no table reported left out (${report.dropped.join('; ')})`);
    // Typed afresh it works too, and saved and opened again it is still there.
    put(wb, { E1: `=MAX(${name}[Betrag])` });
    assert.equal(val(wb, 'E1'), 6);
    const back = new Workbook();
    await openXlsx(back, await saveXlsx(wb));
    assert.deepEqual([back.sheets[0].tables[0]?.name, val(back, 'D1'), val(back, 'E1')], [name, 10, 6]);
  }
});

test('the .sheet file keeps a table with such a name', async () => {
  const wb = new Workbook();
  await openXlsx(wb, await excelFileWithTable('Umsätze'));
  const again = new Workbook();
  again.load(JSON.parse(wb.serialize()));
  assert.equal(again.sheets[0].tables[0]?.name, 'Umsätze');
  assert.equal(val(again, 'D1'), 10);
});

test('names, labels made into names and sheet names follow the same rule', () => {
  assert.equal(nameRuleProblem('Umsätze'), null);
  assert.equal(nameRuleProblem('Größe.Netto'), null);
  assert.equal(nameRuleProblem('_Ölpreis'), null);
  assert.match(nameRuleProblem('1Umsätze') ?? '', /start with a letter/);
  assert.match(nameRuleProblem('Um-sätze') ?? '', /only hold letters/);
  assert.match(nameRuleProblem('AB12') ?? '', /cell address/);
  assert.equal(labelName('Umsätze 2026'), 'Umsätze_2026');
  assert.equal(labelName('Prix (€)'), 'Prix');
  assert.equal(labelName('Sales tax'), 'Sales_tax');
  assert.equal(quoteSheet('Übersicht'), 'Übersicht');
  assert.equal(quoteSheet('My Sheet'), "'My Sheet'");
  assert.equal(quoteSheet('AB12'), "'AB12'");
  assert.equal(quoteSheet('Sheet1'), 'Sheet1');
  assert.ok(isNameText('売上') && !isNameText('9x') && !isNameText('a b'));

  const wb = new Workbook();
  wb.setName('Größe', 'Sheet1!$A$1');
  put(wb, { A1: '7', B1: '=Größe*2' });
  assert.equal(val(wb, 'B1'), 14);
  wb.renameSheet(0, 'Übersicht');
  put(wb, { C1: '=Übersicht!A1+1' });
  assert.equal(val(wb, 'C1'), 8);
});

test('formulas and addresses in plain A-Z read exactly as before', () => {
  const kinds = (f: string) => tokenize(f).map(t => `${t.type}:${t.text}`);
  assert.deepEqual(kinds('SUM(A1:AB12)+$C$3*Sheet2!B7'), ['ident:SUM', 'lp:(', 'ident:A1', 'colon::', 'ident:AB12', 'rp:)', 'op:+', 'ident:$C$3', 'op:*', 'ident:Sheet2', 'bang:!', 'ident:B7']);
  assert.deepEqual(kinds('Sales[Amount]*1.5'), ['struct:Sales[Amount]', 'op:*', 'num:1.5']);
  assert.deepEqual(kinds('_xlfn.XLOOKUP(x,Q1.Total,"ä")'), ['ident:_xlfn.XLOOKUP', 'lp:(', 'ident:x', 'comma:,', 'ident:Q1.Total', 'comma:,', 'str:"ä"', 'rp:)']);
  assert.deepEqual(parseFormula('AB12'), { t: 'ref', ref: { col: 27, row: 11, absC: false, absR: false }, sheet: undefined });
  assert.equal((parseFormula('Prices') as { t: string }).t, 'name');
  assert.throws(() => tokenize('A1×2'), /cannot be used/);
  const wb = new Workbook();
  put(wb, { A1: '2', AB12: '5', B1: '=A1+AB12', C1: '=SUM(A1:B1)', D1: '=IF(TRUE,A1,0)' });
  assert.deepEqual([val(wb, 'B1'), val(wb, 'C1'), val(wb, 'D1')], [7, 9, 2]);
});
