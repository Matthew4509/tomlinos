// Formulas > Create from selection asks before it points a name already in use at other cells (consultant fault CB137).
// No browser needed. Run: node --test test/consult-b-sheet-names.test.ts
import './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SheetContext } from '../src/apps/sheet/charts-ui.ts';
import { createFromSelection } from '../src/apps/sheet/formulas-ui.ts';
import { parseCellRef } from '../src/apps/sheet/refs.ts';
import { Workbook } from '../src/apps/sheet/workbook.ts';

function setUp(answers: unknown[]) {
  const wb = new Workbook();
  for (const [a, v] of Object.entries({ A1: 'Rent', B1: 'Food', A2: '500', B2: '90', D1: '7' })) {
    const r = parseCellRef(a)!;
    wb.setInput(0, r.col, r.row, v);
  }
  wb.setName('Rent', 'Sheet1!$D$1');
  wb.setInput(0, 5, 0, '=Rent');
  const asked: string[] = [];
  const ctx = {
    wb,
    shell: {
      dialogs: {
        ask: async (o: { title: string }) => { asked.push(o.title); return answers.shift(); },
        alert: async () => {},
      },
      toast: () => {},
    },
    grid: { sel: () => ({ c0: 0, r0: 0, c1: 1, r1: 1 }) },
    onChange: () => {},
  } as unknown as SheetContext;
  return { wb, ctx, asked };
}

test('a name already in use is replaced only when the person says so (CB137)', async () => {
  const keep = setUp([true, 'keep']);
  await createFromSelection(keep.ctx);
  assert.equal(keep.asked.length, 2);
  assert.equal(keep.wb.names.find(n => n.name === 'Rent')!.ref, 'Sheet1!$D$1');
  assert.equal(keep.wb.display(0, 5, 0), '7');
  assert.equal(keep.wb.names.find(n => n.name === 'Food')!.ref, 'Sheet1!$B$2');

  const replace = setUp([true, 'replace']);
  await createFromSelection(replace.ctx);
  assert.equal(replace.wb.names.find(n => n.name === 'Rent')!.ref, 'Sheet1!$A$2');
  assert.equal(replace.wb.display(0, 5, 0), '500');

  const cancel = setUp([true, 'cancel']);
  await createFromSelection(cancel.ctx);
  assert.equal(cancel.wb.names.length, 1);
});
