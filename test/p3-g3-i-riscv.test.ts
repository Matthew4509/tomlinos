// L8 (browser suite audit4-l12-riscv, "UTF-8 written one byte at a time with Linux write shows the letters", flaky):
// the suite read "é\n�", which is not this program's output at all but the one before it (service 12 read é and
// printed its first byte). The bytes are joined into letters correctly (test/audit4-l12-riscv.test.ts runs the same
// program on the machine). What was wrong: after F5 the Studio drew nothing until its first animation frame, so for
// that time the badge still said ENDED and Output still held the last run's text; a person, or the suite waiting for
// ENDED, took them for this run's. Run now shows the new run at once. The Studio needs a page (canvas, editor), so this
// checks its run step in the source.
// Run: node --test test/p3-g3-i-riscv.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/apps/riscv.ts', import.meta.url), 'utf8');

test('L8: Run draws the badge, Output and screen of the new run before its first frame', () => {
  const at = src.indexOf('  private run(): void {');
  assert.ok(at > 0, 'run() is there');
  const body = src.slice(at, src.indexOf('\n  }', at));
  const started = body.indexOf('this.machine.start(');
  const drawn = body.indexOf('this.refresh();');
  const looped = body.indexOf('this.loop();');
  assert.ok(started > 0 && looped > started, 'run starts the machine, then the frames');
  assert.ok(drawn > started && drawn < looped, 'nothing is drawn between starting the machine and its first frame');
});

test('L8: refresh draws the screen, Output and the badge', () => {
  const at = src.indexOf('  private refresh(): void {');
  const body = src.slice(at, src.indexOf('\n  }', at));
  for (const call of ['this.drawScreen();', 'this.drawPanel();', 'this.showState();']) assert.ok(body.includes(call), call);
});
