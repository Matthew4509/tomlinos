// Archive Opener, L9 (MED4-P1-2): Extract gave every file today's date, not the one the archive stores for it, because
// the batch write (fs.writeFiles) had no date field. Now writeFiles takes an optional `modified` per file and Extract
// passes the archive's date; a file with no stored date (or a date no file can have) still gets the time of writing.
// Extract itself (src/apps/archive/extract.ts) runs here on a memory file system; the dated.zip step (MED4-P1-2) of
// browser-audit4-l9-media.mjs checks it end to end in the window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { readArchive } from '../src/core/unzip.ts';
import { zipStore } from '../src/core/zip.ts';
import { extractEntries, extractRun } from '../src/apps/archive/extract.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const year2001 = new Date(2001, 1, 3, 12, 0, 0).getTime();

test('L9 MED4-P1-2: writeFiles keeps the date given for each file, and gives the time of writing when none is given', async () => {
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder('/Documents');
  const before = Date.now();
  const made = await fs.writeFiles('/Documents', [
    { name: 'old.txt', data: enc('from 2001'), modified: year2001 },
    { name: 'plain.txt', data: enc('no date') },
    { name: 'nonsense.txt', data: enc('bad date'), modified: Number.NaN },
    { name: 'negative.txt', data: enc('bad date'), modified: -5 },
  ]);
  const after = Date.now();
  assert.equal(made[0].modified, year2001, 'the returned entry keeps the date');
  const listed = new Map((await fs.list('/Documents')).map(e => [e.name, e.modified]));
  assert.equal(listed.get('old.txt'), year2001, 'the stored entry keeps the date');
  for (const name of ['plain.txt', 'nonsense.txt', 'negative.txt']) {
    const at = listed.get(name) ?? 0;
    assert.ok(at >= before && at <= after, `${name} should be dated now, got ${at}`);
  }
});

test('L9 MED4-P1-2: Extract passes the date the archive stores to writeFiles', async () => {
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder('/Documents');
  const zip = zipStore([{ name: 'old.txt', data: enc('from 2001'), modified: year2001 }, { name: 'docs/new.txt', data: enc('a later one'), modified: year2001 + 86_400_000 }]);
  const pick = await readArchive(zip, 'dated.zip');
  const run = extractRun(pick);
  assert.equal(await extractEntries(fs, pick, '/Documents', 'dated', run, { stopped: () => false, aborted: () => false }), 'done');
  assert.equal((await fs.list('/Documents/dated')).find(e => e.name === 'old.txt')?.modified, year2001);
});

test('L9 MED4-P1-2: the archive reader gives the stored dates (zip, and a plain .gz from its header)', async () => {
  const zip = zipStore([{ name: 'old.txt', data: enc('from 2001'), modified: year2001 }]);
  const [fromZip] = await readArchive(zip, 'dated.zip');
  assert.equal(fromZip.modified, year2001);
  const gz = gzipSync(enc('one file'));
  const seconds = Math.floor(year2001 / 1000);
  new DataView(gz.buffer, gz.byteOffset, gz.byteLength).setUint32(4, seconds, true);
  const [fromGz] = await readArchive(gz, 'note.txt.gz');
  assert.equal(fromGz.modified, seconds * 1000, 'a plain .gz gives the date in its header');
  const [noDate] = await readArchive(gzipSync(enc('one file')), 'note.txt.gz');
  assert.equal(noDate.modified, undefined, 'a .gz that stores no date (0) gives none');
});
