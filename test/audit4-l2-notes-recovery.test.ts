// L2 (NOT4-P1-1): Light Notes and Light Code kept no recovery copies, so a crash, a flat battery or a closed page lost
// every unsaved note and code tab. They now keep them as Write, the spreadsheet, Photo Editor and CAD Draft do
// (src/shell/recovery.ts): each in its own hidden folder, offered back to its own app, as the very bytes a save would
// write, so a copy opens again with its letters, line endings and encoding as they were. A copy is kept in the files of
// the person signed in, so it is only ever offered to them. No browser needed (the browser half is in
// test/browser-audit4-l2-l11-notes.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRecovery, releaseCopy } from '../src/shell/recovery.ts';
import type { Shell } from '../src/shell/types.ts';
import { CODE_COPIES, NOTES_COPIES } from '../src/apps/notepad/recovery.ts';
import { decodeFile, encodeFile, lineEndings, toBox, toFile, withEndings, type Encoding, type Eol } from '../src/apps/notepad/text.ts';
import { codeFileBytes, readCodeFile, savedEndings } from '../src/apps/notepadpro/filetext.ts';

/** One person's files in memory, and what their dialogs were asked and which copies they opened. */
function personShell(answer: 'open' | 'delete' | null = 'open') {
  const files = new Map<string, { data: string | Uint8Array; modified: number }>();
  const folders = new Set<string>();
  const opened: [string, string][] = [];
  const asked: string[] = [];
  const shell = {
    fs: {
      ensureFolder: async (p: string) => void folders.add(p),
      writeText: async (p: string, text: string) => void files.set(p, { data: text, modified: Date.now() }),
      writeFile: async (p: string, data: Uint8Array) => void files.set(p, { data, modified: Date.now() }),
      readText: async (p: string) => {
        const f = files.get(p);
        if (!f) throw new Error('not there');
        return typeof f.data === 'string' ? f.data : new TextDecoder().decode(f.data);
      },
      list: async (folder: string) => {
        if (!folders.has(folder)) throw new Error('no folder');
        return [...files].filter(([p]) => p.startsWith(`${folder}/`)).map(([p, f]) => ({ name: p.slice(folder.length + 1), kind: 'file', id: p, size: 1, modified: f.modified - 10 * 60 * 1000 }));
      },
      // As the real one: all or nothing, and a path that is not there stops the lot.
      remove: async (paths: string[]) => {
        const gone = paths.find(p => !files.has(p));
        if (gone) throw new Error(`"${gone}" is not there any more.`);
        paths.forEach(p => files.delete(p));
      },
    },
    dialogs: {
      ask: async (q: { title: string }) => {
        asked.push(q.title);
        return answer;
      },
      alert: async (title: string) => void asked.push(title),
    },
    openApp: async (id: string, p: string) => void opened.push([id, p]),
    report: async (title: string) => void asked.push(title),
    toast: () => {},
  } as unknown as Shell;
  return { shell, files, opened, asked };
}

/** Just enough of a page for the offer's list. */
function withPage<T>(run: () => Promise<T>): Promise<T> {
  const g = globalThis as { document?: unknown };
  g.document = {
    createElement: () => ({ setAttribute() {}, append() {} }),
    createTextNode: (t: string) => t,
    addEventListener() {},
    removeEventListener() {},
  };
  return run().finally(() => delete g.document);
}

for (const [kind, copiesOf] of [['Light Notes', NOTES_COPIES], ['Light Code', CODE_COPIES]] as const) {
  test(`L2 NOT4-P1-1: ${kind} keeps a copy of unsaved text in its own hidden folder, drops it once saved, and its next window offers a copy left behind`, async () => {
    const { shell, files, opened, asked } = personShell();
    const work = { unsaved: true, text: 'unsaved text\n' };
    const life = new AbortController();
    const r = createRecovery(shell, life.signal, {
      ...copiesOf, unsaved: () => work.unsaved, token: () => work.text, snapshot: () => new TextEncoder().encode(work.text), note: () => ({ label: 'notes.txt', path: '/Documents/notes.txt' }),
    });
    await r.keep();
    const copy = [...files.keys()].find(p => !p.endsWith('.note.json'))!;
    assert.ok(copy.startsWith(`${copiesOf.folder}/`) && copy.endsWith(copiesOf.ext), `kept in ${copiesOf.folder}: ${copy}`);
    assert.ok(r.owns(copy));
    work.unsaved = false;
    await r.keep();
    assert.equal(files.size, 0, 'saved: the copy and its note are gone');
    // A page that stopped (nothing closed on purpose) leaves its copy; the next window of the same app offers it.
    work.unsaved = true;
    work.text = 'left behind\n';
    await r.keep();
    const left = [...files.keys()].find(p => !p.endsWith('.note.json'))!;
    // The page that kept it stopped: no window holds the copy any more (its window is closed only after the offer).
    releaseCopy(left);
    const nextLife = new AbortController();
    const next = createRecovery(shell, nextLife.signal, { ...copiesOf, unsaved: () => false, token: () => 0, snapshot: () => '', note: () => ({ label: '', path: null }) });
    await withPage(() => next.offer(false));
    assert.deepEqual(opened, [[copiesOf.appId, left]], 'offered and opened in its own app');
    assert.match(asked[0], new RegExp(`^${copiesOf.many[0].toUpperCase()}${copiesOf.many.slice(1)} not saved$`));
    life.abort();
    nextLife.abort();
  });
}

test('L2 NOT4-P1-1: Light Notes and Light Code keep their copies apart (each app offers only its own)', () => {
  assert.notEqual(NOTES_COPIES.folder, CODE_COPIES.folder);
  assert.equal(NOTES_COPIES.appId, 'editor');
  assert.equal(CODE_COPIES.appId, 'notepadpro');
});

test('L2 NOT4-P1-1: a copy kept in one person\'s files is offered to them only, never to someone else signed in after', async () => {
  const owner = personShell();
  const other = personShell();
  const lives: AbortController[] = [];
  const life = () => (lives.push(new AbortController()), lives[lives.length - 1].signal);
  const r = createRecovery(owner.shell, life(), {
    ...NOTES_COPIES, unsaved: () => true, token: () => 1, snapshot: () => 'the owner\'s words', note: () => ({ label: 'Untitled', path: null }),
  });
  await r.keep();
  const copy = [...owner.files.keys()].find(p => !p.endsWith('.note.json'))!;
  releaseCopy(copy);
  const offerIn = (s: Shell) => createRecovery(s, life(), { ...NOTES_COPIES, unsaved: () => false, token: () => 0, snapshot: () => '', note: () => ({ label: '', path: null }) });
  await withPage(() => offerIn(other.shell).offer(false));
  assert.deepEqual(other.asked, [], 'the other person was offered a copy');
  assert.deepEqual(other.opened, []);
  await withPage(() => offerIn(owner.shell).offer(false));
  assert.deepEqual(owner.opened, [['editor', copy]]);
  lives.forEach(l => l.abort());
});

// The copy is the bytes a save would write: opened again, it reads as the same text, endings and encoding.
const samples: { name: string; text: string; eol: Eol; encoding: Encoding; bom: boolean }[] = [
  { name: 'Windows-1252 with CRLF', text: 'caf\u00e9 \u20ac5\r\nline two\r\n', eol: '\r\n', encoding: 'windows-1252', bom: false },
  { name: 'UTF-16 BE with its mark', text: 'one\ntwo \u00e9\n', eol: '\n', encoding: 'utf-16be', bom: true },
  { name: 'UTF-8 with its mark and mixed endings', text: 'a\r\nb\nc\rd', eol: '\r\n', encoding: 'utf-8', bom: true },
];
for (const s of samples) {
  test(`L2 NOT4-P1-1: a Light Notes copy of ${s.name} opens again as it was`, () => {
    const box = toBox(s.text);
    const ends = lineEndings(s.text);
    const bytes = encodeFile(ends ? withEndings(box, ends, s.eol) : toFile(box, s.eol), s.encoding, s.bom);
    const back = decodeFile(bytes)!;
    assert.equal(back.text, s.text);
    assert.equal(back.encoding, s.encoding);
    assert.equal(back.bom, s.bom);
  });
  test(`L2 NOT4-P1-1: a Light Code copy of ${s.name} opens again as it was`, () => {
    const file = readCodeFile(encodeFile(s.text, s.encoding, s.bom))!;
    const text = file.text;
    const bytes = codeFileBytes(text, file.eol, file.bom, savedEndings(text, file.eol, file.mixed), file.encoding);
    const back = readCodeFile(bytes)!;
    assert.equal(back.text, text);
    assert.equal(back.eol, file.eol);
    assert.equal(back.encoding, s.encoding);
    assert.equal(back.bom, s.bom);
    assert.deepEqual(back.mixed, file.mixed);
  });
}

// Found on the way (shared by every app's copies): a page that stops between writing a copy and writing its note leaves
// a copy with no note. It was offered (as "Untitled"), but Delete then failed with "...note.json is not there any more"
// and left it, and a window that took it up and was then saved or closed could not drop it either.
test('L2: a copy left without its note is deleted by the offer\'s Delete, with no error', async () => {
  const { shell, files, asked } = personShell('delete');
  const folder = NOTES_COPIES.folder;
  await shell.fs.ensureFolder(folder);
  await shell.fs.writeFile(`${folder}/lonely${NOTES_COPIES.ext}`, new TextEncoder().encode('words'));
  const life = new AbortController();
  const r = createRecovery(shell, life.signal, { ...NOTES_COPIES, unsaved: () => false, token: () => 0, snapshot: () => '', note: () => ({ label: '', path: null }) });
  await withPage(() => r.offer(false));
  assert.deepEqual(asked, ['Notes not saved'], 'not offered, or an error was reported');
  assert.equal(files.size, 0, 'the copy is still there');
  life.abort();
});

test('L2: a window that took up a copy with no note drops it once saved or closed', async () => {
  const { shell, files } = personShell();
  const folder = NOTES_COPIES.folder;
  await shell.fs.ensureFolder(folder);
  const copy = `${folder}/lonely${NOTES_COPIES.ext}`;
  await shell.fs.writeFile(copy, new TextEncoder().encode('words'));
  // The note written again as the copy is taken up is lost as well (the server was busy, say).
  const writeText = shell.fs.writeText;
  (shell.fs as { writeText: unknown }).writeText = async () => {
    throw new Error('busy');
  };
  const life = new AbortController();
  const r = createRecovery(shell, life.signal, { ...NOTES_COPIES, unsaved: () => true, token: () => 1, snapshot: () => 'words', note: () => ({ label: 'Untitled', path: null }) });
  const was = await r.adopt(copy);
  assert.equal(was.label, 'Untitled');
  await new Promise(done => setTimeout(done, 0));
  (shell.fs as { writeText: unknown }).writeText = writeText;
  r.drop();
  await new Promise(done => setTimeout(done, 0));
  assert.equal(files.has(copy), false, 'the copy is still there after the work was saved');
  life.abort();
});
