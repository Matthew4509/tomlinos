// Forms while their save is on its way: the boxes are locked (so nothing typed then is wiped by the redraw after the
// save) and put back as they were afterwards; My Projects saves only the fields changed and refuses a project that is
// gone; a New message sees an attachment swapped for another, and a changed message after a lost reply is sent as a
// new one. The in-app halves (each form locked while its save is held) are in test/browser-p2a-x-forms.mjs.
// Run: node --test test/p2a-x-forms.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { formBusy } from '../src/shell/formbusy.ts';
import { editedFields, patchProject } from '../src/apps/projects.ts';
import { draftSnapshot, SendIds } from '../src/apps/mail/compose.ts';
import type { Project } from '../src/apps/projects/data.ts';
import { HeldStore } from './p2a-held-save.ts';

/** A form of plain objects shaped like the page's boxes, enough for formBusy. */
function fakeForm() {
  const box = (tagName: string, type = '') => ({ tagName, type, readOnly: false, disabled: false, value: '' });
  const name = box('INPUT', 'text');
  const notes = box('TEXTAREA');
  const tick = box('INPUT', 'checkbox');
  const pick = box('SELECT');
  const already = box('INPUT', 'text');
  already.readOnly = true;
  const attrs = new Map<string, string>();
  const root = {
    querySelectorAll: () => [name, notes, tick, pick, already],
    setAttribute: (k: string, v: string) => void attrs.set(k, v),
    removeAttribute: (k: string) => void attrs.delete(k),
  };
  return { root: root as unknown as ParentNode, name, notes, tick, pick, already, attrs };
}

test('formBusy: text boxes go read-only and ticks and lists are switched off while a save runs, then are put back', () => {
  const f = fakeForm();
  const button = { disabled: false } as HTMLButtonElement;
  const unlock = formBusy(f.root, [button]);
  assert.equal(f.name.readOnly, true);
  assert.equal(f.notes.readOnly, true);
  assert.equal(f.tick.disabled, true);
  assert.equal(f.pick.disabled, true);
  assert.equal(button.disabled, true);
  assert.equal(f.attrs.get('aria-busy'), 'true');
  unlock();
  assert.equal(f.name.readOnly, false);
  assert.equal(f.notes.readOnly, false);
  assert.equal(f.tick.disabled, false);
  assert.equal(f.pick.disabled, false);
  assert.equal(button.disabled, false);
  assert.equal(f.already.readOnly, true, 'a box that was read-only before stays so');
  assert.equal(f.attrs.has('aria-busy'), false);
  unlock();
  assert.equal(f.name.readOnly, false, 'a second unlock changes nothing');
});

test('a form held mid-save: its boxes stay locked until the save is done, so typing then cannot be wiped', async () => {
  const store = new HeldStore();
  const fs = new FileSystem(store);
  await fs.list('/');
  const f = fakeForm();
  f.name.value = 'Ann';
  store.hold();
  const unlock = formBusy(f.root);
  const saving = fs.writeText('/Documents/card.txt', f.name.value).finally(unlock);
  await store.waiting();
  assert.equal(f.name.readOnly, true, 'the box takes no typing while the save is held');
  await store.release();
  await saving;
  assert.equal(f.name.readOnly, false, 'the box takes typing again once saved');
  assert.equal(await fs.readText('/Documents/card.txt'), 'Ann');
});

// ---- My Projects -------------------------------------------------------------------------------------------------

const proj = (over: Partial<Project> = {}): Project => ({ uid: 'p1', name: 'Site', site: 'a.example', notes: 'n', focus: false, finished: false, created: 1, ...over });

test('My Projects: Save sends only the fields changed in the form, so another window\'s change to the others is kept', () => {
  const opened = proj();
  assert.deepEqual(editedFields(opened, { name: 'Site', site: 'a.example', notes: 'new notes' }), { notes: 'new notes' });
  assert.deepEqual(editedFields(opened, { name: '  Site 2 ', site: 'a.example ', notes: 'n' }), { name: 'Site 2' });
  // Another window changed the site meanwhile: patching only the notes keeps its site.
  const now = [proj({ site: 'b.example' })];
  const after = patchProject(now, 'p1', editedFields(opened, { name: 'Site', site: 'a.example', notes: 'mine' }));
  assert.equal(after[0].site, 'b.example');
  assert.equal(after[0].notes, 'mine');
});

test('My Projects: saving a project deleted in another window says so instead of quietly saving nothing', () => {
  assert.throws(() => patchProject([proj({ uid: 'other' })], 'p1', { notes: 'x' }), /deleted|not there/i);
});

// ---- New message -------------------------------------------------------------------------------------------------

test('New message: swapping one attachment for another (same count) counts as a change', () => {
  const fields = ['to@example.com', '', '', 'Hi', 'text'];
  const a = draftSnapshot(fields, [{ name: 'a.pdf', data: new Uint8Array(10) }]);
  const b = draftSnapshot(fields, [{ name: 'b.pdf', data: new Uint8Array(10) }]);
  const c = draftSnapshot(fields, [{ name: 'a.pdf', data: new Uint8Array(11) }]);
  assert.notEqual(a, b);
  assert.notEqual(a, c);
  assert.equal(a, draftSnapshot(fields, [{ name: 'a.pdf', data: new Uint8Array(10) }]));
});

test('New message: Send again unchanged after a lost reply uses the same id; changed, it is a new message with a new id', () => {
  const ids = new SendIds();
  const first = ids.idFor('to a, text 1');
  assert.equal(ids.idFor('to a, text 1'), first, 'a retry of the same message is never sent twice');
  const edited = ids.idFor('to a and b, text 1');
  assert.notEqual(edited, first, 'the edited message must not be answered with the first one\'s success');
  assert.equal(ids.idFor('to a and b, text 1'), edited);
});
