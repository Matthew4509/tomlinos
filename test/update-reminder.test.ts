// The daily update reminder (shell/updatecheck.ts): asked once a day, never once "Don't remind me" is ticked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanReminder, due, today } from '../src/shell/updatecheck.ts';

test('checked once a day: due on a new day, not again the same day, never when turned off', () => {
  assert.equal(due({}, '2026-12-28'), true);
  assert.equal(due({ last: '2026-12-27' }, '2026-12-28'), true);
  assert.equal(due({ last: '2026-12-28' }, '2026-12-28'), false);
  assert.equal(due({ last: '2026-12-27', off: true }, '2026-12-28'), false);
});

test('the kept choice holds only a day and a yes', () => {
  assert.deepEqual(cleanReminder({ last: '2026-12-28', off: true, extra: 1 }), { last: '2026-12-28', off: true });
  assert.deepEqual(cleanReminder({ last: 'tomorrow', off: 'yes' }), {});
  assert.deepEqual(cleanReminder(null), {});
});

test("the day is this computer's own date", () => {
  assert.equal(today(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
});

test('a desktop served from this computer itself does not check by itself (tests never ask GitHub)', async () => {
  const { checksHere } = await import('../src/shell/updatecheck.ts');
  assert.equal(checksHere({ hostname: 'desk.example.com', search: '' }), true);
  for (const host of ['localhost', '127.0.0.1', '[::1]']) assert.equal(checksHere({ hostname: host, search: '' }), false, host);
  assert.equal(checksHere({ hostname: '127.0.0.1', search: '?updatecheck' }), true);
});

// The whole check, with a stand-in for this server's answer (no request leaves the test) and files in memory.
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { dailyUpdateCheck, readReminder } from '../src/shell/updatecheck.ts';

async function run(answer: unknown, files?: FileSystem) {
  const fs = files ?? new FileSystem(new MemoryStore());
  const asked: string[] = [];
  const told: Array<{ title: string; quiet?: boolean; optOut?: { label: string; run: (on: boolean) => void } }> = [];
  const was = { fetch: globalThis.fetch, location: (globalThis as { location?: unknown }).location };
  (globalThis as { location?: unknown }).location = { hostname: 'desk.example.com', search: '', origin: 'https://desk.example.com', href: 'https://desk.example.com/' };
  globalThis.fetch = (async (url: string) => {
    asked.push(String(url));
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  try {
    const shell = {
      fs, account: { api: { base: '/api/auth.php' } },
      notify: (title: string, _t: string, _a: unknown, optOut: never, quiet?: boolean) => told.push({ title, optOut, quiet }),
      openApp: async () => undefined, report: async () => undefined,
    };
    await dailyUpdateCheck(shell as never, new AbortController().signal);
  } finally {
    globalThis.fetch = was.fetch;
    (globalThis as { location?: unknown }).location = was.location;
  }
  return { fs, asked, told };
}

test('the owner is told quietly of a newer version, once a day; "Don\'t remind me" stops it', async () => {
  const newer = { owner: true, newer: true, current: '0.3.1', latest: { version: '0.3.2' } };
  const first = await run(newer);
  assert.equal(first.asked.length, 1);
  assert.match(first.asked[0], /update\.php\?op=check/);
  assert.deepEqual(first.told.map(t => [t.title, t.quiet]), [['TOMLIN OS 0.3.2 is out', true]]);
  assert.equal(first.told[0].optOut?.label, "Don't remind me");
  const again = await run(newer, first.fs);
  assert.equal(again.asked.length, 0, 'not asked twice the same day');
  first.told[0].optOut!.run(true);
  await new Promise(r => setTimeout(r, 50));
  assert.equal((await readReminder(first.fs)).off, true);
});

test('nobody but the owner is told, and nothing is said when up to date', async () => {
  assert.equal((await run({ owner: false, newer: true, current: '0.3.1', latest: { version: '0.3.2' } })).told.length, 0);
  assert.equal((await run({ owner: true, newer: false, current: '0.3.2', latest: { version: '0.3.2' } })).told.length, 0);
});
