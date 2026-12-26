// Light Code's file text: what it reads from a file's bytes and the bytes it writes back. The line-ending and
// control-letter sums are Light Notes' own (../notepad/text.ts), so both editors keep a file's bytes the same way.
import {
  cannotHold, decodeFile, detectEol, encodeFile, ENCODING_NAMES, fileBytes, hasBom, hasControlBytes, keptEndings, lineEndings, mostlyControl, toBox, toFile, utf16WithoutMark,
  withEndings, type Encoding, type Eol,
} from '../notepad/text.ts';

/** A file with mixed line endings: the editor text it was opened (or last saved) with, and each line's own ending. */
export interface Mixed {
  text: string;
  ends: Eol[];
}

export interface CodeFile {
  /** The text as the editor holds it (every ending "\n"). */
  text: string;
  /** The ending most lines use: lines the person adds get it. */
  eol: Eol;
  bom: boolean;
  /** How the file is stored: UTF-8, or UTF-16 or Windows-1252 from older programs (saved back the same way). */
  encoding: Encoding;
  /** Null when every line ends the same way. */
  mixed: Mixed | null;
  /** Why the bytes may not be text (asked about before opening), or null. */
  odd: 'utf-16' | 'binary' | null;
  /** A UTF-8 file with this many stray bytes read as Western letters (said on opening). */
  strays?: number;
  /** A UTF-8 file that ends part-way through a letter (said on opening). */
  cut?: boolean;
}

/**
 * Why bytes that read as UTF-8 may still not be text: Windows "Unicode" (UTF-16) written without its mark is valid UTF-8
 * full of NULs, and so is some binary. A single NUL in a text file is left alone.
 */
export function oddBytes(bytes: Uint8Array, text: string): CodeFile['odd'] {
  if (!hasControlBytes(text)) return null;
  if (utf16WithoutMark(bytes)) return 'utf-16';
  return mostlyControl(text) ? 'binary' : null;
}

/**
 * The file's bytes read as Light Code's text, or null when they are not text. UTF-8 first (but UTF-16 with no mark, which
 * also reads as UTF-8, as UTF-16); failing that, a UTF-16 file with its mark (Windows Notepad's "Unicode") or Western
 * text from an older program, read as Light Notes reads them.
 */
export function readCodeFile(bytes: Uint8Array): CodeFile | null {
  let raw: string;
  let encoding: Encoding = 'utf-8';
  let bom: boolean;
  let strays = 0;
  let cut = false;
  try {
    raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    bom = hasBom(bytes);
    // Windows "Unicode" (UTF-16) saved with no mark is valid UTF-8 full of NULs: read as UTF-16, as Light Notes reads it
    // (and saved back the same way, with no mark), not as letters with a NUL between each.
    const wide = !bom && hasControlBytes(raw) ? utf16WithoutMark(bytes) : null;
    if (wide) {
      raw = new TextDecoder(wide, { fatal: true, ignoreBOM: true }).decode(bytes);
      encoding = wide;
    }
  } catch {
    const file = decodeFile(bytes);
    if (!file) return null;
    ({ text: raw, encoding, bom } = file);
    strays = file.strays ?? 0;
    cut = !!file.cut;
  }
  const text = toBox(raw);
  const ends = lineEndings(raw);
  return { text, eol: detectEol(raw, '\n'), bom, encoding, mixed: ends ? { text, ends } : null, odd: encoding === 'utf-8' ? oddBytes(bytes, raw) : null, ...(strays ? { strays } : {}), ...(cut ? { cut } : {}) };
}

/** Each "\n" of the editor's text as it is written: kept from the file when it had mixed endings, otherwise `eol`. */
export function savedEndings(text: string, eol: Eol, mixed: Mixed | null): Eol[] | null {
  return mixed ? keptEndings(text, mixed.text, mixed.ends, eol) : null;
}

/** The encoding Save writes `text` in: the file's own, or UTF-8 for Western text that holds a letter Windows-1252 has no byte for. */
export function writtenEncoding(text: string, encoding: Encoding): Encoding {
  return encoding === 'windows-1252' && cannotHold(text, encoding) !== null ? 'utf-8' : encoding;
}

/** The encoding as the status bar names it: a UTF-8 file's invisible mark (BOM) is shown, and a UTF-16 file without one. */
export function encodingLabel(encoding: Encoding, bom: boolean): string {
  if (encoding === 'utf-8') return bom ? 'UTF-8 with BOM' : 'UTF-8';
  if (encoding === 'windows-1252') return ENCODING_NAMES[encoding];
  return bom ? ENCODING_NAMES[encoding] : `${ENCODING_NAMES[encoding]} without BOM`;
}

/** The bytes Save writes. */
export function codeFileBytes(text: string, eol: Eol, bom: boolean, ends: Eol[] | null, encoding: Encoding = 'utf-8'): Uint8Array {
  // Western text that now holds a letter Windows-1252 has no byte for is written as UTF-8, so no letter is lost.
  if (encoding !== 'utf-8' && writtenEncoding(text, encoding) === encoding) {
    return encodeFile(ends ? withEndings(text, ends, eol) : toFile(text, eol), encoding, bom);
  }
  const utf8Bom = encoding === 'utf-8' ? bom : false;
  return ends ? fileBytes(withEndings(text, ends, eol), '\n', utf8Bom) : fileBytes(text, eol, utf8Bom);
}

/**
 * The number of bytes codeFileBytes writes, worked out without making them (the status bar asks on every key). The
 * text comes in pieces, each "\n" a line ending written as `eol`. UTF-16 is two bytes a letter (four for an emoji) and
 * a two-byte mark; Windows-1252 one byte a letter, or UTF-8 with no mark if a letter has no byte there; UTF-8 a three-byte mark.
 */
export function codeFileSize(pieces: Iterable<string>, eol: Eol, bom: boolean, encoding: Encoding = 'utf-8'): number {
  let units = 0;
  let utf8 = 0;
  let ends = 0;
  let fits1252 = encoding === 'windows-1252';
  for (const t of pieces) {
    if (fits1252 && cannotHold(t, 'windows-1252') !== null) fits1252 = false;
    for (let i = 0; i < t.length; i++) {
      const c = t.charCodeAt(i);
      if (c === 10) {
        ends++;
        continue;
      }
      units++;
      if (c < 0x80) utf8 += 1;
      else if (c < 0x800) utf8 += 2;
      else if (c >= 0xd800 && c < 0xdc00 && (t.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
        utf8 += 4;
        units++;
        i++;
      } else utf8 += 3;
    }
  }
  if (encoding === 'utf-16le' || encoding === 'utf-16be') return (bom ? 2 : 0) + 2 * (units + ends * eol.length);
  if (fits1252) return units + ends * eol.length;
  return (encoding === 'utf-8' && bom ? 3 : 0) + utf8 + ends * eol.length;
}
