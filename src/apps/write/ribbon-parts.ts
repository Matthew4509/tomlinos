// The parts Write's ribbon is made of: its buttons (which keep the editor's selection while pressed), the named groups
// they sit in, buttons that open a menu, and the colour boxes (text colour, highlight, cell shading) that open a grid
// of swatches under the button. The window (write.ts) puts them together into its tabs.
import { css, h, on } from '../../core/dom.ts';
import type { MenuItem } from '../../shell/menu.ts';
import type { AppHandle } from '../../shell/types.ts';

export interface RibbonParts {
  btn(face: string | Node, title: string, run: () => void, cls?: string): HTMLButtonElement;
  group(name: string, ...kids: Node[]): HTMLElement;
  sized(width: number, g: HTMLElement): HTMLElement;
  menuBtn(face: string | Node, title: string, items: () => MenuItem[], cls?: string): HTMLButtonElement;
  paletteBtn(face: string, title: string, colours: Array<[string, string]>, noneLabel: string, swatch: string, pick: (hex: string | null) => void): HTMLButtonElement;
  /** The colour grid open now, or null. */
  palette(): HTMLElement | null;
  closePalette(): void;
}

/**
 * `syncCursor`: tells the editor where the cursor is before a button acts; `focus`: gives the page the keyboard back
 * (a menu closing); `root`: the window's element the colour grid opens in.
 */
export function ribbonParts(menus: AppHandle['shell']['menus'], root: HTMLElement, signal: AbortSignal, syncCursor: () => void, focus: () => void): RibbonParts {
  const btn = (face: string | Node, title: string, run: () => void, cls = ''): HTMLButtonElement => {
    const b = h('button', { type: 'button', class: `rb ${cls}`.trim(), title, 'aria-label': title }, face);
    // The editor keeps its selection while a button is pressed.
    on(b, 'mousedown', (e: MouseEvent) => e.preventDefault(), signal);
    on(b, 'click', () => {
      syncCursor();
      run();
    }, signal);
    return b;
  };
  const group = (name: string, ...kids: Node[]): HTMLElement => h('div', { class: 'rgroup', role: 'group', 'aria-label': name }, h('div', { class: 'rgroup-items' }, ...kids), h('div', { class: 'rgroup-name' }, name));
  const sized = (width: number, g: HTMLElement): HTMLElement => {
    css(g.querySelector<HTMLElement>('.rgroup-items')!, { 'max-width': width });
    return g;
  };
  const menuBtn = (face: string | Node, title: string, items: () => MenuItem[], cls = 'text-rb'): HTMLButtonElement => {
    const b = btn(h('span', {}, face, h('span', { class: 'rb-caret', 'aria-hidden': 'true' }, ' ▾')), title, () => {
      const r = b.getBoundingClientRect();
      menus.show(items(), r.left, r.bottom, { returnFocus: b, anchor: b, onClose: () => focus() });
    }, cls);
    b.setAttribute('aria-haspopup', 'true');
    return b;
  };

  // Colour boxes (text colour, highlight, cell shading): a grid of swatches under the button.
  let palette: HTMLElement | null = null;
  const closePalette = () => {
    palette?.remove();
    palette = null;
  };
  const paletteBtn = (face: string, title: string, colours: Array<[string, string]>, noneLabel: string, swatch: string, pick: (hex: string | null) => void): HTMLButtonElement => {
    const b = h('button', { type: 'button', class: 'rb wide-rb', title, 'aria-label': title, 'aria-haspopup': 'true' }, h('span', { class: 'rb-a' }, face), h('span', { class: 'rb-swatch' }), h('span', { class: 'rb-caret', 'aria-hidden': 'true' }, '▾'));
    css(b.querySelector<HTMLElement>('.rb-swatch')!, { background: swatch });
    on(b, 'mousedown', (e: MouseEvent) => e.preventDefault(), signal);
    on(b, 'click', () => {
      if (palette) {
        closePalette();
        return;
      }
      const boxEl = h('div', { class: 'palette', role: 'menu', 'aria-label': title });
      const none = h('button', { type: 'button', class: 'palette-none', role: 'menuitem' }, noneLabel);
      on(none, 'mousedown', (e: MouseEvent) => e.preventDefault(), signal);
      on(none, 'click', () => {
        closePalette();
        pick(null);
      }, signal);
      const grid = h('div', { class: 'palette-grid' });
      for (const [name, hex] of colours) {
        const sw = h('button', { type: 'button', class: 'palette-sw', role: 'menuitem', title: name, 'aria-label': name });
        css(sw, { background: hex });
        on(sw, 'mousedown', (e: MouseEvent) => e.preventDefault(), signal);
        on(sw, 'click', () => {
          closePalette();
          css(b.querySelector<HTMLElement>('.rb-swatch')!, { background: hex });
          b.dataset.colour = hex;
          pick(hex);
        }, signal);
        grid.append(sw);
      }
      boxEl.append(none, grid);
      root.append(boxEl);
      const r = b.getBoundingClientRect();
      const host = root.getBoundingClientRect();
      css(boxEl, { left: Math.max(0, Math.min(r.left - host.left, host.width - 190)), top: r.bottom - host.top });
      palette = boxEl;
      (grid.firstElementChild as HTMLElement | null)?.focus();
    }, signal);
    b.dataset.colour = swatch;
    return b;
  };

  return { btn, group, sized, menuBtn, paletteBtn, palette: () => palette, closePalette };
}
