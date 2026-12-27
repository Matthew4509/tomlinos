// Each person's own choices about the AI models, kept in their files (/System/ai-prefs.json): favourites (listed first
// in Chat › Agents, the first one chosen when nothing else is), models hidden from the list, and whether the built-in
// AI disconnects by itself when it has not been used for a while (freeing its graphics memory), and the Assistant
// window's look (Day or Night; with neither chosen it follows the desktop's colour scheme).
import type { FileSystem } from '../../fs/fs.ts';
import { jsonFile } from '../../shell/jsonfile.ts';

export const PREFS_PATH = '/System/ai-prefs.json';
/** Minutes without a question before "Disconnect when idle" stops the built-in AI. */
export const IDLE_MINUTES = 10;

export interface AiPrefs {
  /** Model ids, in the order they were starred. */
  favourites: string[];
  /** Model ids left out of the list in Chat › Agents. */
  hidden: string[];
  idleDisconnect: boolean;
  /** The Assistant window's look, when one was chosen; left out, it follows the desktop (the Dark scheme is Night). */
  look?: 'day' | 'night';
}

export const NO_PREFS: AiPrefs = { favourites: [], hidden: [], idleDisconnect: false };

const ID = /^[\w.-]{1,200}$/;
const ids = (raw: unknown): string[] => (Array.isArray(raw) ? [...new Set(raw.filter((x): x is string => typeof x === 'string' && ID.test(x)))].slice(0, 100) : []);

/** Only what makes sense: model ids, each once, and a yes/no. */
export function cleanPrefs(raw: unknown): AiPrefs {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const favourites = ids(r.favourites);
  return {
    favourites, hidden: ids(r.hidden).filter(id => !favourites.includes(id)), idleDisconnect: r.idleDisconnect === true,
    ...(r.look === 'day' || r.look === 'night' ? { look: r.look } : {}),
  };
}

/**
 * `strict` (before changing them): choices that are kept but could not be read (the server out of reach, say) throw, so the
 * change is not saved over them. Otherwise none are kept, or damaged, reads as the defaults.
 */
const prefsFile = (fs: FileSystem) =>
  jsonFile<AiPrefs>(fs, PREFS_PATH, raw => (raw && typeof raw === 'object' && !Array.isArray(raw) ? cleanPrefs(raw) : null), () => ({ ...NO_PREFS, favourites: [], hidden: [] }));

export function readPrefs(fs: FileSystem, strict = false): Promise<AiPrefs> {
  return strict ? prefsFile(fs).read() : prefsFile(fs).load();
}

/** Reads the choices again, applies one change and keeps them; a damaged file is kept aside first. Returns what was kept. */
export function changePrefs(fs: FileSystem, apply: (prefs: AiPrefs) => AiPrefs): Promise<AiPrefs> {
  return prefsFile(fs).change(now => cleanPrefs(apply(now)));
}

export function writePrefs(fs: FileSystem, prefs: AiPrefs): Promise<AiPrefs> {
  return changePrefs(fs, () => prefs);
}

/** Starred or not; a starred model is never hidden. */
export function withFavourite(prefs: AiPrefs, id: string, on: boolean): AiPrefs {
  const favourites = prefs.favourites.filter(x => x !== id);
  if (on) favourites.push(id);
  return { ...prefs, favourites, hidden: on ? prefs.hidden.filter(x => x !== id) : prefs.hidden };
}

/** Hidden or shown; hiding a model takes its star off. */
export function withHidden(prefs: AiPrefs, id: string, on: boolean): AiPrefs {
  const hidden = prefs.hidden.filter(x => x !== id);
  if (on) hidden.push(id);
  return { ...prefs, hidden, favourites: on ? prefs.favourites.filter(x => x !== id) : prefs.favourites };
}

/**
 * The models as the list shows them: favourites first (in the order starred), then the rest in their usual order;
 * hidden ones left out, except `keep` (the one running or chosen, which must stay visible). When every model would be
 * hidden, all are shown, so the list is never empty by mistake.
 */
export function orderModels<T extends { id: string }>(models: T[], prefs: AiPrefs, keep: string | null = null): T[] {
  const shown = models.filter(m => !prefs.hidden.includes(m.id) || m.id === keep);
  const list = shown.length ? shown : models;
  const fav = prefs.favourites.map(id => list.find(m => m.id === id)).filter((m): m is T => !!m);
  return [...fav, ...list.filter(m => !prefs.favourites.includes(m.id))];
}
