// One band of toolbar buttons: the classic bar's single row (menubar.ts) and each named toolbar (toolbars.ts) are
// built on it, so they behave the same way.
// - The band is one Tab stop; the arrow keys, Home and End move between its usable buttons (and its »), and Escape
//   leaves it.
// - The buttons that do not fit go into a » menu at its end, with their pictures, run from there as from the button.
// - A separator is never drawn at the band's end or just before ».
// How much fits is each caller's own business (a row measures widths; a standing toolbar measures rows of buttons);
// measure() and spillPast() are the shared parts of it.
import { h, on } from '../core/dom.ts';
import type { MenuItem, MenuLayer } from './menu.ts';
import type { ToolButton, ToolEntry } from './menubar.ts';

export interface BandItem {
  entry: ToolEntry;
  el: HTMLElement;
}

export const isButton = (t: ToolEntry): t is ToolButton => typeof t === 'object' && 'action' in t;
export const isOn = (getter: (() => boolean) | undefined, fallback = true): boolean => (getter ? getter() : fallback);

/**
 * The element's width (axis 'x', with its left and right margins and `gap`) or height ('y', with its top and bottom
 * margins), as last drawn: a hidden element that was drawn before is not shown again (and so never loses the
 * keyboard) to be measured. `scale` is how much smaller or bigger the element is drawn just now (a window's opening
 * animation): the drawn size is taken back to its own size by it.
 */
export function measure(el: HTMLElement, cache: WeakMap<HTMLElement, number>, axis: 'x' | 'y', gap = 0, scale = 1): number {
  if (el.hidden && cache.has(el)) return cache.get(el)!;
  const was = el.hidden;
  // Only a hidden element never yet drawn is shown for a moment, and a hidden element never has the keyboard.
  el.hidden = false;
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  const v = axis === 'x'
    ? r.width / scale + (parseFloat(cs.marginLeft) || 0) + (parseFloat(cs.marginRight) || 0) + gap
    : r.height / scale + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0) + gap;
  el.hidden = was;
  if (v > gap) cache.set(el, v);
  return v;
}

/**
 * Shows the first `n` of the wanted elements and hides the rest, whose positions go into `spill`; `more` (the »)
 * shows while anything but a separator is spilled.
 */
export function spillPast(els: HTMLElement[], wanted: (i: number) => boolean, n: number, spill: Set<number>, more: HTMLElement, isSeparator: (i: number) => boolean): void {
  spill.clear();
  els.forEach((el, i) => {
    const show = wanted(i) && i < n;
    if (wanted(i) && !show) spill.add(i);
    if (el.hidden === show) el.hidden = !show;
  });
  const needMore = [...spill].some(i => !isSeparator(i));
  if (more.hidden === needMore) more.hidden = !needMore;
}

/** The » menu's items for the spilled positions: each button with its picture and state, separators only between them. */
export function overflowItems(items: BandItem[], spill: Iterable<number>, wrap: (action: () => void) => () => void): MenuItem[] {
  const out: MenuItem[] = [];
  for (const i of [...spill].sort((a, b) => a - b)) {
    const entry = items[i].entry;
    if (entry === '|') out.push({ separator: true });
    else if (isButton(entry)) out.push({ label: entry.label, icon: entry.icon, hint: entry.shortcut, disabled: !isOn(entry.enabled), checked: entry.pressed ? entry.pressed() : undefined, action: wrap(entry.action) });
  }
  return out.filter((it, k) => !(it.separator && (k === 0 || k === out.length - 1 || out[k - 1].separator)));
}

export interface ToolBand {
  readonly items: BandItem[];
  readonly more: HTMLButtonElement;
  /** Positions in » for want of room. */
  readonly spill: Set<number>;
  /** False for a button whose shown() says false. */
  wanted(i: number): boolean;
  /** The buttons the arrow keys go between, in order. */
  roving(): HTMLElement[];
  /** Makes `el` (or, with null, the first usable button) the band's Tab stop. */
  setStop(el: HTMLElement | null): void;
  readonly stop: HTMLElement | null;
  /** After a fit: a separator left at the end is not drawn, and the Tab stop moves off a hidden or disabled button. */
  settle(): void;
}

export interface BandContext {
  signal: AbortSignal;
  layer: MenuLayer;
  wrap: (action: () => void) => () => void;
  /** Where the keyboard goes when the » menu was opened with the mouse. */
  home: () => HTMLElement | null;
  /** Escape in the band: gives the keyboard back. */
  leave: () => void;
  /** What a scroll must not move for the » menu to stay open (the whole bar, or the named toolbar). */
  anchor: () => Element;
}

/** The » button every band ends with. */
export function moreButton(): HTMLButtonElement {
  return h('button', { type: 'button', class: 'cbar-tool cbar-more', tabindex: -1, 'aria-label': 'More buttons', title: 'More buttons', 'aria-haspopup': 'menu', hidden: true }, '»');
}

/** Wires the keys, the Tab stop and the » menu of a band whose items and » are already in `el`. */
export function toolBand(el: HTMLElement, items: BandItem[], more: HTMLButtonElement, ctx: BandContext): ToolBand {
  const { signal, layer, wrap } = ctx;
  const spill = new Set<number>();
  let stop: HTMLElement | null = null;
  const roving = (): HTMLElement[] => {
    const list = items.filter(t => isButton(t.entry) && !t.el.hidden && t.el.getAttribute('aria-disabled') !== 'true').map(t => t.el);
    return more.hidden ? list : [...list, more];
  };
  const setStop = (to: HTMLElement | null) => {
    for (const t of items) if (isButton(t.entry)) t.el.tabIndex = -1;
    more.tabIndex = -1;
    stop = to ?? roving()[0] ?? null;
    if (stop) stop.tabIndex = 0;
  };

  on(el, 'keydown', (event: KeyboardEvent) => {
    const all = roving();
    const at = all.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    let to = -1;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') to = (at + 1) % all.length;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') to = (at - 1 + all.length) % all.length;
    else if (event.key === 'Home') to = 0;
    else if (event.key === 'End') to = all.length - 1;
    else if (event.key === 'Escape') {
      event.preventDefault();
      ctx.leave();
      return;
    }
    if (to < 0) return;
    event.preventDefault();
    setStop(all[to]);
    all[to].focus({ preventScroll: true });
  }, signal);
  on(el, 'focusin', (event: FocusEvent) => {
    if (event.target instanceof HTMLElement && roving().includes(event.target)) setStop(event.target);
  }, signal);
  on(more, 'pointerdown', (event: PointerEvent) => {
    if (event.pointerType === 'mouse') event.preventDefault();
  }, signal);
  on(more, 'click', () => {
    const r = more.getBoundingClientRect();
    const menu = overflowItems(items, spill, wrap);
    const fromKeyboard = document.activeElement === more;
    if (menu.length) layer.show(menu, r.left, r.bottom, { returnFocus: fromKeyboard ? more : ctx.home(), fromKeyboard, anchor: ctx.anchor() });
  }, signal);

  return {
    items,
    more,
    spill,
    wanted(i) {
      const e = items[i].entry;
      return !(isButton(e) && !isOn(e.shown));
    },
    roving,
    setStop,
    get stop() {
      return stop;
    },
    settle() {
      const shown = items.filter(t => !t.el.hidden);
      const last = shown[shown.length - 1];
      if (last && last.entry === '|') last.el.hidden = true;
      if (!stop || stop.hidden || stop.getAttribute('aria-disabled') === 'true') setStop(null);
    },
  };
}
