// W20-P0-1: a change in My account whose answer does not carry the person ({"ok":true} from a stand-in in front of the
// server) is not taken as done. The page keeps its person through answerUser (src/main.ts), so a new recovery key is
// never handed back to be shown as "kept" when the server may not have stored it.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { AuthApi, type PublicUser } from '../src/auth/api.ts';
import { FilesVault } from '../src/auth/files.ts';
import { answerUser, UNREADABLE } from '../src/net/fetchjson.ts';
import { EncryptedStore } from '../src/store/encrypted-store.ts';
import { ServerStore } from '../src/store/server-store.ts';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function answering(body: string) {
  globalThis.fetch = (async () => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
}

const me = { id: 'u1', name: 'ann', display: 'Ann' } as PublicUser;

function vault() {
  let user = me;
  const files = new FilesVault(new AuthApi('/api/auth.php'), new EncryptedStore(new ServerStore('/api/store.php')), () => user, next => (user = answerUser(next)));
  return { files, user: () => user };
}

test('W20-P0-1: a new recovery key answered {"ok":true} is refused, and no key comes back to be shown', async () => {
  const v = vault();
  answering('{"ok":true}');
  await assert.rejects(v.files.makeRecoveryKey('password', ''), { message: UNREADABLE });
  assert.equal(v.user(), me);
});

test('W20-P0-1: a new recovery key answered with nothing is refused', async () => {
  const v = vault();
  answering('');
  await assert.rejects(v.files.makeRecoveryKey('password', ''), { message: UNREADABLE });
});

test('W20-P0-1: a real answer with the person is kept', async () => {
  const v = vault();
  answering(JSON.stringify({ ok: true, user: { ...me, recoveryKey: true } }));
  const key = await v.files.makeRecoveryKey('password', '');
  assert.ok(key.length > 20);
  assert.equal((v.user() as PublicUser & { recoveryKey: boolean }).recoveryKey, true);
});
