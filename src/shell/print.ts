// Printing through the browser, for the apps that print their own pages (CAD Draft, Spreadsheet, Write, PDF Viewer,
// and one picture from Photo Editor or Pictures, shell/print-picture.ts):
// the pages go into one holder at the end of the page, the body is marked so the print style (public/style.css,
// .printing-sheet) shows only that holder, and print() is called.
//
// When it is cleaned up: print() waits until the print box is closed in desktop browsers, but returns at once in
// others (phones), while the print preview is still reading the pages. So nothing is taken away on a timer. The pages
// go when the print is over (afterprint); if a browser never says so, when the next print starts: the next print
// through here, or a print of the whole page (Ctrl+P from the browser's own menu), which would otherwise print stale
// pages. The holder is hidden on screen, so leaving it a while costs nothing visible. One print at a time: a second app
// printing ends the first's print job instead of both marking the body.
import { h } from '../core/dom.ts';

interface Job {
  holder: HTMLElement;
  onDone: (() => void) | null;
  /** The browser has started printing this job (a beforeprint came after print() was called). */
  started: boolean;
  /** print() has been called for this job. */
  asked: boolean;
}

let current: Job | null = null;

function end(job: Job): void {
  if (current !== job) return;
  current = null;
  window.removeEventListener('afterprint', onAfterPrint);
  window.removeEventListener('beforeprint', onBeforePrint);
  job.holder.remove();
  document.body.classList.remove('printing-sheet');
  const done = job.onDone;
  job.onDone = null;
  done?.();
}

function onAfterPrint(): void {
  if (current?.asked) end(current);
}

function onBeforePrint(): void {
  const job = current;
  if (!job || !job.asked) return;
  // The first beforeprint after print() is this job's own; a second one, with no afterprint between, is another print
  // (the browser's own Print of the page), which must not print these pages.
  if (job.started) end(job);
  else job.started = true;
}

/**
 * Prints `pages` (each one `.print-sheet-page`) through the browser. `ready` is waited for with the pages already in
 * the page (CAD Draft's photo loading); `onDone` runs once when the print is over or is replaced by another (PDF Viewer
 * lets go of its page pictures then). Resolves when print() has returned; false when nothing was printed (another
 * print started while this one was getting ready).
 */
export async function printPages(pages: HTMLElement[], options: { ready?: Promise<unknown>; onDone?: () => void } = {}): Promise<boolean> {
  if (current) end(current);
  const job: Job = { holder: h('div', { class: 'sheet-print', 'aria-hidden': 'true' }, ...pages), onDone: options.onDone ?? null, started: false, asked: false };
  current = job;
  document.body.append(job.holder);
  if (options.ready) {
    try {
      await options.ready;
    } catch (error) {
      end(job);
      throw error;
    }
    if (current !== job) return false;
  }
  document.body.classList.add('printing-sheet');
  window.addEventListener('afterprint', onAfterPrint);
  window.addEventListener('beforeprint', onBeforePrint);
  job.asked = true;
  try {
    window.print();
  } catch (error) {
    end(job);
    throw error;
  }
  return true;
}
