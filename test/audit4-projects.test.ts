// My Projects, audit round 4: the same field saved from two windows is never replaced without a word (the project's
// name, site and notes, and the settings), and a cut-short Projects.json is said in plain words, never saved over.
// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { recordFile } from '../src/shell/recordfile.ts';
import { EditClash, editedFields, patchProject, settleClash } from '../src/apps/projects.ts';
import {
  PROJECTS_PATH, SettingsClash, cleanSettings, mendProjects, newProject, parseProjects, readSettings, saveSettings, writeProjects, writeSettings,
} from '../src/apps/projects/data.ts';

async function projectsFs() {
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder('/Documents');
  return { fs, file: () => recordFile(fs, '/Documents/Projects.json', parseProjects, writeProjects) };
}

test('TLS4-P0-2: two windows editing the same project notes: the later save does not silently replace the earlier one', async () => {
  const { file } = await projectsFs();
  const p = newProject('Word upgrade', '', 'first notes');
  await file().change(l => [...l, p]);
  const openedA = (await file().load())[0];
  const openedB = (await file().load())[0];
  // Window B saves its notes first.
  await file().change(l => patchProject(l, p.uid, editedFields(openedB, { name: openedB.name, site: '', notes: 'B wrote this' })));
  // Window A (opened before) saves its notes: B's text must not vanish without a word.
  let refused = false;
  try {
    await file().change(l => patchProject(l, p.uid, editedFields(openedA, { name: openedA.name, site: '', notes: 'A wrote this' })));
  } catch {
    refused = true;
  }
  const now = (await file().load())[0];
  assert.ok(refused || now.notes.includes('B wrote this'), `notes now ${JSON.stringify(now.notes)}: B's save was lost silently`);
});

test('TLS4-P0-2: the clash names the field and both texts; Keep mine and Keep the other each save what was chosen', async () => {
  const { file } = await projectsFs();
  const p = newProject('Word upgrade', 'old.example', 'first notes');
  await file().change(l => [...l, p]);
  const opened = (await file().load())[0];
  await file().change(l => patchProject(l, p.uid, { name: 'Renamed elsewhere', site: 'new.example', notes: 'theirs' }));
  const mine = editedFields(opened, { name: opened.name, site: 'mine.example', notes: 'mine' });
  const clash = await file().change(l => patchProject(l, p.uid, mine)).then(() => null, (e: unknown) => e);
  assert.ok(clash instanceof EditClash, String(clash));
  assert.deepEqual(clash.clashes.map(c => c.field), ['site', 'notes']);
  assert.equal(clash.clashes[1].theirs, 'theirs');
  assert.equal(clash.clashes[1].mine, 'mine');
  assert.match(clash.message, /site and the notes .*another window/);
  // Keep the other: nothing of the clashing fields is written; the other window's name stays too.
  const theirs = settleClash(mine, clash, 'theirs');
  await file().change(l => patchProject(l, p.uid, theirs));
  let now = (await file().load())[0];
  assert.deepEqual([now.name, now.site, now.notes], ['Renamed elsewhere', 'new.example', 'theirs']);
  // Keep mine: this form's text is saved over the other, the name another window gave is kept.
  await file().change(l => patchProject(l, p.uid, settleClash(mine, clash, 'mine')));
  now = (await file().load())[0];
  assert.deepEqual([now.name, now.site, now.notes], ['Renamed elsewhere', 'mine.example', 'mine']);
});

test('TLS4-P0-2: different fields from two windows are both kept, and the same text typed in both is no clash', async () => {
  const { file } = await projectsFs();
  const p = newProject('Word upgrade', '', 'first notes');
  await file().change(l => [...l, p]);
  const a = (await file().load())[0];
  const b = (await file().load())[0];
  await file().change(l => patchProject(l, p.uid, editedFields(b, { name: 'New name', site: '', notes: 'same' })));
  await file().change(l => patchProject(l, p.uid, editedFields(a, { name: a.name, site: 'site.example', notes: 'same' })));
  const now = (await file().load())[0];
  assert.deepEqual([now.name, now.site, now.notes], ['New name', 'site.example', 'same']);
});

test('TLS4-P0-2 sibling: the same setting changed in two windows is asked about, not taken from the later save', async () => {
  const fs = new FileSystem(new MemoryStore());
  await writeSettings(fs, cleanSettings({ time: '09:00', remind: 0 }));
  const one = await readSettings(fs, true);
  const two = await readSettings(fs, true);
  await saveSettings(fs, one, { ...one, time: '10:00' });
  const clash = await saveSettings(fs, two, { ...two, time: '11:00', day: 'today' }).then(() => null, (e: unknown) => e);
  assert.ok(clash instanceof SettingsClash, String(clash));
  assert.match(clash.message, /default time/);
  assert.equal((await readSettings(fs)).time, '10:00', 'the first window\'s time was replaced');
  // A field only one window changed still merges; the chosen side wins the clash.
  const kept = await saveSettings(fs, two, { ...two, time: '11:00', day: 'today' }, 'theirs');
  assert.deepEqual([kept.time, kept.day], ['10:00', 'today']);
  const mine = await saveSettings(fs, two, { ...two, time: '11:00', day: 'today' }, 'mine');
  assert.equal(mine.time, '11:00');
});

test('TLS4-P1-4: a cut-short Projects.json is said in plain words, naming the file, and is not saved over', async () => {
  const { fs, file } = await projectsFs();
  const cut = '[{"uid":"a1","name":"Whole","site":"","notes":"kept"},{"uid":"b2","name":"Half';
  await fs.writeText(PROJECTS_PATH, cut);
  const error = await file().load().then(() => null, (e: unknown) => e);
  assert.ok(error instanceof Error);
  assert.match(error.message, /Projects\.json.*damaged/);
  assert.doesNotMatch(error.message, /Unexpected|JSON at position/);
  await assert.rejects(file().change(l => [...l, newProject('x', '', '')]));
  assert.equal(await fs.readText(PROJECTS_PATH), cut, 'the damaged file was saved over');
  // What can still be read of it: the whole records.
  assert.deepEqual(mendProjects(cut).map(p => p.name), ['Whole']);
  assert.deepEqual(mendProjects('[{"uid":"a1","name":"Brace } in a \\"name\\"","notes":"{"}, {"uid":"a1","name":"Brace } in a \\"name\\"","notes":"{"}').map(p => p.name), ['Brace } in a "name"']);
});
