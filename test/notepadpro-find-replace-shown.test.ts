// Light Code's Find in files and Replace in open files: Replace changes only what Find all showed (a pattern that can also
// match nothing at a place), Find in files searches every file Light Code opens as text (Windows-1252, UTF-16 with or
// without its mark), and its count of files searched leaves out the files it skipped.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { searchText, findInFolder } from '../src/apps/notepadpro/findfiles.ts';
import { runJob } from '../src/apps/notepadpro/regexjob.ts';
import { readCodeFile } from '../src/apps/notepadpro/filetext.ts';

test('Replace in open files changes only the matches Find all showed (a pattern that can also match nothing at one place)', () => {
  const text = 'cat car cart\n';
  const options = { matchCase: false, regex: true };
  const shown = searchText(text, 'ca(?=r)|(?=t)', options);
  const replaced = runJob({ kind: 'matches', texts: [text], query: 'ca(?=r)|(?=t)', options });
  assert.notEqual(replaced, 'empty');
  assert.equal((replaced as unknown[][])[0].length, shown.length, 'Replace changes more places than Find all listed');
});

/** A folder of three files that Light Code itself opens as text. */
function fakeFs(files: Record<string, number[]>) {
  return {
    async list() {
      return Object.entries(files).map(([name, b]) => ({ name, kind: 'file', size: b.length }));
    },
    async readFile(path: string) {
      return new Uint8Array(files[path.split('/').pop()!]);
    },
  };
}
const wide = (s: string) => [...s].flatMap(c => [c.charCodeAt(0), 0]);
const FILES = {
  'w1252.txt': [0x63, 0x61, 0x66, 0xe9, 0x20, ...[...'needle\n'].map(c => c.charCodeAt(0))],
  'u16bom.txt': [0xff, 0xfe, ...wide('needle\r\n')],
  'u16nomark.txt': wide('wide needle\r\n'),
};

test('Find in files searches the Windows-1252 and UTF-16 files Light Code opens as text', async () => {
  for (const [name, bytes] of Object.entries(FILES)) assert.ok(readCodeFile(new Uint8Array(bytes))?.text.includes('needle'), `Light Code opens ${name} as text`);
  const done = await findInFolder(fakeFs(FILES) as never, '/F', 'needle', { matchCase: false, regex: false }, new AbortController().signal);
  assert.deepEqual(done.results.map((r: { path: string }) => r.path.split('/').pop()).sort(), Object.keys(FILES).sort());
});

test('"text files searched" does not count the files skipped as not text', async () => {
  const done = await findInFolder(fakeFs(FILES) as never, '/F', 'needle', { matchCase: false, regex: false }, new AbortController().signal);
  assert.equal(done.files + done.skipped, Object.keys(FILES).length);
});

test('Find all and Replace agree on an ordinary pattern', () => {
  const text = 'cat car cart\n';
  const options = { matchCase: false, regex: true };
  const replaced = runJob({ kind: 'matches', texts: [text], query: 'ca(?=r)', options }) as unknown[][];
  assert.equal(replaced[0].length, searchText(text, 'ca(?=r)', options).length);
});
