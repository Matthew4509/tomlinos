// pickSave's `unique` option: the Save window starts on a name not yet taken in its folder, so no save flow lists the
// folder and makes the name unique by itself any more.
// Run: node --test test/p3-g3-g-cross-app.test.ts
import './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { startingName } = await import('../src/shell/filepicker.ts');
type Fs = import('../src/shell/types.ts').Shell['fs'];

const fsWith = (names: string[] | null) => ({
  async list(folder: string) {
    if (!names) throw new Error(`no folder ${folder}`);
    return names.map(name => ({ name }));
  },
}) as unknown as Fs;

test('with unique, the starting name is one not taken there; without it, or when the folder cannot be read, as given', async () => {
  const base = { title: 'Save', folder: '/Documents', name: 'Plan.pdf' };
  assert.equal((await startingName({ fs: fsWith(['plan.PDF', 'Plan (2).pdf']) }, { ...base, unique: true })).name, 'Plan (3).pdf');
  assert.equal((await startingName({ fs: fsWith(['Other.pdf']) }, { ...base, unique: true })).name, 'Plan.pdf');
  assert.equal((await startingName({ fs: fsWith(['Plan.pdf']) }, base)).name, 'Plan.pdf', 'not asked for');
  assert.equal((await startingName({ fs: fsWith(null) }, { ...base, unique: true })).name, 'Plan.pdf', 'folder gone');
});

test('no save flow makes its own unique name for the Save window', () => {
  const files = ['apps/cad.ts', 'apps/cad/dwg/app.ts', 'apps/cad/print-ui.ts', 'apps/calculator.ts', 'apps/calendar.ts', 'apps/photoedit.ts', 'apps/write.ts', 'shell/filepicker.ts'];
  for (const f of files) {
    const src = readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
    for (const call of src.match(/pickSave\(shell, \{[^\n]*/g) ?? []) assert.doesNotMatch(call, /uniqueName\(/, `${f}: ${call}`);
  }
});
