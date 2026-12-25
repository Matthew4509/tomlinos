// W25-P1-1, W25-P1-2, W25-P1-3: a playlist left lines out without a word (web addresses, Windows paths, paths above
// the top, files that are not music or video), cut itself at 2,000 files without a word, and read a file whose lines
// end in a lone CR (old Mac programs) as one comment line. Now what is left out is counted and said, and every kind of
// line end is read. The browser steps are "W25-P1-1" and "W25-P2-8" in test/browser-walk-round3.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leftOutWords, playlistLines, playlistPaths, readPlaylist } from '../src/apps/player.ts';

test('W25-P1-1: the lines a playlist leaves out are counted by why, and said', () => {
  const text = ['one.wav', 'C:\\Music\\one.wav', 'file:///C:/Music/one.wav', 'http://example.invalid/a.mp3', '../../one.wav', 'notes.txt', 'other.m3u'].join('\n');
  const lines = playlistLines(text, '/Music');
  assert.deepEqual(lines.paths, ['/Music/one.wav', '/Music/notes.txt', '/Music/other.m3u']);
  assert.deepEqual([lines.windows, lines.web, lines.climbing, lines.more], [1, 2, 1, 0]);
  assert.equal(leftOutWords('mixed.m3u', lines, 2),
    '6 lines of mixed.m3u were left out: 1 is a Windows path (such as C:\\Music\\song.mp3), 2 are web addresses, 1 points above the top of your files and 2 name files that are not music or video. The Player plays only music and video in your files.');
  assert.equal(leftOutWords('fine.m3u', playlistLines('a.wav\n#EXTINF:1,A\nb.wav\n', '/Music'), 0), null);
});

test('W25-P1-1: a playlist of only Windows paths says so, not that it names no music', () => {
  const lines = playlistLines('C:\\Music\\a.mp3\r\nD:\\b.mp3\r\n', '/Music');
  assert.deepEqual(lines.paths, []);
  assert.match(String(leftOutWords('wmp.m3u', lines, 0)), /^2 lines of wmp\.m3u were left out: 2 are Windows paths/);
});

test('W25-P1-2: a playlist over 2,000 files says only the first 2,000 are played', () => {
  const text = Array.from({ length: 2010 }, (_, i) => `n${i}.wav`).join('\n');
  const lines = playlistLines(text, '/Music');
  assert.equal(lines.paths.length, 2000);
  assert.equal(lines.more, 10);
  assert.equal(leftOutWords('big.m3u', lines, 0), 'Only the first 2,000 of the 2,010 files it names are played.');
  assert.equal(playlistPaths(text, '/Music').length, 2000);
});

test('W25-P1-3: lines ending in a lone CR, CR LF or LF are each their own item', () => {
  assert.deepEqual(playlistPaths('#EXTM3U\rone.wav\rtwo.wav\r', '/Music'), ['/Music/one.wav', '/Music/two.wav']);
  assert.deepEqual(playlistPaths('#EXTM3U\r\none.wav\r\ntwo.wav', '/Music'), ['/Music/one.wav', '/Music/two.wav']);
  assert.deepEqual(playlistPaths('one.wav\r\rtwo.wav\n\nthree.wav', '/Music'), ['/Music/one.wav', '/Music/two.wav', '/Music/three.wav']);
});

test('W25-P1-1: readPlaylist gives the counts with the paths', async () => {
  const fs = { stat: async () => ({ kind: 'file', size: 20 }), readFile: async () => new TextEncoder().encode('a.mp3\nhttp://x.invalid/b.mp3\n') };
  const found = await readPlaylist(fs as never, '/Music/two.m3u');
  assert.ok(typeof found !== 'string');
  assert.deepEqual(found.paths, ['/Music/a.mp3']);
  assert.equal(found.web, 1);
});
