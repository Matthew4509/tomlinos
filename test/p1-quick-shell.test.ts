// Shell faults with no browser needed: Close > Save keeps the window open when typing went on while the save ran; a
// window pulled back after the browser window shrinks has its Close button on screen; housekeeping deletes nothing when
// the clearing rules as saved now could not be read.
// Run: node --test test/p1-quick-shell.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { StoreError, type StoreRecord } from '../src/store/store.ts';
import { Session, SESSION_PATH } from '../src/shell/session.ts';
import { WindowManager, fitRect } from '../src/shell/windows.ts';

(globalThis as { window?: unknown }).window ??= globalThis;
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// ---- Close > Save ------------------------------------------------------------------------------------------------------

/** A window manager with no page behind it: only what closing a window uses. */
function bareManager(answer: 'save' | 'discard' | 'keep') {
  const wm = Object.create(WindowManager.prototype) as WindowManager;
  const fields = wm as unknown as Record<string, unknown>;
  fields.wins = new Map();
  fields.order = [];
  fields.changed = { emit() {} };
  fields.confirmClose = async () => answer;
  return wm;
}

function bareWin(id: string) {
  return {
    id, dirty: true, state: 'normal', guard: null as null | (() => Promise<boolean>), closing: null,
    save: null as null | (() => Promise<boolean>), abort: new AbortController(), el: { removed: false, remove() { this.removed = true; } },
  };
}

test('close > Save: text typed while the save runs keeps the window open (still unsaved)', async () => {
  const wm = bareManager('save');
  const win = bareWin('a');
  // The save writes what was there when it started; a key pressed meanwhile leaves the window unsaved.
  win.save = async () => {
    win.dirty = true;
    return true;
  };
  (wm as unknown as { wins: Map<string, unknown> }).wins.set(win.id, win);
  const closed = await wm.close(win as never);
  assert.equal(closed, false, 'the window closed and the text typed during the save was lost');
  assert.equal(win.el.removed, false);
});

test('close > Save: a save that leaves nothing unsaved closes the window', async () => {
  const wm = bareManager('save');
  const win = bareWin('b');
  win.save = async () => {
    win.dirty = false;
    return true;
  };
  (wm as unknown as { wins: Map<string, unknown> }).wins.set(win.id, win);
  assert.equal(await wm.close(win as never), true);
  assert.equal(win.el.removed, true);
});

test('close > Close without saving still closes a window with unsaved work', async () => {
  const wm = bareManager('discard');
  const win = bareWin('c');
  win.save = async () => true;
  (wm as unknown as { wins: Map<string, unknown> }).wins.set(win.id, win);
  assert.equal(await wm.close(win as never), true);
});

// ---- Window kept on screen ---------------------------------------------------------------------------------------------

test('browser window shrinks: a window pulled back has its right edge (Close) on screen', () => {
  const area = { width: 800, height: 600 };
  const r = fitRect({ x: 700, y: 50, w: 600, h: 400 }, [200, 120], area, true);
  assert.ok(r.x + r.w <= area.width, `right edge at ${r.x + r.w}, screen ${area.width} wide`);
  assert.ok(r.x >= 0);
});

test('browser window shrinks below the window\'s smallest size: its left edge stays on screen', () => {
  const r = fitRect({ x: 300, y: 50, w: 600, h: 400 }, [500, 120], { width: 400, height: 600 }, true);
  assert.equal(r.x, 0);
});

test('holds: a window dragged by hand may still hang partly past the right edge', () => {
  const r = fitRect({ x: 700, y: 50, w: 600, h: 400 }, [200, 120], { width: 800, height: 600 }, false);
  assert.equal(r.x, 700);
});

test('the browser window\'s resize keeps each window whole on screen (not the loose rule for drags)', () => {
  const src = read('src/shell/windows.ts');
  assert.match(src, /addEventListener\('resize', \(\) => \{\s+for \(const win of this\.wins\.values\(\)\) this\.applyRect\(win, true\);/);
});

// ---- Clearing rules ----------------------------------------------------------------------------------------------------

const SAVED = JSON.stringify({ v: 1, bin: { clear: 'days', days: 30, limitMb: 500 }, aiHistoryDays: 7 });

async function sessionOn(get: (key: string, store: MemoryStore) => Promise<StoreRecord | null>) {
  const store = new MemoryStore();
  const plain = new FileSystem(store);
  await plain.ensureFolder('/System', { hidden: true });
  await plain.writeText(SESSION_PATH, SAVED, { hidden: true });
  const fs = new FileSystem({ label: 'test', get: (key: string) => get(key, store), commit: (ops: Parameters<MemoryStore['commit']>[0]) => store.commit(ops) } as never);
  const s = new Session(fs);
  s.onSaveError = () => {};
  await s.load();
  return { s, plain };
}

test('clearing rules: a read of the saved rules that fails says so (false), so nothing is deleted by an old rule', async () => {
  let fail = false;
  const { s } = await sessionOn((key, store) => {
    if (fail && key !== '/') throw new StoreError('The server is busy (503).', 503);
    return store.get(key);
  });
  fail = true;
  assert.equal(await s.adoptClearingRules(), false);
});

test('clearing rules: the rules as saved now are taken up and reported (true)', async () => {
  const { s, plain } = await sessionOn((key, store) => store.get(key));
  await plain.writeText(SESSION_PATH, JSON.stringify({ v: 1, bin: { clear: 'never', days: 30, limitMb: 500 }, aiHistoryDays: 0 }), { hidden: true });
  assert.equal(await s.adoptClearingRules(), true);
  assert.equal(s.data.bin.clear, 'never');
  assert.equal(s.data.aiHistoryDays, 0);
});

test('clearing rules: no settings saved yet is not a failure (true)', async () => {
  const fs = new FileSystem(new MemoryStore());
  const s = new Session(fs);
  await s.load();
  assert.equal(await s.adoptClearingRules(), true);
});

test('clearing rules: before the settings are read there are no rules to go by (false)', async () => {
  const s = new Session(new FileSystem(new MemoryStore()));
  assert.equal(await s.adoptClearingRules(), false);
});

test('housekeeping skips both deletes (Recycle Bin and old AI chats) when the rules could not be read', () => {
  const src = read('src/shell/shell.ts');
  const tidy = src.slice(src.indexOf('const tidy = async'), src.indexOf('void tidy();'));
  assert.match(tidy, /if \(!\(await shell\.session\.adoptClearingRules\(\)\.catch\(\(\) => false\)\)\) return;\s+void shell\.applyBinPolicy\(\);\s+void clearOldThreads/);
});
