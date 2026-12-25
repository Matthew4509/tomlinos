// W25-P2-4: SubRip with two-digit milliseconds ("00:00:01,50") and a .vtt that is not WebVTT gave a track with no
// lines, and the status bar said nothing. Now the milliseconds (and one-digit hours) are padded, and subtitles the
// browser would read no line of are left off and named in the status bar. W25-P2-5: a subtitle file one byte over the
// cap read "5.0 MB, more than the 5.0 MB the player reads"; now the exact size is given when the two would read the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addSubtitles, srtToVtt, unreadableSubtitles } from '../src/apps/player.ts';
import type { AppHandle } from '../src/shell/types.ts';

test('W25-P2-4: SubRip with two-digit milliseconds or one-digit hours gives times the browser takes', () => {
  assert.match(srtToVtt('1\n00:00:01,50 --> 00:00:02,00\nshort\n'), /\n00:00:01\.500 --> 00:00:02\.000\n/);
  assert.match(srtToVtt('1\n0:00:01,5 --> 0:00:02,250\nshort\n'), /\n00:00:01\.500 --> 00:00:02\.250\n/);
  assert.equal(unreadableSubtitles(srtToVtt('1\n00:00:01,50 --> 00:00:02,00\nshort\n')), null);
});

test('W25-P2-4: subtitles the browser would read no line of are named', () => {
  assert.match(String(unreadableSubtitles('1\n00:00:01.000 --> 00:00:02.000\nno header\n')), /does not start with WEBVTT/);
  assert.match(String(unreadableSubtitles('WEBVTT\n\n00:01.5 --> 00:02.5\nbad times\n')), /no line in it has times/);
  assert.equal(unreadableSubtitles('\uFEFFWEBVTT\n\n00:01.500 --> 00:02.500\nfine\n'), null);
});

function fakeApp(files: Record<string, string | number>): AppHandle {
  return {
    shell: {
      fs: {
        stat: async (path: string) => (path in files ? { kind: 'file', size: typeof files[path] === 'number' ? files[path] : String(files[path]).length } : null),
        readFile: async (path: string) => new TextEncoder().encode(String(files[path])),
      },
    },
  } as unknown as AppHandle;
}
const video = { append: () => { throw new Error('a track was added'); } } as unknown as HTMLVideoElement;

test('W25-P2-4: a film.vtt that is not WebVTT is left off and the status bar says why', async () => {
  const left = await addSubtitles(fakeApp({ '/Videos/film.vtt': '1\n00:00:01.000 --> 00:00:02.000\nno header\n' }), '/Videos/film.webm', video, new AbortController().signal);
  assert.equal(left, 'Subtitles film.vtt not shown: it does not start with WEBVTT, so the browser cannot read it');
});

test('W25-P2-5: a subtitle file one byte over the cap gives its exact size', async () => {
  const left = await addSubtitles(fakeApp({ '/Videos/film.vtt': 5 * 1024 * 1024 + 1 }), '/Videos/film.webm', video, new AbortController().signal);
  assert.equal(left, 'Subtitles film.vtt not shown: it is 5,242,881 bytes, more than the 5.0 MB the player reads');
});
