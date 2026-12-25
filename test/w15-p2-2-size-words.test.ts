// W15-P2-2 (Contacts walk): a file just over the size Contacts opens says by how much, not "4.0 MB; up to 4.0 MB".
// Run: node --test test/w15-p2-2-size-words.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVcf, writeVcf } from '../src/core/vcard.ts';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { MAX_RECORD_FILE, recordFile } from '../src/shell/recordfile.ts';

test('W15-P2-2: a file a little over the limit names two different sizes, so the refusal makes sense', async () => {
  const fs = new FileSystem(new MemoryStore());
  await fs.list('/');
  await fs.writeFile('/Documents/Big.vcf', new Uint8Array(MAX_RECORD_FILE + 1000).fill(65));
  const file = recordFile(fs, '/Documents/Big.vcf', parseVcf, writeVcf);
  const error = await file.load().then(() => null, (e: Error) => e);
  assert.ok(error, 'the file is refused');
  const sizes = [...error.message.matchAll(/(\d[\d,.]* (?:bytes|MB))/g)].map(m => m[1]);
  assert.equal(sizes.length, 2, error.message);
  assert.notEqual(sizes[0], sizes[1], error.message);
  assert.match(error.message, /4,195,304 bytes/);
});
