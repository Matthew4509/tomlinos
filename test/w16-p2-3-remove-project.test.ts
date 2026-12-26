// W16-P2-3 (memo F5): a project made by mistake could not be got rid of, only moved to Finished for good. Now "Remove
// project" hides it: it is kept in Projects.json (marked removed), left out of both lists, the Panel's Focus tile and
// the booking windows, and View > Removed projects puts it back with its calendar entries. Nothing is erased.
// Run: node --test test/w16-p2-3-remove-project.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanProject, newProject, parseProjects, writeProjects } from '../src/apps/projects/data.ts';

const read = (file: string) => readFileSync(join(import.meta.dirname, '..', file), 'utf8');

test('W16-P2-3: a removed project stays in the file, marked removed; put back, the mark is gone', () => {
  const p = newProject('Typo projct', '', 'notes kept');
  const removed = writeProjects([{ ...p, removed: true }], null);
  const back = parseProjects(removed);
  assert.equal(back.length, 1, 'still in the file');
  assert.equal(back[0].removed, true);
  assert.equal(back[0].notes, 'notes kept');
  const restored = writeProjects([{ ...back[0], removed: false }], removed);
  assert.equal(parseProjects(restored)[0].removed, undefined);
  assert.doesNotMatch(restored, /"removed"/, 'the mark is taken off when it is put back');
  assert.equal(cleanProject({ uid: p.uid, name: 'x' })?.removed, undefined, 'a project not removed carries no mark');
});

test('W16-P2-3: My Projects offers Remove project and View > Removed projects with Put back, in plain words', () => {
  const s = read('src/apps/projects.ts');
  assert.match(s, /'Remove project'/);
  assert.match(s, /Removed projects \(\$\{d\.removedCount\?\.\(\) \?\? 0\}\)/);
  assert.match(s, /'Put back'/);
  assert.match(s, /hidden, not erased/);
  // Both lists, the count on Finished, and the booking windows leave removed projects out.
  assert.match(s, /projects\.filter\(p => p\.finished === finished && !p\.removed\)/);
  assert.match(s, /const finishedCount = \(\) => projects\.filter\(p => p\.finished && !p\.removed\)\.length;/);
  assert.match(s, /projects\.filter\(x => !x\.removed && \(!x\.finished \|\| x\.uid === p\?\.uid\)\)/);
});

test('W16-P2-3: the Panel\'s Focus tile leaves removed projects out', () => {
  assert.match(read('src/apps/panel.ts'), /projectList\.filter\(p => p\.focus && !p\.finished && !p\.removed\)/);
});
