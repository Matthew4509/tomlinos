// Every shortcut a menu shows is a key the app really handles (T-files-2, T-small-apps-4). The menu bar shows shortcut
// text only (its key binding is off on purpose, so keys can follow focus: Delete in a text box edits the text), so each
// app handles its keys itself. This lists, for each app, every shortcut its menus show and the code that handles it:
// a shortcut shown with no handler here fails, as does a handler that is no longer there.
// Also: Explorer's shared commands written once (T-files-1), and each app's Application manager shelf (T-small-apps-3).
// Run: node --test test/p3-apps-d.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
const shown = (src: string) => [...new Set([...src.matchAll(/shortcut: '([^']+)'/g)].map(m => m[1]))].sort();

/** Where each key is handled: a file and a piece of its code. "browser": the text box's own copy or paste. */
type Handled = { file: string; code: string } | 'browser';

const APPS: Record<string, { menus: string; keys: Record<string, Handled> }> = {
  explorer: {
    menus: 'src/apps/explorer.ts',
    keys: {
      'Enter': { file: 'src/shell/foldview.ts', code: "key === 'Enter' && !event.altKey" },
      'Alt+Enter': { file: 'src/shell/foldview.ts', code: "key === 'Enter' && event.altKey" },
      'Alt+Q': { file: 'src/shell/windows.ts', code: "event.altKey && (event.key === 'F4' || event.key.toLowerCase() === 'q')" },
      'Ctrl+X': { file: 'src/shell/foldview.ts', code: "ctrl && key.toLowerCase() === 'x'" },
      'Ctrl+C': { file: 'src/shell/foldview.ts', code: "ctrl && key.toLowerCase() === 'c'" },
      'Ctrl+V': { file: 'src/shell/foldview.ts', code: "ctrl && key.toLowerCase() === 'v'" },
      'Ctrl+A': { file: 'src/shell/foldview.ts', code: "ctrl && key.toLowerCase() === 'a'" },
      'Delete': { file: 'src/shell/foldview.ts', code: "key === 'Delete'" },
      'F2': { file: 'src/shell/foldview.ts', code: "key === 'F2'" },
      'F5': { file: 'src/shell/foldview.ts', code: "key === 'F5'" },
      'Ctrl+F': { file: 'src/apps/explorer.ts', code: "(event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f'" },
      'Ctrl+L': { file: 'src/apps/explorer.ts', code: "event.ctrlKey && event.key.toLowerCase() === 'l'" },
      'Alt+Left': { file: 'src/apps/explorer.ts', code: "if (event.key === 'ArrowLeft') goBack();" },
      'Alt+Right': { file: 'src/apps/explorer.ts', code: "else if (event.key === 'ArrowRight') goForward();" },
      'Alt+Up': { file: 'src/apps/explorer.ts', code: "else if (event.key === 'ArrowUp') up();" },
    },
  },
  terminal: {
    menus: 'src/apps/terminal.ts',
    keys: {
      // Ctrl+C with text chosen copies it (the browser); with none it stops the running command.
      'Ctrl+C': { file: 'src/apps/terminal.ts', code: "event.ctrlKey && event.key.toLowerCase() === 'c' && input.selectionStart === input.selectionEnd" },
      'Ctrl+V': 'browser',
      'Ctrl+L': { file: 'src/apps/terminal.ts', code: "event.ctrlKey && event.key.toLowerCase() === 'l'" },
    },
  },
};

for (const [app, { menus, keys }] of Object.entries(APPS)) {
  test(`${app}: each shortcut its menus show is handled`, () => {
    assert.deepEqual(shown(read(menus)), Object.keys(keys).sort(), 'shown shortcuts and the list here differ: add the handler here');
    for (const [shortcut, where] of Object.entries(keys)) {
      if (where === 'browser') continue;
      assert.ok(read(where.file).includes(where.code), `${shortcut}: ${where.file} no longer has \`${where.code}\``);
    }
  });
}

test('T-files-1: Explorer writes each command its menus and toolbar share once, the toolbar wording as its tip', () => {
  const whole = read('src/apps/explorer.ts');
  // The commands, the menus and the toolbar (the search results' own right-click menu is another list).
  const src = whole.slice(whole.indexOf('const act = {'), whole.indexOf("label: 'File Explorer menu bar'"));
  for (const label of ['Back', 'Forward', 'Up one folder', 'New folder', 'Cut', 'Copy', 'Paste', 'Delete', 'Rename', 'Properties', 'Refresh']) {
    assert.equal(src.split(`label: '${label}'`).length - 1, 1, label);
  }
  assert.match(src, /label: 'Delete', tip: 'Delete \(to the Recycle Bin\)'/);
});

test('T-small-apps-3: every built-in app names its Application manager shelf in its own catalog entry', async () => {
  const { APPS } = await import('../src/apps/catalog.ts');
  for (const app of Object.values(APPS)) assert.ok(['games', 'office', 'system'].includes(app.shelf), app.id);
  assert.equal(APPS.planetziods.shelf, 'games');
  assert.equal(APPS.explorer.shelf, 'system');
  assert.equal(APPS.write.shelf, 'office');
  assert.doesNotMatch(read('src/apps/appmanager.ts'), /KIND_OF/);
});

test('T-chat-ai-5: the AI pane says what it is doing in one state, with the shared AI busy elsewhere as its own case', () => {
  const src = read('src/apps/chat/agentpane.ts');
  assert.match(src, /type PaneState =\n\s+\| \{ k: 'idle' \}\n\s+\| \{ k: 'asking' \}\n\s+\| \{ k: 'starting' \}\n\s+\| \{ k: 'answering'; stop: AbortController \| null; stopAsked: boolean \};/);
  assert.match(src, /const elsewhere = \(\) => live\.busy && !busy\(\);/);
  assert.doesNotMatch(src, /let (busy|asking|stopAsked|claudeStop)\b/, 'no loose flags beside it');
});

test('T-chat-ai-2: with nothing new, Chat looks less and less often (up to about half a minute), and quickly again after a change', async () => {
  const { nextPoll, IDLE_POLL_MS } = await import('../src/apps/chat/session.ts');
  let wait = 4000;
  const waits: number[] = [];
  for (let i = 0; i < 5; i++) waits.push(wait = nextPoll(wait, false));
  assert.deepEqual(waits, [8000, 16000, 32000, 32000, 32000]);
  assert.equal(IDLE_POLL_MS, 32000);
  assert.equal(nextPoll(wait, true), 4000);
  const src = read('src/apps/chat/session.ts');
  assert.match(src, /this\.soon\(\);\n\s+await this\.load\(conv\);/, 'sending makes the next look quick');
  assert.match(src, /'visibilitychange'/, 'coming back to the tab looks at once');
});
