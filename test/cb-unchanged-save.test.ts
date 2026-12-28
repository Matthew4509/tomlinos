// Write and Photo Editor answer "No changes to save" only when the copy on disk is still the one the window has: a
// file deleted, moved or saved over from somewhere else since goes through Save, which asks whether to put it back
// or replace the other (shell/savefile.ts). The windows need a browser, so this checks how the two are put together.
// Run: node --test test/cb-unchanged-save.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/** The lines from the "No changes to save" answer back to the start of the save function. */
function guardOf(file: string, start: string): string {
  const src = readFileSync(new URL(`../src/apps/${file}`, import.meta.url), 'utf8');
  const from = src.indexOf(start);
  assert.ok(from >= 0, `${file}: ${start}`);
  return src.slice(from, src.indexOf('No changes to save', from));
}

for (const [app, file, start] of [['Write (CB30)', 'write.ts', 'const save = async ()'], ['Photo Editor (CB57)', 'photoedit.ts', 'async function save()']] as const) {
  test(`${app}: an unchanged window looks at the file on disk before saying there is nothing to save`, () => {
    const guard = guardOf(file, start);
    assert.match(guard, /const there = await shell\.fs\.stat\((file\.)?path\)\.catch\(\(\) => null\);/, 'the file is looked up');
    assert.match(guard, /if \(there && \(!file\.openedId \|\| there\.id === file\.openedId\)\) \{\s*shell\.toast\(/, 'only the copy the window has counts as unchanged');
  });
}
