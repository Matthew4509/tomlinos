// The browser's crypto for the link to a home PC (src/apps/tomlin/crypto.ts) must make the very bytes the home PC
// makes. Checked three ways: against fixed answers worked out once; against a second making of the spec with Node's own
// crypto (test/tomlin-home.ts); and, when TOMLIN's source is beside this project, against its own file
// (../Tomlin/src/remotelink.ts, or the folder named in TOMLIN_SRC).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  CODE_CHARS, LinkRefused, b64url, cleanCode, cleanName, codeKeys, joinCodes, linkKeys, newCode, openAnswerPart, openBox, requestIdOf, sealBox, sealRequest, shownCode, unb64url, webAsk, webFinish,
} from '../src/apps/tomlin/crypto.ts';
import { specAnswer, specAskMac, specCodeKeys, specJoin, specLinkKeys, specOpen, specSeal, u } from './tomlin-home.ts';

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
// The web code (this desktop's) and the home code (TOMLIN's), and the two joined: web first, then home.
const WEB = 'ABCDEFGHJKMNPQRS';
const HOME = 'TUVWXYZ234567892';
const CODE = joinCodes(WEB, HOME);

test('the code: 16 characters from the 31 allowed, shown in fours, cleaned as typed', () => {
  assert.equal(CODE_CHARS.length, 31);
  for (let i = 0; i < 50; i++) {
    const code = newCode();
    assert.match(code, /^[2-9A-HJKMNP-Z]{16}$/);
    assert.equal(cleanCode(shownCode(code)), code);
  }
  assert.equal(shownCode(WEB), 'ABCD-EFGH-JKMN-PQRS');
  assert.equal(cleanCode(' abcd efgh-jkmn_pqrs '), WEB);
  // The joined code: the web code, then the home code, 32 characters with nothing between.
  assert.equal(CODE, 'ABCDEFGHJKMNPQRSTUVWXYZ234567892');
  assert.equal(joinCodes(cleanCode('abcd-efgh-jkmn-pqrs')!, cleanCode('tuvw xyz2 3456 7892')!), CODE);
  assert.equal(specJoin('abcd-efgh-jkmn-pqrs', 'tuvw xyz2 3456 7892'), CODE);
  assert.notEqual(joinCodes(HOME, WEB), CODE, 'the order matters');
  assert.equal(cleanCode('ABCD-EFGH-JKMN-PQR'), null);
});

test('base64 with - and _: round trip, and nothing for text that is not it', () => {
  const bytes = new Uint8Array([251, 255, 254, 0, 1, 2, 3]);
  assert.equal(b64url(bytes), u(bytes));
  assert.deepEqual([...unb64url(b64url(bytes))], [...bytes]);
  assert.equal(unb64url('a+b/').length, 0);
  assert.equal(unb64url(42).length, 0);
});

test('root, pairId and macKey from two fixed codes are the fixed answers, and the same as Node\'s own crypto makes', async () => {
  const c = await codeKeys(CODE);
  assert.equal(c.pairId, 'MTV1JYqadVC9bs32KJ8vCz');
  assert.equal(hex(c.root), 'dd036d2ab99172a849b70406fe0b89994f0b8ffe4584a15759abbb8a96fefe4b');
  assert.equal(hex(c.macKey), 'f2f172e9e1ed7e25ffa880b96ece6c80f42352092227f2e2266abf7f26f75ecf');
  // Either code alone, or the two the other way round, makes something else: both are needed, in their places.
  for (const other of [WEB, HOME, joinCodes(HOME, WEB)]) assert.notEqual((await codeKeys(other)).pairId, c.pairId);
  const s = specCodeKeys(CODE);
  assert.equal(c.pairId, s.pairId);
  assert.equal(hex(c.root), hex(s.root));
  assert.equal(hex(c.macKey), hex(s.macKey));
});

test('the lasting keys from fixed key pairs are the same at both ends, and the same as Node\'s own crypto makes', async () => {
  // Two fixed private halves; the public halves follow from them.
  const webPriv = Buffer.from('11'.repeat(31) + '22', 'hex');
  const homePriv = Buffer.from('33'.repeat(31) + '44', 'hex');
  const pubOf = (priv: Buffer) => {
    const e = createECDH('prime256v1');
    e.setPrivateKey(priv);
    return e.getPublicKey();
  };
  const jwkOf = (priv: Buffer): JsonWebKey => {
    const pub = pubOf(priv);
    return { kty: 'EC', crv: 'P-256', d: u(priv), x: u(pub.subarray(1, 33)), y: u(pub.subarray(33, 65)), ext: true };
  };
  const webPub = u(pubOf(webPriv));
  const homePub = u(pubOf(homePriv));
  assert.equal(webPub.length, 87);
  const root = (await codeKeys(CODE)).root;
  const asWeb = await linkKeys(await crypto.subtle.importKey('jwk', jwkOf(webPriv), { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']), homePub, root, webPub, homePub);
  const asHome = await linkKeys(await crypto.subtle.importKey('jwk', jwkOf(homePriv), { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']), webPub, root, webPub, homePub);
  const spec = specLinkKeys(homePriv, webPub, root, webPub, homePub);
  for (const k of [asWeb, asHome]) {
    assert.equal(hex(k.toHome), hex(spec.toHome));
    assert.equal(hex(k.toWeb), hex(spec.toWeb));
    assert.equal(k.token, spec.token);
    assert.equal(k.tokenHash, spec.tokenHash);
  }
  assert.equal(asWeb.token.length, 43);
  assert.match(asWeb.tokenHash, /^[0-9a-f]{64}$/);
  assert.notEqual(hex(asWeb.toHome), hex(asWeb.toWeb));
  // Fixed inputs, fixed answers: a change to any step (the salt, the info words, the order of the keys) shows here.
  assert.equal(hex(asWeb.toHome), hex(specLinkKeys(webPriv, homePub, root, webPub, homePub).toHome));
});

test('the ask proves the code, and the home PC\'s answer is checked: mac, shape and pass', async () => {
  const c = await codeKeys(CODE);
  const s = specCodeKeys(CODE);
  const { ask, priv } = await webAsk(c, 'Sam | at\texample.com');
  assert.equal(ask.name, 'Sam at example.com', 'a bar or a control character never reaches the signed words');
  assert.equal(ask.pub.length, 87);
  assert.equal(unb64url(ask.pub)[0], 4);
  assert.equal(unb64url(ask.nonce).length, 16);
  assert.equal(ask.mac, specAskMac(s, ask));
  // The home PC answers; the browser works out the same keys.
  const made = specAnswer(s, ask, { id: 'home-id-0001', name: 'Workshop PC' })!;
  const done = await webFinish(c, ask, priv, made.answer);
  assert.equal(done.name, 'Workshop PC');
  assert.equal(done.id, 'home-id-0001');
  assert.equal(hex(done.keys.toHome), hex(made.keys.toHome));
  assert.equal(hex(done.keys.toWeb), hex(made.keys.toWeb));
  assert.equal(done.keys.tokenHash, made.keys.tokenHash);
  // A home PC holding another code, an answer changed on the way, a pass that is not this link's, a wrong shape.
  assert.equal(specAnswer(specCodeKeys(joinCodes('ABCDEFGHJKMNPQRT', HOME)), ask, { id: 'home-id-0001', name: 'X' }), null);
  assert.equal(specAnswer(specCodeKeys(joinCodes(WEB, 'TUVWXYZ234567893')), ask, { id: 'home-id-0001', name: 'X' }), null);
  await assert.rejects(webFinish(c, ask, priv, { ...made.answer, name: 'Other PC' }), LinkRefused);
  await assert.rejects(webFinish(c, ask, priv, { ...made.answer, mac: 'A'.repeat(43) }), LinkRefused);
  await assert.rejects(webFinish(c, ask, priv, { ...made.answer, tokenHash: 'zz' }), LinkRefused);
  await assert.rejects(webFinish(c, ask, priv, null), LinkRefused);
  await assert.rejects(webFinish(await codeKeys(joinCodes(WEB, 'TUVWXYZ234567893')), ask, priv, made.answer), LinkRefused);
  assert.equal(cleanName('  a   b  '), 'a b');
  assert.equal(cleanName('x'.repeat(80)).length, 60);
});

test('a box sealed at one end opens at the other, and only where it belongs', async () => {
  const key = new Uint8Array(32).fill(7);
  const mine = await sealBox(key, 'héllo 👋', 'request');
  assert.equal(specOpen(key, mine, 'request'), 'héllo 👋');
  assert.equal(await openBox(key, specSeal(key, 'héllo 👋', 'answer|abc|0'), 'answer|abc|0'), 'héllo 👋');
  // nonce 12 + text + check 16
  assert.equal(unb64url(await sealBox(key, 'abc', 'request')).length, 12 + 3 + 16);
  assert.notEqual(await sealBox(key, 'abc', 'request'), await sealBox(key, 'abc', 'request'), 'a fresh nonce each time');
  assert.equal(await openBox(key, mine, 'answer|abc|0'), null, 'other extra words');
  assert.equal(await openBox(new Uint8Array(32).fill(8), mine, 'request'), null, 'another key');
  const bytes = unb64url(mine);
  bytes[14] ^= 1;
  assert.equal(await openBox(key, b64url(bytes), 'request'), null, 'changed on the way');
  assert.equal(await openBox(key, 'short', 'request'), null);

  const toHome = new Uint8Array(32).fill(1);
  const toWeb = new Uint8Array(32).fill(2);
  const q = await sealRequest({ toHome }, 'chat', { messages: [] }, 1764374400000);
  assert.equal(q.id, q.box.slice(0, 16));
  assert.equal(requestIdOf(q.box), q.id);
  assert.deepEqual(JSON.parse(specOpen(toHome, q.box, 'request')!), { door: 'chat', at: 1764374400000, body: { messages: [] } });
  const part = specSeal(toWeb, JSON.stringify({ event: 'text', data: { text: 'hi' } }), `answer|${q.id}|3`);
  assert.deepEqual(await openAnswerPart({ toWeb }, q.id, 3, part), { event: 'text', data: { text: 'hi' } });
  assert.equal(await openAnswerPart({ toWeb }, q.id, 4, part), null, 'a part opens only in its own place');
  assert.equal(await openAnswerPart({ toWeb }, 'x'.repeat(16), 3, part), null, 'and only for its own request');
  assert.equal(await openAnswerPart({ toWeb: toHome }, q.id, 3, part), null);
});

// ---- Against TOMLIN's own file, when it is beside this project ----
const refDir = process.env.TOMLIN_SRC ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'Tomlin', 'src');
const refFile = join(refDir, 'remotelink.ts');
const noRef = !existsSync(refFile) && 'TOMLIN\'s source is not beside this project';

test('against TOMLIN\'s own remotelink.ts: two codes joined give the same pairId, mac and keys, and each end opens the other\'s boxes', { skip: noRef }, async () => {
  const rl = await import(pathToFileURL(refFile).href);
  // Each end joins the two codes with its own code: this desktop's first, then the home PC's.
  assert.equal(rl.joinRemoteCodes(rl.cleanRemoteCode('abcd-efgh-jkmn-pqrs'), rl.cleanRemoteCode('tuvw xyz2 3456 7892')), CODE);
  const mine = await codeKeys(joinCodes(cleanCode('abcd-efgh-jkmn-pqrs')!, cleanCode('tuvw xyz2 3456 7892')!));
  const theirs = await rl.codeKeys(rl.joinRemoteCodes(WEB, HOME));
  assert.equal(mine.pairId, theirs.pairId);
  assert.equal(hex(mine.root), hex(theirs.root));
  assert.equal(hex(mine.macKey), hex(theirs.macKey));
  assert.equal(rl.REMOTE_CODE_CHARS, CODE_CHARS);
  assert.equal(rl.cleanRemoteCode(shownCode(newCode()))?.length, 16);

  // This project's browser asks; TOMLIN answers; this project finishes. The mac each way is the other's to check.
  const { ask, priv } = await webAsk(mine, 'Sam at example.com');
  assert.deepEqual(rl.readAsk(ask), ask, 'TOMLIN reads the ask as the right shape');
  const made = await rl.homeAnswer(theirs, ask, { id: 'home-id-0001', name: 'Workshop PC' });
  assert.ok(made, 'TOMLIN takes this project\'s ask as proof of the code');
  const done = await webFinish(mine, ask, priv, made.answer);
  assert.equal(hex(done.keys.toHome), hex(made.keys.toHome));
  assert.equal(hex(done.keys.toWeb), hex(made.keys.toWeb));
  assert.equal(done.keys.token, made.keys.token);
  assert.equal(done.keys.tokenHash, made.keys.tokenHash);

  // TOMLIN's own browser half and this project's give the same keys from the same ask, answer and private half.
  const theirAsk = await rl.webAsk(theirs, 'Sam at example.com');
  const theirMade = await rl.homeAnswer(theirs, theirAsk.ask, { id: 'home-id-0001', name: 'Workshop PC' });
  const a = await rl.webFinish(theirs, theirAsk.ask, theirAsk.priv, theirMade.answer);
  const b = await webFinish(mine, theirAsk.ask, theirAsk.priv, theirMade.answer);
  assert.equal(hex(a.keys.toHome), hex(b.keys.toHome));
  assert.equal(hex(a.keys.toWeb), hex(b.keys.toWeb));
  assert.equal(a.keys.tokenHash, b.keys.tokenHash);
  // An ask made with another home code is no proof to TOMLIN.
  assert.equal(await rl.homeAnswer(await rl.codeKeys(rl.joinRemoteCodes(WEB, 'TUVWXYZ234567893')), ask, { id: 'home-id-0001', name: 'Workshop PC' }), null);

  // A request sealed here opens there; an answer part sealed there opens here; and the other way round.
  const q = await sealRequest(done.keys, 'status', { session: 's' });
  const opened = await rl.openRequest(made.keys, q, new rl.SeenRequests());
  assert.deepEqual({ id: opened.id, door: opened.door, body: opened.body }, { id: q.id, door: 'status', body: { session: 's' } });
  const part = await rl.sealAnswerPart(made.keys, q.id, 2, 'text', { text: 'héllo' });
  assert.deepEqual(await openAnswerPart(done.keys, q.id, 2, part), { event: 'text', data: { text: 'héllo' } });
  assert.equal(await openAnswerPart(done.keys, q.id, 1, part), null);
  const theirQ = await rl.sealRequest(made.keys, 'hello', {});
  assert.equal(JSON.parse((await openBox(done.keys.toHome, theirQ.box, 'request'))!).door, 'hello');
  assert.deepEqual(await rl.openAnswerPart(made.keys, 'abcdefghijklmnop', 0, await sealBox(done.keys.toWeb, JSON.stringify({ event: 'end', data: {} }), 'answer|abcdefghijklmnop|0')), { event: 'end', data: {} });
});

test('a name never keeps half a letter: cut at 60 through an emoji, or a lone half typed in, PHP\'s JSON would refuse it', async () => {
  const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
  const cut = cleanName('x'.repeat(59) + '\u{1F600}');
  assert.equal(cut, 'x'.repeat(59));
  assert.equal(cleanName('a\ud83db c\ude00d'), 'a b c d');
  assert.equal(cleanName('Robin \u{1F600} at host'), 'Robin \u{1F600} at host');
  // The ask sent to the server: its JSON has no lone half, so PHP's json_decode takes it.
  const { ask } = await webAsk(await codeKeys(CODE), 'x'.repeat(59) + '\u{1F600} at 127.0.0.1');
  assert.ok(!lone.test(ask.name), JSON.stringify(ask.name));
  assert.ok(!/\\ud[89ab]/i.test(JSON.stringify(ask)));
});
