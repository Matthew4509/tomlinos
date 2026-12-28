// Which built-in models this TOMLIN OS offers, whether each is saved here (browsers then get it from this TOMLIN OS) or not
// (browsers fetch it from Hugging Face, where its makers publish it), and the owner's Save / Remove
// (server/api/models.php). Without the server (the browser-only copy) only models/models.json is read.
import type { Identity } from '../../auth/identity.ts';
import { readLocalJson } from '../../core/local.ts';
import type { ServiceApi } from '../../net/service.ts';
import type { FileSystem } from '../../fs/fs.ts';
import { BUILT_IN_MODELS, modelName, type InstalledModel } from './engine.ts';
import { loadableFor, readMyModels } from './hfsearch.ts';
import { aiSettingsChanged } from '../../ai/changed.ts';

export interface ModelInfo extends InstalledModel {
  name: string;
  /** Kept on this TOMLIN OS. */
  saved: boolean;
  /** A save in progress (or stopped part-way): bytes held and in all. */
  saving: { have: number; total: number } | null;
  /** Seconds until it can be saved here again (a removed model waits a day), or 0. */
  resaveWait?: number;
  /** Where a browser fetches it when it is not saved here. */
  from: { model: string; lib: string } | null;
  /** One the person added from Hugging Face themselves (Find AI models): never saved on the server. */
  mine?: boolean;
}

/** A model this TOMLIN OS no longer offers but still holds (the owner can remove it). */
export interface RetiredModel {
  id: string;
  name: string;
  bytes: number;
}

export interface ModelList {
  models: ModelInfo[];
  retired: RetiredModel[];
  /** The owner may save and remove models. */
  owner: boolean;
  /** Bytes free on the server, when it says. */
  free: number | null;
  /** Why the server's list could not be had (it is there, but timed out, was locked or failed): no models are listed. */
  problem?: string;
}

/**
 * Answers in a row in which the owner's Save held no more bytes: then it is given up as stalled. Not three: a piece can
 * rightly add nothing, when the server checks a whole file it already held against its pin (a save started again after
 * a file went missing checks every file still there, one big file an answer), or a first try at a file Hugging Face
 * did not give. So the bound is the most files a model has, and a server that never gets further is still not asked
 * for ever.
 */
export const SAVE_STALL_ROUNDS = 400;
export const SAVE_STALLED = 'The server stopped getting further with the save (many tries in a row added nothing), so it was paused. "Carry on saving" tries again from where it stopped.';

/** The server has no models.php (an older one) or no such list: only then do the models folder's own list stand in. */
const noSuchService = (error: unknown) => (error as { status?: unknown })?.status === 404;

export async function listModels(api: ServiceApi | null): Promise<ModelList> {
  if (api) {
    try {
      const r = await api.call<{ models: Array<ModelInfo & { retired?: boolean }>; owner: boolean; free: number | null }>('list');
      return {
        ...r,
        models: r.models.filter(m => !m.retired && BUILT_IN_MODELS.some(b => b.id === m.id)),
        retired: r.models.filter(m => m.retired).map(m => ({ id: m.id, name: m.name, bytes: m.bytes })),
      };
    } catch (error) {
      // Only an older server without models.php falls back to what the models folder says. Anything else (no answer,
      // the screen locked, a server fault) is said, not passed off as "an older server" with every model marked saved.
      if (!noSuchService(error)) {
        if ((error as Error)?.name === 'AbortError') throw error;
        return { models: [], retired: [], owner: false, free: null, problem: error instanceof Error && error.message ? error.message : 'the server did not answer' };
      }
    }
  }
  try {
    const installed = (await readLocalJson<{ models: InstalledModel[] }>('models/models.json')).models ?? [];
    const models = BUILT_IN_MODELS.map(b => installed.find(m => m.id === b.id)).filter((m): m is InstalledModel => !!m);
    return { models: models.map(m => ({ ...m, name: modelName(m.id), saved: true, saving: null, from: null })), retired: [], owner: false, free: null };
  } catch {
    return { models: [], retired: [], owner: false, free: null };
  }
}

/**
 * The owner's Save: asks the server for one piece after another until the model is saved, or `stop()` returns true,
 * or the server refuses (its words are thrown). `onProgress` gets bytes held and in all after each piece. `who` (the
 * owner's password and code) goes with the first piece only: the server asks for it to start a save, not to carry one on.
 */
export async function saveModel(api: ServiceApi, id: string, onProgress: (have: number, total: number) => void, stop: () => boolean, who: Identity | null = null): Promise<boolean> {
  let last: number | null = null;
  let still = 0;
  for (let first = true; ; first = false) {
    const r = await api.call<{ saved: boolean; have?: number; total?: number }>('piece', { body: { id, ...(first ? who : null) } });
    if (typeof r.have === 'number' && typeof r.total === 'number') onProgress(r.have, r.total);
    if (r.saved) {
      aiSettingsChanged.emit();
      return true;
    }
    if (stop()) return false;
    // A server that keeps answering "not saved" without holding more is not asked again and again.
    const have = typeof r.have === 'number' ? r.have : null;
    still = have !== null && have !== last ? 0 : still + 1;
    last = have;
    if (still >= SAVE_STALL_ROUNDS) throw new Error(SAVE_STALLED);
  }
}

export async function removeModel(api: ServiceApi, id: string, who: Identity): Promise<void> {
  await api.call('remove', { body: { id, ...who } });
  aiSettingsChanged.emit();
}

/** Where a model comes from, in words for the person. */
export function sourceWords(m: ModelInfo, mb: (bytes: number) => string): string {
  if (m.saved) return `Saved on this TOMLIN OS (${mb(m.bytes)}): browsers get it from here.`;
  const part = m.saving && m.saving.total ? ` A save to this TOMLIN OS stopped at ${Math.round((m.saving.have / m.saving.total) * 100)}%.` : '';
  return m.from
    ? `Not saved on this TOMLIN OS: this browser fetches it from Hugging Face (${mb(m.bytes)}) the first time it starts, then keeps a copy.${part}`
    : 'Not saved on this TOMLIN OS.';
}

/** The built-in models followed by the ones this person added from Hugging Face (Find AI models). */
export async function withMyModels(list: ModelInfo[], fs: FileSystem): Promise<ModelInfo[]> {
  const mine = await readMyModels(fs);
  return [...list, ...mine.map(m => ({ ...loadableFor(m), name: m.name, saving: null, mine: true }))];
}
