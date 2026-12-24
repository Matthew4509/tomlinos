// RISC-V Studio, L12 (round 4 audit, TLS4-P1-3 and the read-input services).
// - Text written a byte at a time (Linux write of one byte, service 11, the TEXT_OUT register) was decoded one byte at
//   a time, so a letter outside plain English (two to four UTF-8 bytes) came out as replacement marks. The bytes are
//   now joined into letters, and a letter cut across two writes is kept until its last byte comes.
// - Services 5 (read a whole number), 8 (read text into memory) and 12 (read one character) faulted with "there is no
//   firmware service". They now work as in RARS and MARS: the program waits, says in plain words what it wants, and
//   goes on once the answer is typed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Machine } from '../src/apps/riscv/machine.ts';

function load(src: string): Machine {
  const m = new Machine();
  assert.equal(m.load(src), null, m.message);
  m.start(0);
  return m;
}
function frames(m: Machine, n = 20, from = 1): Machine {
  for (let i = from; i < from + n && m.active; i++) m.frame(i * 16);
  return m;
}
const run = (src: string) => frames(load(src));
const printed = (m: Machine) => m.output.join('\n');

/* ---------- TLS4-P1-3: UTF-8 written a byte at a time ---------- */

test('TLS4-P1-3: Linux write of one byte at a time shows the letters, not replacement marks', () => {
  // é is 2 bytes, 日 and ✓ are 3 each: 8 writes of one byte.
  const m = run('.text\nmain: la s0, s\n li s1, 8\nnext: li a0, 1\n mv a1, s0\n li a2, 1\n li a7, 64\n ecall\n addi s0, s0, 1\n addi s1, s1, -1\n bnez s1, next\n li a7, 93\n li a0, 0\n ecall\n.data\ns: .string "é日✓"\n');
  assert.equal(m.state, 'halted', m.message);
  assert.equal(printed(m), 'é日✓');
});

test('TLS4-P1-3: a letter split across two Linux writes is joined', () => {
  // "日" is three bytes: write the first two, then the last one.
  const m = run('.text\nmain: li a0, 1\n la a1, s\n li a2, 2\n li a7, 64\n ecall\n li a0, 1\n la a1, s\n addi a1, a1, 2\n li a2, 2\n li a7, 64\n ecall\n li a7, 10\n ecall\n.data\ns: .string "日!"\n');
  assert.equal(printed(m), '日!');
});

test('TLS4-P1-3: service 11 (print a character) a byte at a time joins UTF-8 letters', () => {
  const m = run('.text\nmain: la s0, s\nnext: lbu a0, 0(s0)\n beqz a0, done\n li a7, 11\n ecall\n addi s0, s0, 1\n j next\ndone: li a7, 10\n ecall\n.data\ns: .string "Größe ✓"\n');
  assert.equal(printed(m), 'Größe ✓');
});

test('TLS4-P1-3: plain English through service 11 and mixed services still print as before', () => {
  const m = run('.text\nmain: li a0, 72\n li a7, 11\n ecall\n li a0, 105\n ecall\n li a0, 10\n ecall\n li a0, 42\n li a7, 1\n ecall\n la a0, s\n li a7, 4\n ecall\n li a7, 10\n ecall\n.data\ns: .string " ok é"\n');
  assert.equal(printed(m), 'Hi\n42 ok é');
});

test('TLS4-P1-3: a byte that cannot start or finish a letter shows one replacement mark, and the text after it is kept', () => {
  // 0xC3 starts a two-byte letter; "A" cannot finish it.
  const m = run('.text\nmain: li a0, 0xC3\n li a7, 11\n ecall\n li a0, 65\n ecall\n li a7, 10\n ecall\n');
  assert.equal(printed(m), '\uFFFDA');
});

test('TLS4-P1-3: a letter cut short at the end of the program shows one replacement mark', () => {
  const m = run('.text\nmain: li a0, 0xE6\n li a7, 11\n ecall\n li a7, 10\n ecall\n');
  assert.equal(m.state, 'halted');
  assert.equal(printed(m), '\uFFFD');
});

test('TLS4-P1-3 sibling: the TEXT_OUT register joins UTF-8 bytes on the text screen, one letter to a column', () => {
  const src = [
    '.text', 'main: li t0, 0x80000000', ' li t1, 0x11', ' sw t1, 0(t0)', ' la s0, s',
    'next: lbu t2, 0(s0)', ' beqz t2, done', ' sw t2, 0x18(t0)', ' addi s0, s0, 1', ' j next',
    'done: lw t3, 0x14(t0)', ' li a7, 10', ' ecall', '.data', 's: .string "é日✓x"',
  ].join('\n');
  const m = run(src);
  assert.equal(m.state, 'halted', m.message);
  assert.equal(m.text[0], 'é日✓x');
  assert.equal(m.cursor & 0xff, 4, 'four letters take four columns');
});

/* ---------- Read-input services 5, 8 and 12 ---------- */

test('service 5: the program waits for a whole number, says so in words, and gets it in a0', () => {
  const m = frames(load('.text\nmain: li a7, 5\n ecall\n li a7, 1\n ecall\n li a7, 10\n ecall\n'));
  assert.equal(m.state, 'waiting', m.message);
  assert.ok(m.input, 'the machine asks for input');
  assert.match(m.input!.prompt, /whole number/i);
  frames(m, 10, 30);
  assert.equal(m.state, 'waiting', 'it keeps waiting while nothing is typed');
  assert.equal(m.giveInput('-42'), null);
  frames(m, 10, 50);
  assert.equal(m.state, 'halted', m.message);
  assert.equal(printed(m), '-42\n-42', 'the answer is echoed, then printed by service 1');
});

test('service 5: something that is not a whole number is refused in words and the program keeps waiting', () => {
  const m = frames(load('.text\nmain: li a7, 5\n ecall\n li a7, 1\n ecall\n li a7, 10\n ecall\n'));
  for (const bad of ['', 'twelve', '1.5', '99999999999', '12abc']) {
    const said = m.giveInput(bad);
    assert.ok(said && /whole number/i.test(said), `refused ${JSON.stringify(bad)}: ${said}`);
    assert.equal(m.state, 'waiting');
  }
  assert.equal(m.giveInput('  2147483647 '), null);
  frames(m, 10, 50);
  assert.equal(m.output.at(-1), '2147483647');
});

test('service 8: text is read into memory as fgets does: up to a1 - 1 bytes, a new line if there is room, then a zero', () => {
  const src = '.text\nmain: la a0, buf\n li a1, 16\n li a7, 8\n ecall\n la a0, buf\n li a7, 4\n ecall\n li a7, 10\n ecall\n.data\nbuf: .space 16\nafter: .byte 0x55\n';
  const m = frames(load(src));
  assert.equal(m.state, 'waiting');
  assert.match(m.input!.prompt, /text/i);
  assert.equal(m.giveInput('héllo'), null);
  frames(m, 10, 50);
  assert.equal(m.state, 'halted', m.message);
  assert.equal(printed(m), 'héllo\nhéllo\n', 'echoed, then printed back with its new line');
});

test('service 8: text longer than the space is cut at a1 - 1 bytes, never part way into a letter, and nothing past the space is written', () => {
  const src = '.text\nmain: la a0, buf\n li a1, 5\n li a7, 8\n ecall\n li a7, 10\n ecall\n.data\nbuf: .space 5\nafter: .byte 0x55\n';
  const m = frames(load(src));
  assert.equal(m.giveInput('abcé日'), null);
  frames(m, 10, 50);
  const at = m.assembled!.labels.buf - 0x00010000;
  const bytes = Array.from(m.program.slice(at, at + 6));
  // "abc" is 3 bytes, é would make 5: it does not fit in 4, so it is left out whole.
  assert.deepEqual(bytes, [0x61, 0x62, 0x63, 0, 0, 0x55]);
});

test('service 8: a1 of 1 writes only the zero; a1 below 1 writes nothing and does not wait', () => {
  const one = frames(load('.text\nmain: la a0, buf\n li a1, 1\n li a7, 8\n ecall\n li a7, 10\n ecall\n.data\nbuf: .byte 9, 9\n'));
  assert.equal(one.state, 'halted', 'nothing to read into, so no wait');
  const at = one.assembled!.labels.buf - 0x00010000;
  assert.deepEqual(Array.from(one.program.slice(at, at + 2)), [0, 9]);
  const none = frames(load('.text\nmain: la a0, buf\n li a1, 0\n li a7, 8\n ecall\n li a7, 10\n ecall\n.data\nbuf: .byte 9\n'));
  assert.equal(none.state, 'halted');
  assert.equal(none.program[none.assembled!.labels.buf - 0x00010000], 9);
});

test('service 8: a buffer outside memory faults in words before anything is asked', () => {
  const m = frames(load('.text\nmain: li a0, 0x00500000\n li a1, 8\n li a7, 8\n ecall\n li a7, 10\n ecall\n'));
  assert.equal(m.state, 'fault', m.message);
  assert.equal(m.input, null);
  assert.match(m.message, /service 8 .*memory/);
});

test('service 12: one character is read into a0; a letter outside plain English comes as its UTF-8 bytes, one per call', () => {
  const src = '.text\nmain: li a7, 12\n ecall\n mv s0, a0\n li a7, 12\n ecall\n mv s1, a0\n li a7, 1\n mv a0, s0\n ecall\n li a0, 32\n li a7, 11\n ecall\n mv a0, s1\n li a7, 1\n ecall\n li a7, 10\n ecall\n';
  const m = frames(load(src));
  assert.equal(m.state, 'waiting');
  assert.match(m.input!.prompt, /one character/i);
  assert.ok(m.giveInput('ab'), 'two characters are refused');
  assert.equal(m.giveInput('é'), null);
  frames(m, 10, 50);
  assert.equal(m.state, 'halted', m.message);
  assert.equal(m.output.at(-1), '195 169', 'é is 0xC3 0xA9, the second byte without asking again');
});

test('service 12: a character read byte by byte and printed with service 11 comes back the same', () => {
  const m = frames(load('.text\nmain: li s0, 3\nnext: li a7, 12\n ecall\n li a7, 11\n ecall\n addi s0, s0, -1\n bnez s0, next\n li a7, 10\n ecall\n'));
  assert.equal(m.giveInput('日'), null);
  frames(m, 10, 50);
  assert.equal(m.state, 'halted', 'the three bytes of 日 are read with one question');
  assert.equal(printed(m), '日\n日', 'echoed, then printed back');
});

test('input: Pause keeps the question, and Run again waits for it; Step does not run past it', () => {
  const m = frames(load('.text\nmain: li a7, 5\n ecall\n li a7, 1\n ecall\n li a7, 10\n ecall\n'));
  m.pause();
  assert.equal(m.state, 'paused');
  m.start(2000);
  assert.equal(m.state, 'waiting');
  assert.ok(m.input);
  m.pause();
  const said = m.step(3000);
  assert.match(said + m.message, /waiting|type/i);
  assert.ok(m.input, 'still asking');
  m.start(4000);
  assert.equal(m.giveInput('7'), null);
  frames(m, 10, 300);
  assert.equal(m.output.at(-1), '7');
});

test('input: no answer is taken when nothing is asked, and power-on forgets the question', () => {
  const m = frames(load('.text\nmain: li a7, 5\n ecall\n li a7, 10\n ecall\n'));
  m.powerOn();
  assert.equal(m.input, null);
  assert.ok(m.giveInput('5'), 'refused: the program is not asking');
});

test('Help > Services lists 5, 8 and 12', async () => {
  const { SERVICES } = await import('../src/apps/riscv/machine.ts');
  for (const n of [5, 8, 12]) assert.ok(SERVICES.some(([k]) => k === n), `service ${n}`);
});
