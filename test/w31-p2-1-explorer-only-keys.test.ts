// W31-P2-1: the Keyboard shortcuts window listed Ctrl+F, Ctrl+L and Alt+← / → / ↑ / Backspace under "Files (Explorer
// and desktop)", but on the desktop they do nothing (src/shell/foldview.ts has no search box or address bar there, and
// Backspace is Explorer's only). Those keys now sit in a group of their own for File Explorer; the shared group keeps
// the keys that work in both.
// Run: node --test test/w31-p2-1-explorer-only-keys.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';

(globalThis as Record<string, unknown>).document = new EventTarget();
const { SHORTCUTS } = await import('../src/shell/keys.ts');

const group = (name: RegExp) => SHORTCUTS.find(([g]) => name.test(g));
const keysOf = (rows: Array<[string, string]> | undefined) => (rows ?? []).map(([k]) => k);

test('W31-P2-1: the keys only File Explorer answers are listed for File Explorer, not for the desktop', () => {
  const both = group(/^Files/);
  const explorer = group(/^File Explorer/);
  assert.ok(both, 'a group for the keys that work in File Explorer and on the desktop');
  assert.ok(explorer, 'a group for File Explorer alone');
  for (const k of ['Ctrl+F', 'Ctrl+L', 'Alt+←  /  Alt+→  /  Alt+↑  /  Backspace']) {
    assert.ok(!keysOf(both![1]).includes(k), `${k} is not listed for the desktop`);
    assert.ok(keysOf(explorer![1]).includes(k), `${k} is listed for File Explorer`);
  }
  for (const k of ['Ctrl+C  /  Ctrl+X  /  Ctrl+V', 'Delete', 'F2', 'Enter  /  Alt+Enter', 'Ctrl+A', 'F5']) {
    assert.ok(keysOf(both![1]).includes(k), `${k} stays with the keys that work in both`);
  }
});
