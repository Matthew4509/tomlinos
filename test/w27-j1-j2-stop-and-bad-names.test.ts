// Walk W27, memos J1 and J2. J1 (W27-P1-1): a long command can be stopped (Ctrl+C, or closing the window), and stops
// between items, each item done whole or not at all. J2 (W27-P1-6, W27-P1-11): one bad name no longer stops the whole
// command: as in bash, every good name is done, each bad one is said, and the command counts as failed for && and ||.
// Run: node --test test/w27-j1-j2-stop-and-bad-names.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import type { StoreOp, StoreRecord } from '../src/store/store.ts';
import { protectedReason } from '../src/shell/actions.ts';
import { TerminalShell, type Machine } from '../src/apps/terminal/shell.ts';
import { makeTrainingMachine } from '../src/apps/terminal/training.ts';

/** A store that takes a little time over each read and save, as the server does, so a command runs long enough to stop. */
class SlowStore extends MemoryStore {
  slow = false;
  override async get(key: string): Promise<StoreRecord | null> {
    if (this.slow) await new Promise(r => setTimeout(r, 2));
    return super.get(key);
  }
  override async commit(ops: StoreOp[]): Promise<Record<string, string>> {
    if (this.slow) await new Promise(r => setTimeout(r, 2));
    return super.commit(ops);
  }
}

async function desktop() {
  const store = new SlowStore();
  const fs = new FileSystem(store);
  const binned: string[][] = [];
  const machine: Machine = {
    fs, user: 'wren', host: 'tomlinos', home: '/', pretend: false, protectedReason,
    virtual: { '/etc/os-release': 'ID_LIKE=debian\n' },
    async trash(paths) {
      binned.push(paths);
      await fs.remove(paths);
      return `Moved ${paths.length} to the Recycle Bin.`;
    },
    async open() {},
  };
  const sh = new TerminalShell(machine, makeTrainingMachine);
  const lines = (line: string) => sh.run(line);
  const run = async (line: string) => (await sh.run(line)).map(l => l.text);
  return { fs, sh, run, lines, store, binned };
}

/** Runs a line and calls stop() once `when` holds (looked at every few ms), as a person pressing Ctrl+C would. */
async function stopWhen(sh: TerminalShell, line: string, when: () => Promise<boolean>) {
  let done = false;
  const running = sh.run(line).finally(() => (done = true));
  while (!done && !(await when())) await new Promise(r => setTimeout(r, 3));
  sh.stop();
  return running;
}

// ---- J1: stopping a long command ------------------------------------------------------------------------------------

test('W27-P1-1: Ctrl+C during touch with 150 names stops it part-way, says ^C, and the next line runs as usual', async () => {
  const { fs, sh, run, store } = await desktop();
  store.slow = true;
  const names = Array.from({ length: 150 }, (_, i) => `t${i}.txt`).join(' ');
  const count = async () => (await fs.list('/Documents')).filter(e => e.name.startsWith('t')).length;
  const out = await stopWhen(sh, `cd Documents && touch ${names}`, async () => (await count()) >= 5);
  const made = await count();
  assert.ok(made >= 5 && made < 150, `made ${made} of 150`);
  assert.equal(out.at(-1)?.text, '^C', JSON.stringify(out));
  // The stop is over: the next command runs whole.
  store.slow = false;
  await run('touch late.txt');
  assert.ok(await fs.stat('/Documents/late.txt'));
});

test('W27-P1-1: a stop also ends the rest of the line (; && ||), and a stop with no command running does nothing', async () => {
  const { fs, sh, store } = await desktop();
  sh.stop();
  assert.deepEqual((await sh.run('echo still here')).map(l => l.text), ['still here']);
  store.slow = true;
  const names = Array.from({ length: 100 }, (_, i) => `u${i}`).join(' ');
  await stopWhen(sh, `mkdir ${names} ; echo after > /Documents/after.txt`, async () => (await fs.list('/')).some(e => e.name === 'u3'));
  assert.equal(await fs.stat('/Documents/after.txt'), null, 'what came after ; did not run');
});

test('W27-P1-1: grep -r over many files can be stopped, and keeps the lines it found before the stop', async () => {
  const { fs, sh, store } = await desktop();
  await fs.mkdir('/Documents/many');
  for (let i = 0; i < 300; i++) await fs.writeText(`/Documents/many/f${String(i).padStart(3, '0')}.txt`, `zzz in file ${i}\n`);
  store.slow = true;
  let reads = 0;
  const get = store.get.bind(store);
  store.get = async key => (reads++, get(key));
  const out = await stopWhen(sh, 'grep -r zzz /Documents/many', async () => reads > 40);
  assert.equal(out.at(-1)?.text, '^C');
  const hits = out.filter(l => /zzz in file/.test(l.text));
  assert.ok(hits.length > 0 && hits.length < 300, `kept ${hits.length} lines`);
});

test('W27-P1-1: a cp -r stopped part-way adds nothing, and leaves no stray records behind', async () => {
  const { fs, sh, store } = await desktop();
  await fs.mkdir('/Documents/big');
  for (let i = 0; i < 120; i++) await fs.writeText(`/Documents/big/f${i}.txt`, `file ${i}\n`);
  const before = store.size;
  store.slow = true;
  let reads = 0;
  const get = store.get.bind(store);
  store.get = async key => (reads++, get(key));
  const out = await stopWhen(sh, 'cp -r /Documents/big /Documents/big5', async () => reads > 30);
  store.slow = false;
  assert.equal(out.at(-1)?.text, '^C', JSON.stringify(out));
  assert.equal(await fs.stat('/Documents/big5'), null, 'the copy was not added');
  assert.equal(store.size, before, 'no records were left that no folder names');
});

// ---- J2: one bad name does not stop the rest ------------------------------------------------------------------------

test('W27-P1-11: cat a.txt missing.txt prints a.txt, says missing.txt is not there, and counts as failed', async () => {
  const { fs, lines, run } = await desktop();
  await fs.writeText('/Documents/a.txt', 'hello\n');
  await fs.writeText('/Documents/b.txt', 'world\n');
  const out = await lines('cat Documents/a.txt Documents/missing.txt Documents/b.txt');
  assert.deepEqual(out.map(l => l.text), ['hello', 'Documents/missing.txt: No such file or directory', 'world']);
  assert.equal(out[1].kind, 'err');
  assert.deepEqual(await run('cat Documents/a.txt Documents/missing.txt && echo WENT-WELL'), ['hello', 'Documents/missing.txt: No such file or directory']);
  assert.deepEqual(await run('cat Documents/a.txt Documents/missing.txt || echo FAILED'), ['hello', 'Documents/missing.txt: No such file or directory', 'FAILED']);
  // Into a pipe, the good file's lines are passed on and the bad name is said on screen.
  assert.deepEqual((await run('cat Documents/a.txt Documents/missing.txt | wc -l')).map(l => l.trim()), ['Documents/missing.txt: No such file or directory', '1']);
});

test('W27-P1-11: wc, head, tail, grep and ls work on every good name and say each bad one', async () => {
  const { fs, run } = await desktop();
  await fs.writeText('/Documents/a.txt', 'one\ntwo\n');
  await fs.writeText('/Documents/b.txt', 'three\n');
  const wc = await run('wc -l Documents/a.txt Documents/nope.txt Documents/b.txt');
  assert.ok(wc.some(l => /^\s*2 Documents\/a\.txt$/.test(l)) && wc.some(l => /^\s*1 Documents\/b\.txt$/.test(l)), JSON.stringify(wc));
  assert.ok(wc.some(l => /^\s*3 total$/.test(l)), 'the total counts the good files');
  assert.ok(wc.some(l => /nope\.txt: No such file/.test(l)));
  const head = await run('head -n 1 Documents/a.txt Documents/nope.txt Documents/b.txt');
  assert.ok(head.includes('one') && head.includes('three') && head.some(l => /nope\.txt: No such file/.test(l)), JSON.stringify(head));
  assert.ok(!head.some(l => l.includes('==> Documents/nope.txt')), 'no heading for a file that is not there');
  const tail = await run('tail -n 1 Documents/nope.txt Documents/b.txt');
  assert.ok(tail.includes('three'), JSON.stringify(tail));
  const grep = await run('grep o Documents/a.txt Documents/nope.txt Documents/b.txt');
  assert.ok(grep.includes('Documents/a.txt:one') && grep.includes('Documents/a.txt:two'), JSON.stringify(grep));
  assert.ok(grep.some(l => /nope\.txt: No such file/.test(l)));
  const ls = await run('ls Documents/nope Documents');
  assert.ok(ls.some(l => /nope.*No such file/.test(l)) && ls.includes('a.txt'), JSON.stringify(ls));
});

test('W27-P1-6: rm * with a folder among the files bins every file and says the folder was left', async () => {
  const { fs, run, binned } = await desktop();
  await fs.mkdir('/Documents/w');
  await fs.writeText('/Documents/w/a.txt', 'a');
  await fs.writeText('/Documents/w/b.txt', 'b');
  await fs.mkdir('/Documents/w/empty');
  await run('cd Documents/w');
  const out = await run('rm * && echo WENT-WELL');
  assert.deepEqual(binned.at(-1)?.map(p => p.split('/').pop()).sort(), ['a.txt', 'b.txt']);
  assert.ok(out.some(l => /cannot remove 'empty': Is a directory/.test(l)), JSON.stringify(out));
  assert.ok(!out.includes('WENT-WELL'), 'rm with a bad name counts as failed');
  assert.deepEqual((await fs.list('/Documents/w')).map(e => e.name), ['empty']);
});

test('W27-P1-6: mkdir m1 x m2 makes m1 and m2 and says x exists; touch goes on past a bad name', async () => {
  const { fs, run } = await desktop();
  await run('cd Documents');
  await run('touch x');
  const out = await run('mkdir m1 x m2');
  assert.ok(await fs.stat('/Documents/m1') && await fs.stat('/Documents/m2'), 'both good names were made');
  assert.ok(out.some(l => /cannot create directory 'x': File exists/.test(l)), JSON.stringify(out));
  const t = await run('touch t1 nofolder/t2 t3');
  assert.ok(await fs.stat('/Documents/t1') && await fs.stat('/Documents/t3'));
  assert.ok(t.some(l => /cannot touch 'nofolder\/t2'/.test(l)), JSON.stringify(t));
});

test('W27-P1-11: grep with two names, one not there, still labels the lines of the one read with its name, as bash does', async () => {
  const { fs, run } = await desktop();
  await fs.writeText('/Documents/a.txt', 'one\n');
  assert.deepEqual(await run('grep one Documents/nope.txt Documents/a.txt'), ['grep: Documents/nope.txt: No such file or directory', 'Documents/a.txt:one']);
});
