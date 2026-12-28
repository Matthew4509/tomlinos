// The AI opening a file and saving it: open_file_in waits until the document is offered; save_file asks on a card and
// saves through the app's own Save; "Keep the original as a .bak" copies the file first and never writes over a .bak;
// "Allow auto-save" saves a card's changed documents, the card saying so; both settings off or on by default as said.
// Stand-in documents over a FileSystem on a MemoryStore; no model. Run: node --test test/tools-save.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runTools, type RunNote, type ToolModel } from '../src/ai/tools/run.ts';
import { readText, textShown } from '../src/ai/tools/forms.ts';
import { offeredTools, toolList } from '../src/ai/tools/registry.ts';
import { plainSurface } from '../src/ai/tools/textjobs.ts';
import type { DocSurface } from '../src/ai/tools/surfaces.ts';
import type { CardLine, ToolContext, ToolDef, ToolHost } from '../src/ai/tools/types.ts';
import { changePrefs, cleanPrefs, savingChoices } from '../src/apps/assistant/prefs.ts';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';

const signal = () => new AbortController().signal;
const tool = (name: string) => toolList().find(t => t.name === name)!;
const call = (name: string, args: object = {}) => `<tool_call>{"name":"${name}","arguments":${JSON.stringify(args)}}</tool_call>`;

/** A document open in Light Notes over a real file, saved by its own stand-in Save. */
async function world(opts: { auto?: boolean; keepBak?: boolean; path?: string | null; fail?: boolean } = {}) {
  const fs = new FileSystem(new MemoryStore());
  await fs.list('/');
  await fs.writeText('/Documents/letter.txt', 'Teh letter');
  const path = opts.path === undefined ? '/Documents/letter.txt' : opts.path;
  const state = { text: 'Teh letter', saved: 'Teh letter', saves: 0, rules: { auto: opts.auto ?? false, keepBak: opts.keepBak ?? true } };
  const doc: DocSurface = {
    ...plainSurface({ app: 'editor', name: () => 'letter.txt', path: () => path, text: () => state.text, put: (_b, after) => (state.text = after), usable: () => true }),
    saving: {
      unsaved: () => state.text !== state.saved,
      save: async () => {
        if (opts.fail) return false;
        await fs.writeText(path!, state.text);
        state.saved = state.text;
        state.saves++;
        return true;
      },
    },
  };
  const open: DocSurface[] = [doc];
  const host: ToolHost = {
    fs, apps: () => [{ id: 'editor', title: 'Light Notes' }], frontApp: () => null, openedFrom: () => null,
    openApp: async () => {}, recycle: async () => [], documents: () => open, saving: async () => state.rules,
  };
  const ctx: ToolContext = { host, signal: signal(), readLimit: 4000 };
  const names = async () => (await fs.list('/Documents')).map(e => e.name).sort();
  const save = async (args: Record<string, string> = {}) => {
    const a = { ...args };
    const line = await tool('save_file').describe!(a, ctx);
    return { line, out: await tool('save_file').run(a, ctx) };
  };
  return { fs, host, ctx, state, open, doc, names, save };
}

test('save_file: the card says what and where; the file as it was is kept as a .bak; the app\'s own Save writes', async () => {
  const w = await world();
  w.state.text = 'The letter';
  const { line, out } = await w.save();
  assert.match(line.what, /^Save “letter\.txt”, with everything in its window .*keeping the file as it was as a \.bak$/);
  assert.equal(line.where, '/Documents/letter.txt');
  assert.ok(out.ok, out.words);
  assert.match(out.words, /kept beside it as “letter\.txt\.bak”/);
  assert.equal(await w.fs.readText('/Documents/letter.txt.bak'), 'Teh letter');
  assert.equal(await w.fs.readText('/Documents/letter.txt'), 'The letter');
  // Only the AI has saved it since: no second copy.
  w.state.text = 'The letter, again';
  assert.doesNotMatch((await w.save()).out.words, /kept beside/);
  assert.equal((await w.names()).filter(n => n.endsWith('.bak')).length, 1);
  // The person saved it since: their version is kept first, beside the older .bak, which is left alone.
  await w.fs.writeText('/Documents/letter.txt', 'Mine now');
  w.state.text = 'The AI\'s';
  assert.match((await w.save()).out.words, /letter\.txt \(2\)\.bak/);
  assert.equal(await w.fs.readText('/Documents/letter.txt (2).bak'), 'Mine now');
  assert.equal(await w.fs.readText('/Documents/letter.txt.bak'), 'Teh letter');
});

test('save_file: a .bak already there is never written over; with the setting off none is made', async () => {
  const w = await world();
  await w.fs.writeText('/Documents/letter.txt.bak', 'old copy');
  w.state.text = 'x';
  await w.save();
  assert.equal(await w.fs.readText('/Documents/letter.txt.bak'), 'old copy');
  assert.equal(await w.fs.readText('/Documents/letter.txt (2).bak'), 'Teh letter');
  const off = await world({ keepBak: false });
  off.state.text = 'x';
  const { line } = await off.save();
  assert.doesNotMatch(line.what, /\.bak/);
  assert.deepEqual(await off.names(), ['letter.txt']);
});

test('save_file: not saved when the copy cannot be made; a never-saved document and nothing open are refused', async () => {
  const w = await world();
  w.state.text = 'x';
  w.fs.writeFile = async () => { throw new Error('the disk is full'); };
  const { out } = await w.save();
  assert.equal(out.ok, false);
  assert.match(out.words, /could not first be kept as a \.bak/);
  assert.equal(w.state.saves, 0);
  const unsaved = await world({ path: null });
  await assert.rejects(unsaved.save(), /has never been saved/);
  const none = await world();
  none.open.length = 0;
  await assert.rejects(none.save(), /No document that can be saved is open/);
  assert.ok(!offeredTools(none.host, 'device').some(t => t.name === 'save_file'), 'not offered to a small model with nothing to save');
  assert.ok(offeredTools(w.host, 'device').some(t => t.name === 'save_file'));
});

test('save_file: a document in the System folder is never saved', async () => {
  const w = await world({ path: '/System/notes.txt' });
  w.state.text = 'x';
  await assert.rejects(w.save(), /No |System folder/);
  await assert.rejects(w.save({ path: '/System/notes.txt' }), /System folder/);
  assert.equal(w.state.saves, 0);
});

test('save_file says so when the app did not write, and Stop does not wait for the app\'s own question', async () => {
  const w = await world({ fail: true });
  w.state.text = 'x';
  assert.match((await w.save()).out.words, /^Not saved: /);
  const held = await world();
  held.state.text = 'x';
  held.doc.saving!.save = () => new Promise<boolean>(() => {});
  const stop = new AbortController();
  held.ctx.signal = stop.signal;
  setTimeout(() => stop.abort(), 20);
  assert.match((await held.save()).out.words, /^Stopped: /);
});

function scripted(replies: string[]): ToolModel {
  let at = 0;
  let n = 0;
  return {
    async turn(_s, _steps, tools: ToolDef[] | null) {
      const raw = replies[at++] ?? 'Done.';
      return { read: tools ? readText(raw, tools, () => `id_${++n}`) : { text: textShown(raw), calls: [], broken: null }, error: null };
    },
  };
}
async function run(w: Awaited<ReturnType<typeof world>>, replies: string[], allow = true) {
  const cards: CardLine[][] = [];
  const notes: RunNote[] = [];
  const sent: string[] = [];
  const model = scripted(replies);
  const r = await runTools({
    model: { turn: async (s, steps, ...rest) => (sent.push(JSON.stringify(steps.at(-1))), model.turn(s, steps, ...rest)) },
    tools: offeredTools(w.host, 'runner'), ctx: w.ctx, system: 'S', history: [], question: 'fix the spelling', mark: 'markmark',
    approve: async lines => (cards.push(lines), allow), onNote: n => notes.push(n),
  });
  return { r, cards, notes, sent };
}
const fix = call('replace_text', { find: 'Teh', with: 'The' });

test('auto-save off: a change stays unsaved; on: the card says it will be saved, and it is, with its .bak', async () => {
  const off = await world();
  const a = await run(off, [fix, 'Fixed.']);
  assert.equal(a.cards[0].length, 1);
  assert.equal(off.state.saves, 0);
  assert.match(a.sent[1], /It is not saved yet/);
  const on = await world({ auto: true });
  const b = await run(on, [fix, 'Fixed.']);
  assert.match(b.cards[0][1].what, /^Then save “letter\.txt” \(Allow auto-save is on\)/);
  assert.equal(on.state.saves, 1);
  assert.equal(await on.fs.readText('/Documents/letter.txt'), 'The letter');
  assert.equal(await on.fs.readText('/Documents/letter.txt.bak'), 'Teh letter');
  assert.doesNotMatch(b.sent[1], /It is not saved yet/);
  assert.match(b.sent[1], /Saved “letter\.txt”/);
  assert.deepEqual(b.notes.filter(n => n.tool === 'auto_save').map(n => [n.kind, n.line?.where]), [['change', '/Documents/letter.txt']]);
});

test('auto-save: Not now changes and saves nothing; turned off while the card waits, nothing is saved', async () => {
  const w = await world({ auto: true });
  await run(w, [fix, 'No.'], false);
  assert.equal(w.state.saves, 0);
  assert.equal(w.state.text, 'Teh letter');
  const later = await world({ auto: true });
  await runTools({
    model: scripted([fix, 'ok']), tools: offeredTools(later.host, 'runner'), ctx: later.ctx, system: 'S', history: [], question: 'q',
    approve: async () => ((later.state.rules = { auto: false, keepBak: true }), true),
  });
  assert.equal(later.state.text, 'The letter');
  assert.equal(later.state.saves, 0);
});

test('open_file_in waits until the opened file\'s document is offered, so the next step can work on it', async () => {
  const w = await world();
  w.open.length = 0;
  const host: ToolHost = { ...w.host, openApp: async () => void setTimeout(() => w.open.push(w.doc), 250) };
  const ctx: ToolContext = { host, signal: signal(), readLimit: 4000 };
  const args = { path: '/Documents/letter.txt' };
  await tool('open_file_in').describe!(args, ctx);
  await tool('open_file_in').run(args, ctx);
  assert.equal(w.open.length, 1);
  assert.ok(offeredTools(host, 'device').some(t => t.name === 'replace_text'));
});

test('the settings: auto-save off and .bak kept unless chosen; no tool can change them', async () => {
  assert.equal(cleanPrefs({}).autoSave, undefined);
  assert.equal(cleanPrefs({ autoSave: 'true', noBak: 'true' }).autoSave, undefined);
  assert.equal(cleanPrefs({ autoSave: 'true', noBak: 'true' }).noBak, undefined);
  const fs = new FileSystem(new MemoryStore());
  await fs.list('/');
  assert.deepEqual(await savingChoices(fs), { auto: false, keepBak: true });
  await changePrefs(fs, p => ({ ...p, autoSave: true, noBak: true }));
  assert.deepEqual(await savingChoices(fs), { auto: true, keepBak: false });
  assert.ok(toolList().every(t => !/auto.?save|\bbak\b/i.test(Object.keys(t.parameters.properties).join(' '))));
});

test('save_file with no path saves the document this answer changed, not one that has come to the front since', async () => {
  const w = await world();
  let other = 0;
  const front: DocSurface = { ...plainSurface({ app: 'editor', name: () => 'other.txt', path: () => '/Documents/letter.txt', text: () => '', put: () => {}, usable: () => true }), saving: { unsaved: () => true, save: async () => (other++, true) } };
  await runTools({
    model: {
      turn: (() => {
        const model = scripted([fix, call('save_file'), 'ok']);
        return async (...args: Parameters<ToolModel['turn']>) => {
          const r = await model.turn(...args);
          if (r.read.calls[0]?.name === 'save_file') w.open.unshift(front);
          return r;
        };
      })(),
    },
    tools: offeredTools(w.host, 'runner'), ctx: w.ctx, system: 'S', history: [], question: 'q', approve: async () => true,
  });
  assert.equal(other, 0);
  assert.equal(w.state.saves, 1);
});
