// Code review T-platform-11: writeFiles (the Archive Opener's Extract all, thousands of files into one folder) looked
// each new name up by going through the whole folder, twice, working out every entry's name key each time: 10,000
// files took 50 million name keys and about 12 seconds before anything was sent. The names are now looked up in a map
// made once, still the very name first, then the same name in another case or Unicode form.
// Run: node --test test/review-writefiles.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem, FsError } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';

/** How many times a name is put in its Unicode form (each name key does it once) while fn runs. */
async function normalizeCalls(fn: () => Promise<unknown>): Promise<number> {
  const real = String.prototype.normalize;
  let calls = 0;
  String.prototype.normalize = function (this: string, form?: string) {
    calls++;
    return real.call(this, form);
  };
  try {
    await fn();
  } finally {
    String.prototype.normalize = real;
  }
  return calls;
}

test('T-platform-11: 10,000 new files into one folder take work in step with their number, not its square', async () => {
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder('/Extracted');
  await fs.writeFiles('/Extracted', Array.from({ length: 500 }, (_, i) => ({ name: `there ${i}.txt`, data: new Uint8Array(1) })));
  const files = Array.from({ length: 10_000 }, (_, i) => ({ name: `file ${i}.txt`, data: new Uint8Array(1) }));
  const calls = await normalizeCalls(() => fs.writeFiles('/Extracted', files));
  assert.ok(calls < 20 * files.length, `${calls} name forms worked out for ${files.length} files (quadratic: about ${(files.length ** 2 / 2 / 1e6).toFixed(0)} million)`);
  assert.equal((await fs.list('/Extracted')).length, 10_500);
});

test('T-platform-11: a name already there in another case or Unicode form, or twice in the batch, still refuses the batch', async () => {
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder('/X');
  await fs.writeText('/X/Café.txt', 'x');
  // The same name written with a separate accent (NFD), and in capitals.
  await assert.rejects(fs.writeFiles('/X', [{ name: 'new.txt', data: new Uint8Array(1) }, { name: 'Cafe\u0301.txt', data: new Uint8Array(1) }]), FsError);
  await assert.rejects(fs.writeFiles('/X', [{ name: 'CAFÉ.TXT', data: new Uint8Array(1) }]), FsError);
  await assert.rejects(fs.writeFiles('/X', [{ name: 'a.txt', data: new Uint8Array(1) }, { name: 'A.txt', data: new Uint8Array(1) }]), FsError);
  assert.deepEqual((await fs.list('/X')).map(e => e.name), ['Café.txt'], 'nothing of a refused batch was made');
  const made = await fs.writeFiles('/X', [{ name: 'a.txt', data: new Uint8Array(1) }, { name: 'b.txt', data: new Uint8Array(2) }]);
  assert.deepEqual(made.map(e => e.name), ['a.txt', 'b.txt']);
});
