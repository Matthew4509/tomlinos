// Walk W24 (December 2026) of the Archive Opener: the faults found in its reading and its Extract, each failing before
// its fix. The window's own steps are in test/browser-walk-round4.mjs.
// Run: node --test test/walk-w24-archive.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { nameProblem } from '../src/fs/names.ts';
import { extractFolderName } from '../src/apps/archive.ts';

test('W24-P1-2: an archive whose name ends in a dot or a space before ".zip" gets an extract folder the file system takes', async () => {
  const fs = new FileSystem(new MemoryStore());
  for (const [archive, folder] of [['a..zip', 'a'], ['Report final .zip', 'Report final'], ['photos. .tar.gz', 'photos'], [' lead.zip', 'lead'], ['...zip', 'Extracted']]) {
    const name = extractFolderName(archive, []);
    assert.equal(nameProblem(name), null, `“${archive}” gives the folder name “${name}”: ${nameProblem(name)}`);
    assert.equal(name, folder);
    assert.equal((await fs.mkdir(`/Documents/${name}`)).name, folder);
  }
  // The usual names are as before.
  assert.equal(extractFolderName('photos.v1.zip', ['photos.v1']), 'photos.v1 (2)');
});
