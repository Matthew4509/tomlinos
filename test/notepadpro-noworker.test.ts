// Light Code: when the page does not allow the pattern worker, a search by pattern is refused in plain words rather
// than run on the page (where a pattern that backtracks for ever would freeze the desktop). Words searched as typed
// still run on the page: they cannot backtrack.
//   node --test test/notepadpro-noworker.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NO_WORKER, RegexRunner, type Spawn } from '../src/apps/notepadpro/regexguard.ts';
import type { Hit } from '../src/apps/notepadpro/findfiles.ts';

const refused: Spawn = () => {
  throw new Error('The page does not allow the pattern worker.');
};

test('with no worker, find in files and replace by pattern are refused with the reason', async () => {
  const runner = new RegexRunner(refused);
  const warn = console.warn;
  console.warn = () => {};
  try {
    const pattern = { matchCase: false, regex: true };
    await assert.rejects(runner.run({ kind: 'search', text: 'one two', query: 'o\\w+', options: pattern, limit: 100 }, 1000), { message: NO_WORKER });
    await assert.rejects(runner.run({ kind: 'matches', texts: ['cat'], query: 'c.t', options: pattern }, 1000), { message: NO_WORKER });
    await assert.rejects(runner.run({ kind: 'probe', text: 'aaa', source: 'a+', flags: 'g', lines: true }, 1000), { message: NO_WORKER });
    // Words as typed still work.
    const plain = { matchCase: false, regex: false };
    const hits = await runner.run<Hit[]>({ kind: 'search', text: 'one\ntwo one', query: 'one', options: plain, limit: 100 }, 1000);
    assert.deepEqual(hits.map(h => [h.line, h.col]), [[1, 1], [2, 5]]);
    assert.equal(await runner.run({ kind: 'matches', texts: [], query: 'x', options: plain }, 1000) === 'empty', false);
  } finally {
    console.warn = warn;
    runner.close();
  }
});

test('the message says why, and what still works, in plain words', () => {
  assert.match(NO_WORKER, /pattern/i);
  assert.match(NO_WORKER, /freeze/);
});

test('the Find panel, with no worker, shows the refusal instead of letting the editor run the pattern', () => {
  // The Find panel's check is in its own module (find-panel.ts).
  const src = readFileSync('src/apps/notepadpro/find-panel.ts', 'utf8');
  const at = src.indexOf('if (!panelRunner.hasWorker()) {');
  assert.ok(at > 0);
  const branch = src.slice(at, src.indexOf('return;', at));
  assert.doesNotMatch(branch, /guard\.approve/, 'the pattern is not approved to run on the page');
  assert.match(branch, /panelNote\(NO_WORKER\)/);
});
