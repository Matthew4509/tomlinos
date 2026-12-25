// W25-P2-3: a .m3u or .srt saved in the Windows code page (as older Windows programs save them) was read as UTF-8, so
// "café.wav" in such a playlist was "not there" and a subtitle read "na?ve". Now bytes that are not UTF-8 are read as
// Windows-1252; a .m3u8 stays UTF-8, as its name says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listText, readPlaylist } from '../src/apps/player.ts';

const latin1 = (s: string) => Uint8Array.from([...s].map(c => c.charCodeAt(0)));

test('W25-P2-3: a playlist in the Windows code page names its files with their accents', async () => {
  const fs = { stat: async () => ({ kind: 'file', size: 20 }), readFile: async () => latin1('caf\xe9.wav\r\nna\xefve.wav\r\n') };
  const found = await readPlaylist(fs as never, '/Music/old.m3u');
  assert.ok(typeof found !== 'string');
  assert.deepEqual(found.paths, ['/Music/café.wav', '/Music/naïve.wav']);
});

test('W25-P2-3: subtitles in the Windows code page keep their accents; UTF-8 (with or without its mark) is read as UTF-8', () => {
  assert.equal(listText(latin1('na\xefve \x80 \x93quoted\x94')), 'naïve € “quoted”');
  assert.equal(listText(new TextEncoder().encode('naïve')), 'naïve');
  assert.equal(listText(Uint8Array.from([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('café')])), 'café');
  // A .m3u8 is UTF-8 by its name: bad bytes stay marks, not another code page.
  assert.equal(listText(latin1('caf\xe9'), true), 'caf\ufffd');
});
