// PDF print has a bound on the pictures it makes for one print, a playlist over 1 MB is refused before it is read
// (and a long one is not split past the 2,000 items kept), a recovery copy of a new Write document keeps a pasted
// chart as itself, and File Explorer forgets the old folder's chain when it opens another. No browser needed; the
// browser half is test/browser-p4-a-explorer-player.mjs. Run: node --test test/p4-a-print-playlist-recovery.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { printScales, pageRange } from '../src/apps/pdf.ts';
import { playlistPaths, readPlaylist } from '../src/apps/player.ts';
import { forRecoveryCopy, fromRecoveryCopy } from '../src/apps/write.ts';
import { keptLeftOut, readDocx, RELATION_ATTRS, writeDocx } from '../src/apps/write/docx.ts';
import { defaultPage, type NodeJSON } from '../src/apps/write/model.ts';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const A4 = { w: 595, h: 842 };

// ---- PDF print ----

test('PDF print: a short document prints at full quality', () => {
  const scales = printScales([A4, A4, A4]);
  assert.ok(scales);
  for (const s of scales) assert.ok(Math.abs(s - 150 / 72) < 1e-9);
});

test('PDF print: a long document keeps the pictures for one print under a total bound', () => {
  const pages = Array.from({ length: 200 }, () => A4);
  const scales = printScales(pages);
  assert.ok(scales, 'two hundred A4 pages still print, at a lower quality');
  const total = scales.reduce((sum, s, i) => sum + s * s * pages[i].w * pages[i].h, 0);
  assert.ok(total <= 150_000_000 + 1, `total pixels ${Math.round(total)}`);
  assert.ok(scales.every(s => s >= 1), 'never below 72 dots per inch');
});

test('PDF print: a document too long for one print is refused, and a range of it can be printed', () => {
  const pages = Array.from({ length: 5000 }, () => A4);
  assert.equal(printScales(pages), null);
  assert.deepEqual(pageRange('1-10', 5000), { from: 0, to: 10 });
  assert.deepEqual(pageRange(' 7 ', 5000), { from: 6, to: 7 });
  assert.equal(typeof pageRange('0-3', 5000), 'string');
  assert.equal(typeof pageRange('9-3', 5000), 'string');
  assert.equal(typeof pageRange('1-5001', 5000), 'string');
  assert.equal(typeof pageRange('one', 5000), 'string');
});

// ---- Player ----

function fakeFs(size: number, text: string) {
  let reads = 0;
  return {
    reads: () => reads,
    fs: {
      stat: async () => ({ kind: 'file', size }),
      readFile: async () => { reads++; return new TextEncoder().encode(text); },
    },
  };
}

test('Player: a playlist over 1 MB is refused before it is read', async () => {
  const big = fakeFs(5 * 1024 * 1024, '');
  const result = await readPlaylist(big.fs as never, '/Music/huge.m3u');
  assert.equal(typeof result, 'string', 'a plain message, not a list');
  assert.match(result as string, /1 MB/);
  assert.equal(big.reads(), 0, 'the file was not read');
  const small = fakeFs(20, 'a.mp3\nb.mp3\n');
  const read = await readPlaylist(small.fs as never, '/Music/two.m3u');
  assert.deepEqual(typeof read === 'string' ? read : read.paths, ['/Music/a.mp3', '/Music/b.mp3']);
});

test('Player: a long playlist is not split past the items it keeps', () => {
  const text = Array.from({ length: 50_000 }, (_, i) => `t${i}.mp3`).join('\n');
  const split = String.prototype.split;
  let longest = 0;
  String.prototype.split = function (this: string, ...args: unknown[]) {
    longest = Math.max(longest, this.length);
    return (split as (...a: unknown[]) => string[]).apply(this, args);
  } as typeof split;
  let paths: string[];
  try {
    paths = playlistPaths(text, '/Music');
  } finally {
    String.prototype.split = split;
  }
  assert.equal(paths.length, 2000);
  assert.equal(paths[1999], '/Music/t1999.mp3');
  assert.ok(longest < 1000, `the whole playlist (${text.length} letters) was split at once`);
});

// ---- Write recovery copy ----

const para = (...content: NodeJSON[]): NodeJSON => ({ type: 'paragraph', attrs: { style: 'normal' }, content });

test('Write: every kind of pointer to another part is parked in a recovery copy, named back on opening, and asked about on Save', () => {
  for (const a of RELATION_ATTRS.split('|')) {
    const xml = `<w:r><x:part r:${a}="rId3"/></w:r>`;
    const doc: NodeJSON = { type: 'doc', content: [para({ type: 'opaque_inline', attrs: { xml, label: 'Part' } })] };
    assert.deepEqual(keptLeftOut(doc), ['Part'], `r:${a} points outside`);
    const parked = forRecoveryCopy(doc);
    assert.deepEqual(keptLeftOut(parked), [], `r:${a} parked`);
    assert.deepEqual(fromRecoveryCopy(parked), doc, `r:${a} named back`);
  }
});

test('Write: the recovery copy of a new document keeps a pasted chart as itself', async () => {
  const xml = '<w:r><w:drawing><c:chart r:id="rId9"/></w:drawing></w:r>';
  const chart: NodeJSON = { type: 'opaque_inline', attrs: { xml, label: 'Chart' } };
  const doc: NodeJSON = { type: 'doc', content: [para({ type: 'text', text: 'See ' }, chart)] };
  const leftOut: string[] = [];
  const bytes = await writeDocx(forRecoveryCopy(doc), defaultPage('en-GB'), 'Untitled', undefined, { leftOut });
  assert.deepEqual(leftOut, [], 'nothing became its name in brackets');
  const back = fromRecoveryCopy((await readDocx(bytes)).doc);
  assert.ok(back, 'the copy is known as one that held parts a new file cannot');
  const found: NodeJSON[] = [];
  const walk = (n: NodeJSON) => { if (n.type === 'opaque_inline') found.push(n); (n.content ?? []).forEach(walk); };
  walk(back);
  assert.equal(found.length, 1);
  assert.equal(found[0].attrs?.label, 'Chart');
  assert.match(String(found[0].attrs?.xml), /<c:chart r:id="rId9"\s*\/>/);
  // So Save from the recovered window still asks, as it did before the page stopped.
  assert.deepEqual(keptLeftOut(back), ['Chart']);
});

test('Write: a recovery copy with nothing to bring back is left as it is', async () => {
  const doc: NodeJSON = { type: 'doc', content: [para({ type: 'text', text: 'Hello' })] };
  const bytes = await writeDocx(forRecoveryCopy(doc), defaultPage('en-GB'), 'Untitled');
  assert.equal(fromRecoveryCopy((await readDocx(bytes)).doc), null);
});

test('Write: the recovery copy and the recovered window use the keep and bring-back steps', () => {
  const src = read('src/apps/write.ts');
  const opts = src.slice(src.indexOf("appId: 'write'"), src.indexOf('note: () =>', src.indexOf("appId: 'write'")));
  assert.match(opts, /snapshot: [^\n]*forRecoveryCopy/);
  assert.match(src.slice(src.indexOf('if (arg && recovery.owns(arg))'), src.indexOf('recovered = true')), /fromRecoveryCopy/);
});

// ---- File Explorer ----

test('File Explorer: opening a folder forgets the old folder\'s chain before learning the new one', () => {
  const src = read('src/apps/explorer.ts');
  const show = src.slice(src.indexOf('async function show()'), src.indexOf('await view.refresh();', src.indexOf('async function show()')));
  assert.match(show, /chain = \[\];[\s\S]*learnChain\(path\)/, 'a rename above while the new chain is learnt follows the old folder');
});

test('Write: Cut and Copy from a button or the menu say so when the browser does not allow them, with the keys to use', () => {
  const src = read('src/apps/write.ts');
  assert.equal(src.match(/document\.execCommand\(/g)?.length, 1, 'one place cuts and copies');
  assert.match(src, /if \(!document\.execCommand\(what\)\) shell\.toast\(`The browser did not allow \$\{what === 'cut' \? 'Cut' : 'Copy'\} from here\. Use \$\{what === 'cut' \? 'Ctrl\+X' : 'Ctrl\+C'\} instead\.`\)/);
});
