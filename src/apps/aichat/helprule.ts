// The Help model rule for the built-in models: help questions (Assistant opened from an app's Help › Ask...) are
// answered by Qwen 3.5 4B or Gemma 2 2B (or a linked runner, or a service). Qwen 3.5 0.8B is too small for help: with
// it chosen, Assistant does not answer the help question with it, but offers "Start help with" and the help models
// this desktop offers, the one this device suits first.
import { DEFAULT_ORDER, defaultDevice } from '../assistant/prefs.ts';

export const TOO_SMALL_FOR_HELP: string = DEFAULT_ORDER[2];
export const HELP_MODELS: readonly string[] = [DEFAULT_ORDER[0], DEFAULT_ORDER[1]];

/**
 * Null when `model` (a built-in model's id, or null for any other AI) may answer help. Else the help models among
 * `offered` to start instead, the one `device` suits first (prefs.ts defaultDevice); empty when none is offered.
 */
export function startHelpWith(model: string | null, offered: readonly string[], device: Parameters<typeof defaultDevice>[1]): string[] | null {
  if (model !== TOO_SMALL_FOR_HELP) return null;
  const fit = HELP_MODELS.filter(id => offered.includes(id));
  const best = defaultDevice(fit, device);
  return best ? [best, ...fit.filter(id => id !== best)] : [...fit];
}

/** The app an "ask:<id>" argument names (Help › Ask...: null for "ask:" alone); undefined when the argument is not one. */
export function askedApp(arg: string | undefined): string | null | undefined {
  if (arg === undefined || !arg.startsWith('ask:')) return undefined;
  return arg.slice(4) || null;
}
