// W14-P2-4 (Calendar walk): a reminder shows once across the person's open tabs, not once in every tab.
// Run: node --test test/w14-p2-4-reminder-one-tab.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { Session } from '../src/shell/session.ts';
import type { Shell } from '../src/shell/types.ts';
import { addDays, dateKey, writeIcs, type CalEvent } from '../src/core/ical.ts';
import { CALENDAR_PATH } from '../src/apps/calendar-words.ts';
import { startReminders } from '../src/shell/reminders.ts';

const settle = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms));

/** A reminder due two minutes ago: tomorrow's event at this time, reminded a day ahead. */
function dueEvent(): CalEvent {
  const at = new Date(Date.now() - 2 * 60000);
  const start = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  return { uid: 'r1', title: 'Dentist', date: addDays(dateKey(at), 1), start, end: '', notes: '', repeat: 'none', remind: 1440 };
}

/** One desktop tab: its own FileSystem and settings over the store all the tabs share. */
async function tab(store: MemoryStore, who = 'u1') {
  const fs = new FileSystem(store);
  const session = new Session(fs);
  await session.load();
  const shown: string[] = [];
  const shell = {
    fs,
    session,
    account: { user: () => ({ id: who }) },
    changes: { on() {} },
    notify: (title: string) => void shown.push(title),
    openApp: async () => undefined,
  } as unknown as Shell;
  return { shell, session, shown };
}

test('W14-P2-4: two tabs open at the same moment show a due reminder once between them', async () => {
  const g = globalThis as unknown as { window?: unknown };
  const hadWindow = 'window' in g;
  if (!hadWindow) g.window = globalThis;
  const store = new MemoryStore();
  await new FileSystem(store).writeText(CALENDAR_PATH, writeIcs([dueEvent()], null));
  const a = await tab(store);
  const b = await tab(store);
  const stopA = new AbortController();
  const stopB = new AbortController();
  try {
    startReminders(a.shell, stopA.signal);
    startReminders(b.shell, stopB.signal);
    await settle(200);
    assert.equal(a.shown.length + b.shown.length, 1, `shown in tab A ${a.shown.length} time(s), tab B ${b.shown.length}`);
    // The tab that did not show it took up the other's mark, so its next check (or a reload) does not show it either.
    assert.ok(b.session.data.remindedUntil > 0 && a.session.data.remindedUntil > 0);
  } finally {
    stopA.abort();
    stopB.abort();
    if (!hadWindow) delete g.window;
  }
});

test('W14-P2-4: a tab that read its settings before another tab showed the reminder does not show it again', async () => {
  const g = globalThis as unknown as { window?: unknown };
  const hadWindow = 'window' in g;
  if (!hadWindow) g.window = globalThis;
  const store = new MemoryStore();
  await new FileSystem(store).writeText(CALENDAR_PATH, writeIcs([dueEvent()], null));
  const a = await tab(store);
  const b = await tab(store); // read the mark (none yet) before tab A showed anything
  const stopA = new AbortController();
  const stopB = new AbortController();
  try {
    startReminders(a.shell, stopA.signal);
    await settle(200);
    assert.deepEqual(a.shown, ['Dentist']);
    startReminders(b.shell, stopB.signal);
    await settle(200);
    assert.deepEqual(b.shown, [], 'the second tab read the saved mark before showing');
  } finally {
    stopA.abort();
    stopB.abort();
    if (!hadWindow) delete g.window;
  }
});

test('W14-P2-4: another person\'s tab in the same browser is not silenced by this one\'s mark', async () => {
  const g = globalThis as unknown as { window?: unknown };
  const hadWindow = 'window' in g;
  if (!hadWindow) g.window = globalThis;
  const storeA = new MemoryStore();
  const storeB = new MemoryStore();
  await new FileSystem(storeA).writeText(CALENDAR_PATH, writeIcs([dueEvent()], null));
  await new FileSystem(storeB).writeText(CALENDAR_PATH, writeIcs([dueEvent()], null));
  const a = await tab(storeA, 'u1');
  const b = await tab(storeB, 'u2');
  const stopA = new AbortController();
  const stopB = new AbortController();
  try {
    startReminders(a.shell, stopA.signal);
    await settle(200);
    startReminders(b.shell, stopB.signal);
    await settle(200);
    assert.deepEqual([a.shown, b.shown], [['Dentist'], ['Dentist']]);
  } finally {
    stopA.abort();
    stopB.abort();
    if (!hadWindow) delete g.window;
  }
});
