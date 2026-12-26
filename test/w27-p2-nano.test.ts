// W27-P2 (nano): nano on a folder says it is a directory, and on a picture or other non-text file says which app opens
// it, instead of "Opened ... in Light Notes". Text files, new ones and files of no known kind open in Light Notes.
// Run: node --test test/w27-p2-nano.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { protectedReason } from '../src/shell/actions.ts';
import { TerminalShell, type Machine } from '../src/apps/terminal/shell.ts';
import { makeTrainingMachine } from '../src/apps/terminal/training.ts';

async function desktop() {
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder('/Documents');
  const opened: string[] = [];
  const edited: string[] = [];
  const machine: Machine = {
    fs, user: 'alex', host: 'tomlinos', home: '/', pretend: false, protectedReason,
    virtual: { '/etc/os-release': 'ID_LIKE=debian\n' },
    async trash() { return ''; },
    async open(path) { opened.push(path); },
    async edit(path) { edited.push(path); },
  };
  const sh = new TerminalShell(machine, makeTrainingMachine);
  const run = async (line: string) => (await sh.run(line)).map(l => l.text);
  return { fs, run, opened, edited };
}

test('W27-P2 (nano): nano on a folder says it is a directory, and opens nothing', async () => {
  const { run, opened, edited } = await desktop();
  assert.deepEqual(await run('nano Documents'), ['nano: Documents: Is a directory']);
  assert.deepEqual(await run('vi Documents'), ['vi: Documents: Is a directory']);
  assert.deepEqual([opened, edited], [[], []]);
});

test('W27-P2 (nano): nano on a picture or a PDF names the app that opens it, and opens nothing', async () => {
  const { fs, run, opened, edited } = await desktop();
  await fs.writeFile('/Documents/photo.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  await fs.writeFile('/Documents/paper.pdf', new TextEncoder().encode('%PDF-1.4'));
  assert.deepEqual(await run('nano Documents/photo.png'), ['nano: Documents/photo.png: not a text file: it opens in Pictures (try: open Documents/photo.png)']);
  assert.match((await run('nano Documents/paper.pdf'))[0], /^nano: Documents\/paper\.pdf: not a text file: it opens in .+ \(try: open Documents\/paper\.pdf\)$/);
  // A new one of that kind is not made as an empty file.
  assert.match((await run('nano Documents/new.png'))[0], /^nano: Documents\/new\.png: not a text file name, so Light Notes does not make it \(a \.png file opens in Pictures\)$/);
  assert.equal(await fs.stat('/Documents/new.png'), null);
  assert.deepEqual([opened, edited], [[], []]);
});

test('W27-P2 (nano): text files, new files and files of no known kind open in Light Notes', async () => {
  const { fs, run, edited } = await desktop();
  await fs.writeText('/Documents/todo.txt', 'milk\n');
  await fs.writeText('/Documents/notes', 'plain\n');
  await fs.writeText('/Documents/logo.svg', '<svg/>');
  assert.deepEqual(await run('nano Documents/todo.txt'), ['Opened Documents/todo.txt in Light Notes.']);
  assert.deepEqual(await run('nano Documents/notes'), ['Opened Documents/notes in Light Notes.']);
  assert.deepEqual(await run('nano Documents/logo.svg'), ['Opened Documents/logo.svg in Light Notes.']);
  assert.deepEqual(await run('nano Documents/fresh.md'), ['Opened Documents/fresh.md in Light Notes.']);
  assert.ok(await fs.stat('/Documents/fresh.md'), 'a new text file is made');
  assert.deepEqual(edited, ['/Documents/todo.txt', '/Documents/notes', '/Documents/logo.svg', '/Documents/fresh.md']);
});
