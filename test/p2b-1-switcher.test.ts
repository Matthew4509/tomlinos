// The Alt+` window switcher never shows over the lock screen: it sits under the lock layer, and it closes when the lock
// comes on (it lists window titles). The behaviour in a real Chrome: test/browser-p2b-1-switcher.mjs.
// Run: node --test test/p2b-1-switcher.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const css = readFileSync(join(root, 'public/style.css'), 'utf8');
const z = (selector: string) => {
  const at = css.indexOf(`${selector} {`);
  assert.ok(at >= 0, selector);
  const rule = css.slice(at, css.indexOf('}', at));
  return Number(/z-index:\s*(\d+)/.exec(rule)?.[1]);
};

test('the switcher sits under the lock layer', () => {
  assert.ok(z('.switcher') < z('#layer-lock'), `switcher ${z('.switcher')} vs lock ${z('#layer-lock')}`);
});

test('the switcher closes when the lock comes on', () => {
  const keys = readFileSync(join(root, 'src/shell/keys.ts'), 'utf8');
  assert.match(keys, /lockChanged\.on\(locked => \{\s*if \(locked\) finishSwitch\(false\);/);
});
