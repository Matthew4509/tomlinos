// Rich Text Format (.rtf), the kind WordPad saves and every word processor reads, opened into Write's document:
// paragraphs with their alignment, spacing and indents; bold, italic, underline, strikethrough, raised and lowered text,
// typeface, size, colour and highlight; line breaks, tabs, page breaks; bullets and numbers (WordPad's and Word's);
// tables; PNG and JPEG pictures. Read only: Write saves it as a Word document. Our own reader; no browser needed except
// to keep the pictures (images.ts). An .rtf is read character by character, never with patterns that could run long.
import { addPicture, pictureOverSize, TOO_BIG_PICTURES } from './images.ts';
import { fontPt, spacePt } from './docx.ts';
import { DocumentProblem, linkHref, readListMark, STYLES, type MarkJSON, type NodeJSON } from './model.ts';

export class RtfProblem extends DocumentProblem {}

/** A file bigger than this is not read as RTF (pictures in RTF are written out as hex, so files run large). */
const MAX_RTF = 60 * 1024 * 1024;
/** Control words that stand for one character (curly quotes, dashes, bullets, special spaces). */
const SYMBOLS: Record<string, string> = {
  lquote: '\u2018', rquote: '\u2019', ldblquote: '\u201c', rdblquote: '\u201d', emdash: '\u2014', endash: '\u2013', bullet: '\u2022',
  emspace: '\u2003', enspace: '\u2002', qmspace: '\u2005', zwj: '\u200d', zwnj: '\u200c', zwbo: '\u200b', zwnbo: '\ufeff',
};

interface Chars {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  vert: 'super' | 'sub' | null;
  font: number;
  /** Half-points. */
  size: number;
  colour: number;
  highlight: number;
  hidden: boolean;
}

interface Para {
  align: string | null;
  /** Twips. */
  li: number;
  fi: number;
  sb: number;
  sa: number;
  sl: number;
  slmult: boolean;
  inTable: boolean;
  /** Word's list level (\ilvl) when the paragraph is in a list (\ls). */
  level: number;
  list: boolean;
}

/** What a group is: ordinary text, or one of the parts read differently or skipped. */
type Dest = 'text' | 'skip' | 'fonttbl' | 'colortbl' | 'pict' | 'listmark' | 'fldinst' | 'footnote';

interface State {
  dest: Dest;
  chars: Chars;
  /** How many characters a \uN stands in for (\ucN). */
  uc: number;
  /** The address of the link (a HYPERLINK field) the words of this group are in. */
  href?: string;
}

const plainChars = (size: number, font: number): Chars => ({ bold: false, italic: false, underline: false, strike: false, vert: null, font, size, colour: 0, highlight: 0, hidden: false });
const plainPara = (): Para => ({ align: null, li: 0, fi: 0, sb: 0, sa: 0, sl: 0, slmult: false, inTable: false, level: 0, list: false });

/** Groups whose text is not part of the document. */
const SKIP = new Set(['stylesheet', 'info', 'header', 'headerl', 'headerr', 'headerf', 'footer', 'footerl', 'footerr', 'footerf', 'footnote', 'annotation', 'fldinst', 'object', 'xmlnstbl', 'listtable', 'listoverridetable', 'rsidtbl', 'generator', 'themedata', 'colorschememapping', 'latentstyles', 'datastore', 'filetbl', 'revtbl', 'pgdsctbl', 'bkmkstart', 'bkmkend', 'nonshppict', 'shpinst', 'atnid', 'atnauthor', 'pnseclvl', 'pn', 'pgptbl', 'mmathPr', 'defchp', 'defpap', 'wgrffmtfilter', 'docvar', 'userprops', 'protusertbl']);

/** A font's character set (\fcharsetN) as the browser's name for it; 0 (ANSI) and 1 (default) mean the file's own
 * code page (\ansicpg). */
const CHARSETS: Record<number, string> = {
  77: 'macintosh', 128: 'shift_jis', 129: 'euc-kr', 130: 'johab', 134: 'gbk', 136: 'big5', 161: 'windows-1253', 162: 'windows-1254',
  163: 'windows-1258', 177: 'windows-1255', 178: 'windows-1256', 186: 'windows-1257', 204: 'windows-1251', 222: 'windows-874', 238: 'windows-1250',
};
/** A code page (\ansicpgN, \cpgN) as the browser's name for it. */
const codePageLabel = (cp: number): string | null => {
  if (cp === 874 || (cp >= 1250 && cp <= 1258)) return `windows-${cp}`;
  const named: Record<number, string> = { 866: 'ibm866', 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 1361: 'johab', 10000: 'macintosh', 20866: 'koi8-r', 21866: 'koi8-u', 28591: 'iso-8859-1', 28592: 'iso-8859-2', 28595: 'iso-8859-5', 28597: 'iso-8859-7', 54936: 'gb18030', 65001: 'utf-8' };
  return named[cp] ?? null;
};
/** Character sets where one letter can take two bytes, and the first bytes that start such a pair. */
const LEAD_BYTE: Record<string, (b: number) => boolean> = {
  shift_jis: b => (b >= 0x81 && b <= 0x9f) || (b >= 0xe0 && b <= 0xfc),
  gbk: b => b >= 0x81 && b <= 0xfe,
  gb18030: b => b >= 0x81 && b <= 0xfe,
  big5: b => b >= 0x81 && b <= 0xfe,
  'euc-kr': b => b >= 0x81 && b <= 0xfe,
  johab: b => b >= 0x84 && b <= 0xf9,
};

export interface RtfRead {
  doc: NodeJSON;
  dropped: string[];
}

/** Reads an .rtf file's bytes into the editor's document. Throws RtfProblem with a plain reason. */
export function readRtf(bytes: Uint8Array): RtfRead {
  if (bytes.length > MAX_RTF) throw new RtfProblem('This RTF file is bigger than 60 MB, which is more than Write opens.');
  // RTF is 7-bit text: anything else is written as \'hh or \uN, so reading the bytes as Latin-1 loses nothing.
  let src = '';
  for (let i = 0; i < bytes.length; i += 65536) src += String.fromCharCode(...bytes.subarray(i, i + 65536));
  if (!src.startsWith('{\\rtf')) throw new RtfProblem('This is not an RTF file (it does not start the way RTF files do).');

  const dropped = new Set<string>();
  // Letters past ASCII (\'hh) are bytes in the character set of the font they are in (\fcharset), else in the file's
  // code page (\ansicpg). A set the browser has no decoder for is said, not shown as wrong letters.
  let codepage: string | null = 'windows-1252';
  let codepageNo = 1252;
  const fontSets = new Map<number, string | null>();
  const decoders = new Map<string, TextDecoder | null>();
  const decoderFor = (label: string): TextDecoder | null => {
    if (!decoders.has(label)) {
      let d: TextDecoder | null = null;
      try {
        d = new TextDecoder(label);
      } catch {
        // This browser has no decoder for it.
      }
      decoders.set(label, d);
    }
    return decoders.get(label) ?? null;
  };
  /** The character set (browser name, or null for one Write cannot name) the current font's bytes are in. */
  const currentSet = (): string | null => (fontSets.has(st.chars.font) ? fontSets.get(st.chars.font)! : codepage);
  const fonts = new Map<number, string>();
  const colours: string[] = [];
  let defFont = 0;
  // RTF's own standard size when a file names none: 12 points.
  const defSize = 24;

  const blocks: NodeJSON[] = [];
  let para: Para = plainPara();
  let runs: NodeJSON[] = [];
  let listMark = '';
  // Tables: cells of the row being read, rows of the table being read, and the cell edges (\cellx, twips).
  let cellBlocks: NodeJSON[] = [];
  let rowCells: NodeJSON[] = [];
  let tableRows: NodeJSON[] = [];
  let edges: number[] = [];
  let pendingEdges: number[] = [];
  // Cells joined down: the mark (\clvmgf first, \clvmrg joined to the one above) of each cell edge, and of each cell read.
  let vmerge: 'first' | 'joined' | null = null;
  let merges: Array<'first' | 'joined' | null> = [];
  let pendingMerges: Array<'first' | 'joined' | null> = [];
  const cellMerge = new Map<NodeJSON, 'first' | 'joined'>();
  // Pictures: the hex and the size of the one being read.
  let pict = { kind: '', hex: [] as string[], w: 0, h: 0, sx: 100, sy: 100 };
  // A font or colour table entry being read.
  let entry = '';
  let colour = { r: 0, g: 0, b: 0, set: false };
  let fontNo = 0;
  // The code of the field being read ({\*\fldinst HYPERLINK "..."}).
  let fieldCode = '';
  // The words of the footnote being read ({\footnote ...}), and whether it is an endnote (\ftnalt).
  let noteText = '';
  let endnote = false;

  const stack: State[] = [];
  let st: State = { dest: 'text', chars: plainChars(defSize, defFont), uc: 1 };
  let skipChars = 0;
  // Bytes of \'hh in a row, decoded together (a code page with two-byte characters needs them together).
  let pending: number[] = [];

  const marksOf = (c: Chars): MarkJSON[] => {
    const out: MarkJSON[] = [];
    const face = fonts.get(c.font);
    if (face && face.toLowerCase() !== STYLES.normal.face.toLowerCase() && /^[A-Za-z0-9][A-Za-z0-9 \-]{0,30}$/.test(face)) out.push({ type: 'font', attrs: { face } });
    if (c.size / 2 !== STYLES.normal.size) out.push({ type: 'size', attrs: { pt: fontPt(c.size / 2) } });
    const col = colours[c.colour];
    if (c.colour > 0 && col && col !== '#000000') out.push({ type: 'color', attrs: { value: col } });
    const hl = colours[c.highlight];
    if (c.highlight > 0 && hl && hl !== '#ffffff') out.push({ type: 'highlight', attrs: { value: hl } });
    if (c.bold) out.push({ type: 'strong' });
    if (c.italic) out.push({ type: 'em' });
    if (c.underline) out.push({ type: 'underline' });
    if (c.strike) out.push({ type: 'strike' });
    if (c.vert) out.push({ type: 'vert', attrs: { pos: c.vert } });
    if (st.href) out.push({ type: 'link', attrs: { href: st.href } });
    return out;
  };
  const addText = (text: string): void => {
    if (!text) return;
    if (st.dest === 'fldinst') {
      fieldCode += text;
      return;
    }
    if (st.chars.hidden) return;
    if (st.dest === 'footnote') {
      noteText += text;
      return;
    }
    if (st.dest === 'listmark') {
      listMark += text;
      return;
    }
    if (st.dest !== 'text') {
      if (st.dest === 'fonttbl') {
        // Each font's name ends with ";" (one group each, or all in one).
        entry += text;
        let semi = entry.indexOf(';');
        while (semi >= 0) {
          if (entry.slice(0, semi).trim()) fonts.set(fontNo, entry.slice(0, semi).trim());
          entry = entry.slice(semi + 1);
          semi = entry.indexOf(';');
        }
      }
      return;
    }
    const marks = marksOf(st.chars);
    const last = runs[runs.length - 1];
    if (last?.type === 'text' && JSON.stringify(last.marks ?? []) === JSON.stringify(marks)) last.text += text;
    else runs.push(marks.length ? { type: 'text', text, marks } : { type: 'text', text });
  };
  const flushBytes = (): void => {
    if (!pending.length) return;
    const bytes = pending;
    pending = [];
    if (st.dest === 'skip' || st.dest === 'pict' || st.dest === 'colortbl') return;
    // A font name in the font table is in that font's own character set.
    const set = st.dest === 'fonttbl' ? (fontSets.has(fontNo) ? fontSets.get(fontNo)! : codepage) : currentSet();
    const decoder = set ? decoderFor(set) : null;
    if (decoder) {
      addText(decoder.decode(Uint8Array.from(bytes)));
      return;
    }
    // No decoder: the plain ASCII letters are kept, the others are said (wrong letters would be worse).
    if (bytes.some(b => b >= 0x80)) dropped.add(`letters in a character set this browser cannot read (${set ?? `code page ${codepageNo}`}); they are left out`);
    let ascii = '';
    for (const b of bytes) if (b < 0x80) ascii += String.fromCharCode(b);
    addText(ascii);
  };
  /** True when the bytes waiting end with the first half of a two-byte letter (its second half may be written as is). */
  const halfLetter = (): boolean => {
    const set = st.dest === 'fonttbl' ? (fontSets.has(fontNo) ? fontSets.get(fontNo)! : codepage) : currentSet();
    const lead = set ? LEAD_BYTE[set] : undefined;
    if (!lead || !pending.length) return false;
    let k = 0;
    while (k < pending.length) k += lead(pending[k]) ? 2 : 1;
    return k > pending.length;
  };
  const paraAttrs = (): Record<string, unknown> => {
    const s = STYLES.normal;
    const a: Record<string, unknown> = { style: 'normal' };
    if (para.align) a.align = para.align;
    if (para.sb / 20 !== s.before) a.before = spacePt(para.sb / 20);
    if (para.sa / 20 !== s.after) a.after = spacePt(para.sa / 20);
    if (para.sl > 0 && para.slmult) {
      const line = Math.round((para.sl / 240) * 100) / 100;
      if (line !== s.line && line >= 0.5 && line <= 5) a.line = line;
    } else if (para.sl === 0 && s.line !== 1) a.line = 1;
    if (!para.list) {
      if (para.li > 0) a.indent = para.li / 20;
      if (para.fi) a.first = para.fi / 20;
    }
    return a;
  };
  /** Closes a table that has rows when a paragraph outside it starts. */
  const closeTable = (): void => {
    if (!tableRows.length) return;
    const widest = Math.max(0, ...tableRows.map(r => r.content!.length));
    // As for Word files: padding rows to the widest could make millions of cells from a small file.
    if (widest > 63 || tableRows.length * widest > 40000) throw new RtfProblem('This RTF file has a table bigger than Write opens (more than 63 columns or 40,000 cells). Nothing was changed.');
    for (const r of tableRows) while (r.content!.length < widest) r.content!.push({ type: 'table_cell', attrs: { colspan: 1, rowspan: 1, colwidth: null, background: null }, content: [{ type: 'paragraph' }] });
    // A cell joined to the one above it is part of that cell, as Word shows it: the top cell reaches down one more row.
    const owner: Array<NodeJSON | undefined> = [];
    for (const r of tableRows) {
      const kept: NodeJSON[] = [];
      r.content!.forEach((cell, col) => {
        const mark = cellMerge.get(cell);
        const top = owner[col];
        if (mark === 'joined' && top) {
          top.attrs!.rowspan = Number(top.attrs!.rowspan ?? 1) + 1;
          // Words in a joined cell (Word keeps them) go on at the foot of the top cell.
          const words = cell.content!.filter(b => b.type !== 'paragraph' || b.content?.length);
          if (words.length) top.content!.push(...words);
          return;
        }
        owner[col] = mark === 'first' ? cell : undefined;
        kept.push(cell);
      });
      r.content = kept;
    }
    cellMerge.clear();
    blocks.push({ type: 'table', attrs: { borders: true }, content: tableRows });
    tableRows = [];
  };
  const endParagraph = (): void => {
    flushBytes();
    const node: NodeJSON = runs.length ? { type: 'paragraph', attrs: paraAttrs(), content: runs } : { type: 'paragraph', attrs: paraAttrs() };
    runs = [];
    const mark = listMark.trim();
    listMark = '';
    if (para.inTable) {
      cellBlocks.push(node);
      return;
    }
    closeTable();
    if (para.list || mark) {
      // Bullets and numbers: the mark WordPad and Word write before the text says which (a digit or letter: numbered),
      // and how a numbered list counts (1. a) (iv) C.), kept as the editor's own kinds and shapes.
      const ordered = /^[(]?[0-9a-zA-Z]+[.)]/.test(mark);
      const kind = ordered ? 'ordered_list' : 'bullet_list';
      const num = ordered ? readListMark(mark) : null;
      const counting = num ? { order: num.order, ...(num.kind !== 'decimal' ? { kind: num.kind } : {}), ...(num.shape !== 'dot' ? { shape: num.shape } : {}) } : null;
      const last = blocks[blocks.length - 1];
      const item: NodeJSON = { type: 'list_item', content: [node] };
      let list = last && last.type === kind ? last : null;
      // A deeper level goes inside the last item of the list above it.
      for (let d = 0; list && d < para.level; d++) {
        const lastItem: NodeJSON | undefined = list.content![list.content!.length - 1];
        // A level skipped (level 0, then 2): the list just made has no item yet, so the item goes in it.
        if (!lastItem) break;
        const inner: NodeJSON | undefined = lastItem.content![lastItem.content!.length - 1];
        if (inner && inner.type === kind) list = inner;
        else {
          // (Nested, a list of plain numbers says so: by itself a list inside a list counts a. b. c.)
          const made: NodeJSON = kind === 'ordered_list' ? { type: kind, attrs: counting && num ? { ...counting, kind: num.kind } : { order: 1 }, content: [] } : { type: kind, content: [] };
          lastItem.content!.push(made);
          list = made;
        }
      }
      if (list) list.content!.push(item);
      else blocks.push(kind === 'ordered_list' ? { type: kind, attrs: counting ?? { order: Number(/\d+/.exec(mark)?.[0] ?? 1) || 1 }, content: [item] } : { type: kind, content: [item] });
      return;
    }
    blocks.push(node);
  };
  const endCell = (): void => {
    flushBytes();
    if (runs.length || !cellBlocks.length) endParagraph();
    const i = rowCells.length;
    const w = edges[i] !== undefined ? edges[i] - (edges[i - 1] ?? 0) : 0;
    const cell: NodeJSON = { type: 'table_cell', attrs: { colspan: 1, rowspan: 1, colwidth: w > 0 ? [Math.max(20, Math.round(w / 15))] : null, background: null }, content: cellBlocks.length ? cellBlocks : [{ type: 'paragraph' }] };
    const mark = merges[i];
    if (mark) cellMerge.set(cell, mark);
    rowCells.push(cell);
    cellBlocks = [];
  };
  const endRow = (): void => {
    if (cellBlocks.length || runs.length) endCell();
    if (rowCells.length) tableRows.push({ type: 'table_row', content: rowCells });
    rowCells = [];
  };
  const endPicture = (): void => {
    const hex = pict.hex.join('').replace(/[^0-9a-fA-F]/g, '');
    if (pict.kind !== 'png' && pict.kind !== 'jpeg') {
      dropped.add('pictures in a kind Write cannot show (such as WMF or EMF drawings)');
      return;
    }
    const data = new Uint8Array(hex.length >> 1);
    for (let i = 0; i < data.length; i++) data[i] = parseInt(hex.substr(i * 2, 2), 16);
    const id = addPicture(data);
    if (!id) {
      dropped.add(pictureOverSize(data) ? TOO_BIG_PICTURES : 'pictures that could not be read');
      return;
    }
    const w = pict.w ? Math.round(((pict.w / 15) * pict.sx) / 100) : null;
    const h = pict.h ? Math.round(((pict.h / 15) * pict.sy) / 100) : null;
    runs.push({ type: 'image', attrs: { src: id, width: w, height: h, alt: '' } });
  };

  /** What each control word does (one not here may be a symbol, SYMBOLS; any other is passed over). */
  type Ctl = (param: number | null, on: boolean, c: Chars) => void;
  const each = (words: string[], fn: Ctl): Record<string, Ctl> => Object.fromEntries(words.map(w => [w, fn]));
  const CONTROLS: Record<string, Ctl> = {
    ansicpg: (param) => {
      if (param && param > 0) {
        codepageNo = param;
        codepage = codePageLabel(param);
      }
    },
    fcharset: (param) => {
      // A font's own character set (in the font table): 0 (ANSI), 1 (default) and ones not listed follow \ansicpg.
      if (st.dest === 'fonttbl' && param !== null && CHARSETS[param]) fontSets.set(fontNo, CHARSETS[param]);
    },
    cpg: (param) => {
      // A font's own code page, which some files give instead of (or as well as) its character set.
      if (st.dest === 'fonttbl' && param && param > 0) fontSets.set(fontNo, codePageLabel(param));
    },
    deff: (param) => {
      defFont = param ?? 0;
      st.chars.font = defFont;
    },
    uc: (param) => { st.uc = Math.max(0, param ?? 1); },
    u: (param) => {
      flushBytes();
      const code = (param ?? 0) < 0 ? (param ?? 0) + 65536 : param ?? 0;
      addText(String.fromCharCode(code));
      skipChars = st.uc;
    },
    // Paragraphs.
    par: () => { endParagraph(); },
    pard: () => {
      // Word writes \pard inside a list item's number ({\listtext\pard...}): that one belongs to the number only.
      if (st.dest !== 'listmark') para = plainPara();
    },
    ql: () => { para.align = null; },
    qc: () => { para.align = 'center'; },
    qr: () => { para.align = 'right'; },
    ...each(['qj', 'qd'], () => { para.align = 'justify'; }),
    ...each(['li', 'lin'], (param) => { para.li = param ?? 0; }),
    fi: (param) => { para.fi = param ?? 0; },
    sb: (param) => { para.sb = Math.max(0, param ?? 0); },
    sa: (param) => { para.sa = Math.max(0, param ?? 0); },
    sl: (param) => { para.sl = Math.abs(param ?? 0); },
    slmult: (_param, on) => { para.slmult = on; },
    intbl: () => { para.inTable = true; },
    ls: () => { para.list = true; },
    ilvl: (param) => { para.level = Math.max(0, Math.min(8, param ?? 0)); },
    ...each(['pnlvlblt', 'pnlvlbody', 'pnlvlcont'], () => { para.list = true; }),
    line: () => { flushBytes(); if (st.dest === 'text') runs.push({ type: 'hard_break' }); },
    tab: () => { flushBytes(); addText('\t'); },
    page: () => {
      endParagraph();
      closeTable();
      blocks.push({ type: 'page_break' });
    },
    sect: () => { endParagraph(); closeTable(); blocks.push({ type: 'page_break' }); },
    // Tables.
    trowd: () => { edges = []; pendingEdges = []; merges = []; pendingMerges = []; vmerge = null; },
    clvmgf: () => { vmerge = 'first'; },
    clvmrg: () => { vmerge = 'joined'; },
    cellx: (param) => {
      pendingEdges.push(param ?? 0);
      edges = pendingEdges;
      pendingMerges.push(vmerge);
      merges = pendingMerges;
      vmerge = null;
    },
    cell: () => { endCell(); },
    // A cell of a table inside a table cell: Write has no tables inside RTF table cells, so each inner cell's words
    // are a paragraph of their own in the outer cell, not run together with the next.
    nestcell: () => {
      endParagraph();
      dropped.add('tables inside table cells (their cells are shown as lines of the outer cell)');
    },
    row: () => { endRow(); },
    // Characters.
    plain: () => {
      if (st.dest !== 'listmark') st.chars = plainChars(defSize, defFont);
    },
    b: (_param, on, c) => { c.bold = on; },
    i: (_param, on, c) => { c.italic = on; },
    ...each(['ul', 'uld', 'uldb', 'ulw', 'ulth', 'uldash'], (_param, on, c) => { c.underline = on; }),
    ulnone: (_param, _on, c) => { c.underline = false; },
    ...each(['strike', 'striked'], (_param, on, c) => { c.strike = on; }),
    super: (_param, _on, c) => { c.vert = 'super'; },
    sub: (_param, _on, c) => { c.vert = 'sub'; },
    nosupersub: (_param, _on, c) => { c.vert = null; },
    v: (_param, on, c) => { c.hidden = on; },
    f: (param, _on, c) => {
      if (st.dest === 'fonttbl') fontNo = param ?? 0;
      else c.font = param ?? defFont;
    },
    fs: (param, _on, c) => { c.size = Math.max(2, param ?? defSize); },
    cf: (param, _on, c) => { c.colour = param ?? 0; },
    ...each(['highlight', 'cb', 'chcbpat'], (param, _on, c) => { c.highlight = param ?? 0; }),
    red: (param) => { colour.r = param ?? 0; colour.set = true; },
    green: (param) => { colour.g = param ?? 0; colour.set = true; },
    blue: (param) => { colour.b = param ?? 0; colour.set = true; },
    // Pictures.
    pngblip: () => { pict.kind = 'png'; },
    jpegblip: () => { pict.kind = 'jpeg'; },
    ...each(['wmetafile', 'emfblip', 'macpict', 'dibitmap', 'wbitmap'], () => { pict.kind = 'other'; }),
    picwgoal: (param) => { pict.w = param ?? 0; },
    pichgoal: (param) => { pict.h = param ?? 0; },
    picscalex: (param) => { pict.sx = param ?? 100; },
    picscaley: (param) => { pict.sy = param ?? 100; },
  };
  const control = (word: string, param: number | null): void => {
    const on = param === null || param !== 0;
    const run = Object.hasOwn(CONTROLS, word) ? CONTROLS[word] : null;
    if (run) return run(param, on, st.chars);
    // Without this, "pages 3\endash 5" read as "pages 35", and Save wrote that into the new file.
    if (Object.hasOwn(SYMBOLS, word)) {
      flushBytes();
      addText(SYMBOLS[word]);
    }
  };

  /**
   * A control word inside a footnote: only what makes its words (letters, symbols, which font decodes them, hidden
   * text) counts; a paragraph or line break is a space, and nothing changes the paragraph the footnote stands in.
   */
  const noteControl = (word: string, param: number | null): void => {
    if (word === 'par' || word === 'line' || word === 'tab' || word === 'sect' || word === 'page' || word === 'cell' || word === 'row') {
      flushBytes();
      noteText += ' ';
    } else if (word === 'ftnalt') endnote = true;
    else if (word === 'u' || word === 'uc' || word === 'v' || word === 'f' || word === 'plain' || Object.hasOwn(SYMBOLS, word)) control(word, param);
  };

  /** The first control word of a group can make it a destination of its own. */
  const destination = (word: string, starred: boolean): Dest | null => {
    if (word === 'fonttbl') return 'fonttbl';
    if (word === 'colortbl') return 'colortbl';
    if (word === 'pict') return 'pict';
    if (word === 'pntext' || word === 'listtext') return 'listmark';
    if (word === 'shppict') return null;
    // A field's code: read for a link's address (its shown words come after, in \fldrslt).
    if (word === 'fldinst') {
      fieldCode = '';
      return 'fldinst';
    }
    // The words in a text box (inside a shape, whose other parts are skipped): kept, as paragraphs of their own.
    if (word === 'shptxt') return 'text';
    // A footnote: its words become one of Write's footnotes where it stands (an endnote, \ftnalt, is left out).
    if (word === 'footnote') {
      noteText = '';
      endnote = false;
      return 'footnote';
    }
    if (SKIP.has(word)) {
      if (word === 'header' || word === 'footer' || word.startsWith('header') || word.startsWith('footer')) dropped.add('headers and footers');
      if (word === 'annotation') dropped.add('comments');
      if (word === 'object') dropped.add('embedded objects');
      return 'skip';
    }
    return starred ? 'skip' : null;
  };

  let i = 0;
  const n = src.length;
  let groupStart = false;
  let starred = false;
  while (i < n) {
    const ch = src[i];
    if (ch === '{') {
      flushBytes();
      stack.push(st);
      st = { dest: st.dest, chars: { ...st.chars }, uc: st.uc, href: st.href };
      if (stack.length > 2000) throw new RtfProblem('This RTF file is nested too deeply to read.');
      groupStart = true;
      starred = false;
      i++;
      continue;
    }
    if (ch === '}') {
      flushBytes();
      if (st.dest === 'fonttbl' && entry.trim()) {
        fonts.set(fontNo, entry.replace(/;\s*$/, '').trim());
        entry = '';
      }
      if (st.dest === 'pict' && (stack[stack.length - 1]?.dest ?? 'text') !== 'pict') {
        const outer = stack[stack.length - 1];
        if (outer && outer.dest === 'text') {
          const saved = st;
          st = outer;
          endPicture();
          st = saved;
        }
        pict = { kind: '', hex: [], w: 0, h: 0, sx: 100, sy: 100 };
      }
      if (st.dest === 'fldinst' && (stack[stack.length - 1]?.dest ?? 'text') !== 'fldinst') {
        // A link field: its address goes on the field's group, so the shown words (\fldrslt) carry it.
        const outer = stack[stack.length - 1];
        const hl = /^\s*HYPERLINK\s+"([^"]+)"/i.exec(fieldCode);
        if (outer && /^\s*HYPERLINK\b/i.test(fieldCode) && !/\\l\b/.test(fieldCode)) {
          const href = hl ? linkHref(hl[1]) : null;
          if (href) outer.href = href;
          else dropped.add('links to addresses Write does not open (their words are kept)');
        }
        fieldCode = '';
      }
      if (st.dest === 'footnote' && (stack[stack.length - 1]?.dest ?? 'text') !== 'footnote') {
        const outer = stack[stack.length - 1];
        if (endnote) dropped.add('endnotes');
        else if (outer && outer.dest === 'text') runs.push({ type: 'footnote', attrs: { text: noteText.replace(/\s+/g, ' ').trim(), id: 0 } });
        noteText = '';
        endnote = false;
      }
      st = stack.pop() ?? st;
      groupStart = false;
      i++;
      continue;
    }
    if (ch === '\\') {
      const next = src[i + 1] ?? '';
      if (next === '\'') {
        const hex = src.substr(i + 2, 2);
        i += 4;
        if (skipChars > 0) {
          skipChars--;
          continue;
        }
        if (st.dest === 'pict') continue;
        pending.push(parseInt(hex, 16) || 0);
        continue;
      }
      if (/[a-zA-Z]/.test(next)) {
        let j = i + 1;
        while (j < n && /[a-zA-Z]/.test(src[j]) && j - i < 40) j++;
        const word = src.slice(i + 1, j);
        let k = j;
        if (src[k] === '-' || /[0-9]/.test(src[k] ?? '')) {
          k++;
          while (k < n && /[0-9]/.test(src[k]) && k - j < 12) k++;
        }
        const param = k > j ? Number(src.slice(j, k)) : null;
        if (src[k] === ' ') k++;
        i = k;
        if (word !== 'u' && word !== 'bin') flushBytes();
        if (groupStart) {
          const d = destination(word, starred);
          groupStart = false;
          if (d) {
            st.dest = d;
            if (d === 'colortbl') colour = { r: 0, g: 0, b: 0, set: false };
            if (d === 'pict') pict = { kind: '', hex: [], w: 0, h: 0, sx: 100, sy: 100 };
            if (d !== 'pict' && d !== 'fonttbl' && d !== 'colortbl') continue;
          }
        }
        if (word === 'bin' && param) {
          // Raw bytes inside a picture: skipped (pictures written as hex are read). A negative count (a damaged or
          // crafted file) would move the reading back and loop for ever, so only a count forward is followed.
          if (param > 0) i += Math.min(param, n - i);
          continue;
        }
        if (st.dest === 'skip') continue;
        if (st.dest === 'footnote') {
          noteControl(word, param);
          continue;
        }
        control(word, param);
        continue;
      }
      // Control symbols.
      i += 2;
      if (next === '*') {
        starred = true;
        continue;
      }
      if (st.dest === 'skip') continue;
      if ((next === '\\' || next === '{' || next === '}') && halfLetter()) {
        pending.push(next.charCodeAt(0));
        continue;
      }
      flushBytes();
      if (next === '\\' || next === '{' || next === '}') addText(next);
      else if (next === '~') addText(' ');
      else if (next === '_') addText('‑');
      else if (next === '\n' || next === '\r') {
        if (st.dest === 'footnote') noteText += ' ';
        else endParagraph();
      }
      continue;
    }
    // Plain text (line breaks in the file itself mean nothing).
    if (ch === '\r' || ch === '\n') {
      i++;
      continue;
    }
    groupStart = false;
    if (skipChars > 0) {
      skipChars--;
      i++;
      continue;
    }
    // The second half of a two-byte letter may be written as the plain character it is (\'82A).
    if (halfLetter()) {
      pending.push(src.charCodeAt(i));
      i++;
      continue;
    }
    if (st.dest === 'pict') {
      let j = i;
      while (j < n && src[j] !== '\\' && src[j] !== '{' && src[j] !== '}') j++;
      pict.hex.push(src.slice(i, j));
      i = j;
      continue;
    }
    if (st.dest === 'colortbl') {
      if (ch === ';') {
        colours.push(colour.set ? `#${[colour.r, colour.g, colour.b].map(v => Math.min(255, v).toString(16).padStart(2, '0')).join('')}` : '');
        colour = { r: 0, g: 0, b: 0, set: false };
      }
      i++;
      continue;
    }
    let j = i;
    while (j < n && src[j] !== '\\' && src[j] !== '{' && src[j] !== '}' && src[j] !== '\r' && src[j] !== '\n') j++;
    flushBytes();
    if (st.dest !== 'skip') addText(src.slice(i, j));
    i = j;
  }
  flushBytes();
  if (runs.length) endParagraph();
  if (rowCells.length || cellBlocks.length) endRow();
  closeTable();
  return { doc: { type: 'doc', content: blocks.length ? blocks : [{ type: 'paragraph' }] }, dropped: [...dropped] };
}
