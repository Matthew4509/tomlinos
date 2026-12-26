// fetchJson (src/net/fetchjson.ts): the one reader of the server's JSON answers, shared by AuthApi and ServiceApi.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { AuthApi, AuthFailure } from '../src/auth/api.ts';
import { ServiceApi } from '../src/net/service.ts';
import { UNREADABLE, UNREACHABLE, answerOf, answerUser } from '../src/net/fetchjson.ts';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function answer(body: string, status = 200, type = 'text/html') {
  const seen: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return new Response(body, { status, headers: { 'Content-Type': type } });
  }) as typeof fetch;
  return seen;
}

test('AuthApi: a 200 web page for status is refused as unreadable, never read as signed out', async () => {
  answer('<!doctype html><html><body>Proxy login</body></html>');
  await assert.rejects(new AuthApi('/api/auth.php').status(), (error: unknown) => {
    assert.ok(error instanceof AuthFailure);
    assert.equal(error.message, UNREADABLE);
    assert.equal(error.status, 200);
    return true;
  });
});

test('AuthApi: a 200 web page for lock is refused (no empty answer for status.user)', async () => {
  answer('<p>Notice: something</p>{"signedIn":true}');
  await assert.rejects(new AuthApi('/api/auth.php').lock(), { message: UNREADABLE });
});

test("AuthApi: the server's JSON is passed through; the request keeps its header, cookie rule and method", async () => {
  const seen = answer('{"signedIn":true,"locked":false}', 200, 'application/json');
  const status = await new AuthApi('/api/auth.php').status();
  assert.deepEqual(status, { signedIn: true, locked: false });
  assert.equal(seen[0].url, '/api/auth.php?op=status');
  assert.equal(seen[0].init.method, 'GET');
  assert.equal(seen[0].init.credentials, 'same-origin');
  assert.equal((seen[0].init.headers as Record<string, string>)['X-Desktop-Store'], '1');
  const seen2 = answer('{}', 200, 'application/json');
  await new AuthApi('/api/auth.php').logout();
  assert.equal(seen2[0].init.method, 'POST');
  assert.equal(seen2[0].init.body, '{}');
});

test("AuthApi: a refusal carries the server's words and its auth mark", async () => {
  answer('{"error":"Sign in again.","auth":"signin"}', 401, 'application/json');
  await assert.rejects(new AuthApi('/api/auth.php').sessions(), (error: unknown) => {
    assert.ok(error instanceof AuthFailure);
    assert.equal(error.message, 'Sign in again.');
    assert.equal(error.signedOut, true);
    return true;
  });
});

test('AuthApi: a refusal that is not JSON gets the general error words', async () => {
  answer('<h1>502 Bad Gateway</h1>', 502);
  await assert.rejects(new AuthApi('/api/auth.php').status(), { message: /answered with an error \(502\)/ });
});

test('AuthApi: an unreachable server is a status-0 refusal', async () => {
  globalThis.fetch = (async () => {
    throw new TypeError('Failed to fetch');
  }) as typeof fetch;
  await assert.rejects(new AuthApi('/api/auth.php').status(), (error: unknown) => error instanceof AuthFailure && error.status === 0 && error.message === UNREACHABLE);
});

test('ServiceApi: the same rules (a 200 web page refused, an empty answer refused, a stop stays a stop)', async () => {
  const api = new ServiceApi('/api/auth.php', 'mail');
  answer('<html>Hello</html>');
  await assert.rejects(api.call('list'), { message: UNREADABLE });
  answer('');
  await assert.rejects(api.call('list'), { message: UNREADABLE });
  answer('[]', 200, 'application/json');
  assert.deepEqual(await api.call('list'), []);
  globalThis.fetch = (async () => {
    throw new DOMException('stopped', 'AbortError');
  }) as typeof fetch;
  await assert.rejects(api.call('list'), { name: 'AbortError' });
});

test("ServiceApi.stream: an answer that is not lines of JSON throws with the server's words", async () => {
  const api = new ServiceApi('/api/auth.php', 'ai');
  answer('{"error":"No model chosen."}', 400, 'application/json');
  await assert.rejects(api.stream('chat', {}, () => {}), { message: 'No model chosen.' });
  answer('{"ok":true}', 200, 'application/json');
  await assert.rejects(api.stream('chat', {}, () => {}), { message: /answered with an error \(200\)/ });
  const lines: unknown[] = [];
  answer('{"a":1}\n{"b":2}\n', 200, 'application/x-ndjson');
  await api.stream('chat', {}, line => lines.push(line));
  assert.deepEqual(lines, [{ a: 1 }, { b: 2 }]);
});

// W20-P0-1, W22-P2-4: the server always writes at least [] (api_json), so a 200 with nothing in it is a proxy, a host
// error page or a cut reply. It is refused for every caller, never read as {} and taken as a done change.
test('W20-P0-1: a 200 with an empty body, or only spaces, is refused as unreadable', async () => {
  await assert.rejects(answerOf(new Response('', { status: 200, headers: { 'Content-Type': 'application/json' } })), (error: unknown) => {
    assert.ok(error instanceof AuthFailure);
    assert.equal(error.message, UNREADABLE);
    assert.equal(error.signedOut, false);
    return true;
  });
  await assert.rejects(answerOf(new Response('  \n', { status: 200 })), { message: UNREADABLE });
});

test('W20-P0-1: an empty status answer is refused, never read as signed out', async () => {
  answer('', 200, 'application/json');
  await assert.rejects(new AuthApi('/api/auth.php').status(), { message: UNREADABLE });
});

test('W20-P0-1: each My account change answered with nothing is refused (recovery key, PIN, two-step, new codes)', async () => {
  const api = new AuthApi('/api/auth.php');
  for (const call of [() => api.recoveryKey('pw', '', 'auth', null), () => api.setPin('pw', '', '1234'), () => api.totpEnable('123456'), () => api.recoveryNew('pw', ''), () => api.changePassword('pw', '', 'next-password', null)]) {
    answer('', 200, 'application/json');
    await assert.rejects(call(), { message: UNREADABLE });
  }
});

test('W20-P0-1: an answer without the person ({"ok":true}) is refused where the person is kept', () => {
  for (const shape of [undefined, null, {}, { id: '' }, { id: 7 }]) assert.throws(() => answerUser(shape as never), { message: UNREADABLE });
  const user = { id: 'u1', name: 'ann' };
  assert.equal(answerUser(user), user);
});
