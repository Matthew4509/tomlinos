// W21-P2-1 (Task Manager walk): the grace time before "End now" is measured on a clock that never steps back.
// Run: node --test test/w21-p2-1-grace-clock.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closeClock } from '../src/apps/taskmanager.ts';

test('W21-P2-1: a clock put back an hour during a close does not hold End now back for an hour', async () => {
  const real = Date.now;
  let wall = real();
  Date.now = () => wall;
  try {
    const clock = closeClock();
    const closing = {};
    assert.equal(clock.overdue(closing), false, 'not straight away');
    wall -= 3600_000; // the computer's clock is corrected an hour back
    await new Promise(r => setTimeout(r, 1700));
    assert.equal(clock.overdue(closing), true, 'the grace time has passed');
  } finally {
    Date.now = real;
  }
});
