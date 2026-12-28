// The pictures a turn may carry (server/lib/aipicture.php), checked by PHP directly: the Local runner's OpenAI form
// (lr_turn: image_url parts with data: URLs) and Claude's form (ai_turn_messages with
// pictures: image blocks). Taken: PNG and JPEG pictures themselves, up to 1 MB and 2048 pixels a side, two a turn.
// Refused: web addresses of every kind, other types (WebP, GIF, SVG, text), bytes that are not what the type says, bad
// base64, oversize, too many, pictures in a tool's or the AI's turn. The route itself is in test/localrunner.test.ts.
// Skips without PHP. Run: node --test test/aipicture.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp } from './php-bin.ts';
import { tempDir } from './tmp.ts';
import { jpeg64, png64, pngBytes } from './test-pictures.ts';

const root = join(import.meta.dirname, '..');
const skip = !hasPhp && 'no PHP';

/** Runs `call` (lr_turn or ai_turn_messages) on each body; the answer, or the refusal's words. */
function check(call: string, bodies: unknown[]): Array<{ ok?: any; error?: string }> {
  const dir = tempDir('tomlinos-pic-');
  return bodies.map((b, i) => {
    const data = join(dir, `b${i}.json`);
    writeFileSync(data, JSON.stringify(b));
    const file = join(dir, `t${i}.php`);
    writeFileSync(file, `<?php
require ${JSON.stringify(join(root, 'server/lib/http.php'))};
require ${JSON.stringify(join(root, 'server/lib/auth.php'))};
require ${JSON.stringify(join(root, 'server/lib/localrunner.php'))};
require ${JSON.stringify(join(root, 'server/lib/aiturn.php'))};
$body = json_decode(file_get_contents(${JSON.stringify(data)}), true);
echo json_encode(['ok' => ${call}]);`);
    return JSON.parse(execFileSync(PHP, [...extFlags('openssl', 'curl', 'mbstring'), '-d', 'opcache.enable=0', file], { encoding: 'utf8', maxBuffer: 64 << 20 }));
  });
}

const url = (mime: string, b64: string) => `data:${mime};base64,${b64}`;
const PNG = png64(64, 48);
const JPEG = jpeg64(1024, 768);
const lrTurn = (parts: unknown[], before: unknown[] = []) => ({ messages: [...before, { role: 'user', content: parts }] });
const seen = (text = 'The picture view_image sent is below.') => ({ type: 'text', text });
const img = (u: unknown) => ({ type: 'image_url', image_url: { url: u } });

test('Local runner: a PNG and a JPEG themselves go on, rebuilt field by field; only their text parts count as letters', { skip }, () => {
  const [png, jpeg, two] = check('lr_turn($body)[0]', [
    lrTurn([seen(), { ...img(url('image/png', PNG)), extra: 'dropped' }]),
    lrTurn([{ ...img(url('image/jpeg', JPEG)), image_url: { url: url('image/jpeg', JPEG), detail: 'high' } }]),
    { messages: [{ role: 'user', content: 'look' }, { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'view_image', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'call_1', content: 'Here it is.' }, { role: 'user', content: [seen(), img(url('image/png', PNG)), seen(), img(url('image/jpeg', JPEG))] }] },
  ]);
  assert.deepEqual(png.ok.at(-1), { role: 'user', content: [{ type: 'text', text: 'The picture view_image sent is below.' }, { type: 'image_url', image_url: { url: url('image/png', PNG) } }] });
  assert.equal(png.ok[0].role, 'system', 'the system prompt still goes first');
  assert.deepEqual(jpeg.ok.at(-1).content, [{ type: 'image_url', image_url: { url: url('image/jpeg', JPEG) } }], 'detail and other fields dropped');
  assert.deepEqual(two.ok.map((m: any) => m.role), ['system', 'user', 'assistant', 'tool', 'user'], 'two pictures in one turn');
});

test('Local runner: web addresses, other types, wrong bytes, bad base64, oversize and too many are refused', { skip }, () => {
  const big = pngBytes(64, 64, 1_000_100).toString('base64');
  const wide = png64(2049, 1);
  const bad: Array<[string, unknown]> = [
    ['http', img('http://192.168.1.20/cat.png')],
    ['https', img('https://example.com/cat.png')],
    ['file', img('file:///etc/passwd')],
    ['metadata', img('http://169.254.169.254/latest/meta-data/')],
    ['ftp', img('ftp://10.0.0.1/a.png')],
    ['data with a url inside', img(`data:image/png;base64,${PNG}#http://x`)],
    ['no base64 mark', img(`data:image/png,${PNG}`)],
    ['upper-case type', img(url('IMAGE/PNG', PNG))],
    ['webp', img(url('image/webp', PNG))],
    ['gif', img(url('image/gif', PNG))],
    ['svg', img(url('image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64')))],
    ['text', img(url('text/plain', Buffer.from('hello').toString('base64')))],
    ['PNG bytes called JPEG', img(url('image/jpeg', PNG))],
    ['JPEG bytes called PNG', img(url('image/png', JPEG))],
    ['not a picture', img(url('image/png', Buffer.from('\x89PNG\r\n\x1a\nnot really a picture at all').toString('base64')))],
    ['bad base64 letters', img(url('image/png', PNG.slice(0, 20) + '*' + PNG.slice(21)))],
    ['base64 with a space', img(url('image/png', PNG.slice(0, 20) + ' ' + PNG.slice(21)))],
    ['base64 cut short', img(url('image/png', PNG.slice(0, -1)))],
    ['empty', img('data:image/png;base64,')],
    ['over 1 MB', img(url('image/png', big))],
    ['over 2048 pixels', img(url('image/png', wide))],
    ['url not text', img(['data:image/png;base64,' + PNG])],
    ['image_url not an object', { type: 'image_url', image_url: url('image/png', PNG) }],
    ['a picture as Claude writes it', { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }],
    ['an unknown part', { type: 'input_audio', input_audio: { data: 'AAAA', format: 'wav' } }],
    ['empty text', { type: 'text', text: '' }],
  ];
  const got = check('lr_turn($body)[0]', bad.map(([, part]) => lrTurn([seen(), part])));
  for (const [i, [what]] of bad.entries()) assert.ok(got[i].error, `${what}: refused (${JSON.stringify(got[i]).slice(0, 120)})`);
  const pictureWords = /only a PNG or JPEG picture itself .* never a web address/;
  for (const what of ['http', 'https', 'file', 'metadata', 'webp', 'PNG bytes called JPEG', 'bad base64 letters', 'over 1 MB', 'over 2048 pixels']) {
    assert.match(got[bad.findIndex(([w]) => w === what)].error!, pictureWords, what);
  }

  const more = check('lr_turn($body)[0]', [
    lrTurn([img(url('image/png', PNG)), img(url('image/png', PNG)), img(url('image/png', PNG))]),
    lrTurn([img(url('image/png', PNG))], [{ role: 'user', content: [img(url('image/png', PNG))] }, { role: 'assistant', content: 'ok' }, { role: 'user', content: [img(url('image/png', PNG))] }, { role: 'assistant', content: 'ok' }]),
    lrTurn(Array.from({ length: 9 }, () => seen())),
    lrTurn([]),
    { messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'view_image', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'c1', content: [img(url('image/png', PNG))] }] },
    { messages: [{ role: 'system', content: [img(url('image/png', PNG))] }, { role: 'user', content: 'x' }] },
    { messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: [img(url('image/png', PNG))] }, { role: 'user', content: 'y' }] },
  ]);
  assert.match(more[0].error!, /more pictures than one question may carry \(2\)/);
  assert.match(more[1].error!, /more pictures than one question may carry/, 'counted over the whole conversation');
  for (const r of more.slice(2)) assert.match(r.error!, /not in the expected form/, JSON.stringify(r).slice(0, 100));
});

test('Claude form: image blocks only when asked for, checked the same way, counted as tokens for the reserve', { skip }, () => {
  const block = (mime: string, data: string) => ({ type: 'image', source: { type: 'base64', media_type: mime, data } });
  const turn = (content: unknown) => ({ messages: [{ role: 'user', content }] });
  const [on, off, sized] = check('ai_turn_messages($body, true)', [turn([{ type: 'text', text: 'what is this?' }, { ...block('image/png', PNG), cache_control: { type: 'ephemeral' } }])])
    .concat(check('ai_turn_messages($body)', [turn([{ type: 'text', text: 'what is this?' }, block('image/png', PNG)])]))
    .concat(check('ai_turn_messages($body, true)', [turn([block('image/jpeg', JPEG)])]));
  assert.deepEqual(on.ok[0], [{ role: 'user', content: [{ type: 'text', text: 'what is this?' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }] }], 'rebuilt: cache_control dropped');
  assert.equal(on.ok[1], 'what is this?'.length + 2 * Math.ceil((64 * 48) / 750), 'the picture counted as the tokens Claude reads it as');
  assert.match(off.error!, /not in the expected order/, 'not asked for (a plain turn): refused');
  assert.equal(sized.ok[1], 2 * 1049, '1024 × 768 is about 1,049 tokens');

  const bad = check('ai_turn_messages($body, true)', [
    turn([{ type: 'image', source: { type: 'url', url: 'https://example.com/a.png' } }]),
    turn([block('image/webp', PNG)]),
    turn([block('image/png', 'not base64!')]),
    turn([block('image/jpeg', PNG)]),
    turn([block('image/png', PNG), block('image/png', PNG), block('image/png', PNG)]),
    { messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: [block('image/png', PNG)] }, { role: 'user', content: 'y' }] },
  ]);
  for (const r of bad.slice(0, 4)) assert.match(r.error!, /only a PNG or JPEG picture itself/, JSON.stringify(r).slice(0, 100));
  assert.match(bad[4].error!, /more pictures than one question may carry \(2\)/);
  assert.match(bad[5].error!, /not in the expected order/, 'never in the AI\'s turn');
});

test('pictures go to Claude only with a tool run\'s turns; a plain turn, and OpenRouter, take none', () => {
  const claude = readFileSync(join(root, 'server/api/ai.php'), 'utf8');
  assert.match(claude, /ai_turn_messages\(\$body, true, true\);/);
  assert.match(claude, /ai_turn_messages\(\$body\);/, 'a plain turn as before');
  const router = readFileSync(join(root, 'server/api/openrouter.php'), 'utf8');
  assert.match(router, /ai_turn_messages\(\$body\);/);
  assert.match(router, /is_array\(\$m\['content'\] \?\? null\)/, 'a tool run with parts (pictures) is refused');
});
