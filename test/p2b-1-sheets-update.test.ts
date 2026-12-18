// Windows Sheets updates and saves, with the program's side stood in by a fake:
// - an update downloads first, then every window is asked again right before the program closes, so edits made
//   during the download are never lost; a window with the same title as this one is still asked (by window label);
// - the install asks for the version the person was shown, so a newer one published meanwhile is not installed;
// - "must be new" is handed to the program, which claims the name itself instead of looking first.
// Run: node --test test/p2b-1-sheets-update.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';

type Handler = (e: { payload: any }) => void;
const listeners = new Map<string, Set<Handler>>();
const calls: { cmd: string; args?: Record<string, unknown> }[] = [];
let onDownload: () => void = () => {};
let writeAnswer: (() => unknown) | null = null;

(globalThis as any).__TAURI__ = {
  tauri: {
    async invoke(cmd: string, args?: Record<string, unknown>) {
      calls.push({ cmd, args });
      if (cmd === 'update_download') onDownload();
      if (cmd === 'write_file' && writeAnswer) return writeAnswer();
      if (cmd === 'write_file') return { name: 'x.xlsx', kind: 'file', size: 1, modified: 1, id: '1:1' };
      return null;
    },
  },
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
  process: { async relaunch() { calls.push({ cmd: 'relaunch' }); } },
  app: { async getVersion() { return '1.0.0'; } },
};

const updates = await import('../sheets/host/updates.ts');
const { NativeFiles } = await import('../sheets/host/files.ts');

function context(answers: { before: string[]; after: string[] }, guards = true) {
  const alerts: string[] = [];
  let downloaded = false;
  onDownload = () => { downloaded = true; };
  return {
    alerts,
    ctx: {
      dialogs: { alert: async (title: string, text: string) => { alerts.push(`${title}: ${text}`); } } as any,
      toast() {},
      otherUnsaved: async () => (downloaded ? answers.after : answers.before),
      runGuards: async () => guards,
    },
  };
}

test('an edit made in another window during the download stops the program closing', async () => {
  calls.length = 0;
  const { ctx, alerts } = context({ before: [], after: ['Book2'] });
  await updates.installUpdate(ctx, '1.1.0');
  assert.ok(calls.some(c => c.cmd === 'update_download'), 'downloads first');
  assert.ok(!calls.some(c => c.cmd === 'update_start' || c.cmd === 'update_install'), 'did not close the program');
  assert.match(alerts.join('\n'), /Book2/);
});

test('this window\'s own "save changes?" is asked after the download; cancelling it keeps the program open', async () => {
  calls.length = 0;
  const { ctx } = context({ before: [], after: [] }, false);
  await updates.installUpdate(ctx, '1.1.0');
  assert.ok(calls.some(c => c.cmd === 'update_download'));
  assert.ok(!calls.some(c => c.cmd === 'update_start'));
});

test('with nothing unsaved, the version that was shown is downloaded and then started', async () => {
  calls.length = 0;
  const { ctx } = context({ before: [], after: [] });
  await updates.installUpdate(ctx, '1.1.0');
  const download = calls.find(c => c.cmd === 'update_download');
  assert.deepEqual(download?.args, { version: '1.1.0' });
  assert.ok(calls.some(c => c.cmd === 'update_start'));
});

test('another window with the same title as this one is still counted (by window label)', async () => {
  // This window ("main") and another ("w2") both show "Book1"; only the other has changes.
  const stop = await (globalThis as any).__TAURI__.event.listen('sheets-who-is-dirty', (e: { payload: { nonce: string } }) => {
    void (globalThis as any).__TAURI__.event.emit('sheets-dirty', { nonce: e.payload.nonce, name: 'Book1', label: 'w2' });
    void (globalThis as any).__TAURI__.event.emit('sheets-dirty', { nonce: e.payload.nonce, name: 'Book1', label: 'main' });
  });
  try {
    assert.deepEqual(await updates.unsavedElsewhere('main', 10), ['Book1']);
  } finally {
    stop();
  }
});

test('"must be new" is handed to the program instead of looked up first', async () => {
  calls.length = 0;
  await new NativeFiles().writeFile('/D:/Work/x.xlsx', new Uint8Array([1]), { mustBeNew: true });
  assert.ok(!calls.some(c => c.cmd === 'stat'), 'no separate look first');
  assert.equal(calls.find(c => c.cmd === 'write_file')?.args?.mustBeNew, true);
});

test('a file deleted or moved since it was opened comes back as FileGone, for the page to ask first', async () => {
  const { FileGone } = await import('../src/fs/fs.ts');
  writeAnswer = () => { throw 'GONE:'; };
  try {
    const err = await new NativeFiles().writeFile('/D:/Work/x.xlsx', new Uint8Array([1]), { replacing: '1:1' }).then(() => null, e => e);
    assert.ok(err instanceof FileGone, String(err));
  } finally {
    writeAnswer = null;
  }
});
