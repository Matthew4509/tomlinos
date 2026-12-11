// The open-items list (tools/todo-index.mjs): every `todo` unit test is listed once, filed by app and level.
// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';

type Item = { app: string; level: string; file: string; line: number; title: string; todo: string };
const { appOf, index, levelOf, todosIn } = (await import(new URL('../tools/todo-index.mjs', import.meta.url).href)) as {
  appOf(file: string): string;
  levelOf(todo: string, title: string): string;
  todosIn(source: string): Array<{ title: string; todo: string; line: number }>;
  index(): Item[];
};

test('test files are filed by app, whichever audit round wrote them', () => {
  assert.equal(appOf('audit3-sheet.test.ts'), 'sheet');
  assert.equal(appOf('sheet-dates.test.ts'), 'sheet');
  assert.equal(appOf('retest-files-shell.test.ts'), 'files');
  assert.equal(appOf('calculator.test.ts'), 'calculator');
});

test('the level comes from the todo words, else from the id in the title', () => {
  assert.equal(levelOf('P1', 'x'), 'P1');
  assert.equal(levelOf('P2: the DXF writer', 'x'), 'P2');
  assert.equal(levelOf('held: a formula result', 'x'), 'held');
  assert.equal(levelOf('', 'SET-P1-1: a tab'), 'P1');
  assert.equal(levelOf('P1 latent: becomes P0 when shown', 'x'), 'P1');
});

test('a todo test written over several lines, with other options and quotes in its title, is found', () => {
  const src = "test('A-P1-1: it\\'s \"quoted\"',\n  { skip: noPhp, todo: 'P1', timeout: 5 }, () => {});\ntest('plain', () => {});\ntest(`B-P2-1`, { todo: 'P2' }, () => {});";
  assert.deepEqual(todosIn(src).map(t => [t.title, t.todo, t.line]), [['A-P1-1: it\'s "quoted"', 'P1', 1], ['B-P2-1', 'P2', 4]]);
});

test('every open item in test/ is listed, each with an app and a known level', () => {
  const items = index();
  // At least the items held for a decision stay open, so the list is never empty while the index can read them.
  assert.ok(items.length > 0, 'none found');
  for (const i of items) {
    assert.ok(i.app, `${i.file}:${i.line} has no app`);
    assert.ok(['P0', 'P1', 'P2', 'held'].includes(i.level), `${i.file}:${i.line} "${i.title}" has level ${i.level}`);
  }
});
