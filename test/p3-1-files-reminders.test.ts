// Paste gives back what it made (so the view can select the copy), an old Undo after a delete does nothing wrong once
// the item is already back, Task Manager waits before offering "End now" for any closing window, and a reminder's
// Open Calendar opens on the reminder's own day.
// Run: node --test test/p3-1-files-reminders.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { FileActions } from '../src/shell/actions.ts';
import { RecycleBin } from '../src/shell/trash.ts';
import type { Shell } from '../src/shell/types.ts';
import { addDays, dateKey, writeIcs, type CalEvent } from '../src/core/ical.ts';
import { CALENDAR_PATH, dayArg } from '../src/apps/calendar-words.ts';
import { startReminders } from '../src/shell/reminders.ts';
import { closeClock } from '../src/apps/taskmanager.ts';

function fakeShell(fs: FileSystem) {
  const said: string[] = [];
  const toasts: Array<{ text: string; action?: { label: string; run: () => void } }> = [];
  const shell = {
    fs,
    bin: new RecycleBin(fs),
    session: { data: { bin: { limitMb: 100 } } },
    clipboard: null as null | { mode: 'copy' | 'cut'; paths: string[] },
    clipboardChanged: { emit() {} },
    dialogs: {
      alert: async (title: string, text = '') => void said.push(`${title}: ${text}`),
      ask: async () => 'keep',
    },
    report: async (title: string, error: unknown) => void said.push(`${title}: ${error instanceof Error ? error.message : String(error)}`),
    toast: (text: string, action?: { label: string; run: () => void }) => void toasts.push({ text, action }),
  };
  return { shell: shell as unknown as Shell & typeof shell, said, toasts };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20));

// ---- Paste returns the new paths --------------------------------------------------------------------------------

test('a copy pasted into the same folder returns the copy\'s path (" - copy" name), not the original', async () => {
  const fs = new FileSystem(new MemoryStore());
  await fs.writeText('/Documents/a.txt', 'a');
  const { shell } = fakeShell(fs);
  const actions = new FileActions(shell);
  actions.setClipboard('copy', ['/Documents/a.txt']);
  const made = await actions.paste('/Documents');
  assert.ok(Array.isArray(made), 'paste returns nothing, so the view keeps the original selected');
  assert.equal(made.length, 1);
  assert.notEqual(made[0], '/Documents/a.txt');
  assert.ok(await fs.exists(made[0]), `${made[0]} is where the copy is`);
});

test('a cut pasted elsewhere returns where each item now is, with any number added', async () => {
  const fs = new FileSystem(new MemoryStore());
  await fs.writeText('/Documents/a.txt', 'new');
  await fs.writeText('/Documents/b.txt', 'b');
  await fs.mkdir('/Documents/Into');
  await fs.writeText('/Documents/Into/a.txt', 'old');
  const { shell } = fakeShell(fs);
  const actions = new FileActions(shell);
  actions.setClipboard('cut', ['/Documents/a.txt', '/Documents/b.txt']);
  const made = await actions.paste('/Documents/Into');
  assert.deepEqual([...(made ?? [])].sort(), ['/Documents/Into/a (2).txt', '/Documents/Into/b.txt']);
});

test('a refused paste returns no paths', async () => {
  const fs = new FileSystem(new MemoryStore());
  await fs.writeText('/Documents/a.txt', 'a');
  const { shell } = fakeShell(fs);
  const actions = new FileActions(shell);
  actions.setClipboard('copy', ['/Documents/a.txt']);
  assert.deepEqual(await actions.paste('/System'), []);
});

// ---- Undo after the item was restored by hand -------------------------------------------------------------------

test('Undo on a delete toast, after the item was restored from the Recycle Bin by hand, says no failure', async () => {
  const fs = new FileSystem(new MemoryStore());
  await fs.writeText('/Documents/a.txt', 'a');
  const { shell, said, toasts } = fakeShell(fs);
  const actions = new FileActions(shell);
  await actions.deleteToBin(['/Documents/a.txt']);
  const undo = toasts.find(t => t.action?.label === 'Undo');
  assert.ok(undo, 'the delete offers Undo');
  const slots = (await shell.bin.list()).map(i => i.slot);
  await shell.bin.restore(slots); // the person used Restore in the Recycle Bin window
  undo!.action!.run();
  await settle();
  assert.deepEqual(said, [], 'an error was shown for an item that is already back');
  assert.equal(await fs.readText('/Documents/a.txt'), 'a');
  assert.ok(!(await fs.exists('/Documents/a (2).txt')));
});

test('Undo of two deletes, one already restored by hand, brings back the other without an error', async () => {
  const fs = new FileSystem(new MemoryStore());
  await fs.writeText('/Documents/a.txt', 'a');
  await fs.writeText('/Documents/b.txt', 'b');
  const { shell, said, toasts } = fakeShell(fs);
  const actions = new FileActions(shell);
  await actions.deleteToBin(['/Documents/a.txt', '/Documents/b.txt']);
  const undo = toasts.find(t => t.action?.label === 'Undo');
  const a = (await shell.bin.list()).find(i => i.name === 'a.txt')!;
  await shell.bin.restore([a.slot]);
  undo!.action!.run();
  await settle();
  assert.deepEqual(said, []);
  assert.ok(await fs.exists('/Documents/a.txt'));
  assert.ok(await fs.exists('/Documents/b.txt'), 'the other one came back');
});

// ---- Task Manager's grace time ------------------------------------------------------------------------------------

test('a close first seen by Task Manager gets the same grace time before "End now" as one it started itself', () => {
  let now = 1000;
  const clock = closeClock(() => now);
  const closing = Promise.resolve(false); // the window's own title bar started this close
  assert.equal(clock.overdue(closing), false, 'End now offered at once for a window closing from its own title bar');
  now += 1000;
  assert.equal(clock.overdue(closing), false);
  now += 600;
  assert.equal(clock.overdue(closing), true);
  // A new close of the same window (the first was answered "Keep it open") starts its own grace time.
  const again = Promise.resolve(false);
  assert.equal(clock.overdue(again), false);
});

// ---- A reminder opens the Calendar on its day ---------------------------------------------------------------------

test('a reminder for tomorrow opens the Calendar on tomorrow, not today', async () => {
  const g = globalThis as unknown as { window?: unknown };
  const hadWindow = 'window' in g;
  if (!hadWindow) g.window = globalThis;
  const fs = new FileSystem(new MemoryStore());
  const at = new Date(Date.now() - 2 * 60000);
  const day = addDays(dateKey(at), 1);
  const event: CalEvent = {
    uid: 'r1', title: 'Dentist', date: day, start: `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`,
    end: '', notes: '', repeat: 'none', remind: 1440,
  };
  await fs.writeText(CALENDAR_PATH, writeIcs([event], null));
  const opened: Array<[string, string | undefined]> = [];
  const notes: Array<{ title: string; action?: { label: string; run: () => void } }> = [];
  const shell = {
    fs,
    changes: { on() {} },
    session: { data: { remindedUntil: 0 }, touch() {}, flush: async () => {} },
    notify: (title: string, _text: string, action?: { label: string; run: () => void }) => void notes.push({ title, action }),
    openApp: async (id: string, arg?: string) => void opened.push([id, arg]),
  } as unknown as Shell;
  const stop = new AbortController();
  try {
    startReminders(shell, stop.signal);
    await settle();
    const note = notes.find(n => n.title === 'Dentist');
    assert.ok(note, 'the reminder was shown');
    note!.action!.run();
    assert.deepEqual(opened, [['calendar', dayArg(day)]]);
  } finally {
    stop.abort();
    if (!hadWindow) delete g.window;
  }
});
