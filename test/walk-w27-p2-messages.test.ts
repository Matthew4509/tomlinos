// Walk W27 (December 2026) of the Terminal, the P2 list: its messages (each said in words true for what was typed),
// the made-up /etc files, and the store reads of grep -r and touch. Each test failed before its fix.
// Run: node --test test/walk-w27-p2-messages.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem, FileChanged } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { StoreError, type StoreOp } from '../src/store/store.ts';
import { protectedReason } from '../src/shell/actions.ts';
import { TerminalShell, type Line, type Machine } from '../src/apps/terminal/shell.ts';
import { makeTrainingMachine } from '../src/apps/terminal/training.ts';

/** A store that counts its reads and writes, and can be told to fail its next saves the way a lost connection does. */
class WatchedStore extends MemoryStore {
  gets: string[] = [];
  puts: string[] = [];
  failing = false;
  async get(key: string) {
    this.gets.push(key);
    return super.get(key);
  }
  async commit(ops: StoreOp[]) {
    if (this.failing) throw new StoreError("The desktop's server could not be reached, or its answer was lost on the way, so this may not have been saved. Check the connection, then save again.");
    for (const o of ops) if (o.op === 'put') this.puts.push(o.key);
    return super.commit(ops);
  }
}

async function desktop(store = new WatchedStore()) {
  const fs = new FileSystem(store);
  const binned: string[][] = [];
  const opened: string[] = [];
  const machine: Machine = {
    fs, user: 'wren', host: 'tomlinos', home: '/', pretend: false, protectedReason,
    virtual: { '/etc/os-release': 'ID_LIKE=debian\n', '/etc/hostname': 'tomlinos\n' },
    async trash(paths) {
      binned.push(paths);
      await fs.remove(paths);
      return 'Moved to the Recycle Bin.';
    },
    async open(path) {
      opened.push(path);
    },
  };
  const sh = new TerminalShell(machine, makeTrainingMachine);
  const lines = (line: string) => sh.run(line);
  const run = async (line: string) => (await sh.run(line)).map(l => l.text);
  return { fs, sh, run, lines, store, binned, opened };
}

/** One error line, and nothing else. */
function oneError(out: Line[], cmd: string): string {
  assert.equal(out.length, 1, `${cmd} printed ${JSON.stringify(out)}`);
  assert.equal(out[0].kind, 'err', `${cmd} printed ${JSON.stringify(out)}`);
  return out[0].text;
}

test('W27-P2 (messages: never there): a folder that never existed is said not to exist, not to be "not there any more"', async () => {
  const { fs, run, lines } = await desktop();
  await run('cd Documents');
  for (const [cmd, said] of [
    ['echo x > nofolder/a.txt', 'bash: nofolder/a.txt: No such file or directory'],
    ['touch t1 System/t2', "touch: cannot touch 'System/t2': No such file or directory"],
    ['nano nofolder/b.txt', "nano: cannot open 'nofolder/b.txt': No such file or directory"],
    ['scp training:README.txt nofolder/r.txt', "scp: cannot write 'nofolder/r.txt': No such file or directory"],
  ]) assert.equal(oneError(await lines(cmd), cmd), said);
  assert.ok(await fs.stat('/Documents/t1'), 'touch made t1 before it stopped at System/t2');
  // A file on the way is not a folder.
  await fs.writeText('/Documents/plain.txt', 'x\n');
  assert.equal(oneError(await lines('echo x > plain.txt/a.txt'), 'echo'), 'bash: plain.txt/a.txt: Not a directory');
});

test('W27-P2 (messages: /etc): the made-up /etc is listed like any folder, and every change to it is refused in one read-only line', async () => {
  const { fs, run, lines, binned, opened } = await desktop();
  // Seen as cat sees it: ls, ls /, cd, find, tree and grep -r.
  assert.deepEqual(await run('ls /etc'), ['hostname', 'os-release']);
  // The home folder (/) is listed as File Explorer shows it, without the made-up /etc.
  assert.ok(!(await run('ls /')).includes('etc/'));
  assert.deepEqual(await run('cd /etc'), []);
  assert.deepEqual(await run('cat os-release'), ['ID_LIKE=debian']);
  assert.deepEqual(await run('ls'), ['hostname', 'os-release']);
  await run('cd /');
  assert.deepEqual((await run('find /etc -name "*o*"')).sort(), ['/etc/hostname', '/etc/os-release']);
  assert.ok((await run('tree /etc')).some(t => t.endsWith('os-release')));
  assert.deepEqual(await run('grep -r debian /etc'), ['/etc/os-release:ID_LIKE=debian']);

  for (const cmd of [
    'rm /etc/os-release', 'rm -r /etc', 'rm -f /etc/hostname', 'mv /etc/os-release Documents', 'mv /etc/hostname /etc/h2',
    'mv Documents/keep.txt /etc', 'cp Documents/keep.txt /etc/hostname', 'echo x > /etc/hostname', 'echo x >> /etc/hostname',
    'touch /etc/os-release', 'touch /etc/new', 'mkdir /etc/x', 'mkdir -p /etc/x/y', 'nano /etc/hostname', 'nano /etc/new.txt', 'nano /etc',
  ]) {
    await fs.writeText('/Documents/keep.txt', 'k\n');
    const said = oneError(await lines(cmd), cmd);
    assert.match(said, /Read-only file system \(\/etc is made up by this terminal/, cmd);
    assert.doesNotMatch(said, /not there/, cmd);
  }
  assert.deepEqual(binned, [], 'nothing was sent to the Recycle Bin (whose dialog said "not there any more")');
  assert.match(oneError(await lines('open /etc/os-release'), 'open'), /^open: \/etc\/os-release: made up by this terminal/);
  assert.deepEqual(opened, [], 'no app was asked to open a file that is not there');
  assert.deepEqual(await run('cat /etc/hostname'), ['tomlinos'], 'the made-up files are as they were');

  // Copying one out is reading it: it arrives as the text cat shows.
  assert.deepEqual(await run('cp /etc/os-release Documents'), []);
  assert.equal(await fs.readText('/Documents/os-release'), 'ID_LIKE=debian\n');
  assert.deepEqual(await run('cp /etc/hostname Documents/name.txt'), []);
  assert.equal(await fs.readText('/Documents/name.txt'), 'tomlinos\n');
  assert.match(oneError(await lines('cp -r /etc Documents'), 'cp -r'), /copy the files in it one at a time/);
});

test('W27-P2 (messages: sudo): sudo no longer says the incident will be reported, as nothing is', async () => {
  const { run } = await desktop();
  const said = (await run('sudo rm -r /')).join('\n');
  assert.doesNotMatch(said, /reported/);
  assert.match(said, /not in the sudoers file/);
});

test('W27-P2 (messages: store errors): a store error is named by the command and worded for it, never "save again" for mv, cp or mkdir', async () => {
  const { fs, lines, store } = await desktop();
  await fs.writeText('/Documents/a.txt', 'a\n');
  store.failing = true;
  for (const [cmd, start, done] of [
    ['mv Documents/a.txt Documents/b.txt', 'mv: ', 'moved'],
    ['cp Documents/a.txt Documents/c.txt', 'cp: ', 'copied'],
    ['mkdir Documents/new', 'mkdir: ', 'made'],
    ['touch Documents/t.txt', 'touch: ', 'done'],
    ['echo x > Documents/e.txt', 'bash: Documents/e.txt: ', 'saved'],
  ]) {
    const said = oneError(await lines(cmd), cmd);
    assert.ok(said.startsWith(start), `${cmd} said ${said}`);
    assert.ok(said.includes(`may not have been ${done}`), `${cmd} said ${said}`);
    assert.ok(said.includes('run it again'), `${cmd} said ${said}`);
    if (done !== 'saved') assert.doesNotMatch(said, /save/i, cmd);
  }
});

test('W27-P2 (messages: damaged folder): a damaged folder is named by its path, never by its store key', async () => {
  const store = new WatchedStore();
  const { fs, lines } = await desktop(store);
  await fs.mkdir('/Documents/dmg');
  await fs.writeText('/Documents/dmg/a.txt', 'a\n');
  const key = (await fs.stat('/Documents/dmg'))!.id;
  (store as unknown as { records: Map<string, { data: Uint8Array }> }).records.get(key)!.data = new TextEncoder().encode('{"v":1,"entr');
  fs.forgetAll();
  for (const cmd of ['ls Documents/dmg', 'cat Documents/dmg/a.txt', 'touch Documents/dmg/new.txt', 'echo x > Documents/dmg/e.txt']) {
    const said = oneError(await lines(cmd), cmd);
    assert.ok(said.includes("'/Documents/dmg'") && /damaged/.test(said), `${cmd} said ${said}`);
    assert.ok(!said.includes(key), `${cmd} showed the store key: ${said}`);
  }
});

test('W27-P2 (messages: scp ..): scp reads .. in the training path as the training machine does, instead of refusing it as a bad path', async () => {
  const { fs, run, lines } = await desktop();
  const said = oneError(await lines('scp training:../x Documents'), 'scp');
  assert.equal(said, 'scp: ../x: No such file');
  assert.match((await run('scp training:../learner/./notes/../README.txt Documents'))[0], /^README\.txt/);
  assert.match(await fs.readText('/Documents/README.txt'), /training machine/);
});

test('W27-P2 (grep and speed: grep -r): grep -r reads each file once, by the entry the walk listed, not three times', async () => {
  const store = new WatchedStore();
  const { fs, run } = await desktop(store);
  await fs.mkdir('/Documents/many');
  await fs.writeFiles('/Documents/many', Array.from({ length: 60 }, (_, i) => ({ name: `f${i}.txt`, data: new TextEncoder().encode(i % 10 ? 'hay\n' : 'needle\n') })));
  store.gets = [];
  const out = await run('grep -r needle Documents/many');
  assert.equal(out.length, 6, JSON.stringify(out));
  // 60 file reads, and a few for the folders on the way: not 180.
  assert.ok(store.gets.length <= 60 + 10, `grep -r made ${store.gets.length} store reads for 60 files`);
});

test('W27-P2 (grep and speed: touch): touch on a file changes its date alone, without reading or writing its bytes again', async () => {
  const store = new WatchedStore();
  const { fs, run } = await desktop(store);
  const big = new Uint8Array(200_000).fill(65);
  await fs.writeFile('/Documents/big.bin', big);
  const before = (await fs.stat('/Documents/big.bin'))!;
  await new Promise(resolve => setTimeout(resolve, 5));
  store.gets = [];
  store.puts = [];
  assert.deepEqual(await run('touch Documents/big.bin'), []);
  const after = (await fs.stat('/Documents/big.bin'))!;
  assert.ok(after.modified > before.modified, 'the date moved on');
  assert.equal(after.id, before.id, 'the same bytes record');
  assert.ok(!store.gets.includes(before.id), 'the bytes were not read');
  assert.deepEqual(store.puts.filter(k => k === before.id || !store.gets.includes(k)), [], `only folder records were written: ${JSON.stringify(store.puts)}`);
  assert.deepEqual(await fs.readFile('/Documents/big.bin'), big);
  // Over the copy that was looked at only: one saved meanwhile is left as it is.
  await assert.rejects(fs.setModified('/Documents/big.bin', Date.now(), { replacing: 'another-copy' }), FileChanged);
});
