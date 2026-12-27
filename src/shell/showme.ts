// Help's show_me: lights a menu title or a toolbar button in an app's window for a few seconds, with a small note
// beside it naming the item ("Undo is in this menu"), so the person can see where something is. It never clicks,
// never opens a menu and never takes the keyboard: the person does the rest.
import { h } from '../core/dom.ts';

/** How long the light stays. */
export const LIT_MS = 6000;

/** A place as Help names it: "Edit › Undo", "Edit > Undo", "Format › Font › Bold", "the Bold button". */
export function placeParts(place: string): string[] {
  return String(place ?? '')
    .replace(/^\s*(?:the|a)\s+/i, '')
    .replace(/\s+(?:button|menu|item|command)\s*$/i, '')
    .split(/\s*(?:›|>|»|→)\s*/)
    .map(p => p.replace(/\s*\((?:[^)]*\+[^)]*|F\d+|Del|Esc|Enter)\)\s*$/i, '').replace(/\.{3}|…$/, '').trim())
    .filter(Boolean);
}

const same = (a: string, b: string) => a.toLowerCase().replace(/\.{3}|…/g, '').replace(/\s+/g, ' ').trim() === b.toLowerCase().replace(/\s+/g, ' ').trim();
/** A button's words without its keys: "Bold (Ctrl+B)" is "Bold". */
const wordsOf = (el: Element) => (el.getAttribute('aria-label') ?? el.getAttribute('title') ?? el.textContent ?? '').replace(/\s*\([^)]*\)\s*$/, '').trim();

function light(el: HTMLElement, note: string, signal?: AbortSignal): void {
  el.classList.add('help-lit');
  const r = el.getBoundingClientRect();
  const tip = h('div', { class: 'help-lit-note', role: 'status' }, note);
  tip.style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - 260))}px`;
  tip.style.top = `${Math.min(r.bottom + 6, window.innerHeight - 40)}px`;
  document.body.append(tip);
  const end = () => {
    el.classList.remove('help-lit');
    tip.remove();
  };
  const timer = window.setTimeout(end, LIT_MS);
  signal?.addEventListener('abort', () => {
    window.clearTimeout(timer);
    end();
  }, { once: true });
}

/**
 * Lights `place` in the window body `root`: a menu title (its first part names the menu, the rest the item in it), else a
 * toolbar or other button by its words. Says what it lit, or that it could not find it, in words for the model.
 */
export function showPlace(root: HTMLElement, place: string, appTitle: string, signal?: AbortSignal): { ok: boolean; words: string } {
  const parts = placeParts(place);
  if (!parts.length) return { ok: false, words: 'Name a menu or button, like Edit › Undo or Bold.' };
  const titles = [...root.querySelectorAll<HTMLElement>('.cbar-menus [data-menu]')];
  const menu = titles.find(t => same(t.dataset.menu ?? '', parts[0]) && !t.hidden);
  if (menu) {
    const rest = parts.slice(1);
    light(menu, rest.length ? `${rest.join(' › ')} is in this menu` : `The ${parts[0]} menu`, signal);
    return { ok: true, words: `Lit the ${parts[0]} menu in ${appTitle}'s window${rest.length ? ` (${rest.join(' › ')} is in it)` : ''}. Tell the person to open it there; it was not clicked.` };
  }
  // A menu that did not fit sits under » (More menus).
  const more = root.querySelector<HTMLElement>('.cbar-menus .cbar-more:not([hidden])');
  if (more && titles.some(t => same(t.dataset.menu ?? '', parts[0]))) {
    light(more, `${parts.join(' › ')} is under here`, signal);
    return { ok: true, words: `Lit More menus (») in ${appTitle}'s window: the ${parts[0]} menu is under it. It was not clicked.` };
  }
  const name = parts.at(-1)!;
  const buttons = [...root.querySelectorAll<HTMLElement>('button, [role="button"]')].filter(b => !b.hidden && b.offsetParent !== null);
  const button = buttons.find(b => same(wordsOf(b), name)) ?? buttons.find(b => wordsOf(b).toLowerCase().startsWith(name.toLowerCase()) && name.length >= 3);
  if (button) {
    light(button, wordsOf(button), signal);
    return { ok: true, words: `Lit the ${wordsOf(button)} button in ${appTitle}'s window. It was not clicked.` };
  }
  return { ok: false, words: `Could not find “${parts.join(' › ')}” in ${appTitle}'s window (it may be in a menu that opens from another, or hidden while the window is narrow). Tell the person where it is in words.` };
}
