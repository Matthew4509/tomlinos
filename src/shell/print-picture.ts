// Printing one picture: Photo Editor's picture (flat, as it looks) and the picture Pictures shows. A box asks for the
// paper, which way round, and fit to the page or actual size; the picture then goes to paper as one page through the
// shared printPages (shell/print.ts), on the paper's own named page (public/style.css, .paper-a4-portrait...).
import { css, h, on } from '../core/dom.ts';
import { printPages } from './print.ts';
import type { Shell } from './types.ts';

export type PicturePaper = 'a4' | 'letter';
export interface PicturePrint {
  paper: PicturePaper;
  landscape: boolean;
  /** Fit: as big as the page takes (smaller or bigger than the picture); actual: 96 pixels to the inch. */
  size: 'fit' | 'actual';
}

/** Paper sizes in millimetres, portrait. */
export const PICTURE_PAPERS: Record<PicturePaper, { label: string; w: number; h: number }> = {
  a4: { label: 'A4 (210 × 297 mm)', w: 210, h: 297 },
  letter: { label: 'Letter (8.5 × 11 in)', w: 215.9, h: 279.4 },
};
/** The white edge kept round the picture: most printers cannot print to the edge of the paper. */
export const PICTURE_MARGIN_MM = 10;
/** A pixel at actual size: 96 to the inch, as browsers and Windows Paint print. */
export const MM_PER_PIXEL = 25.4 / 96;

/** Where the picture goes on the paper: the paper's size, the picture's size on it (mm), and whether it is cut off. */
export interface PicturePlace {
  paperW: number;
  paperH: number;
  w: number;
  h: number;
  /** At actual size, the picture is bigger than the room on the page: only its middle prints. */
  cut: boolean;
}

const mm = (n: number) => Math.round(n * 100) / 100;

/** The picture's place on the page for this set-up (a picture with no size of its own is fitted). */
export function placeOnPaper(pxW: number, pxH: number, setup: PicturePrint): PicturePlace {
  const p = PICTURE_PAPERS[setup.paper];
  const paperW = setup.landscape ? p.h : p.w, paperH = setup.landscape ? p.w : p.h;
  const roomW = paperW - 2 * PICTURE_MARGIN_MM, roomH = paperH - 2 * PICTURE_MARGIN_MM;
  const sized = pxW > 0 && pxH > 0;
  const w0 = sized ? pxW : roomW, h0 = sized ? pxH : roomH;
  if (setup.size === 'actual' && sized) {
    const w = w0 * MM_PER_PIXEL, h = h0 * MM_PER_PIXEL;
    return { paperW, paperH, w: mm(w), h: mm(h), cut: w > roomW + 0.01 || h > roomH + 0.01 };
  }
  const k = Math.min(roomW / w0, roomH / h0);
  return { paperW, paperH, w: mm(w0 * k), h: mm(h0 * k), cut: false };
}

/** The set-up a picture starts with: the last one chosen in this page, turned to suit a wide or tall picture. */
let last: Omit<PicturePrint, 'landscape'> = { paper: 'a4', size: 'fit' };

/** The words under the choices: how big the picture comes out, and what to do when it is cut off. */
export function placeWords(pxW: number, pxH: number, setup: PicturePrint): string {
  const at = placeOnPaper(pxW, pxH, setup);
  const size = `${Math.round(at.w)} × ${Math.round(at.h)} mm`;
  if (at.cut) return `At actual size the picture is ${size}, bigger than the page: only its middle prints. Choose Fit to the page to print all of it.`;
  return `The picture prints ${size}, in the middle of the page.`;
}

/**
 * File > Print for one picture: asks for the paper, which way round and the size, then prints `picture` (its bytes as
 * a Blob a picture can be shown from) through the browser. `pxW` × `pxH` is its size in pixels (0 for a drawing with
 * no size of its own). Resolves once the browser's print box has been asked for, or nothing was printed.
 */
export async function printPicture(shell: Shell, name: string, picture: () => Promise<Blob>, pxW: number, pxH: number): Promise<void> {
  const paperSel = h('select', { class: 'field', 'aria-label': 'Paper' }, ...(Object.keys(PICTURE_PAPERS) as PicturePaper[]).map(k => h('option', { value: k }, PICTURE_PAPERS[k].label)));
  paperSel.value = last.paper;
  const orientSel = h('select', { class: 'field', 'aria-label': 'Which way round' }, h('option', { value: 'portrait' }, 'Portrait (tall)'), h('option', { value: 'landscape' }, 'Landscape (wide)'));
  orientSel.value = pxW > pxH ? 'landscape' : 'portrait';
  const sizeSel = h('select', { class: 'field', 'aria-label': 'Size' }, h('option', { value: 'fit' }, 'Fit to the page'), h('option', { value: 'actual' }, 'Actual size'));
  sizeSel.value = pxW > 0 && pxH > 0 ? last.size : 'fit';
  sizeSel.disabled = !(pxW > 0 && pxH > 0);
  const words = h('p', { class: 'dialog-detail', role: 'status' });
  const read = (): PicturePrint => ({ paper: paperSel.value as PicturePaper, landscape: orientSel.value === 'landscape', size: sizeSel.value === 'actual' ? 'actual' : 'fit' });
  const refresh = () => (words.textContent = placeWords(pxW, pxH, read()));
  const body = h('div', { class: 'picture-print-form' },
    h('label', { class: 'dialog-label' }, 'Paper', paperSel),
    h('label', { class: 'dialog-label' }, 'Which way round', orientSel),
    h('label', { class: 'dialog-label' }, 'Size', sizeSel),
    words);
  const done = new AbortController();
  on(body, 'change', refresh, done.signal);
  refresh();
  let answer: boolean;
  try {
    answer = await shell.dialogs.ask<boolean>({
      title: `Print “${name}”`, body,
      buttons: [{ label: 'Print...', value: true, primary: true }, { label: 'Cancel', value: false }],
      cancel: false, focus: () => paperSel,
    });
  } finally {
    done.abort();
  }
  if (!answer) return;
  const setup = read();
  last = { paper: setup.paper, size: setup.size };
  let url: string;
  try {
    url = URL.createObjectURL(await picture());
  } catch (error) {
    await shell.report('Could not print the picture', error);
    return;
  }
  const at = placeOnPaper(pxW, pxH, setup);
  const img = h('img', { src: url, alt: '' });
  css(img, { display: 'block', flex: 'none', width: `${at.w}mm`, height: `${at.h}mm` });
  // Half a millimetre short of the paper, so rounding never spills a blank second page.
  const page = h('div', { class: `print-sheet-page picture-print-page paper-${setup.paper}-${setup.landscape ? 'landscape' : 'portrait'}` }, img);
  css(page, { width: `${at.paperW}mm`, height: `${mm(at.paperH - 0.5)}mm` });
  try {
    await printPages([page], { ready: img.decode().catch(() => {}), onDone: () => URL.revokeObjectURL(url) });
  } catch (error) {
    URL.revokeObjectURL(url);
    await shell.report('Could not print the picture', error);
  }
}
