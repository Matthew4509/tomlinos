// One document window's file plumbing (src/shell/docwindow.ts): Save and Save as run one after the other, so a Save
// racing a Save as never calls the window's own copy "changed somewhere else"; a file opened while a save is on its way
// keeps its own path, copy id and saved mark; Save replaces only the copy the window read, and asks before a newer one.
// No browser needed. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileChanged } from '../src/fs/errors.ts';
import type { Entry } from '../src/fs/fs.ts';
import { createDocWindow, type DocTarget } from '../src/shell/docwindow.ts';
import type { Shell } from '../src/shell/types.ts';

/** Files in memory, each with a copy id that changes on every write; writes can be held back to race them. */
function fakeShell() {
  const files = new Map<string, { id: string; text: string }>();
  let ids = 0;
  let held: Array<() => void> | null = null;
  const asked: string[] = [];
  const reported: string[] = [];
  const toasts: string[] = [];
  const shell = {
    fs: {
      writeFile: async (path: string, data: Uint8Array, opt: { replacing?: string; mustBeNew?: boolean } = {}) => {
        if (held) await new Promise<void>(go => held!.push(go));
        const now = files.get(path);
        if (opt.mustBeNew && now) throw new Error('already there');
        if (opt.replacing && now && now.id !== opt.replacing) throw new FileChanged(path, now.id);
        const id = `id${++ids}`;
        files.set(path, { id, text: new TextDecoder().decode(data) });
        return { name: path.split('/').pop()!, id, kind: 'file', size: data.length, modified: Date.now() } as Entry;
      },
    },
    dialogs: { confirm: async (q: { title: string }) => (asked.push(q.title), false) },
    report: async (title: string) => void reported.push(title),
    toast: (t: string) => void toasts.push(t),
  } as unknown as Shell;
  return {
    shell, files, asked, reported, toasts,
    hold: () => void (held = []),
    release: async () => {
      const waiting = held ?? [];
      held = null;
      waiting.forEach(go => go());
      await new Promise(r => setTimeout(r, 0));
    },
  };
}

function doc(shell: Shell, o: { text: () => string; target?: DocTarget | null }) {
  const saved: string[] = [];
  const moved: Array<string | null> = [];
  const w = createDocWindow(shell, {
    snapshot: () => ({ bytes: new TextEncoder().encode(o.text()), text: o.text() }),
    saved: snap => void saved.push(snap.text),
    pickTarget: async () => o.target ?? null,
    moved: p => void moved.push(p),
  });
  return { w, saved, moved };
}

const tick = () => new Promise(r => setTimeout(r, 0));

test('a Save racing a Save as runs first, and the Save as is not taken for a change made somewhere else', async () => {
  const f = fakeShell();
  f.files.set('/Documents/a.calc', { id: 'start', text: 'old' });
  let text = 'one';
  const { w, saved } = doc(f.shell, { text: () => text, target: { path: '/Documents/b.calc', replace: false } });
  w.open('/Documents/a.calc', 'start');
  f.hold();
  const first = w.save();
  const second = w.saveAs();
  await tick();
  text = 'two';
  await f.release();
  assert.equal(await first, true);
  // The Save as was held back too, behind the save: release it.
  await f.release();
  assert.equal(await second, true);
  assert.deepEqual(f.asked, [], 'asked about the window’s own save');
  assert.equal(f.files.get('/Documents/a.calc')!.text, 'one');
  assert.equal(f.files.get('/Documents/b.calc')!.text, 'two');
  assert.equal(w.path, '/Documents/b.calc');
  assert.equal(w.openedId, f.files.get('/Documents/b.calc')!.id);
  assert.deepEqual(saved, ['one', 'two']);
});

test('two quick Saves write in turn, the second replacing what the first wrote', async () => {
  const f = fakeShell();
  f.files.set('/a.txt', { id: 'start', text: '' });
  let text = 'one';
  const { w } = doc(f.shell, { text: () => text });
  w.open('/a.txt', 'start');
  const first = w.save();
  text = 'two';
  const second = w.save();
  assert.deepEqual([await first, await second], [true, true]);
  assert.deepEqual(f.asked, []);
  assert.equal(f.files.get('/a.txt')!.text, 'two');
});

test('a file opened while a save is on its way keeps its own path, copy id and saved mark', async () => {
  const f = fakeShell();
  f.files.set('/a.calc', { id: 'a1', text: '' });
  const { w, saved } = doc(f.shell, { text: () => 'sheet a' });
  w.open('/a.calc', 'a1');
  f.hold();
  const saving = w.save();
  await tick();
  w.open('/b.calc', 'b1');
  await f.release();
  assert.equal(await saving, true, 'the save itself finished');
  assert.equal(f.files.get('/a.calc')!.text, 'sheet a');
  assert.equal(w.path, '/b.calc');
  assert.equal(w.openedId, 'b1', 'the new file took the old one’s new id');
  assert.deepEqual(saved, [], 'the new file was marked saved by the old one’s save');
});

test('a file opened while the Save as box is up: nothing is written', async () => {
  const f = fakeShell();
  let pick!: (t: DocTarget | null) => void;
  const w = createDocWindow(f.shell, {
    snapshot: () => ({ bytes: new Uint8Array([1]) }),
    saved: () => assert.fail('marked saved'),
    pickTarget: () => new Promise(r => (pick = r)),
  });
  const saving = w.saveAs();
  await tick();
  w.open('/other.calc', 'o1');
  pick({ path: '/new.calc', replace: false });
  assert.equal(await saving, false);
  assert.equal(f.files.size, 0);
  assert.equal(w.path, '/other.calc');
});

test('Save replaces only the copy it read: a newer one is asked about, and kept when the answer is no', async () => {
  const f = fakeShell();
  f.files.set('/a.txt', { id: 'newer', text: 'theirs' });
  const { w, saved } = doc(f.shell, { text: () => 'mine' });
  w.open('/a.txt', 'mine-was-read');
  assert.equal(await w.save(), false);
  assert.deepEqual(f.asked, ['Changed somewhere else']);
  assert.equal(f.files.get('/a.txt')!.text, 'theirs');
  assert.deepEqual(saved, []);
});

test('Save with no file is Save as; a failed write is reported and the window keeps its file', async () => {
  const f = fakeShell();
  f.files.set('/taken.calc', { id: 't', text: 'x' });
  const { w, saved } = doc(f.shell, { text: () => 'mine', target: { path: '/taken.calc', replace: false } });
  assert.equal(await w.save(), false);
  assert.deepEqual(f.reported, ['Could not save']);
  assert.equal(w.path, null);
  assert.deepEqual(saved, []);
  // The queue goes on after a failure.
  const ok = doc(f.shell, { text: () => 'mine', target: { path: '/free.calc', replace: false } });
  assert.equal(await ok.w.save(), true);
  assert.deepEqual(ok.moved, ['/free.calc']);
  assert.deepEqual(f.toasts, ['Saved “free.calc”.']);
});

test('a Save pressed while the Save as box is up is that same save, not a second box after it', async () => {
  const f = fakeShell();
  let boxes = 0;
  let pick!: (t: DocTarget | null) => void;
  const w = createDocWindow(f.shell, {
    snapshot: () => ({ bytes: new Uint8Array([1]) }),
    saved: () => {},
    pickTarget: () => (boxes++, new Promise(r => (pick = r))),
  });
  const first = w.save();
  await tick();
  const second = w.save();
  pick(null);
  assert.deepEqual([await first, await second], [false, false]);
  assert.equal(boxes, 1);
});

test('the app’s own checks stop a save before anything is written', async () => {
  const f = fakeShell();
  let fits = false;
  const w = createDocWindow(f.shell, {
    snapshot: () => ({ bytes: new Uint8Array(10) }),
    saved: () => {},
    prepare: async () => true,
    check: async snap => fits || snap.bytes.length < 5,
    pickTarget: async () => ({ path: '/a.txt', replace: false }),
  });
  assert.equal(await w.save(), false);
  assert.equal(f.files.size, 0);
  fits = true;
  assert.equal(await w.save(), true);
  assert.equal(w.path, '/a.txt');
});
