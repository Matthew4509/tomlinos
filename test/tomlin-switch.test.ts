// The Tomlin link's switch (config.php 'tomlin_link', off by default): while it is off, every door of api/tomlin.php
// answers 503 "switched off", to a signed-in person and to a home PC alike, and keeps nothing. 503, not 401 or 404, so
// neither end drops its keys; the browser's side says it as it is and touches no keys.
// Needs PHP: set PHP_BIN to its path, or have "php" on the PATH.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { HomeLink, HomeSaid, type Door, type KeyStore } from '../src/apps/tomlin/link.ts';
import { hasPhp } from './php-bin.ts';
import { startPhp } from './php-server.ts';
import { tempDir } from './tmp.ts';

const noPhp = !hasPhp && 'no PHP';
let BASE = '';
const data = tempDir('desktop-tomlin-off-');
let php: ChildProcess;
let cookie = '';

const BROWSER_OPS = ['open', 'pairing', 'confirm', 'links', 'remove', 'ask', 'answers'];
const HOME_OPS = ['pair-ask', 'pair-answer', 'poll', 'answer', 'bye'];

before(async () => {
  if (noPhp) return;
  const env: NodeJS.ProcessEnv = { ...process.env, DESKTOP_DATA_DIR: data };
  delete env.DESKTOP_TOMLIN_LINK;
  ({ proc: php, base: BASE } = await startPhp({ wholeEnv: env }));
  const res = await fetch(`${BASE}/api/auth.php?op=setup`, { method: 'POST', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'owner', password: 'tomlin-off-passphrase-1' }) });
  assert.equal(res.status, 200);
  cookie = (res.headers.get('set-cookie') ?? '').split(';')[0];
});

after(() => {
  php?.kill();
  rmSync(data, { recursive: true, force: true });
});

test('switched off (the default): every door answers 503 "switched off", signed in or not, and nothing is kept', { skip: noPhp }, async () => {
  for (const op of [...BROWSER_OPS, ...HOME_OPS]) {
    const browser = BROWSER_OPS.includes(op);
    const res = await fetch(`${BASE}/api/tomlin.php?op=${op}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(browser ? { 'X-Desktop-Store': '1', Cookie: cookie } : {}) },
      body: JSON.stringify({ v: 1, pairId: 'a'.repeat(22), token: 'b'.repeat(43), tokenHash: 'c'.repeat(64) }),
    });
    const json = await res.json().catch(() => null);
    assert.equal(res.status, 503, `${op}: ${res.status} ${JSON.stringify(json)}`);
    assert.equal(json?.off, true, op);
    assert.match(String(json?.error), /switched off/, op);
  }
  assert.ok(!existsSync(join(data, 'tomlin')), 'the door kept nothing while switched off');
});

test('the browser\'s side: a server with the link switched off is said as it is, and the kept keys are not touched', async () => {
  const off: Door = async () => {
    throw Object.assign(new Error('The link to a home PC is switched off on this server.'), { status: 503, data: { error: 'The link to a home PC is switched off on this server.', off: true, next: 3600 } });
  };
  const keys = JSON.stringify({ v: 1, tokenHash: 'd'.repeat(64), toHome: Buffer.alloc(32, 1).toString('base64url'), toWeb: Buffer.alloc(32, 2).toString('base64url'), homeId: 'h', homeName: 'Home PC', made: '' });
  const changed: string[] = [];
  const store: KeyStore = {
    read: async () => keys,
    write: async () => void changed.push('write'),
    remove: async () => void changed.push('remove'),
  };
  const link = new HomeLink(off, store);
  await assert.rejects(link.load(), (e: unknown) => e instanceof HomeSaid && e.code === 'off' && /switched off/.test(e.message) && /tomlin_link/.test(e.message));
  assert.deepEqual(changed, [], 'the keys file was neither written nor removed');
});
