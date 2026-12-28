// Each person's own choices about the AI models, kept in their files (/System/ai-prefs.json): the pinned agent (chosen
// first when the Assistant opens, on every device the person signs in from; a device that cannot run it uses another
// for that visit and the pin stays), favourites (listed first
// in Chat › Agents, the first one chosen when nothing else is), models hidden from the list, and whether the built-in
// AI disconnects by itself when it has not been used for a while (freeing its graphics memory), whether the AI may use
// tools (on unless turned off), whether its changes run without a card ("Auto-approve": off unless the person ticks it
// in Settings › AI, with a real click; the file is in the System folder, which no tool can read or write), what a locked
// screen does to a model on this computer, and the Assistant window's look (Day or Night; with neither chosen it follows the desktop's colour scheme).
import type { FileSystem } from '../../fs/fs.ts';
import { jsonFile } from '../../shell/jsonfile.ts';

export const PREFS_PATH = '/System/ai-prefs.json';
/** Minutes without a question before "Disconnect when idle" stops the built-in AI. */
export const IDLE_MINUTES = 10;

export interface AiPrefs {
  /** Model ids, in the order they were starred. */
  favourites: string[];
  /**
   * The agent chosen first, whatever device the person is on: "device:<model id>", "localrunner", "claude" or
   * "openrouter". Kept when a device cannot run it; only the person changes it.
   */
  pinned?: string;
  /** Model ids left out of the list in Chat › Agents. */
  hidden: string[];
  idleDisconnect: boolean;
  /** The Assistant window's look, when one was chosen; left out, it follows the desktop (the Dark scheme is Night). */
  look?: 'day' | 'night';
  /** "Let the AI use tools" turned off (it is on unless the person turns it off). */
  toolsOff?: boolean;
  /** "Auto-approve": the AI's changes run without the card. Off unless the person turns it on. */
  autoApprove?: boolean;
  /** "When the screen locks": free the CPU and GPU. Left out: the model stays loaded. */
  lockFrees?: boolean;
  /** "Allow auto-save": the AI saves its own edits. Off unless the person turns it on. */
  autoSave?: boolean;
  /** "Keep the original as a .bak" turned off (it is on unless the person turns it off). */
  noBak?: boolean;
}

export const NO_PREFS: AiPrefs = { favourites: [], hidden: [], idleDisconnect: false };

const ID = /^[\w.-]{1,200}$/;
const PINNED = /^(device:[\w.-]{1,200}|localrunner|claude|openrouter)$/;
const ids = (raw: unknown): string[] => (Array.isArray(raw) ? [...new Set(raw.filter((x): x is string => typeof x === 'string' && ID.test(x)))].slice(0, 100) : []);

/** Only what makes sense: model ids, each once, and a yes/no. */
export function cleanPrefs(raw: unknown): AiPrefs {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const favourites = ids(r.favourites);
  return {
    favourites, hidden: ids(r.hidden).filter(id => !favourites.includes(id)), idleDisconnect: r.idleDisconnect === true,
    ...(typeof r.pinned === 'string' && PINNED.test(r.pinned) ? { pinned: r.pinned } : {}),
    ...(r.look === 'day' || r.look === 'night' ? { look: r.look } : {}),
    ...(r.toolsOff === true ? { toolsOff: true } : {}),
    ...(r.autoApprove === true ? { autoApprove: true } : {}),
    ...(r.lockFrees === true ? { lockFrees: true } : {}),
    ...(r.autoSave === true ? { autoSave: true } : {}),
    ...(r.noBak === true ? { noBak: true } : {}),
  };
}

/**
 * `strict` (before changing them): choices that are kept but could not be read (the server out of reach, say) throw, so the
 * change is not saved over them. Otherwise none are kept, or damaged, reads as the defaults.
 */
const prefsFile = (fs: FileSystem) =>
  jsonFile<AiPrefs>(fs, PREFS_PATH, raw => (raw && typeof raw === 'object' && !Array.isArray(raw) ? cleanPrefs(raw) : null), () => ({ ...NO_PREFS, favourites: [], hidden: [] }));

/**
 * The lock choice as last read or kept in this page: needed at the moment the screen locks, when the server no longer
 * lets the choices file be read.
 */
let lockFreesKnown = false;
export const lockFrees = (): boolean => lockFreesKnown;
const remember = (prefs: AiPrefs): AiPrefs => {
  lockFreesKnown = prefs.lockFrees === true;
  return prefs;
};

export function readPrefs(fs: FileSystem, strict = false): Promise<AiPrefs> {
  return (strict ? prefsFile(fs).read() : prefsFile(fs).load()).then(remember);
}

/** The saving choices, read now. Not readable: no auto-save, and a .bak is kept. */
export async function savingChoices(fs: FileSystem): Promise<{ auto: boolean; keepBak: boolean }> {
  try {
    const prefs = await readPrefs(fs, true);
    return { auto: prefs.autoSave === true, keepBak: prefs.noBak !== true };
  } catch {
    return { auto: false, keepBak: true };
  }
}

/** Whether changes run without a card, read now (so turning it off counts at once). Not readable is no. */
export async function autoApproves(fs: FileSystem): Promise<boolean> {
  try {
    return (await readPrefs(fs, true)).autoApprove === true;
  } catch {
    return false;
  }
}

/** Reads the choices again, applies one change and keeps them; a damaged file is kept aside first. Returns what was kept. */
export function changePrefs(fs: FileSystem, apply: (prefs: AiPrefs) => AiPrefs): Promise<AiPrefs> {
  return prefsFile(fs).change(now => cleanPrefs(apply(now))).then(remember);
}

export function writePrefs(fs: FileSystem, prefs: AiPrefs): Promise<AiPrefs> {
  return changePrefs(fs, () => prefs);
}

/** Pinned (agent) or no pin (null). A pinned model on this device is never hidden. */
export function withPinned(prefs: AiPrefs, agent: string | null): AiPrefs {
  const { pinned: _old, ...rest } = prefs;
  void _old;
  if (!agent || !PINNED.test(agent)) return rest;
  const model = agent.startsWith('device:') ? agent.slice(7) : null;
  return { ...rest, pinned: agent, hidden: model ? rest.hidden.filter(x => x !== model) : rest.hidden };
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
  const kept = { ...prefs, hidden, favourites: on ? prefs.favourites.filter(x => x !== id) : prefs.favourites };
  return on && prefs.pinned === `device:${id}` ? withPinned(kept, null) : kept;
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

/**
 * The built-in models in the order one is chosen when nothing else is (no model chosen, running or starred): Qwen 3.5
 * 4B first, as Tomlin's graded Help default (88.5% against Gemma 4 E2B's 80.5%), then Gemma 2 2B, then Qwen 3.5 0.8B.
 */
export const DEFAULT_ORDER = ['Qwen3.5-4B-q4f32_1-MLC', 'gemma-2-2b-it-q4f32_1-MLC', 'Qwen3.5-0.8B-q4f32_1-MLC'] as const;

/**
 * The model chosen when nothing else is, from those offered (`ids`): Qwen 3.5 4B, the one of the three that uses tools
 * well (saving, opening apps, drawing), on every computer, whatever its graphics memory or chip (a smaller card or an
 * older chip runs it more slowly). Only a phone or tablet starts with the 0.8B, as the 4B needs about 4.7 GB of graphics
 * memory. Null when none of the three is offered. `oldChipInput` is kept for the callers that pass it.
 */
export function defaultDevice(ids: readonly string[], device: { phone: boolean; memoryGb: number | null; maxInput: number; webgpu: boolean } | null, oldChipInput = 600): string | null {
  void oldChipInput;
  const order = device?.phone ? [DEFAULT_ORDER[2], DEFAULT_ORDER[1], DEFAULT_ORDER[0]] : [...DEFAULT_ORDER];
  return order.find(id => ids.includes(id)) ?? null;
}
