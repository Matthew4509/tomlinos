// W25-P0-1: a small subtitle file whose lines all show at the same moment froze the whole desktop (3,000 lines at once:
// 8 to 10 s; 15,000: minutes), because the Player switched it on by itself with only a size check. Now the lines that
// would show at once are counted, and over MAX_CUES_AT_ONCE the track is left off and the status bar says why. The
// browser step is "W25-P0-1" in test/browser-walk-round3.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addSubtitles, cuesAtOnce, MAX_CUES_AT_ONCE } from '../src/apps/player.ts';
import type { AppHandle } from '../src/shell/types.ts';

const t = (s: number) => new Date(s * 1000).toISOString().slice(11, 23);
const crowd = (n: number) => ['WEBVTT', '', ...Array.from({ length: n }, (_, i) => `${t(0)} --> ${t(2)}\nline ${i}\n`)].join('\n');

test('W25-P0-1: the lines shown at the same moment are counted, not the lines in the file', () => {
  assert.equal(cuesAtOnce(crowd(3000)), 3000);
  // 60,000 lines one after another: one at a time.
  const apart = ['WEBVTT', '', ...Array.from({ length: 60000 }, (_, i) => `${t(i)} --> ${t(i + 1)}\nline ${i}\n`)].join('\n');
  assert.equal(cuesAtOnce(apart), 1);
  // SubRip times (commas), short forms (minutes and seconds) and overlaps.
  assert.equal(cuesAtOnce('1\n00:00:01,000 --> 00:00:04,000\na\n\n2\n00:00:02,000 --> 00:00:03,000\nb\n\n3\n00:00:04,000 --> 00:00:05,000\nc\n'), 2);
  assert.equal(cuesAtOnce('WEBVTT\n\n00:01.000 --> 00:03.000\na\n\n00:02.000 --> 00:04.000\nb\n'), 2);
});

test('W25-P0-1: a film.vtt with more lines at once than the cap is left off, and the status bar is told why', async () => {
  const text = crowd(MAX_CUES_AT_ONCE + 1);
  let tracks = 0;
  const app = {
    shell: {
      fs: {
        stat: async (path: string) => (path.endsWith('.vtt') ? { kind: 'file', size: text.length } : null),
        readFile: async () => new TextEncoder().encode(text),
      },
    },
  } as unknown as AppHandle;
  const video = { append: () => tracks++ } as unknown as HTMLVideoElement;
  const left = await addSubtitles(app, '/Videos/film.webm', video, new AbortController().signal);
  assert.equal(tracks, 0, 'no track is added');
  assert.match(String(left), /film\.vtt not shown: 301 lines show at the same moment, more than the 300/);
});
