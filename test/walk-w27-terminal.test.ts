// Walk W27 (December 2026) of the Terminal: the faults found in its command engine, each failing before its fix. The
// shell runs over an in-memory desktop, the way a person types into it.
// Run: node --test test/walk-w27-terminal.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { protectedReason } from '../src/shell/actions.ts';
import { lsDate, TerminalShell, type Machine } from '../src/apps/terminal/shell.ts';
import { makeTrainingMachine } from '../src/apps/terminal/training.ts';

async function desktop(store = new MemoryStore()) {
  const fs = new FileSystem(store);
  const machine: Machine = {
    fs, user: 'wren', host: 'tomlinos', home: '/', pretend: false, protectedReason,
    virtual: { '/etc/os-release': 'ID_LIKE=debian\n' },
    async trash(paths) {
      await fs.remove(paths);
      return 'Moved to the Recycle Bin.';
    },
    async open() {},
  };
  const sh = new TerminalShell(machine, makeTrainingMachine);
  const lines = (line: string) => sh.run(line);
  const run = async (line: string) => (await sh.run(line)).map(l => l.text);
  return { fs, sh, run, lines, store };
}

test('W27-P0-1: grep on a text file over 512 KB says it was not searched, instead of printing nothing as if nothing matched', async () => {
  const { fs, lines } = await desktop();
  await fs.writeText('/Documents/server.log', 'INFO quiet line of the log\n'.repeat(25000) + 'ERROR the disk is full\n');
  await fs.writeText('/Documents/small.txt', 'ERROR in the small one\n');
  for (const cmd of ['grep ERROR Documents/server.log', 'grep -c ERROR Documents/server.log']) {
    const out = await lines(cmd);
    assert.ok(out.some(l => l.kind === 'err' && /server\.log/.test(l.text) && /too big/.test(l.text)), `${cmd} printed ${JSON.stringify(out)}`);
  }
  // grep -r searches the rest and names the file it passed over.
  const walked = await lines('grep -r ERROR Documents');
  assert.ok(walked.some(l => l.text === 'Documents/small.txt:ERROR in the small one'), JSON.stringify(walked));
  assert.ok(walked.some(l => l.kind === 'err' && /not searched/.test(l.text) && l.text.includes('Documents/server.log')), JSON.stringify(walked));
  // A file of the System folder is refused in words, as cat refuses it, not passed over in silence.
  await fs.writeText('/System/secret.txt', 'ERROR hidden\n');
  const system = await lines('grep ERROR /System/secret.txt');
  assert.ok(system.some(l => l.kind === 'err'), JSON.stringify(system));
  // A picture is still passed over without a word, as grep -I does.
  await fs.writeFile('/Documents/photo.bin', new Uint8Array([0xff, 0xfe, 0x00, 0x80, 0x81]));
  assert.deepEqual(await lines('grep ERROR Documents/photo.bin'), []);
});

test('W27-P0-2: grep inside a pipe passes every matching line on, and its "stopped" note is never passed on as a line', async () => {
  const { fs, run, lines } = await desktop();
  await fs.writeText('/Documents/k.txt', 'z\n'.repeat(3000));
  const count = async (line: string) => (await run(line)).join(' ').trim();
  assert.equal(await count('cat Documents/k.txt | grep z | wc -l'), '3000');
  assert.equal(await count('grep -v q Documents/k.txt | wc -l'), '3000');
  // Into a file, every line too, and no note in the file.
  await run('grep z Documents/k.txt > Documents/out.txt');
  assert.equal(await fs.readText('/Documents/out.txt'), 'z\n'.repeat(3000));
  // On screen the cap stays, and its note is said as an error line (never data for a next command).
  const shown = await lines('grep z Documents/k.txt');
  assert.equal(shown.filter(l => l.text === 'z').length, 2000);
  assert.ok(shown.some(l => l.kind === 'err' && /stopped after 2000/.test(l.text)), 'the note says the screen stopped');
});

test('W27-P1-2: tail -n +2 shows the file from line 2 on, as in bash, not its last two lines', async () => {
  const { fs, run } = await desktop();
  await fs.writeText('/Documents/five.txt', 'a\nb\nc\nd\ne\n');
  assert.deepEqual(await run('tail -n +2 Documents/five.txt'), ['b', 'c', 'd', 'e']);
  assert.deepEqual(await run('tail -n+4 Documents/five.txt'), ['d', 'e']);
  assert.deepEqual(await run('tail -n +1 Documents/five.txt'), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(await run('tail -n +0 Documents/five.txt'), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(await run('cat Documents/five.txt | tail -n +3'), ['c', 'd', 'e']);
  // A file over 512 KB is refused for +N (from its start, the part read would not reach its end), not cut short.
  await fs.writeText('/Documents/big.log', 'line\n'.repeat(120000));
  const big = await run('tail -n +2 Documents/big.log');
  assert.equal(big.length, 1);
  assert.match(big[0], /too big/);
  // Plain tail -n 2 is as before.
  assert.deepEqual(await run('tail -n 2 Documents/five.txt'), ['d', 'e']);
});

test('W27-P1-3: a grep that matches nothing fails the && and || test, as in bash', async () => {
  const { fs, run } = await desktop();
  await fs.writeText('/Documents/a.txt', 'hello\n');
  assert.deepEqual(await run('grep nomatch Documents/a.txt && echo FOUND'), []);
  assert.deepEqual(await run('grep nomatch Documents/a.txt || echo NONE'), ['NONE']);
  assert.deepEqual(await run('grep -l nomatch Documents/a.txt || echo NONE'), ['NONE']);
  assert.deepEqual(await run('cat Documents/a.txt | grep nomatch || echo NONE'), ['NONE']);
  // A match still goes well.
  assert.deepEqual(await run('grep hello Documents/a.txt && echo FOUND'), ['hello', 'FOUND']);
  assert.deepEqual(await run('grep -v nomatch Documents/a.txt && echo FOUND'), ['hello', 'FOUND']);
  // The pipeline's result is its last command's: a grep with no match before wc does not fail it.
  assert.deepEqual((await run('grep nomatch Documents/a.txt | wc -l && echo COUNTED')).map(s => s.trim()), ['0', 'COUNTED']);
  // grep -c prints its count, 0 included, and is not counted as failing.
  assert.deepEqual(await run('grep -c nomatch Documents/a.txt && echo COUNTED'), ['0', 'COUNTED']);
});

test('W27-P1-4: Tab completes a name holding & ; ( ) or a quote mark into a line the shell reads as that one name', async () => {
  const { fs, sh, run } = await desktop();
  const names = ['Tom & Jerry.txt', 'a;b.txt', 'paren (1).txt', "it's.txt", 'x&&y.txt'];
  for (const name of names) await fs.writeText(`/Documents/${name}`, `inside ${name}\n`);
  await run('cd Documents');
  for (const name of names) {
    // Typed escaped, as the shell needs it: a bare && or ; starts a new command, whose name Tab then completes.
    const typed = 'cat ' + name.slice(0, name.length - 5).replace(/([ &;()'])/g, '\\$1');
    const { line } = await sh.complete(typed);
    assert.deepEqual(await run(line), [`inside ${name}`], `Tab on ${JSON.stringify(typed)} gave ${JSON.stringify(line)}`);
  }
  // The shared start of several names is escaped the same way.
  await fs.writeText('/Documents/z&y one.txt', '1\n');
  await fs.writeText('/Documents/z&y two.txt', '2\n');
  const shared = await sh.complete('cat z');
  assert.equal(shared.line, 'cat z\\&y\\ ');
});

/** A store where another window saves a file just as this one goes to read its bytes (the old record is then gone). */
class RacingStore extends MemoryStore {
  before: { key: string; run: () => Promise<void> } | null = null;
  async get(key: string) {
    const hook = this.before;
    if (hook && hook.key === key) {
      this.before = null;
      await hook.run();
    }
    return super.get(key);
  }
}

test('W27-P1-5: >> and cat on a file another window saved just as it was read do not say it "may have been deleted"', async () => {
  const store = new RacingStore();
  const mine = await desktop(store);
  const other = new FileSystem(store);
  await mine.fs.writeText('/Documents/log.txt', 'one\n');
  const race = async () => {
    store.before = { key: (await mine.fs.stat('/Documents/log.txt'))!.id, run: async () => void (await other.writeText('/Documents/log.txt', 'one\ntwo\n')) };
  };
  await race();
  const appended = await mine.run('echo three >> Documents/log.txt');
  assert.ok(!appended.some(l => /deleted/i.test(l)), `the file was never deleted, but the terminal said ${JSON.stringify(appended)}`);
  assert.ok(appended.some(l => /changed in another window/.test(l)), JSON.stringify(appended));
  assert.equal(await mine.fs.readText('/Documents/log.txt'), 'one\ntwo\n', 'nothing was added over the other window\'s save');
  // cat reads it again, as it is now.
  await race();
  assert.deepEqual(await mine.run('cat Documents/log.txt'), ['one', 'two']);
});

test('W27-P1-9: one damaged folder below makes find, du, tree and grep -r name it and go on with the rest', async () => {
  const { fs, lines, store } = await desktop();
  await fs.mkdir('/Documents/keep');
  await fs.writeText('/Documents/keep/a.txt', 'needle a\n');
  await fs.mkdir('/Documents/broken');
  await fs.writeText('/Documents/broken/b.txt', 'needle b\n');
  await fs.mkdir('/Documents/zlast');
  await fs.writeText('/Documents/zlast/c.txt', 'needle c\n');
  // The folder's record cut in half on disk.
  const broken = (await fs.stat('/Documents/broken'))!.id;
  (store as unknown as { records: Map<string, { data: Uint8Array }> }).records.get(broken)!.data = new TextEncoder().encode('{"v":1,"entr');
  fs.forgetAll();
  const names = (out: { text: string; kind?: string }[]) => out.map(l => l.text);
  const damaged = (out: { text: string; kind?: string }[]) => out.find(l => l.kind === 'err' && l.text.includes('Documents/broken') && /damaged/.test(l.text));

  const found = await lines('find Documents -name "*.txt"');
  assert.ok(names(found).includes('Documents/keep/a.txt') && names(found).includes('Documents/zlast/c.txt'), JSON.stringify(found));
  assert.ok(damaged(found), JSON.stringify(found));
  assert.ok(!found.some(l => /\(\w{8,}\)/.test(l.text)), 'the store key is not shown');

  const grepped = await lines('grep -r needle Documents');
  assert.ok(names(grepped).includes('Documents/keep/a.txt:needle a') && names(grepped).includes('Documents/zlast/c.txt:needle c'), JSON.stringify(grepped));
  assert.ok(damaged(grepped), JSON.stringify(grepped));

  const tree = await lines('tree Documents');
  assert.ok(names(tree).some(t => t.endsWith('a.txt')) && names(tree).some(t => t.endsWith('c.txt')), JSON.stringify(tree));
  assert.ok(tree.some(l => l.kind === 'err' && /damaged/.test(l.text)), JSON.stringify(tree));

  const du = await lines('du Documents');
  assert.ok(damaged(du), JSON.stringify(du));
  assert.ok(du.some(l => /at least/.test(l.text)), `du gives a lower bound, not a total: ${JSON.stringify(du)}`);
});

test('W27-P1-10: head and tail of a file over 512 KB made of one long line show the part read and say it was cut', async () => {
  const { fs, lines, run } = await desktop();
  await fs.writeText('/Documents/one-line.json', '[' + '1,'.repeat(400000) + '1]\n');
  const head = await lines('head -n 1 Documents/one-line.json');
  assert.equal(head[0].kind, undefined);
  assert.ok(head[0].text.startsWith('[1,1,') && head[0].text.length > 500000, `head printed ${JSON.stringify(head.map(l => l.text.slice(0, 20)))}`);
  assert.ok(head.some(l => l.kind === 'err' && /longer than 512 KB/.test(l.text)), JSON.stringify(head.map(l => l.text.slice(0, 80))));
  const tail = await lines('tail -n 1 Documents/one-line.json');
  assert.ok(tail[0].text.endsWith('1,1]') && tail[0].text.length > 500000, `tail printed ${JSON.stringify(tail.map(l => l.text.slice(-20)))}`);
  assert.ok(tail.some(l => l.kind === 'err' && /longer than 512 KB/.test(l.text)));
  // Piped on, the note is not passed as a line.
  assert.deepEqual((await run('head -n 1 Documents/one-line.json | wc -l')).map(s => s.trim()).filter(s => /^\d+$/.test(s)), ['1']);
  // A big file of ordinary lines is as before: whole lines, no note.
  await fs.writeText('/Documents/big.log', 'line\n'.repeat(120000));
  assert.deepEqual(await run('head -n 2 Documents/big.log'), ['line', 'line']);
  assert.deepEqual(await run('tail -n 2 Documents/big.log'), ['line', 'line']);
});

test('W27-P2 (quotes): a line with a quote left open is refused in words, and nothing of it runs', async () => {
  const { fs, lines } = await desktop();
  for (const line of ['echo "hello > Documents/q.txt', "echo it's here > Documents/q.txt", 'touch "Documents/q.txt']) {
    const out = await lines(line);
    assert.equal(out.length, 1, JSON.stringify(out));
    assert.equal(out[0].kind, 'err');
    assert.match(out[0].text, /quote is never closed, so nothing was run/, line);
  }
  assert.equal(await fs.stat('/Documents/q.txt'), null, 'nothing was written');
  // Closed quotes, an escaped quote mark and a quote inside the other kind are as before.
  assert.deepEqual((await lines(`echo "it's" 'a "b"' it\\'s`)).map(l => l.text), [`it's a "b" it's`]);
});

test('W27-P2-1: echo a > one.txt > two.txt makes both files, as bash does, and only the last gets the output', async () => {
  const { fs, run } = await desktop();
  assert.deepEqual(await run('echo a > Documents/one.txt > Documents/two.txt'), []);
  assert.equal(await fs.readText('/Documents/one.txt'), '');
  assert.equal(await fs.readText('/Documents/two.txt'), 'a\n');
  // > empties an earlier file that has something in it, >> leaves it as it is, as in bash.
  await fs.writeText('/Documents/keep.txt', 'kept\n');
  await run('echo b >> Documents/keep.txt > Documents/two.txt');
  assert.equal(await fs.readText('/Documents/keep.txt'), 'kept\n');
  assert.equal(await fs.readText('/Documents/two.txt'), 'b\n');
  await run('echo c > Documents/keep.txt >> Documents/two.txt');
  assert.equal(await fs.readText('/Documents/keep.txt'), '');
  assert.equal(await fs.readText('/Documents/two.txt'), 'b\nc\n');
});

test('W27-P2 (redirects): a>b, 2>, a trailing > and < are redirected or refused in words, never printed as text', async () => {
  const { fs, run, lines } = await desktop();
  await run('cd Documents');
  // No spaces, and the redirect before the words: redirected, as in bash.
  assert.deepEqual(await run('echo a>b.txt'), []);
  assert.equal(await fs.readText('/Documents/b.txt'), 'a\n');
  assert.deepEqual(await run('echo more>>b.txt'), []);
  assert.equal(await fs.readText('/Documents/b.txt'), 'a\nmore\n');
  assert.deepEqual(await run('> c.txt echo first words'), []);
  assert.equal(await fs.readText('/Documents/c.txt'), 'first words\n');
  assert.deepEqual(await run('echo x 1> d.txt'), []);
  assert.equal(await fs.readText('/Documents/d.txt'), 'x\n');
  // A number joined to a word is part of the word: echo a2>e.txt writes "a2".
  await run('echo a2>e.txt');
  assert.equal(await fs.readText('/Documents/e.txt'), 'a2\n');
  // A redirect alone makes the file empty.
  assert.deepEqual(await run('> empty.txt'), []);
  assert.equal(await fs.readText('/Documents/empty.txt'), '');
  // What is not done here is refused, and nothing is written or printed as text.
  const refused = async (line: string, words: RegExp) => {
    const out = await lines(line);
    assert.equal(out.length, 1, `${line}: ${JSON.stringify(out)}`);
    assert.equal(out[0].kind, 'err', line);
    assert.match(out[0].text, words, line);
  };
  await refused('echo hi >', /> needs a file name after it/);
  await refused('echo hi >>', />> needs a file name after it/);
  await refused('echo hi > ; echo after', /> needs a file name after it/);
  await refused('echo hi 2> err.txt', /2> is not supported here: only > and >> are/);
  await refused('echo hi 2>&1', /2>&1 is not supported here/);
  await refused('echo hi &> err.txt', /&> is not supported here/);
  await refused('echo hi >& err.txt', />& is not supported here/);
  await refused('cat < b.txt', /< \(reading a file in\) is not supported here/);
  assert.equal(await fs.stat('/Documents/err.txt'), null);
  // Quoted or escaped, > is a letter as before.
  assert.deepEqual(await run('echo "a > b" a\\>b'), ['a > b a>b']);
  // A command that prints nothing writes an empty file, not one blank line.
  await fs.mkdir('/Documents/none');
  await run('ls none > list.txt');
  assert.equal(await fs.readText('/Documents/list.txt'), '');
  // >| writes over a file, as >.
  await run('echo over >| b.txt');
  assert.equal(await fs.readText('/Documents/b.txt'), 'over\n');
});

test('W27-P2 (help): the help names |, ;, && and || and says what each does', async () => {
  const { run } = await desktop();
  const help = await run('help');
  for (const [op, words] of [['|', /pass what one command prints on to the next/], [';', /run one command, then the next/], ['&&', /only if the one before went well/], ['||', /only if the one before went wrong/]] as const) {
    const line = help.find(l => l.includes(` ${op} `) && words.test(l));
    assert.ok(line, `the help has no line for ${op}: ${JSON.stringify(help)}`);
  }
  // Each example in the help runs as it says.
  const { fs, run: run2 } = await desktop();
  await fs.writeText('/Documents/t.txt', 'text here\n');
  assert.deepEqual(await run2('cd Documents ; ls | grep txt'), ['t.txt']);
  assert.match((await run2('cd folder || mkdir folder')).join(' '), /No such file or directory/);
  assert.ok(await fs.stat('/Documents/folder'), 'mkdir ran after the cd that went wrong');
  assert.deepEqual(await run2('cd folder && pwd'), ['/Documents/folder']);
});

test('W27-P2 (ls -l): "total" is the KB the files take, not how many there are; a date over six months old shows its year', async () => {
  const { fs, run } = await desktop();
  await fs.mkdir('/Documents/sizes');
  await fs.writeText('/Documents/sizes/a.txt', 'x'.repeat(3000));
  await fs.writeText('/Documents/sizes/b.txt', 'y'.repeat(2000));
  await fs.mkdir('/Documents/sizes/inner');
  const long = await run('ls -l Documents/sizes');
  assert.equal(long[0], 'total 5', JSON.stringify(long));
  assert.equal((await run('ls -lh Documents/sizes'))[0], 'total 4.9 KB');
  // A file named alone has no total, as in ls.
  assert.ok(!(await run('ls -l Documents/sizes/a.txt')).some(l => l.startsWith('total')));
  // Dates: the time within the last six months; the year (and no time) for older, or for a date well ahead.
  const now = Date.UTC(2026, 11, 26, 12, 0);
  const lastYear = lsDate(Date.UTC(2025, 11, 26, 5, 10), now);
  assert.match(lastYear, /2025/);
  assert.doesNotMatch(lastYear, /\d\d:\d\d/);
  const recent = lsDate(Date.UTC(2026, 9, 1, 5, 10), now);
  assert.match(recent, /\d\d:\d\d/);
  assert.doesNotMatch(recent, /2026/);
  assert.match(lsDate(Date.UTC(2027, 5, 1), now), /2027/);
  assert.equal(lsDate(0, now), '');
  // ls -l itself: with this device's clock a year on, the files made today show their year.
  const real = Date.now;
  const made = new Date().getFullYear();
  Date.now = () => real() + 400 * 86400000;
  try {
    const later = await run('ls -l Documents/sizes');
    assert.ok(later.slice(1).every(l => l.includes(String(made))), JSON.stringify(later));
  } finally {
    Date.now = real;
  }
});

test('W27-P2 (ls into a pipe): ls passes folder names on without the / it shows on screen', async () => {
  const { fs, run } = await desktop();
  assert.ok((await run('ls')).includes('Documents/'), 'on screen the / stays');
  assert.deepEqual(await run('ls | grep Doc'), ['Documents']);
  assert.deepEqual(await run('ls | grep /'), []);
  await run('ls > Documents/list.txt');
  assert.equal(await fs.readText('/Documents/list.txt'), 'Desktop\nDocuments\nMusic\nPictures\nVideos\n');
});

test('W27-P2 (empty pipe): a command that passes nothing on gives nothing, not one blank line', async () => {
  const { fs, run, lines } = await desktop();
  await fs.mkdir('/Documents/emptydir');
  await fs.writeText('/Documents/empty.txt', '');
  assert.deepEqual(await run('ls Documents/emptydir | cat'), []);
  assert.deepEqual(await run('ls Documents/emptydir | head'), []);
  assert.deepEqual(await run('ls Documents/emptydir | tail -n 3'), []);
  assert.deepEqual(await run('ls Documents/emptydir | grep -v x'), []);
  assert.deepEqual(await run('grep -v x Documents/empty.txt'), []);
  assert.deepEqual((await run('ls Documents/emptydir | grep -c x')).map(s => s.trim()), ['0']);
  assert.deepEqual((await run('ls Documents/emptydir | wc -l')).map(s => s.trim()), ['0']);
  // A name that matches nothing: ls says so, and cat after it prints no blank line.
  const none = await lines('ls Documents/nothing* | cat');
  assert.equal(none.length, 1, JSON.stringify(none));
  assert.equal(none[0].kind, 'err');
  // An empty line that was printed is still passed on.
  assert.deepEqual(await run('echo | cat'), ['']);
});

test('W27-P2 (two names): du and tree take each name given, and cd with two names is refused', async () => {
  const { fs, sh, run, lines } = await desktop();
  await fs.mkdir('/Documents/a');
  await fs.mkdir('/Music/b');
  await fs.writeText('/Documents/a/one.txt', 'x'.repeat(2048));
  await fs.writeText('/Music/b/two.txt', 'y'.repeat(4096));
  assert.deepEqual(await run('du Documents Music'), ['2\tDocuments', '4\tMusic']);
  const tree = await run('tree Documents Music');
  for (const name of ['Documents', 'one.txt', 'Music', 'two.txt']) assert.ok(tree.some(l => l.endsWith(name)), `${name} not in ${JSON.stringify(tree)}`);
  assert.equal(tree.filter(l => /director/.test(l)).length, 2, 'a summary for each');
  // One name, and none, are as before.
  assert.deepEqual(await run('du Music'), ['4\tMusic']);
  assert.equal((await run('cd Documents; du')).at(-1), '2\t.');
  await run('cd /');
  const cd = await lines('cd Documents Music');
  assert.deepEqual(cd, [{ text: 'bash: cd: too many arguments', kind: 'err' }]);
  assert.equal(sh.cwd, '/', 'cd went nowhere');
  assert.deepEqual(await run('cd Documents && pwd'), ['/Documents']);
});

test('W27-P2 (Tab): Tab completes inside an open quote, and offers commands after | ; && and ||', async () => {
  const { fs, sh, run } = await desktop();
  await fs.writeText('/Documents/Tom & Jerry.txt', 'cat and mouse\n');
  await fs.writeText("/Documents/it's.txt", 'quoted\n');
  await fs.mkdir('/Documents/My Folder');
  await fs.writeText('/Documents/My Folder/inside.txt', 'in here\n');
  await run('cd Documents');
  // Inside "...": the name is completed in the quote, and a file's quote is closed.
  const tom = await sh.complete('cat "Tom');
  assert.equal(tom.line, 'cat "Tom & Jerry.txt" ');
  assert.deepEqual(await run(tom.line), ['cat and mouse']);
  // Inside '...', a ' in the name is closed, escaped and opened again.
  const its = await sh.complete("cat 'it");
  assert.equal(its.line, "cat 'it'\\''s.txt' ");
  assert.deepEqual(await run(its.line), ['quoted']);
  // A folder stays open for the next Tab.
  const folder = await sh.complete('cat "My F');
  assert.equal(folder.line, 'cat "My Folder/');
  const inside = await sh.complete(folder.line + 'in');
  assert.equal(inside.line, 'cat "My Folder/inside.txt" ');
  assert.deepEqual(await run(inside.line), ['in here']);
  // After | ; && and ||, the word is a command.
  assert.equal((await sh.complete('ls | gr')).line, 'ls | grep ');
  assert.equal((await sh.complete('ls ; who')).line, 'ls ; whoami ');
  assert.equal((await sh.complete('ls&&pw')).line, 'ls&&pwd ');
  assert.equal((await sh.complete('ls || hostn')).line, 'ls || hostname ');
  assert.deepEqual((await sh.complete('ls | h')).choices, ['head', 'help', 'history', 'hostname']);
  // The word after the command is still a file, and so is a redirect's.
  assert.equal((await sh.complete('ls | grep x To')).line, 'ls | grep x Tom\\ \\&\\ Jerry.txt ');
  assert.equal((await sh.complete('echo hi > Tom')).line, 'echo hi > Tom\\ \\&\\ Jerry.txt ');
  assert.equal((await sh.complete('echo hi >Tom')).line, 'echo hi >Tom\\ \\&\\ Jerry.txt ');
  // As before: the first word, and an escaped space.
  assert.equal((await sh.complete('gre')).line, 'grep ');
  assert.equal((await sh.complete('cat My\\ F')).line, 'cat My\\ Folder/');
});
