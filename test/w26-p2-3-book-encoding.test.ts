// W26-P2-3: a text book that is not UTF-8 (a Windows-1252 file, or UTF-16 as Windows Notepad saves "Unicode") showed
// replacement marks in the Reader ("Caf? ?quoted?"). Now its bytes are read in the encoding they are in, as Light Notes
// reads them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bookText } from '../src/apps/reader.ts';

test('W26-P2-3: a text book in the Windows code page or UTF-16 is read with its letters', () => {
  assert.equal(bookText(Uint8Array.from([0x43, 0x61, 0x66, 0xe9, 0x20, 0x93, 0x71, 0x94])), 'Café “q”');
  const wide = new Uint8Array([0xff, 0xfe, ...[...'Café'].flatMap(c => [c.charCodeAt(0), 0])]);
  assert.equal(bookText(wide), 'Café');
  assert.equal(bookText(new TextEncoder().encode('Café')), 'Café');
});
