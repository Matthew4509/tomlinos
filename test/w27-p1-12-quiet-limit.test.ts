// W27-P1-12 (Terminal walk): `>>` and wc, which show nothing of a file, work on files up to 5 MB (cat keeps its 512 KB).
// Run: node --test test/w27-p1-12-quiet-limit.test.ts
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
  const machine: Machine = {
    fs, user: 'alex', host: 'tomlinos', home: '/', pretend: false, protectedReason,
    virtual: { '/etc/os-release': 'ID_LIKE=debian\n' },
    async trash() { return ''; },
    async open(path) { opened.push(path); },
  };
  const sh = new TerminalShell(machine, makeTrainingMachine);
  const run = async (line: string) => (await sh.run(line)).map(l => l.text);
  return { fs, run, opened };
}

const lines = (n: number) => 'a line of the log, twenty-nine\n'.repeat(n);

test('W27-P1-12: wc and >> work on a 1 MB file; cat on it keeps today\'s words', async () => {
  const { fs, run } = await desktop();
  const big = lines(Math.ceil((1024 * 1024) / 31));
  await fs.writeText('/Documents/big.log', big);
  const n = big.split('\n').length - 1;
  assert.match((await run('wc -l Documents/big.log'))[0], new RegExp(`^\\s*${n} Documents/big\\.log$`));
  assert.deepEqual(await run('echo the end >> Documents/big.log'), []);
  const after = await fs.readText('/Documents/big.log');
  assert.equal(after, big + 'the end\n');
  assert.match((await run('cat Documents/big.log'))[0], /^Documents\/big\.log: too big to show here \(1\.0 MB; the terminal shows up to 512 KB\)\. Try head or open\.$/);
});

test('W27-P1-12: over 5 MB, wc and >> each give their own words, and nothing is added', async () => {
  const { fs, run } = await desktop();
  const huge = lines(Math.ceil((6 * 1024 * 1024) / 31));
  await fs.writeText('/Documents/huge.log', huge);
  assert.deepEqual(await run('wc Documents/huge.log'), ['Documents/huge.log: too big to count here (6.0 MB; the terminal counts files of up to 5 MB).']);
  assert.deepEqual(await run('echo more >> Documents/huge.log'), ['Documents/huge.log: too big to add to here (6.0 MB; the terminal adds to files of up to 5 MB), so nothing was added.']);
  assert.equal((await fs.readText('/Documents/huge.log')).length, huge.length, 'nothing was added');
});
