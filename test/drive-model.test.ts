// A model on a drive (src/apps/assistant/drivemodel.ts, src/shell/drive.ts, src/core/sha256.ts): SHA-256 a piece at a
// time, the checksum list checked as untrusted (names, sizes, the model, the pins), WebLLM's cache addresses, and a
// small made-up model saved to a stand-in folder and loaded back into stand-in caches: a damaged file is refused with
// nothing put in, Stop leaves nothing half-done, nothing on the drive is replaced without asking.
// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { Sha256 } from '../src/core/sha256.ts';
import { driveNameProblem, folderFromFiles, type DriveFolder, type DriveWritable } from '../src/shell/drive.ts';
import {
  cacheSpot, checkManifest, checkModelLists, copyToServer, DriveRefused, loadModelFromDrive, MANIFEST, modelFileProblem, moveInBrowser, saveModelToDrive, STALLED, webllmBase,
  type KnownModel, type ModelFile, type Sources,
} from '../src/apps/assistant/drivemodel.ts';

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

test('SHA-256 a piece at a time matches node:crypto at every awkward length and split', () => {
  for (const n of [0, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1000, 65536 + 7, 1024 * 1024 + 13]) {
    const data = randomBytes(n);
    const whole = new Sha256().update(data).hex();
    assert.equal(whole, sha(data), `whole, ${n} bytes`);
    const s = new Sha256();
    for (let at = 0; at < n;) {
      const step = 1 + Math.floor(Math.random() * 97);
      s.update(data.subarray(at, at + step));
      at += step;
    }
    assert.equal(s.hex(), sha(data), `in pieces, ${n} bytes`);
  }
  assert.equal(new Sha256().update(new TextEncoder().encode('abc')).hex(), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('names on a drive: one plain part each; a model file only by the names an MLC model has', () => {
  for (const bad of ['', '.', '..', 'a/b', 'a\\b', 'C:evil', 'x?', 'end.', 'end ', 'nul\u0000', 'x'.repeat(201)]) assert.ok(driveNameProblem(bad), bad);
  assert.equal(driveNameProblem('Holiday photos'), null);
  const LIB = 'Q-q4f32_1_cs1k-webgpu.wasm';
  for (const ok of ['mlc-chat-config.json', 'tensor-cache.json', 'ndarray-cache-b16.json', 'tokenizer.json', 'tokenizer.model', 'tokenizer_config.json', 'merges.txt', 'vocab.json', 'params_shard_0.bin', 'params_shard_120.bin']) {
    assert.equal(modelFileProblem(ok, 'model', LIB), null, ok);
  }
  for (const bad of ['../params_shard_0.bin', 'sub/tokenizer.json', 'evil.exe', 'params_shard_x.bin', 'Tokenizer.json', 'mlc-chat-config.json.bak', 'tensor-cache.json/']) {
    assert.ok(modelFileProblem(bad, 'model', LIB), bad);
  }
  assert.equal(modelFileProblem(LIB, 'lib', LIB), null);
  assert.ok(modelFileProblem('other-webgpu.wasm', 'lib', LIB), 'only this model\'s own program');
  assert.ok(modelFileProblem(LIB, 'code', LIB), 'only model data or its program');
  assert.ok(modelFileProblem('tokenizer.json', 'lib', LIB));
});

// ---- A small made-up model ----
const ID = 'Qwen3.5-0.8B-q4f32_1-MLC';
const LIB = 'Qwen3.5-0.8B-q4f32_1_cs1k-webgpu.wasm';
const enc = (t: string) => new TextEncoder().encode(t);
const shard0 = new Uint8Array(300_000).map((_, i) => (i * 7) % 251);
const shard1 = new Uint8Array(70_001).map((_, i) => (i * 3) % 13);
const config = enc(JSON.stringify({ model_type: 'qwen3', tokenizer_files: ['tokenizer.json'] }));
const tensor = enc(JSON.stringify({ records: [{ dataPath: 'params_shard_0.bin', nbytes: shard0.length }, { dataPath: 'params_shard_1.bin', nbytes: shard1.length }] }));
const tokenizer = enc('{"model":{"type":"BPE"}}');
const wasm = enc('\0asm stand-in program');
const FILES: Record<string, Uint8Array> = { 'mlc-chat-config.json': config, 'tensor-cache.json': tensor, 'tokenizer.json': tokenizer, 'params_shard_0.bin': shard0, 'params_shard_1.bin': shard1, [LIB]: wasm };
const fileOf = (name: string): ModelFile => ({ kind: name === LIB ? 'lib' : 'model', name, size: FILES[name].length, sha256: sha(FILES[name]) });
const PINS: ModelFile[] = Object.keys(FILES).map(fileOf);
const ORIGIN = 'http://127.0.0.1:3147';
const HF = { model: `https://huggingface.co/mlc-ai/${ID}/resolve/${'a'.repeat(40)}/`, lib: `https://raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/${'b'.repeat(40)}/web-llm-models/v0_2_84/base/${LIB}` };
const MODEL: KnownModel = { id: ID, name: 'Qwen 3.5 0.8B', lib: LIB, saved: false, from: HF, libSha256: sha(wasm) };
const KNOWN: KnownModel[] = [MODEL, { id: 'gemma-2-2b-it-q4f32_1-MLC', name: 'Gemma 2 2B', lib: 'g.wasm', saved: true, from: null, libSha256: 'c'.repeat(64) }];
const manifestOf = (files = PINS) => ({ tomlinosModel: 1, id: ID, lib: LIB, files });

test('WebLLM\'s cache addresses: a model saved here under this site, else Hugging Face at the pinned commit; config, model and program caches', () => {
  assert.equal(webllmBase(`${ORIGIN}/models/${ID}/`), `${ORIGIN}/models/${ID}/resolve/main/`, 'resolve/main/ added, as WebLLM does');
  assert.equal(webllmBase(`${ORIGIN}/models/${ID}`), `${ORIGIN}/models/${ID}/resolve/main/`);
  assert.equal(webllmBase(HF.model), HF.model, 'a pinned commit is kept');
  const here = { ...MODEL, saved: true };
  assert.deepEqual(cacheSpot(here, fileOf('mlc-chat-config.json'), ORIGIN), { cache: 'webllm/config', url: `${ORIGIN}/models/${ID}/resolve/main/mlc-chat-config.json` });
  assert.deepEqual(cacheSpot(here, fileOf('params_shard_1.bin'), ORIGIN), { cache: 'webllm/model', url: `${ORIGIN}/models/${ID}/resolve/main/params_shard_1.bin` });
  assert.deepEqual(cacheSpot(here, fileOf('tokenizer.json'), ORIGIN), { cache: 'webllm/model', url: `${ORIGIN}/models/${ID}/resolve/main/tokenizer.json` });
  assert.deepEqual(cacheSpot(here, fileOf(LIB), ORIGIN), { cache: 'webllm/wasm', url: `${ORIGIN}/models/libs/${LIB}` });
  assert.deepEqual(cacheSpot(MODEL, fileOf('params_shard_0.bin'), ORIGIN), { cache: 'webllm/model', url: `${HF.model}params_shard_0.bin` });
  assert.deepEqual(cacheSpot(MODEL, fileOf(LIB), ORIGIN), { cache: 'webllm/wasm', url: HF.lib });
});

test('the checksum list from a drive is untrusted: the model, its program, names, sizes, checksums and the pins are all checked', () => {
  const good = checkManifest({ ...manifestOf(), extra: 'dropped', files: PINS.map(f => ({ ...f, note: 'dropped' })) }, KNOWN, PINS);
  assert.ok(!('problem' in good), JSON.stringify(good));
  if (!('problem' in good)) {
    assert.equal(good.model.id, ID);
    assert.deepEqual(Object.keys(good.manifest), ['tomlinosModel', 'id', 'lib', 'files'], 'nothing else carried over');
    assert.deepEqual(Object.keys(good.manifest.files[0]), ['kind', 'name', 'size', 'sha256']);
  }
  const refused = (raw: unknown, pins: ModelFile[] | null = PINS) => {
    const r = checkManifest(raw, KNOWN, pins);
    assert.ok('problem' in r, 'should be refused: ' + JSON.stringify(raw).slice(0, 200));
    return 'problem' in r ? r.problem : '';
  };
  const withFile = (i: number, change: Record<string, unknown>) => manifestOf(PINS.map((f, j) => (j === i ? { ...f, ...change } : f)) as ModelFile[]);
  assert.match(refused(null), /not one TOMLIN OS wrote/);
  assert.match(refused([]), /not one TOMLIN OS wrote/);
  assert.match(refused({ ...manifestOf(), tomlinosModel: 2 }), /this version of TOMLIN OS reads/);
  assert.match(refused({ ...manifestOf(), id: 'someone/Evil-7B' }), /does not know/);
  assert.match(refused({ ...manifestOf(), lib: 'other.wasm' }), /program is not/);
  assert.match(refused(manifestOf([])), /no files/);
  assert.match(refused(withFile(3, { name: '../../params_shard_0.bin' })), /cannot be loaded/);
  assert.match(refused(withFile(3, { name: 'sub/params_shard_0.bin' })), /cannot be loaded/);
  assert.match(refused(withFile(3, { name: 'run-me.exe' })), /cannot be loaded/);
  assert.match(refused(withFile(3, { kind: 'lib' })), /cannot be loaded/);
  assert.match(refused(manifestOf([...PINS, { ...PINS[2], name: 'TOKENIZER.json' }])), /cannot be loaded|twice/);
  assert.match(refused(manifestOf([...PINS, PINS[3]])), /twice/);
  assert.match(refused(withFile(3, { size: -1 })), /size/);
  assert.match(refused(withFile(3, { size: 1.5 })), /size/);
  assert.match(refused(withFile(3, { size: 5 * 1024 ** 3 })), /size/);
  assert.match(refused(withFile(0, { size: 100 * 1024 ** 2 })), /size/, 'a config of 100 MB is no config');
  assert.match(refused(withFile(3, { sha256: 'abc' })), /checksum/);
  assert.match(refused(withFile(3, { sha256: 'A'.repeat(64) })), /checksum/);
  assert.match(refused(manifestOf(PINS.filter(f => f.kind !== 'lib'))), /program exactly once/);
  assert.match(refused(withFile(5, { sha256: 'd'.repeat(64) })), /version .* pinned/);
  assert.match(refused(manifestOf(PINS.filter(f => f.name !== 'mlc-chat-config.json'))), /mlc-chat-config/);
  // The pins: every file the pinned one, all of them there.
  assert.match(refused(withFile(3, { sha256: 'e'.repeat(64) })), /not the version/);
  assert.match(refused(withFile(3, { size: 299_999 })), /not the version/);
  assert.match(refused(manifestOf(PINS.filter(f => f.name !== 'params_shard_1.bin'))), /lacks “params_shard_1.bin”/);
  assert.match(refused(manifestOf([...PINS, { kind: 'model', name: 'merges.txt', size: 3, sha256: 'f'.repeat(64) }])), /not one of .* pinned files/);
  // Without pins: the program's checksum is still the known one, and the tensor list must be there.
  assert.ok(!('problem' in checkManifest(manifestOf(), KNOWN, null)));
  assert.match(refused(manifestOf(PINS.filter(f => f.name !== 'tensor-cache.json')), null), /tensor-cache/);
  const noSum = checkManifest(manifestOf(), [{ ...MODEL, libSha256: undefined }], null);
  assert.ok('problem' in noSum && /no checksum/.test(noSum.problem), 'a program with no known checksum is never loaded');
});

test('without pins the model\'s own lists must agree with the checksum list', () => {
  const m = { tomlinosModel: 1 as const, id: ID, lib: LIB, files: PINS };
  const text = (b: Uint8Array) => new TextDecoder().decode(b);
  assert.equal(checkModelLists(m, text(config), text(tensor)), null);
  assert.match(checkModelLists(m, JSON.stringify({ tokenizer_files: ['tokenizer.model'] }), text(tensor)) ?? '', /tokenizer file/);
  assert.match(checkModelLists(m, text(config), JSON.stringify({ records: [{ dataPath: 'params_shard_0.bin', nbytes: 5 }, { dataPath: 'params_shard_1.bin' }] })) ?? '', /not the size/);
  assert.match(checkModelLists(m, text(config), JSON.stringify({ records: [{ dataPath: 'params_shard_0.bin' }] })) ?? '', /params_shard_1.bin.* not part/);
  assert.match(checkModelLists(m, text(config), JSON.stringify({ records: [{ dataPath: 'params_shard_9.bin' }] })) ?? '', /lacks/);
  assert.match(checkModelLists(m, '{', text(tensor)) ?? '', /not readable/);
});

// ---- Stand-ins: WebLLM's caches and a folder on a drive ----
function standInCaches() {
  const all = new Map<string, Map<string, { bytes: Uint8Array; type: string }>>();
  const open = async (name: string) => {
    let c = all.get(name);
    if (!c) all.set(name, c = new Map());
    const store = c;
    return {
      async match(url: string) {
        const hit = store.get(String(url));
        return hit ? new Response(hit.bytes.slice(), { headers: { 'Content-Type': hit.type } }) : undefined;
      },
      async put(url: string, res: Response) {
        const bytes = new Uint8Array(await res.arrayBuffer());
        store.set(String(url), { bytes, type: res.headers.get('Content-Type') ?? '' });
      },
      async delete(url: string) {
        return store.delete(String(url));
      },
    } as unknown as Cache;
  };
  return { all, caches: { open } as unknown as CacheStorage };
}

type Node = { files: Map<string, Uint8Array>; dirs: Map<string, Node> };
function standInFolder(name = 'USB STICK', gate?: { before: (file: string) => Promise<void> }) {
  const root: Node = { files: new Map(), dirs: new Map() };
  const wrap = (node: Node, n: string): DriveFolder => ({
    name: n,
    async file(f) {
      await gate?.before(f);
      const b = node.files.get(f);
      return b ? new File([b.slice() as BlobPart], f) : null;
    },
    async entries() {
      return [...[...node.files.keys()].map(f => ({ name: f, kind: 'file' as const })), ...[...node.dirs.keys()].map(f => ({ name: f, kind: 'folder' as const }))];
    },
    async folder(f, create = false) {
      let d = node.dirs.get(f);
      if (!d && create) node.dirs.set(f, d = { files: new Map(), dirs: new Map() });
      return d ? wrap(d, f) : null;
    },
    async write(f): Promise<DriveWritable> {
      const parts: Uint8Array[] = [];
      return {
        async write(data) {
          parts.push(typeof data === 'string' ? enc(data) : data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data.slice());
        },
        async close() {
          const all = new Uint8Array(parts.reduce((x, p) => x + p.length, 0));
          let at = 0;
          for (const p of parts) {
            all.set(p, at);
            at += p.length;
          }
          node.files.set(f, all);
        },
        async abort() {
          parts.length = 0;
        },
      };
    },
    async remove(f) {
      node.files.delete(f);
    },
  });
  return { root, folder: wrap(root, name) };
}

async function sourcesWith(files: Record<string, Uint8Array>, model: KnownModel, fetched: string[] = []): Promise<{ src: Sources; all: Map<string, Map<string, { bytes: Uint8Array; type: string }>> }> {
  const { all, caches } = standInCaches();
  const src: Sources = {
    caches, origin: ORIGIN,
    get: async (url: string) => {
      fetched.push(String(url));
      const name = Object.keys(FILES).find(n => String(url).endsWith('/' + n));
      return name ? new Response(FILES[name].slice()) : new Response('', { status: 404 });
    },
  };
  for (const [name, bytes] of Object.entries(files)) {
    const spot = cacheSpot(model, fileOf(name), ORIGIN);
    await (await caches.open(spot.cache)).put(spot.url, new Response(bytes.slice()));
  }
  return { src, all };
}
const never = new AbortController().signal;
const noAsk = async () => {
  throw new Error('should not ask');
};

test('a small model saved to a stand-in drive and loaded back: the same files under WebLLM\'s addresses; damaged files refused, nothing put in', async () => {
  // In this browser: everything but one shard (fetched from where WebLLM would fetch it).
  const fetched: string[] = [];
  const { src } = await sourcesWith(Object.fromEntries(Object.entries(FILES).filter(([n]) => n !== 'params_shard_1.bin')), MODEL, fetched);
  const drive = standInFolder();
  const steps: number[] = [];
  const r = await saveModelToDrive({ model: MODEL, folder: drive.folder, pins: PINS, replace: noAsk, onProgress: d => steps.push(d), signal: never, sources: src });
  assert.equal(r, 'saved');
  assert.deepEqual(fetched, [`${HF.model}params_shard_1.bin`], 'only the shard this browser did not hold was fetched');
  const saved = drive.root.dirs.get(ID)!;
  assert.ok(saved, 'a folder named after the model');
  for (const [n, b] of Object.entries(FILES)) assert.equal(sha(saved.files.get(n)!), sha(b), n);
  const list = JSON.parse(new TextDecoder().decode(saved.files.get(MANIFEST)!));
  assert.deepEqual(list, manifestOf(PINS), 'the checksum list: every file, its size and SHA-256');
  assert.ok(steps.length > 2 && steps[steps.length - 1] === Object.values(FILES).reduce((n, b) => n + b.length, 0), 'progress to the end');

  // Saving again asks before replacing anything; "keep" changes nothing.
  let asked: string[] = [];
  const again = await saveModelToDrive({ model: MODEL, folder: drive.folder, pins: PINS, replace: async names => ((asked = names), false), onProgress: () => undefined, signal: never, sources: src });
  assert.equal(again, 'kept');
  assert.deepEqual(asked.sort(), [...Object.keys(FILES), MANIFEST].sort());
  assert.ok(saved.files.has(MANIFEST), 'nothing changed');

  // Loading into a browser with none of it: every file where WebLLM looks.
  const fresh = await sourcesWith({}, MODEL);
  const loaded = await loadModelFromDrive({ folder: drive.folder, known: KNOWN, pinsFor: async () => PINS, onProgress: () => undefined, signal: never, sources: fresh.src });
  assert.ok(loaded !== 'stopped' && loaded.model.id === ID);
  for (const [n, b] of Object.entries(FILES)) {
    const spot = cacheSpot(MODEL, fileOf(n), ORIGIN);
    assert.equal(sha(fresh.all.get(spot.cache)!.get(spot.url)!.bytes), sha(b), `${n} in ${spot.cache}`);
  }
  assert.equal(fresh.all.get('webllm/wasm')!.get(HF.lib)!.type, 'application/wasm');
  // The picked folder may be the model's own folder too (found either way).
  const own = await loadModelFromDrive({ folder: (await drive.folder.folder(ID))!, known: KNOWN, pinsFor: async () => PINS, onProgress: () => undefined, signal: never, sources: (await sourcesWith({}, MODEL)).src });
  assert.ok(own !== 'stopped');

  // After the owner's copy onto the server: the copy moves to this site's addresses.
  {
    await moveInBrowser(MODEL, { ...MODEL, saved: true }, (loaded as Exclude<typeof loaded, 'stopped'>).manifest, fresh.src);
    assert.ok(fresh.all.get('webllm/model')!.has(`${ORIGIN}/models/${ID}/resolve/main/params_shard_0.bin`));
    assert.ok(!fresh.all.get('webllm/model')!.has(`${HF.model}params_shard_0.bin`));
    assert.ok(fresh.all.get('webllm/wasm')!.has(`${ORIGIN}/models/libs/${LIB}`));
  }

  // One byte changed in a shard: refused, and nothing at all put in this browser.
  const bad = saved.files.get('params_shard_1.bin')!.slice();
  bad[500] ^= 1;
  saved.files.set('params_shard_1.bin', bad);
  const empty = await sourcesWith({}, MODEL);
  await assert.rejects(loadModelFromDrive({ folder: drive.folder, known: KNOWN, pinsFor: async () => PINS, onProgress: () => undefined, signal: never, sources: empty.src }),
    (e: Error) => e instanceof DriveRefused && /params_shard_1\.bin.* does not match its checksum/.test(e.message));
  assert.equal([...empty.all.values()].reduce((n, c) => n + c.size, 0), 0, 'nothing put in');
  // A shard cut short, a file gone, a checksum list changed by hand to match the bad file (the pins still refuse it).
  saved.files.set('params_shard_1.bin', shard1.subarray(0, 100));
  await assert.rejects(loadModelFromDrive({ folder: drive.folder, known: KNOWN, pinsFor: async () => PINS, onProgress: () => undefined, signal: never, sources: empty.src }), /not the size/);
  saved.files.delete('params_shard_1.bin');
  await assert.rejects(loadModelFromDrive({ folder: drive.folder, known: KNOWN, pinsFor: async () => PINS, onProgress: () => undefined, signal: never, sources: empty.src }), /not on the drive/);
  saved.files.set('params_shard_1.bin', bad);
  const forged = manifestOf(PINS.map(f => (f.name === 'params_shard_1.bin' ? { ...f, sha256: sha(bad) } : f)));
  saved.files.set(MANIFEST, enc(JSON.stringify(forged)));
  await assert.rejects(loadModelFromDrive({ folder: drive.folder, known: KNOWN, pinsFor: async () => PINS, onProgress: () => undefined, signal: never, sources: empty.src }), /not the version .* pinned/);
  // With no pins (a model a person added, or no server), the forged list's own checksums are what is checked: it
  // loads, as the person's own copy; its program must still be the known one.
  const forgedLib = manifestOf(PINS.map(f => (f.kind === 'lib' ? { ...f, sha256: 'a'.repeat(64) } : f)));
  saved.files.set(MANIFEST, enc(JSON.stringify(forgedLib)));
  await assert.rejects(loadModelFromDrive({ folder: drive.folder, known: KNOWN, pinsFor: async () => null, onProgress: () => undefined, signal: never, sources: empty.src }), /program is not the version/);
  assert.equal([...empty.all.values()].reduce((n, c) => n + c.size, 0), 0, 'still nothing put in');
  // Not a TOMLIN OS model folder at all.
  await assert.rejects(loadModelFromDrive({ folder: standInFolder().folder, known: KNOWN, pinsFor: async () => PINS, onProgress: () => undefined, signal: never, sources: empty.src }), /no tomlinos-model\.json/);
});

test('Stop: a stopped save leaves no checksum list; a stopped load takes back what it put in', async () => {
  const { src } = await sourcesWith(FILES, MODEL);
  const drive = standInFolder();
  const stop = new AbortController();
  const r = await saveModelToDrive({ model: MODEL, folder: drive.folder, pins: PINS, replace: noAsk, signal: stop.signal, sources: src,
    onProgress: (_d, _t, words) => {
      if (words.includes('params_shard_0.bin')) stop.abort();
    } });
  assert.equal(r, 'stopped');
  assert.ok(!drive.root.dirs.get(ID)!.files.has(MANIFEST), 'no checksum list');
  assert.ok(!drive.root.dirs.get(ID)!.files.has('params_shard_0.bin'), 'the file being written when Stop was pressed is not left half-written');
  // A whole save, then a load stopped in its second pass (copying into the browser).
  assert.equal(await saveModelToDrive({ model: MODEL, folder: drive.folder, pins: PINS, replace: async () => true, onProgress: () => undefined, signal: never, sources: src }), 'saved');
  const into = await sourcesWith({}, MODEL);
  const halt = new AbortController();
  const loaded = await loadModelFromDrive({ folder: drive.folder, known: KNOWN, pinsFor: async () => PINS, signal: halt.signal, sources: into.src,
    onProgress: (_d, _t, words) => {
      if (words.startsWith('Copying params_shard_0.bin')) halt.abort();
    } });
  assert.equal(loaded, 'stopped');
  assert.equal([...into.all.values()].reduce((n, c) => n + c.size, 0), 0, 'what the stopped load put in was taken out again');
});

test('a folder upload (Firefox, Safari) reads as a read-only folder; the model found inside it', async () => {
  const files = [...Object.entries(FILES), [MANIFEST, enc(JSON.stringify(manifestOf()))] as const].map(([n, b]) => {
    const f = new File([b.slice() as BlobPart], n);
    Object.defineProperty(f, 'webkitRelativePath', { value: `E-drive/${ID}/${n}` });
    return f;
  });
  const folder = folderFromFiles(files);
  assert.equal(folder.name, 'E-drive');
  assert.equal(folder.write, undefined, 'read-only');
  const into = await sourcesWith({}, MODEL);
  const loaded = await loadModelFromDrive({ folder, known: KNOWN, pinsFor: async () => null, onProgress: () => undefined, signal: never, sources: into.src });
  assert.ok(loaded !== 'stopped' && loaded.manifest.files.length === 6);
});

test('a stopped or refused load leaves a copy this browser already held; only what it filled from empty is taken out', async () => {
  const { src } = await sourcesWith(FILES, MODEL);
  const drive = standInFolder();
  assert.equal(await saveModelToDrive({ model: MODEL, folder: drive.folder, pins: PINS, replace: noAsk, onProgress: () => undefined, signal: never, sources: src }), 'saved');
  // This browser already holds a working copy of the config and the first shard (the same model).
  const into = await sourcesWith({ 'mlc-chat-config.json': config, 'params_shard_0.bin': shard0 }, MODEL);
  const halt = new AbortController();
  const loaded = await loadModelFromDrive({ folder: drive.folder, known: KNOWN, pinsFor: async () => PINS, signal: halt.signal, sources: into.src,
    onProgress: (_d, _t, words) => {
      if (words.startsWith('Copying params_shard_1.bin')) halt.abort();
    } });
  assert.equal(loaded, 'stopped');
  const held = [...into.all.entries()].flatMap(([c, m]) => [...m.keys()].map(u => `${c} ${u.split('/').pop()}`)).sort();
  assert.deepEqual(held, ['webllm/config mlc-chat-config.json', 'webllm/model params_shard_0.bin'], 'the copies held before stay; the ones this load put in are gone');
  const spot = cacheSpot(MODEL, fileOf('params_shard_0.bin'), ORIGIN);
  assert.equal(sha(into.all.get(spot.cache)!.get(spot.url)!.bytes), sha(shard0), 'and they are whole');
});

test('a refusal reads as a whole sentence after "Not loaded from the drive:"', async () => {
  const drive = standInFolder();
  const empty = await sourcesWith({}, MODEL);
  const reason = await loadModelFromDrive({ folder: drive.folder, known: KNOWN, pinsFor: async () => PINS, onProgress: () => undefined, signal: never, sources: empty.src })
    .then(() => '', (e: Error) => (e instanceof DriveRefused ? e.message : 'not a refusal'));
  assert.match(reason, /^There is no tomlinos-model\.json/);
  const refusals = [null, { ...manifestOf(), id: 'someone/Evil-7B' }, { ...manifestOf(), lib: 'other.wasm' }, manifestOf(PINS.filter(f => f.kind !== 'lib')), manifestOf(PINS.filter(f => f.name !== 'params_shard_1.bin'))]
    .map(raw => checkManifest(raw, KNOWN, PINS)).map(r => ('problem' in r ? r.problem : ''));
  for (const r of refusals) assert.match(r, /^(The |“)/, `begins as a sentence: ${r}`);
  assert.match(checkModelLists({ tomlinosModel: 1, id: ID, lib: LIB, files: PINS }, '{', null) ?? '', /^A list inside the model/);
});

test('the copy onto this TOMLIN OS stops, in words, when the server takes nothing three times in a row', async () => {
  const drive = standInFolder();
  const { src } = await sourcesWith(FILES, MODEL);
  await saveModelToDrive({ model: MODEL, folder: drive.folder, pins: PINS, replace: noAsk, onProgress: () => undefined, signal: never, sources: src });
  const loaded = await loadModelFromDrive({ folder: drive.folder, known: KNOWN, pinsFor: async () => PINS, onProgress: () => undefined, signal: never, sources: (await sourcesWith({}, MODEL)).src });
  assert.ok(loaded !== 'stopped');
  const plan = PINS.map(f => ({ kind: f.kind, path: f.name, size: f.size, have: 0 }));
  let puts = 0;
  const stuck = {
    call: async () => ({ saved: false, files: plan }),
    sendBytes: async () => {
      puts++;
      return { saved: false, have: 0 };
    },
  } as unknown as Parameters<typeof copyToServer>[0];
  await assert.rejects(copyToServer(stuck, loaded as Exclude<typeof loaded, 'stopped'>, null, () => undefined, never), (e: Error) => e.message === STALLED);
  assert.equal(puts, 3, 'asked three times, then given up');
  // A server that takes every piece is never cut short.
  const held = new Map<string, number>();
  const good = {
    call: async () => ({ saved: false, files: plan }),
    sendBytes: async (_op: string, q: Record<string, string>, bytes: Blob) => {
      const have = Number(q.at) + bytes.size;
      held.set(q.path, have);
      const whole = PINS.every(f => (held.get(f.name) ?? -1) >= f.size);
      return { saved: whole, have };
    },
  } as unknown as Parameters<typeof copyToServer>[0];
  assert.equal(await copyToServer(good, loaded as Exclude<typeof loaded, 'stopped'>, null, () => undefined, never), true);
});
