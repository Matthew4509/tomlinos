// Save as with Replace replaces only the copy the person agreed to replace: a save made to that file after the Replace
// question (while another question, such as "Layers are not kept", is still open) is asked about, never written over
// without a word. Photo Editor, Mail's Save attachment, the AI chat's Save a copy, CAD Draft's DWG output and
// Calendar's export all write through docwindow's writeChosen with the id pickSave gave.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { writeChosen } from '../src/shell/docwindow.ts';
import type { Shell } from '../src/shell/types.ts';

const bytes = (s: string) => new TextEncoder().encode(s);
const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const shellWith = (fs: FileSystem, answers: boolean[]) => {
  const asked: string[] = [];
  const shell = { fs, dialogs: { confirm: async (o: { text: string }) => (asked.push(o.text), answers.shift() ?? false) } } as unknown as Shell;
  return { shell, asked };
};

test('Replace with the id taken at the question: a save made since is asked about, and "No" keeps it', async () => {
  const inner = new MemoryStore();
  const fs = new FileSystem(inner);
  await fs.writeText('/Pictures/race.png', 'white');
  // The picker's Replace question: the copy there then.
  const agreed = (await fs.stat('/Pictures/race.png'))!;
  // Another tab saves race.png while this one is still asking about layers.
  await new FileSystem(inner).writeText('/Pictures/race.png', 'red from the other tab');
  const { shell, asked } = shellWith(fs, [false]);
  assert.equal(await writeChosen(shell, { path: '/Pictures/race.png', replace: true, id: agreed.id }, bytes('green, flat')), null);
  assert.equal(asked.length, 1, 'the person was not asked');
  assert.match(asked[0], /changed after you opened it/);
  assert.equal(await fs.readText('/Pictures/race.png'), 'red from the other tab');
});

test('Replace with nothing saved since writes without a second question', async () => {
  const inner = new MemoryStore();
  const fs = new FileSystem(inner);
  await fs.writeText('/Pictures/race.png', 'white');
  const agreed = (await fs.stat('/Pictures/race.png'))!;
  const { shell, asked } = shellWith(fs, []);
  assert.ok(await writeChosen(shell, { path: '/Pictures/race.png', replace: true, id: agreed.id }, bytes('green')));
  assert.equal(asked.length, 0);
  assert.equal(await fs.readText('/Pictures/race.png'), 'green');
});

test('PHO4-P0-2: Photo Editor Save as keeps the id pickSave gave and writes with it (no "replace whatever is there")', () => {
  const s = src('apps/photoedit.ts');
  // Save as is the document window's pickTarget (shell/docwindow.ts), which writes the target through writeChosen.
  const saveAs = s.slice(s.indexOf('async function pickPictureTarget('), s.indexOf('async function overOpenedOk('));
  assert.match(saveAs, /let id = target\.id;/, 'Save as drops target.id');
  assert.match(saveAs, /id = existing\?\.id;/, 'the name given its ending again does not take the id of the file there');
  assert.match(saveAs, /return \{ path: dest, replace, id \};/);
  assert.doesNotMatch(s, /'any'/, "a write that replaces whatever is there is still offered");
  assert.match(s, /pickTarget: \(\) => pickPictureTarget\(\),/);
  assert.match(src('shell/docwindow.ts'), /const entry = await writeChosen\(shell, chosen, snap\.bytes, ask\);/);
});

test('siblings: Mail, the AI chat, the DWG output and the Calendar export write a Replace through writeChosen', () => {
  for (const file of ['apps/mail.ts', 'apps/aichat/agentpane.ts', 'apps/cad/dwg/app.ts', 'apps/calendar.ts']) {
    const s = src(file);
    assert.match(s, /writeChosen\(shell, /, `${file} does not use writeChosen`);
    assert.doesNotMatch(s, /writeFile\([^;]*replac\w* \? \{\} : \{ mustBeNew: true \}\)/, `${file} still replaces whatever is there`);
  }
});

test('PHO4-P1-1: a JPEG named .jfif counts as a picture for Pictures and Photo Editor, shown as a JPEG', async () => {
  const { fileTypeOf } = await import('../src/shell/filetypes.ts');
  const { mediaTypeOf } = await import('../src/core/media.ts');
  assert.ok(fileTypeOf('camera.jfif').apps.includes('photos'), 'Pictures leaves out .jfif');
  assert.equal(fileTypeOf('camera.jfif').label, fileTypeOf('camera.jpg').label);
  assert.equal(mediaTypeOf('CAMERA.JFIF'), 'image/jpeg');
  assert.match(src('apps/photoedit.ts'), /const OPEN_EXTS = \[[^\]]*'jfif'/, "Photo Editor's Open list leaves out .jfif");
});
