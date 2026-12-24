// Player, L9 (MED4-P1-3): a playlist stopped at a damaged or missing item ("cannot play, 1 of 2", no Next, no Skip),
// because it moved on only when an item ended. Now an item that cannot be played is skipped, the person is told which
// and why, and the next one plays. The real-browser check is the playlist step of browser-audit4-l9-media.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runPlaylist } from '../src/apps/player.ts';

type Done = { ended: () => void; failed: (why: string) => void };

test('L9 MED4-P1-3: a damaged item is skipped, said so, and the next one plays', () => {
  const played: number[] = [];
  const dones: Done[] = [];
  const skipped: Array<[number, string, boolean]> = [];
  runPlaylist(3, (i, done) => { played.push(i); dones.push(done); }, (i, why, last) => skipped.push([i, why, last]));
  assert.deepEqual(played, [0]);
  dones[0].failed('The browser cannot play this file.');
  assert.deepEqual(skipped, [[0, 'The browser cannot play this file.', false]]);
  assert.deepEqual(played, [0, 1], 'the next item plays');
  dones[1].ended();
  assert.deepEqual(played, [0, 1, 2]);
  dones[2].failed('That file is not there any more.');
  assert.deepEqual(skipped[1], [2, 'That file is not there any more.', true], 'the last one is marked as the last');
  assert.deepEqual(played, [0, 1, 2], 'nothing plays past the end');
});

test('L9 MED4-P1-3: a late word from an item no longer playing changes nothing', () => {
  const played: number[] = [];
  const dones: Done[] = [];
  const skipped: number[] = [];
  runPlaylist(3, (i, done) => { played.push(i); dones.push(done); }, i => skipped.push(i));
  dones[0].ended();
  dones[0].failed('late error after it ended');
  dones[0].ended();
  assert.deepEqual(played, [0, 1], 'one step on, not three');
  assert.deepEqual(skipped, []);
});

test('L9 MED4-P1-3: the Player passes the skip to the playlist on every way an item can fail', () => {
  const src = readFileSync(new URL('../src/apps/player.ts', import.meta.url), 'utf8');
  assert.match(src, /onFailed: done\.failed/);
  // The media error (a damaged file) and the plain-words messages (not there, too big, cannot be opened).
  assert.match(src, /addEventListener\('error', \(\) => \{[\s\S]{0,300}list\.onFailed\(why\)/);
  assert.match(src, /const message = \(text: string\) => \{\s*shown\(text\);\s*if \(list && !signal\.aborted\) list\.onFailed\(text\);/);
});
