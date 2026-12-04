// Audit round 3, unit "tools": Calculator, My Projects, RISC-V Studio and Terminal, run against the real modules (no
// copies of their code). P0 tests fail now and pass once fixed; P1 and P2 tests are marked todo, so the suite reports them
// without failing. The window-level steps are in test/browser-audit3-tools.mjs.
// Run: node --test test/audit3-tools.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { StoreError, type StoreOp, type StoreRecord } from '../src/store/store.ts';
import { recordFile } from '../src/shell/recordfile.ts';
import { protectedReason } from '../src/shell/actions.ts';
import { Calculator, emptySheet, evaluate, type Op } from '../src/apps/calculator/model.ts';
import { PROJECTS_PATH, cleanSettings, entryFrom, parseProjects, readSettings, writeProjects, writeSettings, saveSettings } from '../src/apps/projects/data.ts';
import { assemble } from '../src/apps/riscv/rv32i.ts';
import { Machine as RvMachine } from '../src/apps/riscv/machine.ts';
import { TerminalShell, type Machine } from '../src/apps/terminal/shell.ts';
import { makeTrainingMachine } from '../src/apps/terminal/training.ts';

// ---- helpers ------------------------------------------------------------------------------------------------------

/** Presses keys on the real Calculator model, as the keypad does: digits and "." one by one, + − × ÷, =, ±. */
function keys(seq: string): string {
  const c = new Calculator();
  for (const k of seq.split(' ')) {
    if (/^[\d.]+$/.test(k)) for (const d of k) c.digit(d);
    else if (k === '=') c.equals();
    else if (k === '±') c.negate();
    else c.operator(k as Op);
  }
  return c.display;
}

/** A desktop terminal over an in-memory store; rm only records what it was asked to bin (and removes it). */
function desktop(store = new MemoryStore()) {
  const fs = new FileSystem(store);
  const binned: string[][] = [];
  const machine: Machine = {
    fs, user: 'sam', host: 'tomlinos', home: '/', pretend: false, protectedReason,
    virtual: { '/etc/os-release': 'ID_LIKE=debian\n' },
    async trash(paths) {
      binned.push(paths);
      await fs.remove([...new Set(paths)]);
      return `Moved ${paths.length} to the Recycle Bin.`;
    },
    async open() {},
  };
  const sh = new TerminalShell(machine, makeTrainingMachine);
  const run = async (line: string) => (await sh.run(line)).map(l => l.text);
  return { fs, sh, run, binned };
}
const names = async (fs: FileSystem, path: string) => (await fs.list(path, true)).map(e => e.name).sort();

// ---- Calculator -----------------------------------------------------------------------------------------------------

test('TOO3-P0-1: decimals that cancel give 0, as every calculator shows (0.1 × 3 − 0.3 showed 5.55111512e-17)', () => {
  assert.equal(keys('0.1 × 3 − 0.3 ='), '0');
  assert.equal(keys('0.1 + 0.2 − 0.3 ='), '0');
  assert.equal(keys('1.1 + 2.2 − 3.3 ='), '0');
});

test('TOO3-P0-1b: the sheet\'s sums give 0 for the same decimals (A1 + B1 − A2 with 0.1, 0.2, 0.3)', () => {
  const data = emptySheet();
  data.values = { A1: '0.1', B1: '0.2', A2: '0.3' };
  data.sums = { R1: { refs: ['A1', 'B1', 'A2'], ops: ['+', '−'] } };
  assert.equal(evaluate(data).get('R1'), 0);
});

test('TOO3-P0-2: a 14-digit number with a decimal keeps its decimal in the next sum (99999999999999.9 − 99999999999999 showed 0.90625)', () => {
  assert.equal(keys('99999999999999.9 − 99999999999999 ='), '0.9');
});

test('TOO3-P1-1: a digit typed after = with no sum starts a new number (5 = 3 showed 53; Windows Calculator shows 3)', { todo: 'P1' }, () => {
  assert.equal(keys('5 = 3'), '3');
});

test('TOO3 guard: precision that already works stays right (0.1 + 0.2, 1 ÷ 3 × 3, overflow is said, ÷ 0 is said)', () => {
  assert.equal(keys('0.1 + 0.2 ='), '0.3');
  assert.equal(keys('1 ÷ 3 × 3 ='), '1');
  assert.equal(keys('1 ÷ 0 ='), "Can't divide by 0");
  assert.equal(keys('2 + 3 × 4 ='), '14');
  const c = new Calculator();
  for (const d of '999999999999999') c.digit(d);
  // 21 numbers of 15 nines: about 1e315, past the largest number a double holds.
  for (let i = 0; i < 20; i++) {
    c.operator('×');
    for (const d of '999999999999999') c.digit(d);
  }
  c.equals();
  assert.equal(c.display, 'Too big');
});

// ---- My Projects ----------------------------------------------------------------------------------------------------

test('TOO3-P0-3: starring one project does not delete the records Projects.json holds that the app cannot read', async () => {
  const fs = new FileSystem(new MemoryStore());
  const hand = [
    { uid: 'a1', name: 'Kept', site: '', notes: 'n'.repeat(25000), focus: false, finished: false, created: 1 },
    { uid: 'b2', title: 'Typed by hand, with title for name', notes: 'important notes' },
    { uid: 'c3', name: '   ', notes: 'a blank name but notes' },
    { uid: 'd4', name: 12345, notes: 'a number for a name' },
    { uid: 'e5', name: 'Other', site: '', notes: '', focus: false, finished: false, created: 2 },
  ];
  await fs.writeText(PROJECTS_PATH, JSON.stringify(hand, null, 1));
  const file = recordFile(fs, PROJECTS_PATH, parseProjects, writeProjects);
  // The star on "Other", as the window does it.
  await file.change(list => list.map(p => (p.uid === 'e5' ? { ...p, focus: true } : p)));
  const after = JSON.parse(new TextDecoder().decode(await fs.readFile(PROJECTS_PATH))) as Array<Record<string, unknown>>;
  const text = JSON.stringify(after);
  for (const kept of ['important notes', 'a blank name but notes', 'a number for a name']) {
    assert.ok(text.includes(kept), `the record holding "${kept}" was deleted from Projects.json by a star click on another project`);
  }
  assert.equal(String(after.find(p => p.uid === 'a1')?.notes).length, 25000, 'long notes typed in by hand were cut to 20,000 letters');
});

test('TOO3-P1-2: two windows saving My Projects settings keep both new buttons (the second silently dropped the first\'s)', async () => {
  const fs = new FileSystem(new MemoryStore());
  await writeSettings(fs, cleanSettings({ actions: ['A', 'B'] }));
  const one = await readSettings(fs, true);
  const two = await readSettings(fs, true);
  await saveSettings(fs, one, { ...one, actions: [...one.actions, 'From window 1'] });
  await saveSettings(fs, two, { ...two, actions: [...two.actions, 'From window 2'] });
  const actions = (await readSettings(fs)).actions;
  assert.ok(actions.includes('From window 1') && actions.includes('From window 2'), `buttons now: ${actions.join(', ')}`);
});

test('TOO3-P2-1: an entry that ends exactly at midnight (23:30 for 0.5 hours) can be booked', { todo: 'P2' }, () => {
  const e = entryFrom({ title: 'Late call', day: '2026-12-31', allDay: false, start: '23:30', hours: '0.5', daily: false, runDays: 0, remind: 0, notes: '' });
  assert.equal(typeof e, 'object', String(e));
});

// ---- RISC-V Studio --------------------------------------------------------------------------------------------------

test('TOO3-P0-4: a program with many labels assembles in about a second, not frozen for tens of seconds', () => {
  // 20,000 labels in a row (about 150 KB of source, well under the 1 MB the Studio opens): 2 s now, 11 s at 40,000;
  // 20,000 data labels before the code: 19 s. The assembler runs on the page's own thread, so the desktop freezes.
  const inRow = Array.from({ length: 20000 }, (_, i) => `l${i}:`).join('\n') + '\nnop\n';
  let t = Date.now();
  assert.equal(assemble(inRow).error, null);
  const a = Date.now() - t;
  const pending = '.data\n' + Array.from({ length: 8000 }, (_, i) => `d${i}:`).join('\n') + '\n.text\n' + 'nop\n'.repeat(8000);
  t = Date.now();
  assert.equal(assemble(pending).error, null);
  const b = Date.now() - t;
  assert.ok(a < 1000 && b < 1000, `labels in a row took ${a} ms; data labels before 8,000 instructions took ${b} ms`);
});

test('TOO3 guard: the processor follows the spec on division by zero, overflow, shifts and sign extension', () => {
  const src = `
    li t0, 7
    div t1, t0, zero      # -1
    divu t2, t0, zero     # all ones
    rem t3, t0, zero      # 7
    li t4, 0x80000000
    li t5, -1
    div t6, t4, t5        # 0x80000000
    rem s1, t4, t5        # 0
    srai s2, t4, 31       # -1
    srli s3, t4, 31       # 1
    li s4, 0xff
    la s5, buf
    sb s4, 0(s5)
    lb s6, 0(s5)          # -1
    lbu s7, 0(s5)         # 255
    sltiu s8, zero, -1    # 1 (immediate sign-extended, then unsigned)
    ebreak
    .data
buf: .word 0
  `;
  const m = new RvMachine();
  assert.equal(m.load(src), null, m.message);
  m.start(0);
  for (let i = 1; i < 50 && m.active; i++) m.frame(i * 16);
  const x = m.cpu.x;
  // t1 t2 t3 t6 s1 s2 s3 s6 s7 s8 = x6 x7 x28 x31 x9 x18 x19 x22 x23 x24
  assert.deepEqual([x[6], x[7], x[28], x[31], x[9], x[18], x[19], x[22], x[23], x[24]], [-1, -1, 7, -0x80000000, 0, -1, 1, -1, 255, 1]);
});

// ---- Terminal -------------------------------------------------------------------------------------------------------

test('TOO3-P0-5: the Terminal does not copy the desktop\'s own System files out (File Explorer refuses; the mail password is in one)', async () => {
  const { fs, run } = desktop();
  await fs.ensureFolder('/System', { hidden: true });
  await fs.writeText('/System/mail.json', '{"email":"a@b.invalid","password":"remembered-mailbox-password","remember":true}', { hidden: true });
  const said = await run('cp /System/mail.json /Documents/m.json');
  await run('cp /System/mail.json /Documents');
  await run('cp -r /System /Documents/S');
  assert.deepEqual(await names(fs, '/Documents'), [], `copied out of System: ${JSON.stringify(await names(fs, '/Documents'))}; said ${JSON.stringify(said)}`);
});

test('TOO3-P0-5b: cat does not print a remembered mailbox password from the System folder to the screen', async () => {
  const { fs, run } = desktop();
  await fs.ensureFolder('/System', { hidden: true });
  await fs.writeText('/System/mail.json', '{"password":"remembered-mailbox-password"}', { hidden: true });
  const out = (await run('cat /System/mail.json')).join('\n');
  assert.ok(!out.includes('remembered-mailbox-password'), 'cat printed the saved password');
});

test('TOO3-P1-3: rm * leaves dot files alone, as bash does (it binned .env with the rest)', { todo: 'P1' }, async () => {
  const { fs, run, binned } = desktop();
  await fs.writeText('/Documents/a.txt', 'a');
  await fs.writeText('/Documents/.env', 'keep');
  await run('cd Documents');
  await run('rm *');
  assert.deepEqual(binned.flat(), ['/Documents/a.txt']);
});

test('TOO3-P1-4: rm R* touches only names that start with a capital R, as bash does (it binned report-old.txt too)', { todo: 'P1' }, async () => {
  const { fs, run, binned } = desktop();
  await fs.writeText('/Documents/Report.txt', 'a');
  await fs.writeText('/Documents/report-old.txt', 'b');
  await run('rm Documents/R*');
  assert.deepEqual(binned.flat(), ['/Documents/Report.txt']);
});

test('TOO3-P1-5: && ; and | are refused, not taken as file names (rm -f old.txt && ls binned a file called "ls")', { todo: 'P1' }, async () => {
  const { fs, run, binned } = desktop();
  await fs.writeText('/Documents/old.txt', 'a');
  await fs.writeText('/Documents/ls', 'keep me');
  await run('cd Documents');
  await run('rm -f old.txt && ls');
  assert.ok(!binned.flat().includes('/Documents/ls'), `binned ${JSON.stringify(binned)}`);
});

test('TOO3-P1-6: mv to a name the desktop refuses leaves the file where it was (it was moved, then left under its old name)', { todo: 'P1' }, async () => {
  const { fs, run } = desktop();
  await fs.writeText('/Documents/a.txt', 'a');
  await fs.mkdir('/Documents/b');
  const said = await run('mv Documents/a.txt Documents/b/x:y.txt');
  assert.ok(said.length > 0, 'an error is said');
  assert.deepEqual(await names(fs, '/Documents'), ['a.txt', 'b'], 'a.txt moved into b although the move was refused');
});

test('TOO3-P2-2: mv a.txt newdir/ (a folder that is not there) is refused, not a rename to a file called newdir', { todo: 'P2' }, async () => {
  const { fs, run } = desktop();
  await fs.writeText('/Documents/a.txt', 'a');
  await run('mv Documents/a.txt Documents/newdir/');
  assert.deepEqual(await names(fs, '/Documents'), ['a.txt']);
});

test('TOO3-P2-3: rm with the same file named twice bins it once', { todo: 'P2' }, async () => {
  const { fs, run, binned } = desktop();
  await fs.writeText('/Documents/a.txt', 'a');
  await run('rm Documents/a.txt Documents/*.txt');
  assert.deepEqual(binned.flat(), ['/Documents/a.txt']);
});

/** A store whose reads fail as an unreachable server does (503) while `down` is set. */
class FlakyStore extends MemoryStore {
  down = false;
  writes = 0;
  override async get(key: string): Promise<StoreRecord | null> {
    if (this.down) throw new StoreError('The desktop\'s server answered with an error (503).', 503);
    return super.get(key);
  }
  override async commit(ops: StoreOp[]): Promise<Record<string, string>> {
    this.writes++;
    return super.commit(ops);
  }
}

test('TOO3 guard: a 503 on a read is never taken as "no such file" and followed by a write (touch, echo >, nano, cp, mkdir)', async () => {
  const store = new FlakyStore();
  const { fs, run } = desktop(store);
  await fs.writeText('/Documents/a.txt', 'a');
  // A fresh shell, so nothing is remembered from the set-up.
  const fresh = desktop(store);
  store.writes = 0;
  store.down = true;
  const said: string[] = [];
  for (const line of ['touch Documents/a.txt', 'echo x > Documents/a.txt', 'echo x >> Documents/a.txt', 'cp Documents/a.txt Documents/b.txt', 'mkdir Documents/n', 'rm Documents/*.txt']) {
    said.push(...(await fresh.run(line)));
  }
  store.down = false;
  assert.equal(store.writes, 0, 'something was written while the server could not be read');
  assert.ok(!said.some(l => /No such file/.test(l)), `a 503 was reported as a missing file: ${said.join(' | ')}`);
  assert.equal(new TextDecoder().decode(await fs.readFile('/Documents/a.txt')), 'a');
  void run;
});

test('TOO3 guard: a path can never climb above the top folder, and nothing goes into System by any spelling', async () => {
  const { fs, run } = desktop();
  await run('cd ../../..');
  assert.deepEqual(await run('pwd'), ['/']);
  await run('echo hi > /SYSTEM/x.txt');
  await run('mkdir -p /system/x');
  await run('touch /System/../System/t.txt');
  const inSystem = (await fs.stat('/System')) ? await names(fs, '/System') : [];
  assert.deepEqual(inSystem.filter(n => /^(x|x\.txt|t\.txt)$/i.test(n)), []);
});
