// An on-device AI model on a drive: Settings › AI's "Save model to a drive..." and "Load model from a drive...".
//
// Saving writes the model's files into a folder named after the model (on a USB stick, a second hard disk, any folder),
// then a checksum list, tomlinos-model.json: every file's name, size and SHA-256. The files come from this browser's own
// copy (WebLLM's Cache Storage) or, for a file it does not hold, from where the model is published. The checksum list
// is written last, so a save that was stopped has none and cannot be loaded from.
//
// Loading treats everything on the drive as untrusted: the checksum list must name a model TOMLIN OS knows, its program
// by that model's own name, and only the file names a model of this kind has (no path parts), each with a size in
// bounds. Where the server gives the pinned versions (models.php op=files), every file must be the pinned one. Then
// every file is read and its SHA-256 worked out, a piece at a time, and only when ALL match are they put where WebLLM
// looks first: its caches webllm/model, webllm/config and webllm/wasm under the very addresses it would fetch them from
// (engine.ts modelUrls). The model then starts with no download. The program (code that runs on the graphics chip) is
// checked against its pinned checksum again when the model starts (engine.ts checkedLib).
//
// For the owner, the files can also go onto the server's model store (models.php op=drivestart and op=driveput), where
// each file is checked against its pin before it is kept.
import { Sha256 } from '../../core/sha256.ts';
import type { Identity } from '../../auth/identity.ts';
import { driveNameProblem, streamInto, type DriveFolder } from '../../shell/drive.ts';
import type { ServiceApi } from '../../net/service.ts';
import { fetchModelFile, modelUrls, type LoadableModel } from './engine.ts';

export const MANIFEST = 'tomlinos-model.json';
/** The biggest file a model of this kind has is about 300 MB; anything past these is not a model file. */
export const MAX_FILE_BYTES = 4 * 1024 ** 3;
/** Text files (the config, the tensor list, the tokenizer) are a few MB at most. */
export const MAX_SMALL_BYTES = 64 * 1024 ** 2;
export const MAX_TOTAL_BYTES = 32 * 1024 ** 3;
export const MAX_FILES = 400;
const MAX_MANIFEST_BYTES = 1024 * 1024;
/** One request's share of a file sent to the server (a host's post_max_size is often only 8 MB). */
export const SERVER_PIECE_BYTES = 4 * 1024 * 1024;
/** Answers in a row that took no more of the file: then the copy onto the server is given up as stalled. */
export const STALL_ROUNDS = 3;
export const STALLED = 'The server stopped taking the model\'s files (three tries in a row added nothing), so the copy onto this TOMLIN OS stopped. Try again later: it carries on from where it stopped.';

/** The file names an MLC model has. Nothing else is read from a drive, or put where WebLLM looks. */
const MODEL_FILE = /^(?:mlc-chat-config\.json|(?:tensor|ndarray)-cache(?:-b16)?\.json|tokenizer\.json|tokenizer\.model|tokenizer_config\.json|merges\.txt|vocab\.json|added_tokens\.json|special_tokens_map\.json|params_shard_\d{1,5}\.bin)$/;
const LIB_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}\.wasm$/;
const SHA = /^[0-9a-f]{64}$/;

export interface ModelFile {
  /** 'lib' is the model's program (code); 'model' everything else (data). */
  kind: 'model' | 'lib';
  name: string;
  size: number;
  sha256: string;
}
export interface Manifest {
  tomlinosModel: 1;
  id: string;
  lib: string;
  files: ModelFile[];
}
/** A model as Settings › AI knows it: what is needed to find its files and check them. */
export type KnownModel = Pick<LoadableModel, 'id' | 'lib' | 'saved' | 'from' | 'libSha256'> & { name: string };

/** Why a file name cannot be one of this model's, or null. */
export function modelFileProblem(name: unknown, kind: unknown, lib: string): string | null {
  const plain = driveNameProblem(name);
  if (plain) return plain;
  if (kind === 'lib') return name === lib && LIB_FILE.test(name as string) ? null : 'it is not this model\'s program';
  if (kind !== 'model') return 'it is neither model data nor its program';
  return MODEL_FILE.test(name as string) ? null : 'it is not a file an AI model of this kind has';
}

const small = (name: string) => !name.endsWith('.bin');

/** WebLLM's own rule for a model's address (its cleanModelUrl): a slash at the end, and resolve/main/ unless given. */
export function webllmBase(url: string): string {
  let u = url.endsWith('/') ? url : url + '/';
  if (!/.+\/resolve\/.+\//.test(u)) u += 'resolve/main/';
  return new URL(u).href;
}

/** Where WebLLM keeps one file of a model: its cache, and the address it is kept under. */
export function cacheSpot(model: KnownModel, file: Pick<ModelFile, 'kind' | 'name'>, origin: string): { cache: 'webllm/model' | 'webllm/config' | 'webllm/wasm'; url: string } {
  const urls = modelUrls(model, origin);
  if (file.kind === 'lib') return { cache: 'webllm/wasm', url: new URL(urls.lib).href };
  const url = new URL(file.name, webllmBase(urls.model)).href;
  return { cache: file.name === 'mlc-chat-config.json' ? 'webllm/config' : 'webllm/model', url };
}

/** The pinned files as the server lists them (models.php op=files), in this file's own shape. */
export function filesFromPins(pins: Array<{ kind: string; path: string; size: number; sha256: string }>): ModelFile[] {
  return pins.map(p => ({ kind: p.kind === 'lib' ? 'lib' : 'model', name: p.path, size: p.size, sha256: p.sha256 }));
}

/**
 * The checksum list from a drive, checked before anything else is read: it must name a model TOMLIN OS knows, and list
 * that model's files only, each once, each with a size in bounds and a SHA-256. `pins`, when the server gave them, must
 * be matched exactly (every pinned file there, none other, the same sizes and checksums). Returns the list as TOMLIN OS
 * writes it (nothing else carried over) with its model, or the reason it is refused.
 */
export function checkManifest(raw: unknown, known: KnownModel[], pins: ModelFile[] | null): { manifest: Manifest; model: KnownModel } | { problem: string } {
  const no = (problem: string) => ({ problem });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return no('The checksum list on the drive is not one TOMLIN OS wrote');
  const m = raw as Record<string, unknown>;
  if (m.tomlinosModel !== 1) return no('The checksum list on the drive is not one this version of TOMLIN OS reads');
  const model = typeof m.id === 'string' ? known.find(k => k.id === m.id) : undefined;
  if (!model) return no(`The drive holds a model this TOMLIN OS does not know (${String(m.id).slice(0, 80)})`);
  if (m.lib !== model.lib) return no(`The saved model's program is not ${model.name}'s`);
  if (!Array.isArray(m.files) || !m.files.length || m.files.length > MAX_FILES) return no('The checksum list on the drive has no files, or far too many');
  const files: ModelFile[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const f of m.files as unknown[]) {
    if (!f || typeof f !== 'object') return no('The checksum list on the drive is damaged');
    const { name, kind, size, sha256 } = f as Record<string, unknown>;
    const why = modelFileProblem(name, kind, model.lib);
    if (why) return no(`“${String(name).slice(0, 80)}” cannot be loaded: ${why}`);
    const n = name as string;
    // Drives formatted FAT or exFAT, and Windows, see names in any case as the same file.
    if (seen.has(n.toLowerCase())) return no(`“${n}” is listed twice in the checksum list`);
    seen.add(n.toLowerCase());
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0 || size > (small(n) ? MAX_SMALL_BYTES : MAX_FILE_BYTES)) return no(`“${n}” has a size no such file has`);
    if (typeof sha256 !== 'string' || !SHA.test(sha256)) return no(`“${n}” has no proper checksum`);
    total += size;
    files.push({ kind: kind as 'model' | 'lib', name: n, size, sha256 });
  }
  if (total > MAX_TOTAL_BYTES) return no('The files on the drive add up to more than any model TOMLIN OS runs');
  const libs = files.filter(f => f.kind === 'lib');
  if (libs.length !== 1) return no('The drive does not hold the model\'s program exactly once');
  if (!model.libSha256) return no(`${model.name}'s program has no checksum to check it against, so it is not loaded`);
  if (libs[0].sha256 !== model.libSha256) return no(`The saved model's program is not the version ${model.name} is pinned to`);
  if (!files.some(f => f.name === 'mlc-chat-config.json')) return no('The model on the drive has no mlc-chat-config.json');
  if (pins) {
    for (const f of files) {
      const pin = pins.find(p => p.kind === f.kind && p.name === f.name);
      if (!pin) return no(`“${f.name}” is not one of ${model.name}'s pinned files`);
      if (pin.size !== f.size || pin.sha256 !== f.sha256) return no(`“${f.name}” is not the version of ${model.name} this TOMLIN OS is pinned to`);
    }
    const lacking = pins.find(p => !files.some(f => f.kind === p.kind && f.name === p.name));
    if (lacking) return no(`The model on the drive lacks “${lacking.name}”`);
  } else if (!files.some(f => f.name === 'tensor-cache.json')) {
    return no('The model on the drive has no tensor-cache.json');
  }
  return { manifest: { tomlinosModel: 1, id: model.id, lib: model.lib, files }, model };
}

/**
 * With no pins to match (a model a person added, or no server), the model's own two lists must agree with the checksum
 * list: every tokenizer file mlc-chat-config.json names, and every shard tensor-cache.json names at its size, must be
 * there, and no shard it does not name. Null when they agree, else the reason.
 */
export function checkModelLists(manifest: Manifest, configText: string, tensorText: string | null): string | null {
  const byName = new Map(manifest.files.map(f => [f.name, f]));
  let config: unknown;
  let tensor: unknown;
  try {
    config = JSON.parse(configText);
    tensor = tensorText === null ? null : JSON.parse(tensorText);
  } catch {
    return 'A list inside the model is not readable';
  }
  const tok = (config as { tokenizer_files?: unknown })?.tokenizer_files;
  if (tok !== undefined) {
    if (!Array.isArray(tok)) return 'The model\'s mlc-chat-config.json is damaged';
    for (const t of tok) if (typeof t !== 'string' || !byName.has(t)) return `The model on the drive lacks the tokenizer file “${String(t).slice(0, 80)}”`;
  }
  if (tensor === null) return null;
  const records = (tensor as { records?: unknown })?.records;
  if (!Array.isArray(records)) return 'The model\'s tensor-cache.json is damaged';
  const named = new Set<string>();
  for (const r of records) {
    const path = (r as { dataPath?: unknown })?.dataPath;
    const bytes = (r as { nbytes?: unknown })?.nbytes;
    if (typeof path !== 'string' || !byName.has(path)) return `The model on the drive lacks “${String(path).slice(0, 80)}”`;
    if (typeof bytes === 'number' && byName.get(path)!.size !== bytes) return `“${path}” is not the size the model's list says`;
    named.add(path);
  }
  const extra = manifest.files.find(f => f.name.endsWith('.bin') && !named.has(f.name));
  return extra ? `“${extra.name}” is not part of this model` : null;
}

/** Progress: bytes done of bytes in all, and what is being done in words. */
export type Progress = (done: number, total: number, words: string) => void;

/** Tests and the page's own fetch: where a file is read when this browser does not hold it. */
export interface Sources {
  /** WebLLM's caches (window.caches). */
  caches: CacheStorage;
  get(url: string, signal?: AbortSignal): Promise<Response>;
  origin: string;
}
const pageSources = (): Sources => ({ caches: globalThis.caches, get: fetchModelFile, origin: location.origin });

/** One file of the model as a stream: this browser's copy when it holds one, else fetched from where WebLLM would. */
async function openSource(model: KnownModel, file: Pick<ModelFile, 'kind' | 'name'>, src: Sources, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
  const spot = cacheSpot(model, file, src.origin);
  const kept = await (await src.caches.open(spot.cache)).match(spot.url);
  if (kept?.body) return kept.body;
  const res = await src.get(spot.url, signal).catch(error => {
    if ((error as Error)?.name === 'AbortError') throw error;
    throw new Error(`“${file.name}” is not in this browser and could not be fetched (check the connection)`);
  });
  if (!res.ok || !res.body) throw new Error(`“${file.name}” could not be fetched (${res.status})`);
  return res.body;
}

async function readText(stream: ReadableStream<Uint8Array>, limit: number): Promise<string> {
  const parts: Uint8Array[] = [];
  let n = 0;
  const reader = stream.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > limit) {
      void reader.cancel();
      throw new Error('a list inside the model is far too big');
    }
    parts.push(value);
  }
  return new TextDecoder().decode(joinBytes(parts));
}

function joinBytes(parts: Uint8Array[]): Uint8Array {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

/**
 * The files to save: the pinned list when the server gave one; else what WebLLM needs, as the model's own lists name
 * them (sizes and checksums worked out while saving).
 */
async function filesToSave(model: KnownModel, pins: ModelFile[] | null, src: Sources, signal: AbortSignal): Promise<Array<Pick<ModelFile, 'kind' | 'name'> & { size?: number; sha256?: string }>> {
  if (pins) return pins;
  const config = JSON.parse(await readText(await openSource(model, { kind: 'model', name: 'mlc-chat-config.json' }, src, signal), MAX_SMALL_BYTES)) as { tokenizer_files?: unknown };
  const tensor = JSON.parse(await readText(await openSource(model, { kind: 'model', name: 'tensor-cache.json' }, src, signal), MAX_SMALL_BYTES)) as { records?: Array<{ dataPath?: unknown; nbytes?: unknown }> };
  const names = new Set<string>(['mlc-chat-config.json', 'tensor-cache.json']);
  for (const t of Array.isArray(config.tokenizer_files) ? config.tokenizer_files : []) if (typeof t === 'string') names.add(t);
  const sizes = new Map<string, number>();
  for (const r of Array.isArray(tensor.records) ? tensor.records : []) {
    if (typeof r.dataPath === 'string') {
      names.add(r.dataPath);
      if (typeof r.nbytes === 'number') sizes.set(r.dataPath, r.nbytes);
    }
  }
  const out: Array<Pick<ModelFile, 'kind' | 'name'> & { size?: number }> = [];
  for (const name of names) {
    const why = modelFileProblem(name, 'model', model.lib);
    if (why) throw new Error(`the model names a file “${name.slice(0, 80)}” that cannot be saved: ${why}`);
    out.push({ kind: 'model', name, size: sizes.get(name) });
  }
  return [...out, { kind: 'lib', name: model.lib }];
}

export interface SaveOptions {
  model: KnownModel;
  /** The folder the person picked: a folder named after the model is made in it. */
  folder: DriveFolder;
  pins: ModelFile[] | null;
  /** Asked when the drive already has some of these files: true replaces them. */
  replace(names: string[]): Promise<boolean>;
  onProgress: Progress;
  signal: AbortSignal;
  sources?: Sources;
}

/**
 * Saves the model to the drive. 'saved'; 'stopped' (Stop pressed: no checksum list is left, so the half-saved copy is
 * never loaded); 'kept' (the person chose not to replace what was there). A problem is thrown in words.
 */
export async function saveModelToDrive(o: SaveOptions): Promise<'saved' | 'stopped' | 'kept'> {
  const src = o.sources ?? pageSources();
  if (!o.folder.write) throw new Error('this folder cannot be written to');
  const files = await filesToSave(o.model, o.pins, src, o.signal);
  const into = await o.folder.folder(o.model.id, true);
  if (!into?.write || !into.remove) throw new Error('a folder for the model could not be made on the drive');
  const there = new Set((await into.entries()).filter(e => e.kind === 'file').map(e => e.name.toLowerCase()));
  const clash = [...files.map(f => f.name), MANIFEST].filter(n => there.has(n.toLowerCase()));
  if (clash.length && !(await o.replace(clash))) return 'kept';
  // The old checksum list goes first: a save stopped part-way must never pass as whole.
  if (there.has(MANIFEST)) await into.remove(MANIFEST);
  const total = files.reduce((n, f) => n + (f.size ?? 0), 0);
  let done = 0;
  const listed: ModelFile[] = [];
  for (const f of files) {
    if (o.signal.aborted) return 'stopped';
    o.onProgress(done, total, `Saving ${f.name}`);
    const sha = new Sha256();
    let size = 0;
    // Making a new file on a drive makes it empty at once: one this save made is taken away again if it is not finished.
    const fresh = !there.has(f.name.toLowerCase());
    const tidy = async () => {
      if (fresh) await into.remove!(f.name).catch(() => undefined);
    };
    const out = await into.write(f.name);
    let source: ReadableStream<Uint8Array>;
    try {
      source = await openSource(o.model, f, src, o.signal);
    } catch (error) {
      await out.abort().catch(() => undefined);
      await tidy();
      throw error;
    }
    const whole = await streamInto(source, out, o.signal, chunk => {
      size += chunk.length;
      if (size > MAX_FILE_BYTES || (f.size !== undefined && size > f.size)) throw new Error(`the copy of “${f.name}” is bigger than it should be`);
      sha.update(chunk);
      done += chunk.length;
      o.onProgress(done, total, `Saving ${f.name}`);
    }).catch(async error => {
      await tidy();
      if ((error as Error)?.name === 'AbortError') return false;
      throw error;
    });
    if (!whole) {
      await tidy();
      return 'stopped';
    }
    const sum = sha.hex();
    if ((f.size !== undefined && size !== f.size) || (f.sha256 && sum !== f.sha256)) {
      await into.remove(f.name).catch(() => undefined);
      throw new Error(`the copy of “${f.name}” in this browser is not the version it should be (damaged?), so the save stopped. Start the model once (it fetches the file again), then save again`);
    }
    listed.push({ kind: f.kind, name: f.name, size, sha256: sum });
  }
  if (o.signal.aborted) return 'stopped';
  const manifest: Manifest = { tomlinosModel: 1, id: o.model.id, lib: o.model.lib, files: listed };
  const out = await into.write(MANIFEST);
  await out.write(JSON.stringify(manifest, null, 1) + '\n');
  await out.close();
  return 'saved';
}

/** The folder the person picked, or the one folder in it that holds a checksum list. */
async function findModelFolder(folder: DriveFolder): Promise<DriveFolder> {
  if (await folder.file(MANIFEST)) return folder;
  const found: DriveFolder[] = [];
  for (const e of await folder.entries()) {
    if (e.kind !== 'folder' || driveNameProblem(e.name)) continue;
    const sub = await folder.folder(e.name);
    if (sub && (await sub.file(MANIFEST))) found.push(sub);
    if (found.length > 1) throw new Error('This folder holds more than one saved model: pick the folder of the one to load');
  }
  if (!found.length) throw new Error(`There is no ${MANIFEST} (the checksum list a saved model has) in this folder or the folders in it`);
  return found[0];
}

/** Reads a drive file a piece at a time, checking its size as it goes; returns its SHA-256 (or null when stopped). */
async function hashFile(file: File, want: number, signal: AbortSignal, onBytes: (n: number) => void, keep?: Uint8Array[]): Promise<string | null> {
  const sha = new Sha256();
  const reader = file.stream().getReader();
  let n = 0;
  try {
    for (;;) {
      if (signal.aborted) return null;
      const { value, done } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > want) return '';
      sha.update(value);
      keep?.push(value);
      onBytes(value.length);
    }
  } finally {
    if (n > want || signal.aborted) void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  return n === want ? sha.hex() : '';
}

const typeOf = (name: string) => (name.endsWith('.wasm') ? 'application/wasm' : name.endsWith('.json') ? 'application/json' : 'application/octet-stream');

export interface LoadOptions {
  folder: DriveFolder;
  /** The models TOMLIN OS knows (built-in and the person's own), as Settings › AI lists them. */
  known: KnownModel[];
  /** The pinned files of a model, when the server has them (null: none known, e.g. a model the person added). */
  pinsFor(id: string): Promise<ModelFile[] | null>;
  onProgress: Progress;
  signal: AbortSignal;
  sources?: Sources;
}
export interface Loaded {
  model: KnownModel;
  manifest: Manifest;
  /** The folder the model was found in (for the owner's copy onto the server). */
  folder: DriveFolder;
}

/**
 * The reason a drive's model was refused, as a whole sentence without its full stop ("The checksum list on the drive
 * is damaged", "“tokenizer.json” is not on the drive"): nothing was put in this browser.
 */
export class DriveRefused extends Error {}

/**
 * Loads a model from the drive into this browser: everything checked first (the checksum list, then every file's
 * size and SHA-256), then copied where WebLLM looks, each file checked again as it goes in. 'stopped' when Stop was
 * pressed; a refusal is thrown as DriveRefused. Either way nothing half-copied is left: what this load put in WebLLM's
 * caches is taken out again.
 */
export async function loadModelFromDrive(o: LoadOptions): Promise<Loaded | 'stopped'> {
  const src = o.sources ?? pageSources();
  const refuse = (why: string): never => {
    throw new DriveRefused(why);
  };
  const folder = await findModelFolder(o.folder).catch(error => refuse((error as Error).message));
  const listFile = (await folder.file(MANIFEST))!;
  if (listFile.size > MAX_MANIFEST_BYTES) refuse('The checksum list on the drive is far too big');
  let raw: unknown;
  try {
    raw = JSON.parse(await listFile.text());
  } catch {
    refuse('The checksum list on the drive is not readable');
  }
  const named = raw && typeof raw === 'object' ? (raw as { id?: unknown }).id : undefined;
  const pins = typeof named === 'string' && o.known.some(k => k.id === named) ? await o.pinsFor(named) : null;
  const checked = checkManifest(raw, o.known, pins);
  if ('problem' in checked) return refuse(checked.problem);
  const { manifest, model } = checked;
  const total = manifest.files.reduce((n, f) => n + f.size, 0) * 2;
  let done = 0;
  // Pass 1: every file there, at its size, with its checksum. Nothing is put anywhere yet.
  const texts = new Map<string, Uint8Array[]>();
  for (const f of manifest.files) {
    const file = await folder.file(f.name);
    if (!file) refuse(`“${f.name}” is not on the drive`);
    if (file!.size !== f.size) refuse(`“${f.name}” on the drive is not the size its checksum list says (damaged, or changed)`);
    o.onProgress(done, total, `Checking ${f.name}`);
    const keep = f.name === 'mlc-chat-config.json' || f.name === 'tensor-cache.json' ? [] : undefined;
    const sum = await hashFile(file!, f.size, o.signal, n => {
      done += n;
      o.onProgress(done, total, `Checking ${f.name}`);
    }, keep);
    if (sum === null) return 'stopped';
    if (sum !== f.sha256) refuse(`“${f.name}” on the drive does not match its checksum (damaged, or changed)`);
    if (keep) texts.set(f.name, keep);
  }
  if (!pins) {
    const text = (name: string) => {
      const parts = texts.get(name);
      return parts ? new TextDecoder().decode(joinBytes(parts)) : null;
    };
    const why = checkModelLists(manifest, text('mlc-chat-config.json') ?? '', text('tensor-cache.json'));
    if (why) refuse(why);
  }
  // Pass 2: into WebLLM's caches, each file checked again on the way (a drive could change between the passes).
  // Only the addresses this load filled from empty are taken out again when it stops or fails: a copy this browser
  // already held stays (it may be the working copy of this very model, gigabytes to fetch again).
  const put: Array<{ cache: Cache; url: string }> = [];
  const undo = async () => {
    for (const p of put) await p.cache.delete(p.url).catch(() => false);
  };
  try {
    for (const f of manifest.files) {
      if (o.signal.aborted) {
        await undo();
        return 'stopped';
      }
      const file = await folder.file(f.name);
      if (!file || file.size !== f.size) refuse(`“${f.name}” on the drive changed while it was being loaded`);
      const spot = cacheSpot(model, f, src.origin);
      const cache = await src.caches.open(spot.cache);
      const sha = new Sha256();
      let n = 0;
      const signal = o.signal;
      const body = file!.stream().pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
          n += chunk.length;
          if (n > f.size) throw new Error('the file grew');
          sha.update(chunk);
          done += chunk.length;
          o.onProgress(done, total, `Copying ${f.name} into this browser`);
          controller.enqueue(chunk);
        },
      }));
      // A put whose stream fails stores nothing (the copy there before, if any, stays as it was).
      if (!(await cache.match(spot.url))) put.push({ cache, url: spot.url });
      try {
        await cache.put(spot.url, new Response(body, { headers: { 'Content-Type': typeOf(f.name), 'Content-Length': String(f.size) } }));
      } catch (error) {
        if (signal.aborted) {
          await undo();
          return 'stopped';
        }
        throw error;
      }
      if (n !== f.size || sha.hex() !== f.sha256) {
        // What went in is not the checked file, and it took the place of any copy there before: it goes either way.
        await cache.delete(spot.url).catch(() => false);
        refuse(`“${f.name}” on the drive changed while it was being loaded`);
      }
    }
  } catch (error) {
    await undo();
    throw error;
  }
  return { model, manifest, folder };
}

/**
 * The owner's copy onto this TOMLIN OS: the server makes its save plan from the pins (with the owner's password, as
 * Save to this TOMLIN OS asks), then takes each file in pieces, from where it stopped, and checks each against its
 * pin before keeping it. True when the server has the whole model; false when stopped.
 */
export async function copyToServer(api: ServiceApi, loaded: Loaded, who: Identity | null, onProgress: Progress, signal: AbortSignal): Promise<boolean> {
  const start = await api.call<{ saved: boolean; files?: Array<{ kind: string; path: string; size: number; have: number }> }>('drivestart', { body: { id: loaded.model.id, ...who }, signal });
  if (start.saved) return true;
  const plan = start.files ?? [];
  const total = plan.reduce((n, f) => n + f.size, 0);
  let done = plan.reduce((n, f) => n + Math.min(f.have, f.size), 0);
  for (const f of plan) {
    if (f.have >= f.size && f.size > 0) continue;
    const mine = loaded.manifest.files.find(x => x.kind === f.kind && x.name === f.path);
    const file = mine ? await loaded.folder.file(mine.name) : null;
    if (!file || file.size !== f.size) throw new Error(`“${f.path}” is not on the drive at its size, so the copy onto this TOMLIN OS stopped`);
    let at = f.have;
    let still = 0;
    for (;;) {
      if (signal.aborted) return false;
      if (still >= STALL_ROUNDS) throw new Error(STALLED);
      const piece = file.slice(at, Math.min(f.size, at + SERVER_PIECE_BYTES));
      let r: { saved: boolean; have: number };
      try {
        r = await api.sendBytes<{ saved: boolean; have: number }>('driveput', { id: loaded.model.id, kind: f.kind, path: f.path, at: String(at) }, piece, signal);
      } catch (error) {
        // The server holds a different amount of this file (a piece arrived but its answer did not): carry on from there.
        const have = (error as { status?: number; data?: { have?: unknown } }).data?.have;
        if ((error as { status?: number }).status !== 409 || typeof have !== 'number' || have === at) throw error;
        r = { saved: false, have };
      }
      // A server that keeps answering "not saved" without taking more is not asked again and again.
      const have = typeof r.have === 'number' && Number.isSafeInteger(r.have) ? r.have : at;
      still = r.saved || have !== at ? 0 : still + 1;
      done += have - at;
      at = have;
      onProgress(done, total, `Copying ${f.path} onto this TOMLIN OS`);
      if (r.saved) return true;
      if (at >= f.size) break;
    }
  }
  return false;
}

/**
 * After the owner's copy onto this TOMLIN OS the model is fetched from here, under this site's addresses: the copy this
 * load put in the browser moves to those addresses (one file at a time, streamed), so it still starts with no download.
 */
export async function moveInBrowser(before: KnownModel, after: KnownModel, manifest: Manifest, sources?: Sources): Promise<void> {
  const src = sources ?? pageSources();
  for (const f of manifest.files) {
    const from = cacheSpot(before, f, src.origin);
    const to = cacheSpot(after, f, src.origin);
    if (from.url === to.url) continue;
    const cache = await src.caches.open(from.cache);
    const kept = await cache.match(from.url);
    if (!kept) continue;
    await (await src.caches.open(to.cache)).put(to.url, kept);
    await cache.delete(from.url);
  }
}

/**
 * Firefox and Safari: the model's files as downloads (into the Downloads folder) with the checksum list, to copy onto a
 * drive by hand. The small files come through this page; each big one is a plain link to where it is kept, so the
 * browser writes it to disk as it arrives and never holds it in memory.
 */
export async function downloadModel(model: KnownModel, pins: ModelFile[] | null, save: (name: string, data: Blob | string) => void, signal: AbortSignal, sources?: Sources): Promise<boolean> {
  const src = sources ?? pageSources();
  const files = await filesToSave(model, pins, src, signal);
  const listed: ModelFile[] = [];
  for (const f of files) {
    if (signal.aborted) return false;
    const stream = await openSource(model, f, src, signal);
    const sha = new Sha256();
    const parts: Uint8Array[] = [];
    let size = 0;
    const keep = small(f.name);
    const reader = stream.getReader();
    // A big file's checksum is the pin's when there is one (nothing to read); otherwise it is worked out as it streams.
    if (keep || !f.sha256) {
      for (;;) {
        if (signal.aborted) {
          void reader.cancel();
          return false;
        }
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        sha.update(value);
        if (keep) parts.push(value);
      }
    } else {
      void reader.cancel();
      size = f.size ?? 0;
    }
    const sum = f.sha256 && !keep ? f.sha256 : sha.hex();
    if (f.sha256 && sum !== f.sha256) throw new Error(`the copy of “${f.name}” in this browser is not the version it should be`);
    if (keep) save(f.name, new Blob(parts as BlobPart[], { type: typeOf(f.name) }));
    else save(f.name, cacheSpot(model, f, src.origin).url);
    listed.push({ kind: f.kind, name: f.name, size, sha256: sum });
  }
  save(MANIFEST, new Blob([JSON.stringify({ tomlinosModel: 1, id: model.id, lib: model.lib, files: listed }, null, 1) + '\n'], { type: 'application/json' }));
  return true;
}
