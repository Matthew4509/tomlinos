// The one "ask until it reads" form (shell/dialogs.ts askForm) the spreadsheet's dialogs use: OK runs the check, what
// is wrong is said in the form's own problem line and the same form (typing kept) is asked again; another button ends
// it with its value unchecked; Cancel or Escape ends it with null. A stand-in answers the dialogs.
// Run: node --test test/shell-askform.test.ts
import { standInDocument } from './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { askForm } = await import('../src/shell/dialogs.ts');

type Asked = { title: string; body?: Node; buttons: Array<{ label: string; value: unknown; primary?: boolean; danger?: boolean }>; cancel: unknown; focus?: () => HTMLElement | null };

/** Dialogs that press the buttons named, one per showing, and keep what each showing was. */
function presses(...labels: Array<string | 'Escape'>) {
  const shown: Array<{ o: Asked; focus: HTMLElement | null }> = [];
  return {
    shown,
    ask: async <T>(o: Asked): Promise<T> => {
      shown.push({ o, focus: o.focus?.() ?? null });
      const label = labels[shown.length - 1];
      if (label === 'Escape') return o.cancel as T;
      const b = o.buttons.find(x => x.label === label);
      assert.ok(b, `a ${label} button (have ${o.buttons.map(x => x.label).join(', ')})`);
      return b.value as T;
    },
  };
}

test('OK is asked again, with the same form and the problem said in it, until the check takes it', async () => {
  const problem = { textContent: '' } as HTMLElement;
  const body = standInDocument.createElement('div') as unknown as Node;
  const first = {} as HTMLElement, typed = {} as HTMLElement;
  const d = presses('OK', 'OK');
  let tries = 0;
  const said: string[] = [];
  const onShow: string[] = [];
  const got = await askForm(d, {
    title: 'Create table', body, problem,
    focus: again => {
      onShow.push(problem.textContent ?? '');
      return again ? typed : first;
    },
    submit: () => {
      said.push(problem.textContent ?? '');
      return ++tries === 1 ? 'Type one block of cells, such as A1:D20.' : null;
    },
  });
  assert.equal(got, 'ok');
  assert.equal(tries, 2);
  assert.equal(d.shown[1].o.body, body, 'the same form, so what was typed is still in it');
  assert.deepEqual(said, ['', ''], 'the last problem is cleared before each check');
  assert.deepEqual(onShow, ['', 'Type one block of cells, such as A1:D20.'], 'shown again with the problem said in it');
  assert.deepEqual(d.shown.map(s => s.focus), [first, typed], 'shown again, the typing starts where the problem is');
  assert.deepEqual(d.shown[0].o.buttons.map(b => [b.label, !!b.primary]), [['OK', true], ['Cancel', false]]);
});

test('another button ends the form with its value, unchecked; Cancel and Escape end it with null', async () => {
  const problem = { textContent: '' } as HTMLElement;
  let checked = 0;
  const submit = () => {
    checked++;
    return null;
  };
  const more = [{ label: 'Clear all', value: 'clear' as const }];
  assert.equal(await askForm(presses('Clear all'), { title: 'Data validation', body: {} as Node, problem, more, submit }), 'clear');
  assert.equal(await askForm(presses('Cancel'), { title: 'Data validation', body: {} as Node, problem, more, submit }), null);
  assert.equal(await askForm(presses('Escape'), { title: 'Data validation', body: {} as Node, problem, more, submit }), null);
  assert.equal(checked, 0);
  const d = presses('Cancel');
  await askForm(d, { title: 'Change chart', body: {} as Node, problem, more: [{ label: 'Delete chart', value: 'delete', danger: true }], submit });
  assert.deepEqual(d.shown[0].o.buttons.map(b => [b.label, !!b.primary, !!b.danger]), [['OK', true, false], ['Delete chart', false, true], ['Cancel', false, false]]);
});

test('with no problem line of its own, one is put under the form', async () => {
  const body = standInDocument.createElement('div') as unknown as Node;
  const d = presses('OK', 'Cancel');
  assert.equal(await askForm(d, { title: 'Create PivotTable', body, submit: () => 'The cell for the report is not an address. Type one such as F1.' }), null);
  const shownBody = d.shown[1].o.body as unknown as { children: Array<{ textContent: string }> };
  assert.equal(shownBody.children[0], body as unknown);
  assert.equal(shownBody.children[1].textContent, 'The cell for the report is not an address. Type one such as F1.');
});
