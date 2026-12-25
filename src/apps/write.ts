// Write: a document writer. A File menu and a ribbon laid out like a familiar word processor's (Home: undo,
// font, paragraph, styles; View: the look, in the Classic menu order; Insert: page break, table, picture; Layout:
// margins, orientation, paper size, header and footer; Table and Picture tabs when one is chosen; Help), or, in the Classic look (View > Classic), a
// menu bar and a row of small buttons that reach the same commands; the document on pages as it will print, and a
// status bar with the page, the word count and the zoom. Opens and saves Word documents (.docx) and plain text (.txt); prints and
// makes PDFs. The editor is ProseMirror (MIT), bundled as public/vendor/prosemirror.js by vendor-src/prosemirror and
// loaded only when a Write window opens. Pasted text keeps its basic formatting; nothing in it ever runs.
import { css, h, on, svg } from '../core/dom.ts';
import { formatSize } from '../core/format.ts';
import { inertMarkup, parseInert } from '../core/inert.ts';
import { pictureTooBig } from '../core/imagesize.ts';
import { baseName, joinPath, parentPath, splitExtension, uniqueName } from '../fs/names.ts';
import type { MenuItem } from '../shell/menu.ts';
import { pickFile, pickSave, savePdfAs, type FileTypeChoice } from '../shell/filepicker.ts';
import { createDocWindow, writeChosen } from '../shell/docwindow.ts';
import { createRecovery } from '../shell/recovery.ts';
import { settingsFile } from '../shell/jsonfile.ts';
import { decodeText as decodeRecordText, MAX_RECORD_FILE } from '../shell/recordfile.ts';
import type { AppDef, AppHandle } from '../shell/types.ts';
import { APPS } from './catalog.ts';
import { FONT_FACES, FONT_SIZES } from '../core/fonts.ts';
import { headerChangeLoses, headingsOf, keptLeftOut, readDocx, RELATION_ATTRS, writeDocx, type DocxSource } from './write/docx.ts';
import { CONTACT_COLUMNS, contactsList, fieldsIn, mergeAll, rowsList, tableList, TEMPLATES, type MergeList } from './write/merge.ts';
import { pageAt } from './write/layout.ts';
import { findAll, findPlugin, replaceAll, type FindOptions, type Hit } from './write/find.ts';
import { pdfCannotShow } from '../core/pdf.ts';
import { markdownLoses, readMarkdown, writeMarkdown } from './write/markdown.ts';
import { readOdt } from './write/odt.ts';
import { readRtf } from './write/rtf.ts';
import { headerFooterDialog, marginsDialog, paragraphDialog, pictureSizeDialog, tableDialog } from './write/dialogs.ts';
import { addPicture, noteCopied, picture, pictureHolder } from './write/images.ts';
import { drawFurniture, frameOf, GAP, measure, pageOfCursor, sameSpacers, spacerDecorations } from './write/measure.ts';
import {
  countWords, decodeText, defaultPage, docFromText, DocumentProblem, EMPTY_DOC, LINE_CHOICES, linkHref, MARGIN_PRESETS, pageBox, PAPERS, plainText, STYLE_IDS, STYLES, textLoses,
  type NodeJSON, type NumberKind, type NumberShape, type PageSetup, type Paper, type StyleId,
} from './write/model.ts';
import { openInNewTab } from './link.ts';
import { pdfOf, printPreview, snapshot } from './write/print.ts';
import { buildSchema, htmlIsOnlyPicture, pastedHtml, tidyPasted, type PM } from './write/schema.ts';
import { classicBar, type BarItem, type ClassicBar } from '../shell/menubar.ts';
import { fromMenuItems, helpMenu } from './classic-menus.ts';

/** The kinds Save as offers; the first ending of each is the kind Write saves. */
const SAVE_TYPES: FileTypeChoice[] = [
  { label: 'Word document', ext: ['docx'] },
  { label: 'Plain text', ext: ['txt'] },
  { label: 'Markdown', ext: ['md'] },
];
/** The kinds Open offers: every document Write reads first, then each kind on its own. */
const OPEN_TYPES: FileTypeChoice[] = [
  { label: 'All documents', ext: ['docx', 'rtf', 'odt', 'md', 'markdown', 'txt'] },
  { label: 'Word document', ext: ['docx'] },
  { label: 'WordPad document', ext: ['rtf'] },
  { label: 'LibreOffice document', ext: ['odt'] },
  { label: 'Markdown', ext: ['md', 'markdown'] },
  { label: 'Plain text', ext: ['txt'] },
];
/** Insert picture: every picture first, then each kind. */
const PICTURE_CHOICES: FileTypeChoice[] = [
  { label: 'All pictures', ext: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'] },
  { label: 'PNG picture', ext: ['png'] },
  { label: 'JPEG picture', ext: ['jpg', 'jpeg'] },
  { label: 'GIF picture', ext: ['gif'] },
  { label: 'WebP picture', ext: ['webp'] },
  { label: 'Bitmap picture', ext: ['bmp'] },
];
/** Mail merge lists: every list Write reads first, then each kind. */
const LIST_TYPES: FileTypeChoice[] = [
  { label: 'All lists', ext: ['xlsx', 'sheet', 'csv', 'tsv'] },
  { label: 'Excel workbook', ext: ['xlsx'] },
  { label: 'Spreadsheet', ext: ['sheet'] },
  { label: 'CSV (comma separated)', ext: ['csv'] },
  { label: 'Tab separated', ext: ['tsv'] },
];

/**
 * Modern: the ribbon. Classic: a menu bar and a row of small buttons, as word processors looked before the ribbon.
 * Kept per person in /System/write.json; every Write window on the page follows a change. New installs start Classic.
 */
type Look = 'modern' | 'classic';
const LOOK_EVENT = 'write-look';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Documents bigger than this are not opened (a .docx is packed: this is its size on disk). */
const MAX_FILE_BYTES = 50 * 1024 * 1024;
/** Plain text past these is refused, as laying it out on pages would stop the page: each line becomes a paragraph (a
 * 2 MB file of 33,000 short lines opens in seconds; 200,000 lines stopped the page for over a minute), and one long
 * paragraph costs more than its length (20,000 letters: 3 s; 100,000: 30 s; 200,000 ended the page). Light Notes
 * and Light Code open bigger text. */
const MAX_TEXT_BYTES = 3 * 1024 * 1024;
const MAX_TEXT_LINES = 40_000;
const MAX_TEXT_LINE = 20_000;
/** The sum over the lines of their length squared (the cost of long paragraphs), at most about five of the longest. */
const MAX_TEXT_LONG = 5 * MAX_TEXT_LINE * MAX_TEXT_LINE;

/** Why a text file is too big for Write to lay out, or null. */
function textTooBig(text: string): string | null {
  const elsewhere = 'open it in Light Notes or Light Code, which show big text quickly';
  let lines = 1;
  let len = 0;
  let longest = 0;
  let cost = 0;
  for (let i = 0; i <= text.length; i++) {
    const c = i < text.length ? text.charCodeAt(i) : 10;
    if (c === 10 || c === 13) {
      if (c === 13 && text.charCodeAt(i + 1) === 10) i++;
      cost += len * len;
      longest = Math.max(longest, len);
      len = 0;
      if (i < text.length) lines++;
    } else len++;
  }
  if (lines > MAX_TEXT_LINES) return `This text file has ${lines.toLocaleString('en-GB')} lines. Write lays out each line as a paragraph on pages, up to ${MAX_TEXT_LINES.toLocaleString('en-GB')} of them; ${elsewhere}.`;
  if (longest > MAX_TEXT_LINE || cost > MAX_TEXT_LONG) return `This text file has lines of up to ${longest.toLocaleString('en-GB')} letters. Write lays out each line as a paragraph on pages, and lines that long (over ${MAX_TEXT_LINE.toLocaleString('en-GB')} letters, or several near it) would stop it answering; ${elsewhere}.`;
  return null;
}
/** A picture bigger than this is refused when inserted (Word documents with many photos get large quickly). */
const MAX_PICTURE_BYTES = 15 * 1024 * 1024;
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2];
/** Documents shorter than this (about 25 pages) have their words counted on every change. */
const COUNT_AT_ONCE = 100_000;
/** A document with more blocks than this is measured after a pause in the typing, not on every key. */
const LONG_DOC_BLOCKS = 1200;
const LONG_DOC_PAUSE_MS = 400;
/** Pictures that can go in a document by pasting or dropping (WebP and BMP go in as a PNG). */
const PICTURE_TYPES = /^image\/(png|jpeg|gif|webp|bmp)$/;
/** Said when a text file's accents had to be guessed. */
const GUESSED_TEXT = 'its letters: it is not stored as UTF-8 (the usual way today), so Write read it as Windows-1252 (the way older Windows programs stored accents). If some look wrong, the file was stored another way. Saving stores it as UTF-8';

const PALETTE: Array<[string, string]> = [
  ['Black', '#000000'], ['Dark grey', '#404040'], ['Grey', '#7f7f7f'], ['Light grey', '#bfbfbf'], ['White', '#ffffff'],
  ['Dark red', '#c00000'], ['Red', '#ff0000'], ['Orange', '#ffc000'], ['Yellow', '#ffff00'], ['Light green', '#92d050'],
  ['Green', '#00b050'], ['Light blue', '#00b0f0'], ['Blue', '#0070c0'], ['Dark blue', '#002060'], ['Purple', '#7030a0'],
];
/** Word's highlighter colours. */
const HIGHLIGHTS: Array<[string, string]> = [
  ['Yellow', '#ffff00'], ['Bright green', '#00ff00'], ['Turquoise', '#00ffff'], ['Pink', '#ff00ff'], ['Blue', '#0000ff'],
  ['Red', '#ff0000'], ['Dark blue', '#000080'], ['Teal', '#008080'], ['Green', '#008000'], ['Violet', '#800080'],
  ['Dark red', '#800000'], ['Dark yellow', '#808000'], ['Grey', '#808080'], ['Light grey', '#c0c0c0'], ['Black', '#000000'],
];
const SHADES: Array<[string, string]> = [
  ['Light grey', '#d9d9d9'], ['Grey', '#bfbfbf'], ['Pale blue', '#deeaf6'], ['Blue', '#bdd6ee'], ['Pale green', '#e2efda'],
  ['Green', '#c5e0b3'], ['Pale yellow', '#fff2cc'], ['Gold', '#ffe599'], ['Pale orange', '#fbe4d5'], ['Pale red', '#f4cccc'],
];

let loading: Promise<PM> | null = null;
/** The ProseMirror bundle, loaded once for every Write window. */
function loadProseMirror(): Promise<PM> {
  loading ??= import(new URL('../../vendor/prosemirror.js', import.meta.url).href) as Promise<PM>;
  return loading;
}

class Problem extends DocumentProblem {}

/** A document file as read: what the editor starts from, and what the window needs to know about it. */
interface ReadFile {
  doc: NodeJSON;
  page?: PageSetup;
  lost: string[];
  kept: string[];
  source?: DocxSource;
  /** What the file was read as. */
  format: 'docx' | 'rtf' | 'odt' | 'md' | 'txt';
  /** What Save writes: an .rtf or .odt is saved as a Word document. */
  savesAs: 'docx' | 'txt' | 'md';
  /** A kind Write reads but does not save (.rtf, .odt): Save makes a Word document beside it. */
  readOnly: boolean;
}

/** Reads a document's bytes by its name's ending. Throws Problem (or the reader's own) with a plain reason. */
async function readDocumentFile(bytes: Uint8Array, name: string): Promise<ReadFile> {
  const ext = splitExtension(name)[1].toLowerCase();
  if (ext === '.docx') {
    const read = await readDocx(bytes);
    return { doc: read.doc, page: read.page, lost: read.dropped, kept: read.kept, source: read.source, format: 'docx', savesAs: 'docx', readOnly: false };
  }
  if (ext === '.rtf') {
    const read = readRtf(bytes);
    return { doc: read.doc, lost: read.dropped, kept: [], format: 'rtf', savesAs: 'docx', readOnly: true };
  }
  if (ext === '.odt') {
    const read = await readOdt(bytes);
    return { doc: read.doc, page: read.page, lost: read.dropped, kept: [], format: 'odt', savesAs: 'docx', readOnly: true };
  }
  if (ext === '.md' || ext === '.markdown') {
    const changes = new Set<string>();
    const read = decodeText(bytes);
    const doc = readMarkdown(read.text, changes);
    return { doc, lost: read.guessed ? [GUESSED_TEXT, ...changes] : [...changes], kept: [], format: 'md', savesAs: 'md', readOnly: false };
  }
  if (ext === '.txt' || ext === '.text' || ext === '') {
    // Each line is a paragraph laid out on pages: past these the page stops answering, so the file is refused first.
    if (bytes.length > MAX_TEXT_BYTES) throw new Problem(`This text file is ${formatSize(bytes.length)}. Write lays out text files of up to ${formatSize(MAX_TEXT_BYTES)} on pages; open this one in Light Notes or Light Code, which show big text quickly.`);
    const read = decodeText(bytes);
    const tooBig = textTooBig(read.text);
    if (tooBig) throw new Problem(tooBig);
    return { doc: docFromText(read.text), lost: read.guessed ? [GUESSED_TEXT] : [], kept: [], format: 'txt', savesAs: 'txt', readOnly: false };
  }
  if (ext === '.doc') throw new Problem('This is an older Word file (.doc), which Write cannot open. In Word, use File > Save As > Word Document (.docx), and open that file.');
  throw new Problem('Write opens Word documents (.docx), WordPad files (.rtf), LibreOffice files (.odt), Markdown (.md) and plain text (.txt). This file is none of those.');
}

/** A reason Write gives in words for a file it cannot open (the readers' own, or its own), else null. */
const knownProblem = (error: unknown): string | null => (error instanceof DocumentProblem ? error.message : null);

/** Four short lines, aligned like the paragraph alignment buttons draw them. */
function alignIcon(kind: 'left' | 'center' | 'right' | 'justify'): SVGElement {
  const rows: Array<[number, number]> = kind === 'justify' ? [[2, 16], [2, 16], [2, 16], [2, 10]] : [[2, 16], [2, 11], [2, 16], [2, 9]];
  const s = svg('svg', { viewBox: '0 0 18 16', width: 18, height: 16, 'aria-hidden': 'true' });
  rows.forEach(([x0, x1], i) => {
    const len = x1 - x0;
    const x = kind === 'center' ? (18 - len) / 2 : kind === 'right' ? 16 - len : x0;
    s.append(svg('path', { d: `M${x} ${2.5 + i * 3.7}h${len}`, stroke: 'currentColor', 'stroke-width': 1.6 }));
  });
  return s;
}

/** A small picture for the list and indent buttons. */
function listIcon(kind: 'bullet' | 'number' | 'indent' | 'outdent'): SVGElement {
  const s = svg('svg', { viewBox: '0 0 18 16', width: 18, height: 16, 'aria-hidden': 'true' });
  for (let i = 0; i < 3; i++) s.append(svg('path', { d: `M${kind === 'indent' || kind === 'outdent' ? 8 : 7} ${3 + i * 5}h10`, stroke: 'currentColor', 'stroke-width': 1.6 }));
  if (kind === 'bullet') for (let i = 0; i < 3; i++) s.append(svg('circle', { cx: 3, cy: 3 + i * 5, r: 1.5, fill: 'currentColor' }));
  if (kind === 'number') {
    for (let i = 0; i < 3; i++) {
      const t = svg('text', { x: 1, y: 5.5 + i * 5, 'font-size': 6, fill: 'currentColor' });
      t.textContent = String(i + 1);
      s.append(t);
    }
  }
  if (kind === 'indent') s.append(svg('path', { d: 'M1 5l4 3-4 3z', fill: 'currentColor' }));
  if (kind === 'outdent') s.append(svg('path', { d: 'M5 5l-4 3 4 3z', fill: 'currentColor' }));
  return s;
}

// A chart or text box pasted into a new document points at parts of the Word file it came from, which a new file
// cannot hold: written as it is, it becomes its name in brackets. In the recovery copy those pointers are renamed
// so the part is kept as it is, and named back when the copy is opened, so Save still asks about it there.
const POINTER = new RegExp(`\\br:(${RELATION_ATTRS})="`, 'g');
const PARKED = new RegExp(`\\btw-kept-(${RELATION_ATTRS})="`, 'g');

function mapKept(doc: NodeJSON, change: (xml: string) => string): { doc: NodeJSON; changed: boolean } {
  let changed = false;
  const walk = (n: NodeJSON): NodeJSON => {
    let out = n;
    if ((n.type === 'opaque_inline' || n.type === 'opaque_block') && typeof n.attrs?.xml === 'string') {
      const xml = change(n.attrs.xml);
      if (xml !== n.attrs.xml) {
        changed = true;
        out = { ...n, attrs: { ...n.attrs, xml } };
      }
    }
    return n.content ? { ...out, content: n.content.map(walk) } : out;
  };
  return { doc: walk(doc), changed };
}

/** The document as its recovery copy is written when it has no Word file behind it: pasted parts kept as they are. */
export function forRecoveryCopy(doc: NodeJSON): NodeJSON {
  return mapKept(doc, xml => xml.replace(POINTER, 'tw-kept-$1="')).doc;
}

/** A recovery copy's document with its pasted parts as they were, or null when it has none to bring back. */
export function fromRecoveryCopy(doc: NodeJSON): NodeJSON | null {
  const back = mapKept(doc, xml => xml.replace(PARKED, 'r:$1="'));
  return back.changed ? back.doc : null;
}

export const writeApp: AppDef = {
  ...APPS.write,
  async launch(app, arg) {
    app.root.classList.add('write');
    app.root.append(h('p', { class: 'app-message' }, 'Loading the writer...'));
    let pm: PM;
    try {
      pm = await loadProseMirror();
    } catch (error) {
      loading = null;
      app.root.replaceChildren(h('p', { class: 'app-message', role: 'alert' }, 'The writer could not be loaded. Check the connection to the server, then open Write again.'));
      console.error(error);
      return;
    }
    if (app.signal.aborted) return;
    app.root.replaceChildren();
    await run(app, pm, arg);
  },
};

async function run(app: AppHandle, pm: PM, argIn: string | undefined): Promise<void> {
  let arg = argIn;
  const shell = app.shell;
  // Pasted HTML is read through the desktop's one Trusted Types policy (it allows no other).
  pm.setClipboardHtml(inertMarkup);
  const schema = buildSchema(pm);
  const nodes = schema.nodes;
  const marks = schema.marks;

  // ---- The file ----------------------------------------------------------------------------------------------------

  let page: PageSetup = defaultPage();
  let path: string | null = null;
  let loadedId = '';
  let label = 'Document';
  /** What Save writes (ReadFile.savesAs): docx for a Word document and for an .rtf or .odt opened here. */
  let kind: 'docx' | 'txt' | 'md' = 'docx';
  /** What opening a file left out: saving over it asks first while this is set. */
  let lost: string[] = [];
  /** What a Word file has that Write keeps as grey labels (written back unchanged). */
  let keptParts: string[] = [];
  /** A Word file as opened: saving it keeps its other parts (theme, comments, footnotes, text boxes...). */
  let source: DocxSource | undefined;
  /** Where a WordPad or LibreOffice file came from: its Word copy is saved there. */
  let folderHint: string | null = null;
  /** The page each heading is on, in order (for the contents page and a .docx's contents). */
  let headingPages: number[] = [];
  // Mail merge: the list chosen, and the row shown while previewing (-1: the fields show their names).
  let mergeList: MergeList | null = null;
  let previewAt = -1;
  /** The editor, once made (its own parts are drawn while it is being made). */
  let viewRef: any = null;
  let startDoc: NodeJSON = EMPTY_DOC;
  /** Goes up each time the document or its page setup changes, so an unchanged recovery copy is not kept again. */
  let changes = 0;
  let lastDoc: unknown = null;
  let lastPage = '';
  const recoveryToken = (): number => {
    const p = JSON.stringify(page);
    if (viewRef.state.doc !== lastDoc || p !== lastPage) {
      lastDoc = viewRef.state.doc;
      lastPage = p;
      changes++;
    }
    return changes;
  };

  // Write's own settings: spell checking on or off.
  const SETTINGS = '/System/write.json';
  const settingsKept = settingsFile(shell.fs, SETTINGS);
  let spell = true;
  let look: Look = 'classic';
  {
    // Nothing kept yet: spelling is checked, and the Classic look.
    const saved = await settingsKept.load();
    if (saved.spell === false) spell = false;
    if (saved.look === 'modern') look = 'modern';
  }

  // A window closed while its settings were being read: no copies are kept for it (its timer would never stop, as
  // the window's own stop has already happened).
  if (app.signal.aborted) return;
  // A copy of unsaved work every two minutes, offered back if the page stops before it is saved. The copy is a Word
  // document as Write writes one, so its pictures, footnotes and page setup come back with it.
  const recovery = createRecovery(shell, app.signal, {
    appId: 'write', folder: '/System/write-recovery', ext: '.docx',
    appName: 'Write', one: 'document', many: 'documents',
    unsaved: () => !!viewRef && isDirty(),
    token: () => recoveryToken(),
    // With the file's other parts, so a chart or a text box from a Word file comes back as itself. With no file
    // behind it, one pasted in from another Word file is kept as it is too (a save asks about those).
    snapshot: () => writeDocx(source ? viewRef.state.doc.toJSON() : forRecoveryCopy(viewRef.state.doc.toJSON()), page, label, source, { headingPages }),
    note: () => ({ label, path }),
  });
  let recovered = false;
  if (arg && recovery.owns(arg)) {
    try {
      const read = await readDocx(await shell.fs.readFile(arg));
      // A copy of a document with no Word file behind it that held pasted parts: they come back as they were, and
      // the copy is not a file behind it either, so Save asks about them as before.
      const pasted = fromRecoveryCopy(read.doc);
      startDoc = pasted ?? read.doc;
      page = read.page;
      lost = read.dropped;
      keptParts = read.kept;
      source = pasted ? undefined : read.source;
      const was = await recovery.adopt(arg);
      label = was.label;
      kind = /\.txt$/i.test(label) ? 'txt' : /\.(md|markdown)$/i.test(label) ? 'md' : 'docx';
      folderHint = was.path ? parentPath(was.path) : null;
      recovered = true;
    } catch {
      app.root.append(h('div', { class: 'app-message', role: 'alert' }, h('p', {}, 'This recovery copy could not be read: it may have been cut short while it was being kept.'), h('p', { class: 'dialog-detail' }, 'Nothing else was changed.')));
      app.setTitle('Recovery copy');
      return;
    }
    arg = undefined;
  }

  // File > New from a template opens a window with "template:letter" (and the like).
  if (arg?.startsWith('template:')) {
    const t = TEMPLATES[arg.slice(9) as keyof typeof TEMPLATES];
    if (t) {
      startDoc = structuredClone(t.doc);
      label = t.name;
    }
    arg = undefined;
  }
  if (arg) {
    try {
      const entry = await shell.fs.stat(arg);
      if (!entry || entry.kind !== 'file') throw new Problem('That file is not there any more. It may have been moved or deleted.');
      if (entry.size > MAX_FILE_BYTES) throw new Problem(`This file is ${formatSize(entry.size)}. Write opens documents up to ${formatSize(MAX_FILE_BYTES)}.`);
      const bytes = await shell.fs.readFile(arg);
      const name = baseName(arg);
      // WordPad (.rtf) and LibreOffice (.odt) files are read here and saved as Word documents beside them.
      const read = await readDocumentFile(bytes, name);
      const readOnly = read.readOnly;
      startDoc = read.doc;
      if (read.page) page = read.page;
      lost = read.lost;
      keptParts = read.kept;
      source = read.source;
      kind = read.savesAs;
      label = name;
      if (readOnly) folderHint = parentPath(arg);
      else {
        path = arg;
        loadedId = entry.id;
      }
    } catch (error) {
      const knownWhy = knownProblem(error);
      const known = knownWhy !== null;
      const why = knownWhy ?? 'This file could not be opened.';
      if (!known) await shell.report('Could not open the document', error);
      app.root.append(h('div', { class: 'app-message', role: 'alert' }, h('p', {}, why), h('p', { class: 'dialog-detail' }, 'The file was not changed.')));
      app.setTitle(baseName(arg));
      return;
    }
  }

  // Closed while the file was loading: nothing more to set up (and no timers left running for it).
  if (app.signal.aborted) return;
  let doc: any;
  try {
    doc = schema.nodeFromJSON(startDoc);
    doc.check();
  } catch {
    // A shape the editor does not take (a damaged file): its text, so nothing is lost from view.
    doc = schema.nodeFromJSON(docFromText(plainText(startDoc)));
    lost.push('some of its layout (the text is all there)');
  }

  // ---- The editor ----------------------------------------------------------------------------------------------------

  const pagesKey = new pm.PluginKey('wp-pages');
  const pagesPlugin = new pm.Plugin({
    key: pagesKey,
    state: {
      init: () => pm.DecorationSet.empty,
      apply: (tr: any, set: any) => tr.getMeta(pagesKey) ?? set.map(tr.mapping, tr.doc),
    },
    props: { decorations: (state: any) => pagesKey.getState(state) },
  });

  const listCmd = (type: any) => (state: any, dispatch: any) => toggleList(type)(state, dispatch);
  const keys = pm.keymap({
    'Mod-z': pm.undo,
    'Mod-y': pm.redo,
    'Shift-Mod-z': pm.redo,
    'Mod-b': pm.toggleMark(marks.strong),
    'Mod-i': pm.toggleMark(marks.em),
    'Mod-u': pm.toggleMark(marks.underline),
    'Mod-=': pm.toggleMark(marks.vert, { pos: 'sub' }),
    'Mod-Shift-=': pm.toggleMark(marks.vert, { pos: 'super' }),
    'Mod-Shift-+': pm.toggleMark(marks.vert, { pos: 'super' }),
    'Mod-e': (s: any, d: any) => paraCmd({ align: 'center' })(s, d),
    'Mod-l': (s: any, d: any) => paraCmd({ align: null })(s, d),
    'Mod-r': (s: any, d: any) => paraCmd({ align: 'right' })(s, d),
    'Mod-j': (s: any, d: any) => paraCmd({ align: 'justify' })(s, d),
    'Mod-1': (s: any, d: any) => paraCmd({ line: 1 })(s, d),
    'Mod-2': (s: any, d: any) => paraCmd({ line: 2 })(s, d),
    'Mod-5': (s: any, d: any) => paraCmd({ line: 1.5 })(s, d),
    'Mod-Alt-1': (s: any, d: any) => styleCmd('h1')(s, d),
    'Mod-Alt-2': (s: any, d: any) => styleCmd('h2')(s, d),
    'Mod-Alt-3': (s: any, d: any) => styleCmd('h3')(s, d),
    'Mod-Alt-4': (s: any, d: any) => styleCmd('h4')(s, d),
    'Mod-Alt-5': (s: any, d: any) => styleCmd('h5')(s, d),
    'Mod-Alt-6': (s: any, d: any) => styleCmd('h6')(s, d),
    'Mod-k': () => {
      void editLink();
      return true;
    },
    'Mod-Shift-n': (s: any, d: any) => styleCmd('normal')(s, d),
    'Mod-Shift-l': listCmd(nodes.bullet_list),
    'Mod-Enter': (s: any, d: any) => insertPageBreak(s, d),
    'Shift-Enter': pm.chainCommands(pm.exitCode, (state: any, dispatch: any) => {
      if (dispatch) dispatch(state.tr.replaceSelectionWith(nodes.hard_break.create()).scrollIntoView());
      return true;
    }),
    Enter: pm.splitListItem(nodes.list_item),
    Tab: pm.chainCommands(pm.goToNextCell(1), (state: any, dispatch: any, v: any) => {
      // In the last cell of a table (there is no next one): a new row, and the cursor in its first cell, as in Word.
      if (!pm.isInTable(state) || !pm.addRowAfter(state)) return false;
      if (dispatch && v) {
        pm.addRowAfter(state, dispatch);
        pm.goToNextCell(1)(v.state, v.dispatch);
      }
      return true;
    },pm.sinkListItem(nodes.list_item), (state: any, dispatch: any) => {
      if (dispatch) dispatch(state.tr.insertText('\t').scrollIntoView());
      return true;
    }),
    'Shift-Tab': pm.chainCommands(pm.goToNextCell(-1), pm.liftListItem(nodes.list_item)),
    'Mod-Shift->': () => (growFont(1), true),
    'Mod-Shift-<': () => (growFont(-1), true),
    'Mod-]': () => (growFont(1), true),
    'Mod-[': () => (growFont(-1), true),
    'Mod-Space': () => (clearFormatting(), true),
  });
  const rules = pm.inputRules({
    rules: [
      pm.wrappingInputRule(/^\s*([-*•])\s$/, nodes.bullet_list),
      pm.wrappingInputRule(/^(\d+)[.)]\s$/, nodes.ordered_list, (m: string[]) => ({ order: Number(m[1]) }), (m: string[], n: any) => n.childCount + n.attrs.order === Number(m[1])),
    ],
  });

  // Tables: the column widths can be dragged; the table shows its own lines, or faint ones that do not print.
  const BaseTable = pm.TableView;
  class TableView extends BaseTable {
    constructor(node: any, cellMinWidth: number) {
      super(node, cellMinWidth);
      this.mark(node);
    }
    update(node: any): boolean {
      const ok = super.update(node);
      if (ok) this.mark(node);
      return ok;
    }
    mark(node: any): void {
      this.table.classList.add('wp-table');
      this.table.classList.toggle('wp-noborders', !node.attrs.borders);
    }
  }

  /** A picture in the text: chosen, it shows a handle at its corner to drag it bigger or smaller (keeping its shape). */
  class PictureView {
    dom: HTMLElement;
    img: HTMLImageElement;
    node: any;
    constructor(node: any, view: any, getPos: () => number | undefined) {
      this.node = node;
      this.img = h('img', { class: 'wp-img', alt: node.attrs.alt, 'data-img': node.attrs.src, draggable: 'true' });
      this.show(node);
      const handle = h('span', { class: 'wp-pic-handle', 'aria-hidden': 'true' });
      this.dom = h('span', { class: 'wp-pic' }, this.img, handle);
      on(handle, 'pointerdown', (event: PointerEvent) => {
        event.preventDefault();
        event.stopPropagation();
        const startX = event.clientX;
        const pic = picture(this.node.attrs.src);
        const startW = this.img.getBoundingClientRect().width / zoomFactor();
        const ratio = pic ? pic.h / pic.w : this.img.naturalHeight / Math.max(1, this.img.naturalWidth);
        const most = bodyWidth();
        let w = startW;
        handle.setPointerCapture(event.pointerId);
        const moves = new AbortController();
        on(handle, 'pointermove', (e: PointerEvent) => {
          w = Math.max(16, Math.min(most, startW + (e.clientX - startX) / zoomFactor()));
          this.img.width = Math.round(w);
          this.img.height = Math.round(w * ratio);
        }, moves.signal);
        on(handle, 'pointerup', () => {
          moves.abort();
          const pos = getPos();
          if (pos === undefined) return;
          view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...this.node.attrs, width: Math.round(w), height: Math.round(w * ratio) }));
        }, moves.signal);
      }, app.signal);
    }
    show(node: any): void {
      const pic = picture(node.attrs.src);
      if (pic) this.img.src = pic.url;
      this.img.alt = node.attrs.alt;
      this.img.setAttribute('data-img', node.attrs.src);
      const w = node.attrs.width ?? Math.min(pic?.w ?? 100, bodyWidth());
      const ratio = pic ? pic.h / pic.w : 1;
      this.img.width = Math.round(w);
      this.img.height = Math.round(node.attrs.height ?? w * ratio);
    }
    update(node: any): boolean {
      if (node.type !== this.node.type) return false;
      this.node = node;
      this.show(node);
      return true;
    }
    selectNode(): void {
      this.dom.classList.add('wp-pic-on');
    }
    deselectNode(): void {
      this.dom.classList.remove('wp-pic-on');
    }
    stopEvent(event: Event): boolean {
      return (event.target as Element)?.classList?.contains('wp-pic-handle') ?? false;
    }
    ignoreMutation(): boolean {
      return true;
    }
  }

  // The editor learns where the cursor is when the browser reports a change, which can come after a key pressed straight
  // after a click: the cursor is read from the page first, so Ctrl+Enter (or a ribbon button) acts where the cursor is.
  const syncCursor = (v: any): void => {
    try {
      v.domObserver?.flush();
    } catch {
      // The editor reads it a moment later anyway.
    }
  };
  const cursorFirst = new pm.Plugin({ props: { handleKeyDown: (v: any) => (syncCursor(v), false) } });
  const finder = findPlugin(pm);
  /** A footnote's number in the text (numbered in order by the layout); a click edits its words. */
  class FootnoteView {
    dom: HTMLElement;
    node: any;
    constructor(node: any, _v: any, getPos: () => number | undefined) {
      this.node = node;
      this.dom = h('sup', { class: 'wp-fn', contenteditable: 'false', role: 'button', tabindex: -1 }, '#');
      this.dom.title = `Footnote: ${node.attrs.text}`;
      on(this.dom, 'click', () => void editFootnote(getPos()), app.signal);
    }
    update(node: any): boolean {
      if (node.type !== this.node.type) return false;
      this.node = node;
      this.dom.title = `Footnote: ${node.attrs.text}`;
      return true;
    }
    ignoreMutation(): boolean {
      return true;
    }
  }
  /** A mail merge field: «Name», or the row's value while previewing. */
  class FieldView {
    dom: HTMLElement;
    node: any;
    constructor(node: any) {
      this.node = node;
      this.dom = h('span', { class: 'wp-field', contenteditable: 'false', 'data-field': node.attrs.name }, `«${node.attrs.name}»`);
      showField(this.dom);
    }
    update(node: any): boolean {
      if (node.type !== this.node.type || node.attrs.name !== this.node.attrs.name) return false;
      this.node = node;
      return true;
    }
    ignoreMutation(): boolean {
      return true;
    }
  }
  /** The contents page: its title and one line per heading with its page, rebuilt by the layout. */
  class TocView {
    dom: HTMLElement;
    node: any;
    sheet: Sheet | null;
    constructor(node: any, sheet: Sheet | null = null) {
      this.node = node;
      this.sheet = sheet;
      this.dom = h('div', { class: 'wp-toc', contenteditable: 'false' });
      fillToc(this.dom, node, sheet);
    }
    update(node: any): boolean {
      if (node.type !== this.node.type) return false;
      this.node = node;
      fillToc(this.dom, node, this.sheet);
      return true;
    }
    ignoreMutation(): boolean {
      return true;
    }
  }

  // The pictures this window has had in its document: let go when it closes, if no other window has them.
  const pictures = pictureHolder(app.signal);
  const holdPictures = (content: any) => content.descendants((n: any) => {
    if (n.type.name === 'image' && n.attrs.src) pictures.add(n.attrs.src);
  });
  holdPictures(doc);
  const state = pm.EditorState.create({
    doc,
    plugins: [
      cursorFirst,
      rules,
      keys,
      pm.keymap(pm.baseKeymap),
      pm.history(),
      pm.dropCursor({ color: '#2b579a' }),
      pm.gapCursor(),
      pm.columnResizing({ View: TableView, cellMinWidth: 30 }),
      pm.tableEditing(),
      pagesPlugin,
      finder.plugin,
    ],
  });
  // A recovered copy starts unsaved: Save asks where. Its page setup counts as unsaved too, so a copy whose only change
  // is the margins (an empty page, say) is not taken for saved and its recovery copy dropped.
  let savedDoc = recovered ? schema.nodeFromJSON(EMPTY_DOC) : state.doc;
  let savedPage = recovered ? '' : JSON.stringify(page);
  /** The page setup the document had when it was opened (what a page attribute of null stands for). */
  const basePage = page;

  const mount = h('div', { class: 'wp-doc-host' });
  const furniture = h('div', { class: 'wp-furniture', 'aria-hidden': 'true' });
  const paper = h('div', { class: 'wp-paper' }, mount, furniture);
  const desk = h('div', { class: 'wp-desk' }, paper);
  const scroller = h('div', { class: 'wp-scroll' }, desk);

  let zoom = 1;
  /** While the window looks for unsaved copies left behind (and offers them), the page takes no keys. */
  let checkingCopies = false;
  const zoomFactor = () => zoom;
  const box = () => pageBox(page);
  const bodyWidth = () => box().w - box().left - box().right;

  const nodeViews = {
    image: (node: any, v: any, getPos: () => number | undefined) => new PictureView(node, v, getPos),
    footnote: (node: any, v: any, getPos: () => number | undefined) => new FootnoteView(node, v, getPos),
    field: (node: any) => new FieldView(node),
    toc: (node: any) => new TocView(node),
  };
  const view = new pm.EditorView(mount, {
    state,
    // While the "not saved" copies are checked the page stays editable, so it can take the keyboard (and Ctrl+S, Ctrl+O
    // reach the window), but typing, pasting and dropping are held back: a key must not answer the offer by accident.
    editable: () => true,
    handleTextInput: () => checkingCopies,
    handleKeyDown: (_v: any, event: KeyboardEvent) => {
      if (!checkingCopies) return false;
      const moves = /^(Arrow|Home|End|Page|Tab|Escape|Shift|Control|Alt|Meta)/.test(event.key);
      const windowKey = (event.ctrlKey || event.metaKey) && /^[sop]$/i.test(event.key);
      return !(moves || windowKey);
    },
    // aria-busy while typing is held back, so a screen reader (and a test) can tell the page is not taking words yet.
    attributes: () => ({ class: 'wp-doc', spellcheck: spell ? 'true' : 'false', role: 'textbox', 'aria-multiline': 'true', 'aria-label': 'Document', 'aria-busy': checkingCopies ? 'true' : 'false' }),
    nodeViews,
    // Ctrl+click on a link opens it in a new browser tab (a plain click puts the cursor there, as in Word).
    handleClick: (v: any, pos: number, event: MouseEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return false;
      const href = v.state.doc.nodeAt(pos)?.marks.find((m: any) => m.type.name === 'link')?.attrs.href;
      const safe = typeof href === 'string' ? linkHref(href) : null;
      if (!safe) return false;
      openInNewTab(new URL(safe));
      return true;
    },
    // What is copied or cut keeps its pictures, even if this window closes before they are pasted.
    transformCopied: (slice: any) => {
      const ids: string[] = [];
      slice.content.descendants((n: any) => {
        if (n.type.name === 'image' && n.attrs.src) ids.push(n.attrs.src);
      });
      noteCopied(ids);
      return slice;
    },
    // Pasted HTML is read from a copy that never runs or loads anything; style blocks and comments are dropped first.
    transformPastedHTML: (html: string) => {
      // Lists from Word stay lists and code stays code (tidyPasted), worked on in an inert copy.
      const safe = pastedHtml(html);
      try {
        const copy = parseInert(safe);
        tidyPasted(copy);
        // Written out node by node (the desktop never reads or writes markup through innerHTML).
        const out = new XMLSerializer();
        return [...copy.body.childNodes].map(n => out.serializeToString(n)).join('');
      } catch {
        return safe;
      }
    },
    handlePaste: (_v: any, event: ClipboardEvent) => {
      if (checkingCopies) return true;
      const files = [...(event.clipboardData?.files ?? [])].filter(f => PICTURE_TYPES.test(f.type));
      // Word and Excel give words as HTML with a picture of them too: those paste as the words.
      if (!files.length || !htmlIsOnlyPicture(event.clipboardData?.getData('text/html') ?? '')) return false;
      void insertPictureFiles(files);
      return true;
    },
    handleDrop: (_v: any, event: DragEvent) => {
      if (checkingCopies) {
        event.preventDefault();
        return true;
      }
      const files = [...(event.dataTransfer?.files ?? [])].filter(f => PICTURE_TYPES.test(f.type));
      if (!files.length) return false;
      event.preventDefault();
      const hit = view.posAtCoords({ left: event.clientX, top: event.clientY });
      if (hit) view.dispatch(view.state.tr.setSelection(pm.TextSelection.create(view.state.doc, hit.pos)));
      void insertPictureFiles(files);
      return true;
    },
    dispatchTransaction(tr: any) {
      const next = view.state.apply(tr);
      view.updateState(next);
      // A page setup change, or its Undo or Redo.
      const pageNow: PageSetup = next.doc.attrs.page ?? basePage;
      if (pageNow !== page) page = pageNow;
      if (tr.docChanged) {
        for (const step of tr.steps) if (step.slice) holdPictures(step.slice.content);
        scheduleLayout();
        refresh();
      }
      syncToolbar();
    },
  });
  const dom: HTMLElement = view.dom;
  viewRef = view;

  // ---- Pages ---------------------------------------------------------------------------------------------------------

  /** An editor with its paper: the one on screen, or the letters' sheet out of sight while a PDF of them is made. */
  interface Sheet {
    view: any;
    dom: HTMLElement;
    paper: HTMLElement;
    furniture: HTMLElement;
    pageCount: number;
    /** The page each heading is on, in order. */
    headingPages: number[];
    /** The document as data, for the contents page (asked for while its editor is being made, too). */
    json(): NodeJSON;
  }
  const onScreen: Sheet = { view, dom, paper, furniture, pageCount: 1, headingPages: [], json: () => view.state.doc.toJSON() };

  let pageCount = 1;
  let layoutFrame = 0;
  let layoutTimer = 0;
  function scheduleLayout(): void {
    // Measuring every paragraph takes a good part of a second in a very long document, so there the pages wait for a
    // short pause in the typing (the words go on the page at once; only the page breaks catch up).
    if (view.state.doc.childCount > LONG_DOC_BLOCKS) {
      if (layoutTimer) clearTimeout(layoutTimer);
      layoutTimer = window.setTimeout(() => {
        layoutTimer = 0;
        layout(0);
      }, LONG_DOC_PAUSE_MS);
      return;
    }
    if (layoutFrame) return;
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = 0;
      layout(0);
    });
  }
  function layout(round: number): boolean {
    if (app.signal.aborted || !paper.isConnected) return false;
    css(paper, { zoom: String(zoom) });
    const moved = layOut(onScreen, () => {
      pageCount = onScreen.pageCount;
      headingPages = onScreen.headingPages;
    });
    // The spaces moved the lines below them: measure once more to be sure (it settles in one or two rounds).
    if (moved && round < 4) requestAnimationFrame(() => layout(round + 1));
    syncStatus();
    return moved;
  }
  /** Measures one sheet and works out its pages. True when its spaces moved, so it should be measured again. */
  function layOut(sheet: Sheet, measured?: () => void): boolean {
    const b = box();
    const v = sheet.view;
    css(sheet.dom, { 'padding-top': `${b.top}px`, 'padding-left': `${b.left}px`, 'padding-right': `${b.right}px`, 'padding-bottom': `${b.bottom}px`, width: `${b.w}px` });
    // Footnotes: numbered in order, and measured as they will stand at the foot of a page.
    const fns = [...sheet.dom.querySelectorAll<HTMLElement>('.wp-fn')];
    fns.forEach((el, i) => {
      el.textContent = String(i + 1);
    });
    const noteTexts: string[] = [];
    v.state.doc.descendants((n: any) => {
      if (n.type === nodes.footnote) noteTexts.push(n.attrs.text);
      return true;
    });
    const noteHeights = measureNotes(noteTexts, b, sheet.paper);
    const laid = measure(v, sheet.paper, b, noteHeights);
    sheet.pageCount = laid.pages.count;
    drawFurniture(sheet.furniture, sheet.paper, page, b, sheet.pageCount, { heights: noteHeights, on: laid.notesOn, text: i => noteTexts[i] ?? '' });
    refreshToc(sheet);
    measured?.();
    css(sheet.dom, { 'min-height': `${sheet.pageCount * b.h + (sheet.pageCount - 1) * 24}px` });
    const current = (pagesKey.getState(v.state).find() as any[]).map(d => ({ pos: d.from, height: d.spec.height ?? 0 }));
    const decorations = spacerDecorations(pm, v.state.doc, laid.spacers);
    if (!sameSpacers(laid.spacers, current) || !sameSpacers(laid.spacers, decorations.find().map((d: any) => ({ pos: d.from, height: d.spec.height ?? 0 })))) {
      v.dispatch(v.state.tr.setMeta(pagesKey, decorations).setMeta('addToHistory', false));
      return true;
    }
    return false;
  }
  /** Lays the pages out again and again until nothing moves (for printing straight after a change). */
  function settle(): void {
    for (let i = 0; i < 6 && layout(4); i++) {
      // Each round measures what the last one changed.
    }
  }

  // A hidden copy of the foot of a page, to measure each footnote's height there.
  const noteRuler = h('div', { class: 'wp-notes wp-notes-ruler', 'aria-hidden': 'true' });
  function measureNotes(texts: string[], b: ReturnType<typeof box>, onPaper: HTMLElement): number[] {
    if (!texts.length) return [];
    css(noteRuler, { width: `${b.w - b.left - b.right}px` });
    noteRuler.replaceChildren(...texts.map((t, i) => h('p', { class: 'wp-note' }, h('sup', {}, String(i + 1)), ` ${t}`)));
    onPaper.append(noteRuler);
    const k = frameOf(onPaper, b.w).k;
    const out = [...noteRuler.children].map(el => el.getBoundingClientRect().height / k);
    noteRuler.remove();
    return out;
  }

  function refreshToc(sheet: Sheet): void {
    const b = box();
    const f = frameOf(sheet.paper, b.w);
    const g = { pageH: b.h, top: b.top, body: b.body, gap: GAP };
    sheet.headingPages = [...sheet.dom.querySelectorAll<HTMLElement>('p.wp-h1, p.wp-h2, p.wp-h3')]
      .filter(el => !el.closest('table') && el.textContent?.trim())
      .map(el => pageAt(g, (el.getBoundingClientRect().top - f.top) / f.k) + 1);
    for (const el of sheet.dom.querySelectorAll<HTMLElement>('.wp-toc')) fillTocPages(el, sheet);
  }
  function fillToc(el: HTMLElement, node: any, sheet: Sheet | null): void {
    const heads = headingsOf(sheet ? sheet.json() : viewRef ? viewRef.state.doc.toJSON() : { type: 'doc' });
    const known = sheet?.headingPages ?? headingPages;
    const rows = heads.map((head, i) => {
      const row = h('div', { class: `wp-toc-row wp-toc-${head.level}` }, h('span', { class: 'wp-toc-text' }, head.text), h('span', { class: 'wp-toc-dots' }), h('span', { class: 'wp-toc-page' }, String(known[i] ?? '')));
      on(row, 'click', () => goToHeading(i), app.signal);
      return row;
    });
    el.replaceChildren(h('p', { class: 'wp-toc-title' }, node.attrs.title), ...(rows.length ? rows : [h('p', { class: 'wp-toc-empty' }, 'No headings yet: give some paragraphs the Heading 1, 2 or 3 style, and they are listed here with their pages.')]));
  }
  function fillTocPages(el: HTMLElement, sheet: Sheet): void {
    const heads = headingsOf(sheet.json());
    const rows = el.querySelectorAll('.wp-toc-row');
    if (rows.length !== heads.length || heads.some((head, i) => rows[i].querySelector('.wp-toc-text')?.textContent !== head.text)) {
      // The headings changed: the whole list again (the layout measures once more after).
      fillToc(el, { attrs: { title: el.querySelector('.wp-toc-title')?.textContent ?? 'Contents' } }, sheet);
      scheduleLayout();
      return;
    }
    rows.forEach((row, i) => {
      const pageEl = row.querySelector('.wp-toc-page');
      if (pageEl) pageEl.textContent = String(sheet.headingPages[i] ?? '');
    });
  }
  function goToHeading(i: number): void {
    let n = -1;
    let target = -1;
    view.state.doc.descendants((node: any, pos: number) => {
      if (target >= 0) return false;
      if (node.type === nodes.table) return false;
      if (node.type === nodes.paragraph && /^h[123]$/.test(node.attrs.style) && node.textContent.trim()) {
        n++;
        if (n === i) target = pos + 1;
      }
      return true;
    });
    if (target < 0) return;
    view.dispatch(view.state.tr.setSelection(pm.TextSelection.create(view.state.doc, target)).scrollIntoView());
    view.focus();
  }

  function showField(el: HTMLElement): void {
    const name = el.getAttribute('data-field') ?? '';
    const row = mergeList && previewAt >= 0 ? mergeList.rows[previewAt] : null;
    const value = row ? row[name] ?? Object.entries(row).find(([k]) => k.toLowerCase().replace(/[\s_.-]/g, '') === name.toLowerCase().replace(/[\s_.-]/g, ''))?.[1] : undefined;
    el.textContent = row ? value ?? '' : `«${name}»`;
    el.classList.toggle('wp-field-shown', !!row);
  }
  function refreshFields(): void {
    for (const el of dom.querySelectorAll<HTMLElement>('.wp-field')) showField(el);
    scheduleLayout();
  }

  // ---- Commands --------------------------------------------------------------------------------------------------------

  /** The paragraphs the selection touches, with their positions. */
  const selectedParagraphs = (st: any): Array<{ node: any; pos: number }> => {
    const out: Array<{ node: any; pos: number }> = [];
    const { from, to } = st.selection;
    st.doc.nodesBetween(from, to, (node: any, pos: number) => {
      if (node.type === nodes.paragraph) out.push({ node, pos });
      return true;
    });
    if (!out.length) {
      const $f = st.selection.$from;
      for (let d = $f.depth; d > 0; d--) if ($f.node(d).type === nodes.paragraph) out.push({ node: $f.node(d), pos: $f.before(d) });
    }
    return out;
  };
  const paraCmd = (patch: Record<string, unknown>) => (st: any, dispatch?: any): boolean => {
    const paras = selectedParagraphs(st);
    if (!paras.length) return false;
    if (dispatch) {
      const tr = st.tr;
      for (const p of paras) tr.setNodeMarkup(p.pos, undefined, { ...p.node.attrs, ...patch });
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
  const styleCmd = (style: StyleId) => paraCmd({ style, word: null });
  const exec = (cmd: (s: any, d?: any) => boolean) => {
    cmd(view.state, view.dispatch);
    view.focus();
  };

  /** What was typed as an address: a web address, "www." (made https), or an email address (made mailto:). */
  const addressOf = (typed: string): string | null => {
    const t = typed.trim();
    if (/^[^\s@/:]+@[^\s@]+\.[^\s@]+$/.test(t)) return linkHref(`mailto:${t}`);
    if (/^www\./i.test(t)) return linkHref(`https://${t}`);
    return linkHref(t);
  };
  /** The link around `pos` in its paragraph (the cursor inside it or just after it): its range and address. */
  const linkAround = (st: any, pos: number): { from: number; to: number; href: string } | null => {
    const $p = st.doc.resolve(pos);
    const parent = $p.parent;
    const start = $p.start();
    const kids: Array<{ from: number; to: number; href: string | null }> = [];
    parent.forEach((child: any, off: number) => {
      const href = child.marks.find((m: any) => m.type.name === 'link')?.attrs.href ?? null;
      kids.push({ from: start + off, to: start + off + child.nodeSize, href });
    });
    let i = kids.findIndex(k => k.href && pos >= k.from && pos < k.to);
    if (i < 0) i = kids.findIndex(k => k.href && pos === k.to);
    if (i < 0) return null;
    const href = kids[i].href!;
    let a = i, b = i;
    while (a > 0 && kids[a - 1].href === href) a--;
    while (b < kids.length - 1 && kids[b + 1].href === href) b++;
    return { from: kids[a].from, to: kids[b].to, href };
  };
  /** Ctrl+K: a link on the chosen words (or the link the cursor is in, to change); an empty address takes it away. */
  async function editLink(): Promise<void> {
    const st = view.state;
    const linkType = st.schema.marks.link;
    let { from, to } = st.selection;
    const around = linkAround(st, from);
    if (from === to && around) ({ from, to } = around);
    let current: string | null = around?.href ?? null;
    if (!current && from < to) st.doc.nodesBetween(from, to, (n: any) => {
      current ??= n.marks?.find((m: any) => m.type === linkType)?.attrs.href ?? null;
    });
    const typed = await shell.dialogs.prompt({
      title: current ? 'Change the link' : 'Link',
      label: 'A web address (starting https:// or www.) or an email address. Leave it empty to take the link away.',
      value: current ?? '',
      ok: current ? 'Change' : 'Link',
      check: v => (!v.trim() || addressOf(v) ? null : 'Type a web address starting https:// or www., or an email address.'),
    });
    if (typed === null) return view.focus();
    const href = typed.trim() ? addressOf(typed) : null;
    let tr = view.state.tr;
    if (!href) {
      if (from < to) tr = tr.removeMark(from, to, linkType);
    } else if (from === to) {
      // Nothing chosen: the address itself goes in, as its link.
      const words = typed.trim();
      tr = tr.insert(from, view.state.schema.text(words, [linkType.create({ href })])).removeStoredMark(linkType);
    } else tr = tr.removeMark(from, to, linkType).addMark(from, to, linkType.create({ href }));
    view.dispatch(tr.scrollIntoView());
    view.focus();
  }
  /** A numbered list's format: how it counts and what goes round the number (null: 1. a. i. by depth). Not in a
   *  numbered list yet: the paragraphs become one first. */
  const listFormatCmd = (kind: NumberKind | null, shape: NumberShape | null, outline = false) => (st: any, dispatch?: any): boolean => {
    const $f = st.selection.$from;
    for (let d = $f.depth; d > 0; d--) {
      const n = $f.node(d);
      if (n.type === nodes.ordered_list) {
        if (dispatch) dispatch(st.tr.setNodeMarkup($f.before(d), undefined, { ...n.attrs, kind, shape, outline }));
        return true;
      }
    }
    return pm.wrapInList(nodes.ordered_list, { order: 1, kind, shape, outline })(st, dispatch);
  };

  /** Lists: the same kind again takes the paragraphs out of the list; the other kind changes it. */
  const toggleList = (type: any) => (st: any, dispatch?: any): boolean => {
    const $f = st.selection.$from;
    for (let d = $f.depth; d > 0; d--) {
      const n = $f.node(d);
      if (n.type === nodes.bullet_list || n.type === nodes.ordered_list) {
        if (n.type === type) return pm.liftListItem(nodes.list_item)(st, dispatch);
        if (dispatch) dispatch(st.tr.setNodeMarkup($f.before(d), type, type === nodes.ordered_list ? { order: 1 } : null));
        return true;
      }
    }
    return pm.wrapInList(type, type === nodes.ordered_list ? { order: 1 } : null)(st, dispatch);
  };

  function insertPageBreak(st: any, dispatch?: any): boolean {
    if (pm.isInTable(st)) return false;
    if (dispatch) {
      const tr = st.tr;
      const $f = st.selection.$from;
      // At the top level (or in a list, after it): split the paragraph, then put the break between the halves.
      if ($f.parent.isTextblock && $f.depth === 1) {
        tr.split(tr.mapping.map(st.selection.from));
        const at = tr.mapping.map(st.selection.from);
        tr.insert(tr.doc.resolve(at).before(), nodes.page_break.create());
      } else {
        let d = $f.depth;
        while (d > 1) d--;
        const after = $f.after(d);
        tr.insert(after, [nodes.page_break.create(), nodes.paragraph.create()]);
        tr.setSelection(pm.TextSelection.create(tr.doc, after + 2));
      }
      dispatch(tr.scrollIntoView());
    }
    return true;
  }

  /** The marks at the cursor (or across the selection's start), to show on the toolbar. */
  const marksHere = (): any[] => {
    const st = view.state;
    return st.storedMarks ?? (st.selection.empty ? st.selection.$from.marks() : st.selection.$from.marksAcross?.(st.selection.$to) ?? st.selection.$from.marks()) ?? [];
  };
  const hasMark = (type: any): boolean => {
    const st = view.state;
    const { from, to, empty } = st.selection;
    if (empty) return !!type.isInSet(marksHere());
    return st.doc.rangeHasMark(from, to, type);
  };
  const markAttr = (type: any, attr: string): unknown => {
    const st = view.state;
    const { from, to, empty } = st.selection;
    if (empty) return type.isInSet(marksHere())?.attrs[attr];
    let found: unknown;
    st.doc.nodesBetween(from, to, (n: any) => {
      if (found === undefined && n.isText) found = type.isInSet(n.marks)?.attrs[attr];
      return found === undefined;
    });
    return found;
  };
  /** Sets a mark with these values on the selection (or for what is typed next); null takes it off. */
  const setMark = (type: any, attrs: Record<string, unknown> | null) => {
    const st = view.state;
    const { from, to, empty } = st.selection;
    const tr = st.tr;
    if (empty) {
      const rest = marksHere().filter((m: any) => m.type !== type);
      tr.setStoredMarks(attrs ? [...rest, type.create(attrs)] : rest);
    } else {
      tr.removeMark(from, to, type);
      if (attrs) tr.addMark(from, to, type.create(attrs));
    }
    view.dispatch(tr);
    view.focus();
  };
  /** The style's own size, or the size mark's, at the cursor. */
  const sizeHere = (): number => {
    const pt = markAttr(marks.size, 'pt');
    if (typeof pt === 'number') return pt;
    const p = selectedParagraphs(view.state)[0];
    return STYLES[(p?.node.attrs.style ?? 'normal') as StyleId].size;
  };
  function growFont(step: 1 | -1): void {
    const now = sizeHere();
    const next = step > 0 ? FONT_SIZES.find(s => s > now) ?? Math.min(400, now + 12) : [...FONT_SIZES].reverse().find(s => s < now) ?? Math.max(1, now - 1);
    setMark(marks.size, { pt: next });
  }
  function clearFormatting(): void {
    const st = view.state;
    const { from, to } = st.selection;
    const tr = st.tr;
    // The look goes; a link is not a look, so it stays (as in other word processors).
    for (const t of Object.values(marks)) if ((t as { name: string }).name !== 'link') tr.removeMark(from, to, t);
    tr.setStoredMarks([]);
    for (const p of selectedParagraphs(st)) tr.setNodeMarkup(p.pos, undefined, { style: p.node.attrs.style, align: null, before: null, after: null, line: null, indent: null, first: null });
    view.dispatch(tr);
    view.focus();
  }
  const indentBy = (step: 1 | -1) => {
    const st = view.state;
    if (step > 0 ? pm.sinkListItem(nodes.list_item)(st, view.dispatch) : pm.liftListItem(nodes.list_item)(st, view.dispatch)) {
      view.focus();
      return;
    }
    const paras = selectedParagraphs(st);
    const tr = st.tr;
    for (const p of paras) {
      const next = Math.max(0, Math.round(((p.node.attrs.indent ?? 0) + step * 36) * 10) / 10);
      tr.setNodeMarkup(p.pos, undefined, { ...p.node.attrs, indent: next || null });
    }
    view.dispatch(tr);
    view.focus();
  };

  // Tables.
  const tableHere = (): { node: any; pos: number } | null => {
    const $f = view.state.selection.$from;
    for (let d = $f.depth; d > 0; d--) if ($f.node(d).type === nodes.table) return { node: $f.node(d), pos: $f.before(d) };
    return null;
  };
  async function insertTable(): Promise<void> {
    const size = await tableDialog(shell);
    if (!size) {
      view.focus();
      return;
    }
    const w = Math.floor(bodyWidth() / size.cols);
    const row = () => nodes.table_row.create(null, Array.from({ length: size.cols }, () => nodes.table_cell.create({ colwidth: [w] }, nodes.paragraph.create())));
    const table = nodes.table.create({ borders: true }, Array.from({ length: size.rows }, row));
    const st = view.state;
    const tr = st.tr.replaceSelectionWith(table);
    // The cursor goes into the first cell; a paragraph after the table lets typing carry on below it.
    const after = tr.mapping.map(st.selection.from);
    const $after = tr.doc.resolve(Math.min(after, tr.doc.content.size));
    if (!$after.nodeAfter) tr.insert(tr.doc.content.size, nodes.paragraph.create());
    const start = tr.doc.resolve(Math.max(0, Math.min(tr.doc.content.size, st.selection.from)));
    tr.setSelection(pm.TextSelection.near(start));
    view.dispatch(tr.scrollIntoView());
    view.focus();
  }
  const tableCmd = (cmd: any) => () => exec(cmd);
  const setTableAttr = (patch: Record<string, unknown>) => {
    const t = tableHere();
    if (!t) return;
    view.dispatch(view.state.tr.setNodeMarkup(t.pos, undefined, { ...t.node.attrs, ...patch }));
    view.focus();
  };
  /** Every column the same width, the table as wide as the writing. */
  const evenColumns = () => {
    const t = tableHere();
    if (!t) return;
    const map = pm.TableMap.get(t.node);
    const w = Math.floor(bodyWidth() / map.width);
    const tr = view.state.tr;
    t.node.descendants((cell: any, pos: number) => {
      if (cell.type !== nodes.table_cell && cell.type !== nodes.table_header) return true;
      tr.setNodeMarkup(t.pos + 1 + pos, undefined, { ...cell.attrs, colwidth: Array(cell.attrs.colspan).fill(w) });
      return false;
    });
    view.dispatch(tr);
    view.focus();
  };

  // Pictures.
  const pictureHere = (): { node: any; pos: number } | null => {
    const sel = view.state.selection;
    return sel instanceof pm.NodeSelection && sel.node.type === nodes.image ? { node: sel.node, pos: sel.from } : null;
  };
  function insertPictureId(id: string, alt = ''): void {
    const pic = picture(id)!;
    const most = bodyWidth();
    const w = Math.min(pic.w, most);
    const node = nodes.image.create({ src: id, width: Math.round(w), height: Math.round((w * pic.h) / pic.w), alt });
    const tr = view.state.tr.replaceSelectionWith(node);
    view.dispatch(tr.scrollIntoView());
    view.focus();
  }
  /** The bytes of a picture, checked: a PNG, JPEG or GIF, not too big; other kinds become PNG through a canvas. */
  async function pictureBytes(bytes: Uint8Array, name: string): Promise<string | null> {
    if (bytes.length > MAX_PICTURE_BYTES) {
      await shell.dialogs.alert('That picture is too big', `“${name}” is ${formatSize(bytes.length)}. Pictures up to ${formatSize(MAX_PICTURE_BYTES)} can go in a document. Make it smaller in Photo Editor (Image > Scale) first.`);
      return null;
    }
    const tooBig = pictureTooBig(bytes);
    if (tooBig) {
      await shell.dialogs.alert('That picture cannot go in', tooBig);
      return null;
    }
    let id = addPicture(bytes);
    if (!id) {
      // WebP, BMP and the like: Word documents hold PNG, JPEG and GIF, so it goes in as a PNG.
      try {
        const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]));
        const canvas = h('canvas', { width: bitmap.width, height: bitmap.height });
        canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
        bitmap.close();
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
        if (blob) id = addPicture(new Uint8Array(await blob.arrayBuffer()));
      } catch {
        // Said below.
      }
    }
    if (!id) await shell.dialogs.alert('That is not a picture Write can use', `“${name}” could not be read as a picture. Pictures in PNG, JPEG, GIF, WebP or BMP can go in a document.`);
    return id;
  }
  async function insertPictureFiles(files: File[]): Promise<void> {
    for (const file of files.slice(0, 20)) {
      const id = await pictureBytes(new Uint8Array(await file.arrayBuffer()), file.name);
      if (id) insertPictureId(id);
    }
  }
  async function pictureFromDesktop(): Promise<void> {
    const chosen = await pickFile(shell, { title: 'Insert a picture', folder: '/Pictures', accept: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'], ok: 'Insert', types: PICTURE_CHOICES });
    if (!chosen) {
      view.focus();
      return;
    }
    try {
      const id = await pictureBytes(await shell.fs.readFile(chosen), baseName(chosen));
      if (id) insertPictureId(id);
    } catch (error) {
      await shell.report('Could not insert the picture', error);
    }
  }
  function pictureFromComputer(): void {
    const input = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp,image/bmp', multiple: true, class: 'visually-hidden', tabindex: -1, 'aria-hidden': 'true' });
    const done = new AbortController();
    on(input, 'change', () => {
      const files = [...(input.files ?? [])];
      done.abort();
      input.remove();
      void insertPictureFiles(files);
    }, done.signal);
    on(input, 'cancel', () => {
      done.abort();
      input.remove();
    }, done.signal);
    document.body.append(input);
    input.click();
  }
  async function pictureSize(): Promise<void> {
    const p = pictureHere();
    if (!p) return;
    const pic = picture(p.node.attrs.src);
    if (!pic) return;
    const w = p.node.attrs.width ?? Math.min(pic.w, bodyWidth());
    const got = await pictureSizeDialog(shell, page, { w, h: p.node.attrs.height ?? (w * pic.h) / pic.w }, { w: pic.w, h: pic.h }, bodyWidth());
    if (got) view.dispatch(view.state.tr.setNodeMarkup(p.pos, undefined, { ...p.node.attrs, width: got.w, height: got.h }));
    view.focus();
  }
  const pictureFit = (natural: boolean) => {
    const p = pictureHere();
    const pic = p && picture(p.node.attrs.src);
    if (!p || !pic) return;
    const w = natural ? Math.min(pic.w, bodyWidth()) : bodyWidth();
    view.dispatch(view.state.tr.setNodeMarkup(p.pos, undefined, { ...p.node.attrs, width: Math.round(w), height: Math.round((w * pic.h) / pic.w) }));
    view.focus();
  };
  async function pictureAlt(): Promise<void> {
    const p = pictureHere();
    if (!p) return;
    const alt = await shell.dialogs.prompt({ title: 'Describe the picture', label: 'For people who use a screen reader, and when the picture cannot be shown.', value: p.node.attrs.alt, ok: 'Save' });
    if (alt !== null) view.dispatch(view.state.tr.setNodeMarkup(p.pos, undefined, { ...p.node.attrs, alt: alt.slice(0, 300) }));
    view.focus();
  }

  // ---- Page setup --------------------------------------------------------------------------------------------------

  // A step in the document (not only a value beside it), so Ctrl+Z takes it back in its place among the typing.
  const setPage = (next: PageSetup) => {
    if (JSON.stringify(next) === JSON.stringify(page)) return;
    view.dispatch(view.state.tr.setDocAttribute('page', next));
  };

  // ---- Saving and opening ----------------------------------------------------------------------------------------------

  const baseLabel = () => label.replace(/\.(docx|txt|md|markdown|rtf|odt)$/i, '') || 'Document';
  const fileBytes = async (as: 'docx' | 'txt' | 'md'): Promise<Uint8Array> =>
    as === 'txt' ? new TextEncoder().encode(plainText(view.state.doc.toJSON()).replace(/\n/g, '\r\n'))
      : as === 'md' ? new TextEncoder().encode(writeMarkdown(view.state.doc.toJSON()))
        : writeDocx(view.state.doc.toJSON(), page, baseLabel(), source, { headingPages });
  /** Asks before a save to .txt or .md that leaves things out; false when the person says no. */
  const okToSaveAs = async (as: 'docx' | 'txt' | 'md', name: string): Promise<boolean> => {
    // The header and footer are part of the page setup, not the text: neither kind keeps them.
    const headerFooter = [page.header, page.footer].some(line => !!(line.l || line.c || line.r));
    if (as === 'txt' && (textLoses(view.state.doc.toJSON()) || headerFooter)) {
      return shell.dialogs.confirm({ title: 'Save as plain text?', text: `“${name}” is plain text, which keeps only the words: the formatting, tables, pictures, footnotes, merge fields, contents page, grey kept parts, header and footer are left out. Save as a Word document (.docx) instead to keep them.`, ok: 'Save the words only', cancel: 'Cancel' });
    }
    if (as === 'md') {
      const loses = markdownLoses(view.state.doc.toJSON());
      if (headerFooter) loses.push('the header and footer');
      if (loses.length) return shell.dialogs.confirm({ title: 'Save as Markdown?', text: `Markdown keeps headings, bold, italic, lists and tables. These are left out of “${name}”: ${loses.join('; ')}. Save as a Word document (.docx) to keep them.`, ok: 'Save as Markdown', cancel: 'Cancel' });
    }
    if (as === 'docx') {
      // A chart or text box pasted in from another Word file needs parts of that file: a new file holds its name only.
      const kinds = keptLeftOut(view.state.doc.toJSON(), source);
      if (kinds.length && !(await shell.dialogs.confirm({ title: 'Save without them?', text: `${kinds.slice(0, 3).join(', ')}${kinds.length > 3 ? ' and more' : ''} came from another Word file and cannot go into “${name}”: each is saved as its name in brackets. To keep them, copy them in from the original in Word.`, ok: 'Save anyway', cancel: 'Cancel' }))) return false;
      // A header or footer line changed here goes in place of the one shown: a date or other field in it goes too.
      const header = headerChangeLoses(source, page);
      if (header.length) return shell.dialogs.confirm({ title: 'Save the changed header?', text: `Write could not show ${header.join(' and ')}. Saving your change to it takes ${header.length > 1 ? 'them' : 'it'} out of “${name}”. The rest of the header and footer stays as it was.`, ok: 'Save anyway', cancel: 'Cancel' });
    }
    return true;
  };
  // The page setup is compared on its own (the document's page attribute is only its undo record).
  const isDirty = () => !view.state.doc.content.eq(savedDoc.content) || JSON.stringify(page) !== savedPage;
  // The window's title and its unsaved mark are told only when they change: each telling redraws the taskbar, which
  // at every key was a good part of a key's time in a long document.
  let shownDirty: boolean | null = null;
  let shownLabel: string | null = null;
  function refresh(): void {
    const dirty = isDirty();
    if (dirty !== shownDirty) app.setDirty(dirty);
    if (label !== shownLabel) app.setTitle(label);
    shownDirty = dirty;
    shownLabel = label;
    if (!dirty) recovery.drop();
  }

  /** The kind the save on its way writes: the document's own for Save, the one chosen for Save as. */
  let writeAs: 'docx' | 'txt' | 'md' = 'docx';
  // The document's file, and one Save at a time (shell/docwindow.ts): an older, slower Save must not finish after (and
  // overwrite) a newer one, and a Save as waits for a Save on its way.
  const file = createDocWindow<{ bytes: Uint8Array; doc: typeof savedDoc; page: string; as: 'docx' | 'txt' | 'md' }>(shell, {
    prepare: async asNew => {
      if (asNew) return true;
      writeAs = kind;
      if (lost.length) {
        const listed = `${lost.slice(0, 3).join('; ')}${lost.length > 3 ? '; and more' : ''}`;
        const answer = await shell.dialogs.ask<'copy' | 'over' | null>({
          title: `Save over “${label}”?`,
          text: kind !== 'docx'
            ? `When it was opened, Write showed some parts of this ${kind === 'md' ? 'Markdown' : 'text'} file differently (${listed}). Saving over the file writes them as Write shows them.`
            : `When it was opened, Write could not show some parts of this Word file (${listed}). Saving over the file takes them out of it for good.`,
          buttons: [{ label: 'Save a copy', value: 'copy', primary: true }, { label: 'Save over it', value: 'over', danger: true }, { label: 'Cancel', value: null }],
          cancel: null,
        });
        if (answer === null) return false;
        if (answer === 'copy') return 'saveAs';
      }
      return okToSaveAs(kind, label);
    },
    // The document and page are taken with the bytes: a change made while the save is on its way stays unsaved.
    snapshot: async () => {
      const as = writeAs;
      const doc = view.state.doc;
      const pageNow = JSON.stringify(page);
      return { as, doc, page: pageNow, bytes: await fileBytes(as) };
    },
    saved: (snap, entry) => {
      label = entry.name;
      kind = snap.as;
      folderHint = null;
      savedDoc = snap.doc;
      savedPage = snap.page;
      lost = [];
      refresh();
    },
    moved: p => {
      path = p;
      if (p) app.setPath?.(p);
    },
    pickTarget: async () => {
      const folder = path ? parentPath(path) : folderHint ?? '/Documents';
      let taken: string[] = [];
      try {
        taken = (await shell.fs.list(folder, true)).map(e => e.name);
      } catch {
        // Saving will say the folder is gone.
      }
      // The kind the document has now comes first in the list, so the window starts on it.
      const types = SAVE_TYPES.filter(t => t.ext[0] === kind).concat(SAVE_TYPES.filter(t => t.ext[0] !== kind));
      const chosen = await pickSave(shell, { title: 'Save as', folder, name: uniqueName(`${baseLabel()}.${kind}`, taken), ok: 'Save', types });
      if (!chosen) {
        view.focus();
        return null;
      }
      // The window gives the path the chosen type's ending, and the ending chooses the kind.
      let target = chosen.path;
      const as: 'docx' | 'txt' | 'md' = /\.txt$/i.test(target) ? 'txt' : /\.(md|markdown)$/i.test(target) ? 'md' : 'docx';
      // Only if an ending of a kind Write cannot write (.rtf, .odt, .doc...) still comes back: it is swapped for .docx,
      // and that is asked first, never a silent "notes.rtf.docx".
      const other = /\.(rtf|odt|doc|docm|dot|dotx|wps|wpd|pages|pdf|html?|xml)$/i.exec(target);
      if (other) {
        target = target.slice(0, -other[0].length) + '.docx';
        const ok = await shell.dialogs.confirm({
          title: 'Save as a Word document?',
          text: `Write cannot save ${other[0].toLowerCase()} files. It saves Word documents (.docx), plain text (.txt) and Markdown (.md). Save it as “${baseName(target)}” instead?`,
          ok: `Save as “${baseName(target)}”`,
          cancel: 'Cancel',
        });
        if (!ok) {
          view.focus();
          return null;
        }
      } else if (as === 'docx' && !/\.docx$/i.test(target)) target += '.docx';
      if (!(await okToSaveAs(as, baseName(target)))) return null;
      let replace = chosen.replace;
      let id = chosen.id;
      if (target !== chosen.path) {
        const existing = await shell.fs.stat(target).catch(() => null);
        if (existing && !(await shell.dialogs.confirm({ title: 'Replace it?', text: `“${baseName(target)}” already exists. Replace it with this one?`, ok: 'Replace', danger: true, cancel: 'Cancel' }))) return null;
        replace = !!existing;
        id = existing?.id;
      }
      writeAs = as;
      return { path: target, replace, id };
    },
  });
  if (path) file.open(path, loadedId);
  // Nothing changed since the file was opened or last saved: Save sends nothing, as in Word (twenty Ctrl+S on an
  // unchanged document were twenty saves). A file with parts Write could not show still goes through Save, which asks.
  const save = (): Promise<boolean> => {
    if (file.path && !isDirty() && !lost.length) {
      shell.toast(`No changes to save in “${label}”.`);
      return Promise.resolve(true);
    }
    return file.save();
  };
  const saveAs = (): Promise<boolean> => file.saveAs();
  app.onSave?.(save);


  async function openFromDesktop(): Promise<void> {
    const chosen = await pickFile(shell, { title: 'Open a document', folder: path ? parentPath(path) : '/Documents', accept: ['docx', 'rtf', 'odt', 'md', 'markdown', 'txt'], ok: 'Open', types: OPEN_TYPES });
    if (chosen) await shell.openApp('write', chosen);
  }

  /** A Word file from this computer: copied into Documents (so it can be saved), then opened in a window of its own. */
  function openFromComputer(): void {
    const input = h('input', { type: 'file', accept: '.docx,.rtf,.odt,.md,.markdown,.txt,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/rtf,application/vnd.oasis.opendocument.text,text/markdown,text/plain', class: 'visually-hidden', tabindex: -1, 'aria-hidden': 'true' });
    const done = new AbortController();
    on(input, 'change', async () => {
      const file = input.files?.[0];
      done.abort();
      input.remove();
      if (!file) return;
      if (file.size > MAX_FILE_BYTES) {
        await shell.dialogs.alert('That file is too big', `Documents up to ${formatSize(MAX_FILE_BYTES)} can be opened.`);
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      // Read first: a file Write cannot open (an older .doc, a damaged one) is said so and not copied into Documents.
      try {
        await readDocumentFile(bytes, file.name);
      } catch (error) {
        const why = knownProblem(error);
        if (why === null) await shell.report('Could not open that file', error);
        else await shell.dialogs.alert('Write cannot open that file', `${why} Nothing was copied into Documents.`);
        return;
      }
      try {
        let taken: string[] = [];
        try {
          taken = (await shell.fs.list('/Documents', true)).map(e => e.name);
        } catch {
          // Writing says so if Documents is not there.
        }
        const entry = await shell.fs.writeFile(joinPath('/Documents', uniqueName(file.name, taken)), bytes, { mustBeNew: true });
        shell.toast(`Copied “${file.name}” into Documents as “${entry.name}” and opened it.`);
        await shell.openApp('write', joinPath('/Documents', entry.name));
      } catch (error) {
        await shell.report('Could not open that file', error);
      }
    }, done.signal);
    on(input, 'cancel', () => {
      done.abort();
      input.remove();
    }, done.signal);
    document.body.append(input);
    input.click();
  }

  async function download(): Promise<void> {
    try {
      shell.transfers.save(`${baseLabel()}.docx`, await fileBytes('docx'));
    } catch (error) {
      await shell.report('Could not make the Word file', error);
    }
  }

  const takeSnapshot = () => snapshot(dom, paper, page, box(), pageCount, [...furniture.querySelectorAll<HTMLElement>('.wp-notes')]);
  const print = () => {
    settle();
    void printPreview(shell, takeSnapshot, page, baseLabel(), `${baseLabel()}.pdf`, docFolder()).then(() => view.focus());
  };
  /** The folder Save as and Save PDF as start in: the document's own, else where it came from, else Documents. */
  const docFolder = (): string => (path ? parentPath(path) : folderHint ?? '/Documents');
  /** File > Save PDF as...: the pages as they are on screen, saved where the person chooses. */
  /**
   * The PDF's letters are Helvetica, Times and Courier, which show anything outside Western European alphabets as "?":
   * says which before the PDF is made (Print and PDF says it in its window; these paths had no window to say it in).
   */
  const pdfLettersOk = async (snap: ReturnType<typeof takeSnapshot>): Promise<boolean> => {
    const missing = pdfCannotShow(snap.pages.flat().map(it => (it.k === 'text' ? it.text : '')).join(''));
    if (!missing.length) return true;
    return shell.dialogs.confirm({
      title: 'Some letters will show as "?"',
      text: `The PDF uses Helvetica, Times or Courier, which do not have these letters, so they show as "?" in it: ${missing.slice(0, 12).join(' ')}${missing.length > 12 ? ' and more' : ''}. Print keeps them.`,
      ok: 'Make the PDF anyway',
      cancel: 'Cancel',
    });
  };
  const savePdf = async (): Promise<void> => {
    settle();
    try {
      const snap = takeSnapshot();
      if (!(await pdfLettersOk(snap))) return;
      await savePdfAs(shell, { folder: docFolder(), name: `${baseLabel()}.pdf` }, () => pdfOf(snap, baseLabel()));
    } catch (error) {
      await shell.report('Could not make the PDF', error);
    }
    view.focus();
  };

  // ---- Footnotes, word count, spelling ---------------------------------------------------------------------------------

  async function insertFootnote(): Promise<void> {
    const text = await shell.dialogs.prompt({ title: 'Footnote', label: 'Its words, shown at the foot of the page', ok: 'Insert' });
    if (text && text.trim()) view.dispatch(view.state.tr.replaceSelectionWith(nodes.footnote.create({ text: text.trim().slice(0, 4000), id: 0 })).scrollIntoView());
    view.focus();
  }
  async function editFootnote(pos: number | undefined): Promise<void> {
    if (pos === undefined) return;
    const node = view.state.doc.nodeAt(pos);
    if (!node || node.type !== nodes.footnote) return;
    const text = await shell.dialogs.prompt({ title: 'Footnote', label: 'Its words (empty takes the footnote out)', value: node.attrs.text, ok: 'Save' });
    if (text === null) {
      view.focus();
      return;
    }
    const now = view.state.doc.nodeAt(pos);
    if (now && now.type === nodes.footnote) {
      view.dispatch(text.trim() ? view.state.tr.setNodeMarkup(pos, undefined, { ...now.attrs, text: text.trim().slice(0, 4000) }) : view.state.tr.delete(pos, pos + 1));
    }
    view.focus();
  }
  function insertToc(): void {
    const $f = view.state.selection.$from;
    const at = $f.depth ? $f.before(1) : 0;
    view.dispatch(view.state.tr.insert(at, nodes.toc.create({ title: 'Contents' })).scrollIntoView());
    view.focus();
  }
  async function wordCount(): Promise<void> {
    const d = view.state.doc;
    const text = d.textBetween(0, d.content.size, '\n', ' ');
    let paras = 0;
    d.descendants((n: any) => {
      if (n.type === nodes.paragraph && n.textContent.trim()) paras++;
      return true;
    });
    const rows: Array<[string, string]> = [
      ['Pages', pageCount.toLocaleString()], ['Words', countWords(text).toLocaleString()],
      ['Characters (no spaces)', text.replace(/\s/g, '').length.toLocaleString()], ['Characters (with spaces)', text.replace(/\n/g, '').length.toLocaleString()],
      ['Paragraphs', paras.toLocaleString()],
    ];
    await shell.dialogs.ask<true>({ title: 'Word count', body: h('table', { class: 'wp-count' }, ...rows.map(([k, v]) => h('tr', {}, h('th', {}, k), h('td', {}, v)))), buttons: [{ label: 'OK', value: true, primary: true }], cancel: true });
    view.focus();
  }
  async function setSpell(onNow: boolean): Promise<void> {
    spell = onNow;
    dom.spellcheck = spell;
    view.updateState(view.state);
    syncToolbar();
    try {
      await settingsKept.keep({ spell });
      shell.toast(spell ? 'Spelling is checked as you type (words the browser does not know are underlined).' : 'Spelling is not checked.');
    } catch (error) {
      await shell.report('This window does that now, but the choice could not be kept for next time', error);
    }
    view.focus();
  }

  // ---- Mail merge ---------------------------------------------------------------------------------------------------

  /** Letters from a list: the people in Contacts. */
  async function listFromContacts(): Promise<void> {
    // Contacts keeps everyone in this one file (the Contacts app's own), read as Contacts reads it (UTF-8 or UTF-16).
    const path = '/Documents/Contacts.vcf';
    let text: string;
    try {
      const entry = await shell.fs.stat(path);
      if (!entry) {
        await shell.dialogs.alert('No contacts yet', 'Contacts keeps its people in Documents/Contacts.vcf, and there is no such file yet. Add people in Contacts first, or choose a spreadsheet.');
        return;
      }
      if (entry.kind !== 'file') throw new Error('Documents/Contacts.vcf is a folder, not a file.');
      if (entry.size > MAX_RECORD_FILE) throw new Error(`Documents/Contacts.vcf is ${formatSize(entry.size)}; letters take a contacts file of up to ${formatSize(MAX_RECORD_FILE)}.`);
      text = decodeRecordText(await shell.fs.readFile(path));
    } catch (error) {
      await shell.dialogs.alert('Contacts could not be read', `Write could not read Documents/Contacts.vcf: ${error instanceof Error ? error.message : String(error)} Nothing was changed.`);
      return;
    }
    useList(contactsList(text));
  }
  /** Letters from a list: a spreadsheet (.xlsx, .sheet, .csv), its first row naming the columns. */
  async function listFromSheet(): Promise<void> {
    const chosen = await pickFile(shell, { title: 'Choose a list (a spreadsheet)', folder: '/Documents', accept: ['xlsx', 'sheet', 'csv', 'tsv'], ok: 'Use it', types: LIST_TYPES });
    if (!chosen) {
      view.focus();
      return;
    }
    try {
      const { Workbook, parseDelimited } = await import('./sheet/workbook.ts');
      const wb = new Workbook();
      const bytes = await shell.fs.readFile(chosen);
      // A CSV or TSV is read as text: going through a spreadsheet would make 02134 into 2134, 1,234.50 into 1234.5, a
      // date into another form, and work out a value that starts with "=".
      let list: MergeList;
      if (/\.(csv|tsv)$/i.test(chosen)) {
        list = rowsList(parseDelimited(decodeText(bytes).text, /\.tsv$/i.test(chosen) ? '\t' : undefined), baseName(chosen));
      } else {
        if (/\.xlsx$/i.test(chosen)) {
          const { openXlsx } = await import('./sheet/xlsx.ts');
          await openXlsx(wb, bytes);
        } else wb.load(JSON.parse(new TextDecoder('utf-8').decode(bytes)));
        list = tableList(wb.exportText(0, wb.usedRange(0), '\t'), baseName(chosen));
      }
      if (!list.rows.length) {
        await shell.dialogs.alert('That list is empty', `“${baseName(chosen)}” has no rows under its first row (the first row names the columns).`);
        return;
      }
      useList(list);
    } catch (error) {
      await shell.report('Could not read that list', error);
    }
  }
  function useList(list: MergeList): void {
    mergeList = list;
    previewAt = -1;
    listLabel.textContent = `${list.from}: ${list.rows.length.toLocaleString()} ${list.rows.length === 1 ? 'row' : 'rows'}`;
    refreshFields();
    shell.toast(`${list.from}: ${list.rows.length.toLocaleString()} ${list.rows.length === 1 ? 'row' : 'rows'}. Insert fields where their values go, then make the letters.`);
    view.focus();
  }
  function insertField(name: string): void {
    view.dispatch(view.state.tr.replaceSelectionWith(nodes.field.create({ name })).scrollIntoView());
    view.focus();
  }
  async function otherField(): Promise<void> {
    const name = await shell.dialogs.prompt({ title: 'Insert a field', label: 'The column’s name, as in the first row of the list', ok: 'Insert' });
    if (name && name.trim()) insertField(name.trim().slice(0, 40));
    else view.focus();
  }
  function preview(step: number): void {
    if (!mergeList?.rows.length) {
      void shell.dialogs.alert('Choose a list first', 'Mailings > From Contacts, or From a spreadsheet: the preview shows each row’s values in the fields.');
      return;
    }
    previewAt = step === 0 ? (previewAt >= 0 ? -1 : 0) : Math.max(0, Math.min(mergeList.rows.length - 1, (previewAt < 0 ? 0 : previewAt) + step));
    previewLabel.textContent = previewAt >= 0 ? `Row ${previewAt + 1} of ${mergeList.rows.length}` : 'Field names';
    refreshFields();
    view.focus();
  }
  /** What a PDF of these letters shows, read from a sheet made for them and gone again straight after. */
  function lettersSnapshot(merged: NodeJSON) {
    const mountOff = h('div', { class: 'wp-doc-host' });
    const furnitureOff = h('div', { class: 'wp-furniture' });
    const paperOff = h('div', { class: 'wp-paper' }, mountOff, furnitureOff);
    const hold = h('div', { class: 'wp-out-of-sight', 'aria-hidden': 'true', inert: true }, paperOff);
    css(paperOff, { width: `${box().w}px` });
    app.root.append(hold);
    const sheet: Sheet = { view: null, dom: mountOff, paper: paperOff, furniture: furnitureOff, pageCount: 1, headingPages: [], json: () => merged };
    const off = new pm.EditorView(mountOff, {
      state: pm.EditorState.create({ doc: schema.nodeFromJSON(merged), plugins: view.state.plugins }),
      editable: () => false,
      attributes: () => ({ class: 'wp-doc', spellcheck: 'false' }),
      nodeViews: { ...nodeViews, toc: (node: any) => new TocView(node, sheet) },
    });
    try {
      sheet.view = off;
      sheet.dom = off.dom;
      for (let i = 0; i < 6 && layOut(sheet); i++) {
        // Each round measures what the last one changed.
      }
      return snapshot(sheet.dom, paperOff, page, box(), sheet.pageCount, [...furnitureOff.querySelectorAll<HTMLElement>('.wp-notes')]);
    } finally {
      off.destroy();
      hold.remove();
    }
  }
  /** The letters: one per row, each on a new page; into a new document or one PDF, each saved where the person chooses. */
  async function makeLetters(asPdf: boolean): Promise<void> {
    if (!mergeList?.rows.length) {
      await shell.dialogs.alert('Choose a list first', 'Mailings > From Contacts, or From a spreadsheet. Each row of the list makes one letter.');
      return;
    }
    const json = view.state.doc.toJSON();
    if (!fieldsIn(json).length && !(await shell.dialogs.confirm({ title: 'No fields in this letter', text: `Every one of the ${mergeList.rows.length} letters would be the same. Insert fields (Mailings > Insert field) where each person's details go.`, ok: 'Make them anyway', cancel: 'Cancel' }))) return;
    const merged = mergeAll(json, mergeList.rows);
    const name = `${baseLabel()} - letters`;
    try {
      if (!asPdf) {
        // Asked where, as the PDF is (it was written into Documents unasked, a new file each time the letters were made).
        const folder = docFolder();
        let taken: string[] = [];
        try {
          taken = (await shell.fs.list(folder, true)).map(e => e.name);
        } catch {
          // The window starts somewhere else if the folder is gone.
        }
        const chosen = await pickSave(shell, { title: `Save ${mergeList.rows.length} letters as a Word document`, folder, name: uniqueName(`${name}.docx`, taken), ok: 'Save', types: SAVE_TYPES.slice(0, 1) });
        if (!chosen) {
          view.focus();
          return;
        }
        const target = /\.docx$/i.test(chosen.path) ? chosen.path : `${chosen.path}.docx`;
        // A new file does not have the parts a kept text box or chart points at: those go in as their name in brackets.
        const leftOut: string[] = [];
        const bytes = await writeDocx(merged, page, name, undefined, { leftOut });
        const entry = await writeChosen(shell, { ...chosen, path: target, replace: target === chosen.path && chosen.replace }, bytes);
        if (!entry) return;
        const kinds = [...new Set(leftOut)];
        const note = kinds.length
          ? ` ${kinds.slice(0, 3).join(', ')}${kinds.length > 3 ? ' and more' : ''} could not go into a new file (they use parts of the original Word file), so each shows as its name in brackets. To have them, copy them in from the original in Word.`
          : '';
        const where = parentPath(target);
        shell.toast(`Made ${mergeList.rows.length} letters in “${entry.name}” (${where === '/' ? 'the top folder' : where}).${note}`);
        await shell.openApp('write', joinPath(where, entry.name));
        return;
      }
      // The PDF: the letters are laid out on a sheet of their own, out of sight, and read from there. The letter on screen
      // stays as it is, so typing while the PDF is made goes into it.
      const lettersSnap = lettersSnapshot(merged);
      if (!(await pdfLettersOk(lettersSnap))) return;
      const bytes = await pdfOf(lettersSnap, name);
      await savePdfAs(shell, { title: `Save ${mergeList.rows.length} letters as a PDF`, folder: docFolder(), name: `${name}.pdf` }, () => bytes);
    } catch (error) {
      await shell.report('Could not make the letters', error);
    }
  }

  // ---- Find and replace --------------------------------------------------------------------------------------------------

  const findInput = h('input', { type: 'text', class: 'field wp-find-input', 'aria-label': 'Find', placeholder: 'Find', spellcheck: false, autocomplete: 'off' });
  const replaceInput = h('input', { type: 'text', class: 'field wp-find-input', 'aria-label': 'Replace with', placeholder: 'Replace with', spellcheck: false, autocomplete: 'off' });
  const caseBox = h('input', { type: 'checkbox' });
  const wordBox = h('input', { type: 'checkbox' });
  const findCount = h('span', { class: 'wp-find-count', role: 'status', 'aria-live': 'polite' });
  const findButton = (text: string, title: string, run: () => void): HTMLButtonElement => {
    const b = h('button', { type: 'button', class: 'btn', title }, text);
    on(b, 'click', run, app.signal);
    return b;
  };
  const replaceRow = h('div', { class: 'wp-find-row' }, replaceInput,
    findButton('Replace', 'Replace this one, then go to the next', () => replaceOne()),
    findButton('Replace all', 'Replace every one', () => replaceEvery()));
  const findPanel = h('div', { class: 'wp-find-panel', role: 'search', hidden: true },
    h('div', { class: 'wp-find-row' }, findInput,
      findButton('▲', 'Previous (Shift+Enter)', () => go(-1)), findButton('▼', 'Next (Enter)', () => go(1)), findCount,
      h('label', { class: 'chart-check' }, caseBox, ' Match case'), h('label', { class: 'chart-check' }, wordBox, ' Whole words'),
      findButton('×', 'Close (Esc)', () => closeFind())),
    replaceRow);
  const findState = (): { query: string; opts: FindOptions; hits: Hit[]; current: number } => finder.key.getState(view.state);
  const showCount = () => {
    const s = findState();
    findCount.textContent = !s.query ? '' : s.hits.length ? `${s.current + 1} of ${s.hits.length.toLocaleString()}` : 'Not found';
  };
  /** Searches again (each change to the words or the ticks), starting from the cursor. */
  function runFind(): void {
    const opts = { matchCase: caseBox.checked, wholeWord: wordBox.checked };
    const query = findInput.value;
    const hits = findAll(view.state.doc, query, opts);
    const from = view.state.selection.from;
    const current = hits.length ? Math.max(0, hits.findIndex(x => x.from >= from)) : -1;
    view.dispatch(view.state.tr.setMeta(finder.key, { query, opts, hits, current }).setMeta('addToHistory', false));
    landed = false;
    showCount();
  }
  /** False until the first Next after a new search: that one goes to the place already marked, not the one after it. */
  let landed = false;
  /** The next (1) or previous (-1) place, chosen in the text and scrolled to. */
  function go(step: number): void {
    const s = findState();
    if (!s.hits.length) {
      showCount();
      return;
    }
    const current = s.current < 0 ? 0 : !landed ? s.current : (s.current + step + s.hits.length) % s.hits.length;
    landed = true;
    const hit = s.hits[current];
    view.dispatch(view.state.tr.setMeta(finder.key, { ...s, current }).setSelection(pm.TextSelection.create(view.state.doc, hit.from, hit.to)).scrollIntoView());
    showCount();
  }
  function replaceOne(): void {
    const s = findState();
    if (!s.hits.length) return;
    const hit = s.hits[Math.max(0, s.current)];
    const sel = view.state.selection;
    // The first press goes to the place; the next replaces it (as in Word).
    if (sel.from !== hit.from || sel.to !== hit.to) {
      go(s.current < 0 ? 1 : 0);
      return;
    }
    view.dispatch(replaceAll(view.state, [hit], replaceInput.value));
    const after = findState();
    const next = after.hits.findIndex(x => x.from >= hit.from + replaceInput.value.length);
    view.dispatch(view.state.tr.setMeta(finder.key, { ...after, current: next >= 0 ? next - 1 : after.hits.length - 1 }));
    go(1);
  }
  function replaceEvery(): void {
    const s = findState();
    if (!s.hits.length) return;
    // Every place, not only the ones marked (marking stops at MOST_HITS): the count said is the count replaced.
    const every = findAll(view.state.doc, s.query, s.opts, Number.MAX_SAFE_INTEGER);
    const n = every.length;
    view.dispatch(replaceAll(view.state, every, replaceInput.value));
    showCount();
    shell.toast(`Replaced ${n.toLocaleString()} ${n === 1 ? 'place' : 'places'}.`);
  }
  function openFind(replace: boolean): void {
    findPanel.hidden = false;
    replaceRow.hidden = !replace;
    const { from, to } = view.state.selection;
    const picked = view.state.doc.textBetween(from, to, ' ');
    if (picked && picked.length < 100 && !picked.includes('\n')) findInput.value = picked;
    findInput.focus();
    findInput.select();
    runFind();
  }
  function closeFind(): void {
    findPanel.hidden = true;
    view.dispatch(view.state.tr.setMeta(finder.key, { query: '', opts: { matchCase: false, wholeWord: false }, hits: [], current: -1 }).setMeta('addToHistory', false));
    view.focus();
  }
  on(findInput, 'input', runFind, app.signal);
  on(caseBox, 'change', runFind, app.signal);
  on(wordBox, 'change', runFind, app.signal);
  on(findPanel, 'keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter' && e.target === findInput) {
      e.preventDefault();
      go(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Enter' && e.target === replaceInput) {
      e.preventDefault();
      replaceOne();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeFind();
    }
  }, app.signal);

  // ---- The ribbon --------------------------------------------------------------------------------------------------------

  const btn = (face: string | Node, title: string, run: () => void, cls = ''): HTMLButtonElement => {
    const b = h('button', { type: 'button', class: `rb ${cls}`.trim(), title, 'aria-label': title }, face);
    // The editor keeps its selection while a button is pressed.
    on(b, 'mousedown', (e: MouseEvent) => e.preventDefault(), app.signal);
    on(b, 'click', () => {
      syncCursor(view);
      run();
    }, app.signal);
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
      shell.menus.show(items(), r.left, r.bottom, { returnFocus: b, anchor: b, onClose: () => view.focus() });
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
    on(b, 'mousedown', (e: MouseEvent) => e.preventDefault(), app.signal);
    on(b, 'click', () => {
      if (palette) {
        closePalette();
        return;
      }
      const boxEl = h('div', { class: 'palette', role: 'menu', 'aria-label': title });
      const none = h('button', { type: 'button', class: 'palette-none', role: 'menuitem' }, noneLabel);
      on(none, 'mousedown', (e: MouseEvent) => e.preventDefault(), app.signal);
      on(none, 'click', () => {
        closePalette();
        pick(null);
      }, app.signal);
      const grid = h('div', { class: 'palette-grid' });
      for (const [name, hex] of colours) {
        const sw = h('button', { type: 'button', class: 'palette-sw', role: 'menuitem', title: name, 'aria-label': name });
        css(sw, { background: hex });
        on(sw, 'mousedown', (e: MouseEvent) => e.preventDefault(), app.signal);
        on(sw, 'click', () => {
          closePalette();
          css(b.querySelector<HTMLElement>('.rb-swatch')!, { background: hex });
          b.dataset.colour = hex;
          pick(hex);
        }, app.signal);
        grid.append(sw);
      }
      boxEl.append(none, grid);
      app.root.append(boxEl);
      const r = b.getBoundingClientRect();
      const host = app.root.getBoundingClientRect();
      css(boxEl, { left: Math.max(0, Math.min(r.left - host.left, host.width - 190)), top: r.bottom - host.top });
      palette = boxEl;
      (grid.firstElementChild as HTMLElement | null)?.focus();
    }, app.signal);
    b.dataset.colour = swatch;
    return b;
  };

  /**
   * Cut or Copy from a button or the menu: the browser's own cut or copy, which runs the editor's clipboard path as
   * Ctrl+X and Ctrl+C do. A browser that does not allow it from a click is said, with the keys that still work.
   */
  const cutOrCopy = (what: 'cut' | 'copy') => {
    view.focus();
    if (!document.execCommand(what)) shell.toast(`The browser did not allow ${what === 'cut' ? 'Cut' : 'Copy'} from here. Use ${what === 'cut' ? 'Ctrl+X' : 'Ctrl+C'} instead.`);
  };

  // Home.
  const undoBtn = btn('↶', 'Undo (Ctrl+Z)', () => exec(pm.undo));
  const redoBtn = btn('↷', 'Redo (Ctrl+Y)', () => exec(pm.redo));
  const cutBtn = btn('✂', 'Cut (Ctrl+X)', () => cutOrCopy('cut'));
  const copyBtn = btn('⧉', 'Copy (Ctrl+C). Paste with Ctrl+V.', () => cutOrCopy('copy'));
  const faceBox = h('select', { class: 'rb-select font-face', 'aria-label': 'Font', title: 'Font (typeface)' },
    h('option', { value: '' }, 'Style’s own'), ...['Calibri Light', ...FONT_FACES.map(f => f.name)].map(n => h('option', { value: n }, n)), h('option', { value: '?', hidden: true }));
  on(faceBox, 'change', () => {
    const face = faceBox.value && faceBox.value !== '?' ? faceBox.value : null;
    setMark(marks.font, face ? { face } : null);
  }, app.signal);
  const sizeList = h('datalist', { id: `wp-sizes-${app.id}` }, ...FONT_SIZES.map(s => h('option', { value: String(s) })));
  const sizeBox = h('input', { type: 'text', class: 'rb-size', 'aria-label': 'Font size', title: 'Font size (points)', list: `wp-sizes-${app.id}`, inputmode: 'decimal', autocomplete: 'off' });
  const applySize = () => {
    if (sizeBox.value.trim() === String(sizeHere())) return;
    const v = Number(sizeBox.value.trim().replace(',', '.'));
    if (sizeBox.value.trim() !== '' && Number.isFinite(v) && v >= 1 && v <= 400) return setMark(marks.size, { pt: Math.round(v * 2) / 2 });
    // A size Write cannot use is explained (as the spreadsheet does), and the box shows the real size again.
    sizeBox.value = String(sizeHere());
    void shell.dialogs.alert('That is not a font size', 'Type a size from 1 to 400 points. 11 or 12 suits most text.');
  };
  on(sizeBox, 'change', applySize, app.signal);
  on(sizeBox, 'keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      applySize();
    } else if (e.key === 'Escape') {
      syncToolbar();
      view.focus();
    }
  }, app.signal);
  const growBtn = btn('A▲', 'Bigger text (Ctrl+])', () => growFont(1), 'grow');
  const shrinkBtn = btn('A▼', 'Smaller text (Ctrl+[)', () => growFont(-1), 'shrink');
  const boldBtn = btn('B', 'Bold (Ctrl+B)', () => exec(pm.toggleMark(marks.strong)), 'bold');
  const italicBtn = btn('I', 'Italic (Ctrl+I)', () => exec(pm.toggleMark(marks.em)), 'italic');
  const underBtn = btn('U', 'Underline (Ctrl+U)', () => exec(pm.toggleMark(marks.underline)), 'under');
  const strikeBtn = btn('S', 'Strikethrough', () => exec(pm.toggleMark(marks.strike)), 'strike');
  const supBtn = btn(h('span', {}, 'x', h('sup', {}, '2')), 'Superscript (Ctrl+Shift+=)', () => exec(pm.toggleMark(marks.vert, { pos: 'super' })));
  const subBtn = btn(h('span', {}, 'x', h('sub', {}, '2')), 'Subscript (Ctrl+=)', () => exec(pm.toggleMark(marks.vert, { pos: 'sub' })));
  const colourBtn = paletteBtn('A', 'Text colour', PALETTE, 'Automatic (the style’s colour)', '#c00000', hex => setMark(marks.color, hex ? { value: hex } : null));
  const highlightBtn = paletteBtn('ab', 'Highlight colour', HIGHLIGHTS, 'No highlight', '#ffff00', hex => setMark(marks.highlight, hex ? { value: hex } : null));
  const clearBtn = btn('A⌫', 'Clear formatting (Ctrl+Space): the paragraph’s style only', clearFormatting);

  const bulletBtn = btn(listIcon('bullet'), 'Bullets (Ctrl+Shift+L, or type * and a space)', () => exec(toggleList(nodes.bullet_list)));
  const numberBtn = btn(listIcon('number'), 'Numbering (or type 1. and a space)', () => exec(toggleList(nodes.ordered_list)));
  const numberFormatItems = (): MenuItem[] => {
    const choices: Array<[string, NumberKind | null, NumberShape | null, boolean]> = [
      ['As the level goes: 1. then a. then i.', null, null, false],
      ['1. 2. 3.', 'decimal', 'dot', false], ['1) 2) 3)', 'decimal', 'paren', false],
      ['a. b. c.', 'lowerLetter', 'dot', false], ['(a) (b) (c)', 'lowerLetter', 'both', false], ['A. B. C.', 'upperLetter', 'dot', false],
      ['i. ii. iii.', 'lowerRoman', 'dot', false], ['I. II. III.', 'upperRoman', 'dot', false],
      ['1.1. 1.2. (inside a numbered list)', null, null, true],
    ];
    return choices.map(([label, kind, shape, outline]) => ({ label, action: () => exec(listFormatCmd(kind, shape, outline)) }));
  };
  const numberFormatBtn = menuBtn('▾', 'Numbering format: 1) (a) A. I. 1.1 ...', numberFormatItems, 'rb');
  const outdentBtn = btn(listIcon('outdent'), 'Decrease indent (Shift+Tab in a list)', () => indentBy(-1));
  const indentBtn = btn(listIcon('indent'), 'Increase indent (Tab in a list)', () => indentBy(1));
  const alignBtns = (['left', 'center', 'right', 'justify'] as const).map(a => btn(alignIcon(a), { left: 'Align left (Ctrl+L)', center: 'Centre (Ctrl+E)', right: 'Align right (Ctrl+R)', justify: 'Justify (Ctrl+J)' }[a], () => exec(paraCmd({ align: a === 'left' ? null : a }))));
  const lineItems = (): MenuItem[] => {
    const p = selectedParagraphs(view.state)[0]?.node;
    const style = STYLES[(p?.attrs.style ?? 'normal') as StyleId];
    const line = p?.attrs.line ?? style.line;
    return [
      ...LINE_CHOICES.map(v => ({ label: v === 1 ? '1.0 (single)' : v === 2 ? '2.0 (double)' : String(v), checked: Math.abs(line - v) < 0.01, action: () => exec(paraCmd({ line: v })) })),
      { separator: true },
      (p?.attrs.before ?? style.before) > 0
        ? { label: 'Remove space before paragraph', action: () => exec(paraCmd({ before: 0 })) }
        : { label: 'Add space before paragraph', action: () => exec(paraCmd({ before: 12 })) },
      (p?.attrs.after ?? style.after) > 0
        ? { label: 'Remove space after paragraph', action: () => exec(paraCmd({ after: 0 })) }
        : { label: 'Add space after paragraph', action: () => exec(paraCmd({ after: 8 })) },
      { separator: true },
      { label: 'Paragraph settings...', action: () => void paragraphSettings() },
    ];
  };
  const lineBtn = menuBtn('↕', 'Line and paragraph spacing', lineItems, 'text-rb');
  async function paragraphSettings(): Promise<void> {
    const p = selectedParagraphs(view.state)[0]?.node;
    if (!p) return;
    const s = STYLES[p.attrs.style as StyleId] ?? STYLES.normal;
    const got = await paragraphDialog(shell, page, { before: p.attrs.before ?? s.before, after: p.attrs.after ?? s.after, line: p.attrs.line ?? s.line, indent: p.attrs.indent ?? 0, first: p.attrs.first ?? 0 });
    if (got) {
      exec(paraCmd({
        before: got.before === s.before ? null : got.before, after: got.after === s.after ? null : got.after, line: got.line === s.line ? null : got.line,
        indent: got.indent || null, first: got.first || null,
      }));
    } else view.focus();
  }
  const styleBtns = STYLE_IDS.map(id => {
    const s = STYLES[id];
    const sample = h('span', { class: `wp-style-sample wp-sample-${id}` }, s.label);
    return btn(sample, `${s.label}${id === 'normal' ? ' (Ctrl+Shift+N)' : id === 'title' ? '' : ` (Ctrl+Alt+${id.slice(1)})`}`, () => exec(styleCmd(id)), 'wp-style-rb');
  });

  // Insert.
  const pageBreakBtn = btn('⤓ Page break', 'Page break (Ctrl+Enter): what follows starts a new page', () => exec(insertPageBreak), 'text-rb');
  const tableBtn = btn('▦ Table', 'Insert a table', () => void insertTable(), 'text-rb');
  const picDeskBtn = btn('🖼 From Pictures', 'Insert a picture from this desktop (Pictures, Documents...)', () => void pictureFromDesktop(), 'text-rb');
  const picPcBtn = btn('⇪ From this computer', 'Insert a picture from this computer (you can also paste or drop one in)', pictureFromComputer, 'text-rb');

  // Layout.
  const marginItems = (): MenuItem[] => [
    ...(Object.keys(MARGIN_PRESETS) as Array<keyof typeof MARGIN_PRESETS>).map(k => ({
      label: MARGIN_PRESETS[k].label,
      checked: JSON.stringify(MARGIN_PRESETS[k].m) === JSON.stringify(page.margins),
      action: () => setPage({ ...page, margins: { ...MARGIN_PRESETS[k].m } }),
    })),
    { separator: true },
    { label: 'Custom margins...', action: () => void marginsDialog(shell, page).then(m => { if (m) setPage({ ...page, margins: m }); view.focus(); }) },
  ];
  const marginsBtn = menuBtn('Margins', 'Margins', marginItems);
  const orientItems = (): MenuItem[] => [
    { label: 'Portrait (tall)', checked: page.orient === 'portrait', action: () => setPage({ ...page, orient: 'portrait' }) },
    { label: 'Landscape (wide)', checked: page.orient === 'landscape', action: () => setPage({ ...page, orient: 'landscape' }) },
  ];
  const orientBtn = menuBtn('Orientation', 'Orientation', orientItems);
  const paperItems = (): MenuItem[] => (Object.keys(PAPERS) as Paper[]).map(k => ({ label: PAPERS[k].label, checked: page.paper === k, action: () => setPage({ ...page, paper: k }) }));
  const sizeMenuBtn = menuBtn('Size', 'Paper size', paperItems);
  const headerFooter = () => void headerFooterDialog(shell, page).then(got => {
    if (got) setPage({ ...page, ...got });
    view.focus();
  });
  const hfBtn = btn('Header & footer...', 'Header and footer: words at the top and bottom of every page, with page numbers', headerFooter, 'text-rb');
  const pageNumberItems = (): MenuItem[] => [
    { label: 'Bottom, centre: 1', action: () => setPage({ ...page, footer: { ...page.footer, c: '&P' } }) },
    { label: 'Bottom, right: Page 1 of 3', action: () => setPage({ ...page, footer: { ...page.footer, r: 'Page &P of &N' } }) },
    { label: 'Top, right: 1', action: () => setPage({ ...page, header: { ...page.header, r: '&P' } }) },
    { separator: true },
    {
      label: 'Remove page numbers',
      action: () => {
        const strip = (l: PageSetup['header']) => ({ l: l.l.replace(/(Page )?&P( of &N)?/g, '').trim(), c: l.c.replace(/(Page )?&P( of &N)?/g, '').trim(), r: l.r.replace(/(Page )?&P( of &N)?/g, '').trim() });
        setPage({ ...page, header: strip(page.header), footer: strip(page.footer) });
      },
    },
  ];
  const numbersBtn = menuBtn('Page numbers', 'Page numbers', pageNumberItems);
  const breakBtn2 = btn('⤓ Page break', 'Page break (Ctrl+Enter)', () => exec(insertPageBreak), 'text-rb');

  // Table.
  const toggleBorders = () => {
    const t = tableHere();
    if (t) setTableAttr({ borders: !t.node.attrs.borders });
  };
  const borderBtn = btn('Lines on or off', 'Table lines: printed lines round every cell, or none (faint lines show while you edit)', toggleBorders, 'text-rb');
  const shadeBtn = paletteBtn('▧', 'Cell shading', SHADES, 'No shading', '#d9d9d9', hex => exec(pm.setCellAttr('background', hex)));

  // Picture.
  const picAlignBtns = (['left', 'center', 'right'] as const).map(a => btn(alignIcon(a), `Picture ${a === 'center' ? 'in the centre' : `at the ${a}`} of its line`, () => exec(paraCmd({ align: a === 'left' ? null : a }))));

  // Review and Mailings.
  const spellBtn = btn('Spelling', 'Spelling: words the browser does not know are underlined (on or off, kept for next time)', () => void setSpell(!spell), 'text-rb');
  const listLabel = h('span', { class: 'wp-tip' }, 'No list chosen');
  const previewLabel = h('span', { class: 'wp-tip' }, 'Field names');
  const fieldItems = (): MenuItem[] => [
    ...(mergeList?.columns ?? CONTACT_COLUMNS).map(c => ({ label: c, action: () => insertField(c) })),
    { separator: true },
    { label: 'Another name...', action: () => void otherField() },
  ];
  // View > Classic / Modern.
  const classicBtn = btn('Classic', 'Classic: a menu bar and a row of small buttons, as word processors looked before the ribbon', () => void setLook('classic'), 'text-rb');
  const modernBtn = btn('Modern', 'Modern: the ribbon, with its tabs', () => void setLook('modern'), 'text-rb');
  const zoomBy = (step: 1 | -1) => setZoom(step > 0 ? (ZOOMS.find(z => z > zoom + 0.01) ?? zoom) : (ZOOMS.slice().reverse().find(z => z < zoom - 0.01) ?? zoom));
  const pageWidth = () => setZoom(Math.max(0.3, Math.min(2, (scroller.clientWidth - 32) / box().w)));

  type Tab = 'home' | 'insert' | 'layout' | 'review' | 'mailings' | 'view' | 'table' | 'picture' | 'help';
  const TAB_NAMES: Record<Tab, string> = { home: 'Home', insert: 'Insert', layout: 'Layout', review: 'Review', mailings: 'Mailings', view: 'View', table: 'Table', picture: 'Picture', help: 'Help' };
  const TAB_ORDER: Tab[] = ['home', 'view', 'insert', 'layout', 'review', 'mailings', 'table', 'picture', 'help'];
  const groupsOf = (t: Tab): HTMLElement[] => {
    if (t === 'home') {
      return [
        group('Undo', undoBtn, redoBtn, cutBtn, copyBtn),
        sized(300, group('Font', faceBox, sizeBox, growBtn, shrinkBtn, h('span', { class: 'rb-break' }), boldBtn, italicBtn, underBtn, strikeBtn, supBtn, subBtn, colourBtn, highlightBtn, clearBtn)),
        sized(260, group('Paragraph', bulletBtn, numberBtn, numberFormatBtn, outdentBtn, indentBtn, h('span', { class: 'rb-break' }), ...alignBtns, lineBtn)),
        group('Styles', ...styleBtns),
        group('Editing', btn('⌕ Find', 'Find (Ctrl+F)', () => openFind(false), 'text-rb'), btn('Replace', 'Replace (Ctrl+H)', () => openFind(true), 'text-rb')),
      ];
    }
    if (t === 'insert') {
      return [group('Pages', pageBreakBtn, btn('☰ Contents page', 'A contents page: the headings and their pages, kept up to date', insertToc, 'text-rb')), group('Tables', tableBtn),
        group('Links', btn('🔗 Link', 'A link to a web page or an email address (Ctrl+K); Ctrl+click a link to open it', () => void editLink(), 'text-rb')),
        group('Footnotes', btn('¹ Footnote', 'A footnote at the foot of the page (Ctrl+Alt+F); click its number to change it', () => void insertFootnote(), 'text-rb')), sized(200, group('Pictures', picDeskBtn, picPcBtn)),
        group('Tip', h('span', { class: 'wp-tip' }, 'Paste or drop a picture straight into the page.'))];
    }
    if (t === 'layout') return [group('Page setup', marginsBtn, orientBtn, sizeMenuBtn, breakBtn2), group('Header & footer', hfBtn, numbersBtn)];
    if (t === 'review') {
      return [group('Proofing', spellBtn, btn('Word count', 'Pages, words, characters and paragraphs', () => void wordCount(), 'text-rb')), group('Find', btn('⌕ Find', 'Find (Ctrl+F)', () => openFind(false), 'text-rb'), btn('Replace', 'Replace (Ctrl+H)', () => openFind(true), 'text-rb'))];
    }
    if (t === 'mailings') {
      return [
        sized(250, group('List', btn('From Contacts', 'One letter for each person in Contacts', () => void listFromContacts(), 'text-rb'), btn('From a spreadsheet...', 'One letter for each row of a spreadsheet (its first row names the columns)', () => void listFromSheet(), 'text-rb'), listLabel)),
        group('Fields', menuBtn('Insert field', 'Insert a field: filled in from each row', fieldItems)),
        sized(220, group('Preview', btn('◂', 'Previous row', () => preview(-1)), btn('Preview', 'Show a row’s values in the fields (press again for the field names)', () => preview(0), 'text-rb'), btn('▸', 'Next row', () => preview(1)), previewLabel)),
        group('Finish', btn('Letters as a document', 'Make one letter per row in a new document, saved where you choose', () => void makeLetters(false), 'text-rb'), btn('Letters as a PDF', 'Make one letter per row in one PDF, saved where you choose', () => void makeLetters(true), 'text-rb')),
      ];
    }
    if (t === 'view') {
      return [
        group('Look', classicBtn, modernBtn),
        group('Zoom', btn('Zoom in', 'Zoom in', () => zoomBy(1), 'text-rb'), btn('Zoom out', 'Zoom out', () => zoomBy(-1), 'text-rb'), btn('Page width', 'Zoom to the page’s width', pageWidth, 'text-rb')),
      ];
    }
    if (t === 'table') {
      return [
        sized(260, group('Rows & columns',
          btn('Row above', 'Insert a row above', tableCmd(pm.addRowBefore), 'text-rb'), btn('Row below', 'Insert a row below', tableCmd(pm.addRowAfter), 'text-rb'),
          btn('Column left', 'Insert a column to the left', tableCmd(pm.addColumnBefore), 'text-rb'), btn('Column right', 'Insert a column to the right', tableCmd(pm.addColumnAfter), 'text-rb'))),
        sized(230, group('Delete', btn('Row', 'Delete this row', tableCmd(pm.deleteRow), 'text-rb'), btn('Column', 'Delete this column', tableCmd(pm.deleteColumn), 'text-rb'), btn('Table', 'Delete the whole table', tableCmd(pm.deleteTable), 'text-rb'))),
        group('Merge', btn('Merge cells', 'Merge the chosen cells into one (drag across cells to choose them)', tableCmd(pm.mergeCells), 'text-rb'), btn('Split cell', 'Split a merged cell back into its cells', tableCmd(pm.splitCell), 'text-rb')),
        group('Look', borderBtn, shadeBtn, btn('Even columns', 'Every column the same width, the table as wide as the writing (drag a column’s edge to change one)', evenColumns, 'text-rb')),
      ];
    }
    if (t === 'picture') {
      return [
        group('Size', btn('Size...', 'Width and height', () => void pictureSize(), 'text-rb'), btn('Own size', 'Its own size (as wide as the writing at most)', () => pictureFit(true), 'text-rb'), btn('Page width', 'As wide as the writing', () => pictureFit(false), 'text-rb')),
        group('Position on its line', ...picAlignBtns),
        group('Description', btn('Alt text...', 'Describe the picture for screen readers', () => void pictureAlt(), 'text-rb')),
        group('Tip', h('span', { class: 'wp-tip' }, 'Drag the square at its corner to resize. It sits in the line like a large letter.')),
      ];
    }
    return [h('div', { class: 'wp-help' },
      h('p', {}, h('strong', {}, 'Opens and saves: '), 'Word documents (.docx), Markdown (.md) and plain text (.txt). Opens WordPad files (.rtf) and LibreOffice files (.odt) and saves them as Word documents. A Word file from elsewhere keeps what Write cannot show (text boxes, shapes, charts, comments, equations: grey labels in the text) and gets it back unchanged when saved.'),
      h('p', {}, h('strong', {}, 'Writes: '), 'fonts, sizes, colours, highlight; alignment, spacing, indents; Normal, Title and Heading 1–6; a Word file’s own paragraph styles kept by name; links to web pages and email addresses (Ctrl+K; Ctrl+click opens one); bullets and numbering, including 1) (a) A. I. and 1.1 (the ▾ beside Numbering); tables with joined and shaded cells; pictures in the line; page breaks; footnotes; a contents page; margins, paper and orientation; a header and footer with page numbers; find and replace; spelling (the browser’s own checker); letters from Contacts or a spreadsheet (Mailings); templates (File > New from a template); print and PDF.'),
      h('p', {}, h('strong', {}, 'Not here: '), 'columns, comments and tracked changes of its own, text boxes and shapes of its own, text wrapping round pictures, a different first-page header, equations, grammar checking, and the old .doc files.'),
      h('p', {}, h('strong', {}, 'Keys: '), 'Ctrl+B, I, U; Ctrl+E centre, Ctrl+L left, Ctrl+R right, Ctrl+J justify; Ctrl+1, 2, 5 line spacing; Ctrl+Alt+1 to 6 headings; Ctrl+K link; Ctrl+Shift+N Normal; Ctrl+Enter page break; Shift+Enter new line; Ctrl+Alt+F footnote; Ctrl+F find, Ctrl+H replace; Tab and Shift+Tab move a list item in and out; Ctrl+S save; Ctrl+P print.'))];
  };
  let tab: Tab = 'home';
  const ribbon = h('div', { class: 'ribbon', role: 'tabpanel', 'data-menus-stay': '' }, ...groupsOf('home'));
  const tabButtons = TAB_ORDER.map(t => {
    const b = h('button', { type: 'button', class: `ribbon-tab${t === 'table' || t === 'picture' ? ' context-tab' : ''}`, role: 'tab', 'aria-selected': String(t === 'home'), hidden: t === 'table' || t === 'picture' }, TAB_NAMES[t]);
    on(b, 'mousedown', (e: MouseEvent) => e.preventDefault(), app.signal);
    on(b, 'click', () => showTab(t), app.signal);
    return b;
  });
  function showTab(t: Tab): void {
    tab = t;
    closePalette();
    // The Classic toolbar has the font boxes while that look is shown; the ribbon is drawn again on going back.
    if (look === 'classic') return;
    ribbon.replaceChildren(...groupsOf(t));
    tabButtons.forEach((b, i) => b.setAttribute('aria-selected', String(TAB_ORDER[i] === t)));
    syncToolbar();
  }

  const fileItems = (): MenuItem[] => [
    { label: 'New', action: () => void shell.openApp('write') },
    { label: 'New from a template', submenu: (Object.keys(TEMPLATES) as Array<keyof typeof TEMPLATES>).map(k => ({ label: TEMPLATES[k].label, action: () => void shell.openApp('write', `template:${k}`) })) },
    { label: 'Open...', hint: 'Ctrl+O', action: () => void openFromDesktop() },
    { label: 'Open a Word file from your computer...', action: openFromComputer },
    { separator: true },
    { label: 'Save', hint: 'Ctrl+S', action: () => void save() },
    { label: 'Save as...', hint: 'Ctrl+Shift+S', action: () => void saveAs() },
    { label: 'Download as Word document (.docx)', action: () => void download() },
    { separator: true },
    { label: 'Print and PDF...', hint: 'Ctrl+P', action: print },
    { label: 'Save PDF as...', action: () => void savePdf() },
  ];
  const fileBtn = h('button', { type: 'button', class: 'file-tab', 'aria-haspopup': 'true' }, 'File');
  on(fileBtn, 'click', () => {
    const r = fileBtn.getBoundingClientRect();
    shell.menus.show(fileItems(), r.left, r.bottom, { returnFocus: fileBtn, onClose: () => view.focus() });
  }, app.signal);
  const tabsRow = h('div', { class: 'ribbon-tabs', role: 'tablist', 'aria-label': 'Toolbar' }, fileBtn, ...tabButtons);

  // The ribbon by keyboard (the Modern look): F10, or Alt pressed and let go on its own, goes to the tab shown; Left and
  // Right move between the tabs (showing each), Down or Tab goes into its buttons, Escape goes back to the page.
  const shownTabs = (): HTMLElement[] => [fileBtn, ...tabButtons.filter(b => !b.hidden)];
  function toRibbon(): void {
    const at = tabButtons[TAB_ORDER.indexOf(tab)];
    (at && !at.hidden ? at : tabButtons[0]).focus();
  }
  on(tabsRow, 'keydown', (e: KeyboardEvent) => {
    const all = shownTabs();
    const i = all.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const next = all[(i + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length];
      next.focus();
      const t = TAB_ORDER[tabButtons.indexOf(next as HTMLButtonElement)];
      if (t) showTab(t);
    } else if (e.key === 'ArrowDown' && all[i] !== fileBtn) {
      e.preventDefault();
      ribbon.querySelector<HTMLElement>('button:not([disabled]), select, input')?.focus();
    } else if (e.key === 'ArrowDown' && all[i] === fileBtn) {
      e.preventDefault();
      fileBtn.click();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      view.focus();
    }
  }, app.signal);
  on(ribbon, 'keydown', (e: KeyboardEvent) => {
    if (e.key === 'Escape' && look === 'modern' && !palette) {
      e.preventDefault();
      view.focus();
    }
  }, app.signal);
  let altAlone = false;
  on(app.root, 'keydown', (e: KeyboardEvent) => {
    altAlone = e.key === 'Alt' && !e.ctrlKey && !e.shiftKey && !e.metaKey;
    if (look !== 'modern' || document.querySelector('.dialog, .menu')) return;
    if (e.key === 'F10' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault();
      toRibbon();
    }
  }, app.signal);
  on(app.root, 'keyup', (e: KeyboardEvent) => {
    const alone = altAlone && e.key === 'Alt';
    altAlone = false;
    if (!alone || look !== 'modern' || document.querySelector('.dialog, .menu')) return;
    e.preventDefault();
    if (tabsRow.contains(document.activeElement)) view.focus();
    else toRibbon();
  }, app.signal);

  // ---- Status bar ------------------------------------------------------------------------------------------------------

  const pageLabel = h('span', {});
  const wordsLabel = h('span', {});
  const zoomOut = btn('−', 'Zoom out', () => zoomBy(-1), 'zoom-btn');
  const zoomIn = btn('+', 'Zoom in', () => zoomBy(1), 'zoom-btn');
  const zoomLabel = btn('100%', 'Zoom: press for the page’s width', pageWidth, 'zoom-label');
  const status = h('div', { class: 'statusbar sheet-status wp-status', role: 'status' }, pageLabel, wordsLabel, h('span', { class: 'spacer' }), zoomOut, zoomLabel, zoomIn);
  function setZoom(z: number): void {
    zoom = Math.round(z * 100) / 100;
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    scheduleLayout();
    view.focus();
  }
  let wordsFor: any = null;
  let wordsTimer = 0;
  let statusTimer = 0;
  let wordsAll = 0;
  let wordsSel: any = null;
  /** The words of the whole document; with words chosen, "12 of 345 words" (as Word shows it). */
  function showWords(): void {
    const sel = view.state.selection;
    const chosen = sel.empty ? -1 : countWords(view.state.doc.textBetween(sel.from, sel.to, '\n', ' '));
    wordsLabel.textContent = chosen >= 0
      ? `${chosen.toLocaleString()} of ${wordsAll.toLocaleString()} ${wordsAll === 1 ? 'word' : 'words'}`
      : `${wordsAll.toLocaleString()} ${wordsAll === 1 ? 'word' : 'words'}`;
  }
  function countNow(): void {
    wordsTimer = 0;
    wordsAll = countWords(view.state.doc.textBetween(0, view.state.doc.content.size, '\n', ' '));
    showWords();
  }
  function syncStatus(): void {
    pageLabel.textContent = `Page ${Math.min(pageCount, pageOfCursor(view, paper, box()))} of ${pageCount}`;
    if (wordsSel !== view.state.selection && wordsFor === view.state.doc && !wordsTimer) showWords();
    wordsSel = view.state.selection;
    if (wordsFor !== view.state.doc) {
      wordsFor = view.state.doc;
      if (wordsTimer) clearTimeout(wordsTimer);
      // Counting a long document takes long enough to feel in the typing: it waits for a short pause.
      if (view.state.doc.content.size < COUNT_AT_ONCE) countNow();
      else wordsTimer = window.setTimeout(countNow, 300);
    }
  }

  // ---- Keeping the toolbar in step with the cursor ------------------------------------------------------------------------

  const press = (b: HTMLElement, on1: boolean) => b.setAttribute('aria-pressed', String(on1));
  function syncToolbar(): void {
    const st = view.state;
    undoBtn.disabled = pm.undoDepth(st) === 0;
    redoBtn.disabled = pm.redoDepth(st) === 0;
    press(boldBtn, hasMark(marks.strong));
    press(italicBtn, hasMark(marks.em));
    press(underBtn, hasMark(marks.underline));
    press(strikeBtn, hasMark(marks.strike));
    press(supBtn, markAttr(marks.vert, 'pos') === 'super');
    press(subBtn, markAttr(marks.vert, 'pos') === 'sub');
    const face = markAttr(marks.font, 'face');
    const known = typeof face === 'string' && [...faceBox.options].some(o => o.value === face);
    faceBox.value = typeof face === 'string' ? (known ? face : '?') : '';
    if (typeof face === 'string' && !known) faceBox.options[faceBox.options.length - 1].textContent = face;
    const p = selectedParagraphs(st)[0]?.node;
    const style = (p?.attrs.style ?? 'normal') as StyleId;
    faceBox.options[0].textContent = `${STYLES[style].face} (style)`;
    if (document.activeElement !== sizeBox) sizeBox.value = String(sizeHere());
    const align = p?.attrs.align ?? 'left';
    (['left', 'center', 'right', 'justify'] as const).forEach((a, i) => press(alignBtns[i], align === a));
    (['left', 'center', 'right'] as const).forEach((a, i) => press(picAlignBtns[i], align === a));
    STYLE_IDS.forEach((id, i) => press(styleBtns[i], style === id));
    const $f = st.selection.$from;
    let list: any = null;
    for (let d = $f.depth; d > 0 && !list; d--) if ($f.node(d).type === nodes.bullet_list || $f.node(d).type === nodes.ordered_list) list = $f.node(d).type;
    press(bulletBtn, list === nodes.bullet_list);
    press(numberBtn, list === nodes.ordered_list);
    const inTable = pm.isInTable(st);
    const onPicture = !!pictureHere();
    tabButtons[TAB_ORDER.indexOf('table')].hidden = !inTable;
    tabButtons[TAB_ORDER.indexOf('picture')].hidden = !onPicture;
    if ((tab === 'table' && !inTable) || (tab === 'picture' && !onPicture)) showTab('home');
    else if (onPicture && tab === 'home' && pictureJustChosen()) showTab('picture');
    if (tab === 'table') press(borderBtn, !!tableHere()?.node.attrs.borders);
    press(spellBtn, spell);
    press(classicBtn, look === 'classic');
    press(modernBtn, look === 'modern');
    // In a very long document, finding the cursor's page makes the browser lay the whole document out again: the status
    // bar waits for a short pause in the typing rather than slow every key.
    if (view.state.doc.childCount > LONG_DOC_BLOCKS) {
      if (statusTimer) clearTimeout(statusTimer);
      statusTimer = window.setTimeout(() => {
        statusTimer = 0;
        if (!app.signal.aborted) syncStatus();
      }, 150);
    } else syncStatus();
  }
  // Choosing a picture opens its tab once; after that the person picks the tab they want.
  let lastPicture: any = null;
  const pictureJustChosen = (): boolean => {
    const p = pictureHere();
    const fresh = !!p && p.node !== lastPicture;
    lastPicture = p?.node ?? null;
    return fresh;
  };

  // ---- The Classic look ---------------------------------------------------------------------------------------------------
  // A menu bar (File, Edit, View, Insert, Format, Table, Tools, Help) and a row of small pictures in place of the ribbon,
  // reaching the same commands. It is made when the look is chosen and taken down when the ribbon comes back, so its
  // keys (Alt, F10) are heard only while it is shown.

  const st = () => view.state;
  const paraNow = () => selectedParagraphs(st())[0]?.node;
  const alignNow = () => paraNow()?.attrs.align ?? 'left';
  const styleNow = () => (paraNow()?.attrs.style ?? 'normal') as StyleId;
  const listNow = (): any => {
    const $f = st().selection.$from;
    for (let d = $f.depth; d > 0; d--) if ($f.node(d).type === nodes.bullet_list || $f.node(d).type === nodes.ordered_list) return $f.node(d).type;
    return null;
  };
  const inTableNow = () => pm.isInTable(st());
  const onPictureNow = () => !!pictureHere();
  const chosenText = () => !st().selection.empty;
  const clip = (what: 'cut' | 'copy') => () => cutOrCopy(what);
  const selectEverything = () => {
    view.dispatch(st().tr.setSelection(new pm.AllSelection(st().doc)));
    view.focus();
  };
  const run = (cmd: (s: any, d?: any) => boolean) => () => exec(cmd);
  const markItem = (label: string, shortcut: string | undefined, type: any, attrs?: Record<string, unknown>): BarItem => ({
    label, shortcut, checked: () => (attrs ? markAttr(type, 'pos') === attrs.pos : hasMark(type)), action: run(pm.toggleMark(type, attrs)),
  });
  const colourItems = (colours: Array<[string, string]>, none: string, pick: (hex: string | null) => void): BarItem[] => [
    { label: none, action: () => pick(null) },
    { separator: true },
    ...colours.map(([name, hex]): BarItem => ({ label: name, action: () => pick(hex) })),
  ];
  const ALIGNS = [['left', 'Align left', 'Ctrl+L', 'align-left'], ['center', 'Centre', 'Ctrl+E', 'align-centre'], ['right', 'Align right', 'Ctrl+R', 'align-right'], ['justify', 'Justify', 'Ctrl+J', 'justify']] as const;
  const alignItem = ([a, label, shortcut, icon]: (typeof ALIGNS)[number]): BarItem => ({ label, shortcut, icon, checked: () => alignNow() === a, action: run(paraCmd({ align: a === 'left' ? null : a })) });
  const inTableItem = (label: string, cmd: any, danger = false): BarItem => ({ label, danger, enabled: inTableNow, action: tableCmd(cmd) });
  const helpText = () => void shell.dialogs.ask<true>({ title: 'Write', body: groupsOf('help')[0], buttons: [{ label: 'OK', value: true, primary: true }], cancel: true }).then(() => view.focus());
  /** The font and size boxes sit on the Classic toolbar while that look is shown (the ribbon's Home tab has them otherwise). */
  const fontHolder = h('span', { class: 'wp-classic-font' });

  const classicMenus = (): Parameters<typeof classicBar>[0] => ({
    menus: [
      { label: 'File', items: () => [...fromMenuItems(fileItems()), { separator: true }, { label: 'Close', icon: 'close', shortcut: 'Alt+Q', action: () => app.close() }] },
      { label: 'Edit', items: [
        { label: 'Undo', icon: 'undo', shortcut: 'Ctrl+Z', enabled: () => pm.undoDepth(st()) > 0, action: run(pm.undo) },
        { label: 'Redo', icon: 'redo', shortcut: 'Ctrl+Y', enabled: () => pm.redoDepth(st()) > 0, action: run(pm.redo) },
        { separator: true },
        { label: 'Cut', icon: 'cut', shortcut: 'Ctrl+X', enabled: chosenText, action: clip('cut') },
        { label: 'Copy', icon: 'copy', shortcut: 'Ctrl+C', enabled: chosenText, action: clip('copy') },
        { separator: true },
        { label: 'Select all', icon: 'select-all', shortcut: 'Ctrl+A', action: selectEverything },
        { separator: true },
        { label: 'Find...', icon: 'find', shortcut: 'Ctrl+F', action: () => openFind(false) },
        { label: 'Replace...', icon: 'replace', shortcut: 'Ctrl+H', action: () => openFind(true) },
      ] },
      { label: 'View', items: [
        { label: 'Zoom in', icon: 'zoom-in', action: () => zoomBy(1) },
        { label: 'Zoom out', icon: 'zoom-out', action: () => zoomBy(-1) },
        { label: 'Page width', icon: 'zoom-fit', action: pageWidth },
        { separator: true },
        { label: 'Classic', checked: () => look === 'classic', action: () => void setLook('classic') },
        { label: 'Modern (ribbon)', checked: () => look === 'modern', action: () => void setLook('modern') },
      ] },
      { label: 'Insert', items: [
        { label: 'Page break', shortcut: 'Ctrl+Enter', action: run(insertPageBreak) },
        { label: 'Contents page', action: insertToc },
        { separator: true },
        { label: 'Table...', icon: 'insert-table', action: () => void insertTable() },
        { label: 'Picture', icon: 'insert-picture', submenu: [
          { label: 'From Pictures...', action: () => void pictureFromDesktop() },
          { label: 'From this computer...', action: pictureFromComputer },
        ] },
        { label: 'Link...', icon: 'insert-link', shortcut: 'Ctrl+K', action: () => void editLink() },
        { label: 'Footnote', shortcut: 'Ctrl+Alt+F', action: () => void insertFootnote() },
      ] },
      { label: 'Format', items: [
        { label: 'Font', submenu: () => [
          markItem('Bold', 'Ctrl+B', marks.strong), markItem('Italic', 'Ctrl+I', marks.em), markItem('Underline', 'Ctrl+U', marks.underline),
          markItem('Strikethrough', undefined, marks.strike),
          markItem('Superscript', 'Ctrl+Shift+=', marks.vert, { pos: 'super' }), markItem('Subscript', 'Ctrl+=', marks.vert, { pos: 'sub' }),
          { separator: true },
          { label: 'Bigger text', shortcut: 'Ctrl+]', action: () => growFont(1) },
          { label: 'Smaller text', shortcut: 'Ctrl+[', action: () => growFont(-1) },
          { separator: true },
          { label: 'Clear formatting', shortcut: 'Ctrl+Space', action: clearFormatting },
        ] },
        { label: 'Text colour', icon: 'font-colour', submenu: () => colourItems(PALETTE, 'Automatic (the style’s colour)', hex => setMark(marks.color, hex ? { value: hex } : null)) },
        { label: 'Highlight', icon: 'highlight', submenu: () => colourItems(HIGHLIGHTS, 'No highlight', hex => setMark(marks.highlight, hex ? { value: hex } : null)) },
        { separator: true },
        { label: 'Paragraph', submenu: () => [
          ...ALIGNS.map(alignItem),
          { separator: true },
          { label: 'Line spacing', submenu: () => fromMenuItems(lineItems()) },
          { label: 'Paragraph settings...', action: () => void paragraphSettings() },
        ] },
        { label: 'Bullets and numbering', submenu: () => [
          { label: 'Bullets', icon: 'bullets', shortcut: 'Ctrl+Shift+L', checked: () => listNow() === nodes.bullet_list, action: run(toggleList(nodes.bullet_list)) },
          { label: 'Numbering', icon: 'numbering', checked: () => listNow() === nodes.ordered_list, action: run(toggleList(nodes.ordered_list)) },
          { label: 'Numbering format', submenu: () => fromMenuItems(numberFormatItems()) },
          { separator: true },
          { label: 'Decrease indent', icon: 'outdent', action: () => indentBy(-1) },
          { label: 'Increase indent', icon: 'indent', action: () => indentBy(1) },
        ] },
        { label: 'Style', submenu: () => STYLE_IDS.map((id): BarItem => ({
          // Normal's Ctrl+Shift+N works where the browser passes it on; it is not shown, as the browser keeps it.
          label: STYLES[id].label, shortcut: id === 'normal' || id === 'title' ? undefined : `Ctrl+Alt+${id.slice(1)}`, checked: () => styleNow() === id, action: run(styleCmd(id)),
        })) },
        { separator: true },
        { label: 'Page', icon: 'page-setup', submenu: () => [
          { label: 'Margins', submenu: () => fromMenuItems(marginItems()) },
          { label: 'Orientation', submenu: () => fromMenuItems(orientItems()) },
          { label: 'Paper size', submenu: () => fromMenuItems(paperItems()) },
          { separator: true },
          { label: 'Header and footer...', action: headerFooter },
          { label: 'Page numbers', submenu: () => fromMenuItems(pageNumberItems()) },
        ] },
        { label: 'Picture', shown: onPictureNow, submenu: () => [
          { label: 'Size...', action: () => void pictureSize() },
          { label: 'Own size', action: () => pictureFit(true) },
          { label: 'Page width', action: () => pictureFit(false) },
          { separator: true },
          ...ALIGNS.slice(0, 3).map(alignItem),
          { separator: true },
          { label: 'Alt text...', action: () => void pictureAlt() },
        ] },
      ] },
      { label: 'Table', items: [
        { label: 'Insert table...', icon: 'insert-table', action: () => void insertTable() },
        { separator: true },
        inTableItem('Row above', pm.addRowBefore), inTableItem('Row below', pm.addRowAfter),
        inTableItem('Column left', pm.addColumnBefore), inTableItem('Column right', pm.addColumnAfter),
        { separator: true },
        inTableItem('Delete row', pm.deleteRow), inTableItem('Delete column', pm.deleteColumn), inTableItem('Delete table', pm.deleteTable, true),
        { separator: true },
        inTableItem('Merge cells', pm.mergeCells), inTableItem('Split cell', pm.splitCell),
        { separator: true },
        { label: 'Lines', enabled: inTableNow, checked: () => !!tableHere()?.node.attrs.borders, action: toggleBorders },
        { label: 'Cell shading', enabled: inTableNow, submenu: () => colourItems(SHADES, 'No shading', hex => exec(pm.setCellAttr('background', hex))) },
        { label: 'Even columns', enabled: inTableNow, action: evenColumns },
      ] },
      { label: 'Tools', items: [
        { label: 'Spelling', checked: () => spell, action: () => void setSpell(!spell) },
        { label: 'Word count...', action: () => void wordCount() },
        { separator: true },
        { label: 'Letters (mail merge)', submenu: () => [
          { label: 'List from Contacts', action: () => void listFromContacts() },
          { label: 'List from a spreadsheet...', action: () => void listFromSheet() },
          { label: 'Insert field', submenu: () => fromMenuItems(fieldItems()) },
          { separator: true },
          { label: 'Previous row', action: () => preview(-1) },
          { label: 'Preview (field names or values)', action: () => preview(0) },
          { label: 'Next row', action: () => preview(1) },
          { separator: true },
          { label: 'Letters as a document', action: () => void makeLetters(false) },
          { label: 'Letters as a PDF', action: () => void makeLetters(true) },
        ] },
      ] },
      helpMenu(shell, [{ label: 'What Write opens, saves and does', icon: 'help', action: helpText }]),
    ],
    tools: [
      { label: 'New', icon: 'new', action: () => void shell.openApp('write') },
      { label: 'Open', icon: 'open', action: () => void openFromDesktop() },
      { label: 'Save', icon: 'save', shortcut: 'Ctrl+S', action: () => void save() },
      { label: 'Print and PDF', icon: 'print', shortcut: 'Ctrl+P', action: print },
      '|',
      { label: 'Undo', icon: 'undo', shortcut: 'Ctrl+Z', enabled: () => pm.undoDepth(st()) > 0, action: run(pm.undo) },
      { label: 'Redo', icon: 'redo', shortcut: 'Ctrl+Y', enabled: () => pm.redoDepth(st()) > 0, action: run(pm.redo) },
      '|',
      { label: 'Cut', icon: 'cut', shortcut: 'Ctrl+X', enabled: chosenText, action: clip('cut') },
      { label: 'Copy', icon: 'copy', shortcut: 'Ctrl+C', enabled: chosenText, action: clip('copy') },
      '|',
      { widget: fontHolder },
      '|',
      { id: 'bold', label: 'Bold', icon: 'bold', shortcut: 'Ctrl+B', pressed: () => hasMark(marks.strong), action: run(pm.toggleMark(marks.strong)) },
      { id: 'italic', label: 'Italic', icon: 'italic', shortcut: 'Ctrl+I', pressed: () => hasMark(marks.em), action: run(pm.toggleMark(marks.em)) },
      { id: 'underline', label: 'Underline', icon: 'underline', shortcut: 'Ctrl+U', pressed: () => hasMark(marks.underline), action: run(pm.toggleMark(marks.underline)) },
      '|',
      ...ALIGNS.map(([a, label, shortcut, icon]) => ({ id: `align-${a}`, label, icon, shortcut, pressed: () => alignNow() === a, action: run(paraCmd({ align: a === 'left' ? null : a })) })),
      '|',
      { id: 'bullets', label: 'Bullets', icon: 'bullets', shortcut: 'Ctrl+Shift+L', pressed: () => listNow() === nodes.bullet_list, action: run(toggleList(nodes.bullet_list)) },
      { id: 'numbering', label: 'Numbering', icon: 'numbering', pressed: () => listNow() === nodes.ordered_list, action: run(toggleList(nodes.ordered_list)) },
      { label: 'Decrease indent', icon: 'outdent', action: () => indentBy(-1) },
      { label: 'Increase indent', icon: 'indent', action: () => indentBy(1) },
      '|',
      { label: 'Insert a table', icon: 'insert-table', action: () => void insertTable() },
      { label: 'Insert a picture from Pictures', icon: 'insert-picture', action: () => void pictureFromDesktop() },
      { label: 'Insert a link', icon: 'insert-link', shortcut: 'Ctrl+K', action: () => void editLink() },
      '|',
      { label: 'Find', icon: 'find', shortcut: 'Ctrl+F', action: () => openFind(false) },
    ],
  });
  let classic: ClassicBar | null = null;
  let classicStop: AbortController | null = null;
  /** Shows one look or the other in this window. */
  function applyLook(next: Look): void {
    look = next;
    app.root.classList.toggle('wp-classic', next === 'classic');
    closePalette();
    classicStop?.abort();
    classic?.el.remove();
    classic = null;
    classicStop = null;
    if (next === 'classic') {
      const stop = new AbortController();
      app.signal.addEventListener('abort', () => stop.abort(), { once: true });
      classicStop = stop;
      fontHolder.replaceChildren(faceBox, sizeBox);
      classic = classicBar(classicMenus(), { layer: shell.menus, signal: stop.signal, scope: app.root, doc: () => dom, label: 'Write menu bar' });
      app.root.prepend(classic.el);
    } else showTab(tab);
    syncToolbar();
  }
  /** View > Classic / Modern: this window and every other Write window here, kept for next time. */
  async function setLook(next: Look): Promise<void> {
    if (next === look) return;
    applyLook(next);
    window.dispatchEvent(new CustomEvent(LOOK_EVENT, { detail: next }));
    view.focus();
    try {
      await settingsKept.keep({ look: next });
    } catch (error) {
      await shell.report('This window shows that look now, but the choice could not be kept for next time', error);
    }
  }
  on(window, LOOK_EVENT, (event: CustomEvent<Look>) => {
    if (event.detail !== look) applyLook(event.detail);
  }, app.signal);

  // ---- Put together -------------------------------------------------------------------------------------------------------

  app.root.append(tabsRow, ribbon, findPanel, scroller, status, sizeList);
  if (look === 'classic') applyLook('classic');
  setZoom(scroller.clientWidth && scroller.clientWidth < box().w + 32 ? Math.max(0.3, (scroller.clientWidth - 32) / box().w) : 1);
  refresh();
  syncToolbar();
  layout(0);
  // Typefaces arrive after the first drawing; pictures size themselves as they load: the pages are measured again.
  void document.fonts?.ready.then(() => scheduleLayout());
  on(dom, 'load', () => scheduleLayout(), app.signal, { capture: true });
  on(scroller, 'scroll', () => syncStatus(), app.signal, { passive: true });
  // Clicking the paper below the writing (or in its margins) puts the cursor in the nearest place.
  on(desk, 'mousedown', (event: MouseEvent) => {
    if (event.target === dom || event.target === desk || event.target === paper) {
      const hit = view.posAtCoords({ left: event.clientX, top: event.clientY });
      if (!hit) {
        event.preventDefault();
        view.dispatch(view.state.tr.setSelection(pm.Selection.atEnd(view.state.doc)));
        view.focus();
      }
    }
  }, app.signal);

  on(app.root, 'keydown', (event: KeyboardEvent) => {
    const ctrl = event.ctrlKey || event.metaKey;
    const k = event.key.toLowerCase();
    if (ctrl && k === 's') {
      event.preventDefault();
      void (event.shiftKey ? saveAs() : save());
    } else if (ctrl && !event.shiftKey && !event.altKey && k === 'o') {
      event.preventDefault();
      if (!event.repeat) void openFromDesktop();
    } else if (ctrl && !event.shiftKey && k === 'p') {
      event.preventDefault();
      print();
    } else if (ctrl && event.altKey && k === 'f') {
      // Also the desktop's "Search your files", which listens further up: in Write this key is the footnote.
      event.preventDefault();
      event.stopPropagation();
      void insertFootnote();
    } else if (ctrl && !event.shiftKey && !event.altKey && (k === 'f' || k === 'h')) {
      event.preventDefault();
      openFind(k === 'h');
    } else if (event.key === 'Escape' && palette) {
      closePalette();
      view.focus();
    } else if (event.key === 'Escape' && !findPanel.hidden && dom.contains(event.target as Node) && !document.querySelector('.dialog, .menu')) {
      // Escape in the page closes the Find bar too (as it does in the bar itself), and the marks go.
      event.preventDefault();
      closeFind();
    }
  }, app.signal);
  on(document, 'pointerdown', (event: PointerEvent) => {
    if (palette && event.target instanceof Node && !palette.contains(event.target) && !(event.target as Element).closest?.('.wide-rb')) closePalette();
  }, app.signal);
  app.signal.addEventListener('abort', () => {
    if (layoutFrame) cancelAnimationFrame(layoutFrame);
    if (layoutTimer) clearTimeout(layoutTimer);
    if (wordsTimer) clearTimeout(wordsTimer);
    if (statusTimer) clearTimeout(statusTimer);
    view.destroy();
  });

  if (recovered) shell.toast(`Recovered “${label}”: a copy kept before it was saved. Save it to keep it (Save asks where).`);
  else {
    // The page takes keys only once any "not saved" offer has been made and answered: shown a moment after the window
    // opens, while the person was already typing, a key could have answered it ("Open it" is its first button).
    checkingCopies = true;
    view.setProps({});
    // And if the offer shows, its Later button has the keys (a space or Enter typed on regardless only puts it off).
    const watch = new MutationObserver(() => {
      const offerBox = [...document.querySelectorAll<HTMLElement>('.dialog')].find(d => d.querySelector('.recover-offer'));
      const later = offerBox ? [...offerBox.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === 'Later') : undefined;
      if (later) {
        watch.disconnect();
        later.focus();
      }
    });
    watch.observe(document.body, { childList: true, subtree: true });
    void recovery.offer(false, { untouched: () => !path && !isDirty() && !view.state.doc.textContent, close: () => app.close() }).finally(() => {
      watch.disconnect();
      checkingCopies = false;
      if (app.signal.aborted) return;
      view.setProps({});
      if (!document.querySelector('.dialog')) view.focus();
    });
  }

  if (lost.length || keptParts.length) {
    const parts: Node[] = [];
    if (keptParts.length) {
      parts.push(h('p', { class: 'dialog-text' }, 'Write keeps these as they are (in the text they show as grey labels); saving puts them back unchanged:'), h('ul', { class: 'xlsx-list' }, ...keptParts.map(d => h('li', {}, d))));
    }
    if (lost.length) {
      parts.push(h('p', { class: 'dialog-text' }, kind !== 'docx' ? 'These show differently from the file:' : 'These are left out (Write cannot show them yet):'), h('ul', { class: 'xlsx-list' }, ...lost.map(d => h('li', {}, d))));
    }
    const detail = kind !== 'docx' && !recovered
      ? 'The file itself has not been changed. Saving over it would write these as Write shows them, so Save asks first.'
      : recovered
      ? 'This is a recovery copy: the file it came from has not been changed, and Save asks where to keep this one.'
      : source
      ? (lost.length ? 'The file itself has not been changed. Saving over it would leave out what is listed as left out, so Save asks first.' : 'The file itself has not been changed.')
      : 'The file itself has not been changed. Save makes a Word document (.docx) beside it.';
    void shell.dialogs.ask<true>({
      title: `Opened “${label}”`,
      body: h('div', { class: 'xlsx-report' }, ...parts, h('p', { class: 'dialog-detail' }, detail)),
      buttons: [{ label: 'OK', value: true, primary: true }],
      cancel: true,
    }).then(() => view.focus());
  } else view.focus();
}
