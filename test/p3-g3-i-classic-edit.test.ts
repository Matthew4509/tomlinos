// L5 (NEW-classic-edit-1): the Edit menu that text apps share (classic-menus.ts textBoxEdits) ran Cut and Copy through
// the browser's execCommand and, when the browser refused (it answers false), did nothing and said nothing. It now says
// so, in the words Write uses (T-write-10), through the `say` it is given; Light Notes passes its toasts.
// Run: node --test test/p3-g3-i-classic-edit.test.ts
import { standInDocument } from './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { textBoxEdits } = await import('../src/apps/classic-menus.ts');
type Item = { label?: string; action?: () => void };

/** A text box with two letters chosen, and the browser's execCommand answering `allowed`. */
function menu(allowed: boolean, said: string[]): { items: Item[]; ran: string[] } {
  const ran: string[] = [];
  (standInDocument as unknown as { execCommand: (c: string) => boolean }).execCommand = c => {
    ran.push(c);
    return allowed;
  };
  const box = { focus() {}, select() {}, selectionStart: 0, selectionEnd: 2 } as unknown as HTMLTextAreaElement;
  return { items: textBoxEdits(() => box, () => true, undefined, t => said.push(t)) as Item[], ran };
}
const run = (items: Item[], label: string) => items.find(i => i.label === label)!.action!();

test('L5: Cut and Copy the browser refuses say so, and which key to use instead', () => {
  const said: string[] = [];
  const { items, ran } = menu(false, said);
  run(items, 'Cut');
  run(items, 'Copy');
  assert.deepEqual(ran, ['cut', 'copy']);
  assert.deepEqual(said, ['The browser did not allow Cut from here. Use Ctrl+X instead.', 'The browser did not allow Copy from here. Use Ctrl+C instead.']);
});

test('L5: Cut and Copy that work, and Undo and Redo either way, say nothing', () => {
  const said: string[] = [];
  const ok = menu(true, said);
  run(ok.items, 'Cut');
  run(ok.items, 'Copy');
  const refused = menu(false, said);
  run(refused.items, 'Undo');
  run(refused.items, 'Redo');
  assert.deepEqual(said, []);
});

test('L5: Light Notes hands the shared Edit menu its toasts', () => {
  const src = readFileSync(new URL('../src/apps/editor.ts', import.meta.url), 'utf8');
  assert.match(src, /textBoxEdits\([^\n]*, text => shell\.toast\(text\)\)/);
});
