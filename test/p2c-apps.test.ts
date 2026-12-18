// Small faults in four windows, tested through the rules each window now uses:
// - Find AI models: only the newest search fills the list and the status; a dropped connection reads as one.
// - Mail: a delete, move or read mark that answers after another folder was opened leaves that folder's list alone,
//   and changes the unread count of the folder the message was in.
// - Settings: the rule for old AI chats is written before any chat is deleted and before "Saved." shows; a wallpaper
//   colour chosen from the keyboard keeps the keyboard on its button.
// - Keyboard shortcuts: the list can be scrolled with End and Page Down as soon as it opens.
// Run: node --test test/p2c-apps.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newestOnly, searchFailure } from '../src/apps/aimodels.ts';
import { settleGone, settleSeen, type Row } from '../src/apps/mail.ts';
import { refocusSwatch, saveAiHistory } from '../src/apps/settings.ts';
import type { FolderRow } from '../src/apps/mail/account.ts';

function later<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

test('Find AI models: an older search that answers after a newer one started is dropped, result or failure', async () => {
  let run = 0;
  const first = later<string[]>();
  const second = later<string[]>();
  const a = newestOnly(++run, () => run, () => first.promise);
  const b = newestOnly(++run, () => run, () => second.promise);
  second.resolve(['newer']);
  first.resolve(['older']);
  assert.deepEqual(await b, { ok: true, value: ['newer'] });
  assert.equal(await a, null, 'the older list is not used');

  const third = later<string[]>();
  const c = newestOnly(++run, () => run, () => third.promise);
  const d = newestOnly(++run, () => run, () => Promise.resolve(['newest']));
  third.reject(new TypeError('Failed to fetch'));
  assert.equal(await c, null, 'the older failure does not overwrite the newer status');
  assert.deepEqual(await d, { ok: true, value: ['newest'] });

  const e = newestOnly(++run, () => run, () => Promise.reject(new Error('Hugging Face did not answer the search (503). Try again in a minute.')));
  const got = await e;
  assert.ok(got && !got.ok);
});

test('Find AI models: offline reads as no connection, not the browser\'s "Failed to fetch"', () => {
  const offline = 'No connection. Check the internet and try again.';
  assert.equal(searchFailure(new TypeError('Failed to fetch')), offline);
  assert.equal(searchFailure(new TypeError('NetworkError when attempting to fetch resource.')), offline);
  assert.equal(searchFailure(new TypeError('Load failed')), offline);
  assert.equal(searchFailure(new Error('Hugging Face did not answer the search (503). Try again in a minute.')), 'Hugging Face did not answer the search (503). Try again in a minute.');
  assert.equal(searchFailure('odd'), 'The search did not work.');
});

const row = (uid: number, seen = false): Row => ({ uid, seen, flagged: false, size: 1, from: 'a', to: 'b', subject: `m${uid}`, date: null, attachment: false });
const box = (name: string, use: string | null, unread: number): FolderRow => ({ name, raw: name, delim: '/', use, unread });

test('Mail: a delete answering after another folder opened leaves that folder\'s list and total alone', () => {
  const inbox = box('INBOX', 'inbox', 3);
  const archive = box('Archive', 'archive', 2);
  const trash = box('Trash', 'trash', 0);
  const gone = row(7);
  // The person deleted INBOX's message 7, then opened Archive, which has a message 7 of its own.
  const archiveRows = [row(5), row(7), row(9)];
  const view = { folder: archive as FolderRow | null, rows: archiveRows, total: 3 };
  const i = settleGone(view, inbox, gone, trash);
  assert.equal(i, -1);
  assert.deepEqual(view.rows.map(r => r.uid), [5, 7, 9], 'Archive keeps its message 7');
  assert.equal(view.total, 3);
  assert.equal(inbox.unread, 2, 'the unread count of the folder it left goes down');
  assert.equal(trash.unread, 1, 'and the Deleted folder\'s goes up');
  assert.equal(archive.unread, 2, 'the folder shown now is not changed');
});

test('Mail: a delete in the folder still shown takes the row out and counts it', () => {
  const inbox = box('INBOX', 'inbox', 1);
  const gone = row(7);
  const view = { folder: inbox as FolderRow | null, rows: [row(5, true), gone, row(9, true)], total: 3 };
  assert.equal(settleGone(view, inbox, gone, null), 1);
  assert.deepEqual(view.rows.map(r => r.uid), [5, 9]);
  assert.equal(view.total, 2);
  assert.equal(inbox.unread, 0);
  // ⟳ reads the folder list again as new objects: the same folder by name is still the one shown.
  const again = row(9, true);
  const fresh = { folder: { ...inbox } as FolderRow | null, rows: [again], total: 1 };
  assert.equal(settleGone(fresh, inbox, again, null), 0);
  assert.deepEqual(fresh.rows, []);
});

test('Mail: marking read changes the unread count of the message\'s own folder, wherever the window is now', () => {
  const inbox = box('INBOX', 'inbox', 4);
  const r = row(3);
  settleSeen(inbox, r, true);
  assert.equal(r.seen, true);
  assert.equal(inbox.unread, 3);
  settleSeen(inbox, r, false);
  assert.equal(inbox.unread, 4);
});

test('Settings: the old-AI-chats rule is written before any chat is deleted, and only then says Saved', async () => {
  const steps: string[] = [];
  const written = later<void>();
  const session = {
    data: { aiHistoryDays: 0 },
    touch: () => void steps.push('touch'),
    flush: () => { steps.push('flush'); return written.promise; },
  };
  const said = saveAiHistory(session, 30, async () => { steps.push('delete'); return 2; });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(session.data.aiHistoryDays, 30);
  assert.ok(!steps.includes('delete'), `nothing is deleted before the rule is written: ${steps.join(', ')}`);
  written.resolve();
  assert.equal(await said, 'Saved. 2 old AI chats were deleted.');
  assert.deepEqual(steps.filter(s => s !== 'touch'), ['flush', 'delete']);

  const off = { data: { aiHistoryDays: 30 }, touch() {}, flush: () => Promise.resolve() };
  assert.equal(await saveAiHistory(off, 0, async () => 0), 'Saved: AI chats are kept until you delete them.');
  const none = { data: { aiHistoryDays: 0 }, touch() {}, flush: () => Promise.resolve() };
  assert.equal(await saveAiHistory(none, 7, async () => 0), 'Saved. None were old enough to delete yet.');
  const broken = { data: { aiHistoryDays: 0 }, touch() {}, flush: () => Promise.resolve() };
  assert.equal(await saveAiHistory(broken, 7, async () => { throw new Error('The server is busy.'); }), 'The server is busy.');
});

test('Settings: after a colour is chosen the redrawn button for it has the keyboard again', () => {
  let focused = '';
  const button = (colour: string) => ({ focus: () => (focused = colour) });
  const asked: string[] = [];
  const swatches = { querySelector: (sel: string) => { asked.push(sel); const m = /data-colour="([^"]+)"/.exec(sel); return m ? button(m[1]) : null; } } as unknown as ParentNode;
  const body = {} as Element;
  // The clicked button was replaced, so the page itself had the focus.
  refocusSwatch(swatches, '#2f7f86', body, body);
  assert.equal(focused, '#2f7f86');
  assert.match(asked[0], /^\.swatch\[data-colour="#2f7f86"\]$/);
  focused = '';
  refocusSwatch(swatches, '#2f7f86', null, body);
  assert.equal(focused, '#2f7f86', 'nothing has the focus: the button takes it');
  // The person moved on (to the colour box, say) before the redraw: the focus stays where they put it.
  focused = '';
  refocusSwatch(swatches, '#2f7f86', {} as Element, body);
  assert.equal(focused, '');
});

test('Keyboard shortcuts: the list takes the keyboard when it opens, so End and Page Down scroll it', async () => {
  // Just enough of a page for h() to build the list.
  const node = () => ({ setAttribute() {}, append() {} });
  (globalThis as { document?: unknown }).document = { createElement: node, createTextNode: () => ({}) };
  try {
    const { shortcutsApp } = await import('../src/apps/shortcuts.ts');
    const attrs = new Map<string, string>();
    let focused = false;
    const root = {
      tabIndex: -1,
      classList: { add() {} },
      append() {},
      setAttribute: (k: string, v: string) => void attrs.set(k, v),
      focus: () => (focused = true),
    };
    await shortcutsApp.launch({ root } as never);
    assert.equal(root.tabIndex, 0, 'the scrolling list can have the keyboard');
    assert.equal(focused, true, 'and has it when the window opens');
    assert.ok(attrs.get('aria-label'), 'it has a name for screen readers');
  } finally {
    delete (globalThis as { document?: unknown }).document;
  }
});
