// Light Notes and Light Code, audit round 4, the P2 faults: both read a UTF-16 file saved with no mark the same way
// (as UTF-16, saved back byte for byte), and Light Code's Find in files no longer adds a listener to the window for
// every search.
// Run: node --test test/audit4-p2-notes.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { codeFileBytes, encodingLabel, readCodeFile, savedEndings } from '../src/apps/notepadpro/filetext.ts';
import { decodeFile } from '../src/apps/notepad/text.ts';

const hex = (b: Uint8Array | null) => (b ? Buffer.from(b).toString('hex') : 'null');

test('NOT4-P2-1: a UTF-16 file with no mark opens in Light Code as it does in Light Notes, and saves back the same bytes', () => {
  for (const bytes of [
    Uint8Array.from(Buffer.from('hi\r\nyo\r\n', 'utf16le')),
    Uint8Array.from(Buffer.from('a\tb\n', 'utf16le').swap16()),
  ]) {
    const notes = decodeFile(bytes);
    const code = readCodeFile(bytes);
    assert.match(String(notes?.encoding), /^utf-16/, 'Light Notes');
    assert.equal(code?.encoding, notes!.encoding, 'Light Code reads the same encoding');
    assert.equal(code?.bom, false);
    assert.equal(code?.odd, null, 'no "may not be text" question');
    assert.ok(!code!.text.includes('\0'), 'no NUL between the letters');
    assert.equal(code!.text, notes!.text.replace(/\r\n/g, '\n'));
    assert.match(encodingLabel(code!.encoding, code!.bom), /without BOM/);
    const back = codeFileBytes(code!.text, code!.eol, code!.bom, savedEndings(code!.text, code!.eol, code!.mixed), code!.encoding);
    assert.equal(hex(back), hex(bytes), 'Ctrl+S with no edit keeps the bytes');
  }
  // UTF-16 with no mark whose bytes are not UTF-8 either (letters past ASCII) is left as before, the same in both.
  const accents = Uint8Array.from(Buffer.from('Größe: 12 €\n', 'utf16le'));
  assert.equal(readCodeFile(accents)?.encoding ?? null, decodeFile(accents)?.encoding ?? null);
  // UTF-8 text with a stray NUL, and binary, are as before.
  assert.equal(readCodeFile(Uint8Array.from(Buffer.from('line one\n\0line two')))?.encoding, 'utf-8');
  assert.equal(readCodeFile(Uint8Array.from([1, 2, 3, 0, 0, 0, 4, 5, 0x41]))?.odd, 'binary');
});

test('NOT4-P2-2: Find in files adds no listener to the window per search; one stops the running search when the window closes', () => {
  // Find in files is in its own module (files-panel.ts), which is given the window's signal.
  const src = readFileSync(new URL('../src/apps/notepadpro/files-panel.ts', import.meta.url), 'utf8');
  const findAll = src.slice(src.indexOf('async function findAll('), src.indexOf('function showFile('));
  assert.ok(findAll.length > 100, 'findAll found');
  assert.ok(!/addEventListener\(/.test(findAll), 'findAll adds a listener on every search');
  assert.match(src, /\bsignal\.addEventListener\('abort', \(\) => searching\?\.abort\(\), \{ once: true \}\)/);
});

test('NOTES-NEW-1: no app puts its own unsaved star in its title: the taskbar adds the one mark (Light Code showed two)', async () => {
  const { readdirSync } = await import('node:fs');
  const dir = new URL('../src/apps/', import.meta.url);
  const files = (readdirSync(dir, { recursive: true }) as string[]).filter(f => f.endsWith('.ts'));
  const starred: string[] = [];
  for (const f of files) {
    const src = readFileSync(new URL(f.replace(/\\/g, '/'), dir), 'utf8');
    for (const line of src.split('\n')) if (/setTitle\(.*\*/.test(line) && !/^\s*(\/\/|\*)/.test(line)) starred.push(`${f}: ${line.trim()}`);
  }
  assert.deepEqual(starred, [], 'titles that carry their own star');
  // The taskbar's own mark, the one there should be.
  assert.match(readFileSync(new URL('../src/shell/taskbar.ts', import.meta.url), 'utf8'), /win\.dirty \? `\$\{win\.title\} \*` : win\.title/);
});
