// RISC-V Studio: Tab over several selected lines indents them all (Shift+Tab outdents), never replacing the selection
// with spaces; and a program opened with Windows line endings or a byte-order mark is saved with them, as it came.
// Run: node --test test/cb-riscv-source.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { indentLines, readSource, sourceBytes } from '../src/apps/riscv/source.ts';

test('CB109: Tab over several lines indents each of them, keeping their text', () => {
  const v = 'main:\nli a0, 1\n\necall\nend';
  const r = indentLines(v, v.indexOf('li'), v.indexOf('ecall') + 2, false)!;
  const out = v.slice(0, r.from) + r.text + v.slice(r.to);
  assert.equal(out, 'main:\n        li a0, 1\n\n        ecall\nend');
  assert.equal(out.slice(r.selStart, r.selEnd), '        li a0, 1\n\n        ecall');
});

test('CB109: Shift+Tab outdents each line by up to one step; a line the selection only reaches the start of stays', () => {
  const v = '        a\n    b\n\tc\nd';
  const r = indentLines(v, 0, v.indexOf('d'), true)!;
  assert.equal(v.slice(0, r.from) + r.text + v.slice(r.to), 'a\nb\nc\nd');
  assert.equal(indentLines('one line', 0, 3, false), null, 'within one line, Tab types spaces as before');
});

test('CB109: the Studio uses it for Tab and Shift+Tab with a selection', () => {
  const src = readFileSync(new URL('../src/apps/riscv.ts', import.meta.url), 'utf8');
  const tab = src.slice(src.indexOf("if (event.key === 'Tab'"), src.indexOf("if (event.key === 'Enter'"));
  assert.match(tab, /indentLines\(area\.value, area\.selectionStart, area\.selectionEnd, event\.shiftKey\)/);
});

test('CB113: a program with Windows line endings and a byte-order mark is saved with both, as it came', () => {
  const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('main:\r\n  ecall\r\n')]);
  const r = readSource(bytes)!;
  assert.equal(r.text, 'main:\n  ecall\n');
  assert.deepEqual([...sourceBytes(r.text, r.eol, r.bom)], [...bytes]);
  const plain = new TextEncoder().encode('a\nb\n');
  const p = readSource(plain)!;
  assert.deepEqual([...sourceBytes(p.text, p.eol, p.bom)], [...plain]);
  assert.equal(readSource(new Uint8Array([0xff, 0xfe, 0x00])), null, 'not UTF-8');
});

test('CB113: the Studio opens and saves through them', () => {
  const src = readFileSync(new URL('../src/apps/riscv.ts', import.meta.url), 'utf8');
  assert.match(src, /readSource\(await shell\.fs\.readFile\(path\)\)/);
  assert.match(src, /bytes: sourceBytes\(this\.area\.value, this\.eol, this\.bom\)/);
});
