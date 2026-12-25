// File > Print in CAD Draft: the dialog (paper, scale, title, a preview of each page), printing through the browser
// and saving a PDF to scale. What is drawn on each page is cad/print.ts; this is the window's part of it.
import { fromBase64, toBase64 } from '../../core/base64.ts';
import { h, on, svg } from '../../core/dom.ts';
import { SvgPainter, type Painter } from '../../core/paint.ts';
import { PdfDocument, type PdfPage } from '../../core/pdf.ts';
import { parentPath, uniqueName } from '../../fs/names.ts';
import { PDF_TYPES, pickSave, writeChosen } from '../../shell/filepicker.ts';
import { printPages } from '../../shell/print.ts';
import type { Shell } from '../../shell/types.ts';
import type { Pt } from './geom.ts';
import { parseNumber } from './input.ts';
import type { Drawing } from './model.ts';
import { pixelMatrix, type Photo } from './photo.ts';
import { CAD_PAPERS, CAD_SCALES, PT, drawCadPage, planPrint, scaleText, type CadPaper, type PageExtras, type PrintPlan, type PrintSetup } from './print.ts';

/** The photo made ready for paper: its JPEG (for a PDF) and an address for it (for the preview and printing). */
interface PaperPhoto {
  jpeg: string;
  url: string;
}

/** A photo's JPEG (base64) as an address an image can load. */
export const jpegUrl = (b64: string): string => URL.createObjectURL(new Blob([fromBase64(b64)], { type: 'image/jpeg' }));

/** What printing needs of its CAD Draft window, read when it is used (the drawing, its name and file change). */
export interface PrintWindow {
  shell: Shell;
  drawing: () => Drawing;
  /** The settings kept between windows: the last print set-up (its title is each drawing's own). */
  settings: { print: Omit<PrintSetup, 'title'> };
  keepSettings: () => void;
  label: () => string;
  path: () => string | null;
  folderHint: () => string | null;
  viewBox: () => { x0: number; y0: number; x1: number; y1: number };
  layersShown: () => boolean;
  say: (text: string) => void;
  keyboardBack: () => void;
}

/** One window's printing: the title typed last is kept for the next print from that window. */
export function cadPrinting(w: PrintWindow): { printDialog: () => Promise<void> } {
  const { shell } = w;
  let printTitle: string | null = null;
  const stemOf = (name: string) => name.replace(/\.(tcad|dxf)$/i, '');
  const today = () => new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const pageExtras = (photo?: PageExtras['photo']): PageExtras => ({ photo, fileLabel: stemOf(w.label()), date: today(), units: w.drawing().units });
  /** The photo as it shows on screen over white (faint as it is set), for paper: as a JPEG and as an address. */
  async function photoForPaper(ph: Photo): Promise<PaperPhoto> {
    const url = jpegUrl(ph.jpeg);
    let jpeg = ph.jpeg;
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const cv = h('canvas', { width: String(ph.px), height: String(ph.py) });
      const g = cv.getContext('2d');
      if (g) {
        g.fillStyle = '#ffffff';
        g.fillRect(0, 0, ph.px, ph.py);
        g.globalAlpha = ph.opacity;
        g.drawImage(img, 0, 0);
        const blob = await new Promise<Blob | null>(done => cv.toBlob(done, 'image/jpeg', 0.85));
        if (blob) jpeg = toBase64(new Uint8Array(await blob.arrayBuffer()));
      }
    } finally {
      URL.revokeObjectURL(url);
    }
    return { jpeg, url: jpegUrl(jpeg) };
  }
  /** One page as an SVG at paper size: the preview, and what the browser prints. */
  function svgPage(plan: PrintPlan, i: number, paperPhoto: PaperPhoto | null): SVGElement {
    const painter = new SvgPainter(plan.paperW * PT, plan.paperH * PT, { class: 'cad-print-svg' });
    const photo = paperPhoto && plan.photo
      ? (_p: Painter, on: { tl: Pt; tr: Pt; bl: Pt }, frame: { x: number; y: number; w: number; h: number }) => {
        const ph = plan.photo!;
        // A picture kept inside the frame: an inner SVG cuts off what is outside it.
        painter.root.append(svg('svg', { x: frame.x, y: frame.y, width: frame.w, height: frame.h, viewBox: `${frame.x} ${frame.y} ${frame.w} ${frame.h}`, overflow: 'hidden' },
          svg('image', { href: paperPhoto.url, width: ph.px, height: ph.py, preserveAspectRatio: 'none', transform: `matrix(${pixelMatrix(ph, on).join(' ')})` })));
      }
      : undefined;
    drawCadPage(painter, w.drawing(), plan, i, pageExtras(photo));
    return painter.root;
  }
  /** Prints through the browser: each page as a picture at paper size, everything else hidden while it prints. */
  async function printPlan(plan: PrintPlan, paperPhoto: PaperPhoto | null): Promise<void> {
    const pages = plan.pages.map((_, i) => {
      const el = svgPage(plan, i, paperPhoto);
      el.setAttribute('width', `${plan.paperW}mm`);
      el.setAttribute('height', `${plan.paperH}mm`);
      return h('div', { class: `print-sheet-page cad-paper-${plan.setup.paper}-${plan.setup.landscape ? 'landscape' : 'portrait'}` }, el);
    });
    // The photo loads from its address a moment later, once the pages are in the page: printing waits for it (four
    // seconds at most).
    const photos = pages.flatMap(p => [...p.querySelectorAll('image')]).map(im => new Promise<void>(done => {
      im.addEventListener('load', () => done(), { once: true });
      im.addEventListener('error', () => done(), { once: true });
      setTimeout(done, 4000);
    }));
    await printPages(pages, { ready: Promise.all(photos) });
  }
  async function savePdf(plan: PrintPlan, paperPhoto: PaperPhoto | null): Promise<void> {
    try {
      const doc = new PdfDocument();
      doc.title = plan.setup.title.trim() || stemOf(w.label());
      const photoName = paperPhoto && plan.photo ? doc.addJpeg(fromBase64(paperPhoto.jpeg), plan.photo.px, plan.photo.py) : null;
      plan.pages.forEach((_, i) => {
        const page: PdfPage = doc.addPage(plan.paperW * PT, plan.paperH * PT);
        drawCadPage(page, w.drawing(), plan, i, pageExtras(photoName ? (_p, on, frame) => page.imageAt(on.tl, on.tr, on.bl, photoName, frame) : undefined));
      });
      const bytes = await doc.bytes();
      const folder = w.path() ? parentPath(w.path()!) : w.folderHint() ?? '/Documents';
      let taken: string[] = [];
      try {
        taken = (await shell.fs.list(folder, true)).map(e => e.name);
      } catch {
        // Saving will say the folder is gone.
      }
      const chosen = await pickSave(shell, { title: 'Save a PDF to scale', folder, name: uniqueName(`${stemOf(w.label())}.pdf`, taken), ok: 'Save', types: PDF_TYPES });
      setTimeout(w.keyboardBack, 0);
      if (!chosen) return;
      // The picker's name already ends in .pdf, and it has asked before replacing a file.
      const entry = await writeChosen(shell, chosen, bytes);
      if (!entry) return;
      w.say(`PDF of ${plan.pages.length} page${plan.pages.length === 1 ? '' : 's'} at ${scaleText(plan.n)} saved. Print it at actual size (100%), then measure the 50 mm bar.`);
      shell.toast(`Saved “${entry.name}”.`, { label: 'Open', run: () => void shell.openPath(chosen.path) });
    } catch (error) {
      await shell.report('Could not make the PDF', error);
    }
  }
  /** File > Print: the paper, the scale and a title, with a preview of each page; then print, or save a PDF. */
  async function printDialog(): Promise<void> {
    const st: PrintSetup = { ...w.settings.print, title: printTitle ?? stemOf(w.label()) };
    const paperSel = h('select', { class: 'field', 'aria-label': 'Paper' }, ...(Object.keys(CAD_PAPERS) as CadPaper[]).map(k => h('option', { value: k }, CAD_PAPERS[k].label)));
    paperSel.value = st.paper;
    const orientSel = h('select', { class: 'field', 'aria-label': 'Which way round' }, h('option', { value: 'landscape' }, 'Landscape (wide)'), h('option', { value: 'portrait' }, 'Portrait (tall)'));
    orientSel.value = st.landscape ? 'landscape' : 'portrait';
    const scaleSel = h('select', { class: 'field', 'aria-label': 'Scale' }, h('option', { value: 'fit' }, 'Fit to one page'),
      ...CAD_SCALES.map(n => h('option', { value: String(n) }, n === 1 ? '1:1 (full size)' : `1:${n}`)), h('option', { value: 'other' }, 'Other (1:n)'));
    const otherIn = h('input', { type: 'text', inputmode: 'decimal', class: 'field cad-num', 'aria-label': 'Scale: the number after 1:', autocomplete: 'off' });
    const otherRow = h('label', { class: 'cad-row' }, h('span', {}, 'Scale 1:'), otherIn);
    if (st.scale === 'fit') scaleSel.value = 'fit';
    else if (CAD_SCALES.includes(st.scale)) scaleSel.value = String(st.scale);
    else {
      scaleSel.value = 'other';
      otherIn.value = String(st.scale);
    }
    const whatSel = h('select', { class: 'field', 'aria-label': 'What to print' }, h('option', { value: 'all' }, 'The whole drawing'), h('option', { value: 'view' }, 'What the window shows'));
    whatSel.value = st.what;
    const tick = (text: string, on1: boolean) => {
      const box = h('input', { type: 'checkbox', checked: on1 });
      return { box, row: h('label', { class: 'cad-check' }, box, ` ${text}`) };
    };
    const colour = tick(w.layersShown() ? 'Each layer in its own colour (off: everything in black)' : 'In colour (off: everything in black)', st.colour);
    const titleBlock = tick('Title block along the bottom (with a 50 mm bar to check the scale)', st.titleBlock);
    const photoTick = tick(w.drawing().photo?.on === false ? 'The photo under the drawing (hidden now: show it first, View > Photo to trace > Show the photo)' : 'The photo under the drawing', st.photo && w.drawing().photo?.on !== false);
    photoTick.box.disabled = w.drawing().photo?.on === false;
    const xlineTick = tick('Construction lines', st.construction);
    const titleIn = h('input', { type: 'text', class: 'field', value: st.title, 'aria-label': 'Title', autocomplete: 'off', maxlength: '120' });
    const drawnIn = h('input', { type: 'text', class: 'field', value: st.drawnBy, 'aria-label': 'Drawn by', autocomplete: 'off', maxlength: '80' });
    const preview = h('div', { class: 'cad-print-preview' });
    const pageLabel = h('span', { class: 'cad-print-page' });
    const prevBtn = h('button', { type: 'button', class: 'cad-mini' }, '◀ Page');
    const nextBtn = h('button', { type: 'button', class: 'cad-mini' }, 'Page ▶');
    const summary = h('p', { class: 'dialog-detail cad-print-summary', role: 'status' });
    const problemEl = h('p', { class: 'dialog-problem', role: 'alert' });
    const hasXlines = w.drawing().ents.some(e => e.type === 'xline');
    const form = h('div', { class: 'cad-print-form' },
      h('label', { class: 'cad-row' }, h('span', {}, 'Paper'), paperSel),
      h('label', { class: 'cad-row' }, h('span', {}, 'Which way round'), orientSel),
      h('label', { class: 'cad-row' }, h('span', {}, 'Scale'), scaleSel), otherRow,
      h('label', { class: 'cad-row' }, h('span', {}, 'Print'), whatSel),
      h('label', { class: 'cad-row' }, h('span', {}, 'Title'), titleIn),
      h('label', { class: 'cad-row' }, h('span', {}, 'Drawn by'), drawnIn),
      titleBlock.row, colour.row, w.drawing().photo ? photoTick.row : null, hasXlines ? xlineTick.row : null,
      h('p', { class: 'dialog-detail' }, 'To come out to size: in the print box choose Actual size or Scale 100% (not Fit to page), and print a PDF the same way. Then measure the 50 mm bar with a ruler.'));
    const body = h('div', { class: 'cad-dialog cad-print' }, form, h('div', { class: 'cad-print-side' }, preview, h('div', { class: 'cad-print-nav' }, prevBtn, pageLabel, nextBtn), summary), problemEl);
    const photoNow = w.drawing().photo;
    const paperPhoto = photoNow ? await photoForPaper(photoNow).catch(() => null) : null;
    let pageAt = 0;
    let plan: PrintPlan | string = '';
    // Read through a call: the plan is set inside refresh(), which a plain read here would not see.
    const planNow = (): PrintPlan | string => plan;
    const read = (): PrintSetup | string => {
      let scale: number | 'fit';
      if (scaleSel.value === 'fit') scale = 'fit';
      else if (scaleSel.value === 'other') {
        const v = parseNumber(otherIn.value);
        if (v === null || !(v > 0) || v > 1e6) return 'Type the scale as the number after 1: (25 for 1:25; 0.5 for twice full size).';
        scale = v;
      } else scale = Number(scaleSel.value);
      return {
        paper: paperSel.value as CadPaper, landscape: orientSel.value === 'landscape', scale, what: whatSel.value === 'view' ? 'view' : 'all',
        colour: colour.box.checked, titleBlock: titleBlock.box.checked, title: titleIn.value.trim().slice(0, 120), drawnBy: drawnIn.value.trim().slice(0, 80),
        photo: !!w.drawing().photo && photoTick.box.checked, construction: hasXlines && xlineTick.box.checked,
      };
    };
    const refresh = () => {
      otherRow.hidden = scaleSel.value !== 'other';
      problemEl.textContent = '';
      const setup = read();
      plan = typeof setup === 'string' ? setup : planPrint(w.drawing(), setup, w.viewBox());
      if (typeof plan === 'string') {
        preview.replaceChildren(h('p', { class: 'cad-print-none' }, plan));
        summary.textContent = '';
        pageLabel.textContent = '';
        prevBtn.disabled = nextBtn.disabled = true;
        return;
      }
      pageAt = Math.max(0, Math.min(pageAt, plan.pages.length - 1));
      preview.replaceChildren(svgPage(plan, pageAt, paperPhoto));
      const paperName = CAD_PAPERS[plan.setup.paper].label.replace(/ \(.*/, '');
      summary.textContent = plan.pages.length > 1
        ? `At ${scaleText(plan.n)} the drawing takes ${plan.pages.length} pages of ${paperName} (${plan.cols} across, ${plan.rows} down). Trim each page on its frame and tape them edge to edge.`
        : `At ${scaleText(plan.n)} the drawing fits on one page of ${paperName}.${plan.setup.scale === 'fit' ? ' Fit is not a standard scale: measure the drawing’s own dimensions, not the paper.' : ''}`;
      pageLabel.textContent = `Page ${pageAt + 1} of ${plan.pages.length}`;
      prevBtn.disabled = pageAt === 0;
      nextBtn.disabled = pageAt >= plan.pages.length - 1;
    };
    const done = new AbortController();
    on(body, 'input', refresh, done.signal);
    on(body, 'change', refresh, done.signal);
    on(prevBtn, 'click', () => {
      pageAt--;
      refresh();
    }, done.signal);
    on(nextBtn, 'click', () => {
      pageAt++;
      refresh();
    }, done.signal);
    refresh();
    try {
      for (;;) {
        const answer = await shell.dialogs.ask<'print' | 'pdf' | null>({
          title: 'Print to scale', body,
          buttons: [{ label: 'Print...', value: 'print', primary: true }, { label: 'Save as PDF...', value: 'pdf' }, { label: 'Cancel', value: null }],
          cancel: null, focus: () => scaleSel,
        });
        if (!answer) return;
        refresh();
        const got = planNow();
        if (typeof got === 'string') {
          problemEl.textContent = got;
          continue;
        }
        const { title, ...keep } = got.setup;
        w.settings.print = keep;
        printTitle = title;
        w.keepSettings();
        if (answer === 'print') await printPlan(got, paperPhoto);
        else await savePdf(got, paperPhoto);
        return;
      }
    } finally {
      done.abort();
      if (paperPhoto) URL.revokeObjectURL(paperPhoto.url);
      setTimeout(w.keyboardBack, 0);
    }
  }

  return { printDialog };
}
