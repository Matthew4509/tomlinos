// Saves made meanwhile are not written over: Save as onto another existing file replaces only the copy that was there
// when Replace was confirmed (asking again if it changed since); the Terminal's >> and touch replace only the copy they
// read; clearing old AI chats removes only the chats as listed, not one updated in between.
// Run: node --test test/p2a-x-versions.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { createDocWindow } from '../src/shell/docwindow.ts';
import { writeChosen } from '../src/shell/filepicker.ts';
import { protectedReason } from '../src/shell/actions.ts';
import type { Shell } from '../src/shell/types.ts';
import { TerminalShell, type Machine } from '../src/apps/terminal/shell.ts';
import { makeTrainingMachine } from '../src/apps/terminal/training.ts';
import { AGENT_FOLDER, clearOldThreads, saveThread, type AgentThread } from '../src/apps/aichat/agents.ts';

const enc = (t: string) => new TextEncoder().encode(t);

async function desk() {
  const fs = new FileSystem(new MemoryStore());
  await fs.list('/');
  const asked: string[] = [];
  let answer = false;
  const shell = {
    fs,
    dialogs: { confirm: async (q: { title: string }) => (asked.push(q.title), answer) },
    report: async () => {},
    toast: () => {},
  } as unknown as Shell;
  return { fs, shell, asked, answer: (a: boolean) => void (answer = a) };
}

// ---- Save as onto another existing file ---------------------------------------------------------------------------

test('Save as with Replace: a save made to that file after Replace was confirmed is asked about, and kept on no', async () => {
  const d = await desk();
  const there = await d.fs.writeText('/Documents/b.txt', 'theirs, first');
  // Replace confirmed for the copy then there; another window saves the file before this one writes.
  const w = createDocWindow(d.shell, {
    snapshot: () => ({ bytes: enc('mine') }),
    saved: () => {},
    pickTarget: async () => {
      const chosen = { path: '/Documents/b.txt', replace: true, id: there.id };
      await d.fs.writeText('/Documents/b.txt', 'theirs, newer');
      return chosen;
    },
  });
  assert.equal(await w.saveAs(), false, 'nothing written when the person says no');
  assert.deepEqual(d.asked, ['Changed somewhere else']);
  assert.equal(await d.fs.readText('/Documents/b.txt'), 'theirs, newer');
});

test('Save as with Replace: said yes, it replaces the newer copy; unchanged meanwhile, it just replaces it', async () => {
  const d = await desk();
  d.answer(true);
  const there = await d.fs.writeText('/Documents/b.txt', 'old');
  await d.fs.writeText('/Documents/b.txt', 'newer');
  assert.ok(await writeChosen(d.shell, { path: '/Documents/b.txt', replace: true, id: there.id }, enc('mine')));
  assert.equal(await d.fs.readText('/Documents/b.txt'), 'mine');
  const now = (await d.fs.stat('/Documents/b.txt'))!;
  d.asked.length = 0;
  assert.ok(await writeChosen(d.shell, { path: '/Documents/b.txt', replace: true, id: now.id }, enc('again')));
  assert.deepEqual(d.asked, []);
  assert.equal(await d.fs.readText('/Documents/b.txt'), 'again');
});

test('Save as to a new name: a file made there meanwhile is not written over', async () => {
  const d = await desk();
  const chosen = { path: '/Documents/new.txt', replace: false };
  await d.fs.writeText('/Documents/new.txt', 'made meanwhile');
  await assert.rejects(writeChosen(d.shell, chosen, enc('mine')));
  assert.equal(await d.fs.readText('/Documents/new.txt'), 'made meanwhile');
});

// ---- Terminal >> and touch ----------------------------------------------------------------------------------------

async function terminal() {
  const fs = new FileSystem(new MemoryStore());
  await fs.list('/');
  const machine: Machine = {
    fs, user: 'alex', host: 'tomlinos', home: '/', pretend: false, protectedReason,
    virtual: {},
    async trash(paths) {
      await fs.remove(paths);
      return 'Moved to the Recycle Bin.';
    },
    async open() {},
  };
  const sh = new TerminalShell(machine, makeTrainingMachine);
  const run = async (line: string) => (await sh.run(line)).map(l => l.text);
  // Runs `meanwhile` once, right after the shell next reads a file: a save from another window lands in between.
  const between = (meanwhile: () => Promise<unknown>) => {
    const read = fs.readFile.bind(fs);
    fs.readFile = async (path: string) => {
      const got = await read(path);
      fs.readFile = read;
      await meanwhile();
      return got;
    };
  };
  return { fs, run, between };
}

test('Terminal: echo >> does not write over a save made between its read and its write, and says so', async () => {
  const t = await terminal();
  await t.fs.writeText('/Documents/log.txt', 'one\n');
  t.between(() => t.fs.writeText('/Documents/log.txt', 'one\nsaved elsewhere\n'));
  const out = await t.run('echo two >> Documents/log.txt');
  assert.equal(await t.fs.readText('/Documents/log.txt'), 'one\nsaved elsewhere\n', 'the other save was lost');
  assert.match(out.join('\n'), /changed/i);
  // Run again, it adds to the file as it is now.
  await t.run('echo two >> Documents/log.txt');
  assert.equal(await t.fs.readText('/Documents/log.txt'), 'one\nsaved elsewhere\ntwo\n');
});

test('Terminal: touch does not put back an older copy over a save made while it ran', async () => {
  const t = await terminal();
  await t.fs.writeText('/Documents/a.txt', 'old');
  // touch reads no bytes (it changes the date alone), so the other save lands just before it changes the date.
  const setModified = t.fs.setModified.bind(t.fs);
  t.fs.setModified = async (...args: Parameters<typeof setModified>) => {
    t.fs.setModified = setModified;
    await t.fs.writeText('/Documents/a.txt', 'newer');
    return setModified(...args);
  };
  const out = await t.run('touch Documents/a.txt');
  assert.equal(await t.fs.readText('/Documents/a.txt'), 'newer');
  assert.match(out.join('\n'), /changed/i);
});

// ---- Old AI chats -------------------------------------------------------------------------------------------------

test('clearing old AI chats leaves a chat that was updated after the list was taken', async () => {
  const fs = new FileSystem(new MemoryStore());
  const at = Date.UTC(2026, 0, 1);
  const t: AgentThread = { title: 'Holiday', turns: [{ role: 'user', text: 'hi', at }] };
  const name = await saveThread(fs, t, null);
  await saveThread(fs, { ...t, title: 'Other' }, null);
  const list = fs.list.bind(fs);
  fs.list = async (...args: Parameters<FileSystem['list']>) => {
    const got = await list(...args);
    fs.list = list;
    // Another tab adds to "Holiday" now, after the old ones were listed.
    await fs.writeText(`${AGENT_FOLDER}/${name}`, 'updated just now');
    return got;
  };
  const gone = await clearOldThreads(fs, 3, Date.now() + 4 * 86400000);
  assert.equal(gone, 1, 'only the chat not changed since the list went');
  assert.equal(await fs.readText(`${AGENT_FOLDER}/${name}`), 'updated just now');
  assert.deepEqual((await fs.list(AGENT_FOLDER)).map(e => e.name), [name]);
});
