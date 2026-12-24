// Desktop keys, L9 (MED4-P1-6): with the Office Printer there, Ctrl+P in PDF Viewer printed the PDF AND opened the
// Office Printer, because the desktop's own Ctrl+P (src/shell/keys.ts) did not look whether the front window had
// already answered the key. PDF Viewer, Write, Spreadsheet and CAD all have their own Print on Ctrl+P. Now only one
// answers: the window's own Print when it has one, the Office Printer otherwise.
// Node has no DOM: a stand-in document (an EventTarget) carries the key; an "app" listener added before the desktop's
// stands for the window's own handler, which in the page runs first because the key bubbles up from the window.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const stub = () => ({ setAttribute() {}, append() {}, remove() {}, classList: { add() {}, remove() {} } });
class StandInDocument extends EventTarget {
  body = { append() {} };
  createElement() { return stub(); }
  createTextNode(text: string) { return { text }; }
}
const doc = new StandInDocument();
(globalThis as Record<string, unknown>).document = doc;
const { bindDesktopKeys } = await import('../src/shell/keys.ts');

function desktop() {
  const opened: string[] = [];
  const shell = {
    lock: { isShowing: false },
    lockChanged: { on() {} },
    hasApp: (id: string) => id === 'printer',
    openApp: async (id: string) => { opened.push(id); },
    windows: { front: () => null, find: () => null, focus() {} },
    fs: { stat: async () => null },
  };
  return { shell, opened };
}
function ctrlP(): Event {
  const event = new Event('keydown', { cancelable: true });
  Object.defineProperties(event, {
    key: { value: 'p' }, code: { value: 'KeyP' }, ctrlKey: { value: true }, metaKey: { value: false },
    altKey: { value: false }, shiftKey: { value: false }, getModifierState: { value: () => false },
  });
  return event;
}

test('L9 MED4-P1-6: Ctrl+P that the front window has already answered (its own Print) does not open the Office Printer too', async () => {
  const abort = new AbortController();
  // The window's own Print on Ctrl+P (the menu bar's shortcut handler prevents the default when it answers).
  let printedByWindow = 0;
  doc.addEventListener('keydown', e => { printedByWindow++; e.preventDefault(); }, { signal: abort.signal });
  const { shell, opened } = desktop();
  bindDesktopKeys(shell as never, abort.signal, () => {});
  doc.dispatchEvent(ctrlP());
  await new Promise(r => setTimeout(r, 0));
  abort.abort();
  assert.equal(printedByWindow, 1);
  assert.deepEqual(opened, [], 'the Office Printer answered as well');
});

test('L9 MED4-P1-6: Ctrl+P that no window answered still goes to the Office Printer', async () => {
  const abort = new AbortController();
  const { shell, opened } = desktop();
  bindDesktopKeys(shell as never, abort.signal, () => {});
  const event = ctrlP();
  doc.dispatchEvent(event);
  await new Promise(r => setTimeout(r, 0));
  abort.abort();
  assert.ok(event.defaultPrevented, 'the browser does not print the page');
  assert.deepEqual(opened, ['printer']);
});
