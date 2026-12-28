// Finding more on-device models on Hugging Face, and the person's own list of the ones they added (kept in their files,
// /System/ai-models.json). Only models in MLC's format (the one WebLLM runs; Hugging Face tags them "mlc-llm") are
// searched, and a result can be added only when it is the same kind of model as one of the MLC team's own WebGPU
// programs (modellibs.ts): that program runs it, never code from the model's own repository. The search itself is
// what the person asks for: words, then drop-down filters (size, kind of compression, order). It does not guess what
// a computer can run.
//
// Everything here talks to huggingface.co from the browser (the page's security policy allows it); the text helpers
// are plain functions, tested in Node with a stand-in for fetch.
import type { FileSystem } from '../../fs/fs.ts';
import { jsonFile } from '../../shell/jsonfile.ts';
import { MODEL_LIBS, type ModelLib } from './modellibs.ts';
import { libKey } from './libkey.ts';
import { BUILT_IN_MODELS, nameAddedModels, type InstalledModel } from './engine.ts';

export const HF = 'https://huggingface.co';
/** A repository name as Hugging Face makes them: owner/name, each starting with a letter or digit (never ".."). */
const REPO = /^[A-Za-z0-9][\w.-]{0,95}\/[A-Za-z0-9][\w.-]{0,95}$/;
const GB = 1024 ** 3;

export const SIZE_FILTERS = [
  { id: 'any', label: 'Any size', max: Infinity },
  { id: '1', label: 'Under 1 GB', max: 1 * GB },
  { id: '2', label: 'Under 2 GB', max: 2 * GB },
  { id: '4', label: 'Under 4 GB', max: 4 * GB },
  { id: '8', label: 'Under 8 GB', max: 8 * GB },
] as const;

export const KIND_FILTERS = [
  { id: 'any', label: 'Any kind' },
  { id: 'q4f32', label: 'q4f32 (runs on older graphics chips too)' },
  { id: 'q4f16', label: 'q4f16 (newer graphics chips only)' },
] as const;

/**
 * Families of model trained to call tools (the form TOMLIN OS's tools are written in), told apart by their names on
 * Hugging Face. A model outside them may still try, but these are the ones made for it.
 */
const TOOL_FAMILY = /qwen-?2\.5|qwen-?3|llama-?3\.[123]|hermes|phi-?4|mistral-7b-instruct-v0\.3|functionary|smollm-?3/i;
export const usesTools = (repo: string): boolean => TOOL_FAMILY.test(repo);

export const TOOL_FILTERS = [
  { id: 'any', label: 'Any' },
  { id: 'yes', label: 'Made to use tools' },
] as const;

export const SORTS = [
  { id: 'downloads', label: 'Most downloaded' },
  { id: 'likes', label: 'Most liked' },
  { id: 'lastModified', label: 'Newest' },
] as const;

export interface Filters {
  size: (typeof SIZE_FILTERS)[number]['id'];
  kind: (typeof KIND_FILTERS)[number]['id'];
  /** "yes": only the families made to use tools (usesTools). Left out, any. */
  tools?: (typeof TOOL_FILTERS)[number]['id'];
  sort: (typeof SORTS)[number]['id'];
}

/** One repository the search found (before its details are read). */
export interface Listed {
  repo: string;
  downloads: number;
  likes: number;
  updated: string;
}

/** A found model with its details read. */
export interface Found extends Listed {
  name: string;
  uploader: string;
  bytes: number;
  quant: string;
  type: string;
  context: number | null;
  /** The MLC program that runs it; null when none does (it cannot start in TOMLIN OS), or its details were not read. */
  lib: ModelLib | null;
  /** Its details could not be read (offline, or Hugging Face did not answer): whether it can run here is not known. */
  unreadable?: boolean;
  /** The repository's commit the config was read at, when Hugging Face said: the model is fetched by it once added. */
  revision?: string;
}

type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; headers?: { get(name: string): string | null } }>;

/** A full commit id; anything else (a branch name, a path) is not a pin. */
const COMMIT = /^[0-9a-f]{40}$/;

/**
 * The search's addresses on Hugging Face, in the order chosen: MLC-tagged models with the words typed, and (as not every
 * uploader tags them) models with the words and "mlc" in their names.
 */
export function searchUrls(query: string, sort: Filters['sort'], limit = 100): string[] {
  const words = query.trim().slice(0, 100);
  const make = (tagged: boolean) => {
    const q = new URLSearchParams({ sort, direction: '-1', limit: String(limit) });
    if (tagged) q.set('filter', 'mlc-llm');
    // Hugging Face matches every word: "mlc" added finds the untagged uploads named for MLC.
    if (words) q.set('search', tagged ? words : `${words} mlc`);
    return `${HF}/api/models?${q}`;
  };
  return words ? [make(true), make(false)] : [make(true)];
}

const rowsOf = (rows: unknown): Listed[] => (Array.isArray(rows) ? rows : []).flatMap((r: Record<string, unknown>) => {
  const repo = typeof r.id === 'string' ? r.id : typeof r.modelId === 'string' ? r.modelId : '';
  if (!REPO.test(repo)) return [];
  return [{ repo, downloads: Number(r.downloads) || 0, likes: Number(r.likes) || 0, updated: String(r.lastModified ?? r.createdAt ?? '') }];
});

/**
 * The repositories matching the words, in the order chosen, each once (Hugging Face gives at most `limit` a search).
 * `signal` stops the requests when a newer search replaces this one.
 */
export async function searchHF(query: string, sort: Filters['sort'], fetchFn: Fetch = fetch, signal?: AbortSignal): Promise<Listed[]> {
  const [tagged, named] = searchUrls(query, sort);
  const res = await fetchFn(tagged, { signal });
  if (!res.ok) throw new Error(`Hugging Face did not answer the search (${res.status}). Try again in a minute.`);
  const rows = await res.json();
  if (!Array.isArray(rows)) throw new Error('Hugging Face answered the search with something unexpected.');
  const found = rowsOf(rows);
  if (named) {
    try {
      const more = await fetchFn(named, { signal });
      if (more.ok) found.push(...rowsOf(await more.json()).filter(r => /mlc/i.test(r.repo)));
    } catch {
      // The tagged ones are enough to show.
    }
  }
  const seen = new Set<string>();
  const key = sort === 'likes' ? 'likes' : sort === 'lastModified' ? 'updated' : 'downloads';
  return found.filter(r => !seen.has(r.repo) && seen.add(r.repo)).sort((a, b) => (key === 'updated' ? b.updated.localeCompare(a.updated) : b[key] - a[key]));
}

export { libKey };

/** The MLC program that runs a model with this config, or null (none, or its sizes cannot be read). */
export function libFor(config: Parameters<typeof libKey>[0]): ModelLib | null {
  const key = libKey(config);
  return key === null ? null : MODEL_LIBS.find(l => l.key === key) ?? null;
}

/** A readable name from a repository's ("Qwen3.5-2B-q4f32_1-MLC" -> "Qwen3.5 2B"). */
export function niceName(repo: string): string {
  const base = repo.split('/').pop() ?? repo;
  return base.replace(/[-_]MLC$/i, '').replace(/[-_]q\d+f\d+(_\d+)?$/i, '').replace(/-(\d+(\.\d+)?[BM])\b/g, ' $1').replace(/[-_]+/g, ' ').trim() || base;
}

/**
 * Reads a found repository's config and size. One whose config could not be read (offline, or an error other than
 * "not there") comes back with no program and marked unreadable, so it is not shown as one that can never run.
 * `signal` stops the two requests when a newer search replaces the one that asked.
 */
export async function describe(item: Listed, fetchFn: Fetch = fetch, signal?: AbortSignal): Promise<Found> {
  const [uploader] = item.repo.split('/');
  const found: Found = { ...item, name: niceName(item.repo), uploader, bytes: 0, quant: '', type: '', context: null, lib: null };
  try {
    const [cfgRes, treeRes] = await Promise.all([
      fetchFn(`${HF}/${item.repo}/resolve/main/mlc-chat-config.json`, { signal }),
      fetchFn(`${HF}/api/models/${item.repo}/tree/main`, { signal }),
    ]);
    // 404: the repository has no MLC config, so no program runs it. Any other refusal says nothing about the model.
    if (!cfgRes.ok && cfgRes.status !== 404) found.unreadable = true;
    if (cfgRes.ok) {
      const commit = cfgRes.headers?.get('x-repo-commit') ?? '';
      if (COMMIT.test(commit)) found.revision = commit;
      const config = (await cfgRes.json()) as Parameters<typeof libKey>[0] & { context_window_size?: unknown };
      found.quant = String(config.quantization ?? '');
      found.type = String(config.model_type ?? '');
      found.context = Number(config.context_window_size) || null;
      found.lib = libFor(config);
    }
    if (treeRes.ok) {
      const files = await treeRes.json();
      if (Array.isArray(files)) {
        found.bytes = files.reduce((sum: number, f: { type?: string; path?: string; size?: number; lfs?: { size?: number } }) =>
          f.type === 'file' && /\.(bin|json|txt|model)$/.test(f.path ?? '') && !String(f.path).startsWith('.') ? sum + (Number(f.lfs?.size ?? f.size) || 0) : sum, 0);
      }
    }
  } catch {
    // Unreadable (offline, say): shown as not read, not as a kind of model that cannot start.
    found.unreadable = true;
  }
  return found;
}

/** Whether a described model passes the size and kind filters. */
export function passes(m: Found, f: Pick<Filters, 'size' | 'kind' | 'tools'>): boolean {
  if (f.tools === 'yes' && !usesTools(m.repo)) return false;
  const max = SIZE_FILTERS.find(s => s.id === f.size)?.max ?? Infinity;
  // A size limit needs a known size: one Hugging Face did not list is left out rather than guessed.
  if (max !== Infinity && !(m.bytes > 0 && m.bytes <= max)) return false;
  if (f.kind !== 'any' && !m.quant.startsWith(f.kind)) return false;
  return true;
}

// ---- The person's own models ----------------------------------------------------------------------------------------

export const MY_MODELS_PATH = '/System/ai-models.json';

/** A model a person added from Hugging Face: fetched from there by their browser, never saved on the server. */
export interface MyModel {
  id: string;
  repo: string;
  name: string;
  uploader: string;
  bytes: number;
  vram: number;
  quant: string;
  context: number | null;
  lib: string;
  added: number;
  /** The commit it was added at; models added before this was kept have none and follow the repository's main. */
  revision?: string;
}

/** The id WebLLM keeps it under: the repository with "--" for "/" (never the same as a built-in model's). */
export const myModelId = (repo: string): string => `hf--${repo.replace('/', '--')}`;

export function toMyModel(m: Found, now = Date.now()): MyModel | null {
  if (!m.lib) return null;
  return {
    id: myModelId(m.repo), repo: m.repo, name: m.name, uploader: m.uploader, bytes: m.bytes, vram: m.lib.vram, quant: m.quant, context: m.context, lib: m.lib.lib, added: now,
    ...(m.revision && COMMIT.test(m.revision) ? { revision: m.revision } : {}),
  };
}

/** The MLC program a saved address names, by its file name (addresses saved before programs were pinned still match). */
const libNamed = (url: string): ModelLib | undefined => {
  const name = url.split('/').pop();
  return MODEL_LIBS.find(l => l.lib.split('/').pop() === name);
};

/** Only rows that still make sense: a known MLC program (at its pinned address), a plain repository name. */
/** The most models the person's list keeps. Adding one more is refused in words, so none is dropped on reading. */
export const MAX_MY_MODELS = 200;

export function cleanMyModels(raw: unknown): MyModel[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r: Partial<MyModel>) => {
    const repo = String(r?.repo ?? '');
    const lib = /^https:\/\/raw\.githubusercontent\.com\/mlc-ai\/binary-mlc-llm-libs\//.test(String(r?.lib)) ? libNamed(String(r.lib)) : undefined;
    if (!REPO.test(repo) || !lib) return [];
    return [{
      id: myModelId(repo), repo, name: String(r.name ?? niceName(repo)).slice(0, 80), uploader: repo.split('/')[0],
      bytes: Number(r.bytes) || 0, vram: Number(r.vram) || 0, quant: String(r.quant ?? '').slice(0, 20),
      context: Number(r.context) || null, lib: lib.lib, added: Number(r.added) || 0,
      ...(typeof r.revision === 'string' && COMMIT.test(r.revision) ? { revision: r.revision } : {}),
    }];
  }).slice(0, MAX_MY_MODELS);
}

const myModelsFile = (fs: FileSystem) => jsonFile<MyModel[]>(fs, MY_MODELS_PATH, raw => (Array.isArray(raw) ? cleanMyModels(raw) : null), () => []);
const nameThem = (list: MyModel[]) => nameAddedModels(list.map(m => ({ id: m.id, name: m.name, maker: `${m.uploader} on Hugging Face` })));

/**
 * `strict`: a list that is there but could not be read (the server out of reach, say) throws. A missing or damaged list
 * reads as empty either way.
 */
export async function readMyModels(fs: FileSystem, strict = false): Promise<MyModel[]> {
  const file = myModelsFile(fs);
  const list = strict ? await file.read() : await file.load();
  nameThem(list);
  return list;
}

/** Reads the list again, applies one change and keeps it, so another window's additions are not lost. Returns the list kept. */
export async function changeMyModels(fs: FileSystem, apply: (list: MyModel[]) => MyModel[]): Promise<MyModel[]> {
  const list = await myModelsFile(fs).change(now => {
    const next = apply(now);
    if (next.length > MAX_MY_MODELS && next.length > now.length) throw new Error(`Your list keeps up to ${MAX_MY_MODELS} models. Remove one you no longer use, then add this one.`);
    return cleanMyModels(next);
  });
  nameThem(list);
  return list;
}

export function writeMyModels(fs: FileSystem, list: MyModel[]): Promise<MyModel[]> {
  return changeMyModels(fs, () => list);
}

/** One of the person's models as the engine starts it: always fetched from Hugging Face by this browser. */
export function loadableFor(m: MyModel): InstalledModel & { saved: false; from: { model: string; lib: string } } {
  const context = Math.min(m.context ?? 4096, 4096);
  return {
    id: m.id, lib: m.lib.split('/').pop() ?? m.lib, bytes: m.bytes, vram: m.vram, context,
    overrides: { context_window_size: context }, libSha256: libNamed(m.lib)?.sha256,
    // Pinned: WebLLM takes an address that already names a revision as it is (it adds "resolve/main/" otherwise).
    saved: false, from: { model: m.revision ? `${HF}/${m.repo}/resolve/${m.revision}/` : `${HF}/${m.repo}`, lib: m.lib },
  };
}

/** True when a repository is one of the built-in models (it is offered already). */
export const isBuiltIn = (repo: string): boolean => BUILT_IN_MODELS.some(b => repo === `mlc-ai/${b.id}`);
