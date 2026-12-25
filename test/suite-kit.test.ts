// The browser suites' shared frame (test/lib/suite.mjs) prints exactly the lines tools/run-browser-tests.sh reads: the
// last "passed, " line, each "  FAIL <step>" and the "       <reason>" under it, and ends the process with 1 when a
// step failed. No browser is started here.
// Run: node --test test/suite-kit.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const kit = pathToFileURL(join(import.meta.dirname, 'lib', 'suite.mjs')).href;
const run = (code: string) => spawnSync(process.execPath, ['--input-type=module', '-e', `import { eq, ok, suite } from '${kit}';\n${code}`], { encoding: 'utf8' });
const browser = '{ close: async () => {} }';

test('passes and failures are told in the lines the runner reads, and a failure ends the run with 1', () => {
  const r = run(`const { step, finish } = suite();
await step('first', async () => ok(true, 'never'));
await step('second', async () => eq([1, 2], [1, 3], 'the list'));
await step('third', async () => { throw new Error('line one\\nline two'); });
await finish(${browser});`);
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stdout, [
    '  ok   first',
    '  FAIL second',
    '       the list: [1,2] (wanted [1,3])',
    '  FAIL third',
    '       line one',
    '',
    '1 passed, 2 failed:',
    '  second',
    '  third',
    '',
  ].join('\n'));
  // What the runner takes: the last line with "passed, ", and the FAIL lines with the reason under each.
  assert.equal(r.stdout.split('\n').filter(l => /passed, /.test(l)).at(-1), '1 passed, 2 failed:');
  assert.deepEqual(r.stdout.split('\n').filter(l => /^ {2}FAIL|^ {7}/.test(l)), ['  FAIL second', '       the list: [1,2] (wanted [1,3])', '  FAIL third', '       line one']);
});

test('all passed: the closing line, without the list when a suite asks for none, and the run ends with 0', () => {
  const r = run(`const { step, finish } = suite({ listFailures: false });
await step('only', async () => {});
await finish(${browser});`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '  ok   only\n\n1 passed, 0 failed\n');
});
