// Windows Sheets, closing the whole program, with the program's side stood in by a fake:
// - File > Exit ends every window, so it asks the other windows first, as an update does; one with unsaved work keeps
//   the program open and is named;
// - a window that is open but does not answer in time (its page busy) counts as unsaved, named as such, so neither
//   Exit nor an update closes the program over it; the wait ends as soon as every open window has answered.
// Run: node --test test/sheets-exit-unanswered.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';

type Handler = (e: { payload: any }) => void;
const listeners = new Map<string, Set<Handler>>();
const calls: string[] = [];
let windows: string[] = ['main'];

(globalThis as any).__TAURI__ = {
  tauri: { async invoke(cmd: string) { calls.push(cmd); return null; } },
  event: {
    async emit(event: string, payload?: unknown) {
      for (const h of listeners.get(event) ?? []) h({ payload });
    },
    async listen(event: string, handler: Handler) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(handler);
      return () => listeners.get(event)!.delete(handler);
    },
  },
  window: { getAll: () => windows.map(label => ({ label })) },
  process: { async exit() { calls.push('exit'); }, async relaunch() { calls.push('relaunch'); } },
  app: { async getVersion() { return '1.0.0'; } },
};

const updates = await import('../sheets/host/updates.ts');
const tauriEvent = (globalThis as any).__TAURI__.event;

/** Other windows that answer "who has unsaved work?": label, title, dirty; `late` answers after `delay` ms. */
async function others(list: Array<{ label: string; name: string; dirty: boolean; late?: number }>) {
  windows = ['main', ...list.map(w => w.label)];
  return tauriEvent.listen('sheets-who-is-dirty', (e: { payload: { nonce: string } }) => {
    for (const w of list) {
      const answer = () => void tauriEvent.emit('sheets-dirty', { nonce: e.payload.nonce, name: w.name, label: w.label, dirty: w.dirty });
      if (w.late === undefined) answer();
      else setTimeout(answer, w.late);
    }
  });
}

function exitContext() {
  const alerts: string[] = [];
  let guardsRun = 0;
  return {
    alerts,
    guardsRun: () => guardsRun,
    ctx: {
      dialogs: { alert: async (title: string, text: string) => { alerts.push(`${title}: ${text}`); } } as any,
      otherUnsaved: () => updates.unsavedElsewhere('main', 60),
      runGuards: async () => { guardsRun++; return true; },
    },
  };
}

test('Exit with another workbook unsaved is refused and names it; nothing is closed', async () => {
  calls.length = 0;
  const stop = await others([{ label: 'w2', name: 'Budget.xlsx', dirty: true }, { label: 'w3', name: 'Book3', dirty: false }]);
  try {
    const { ctx, alerts, guardsRun } = exitContext();
    await updates.exitProgram(ctx);
    assert.ok(!calls.includes('exit'), 'the program stays open');
    assert.equal(alerts.length, 1);
    assert.match(alerts[0], /Budget\.xlsx/);
    assert.doesNotMatch(alerts[0], /Book3/, 'a saved window is not named');
    assert.equal(guardsRun(), 0, 'this window is not asked while another holds unsaved work');
  } finally {
    stop();
  }
});

test('Exit with every other window saved asks this window, then ends the program', async () => {
  calls.length = 0;
  const stop = await others([{ label: 'w2', name: 'Book2', dirty: false }]);
  try {
    const { ctx, alerts, guardsRun } = exitContext();
    await updates.exitProgram(ctx);
    assert.deepEqual(alerts, []);
    assert.equal(guardsRun(), 1);
    assert.ok(calls.includes('exit'));
  } finally {
    stop();
  }
});

test('Exit stays open when this window\'s own "save changes?" is cancelled', async () => {
  calls.length = 0;
  windows = ['main'];
  const { ctx } = exitContext();
  ctx.runGuards = async () => false;
  await updates.exitProgram(ctx);
  assert.ok(!calls.includes('exit'));
});

test('a window that is open but answers too late counts as unsaved, named as a window that did not answer', async () => {
  const stop = await others([{ label: 'w2', name: 'Book2', dirty: false }, { label: 'w3', name: 'Busy.xlsx', dirty: false, late: 200 }]);
  try {
    const names = await updates.unsavedElsewhere('main', 40);
    assert.deepEqual(names, [updates.NO_ANSWER]);
    assert.equal(updates.NO_ANSWER, 'a window that did not answer');
    calls.length = 0;
    const { ctx, alerts } = exitContext();
    await updates.exitProgram(ctx);
    assert.ok(!calls.includes('exit'), 'Exit waits for it');
    assert.match(alerts[0], /a window that did not answer/);
  } finally {
    stop();
    await new Promise(r => setTimeout(r, 220));
  }
});

test('an update does not close the program over a window that did not answer', async () => {
  calls.length = 0;
  const stop = await others([{ label: 'w2', name: 'Busy.xlsx', dirty: false, late: 200 }]);
  try {
    const alerts: string[] = [];
    await updates.installUpdate({
      dialogs: { alert: async (title: string, text: string) => { alerts.push(`${title}: ${text}`); } } as any,
      toast() {},
      otherUnsaved: () => updates.unsavedElsewhere('main', 40),
      runGuards: async () => true,
    }, '1.1.0');
    assert.ok(!calls.includes('update_download') && !calls.includes('update_start'), 'nothing downloaded or started');
    assert.match(alerts.join('\n'), /did not answer/);
  } finally {
    stop();
    await new Promise(r => setTimeout(r, 220));
  }
});

test('the wait ends as soon as every open window has answered', async () => {
  const stop = await others([{ label: 'w2', name: 'Book2', dirty: true }, { label: 'w3', name: 'Book3', dirty: false }]);
  try {
    const started = Date.now();
    assert.deepEqual(await updates.unsavedElsewhere('main', 2000), ['Book2']);
    assert.ok(Date.now() - started < 1000, 'did not wait the whole time');
  } finally {
    stop();
  }
  windows = ['main'];
  const started = Date.now();
  assert.deepEqual(await updates.unsavedElsewhere('main', 2000), []);
  assert.ok(Date.now() - started < 1000, 'alone, nothing to wait for');
});
