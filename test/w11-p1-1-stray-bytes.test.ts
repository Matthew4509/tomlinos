// W11-P1-1: a file that is mostly UTF-8 with a stray Western (Windows-1252) byte or two reads as UTF-8, the strays as
// Western letters, and says so. The reader is shared: Light Notes, Light Code and the Reader all use it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cannotHold, decodeFile, encodeFile, toBox, toFile } from '../src/apps/notepad/text.ts';
import { readCodeFile } from '../src/apps/notepadpro/filetext.ts';
import { bookText } from '../src/apps/reader.ts';

const latin1 = (s: string) => [...Buffer.from(s, 'latin1')];
const utf8 = (s: string) => [...Buffer.from(s, 'utf8')];
const mixedBytes = new Uint8Array([...utf8('Zoë café, naïve\n'), ...latin1('old line r\xe9sum\xe9\n')]);

test('W11-P1-1: a UTF-8 file with stray Western bytes reads as UTF-8, the strays as Western letters, and says how many', () => {
  const file = decodeFile(mixedBytes);
  assert.ok(file);
  assert.equal(file.encoding, 'utf-8');
  assert.equal(file.text, 'Zoë café, naïve\nold line résumé\n');
  assert.equal(file.strays, 2);
});

test('W11-P1-1: typing a letter Western cannot hold and saving keeps the file\'s own UTF-8 accents (the walker\'s case)', () => {
  const file = decodeFile(mixedBytes);
  assert.ok(file);
  const box = toBox(file.text) + 'ł';
  const as = cannotHold(box, file.encoding) === null ? file.encoding : 'utf-8';
  const saved = Buffer.from(encodeFile(toFile(box, '\n'), as, false)).toString('utf8');
  assert.equal(saved, 'Zoë café, naïve\nold line résumé\nł');
});

test('W11-P1-1: a pure Windows-1252 file still reads as Windows-1252 and saves back byte for byte', () => {
  const bytes = new Uint8Array(latin1('Zo\xeb caf\xe9, na\xefve \x80 5\nr\xe9sum\xe9'));
  const file = decodeFile(bytes);
  assert.ok(file);
  assert.equal(file.encoding, 'windows-1252');
  assert.equal(file.strays ?? 0, 0);
  assert.deepEqual([...encodeFile(file.text, file.encoding, file.bom)], [...bytes]);
});

test('W11-P1-1: a Western file that ends on an accent is not taken for UTF-8 cut short', () => {
  const file = decodeFile(new Uint8Array(latin1('un caf\xe9')));
  assert.ok(file);
  assert.equal(file.encoding, 'windows-1252');
  assert.equal(file.text, 'un café');
});

test('W11-P1-1: a UTF-8 file cut part-way through its last letter reads as UTF-8 with that one letter replaced, and says so', () => {
  const whole = utf8('Zoë café, naïve, ñ');
  const file = decodeFile(new Uint8Array(whole.slice(0, -1)));
  assert.ok(file);
  assert.equal(file.encoding, 'utf-8');
  assert.equal(file.text, 'Zoë café, naïve, \ufffd');
  assert.equal(file.cut, true);
  assert.equal(file.strays ?? 0, 0);
});

test('W11-P1-1: more stray bytes than UTF-8 letters is Western text, read whole as Western', () => {
  // One UTF-8 pair among many Western accents (a Western file with "Ã©" in it, say).
  const bytes = new Uint8Array([...latin1('caf\xe9 na\xefve r\xe9sum\xe9 '), ...utf8('é')]);
  const file = decodeFile(bytes);
  assert.ok(file);
  assert.equal(file.encoding, 'windows-1252');
});

test('W11-P1-1: a pure UTF-8 file is unchanged and has no note', () => {
  const bytes = new Uint8Array(utf8('Zoë café\n'));
  const file = decodeFile(bytes);
  assert.ok(file);
  assert.equal(file.encoding, 'utf-8');
  assert.equal(file.strays ?? 0, 0);
  assert.equal(file.cut ?? false, false);
});

test('W11-P1-1: binary with a few UTF-8 pairs in it is still not text', () => {
  const bytes = new Uint8Array([...utf8('é'), 0, 1, 2, 3, 0xe9, 4, 5, 6, 7, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(decodeFile(bytes), null);
});

test('W11-P1-1: Light Code reads the same file as UTF-8 with the strays as Western letters, and keeps the count', () => {
  const file = readCodeFile(mixedBytes);
  assert.ok(file);
  assert.equal(file.encoding, 'utf-8');
  assert.equal(file.text, 'Zoë café, naïve\nold line résumé\n');
  assert.equal(file.strays, 2);
});

test('W11-P1-1: the Reader reads the same book with every accent right', () => {
  assert.equal(bookText(mixedBytes), 'Zoë café, naïve\nold line résumé\n');
});
