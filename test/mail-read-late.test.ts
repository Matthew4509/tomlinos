// Mail: a slow message that fails after the person has moved on (another message, or another folder, where the same
// number is another message) leaves the reader alone, as a late success already does.
//   node --test test/mail-read-late.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync('src/apps/mail.ts', 'utf8');
const body = src.slice(src.indexOf('async function readMessage('), src.indexOf('// ---- Actions ----'));

test('readMessage: the success path and the failure path both check that this is still the message being read', () => {
  assert.ok(body.length > 0 && body.length < 4000, 'readMessage found');
  const tryAt = body.indexOf('const res = await client.message(');
  const catchAt = body.indexOf('} catch (error) {');
  assert.ok(tryAt > 0 && catchAt > tryAt);
  const afterLoad = body.slice(tryAt, body.indexOf('\n', body.indexOf('\n', tryAt) + 1));
  assert.match(afterLoad, /if \(moved\(\)\) return;/, 'a late success is dropped');
  const inCatch = body.slice(catchAt, body.indexOf('reader.replaceChildren', catchAt));
  assert.match(inCatch, /if \(moved\(\)\)/, 'a late failure does not replace the reader');
});

test('readMessage: "moved on" means a newer open, another message chosen, or another folder', () => {
  assert.match(body, /const mine = \+\+reading;/);
  assert.match(body, /const moved = \(\) => mine !== reading \|\| selected !== uid \|\| folder\?\.raw !== f;/);
});
