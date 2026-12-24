// Photo Editor: an adjustment or filter window shows its preview on the layer itself, so no recovery copy is kept while
// one is open (a copy then could hold a change that was never applied, with no undo step to take it away).
//   node --test test/photoedit-recovery-preview.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync('src/apps/photoedit.ts', 'utf8');

test('the recovery copy waits while a preview window is open', () => {
  const opts = src.slice(src.indexOf('createRecovery(shell, app.signal, {'), src.indexOf('let zoom = 1;'));
  assert.match(opts, /canKeep: \(\) => !previewing,/);
});

test('Adjust and Filter windows mark the preview for as long as they are open, even if they fail', () => {
  for (const [name, call] of [['runAdjust', 'await adjust('], ['runFilter', 'await runFilterWindow(']]) {
    const at = src.indexOf(`const ${name} = async`);
    const body = src.slice(at, src.indexOf('\n  };', at));
    const on = body.indexOf('previewing = true;');
    assert.ok(on > 0 && on < body.indexOf(call), `${name}: marked before the window opens`);
    assert.match(body.slice(body.indexOf(call)), /\} finally \{\s+previewing = false;/, `${name}: cleared when it closes`);
  }
});
