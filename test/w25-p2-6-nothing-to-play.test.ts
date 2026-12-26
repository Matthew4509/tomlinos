// W25-P2-6: a WAV with a header and no sound is told apart by its own bytes (Chrome reports it as endless, as it does
// a short recorded .webm that plays well, so the length alone cannot say it). The Player then says "This file has no
// sound in it."; a video with no picture is shown as music (checked in test/browser-walk-held-files.mjs).
// Run: node --test test/w25-p2-6-nothing-to-play.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { wavIsEmpty } from '../src/apps/player.ts';

function wav(samples: number, extra: Array<[string, number]> = []): Uint8Array {
  const parts: Buffer[] = [];
  const fmt = Buffer.alloc(24);
  fmt.write('fmt ', 0, 'latin1'); fmt.writeUInt32LE(16, 4); fmt.writeUInt16LE(1, 8); fmt.writeUInt16LE(1, 10);
  fmt.writeUInt32LE(8000, 12); fmt.writeUInt32LE(16000, 16); fmt.writeUInt16LE(2, 20); fmt.writeUInt16LE(16, 22);
  parts.push(fmt);
  for (const [type, size] of extra) {
    const c = Buffer.alloc(8 + size + (size & 1));
    c.write(type, 0, 'latin1'); c.writeUInt32LE(size, 4);
    parts.push(c);
  }
  const data = Buffer.alloc(8 + samples * 2);
  data.write('data', 0, 'latin1'); data.writeUInt32LE(samples * 2, 4);
  parts.push(data);
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(4 + body.length, 4); head.write('WAVE', 8, 'latin1');
  return Buffer.concat([head, body]);
}

test('W25-P2-6: the 44-byte WAV (a header and no sound) is empty; one with sound is not', () => {
  assert.equal(wav(0).length, 44);
  assert.equal(wavIsEmpty(wav(0)), true);
  assert.equal(wavIsEmpty(wav(8000)), false);
  assert.equal(wavIsEmpty(wav(1, [['LIST', 26]])), false, 'a note part before the sound is stepped over');
  assert.equal(wavIsEmpty(wav(0, [['LIST', 27]])), true);
});

test('W25-P2-6: a WAV whose data part says it holds sound but the file ends there is empty; one with no data part too', () => {
  const cut = wav(100).subarray(0, 44);
  assert.equal(wavIsEmpty(cut), true);
  assert.equal(wavIsEmpty(wav(0).subarray(0, 36)), true, 'no data part at all');
});

test('W25-P2-6: anything that is not a WAV is never called empty', () => {
  assert.equal(wavIsEmpty(new Uint8Array(0)), false);
  assert.equal(wavIsEmpty(Buffer.from('\x1aE\xdf\xa3 a webm start, short')), false);
  assert.equal(wavIsEmpty(Buffer.from('ID3 an mp3 start, short')), false);
});

test('W25-P2-6: the Player says it in the status bar, and shows a video with no picture as music', () => {
  const src = readFileSync(new URL('../src/apps/player.ts', import.meta.url), 'utf8');
  assert.match(src, /if \(wavIsEmpty\(bytes\)\) sayEmpty\(\)/);
  assert.match(src, /This file has no sound in it\./);
  assert.match(src, /videoWidth === 0/);
  assert.match(src, /No picture in this file\./);
});
