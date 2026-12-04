// Round-3 audit of the Spreadsheet (app id "sheet"): faults found by trying to break it, one test per finding, named
// after its ID (SHE3-...). A P0 test fails until the fault is fixed; P1 and P2 tests are marked todo so the suite stays
// green. Excel (or LibreOffice) is the oracle. No browser needed. Run: node --test test/audit3-sheet.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { copyCells, keyOf, pasteCopied, Workbook, runsAsFormula } from '../src/apps/sheet/workbook.ts';
import { parseCellRef } from '../src/apps/sheet/refs.ts';
import { openXlsx, saveXlsx } from '../src/apps/sheet/xlsx.ts';
import { CellError } from '../src/apps/sheet/values.ts';
import { zipStore } from '../src/core/zip.ts';

const MAIN = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

function book(cells: Record<string, string>): Workbook {
  const wb = new Workbook();
  wb.dateOrder = 'dmy';
  for (const [addr, text] of Object.entries(cells)) {
    const r = parseCellRef(addr)!;
    wb.setInput(0, r.col, r.row, text);
  }
  return wb;
}
const val = (wb: Workbook, addr: string, s = 0) => {
  const r = parseCellRef(addr)!;
  const v = wb.value(s, r.col, r.row);
  return v instanceof CellError ? v.code : v;
};
const shown = (wb: Workbook, addr: string) => {
  const r = parseCellRef(addr)!;
  return wb.display(0, r.col, r.row);
};

/** A minimal .xlsx: one sheet "S1" with this sheetData. */
function xlsx(sheetData: string): Uint8Array {
  const parts: Record<string, string> = {
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    '_rels/.rels': '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': `<?xml version="1.0"?><workbook ${MAIN}><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': `<?xml version="1.0"?><worksheet ${MAIN}><sheetData>${sheetData}</sheetData></worksheet>`,
  };
  return zipStore(Object.entries(parts).map(([name, text]) => ({ name, data: new TextEncoder().encode(text), modified: Date.UTC(2026, 9, 13) })));
}

/** Runs `body` (module code with Workbook, saveXlsx in scope) in a child process; null when it did not end within `ms`. */
function runWithTimeout(body: string, ms: number, env: Record<string, string> = {}): string | null {
  const root = pathToFileURL(fileURLToPath(new URL('../src/apps/sheet/', import.meta.url))).href;
  const script = `
    const { Workbook } = await import(${JSON.stringify(root + 'workbook.ts')});
    const { saveXlsx, openXlsx } = await import(${JSON.stringify(root + 'xlsx.ts')});
    ${body}`;
  const run = spawnSync(process.execPath, ['--input-type=module', '--disable-warning=ExperimentalWarning', '-e', script], { timeout: ms, encoding: 'utf8', env: { ...process.env, ...env } });
  if (run.error || run.signal) return null;
  return run.stdout.trim();
}

// ---- P0 ------------------------------------------------------------------------------------------------------------

test('SHE3-P0-2: a number whose format shows text starting with = @ or "-5+" is defused in a CSV and a copy, like text is', () => {
  // A crafted workbook (or a careless format code) makes a number cell show a formula; Save as CSV writes it raw, and
  // Excel then runs it as a formula when the CSV is opened. Text cells are already written with a leading apostrophe.
  const wb = new Workbook();
  const codes = ['"=1+"0', '"@SUM(1)"0', '0"+A1"'];
  codes.forEach((code, i) => {
    wb.setInput(0, 0, i, i === 2 ? '-5' : '7');
    wb.setStyle(0, { c0: 0, r0: i, c1: 0, r1: i }, s => ({ ...s, fmt: 'custom', code }));
  });
  const csv = wb.exportText(0, { c0: 0, r0: 0, c1: 0, r1: 2 }, ',').split('\r\n');
  const tsv = wb.exportText(0, { c0: 0, r0: 0, c1: 0, r1: 2 }, '\t').split('\r\n');
  for (const [i, line] of csv.entries()) assert.ok(!runsAsFormula(line), `CSV line ${i + 1} would run as a formula in Excel: ${JSON.stringify(line)}`);
  for (const [i, line] of tsv.entries()) assert.ok(!runsAsFormula(line), `copied line ${i + 1} would run as a formula when pasted into Excel: ${JSON.stringify(line)}`);
});

test('SHE3-P0-3: a duplicate-count column (=COUNTIF($A$1:$A$5000,A1) on every row) saves as .xlsx in under 10 seconds', () => {
  // Excel works this out at once. Here every COUNTIF builds the whole 5,000-cell range again: 25 million cell reads,
  // about 36 s for Save as .xlsx and 39 s for Export CSV on the page's only thread (measured), so the desktop freezes.
  const out = runWithTimeout(`
    const wb = new Workbook();
    for (let r = 0; r < 5000; r++) wb.setInput(0, 0, r, 'item ' + (r % 300));
    for (let r = 0; r < 5000; r++) wb.setInput(0, 1, r, '=COUNTIF($A$1:$A$5000,A' + (r + 1) + ')');
    const bytes = await saveXlsx(wb);
    process.stdout.write(String(bytes.length > 0));`, 10000);
  assert.notEqual(out, null, 'Save as .xlsx of a 5,000-row COUNTIF column took more than 10 s (about 36 s measured): the page freezes');
  assert.equal(out, 'true');
});

test('SHE3-P0-4: INDIRECT, OFFSET and XLOOKUP pointing at an empty cell give 0, as in Excel (COUNT and AVERAGE see it)', () => {
  // S-P0-5 made =B2 of an empty B2 give 0. The functions that hand back a reference still give an empty cell, so
  // COUNT, AVERAGE and ISBLANK over them differ from Excel.
  const wb = book({
    A2: 'k', D1: '10',
    E1: '=INDIRECT("B2")', E2: '=OFFSET(A1,1,1)', E3: '=XLOOKUP("k",A1:A5,B1:B5)',
    F1: '=COUNT(E1:E3)', F2: '=AVERAGE(D1,E3)', F3: '=ISBLANK(E3)',
  });
  assert.equal(val(wb, 'E1'), 0, 'Excel: =INDIRECT("B2") of an empty B2 is 0');
  assert.equal(val(wb, 'E2'), 0, 'Excel: =OFFSET(A1,1,1) of an empty B2 is 0');
  assert.equal(val(wb, 'E3'), 0, 'Excel: XLOOKUP returning an empty cell is 0');
  assert.equal(val(wb, 'F1'), 3, 'Excel: COUNT of the three is 3');
  assert.equal(val(wb, 'F2'), 5, 'Excel: AVERAGE(10, 0) is 5');
  assert.equal(val(wb, 'F3'), false, 'Excel: a cell holding a formula is not blank');
});

test('SHE3-P0-5: copying between two Spreadsheet windows keeps every value (text codes, 16-digit numbers, times, apostrophes)', () => {
  // A copy inside one window uses its own clipboard. Between two windows the copy went as text only, so the second
  // window read it again as if typed. Excel keeps each value when copying between workbooks. The grid's Ctrl+C writes
  // the clipboard text with copyCells, and its Ctrl+V of that same text puts the kept cells down with pasteCopied
  // (importText(..., '\t') stays for text from other programs, read as typed): the same two calls are used here.
  const from = book({ A1: "'007", A2: "'1-2", A3: '1234567890123456', A4: '29/02/2024 23:59:59', A5: "''tis", A6: "'TRUE" });
  const copied = copyCells(from, 0, { c0: 0, r0: 0, c1: 0, r1: 5 });
  const to = new Workbook();
  to.dateOrder = 'dmy';
  // The clipboard may give the text back with plain line breaks and one at the end.
  assert.ok(pasteCopied(to, 0, 0, 0, copied.replace(/\r\n/g, '\n') + '\n'), 'the copy made in the other window was not recognised');
  assert.equal(val(to, 'A1'), '007', 'the text code 007 became the number 7');
  assert.equal(val(to, 'A2'), '1-2', 'the text 1-2 became a date');
  assert.equal(val(to, 'A3'), 1234567890123456, 'the 16th digit was lost');
  assert.equal(val(to, 'A4'), val(from, 'A4'), 'the seconds of the time were lost (the copy took the shown text, h:mm)');
  assert.equal(val(to, 'A5'), "'tis", 'the leading apostrophe of the text was taken off');
  assert.equal(val(to, 'A6'), 'TRUE', 'the text TRUE became the logical value TRUE');
});

test('SHE3-P0-6: Save as CSV keeps every digit of a 16-digit number (the .sheet and .xlsx files keep it)', { todo: 'P1: held by design, like SH-1b' }, () => {
  // Rule: a number keeps every digit it had through a CSV. 1234567890123456 is written as 1234567890123460.
  const wb = book({ A1: '1234567890123456', A2: '9007199254740991' });
  const csv = wb.exportText(0, { c0: 0, r0: 0, c1: 0, r1: 1 }, ',').split('\r\n');
  assert.equal(Number(csv[0]), 1234567890123456, `CSV wrote ${csv[0]}`);
  assert.equal(Number(csv[1]), 9007199254740991, `CSV wrote ${csv[1]}`);
});

// ---- Guards that hold now (kept so they stay true) ----------------------------------------------------------------------

test('SHE3 guard: dates keep their day in a zone a day ahead and one behind (LA in DST, Kiritimati), 29 Feb and 1900', () => {
  const body = `
    const wb = new Workbook(); wb.dateOrder = 'dmy';
    const ins = ['29/02/2024', '29/02/1900', '01/03/1900', '10/03/2024 02:30', '=EDATE(DATE(2024,2,29),12)', '=WEEKDAY(DATE(2024,2,29))', '=TEXT(DATE(2024,3,31),"dddd d mmmm yyyy")'];
    ins.forEach((t, i) => wb.setInput(0, 0, i, t));
    const back = new Workbook(); back.dateOrder = 'dmy';
    await openXlsx(back, await saveXlsx(wb));
    process.stdout.write(JSON.stringify(ins.map((_, i) => [wb.display(0, 0, i), back.display(0, 0, i)])));`;
  const want = JSON.stringify([['29/02/2024', '29/02/2024'], ['29/02/1900', '29/02/1900'], ['01/03/1900', '01/03/1900'], ['10/03/2024 2:30', '10/03/2024 2:30'], ['28/02/2025', '28/02/2025'], ['5', '5'], ['Sunday 31 March 2024', 'Sunday 31 March 2024']]);
  for (const tz of ['UTC', 'America/Los_Angeles', 'Pacific/Kiritimati', 'Australia/Lord_Howe']) {
    assert.equal(runWithTimeout(body, 20000, { TZ: tz }), want, `in ${tz}`);
  }
});

test('SHE3 guard: a workbook of every kind of cell comes back the same from its own .xlsx (cells, formats, widths, sheets)', async () => {
  const wb = book({ A1: 'Name', B1: 'Amount', A2: 'Ann', B2: '12.5', C2: '29/02/2024', B3: '=B2*2', D1: '  spaced  ', D2: 'line1\nline2', E1: "'=not a formula", E2: '1234567890123456', F1: '_x0041_' });
  wb.setSize(0, 'col', 0, 150);
  wb.setSize(0, 'row', 1, 40);
  wb.setStyle(0, { c0: 1, r0: 1, c1: 1, r1: 2 }, s => ({ ...s, fmt: 'currency', dec: 2, b: true, fill: '#ffcc00' }));
  wb.setFreeze(0, 1, 1);
  const s2 = wb.addSheet();
  wb.renameSheet(s2, "It's 'mine' & <yours>");
  wb.setInput(s2, 0, 0, "='Sheet1'!B2+1");
  const back = new Workbook();
  back.dateOrder = 'dmy';
  await openXlsx(back, await saveXlsx(wb));
  const norm = (w: Workbook) => {
    const d = JSON.parse(w.serialize());
    for (const sh of d.sheets) sh.cells = sh.cells.map((c: unknown[]) => [c[0], c[1], c[2], c[3], JSON.stringify(Object.entries(d.styles[c[4] as number] ?? {}).sort())]).sort((a: number[], b: number[]) => a[1] - b[1] || a[0] - b[0]);
    delete d.styles;
    return d;
  };
  assert.deepEqual(norm(back), norm(wb));
});

test('SHE3 guard: a circular chain across sheets, a self-pointing INDIRECT and a 3,000-deep formula end at once with an error', () => {
  const out = runWithTimeout(`
    const wb = new Workbook(); wb.addSheet();
    wb.setInput(0, 0, 0, '=Sheet2!A1'); wb.setInput(1, 0, 0, '=Sheet1!A1');
    wb.setInput(0, 1, 0, '=INDIRECT("B1")+1');
    let deep = 'ok';
    try { wb.setInput(0, 2, 0, '=' + '('.repeat(3000) + '1' + ')'.repeat(3000)); } catch (e) { deep = e.constructor.name; }
    process.stdout.write(JSON.stringify([wb.value(0, 0, 0).code, wb.value(0, 1, 0).code, deep]));`, 10000);
  assert.equal(out, JSON.stringify(['#CIRC!', '#CIRC!', 'SyntaxProblem']));
});

// ---- P1 ------------------------------------------------------------------------------------------------------------

test('SHE3-P1-1: =0.1+0.2-0.3 shows 0, as Excel and LibreOffice do (and as =SUM(0.1,0.2)-0.3 already does here)', { todo: 'P1' }, () => {
  const wb = book({ A1: '=0.1+0.2-0.3', A2: '=SUM(0.1,0.2)-0.3', A3: '=IF(0.1+0.2-0.3=0,"zero","not zero")' });
  assert.equal(val(wb, 'A2'), 0);
  assert.equal(val(wb, 'A1'), 0, `shows ${shown(wb, 'A1')}`);
  assert.equal(val(wb, 'A3'), 'zero');
});

test('SHE3-P1-2: rows hidden by hand stay where they are when the block is sorted (Excel does not move hidden rows)', { todo: 'P1' }, () => {
  // Here they are sorted with the rest, while the hidden mark stays on the row number: a hidden row's data comes into
  // view and a shown row's data is hidden.
  const wb = book({ A1: 'c', A2: 'secret', A3: 'a', A4: 'b' });
  wb.setHidden(0, 'row', 1, 1, true);
  wb.sortRange(0, { c0: 0, r0: 0, c1: 0, r1: 3 }, 0, true);
  assert.equal(val(wb, 'A2'), 'secret', `the hidden row 2 now holds ${JSON.stringify(val(wb, 'A2'))}`);
});

test('SHE3-P1-3: the Spreadsheet reads back its own CSV the same: text that looks like a number, a date or starts with an apostrophe stays text', { todo: 'P1' }, () => {
  // Save as CSV, then open that CSV here: "007" comes back as 7, "1-2" as a date, "'tis" as "tis". (Excel reads 007
  // and 1-2 the same way when it opens a CSV, so this is P1; the apostrophe loss is this spreadsheet's own.)
  const from = book({ A1: "'007", A2: "'1-2", A3: "''tis", A4: "'50%" });
  const to = new Workbook();
  to.dateOrder = 'dmy';
  to.importText(0, 0, 0, from.exportText(0, from.usedRange(0), ','));
  assert.deepEqual([val(to, 'A1'), val(to, 'A2'), val(to, 'A3'), val(to, 'A4')], ['007', '1-2', "'tis", '50%']);
});

test('SHE3-P1-4: a cell holding a tab does not change how this spreadsheet splits its own CSV', { todo: 'P1' }, () => {
  // The CSV writer does not quote a field with a tab in it; the reader then guesses tab as the separator from the first
  // line, and every column after it moves.
  const wb = book({ A1: 'a\tb', B1: 'c', A2: '1', B2: '2' });
  const back = new Workbook();
  back.importText(0, 0, 0, wb.exportText(0, wb.usedRange(0), ','));
  assert.deepEqual([val(back, 'A1'), val(back, 'B1'), val(back, 'B2')], ['a\tb', 'c', 2]);
});

test('SHE3-P1-5: the largest number a cell holds is shown and saved as a number, not as the word Infinity', { todo: 'P1' }, () => {
  const wb = book({ A1: '1.7976931348623157e308' });
  assert.notEqual(shown(wb, 'A1'), 'Infinity');
  const back = new Workbook();
  back.importText(0, 0, 0, wb.exportText(0, wb.usedRange(0), ','));
  assert.equal(typeof val(back, 'A1'), 'number', 'the CSV wrote the word Infinity, read back as text');
});

// ---- P2 ------------------------------------------------------------------------------------------------------------

test('SHE3-P2-1: 0^0 and POWER(0,0) give #NUM!, as in Excel (here 1)', { todo: 'P2' }, () => {
  const wb = book({ A1: '=0^0', A2: '=POWER(0,0)' });
  assert.deepEqual([val(wb, 'A1'), val(wb, 'A2')], ['#NUM!', '#NUM!']);
});

test('SHE3-P2-2: an .xlsx with one cell at the odd address A0 opens with that cell left out and said, not refused whole', { todo: 'P2' }, async () => {
  const wb = new Workbook();
  const report = await openXlsx(wb, xlsx('<row r="1"><c r="A0"><v>5</v></c><c r="B1"><v>6</v></c></row>'));
  assert.equal(wb.value(0, 1, 0), 6);
  assert.ok(report.dropped.length > 0);
});

test('SHE3-P2-3: an .xlsx number cell that cannot be held (1E+400) is said in the report, not silently emptied', { todo: 'P2' }, async () => {
  const wb = new Workbook();
  const report = await openXlsx(wb, xlsx('<row r="1"><c r="A1"><v>1E+400</v></c></row>'));
  assert.ok(wb.sheets[0].cells.has(keyOf(0, 0)) || report.dropped.length > 0, 'A1 was emptied without a word');
});

test('SHE3-P2-4: =MAX() and =PRODUCT() with nothing inside are refused as Excel refuses them (here they give 0)', { todo: 'P2' }, () => {
  assert.throws(() => book({ A1: '=MAX()' }));
});

test('SHE3-P2-6: a VLOOKUP whose table holds its own cell is said to be circular (Excel warns); here it gives an answer', { todo: 'P2' }, () => {
  const wb = book({ A1: 'k', C1: '9', B1: '=VLOOKUP("k",A1:C1,3,FALSE)' });
  assert.equal(val(wb, 'B1'), '#CIRC!');
});

test('SHE3-P2-5: a small number joined to text is written as Excel writes it ("x"&1E-7 is x1E-07)', { todo: 'P2' }, () => {
  assert.equal(val(book({ A1: '="x"&1E-7' }), 'A1'), 'x1E-07');
});
