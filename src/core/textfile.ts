// How a file's bytes are read as text: which encoding (UTF-8, UTF-16 with or without its mark, Windows-1252), and
// whether they are text at all. Shared by every app that opens text files (Light Notes, Notepad Pro, Reader), so each
// reads a file's letters the same way.

/** Does the file start with the invisible mark (a BOM) some programs put at the start of UTF-8? */
export const hasBom = (bytes: Uint8Array) => bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;

/** How a file's letters are stored. Windows Notepad's "Unicode" is UTF-16 LE with its mark; "ANSI" is Windows-1252. */
export type Encoding = 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1252';
export const ENCODING_NAMES: Record<Encoding, string> = { 'utf-8': 'UTF-8', 'utf-16le': 'UTF-16 LE', 'utf-16be': 'UTF-16 BE', 'windows-1252': 'Windows-1252' };

/** A file read as text: the text as stored (endings not yet changed), how it was stored, and whether it had the mark. */
export interface DecodedFile {
  text: string;
  encoding: Encoding;
  bom: boolean;
  /** A UTF-8 file with this many stray bytes that are not UTF-8: each was read as a Western (Windows-1252) letter. */
  strays?: number;
  /** A UTF-8 file that ends part-way through a letter: that letter is shown as "\ufffd". */
  cut?: boolean;
}

/** How long the UTF-8 letter starting at bytes[i] is (2 to 4), or 0 if it is not a whole, valid one; -1 if the file ends inside it. */
function utf8Letter(bytes: Uint8Array, i: number): number {
  const b = bytes[i];
  const len = b >= 0xc2 && b <= 0xdf ? 2 : b >= 0xe0 && b <= 0xef ? 3 : b >= 0xf0 && b <= 0xf4 ? 4 : 0;
  if (!len) return 0;
  for (let k = 1; k < len; k++) {
    if (i + k >= bytes.length) return -1;
    const c = bytes[i + k];
    // The second byte's range is narrower after some first bytes (no overlong forms, no UTF-16 halves, nothing past U+10FFFF).
    const lo = k === 1 && b === 0xe0 ? 0xa0 : k === 1 && b === 0xf0 ? 0x90 : 0x80;
    const hi = k === 1 && b === 0xed ? 0x9f : k === 1 && b === 0xf4 ? 0x8f : 0xbf;
    if (c < lo || c > hi) return 0;
  }
  return len;
}

/**
 * Bytes that are mostly UTF-8 but not all: at least one whole UTF-8 letter of two or more bytes, and no more stray bytes
 * than such letters. Each stray byte is read as its Western (Windows-1252) letter; a letter cut short by the end of the
 * file is shown as "\ufffd". Null when the bytes are not like that (a Western file has far more strays than pairs).
 */
export function mostlyUtf8(bytes: Uint8Array): { text: string; strays: number; cut: boolean } | null {
  const western = new TextDecoder('windows-1252');
  const utf8 = new TextDecoder('utf-8');
  const parts: string[] = [];
  let letters = 0;
  let strays = 0;
  let cut = false;
  let from = 0;
  for (let i = 0; i < bytes.length; ) {
    if (bytes[i] < 0x80) {
      i++;
      continue;
    }
    const len = utf8Letter(bytes, i);
    if (len > 0) {
      letters++;
      i += len;
      continue;
    }
    parts.push(utf8.decode(bytes.subarray(from, i)));
    if (len < 0) {
      cut = true;
      parts.push('\ufffd');
      from = i = bytes.length;
      break;
    }
    strays++;
    // Five bytes have no Western letter (and stand for control letters if read so): shown as "\ufffd".
    const b = bytes[i];
    parts.push(b === 0x81 || b === 0x8d || b === 0x8f || b === 0x90 || b === 0x9d ? '\ufffd' : western.decode(bytes.subarray(i, i + 1)));
    from = ++i;
  }
  if (letters === 0 || strays > letters || (strays === 0 && !cut)) return null;
  parts.push(utf8.decode(bytes.subarray(from)));
  return { text: parts.join(''), strays, cut };
}


/** Does the text hold control letters text never has (NUL and the like; tab, line ends, form feed and Escape are fine)? */
export const hasControlBytes = (text: string) => /[\0-\x08\x0e-\x1a\x1c-\x1f]/.test(text);

/** UTF-16 written with no mark (at least a quarter NULs, and it reads as clean text that way), or null. */
export function utf16WithoutMark(bytes: Uint8Array): 'utf-16le' | 'utf-16be' | null {
  let nul = 0;
  for (const b of bytes) if (b === 0) nul++;
  if (bytes.length === 0 || bytes.length % 2 !== 0 || nul * 4 < bytes.length) return null;
  for (const encoding of ['utf-16le', 'utf-16be'] as const) {
    try {
      if (!hasControlBytes(new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes))) return encoding;
    } catch {
      // not that one
    }
  }
  return null;
}

/** More than one letter in ten is a control letter: binary, not text. */
export function mostlyControl(text: string): boolean {
  let control = 0;
  for (let i = 0; i < text.length; i++) if (hasControlBytes(text[i])) control++;
  return control * 10 > text.length;
}

/**
 * The bytes as text, or null when they are not text. UTF-8 first (with or without its mark); a UTF-16 mark means
 * UTF-16; bytes that are not UTF-8 but read as Western text with no NULs or stray control bytes are Windows-1252.
 */
export function decodeFile(bytes: Uint8Array): DecodedFile | null {
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
    const encoding: Encoding = bytes[0] === 0xff ? 'utf-16le' : 'utf-16be';
    try {
      const text = new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes.subarray(2));
      return hasControlBytes(text) ? null : { text, encoding, bom: true };
    } catch {
      return null;
    }
  }
  const bom = hasBom(bytes);
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!hasControlBytes(text)) return { text, encoding: 'utf-8', bom };
    // Valid UTF-8 full of NULs: Windows "Unicode" (UTF-16) saved with no mark, read as such; binary is not text. A
    // stray control letter or two in real text is left alone.
    const wide = bom ? null : utf16WithoutMark(bytes);
    if (wide) return { text: new TextDecoder(wide, { fatal: true, ignoreBOM: true }).decode(bytes), encoding: wide, bom: false };
    // Binary needs a fair number of them, so a short text with a stray NUL still opens.
    let control = 0;
    for (let i = 0; i < text.length; i++) if (hasControlBytes(text[i])) control++;
    return control >= 16 && control * 10 > text.length ? null : { text, encoding: 'utf-8', bom };
  } catch {
    // Mostly UTF-8, with a stray Western byte or two (pasted in by an older program) or cut short mid-letter: read as UTF-8,
    // so the file's own accents are right, and the strays as Western letters. The app says so on opening.
    const most = mostlyUtf8(bom ? bytes.subarray(3) : bytes);
    if (most && !hasControlBytes(most.text)) return { text: most.text, encoding: 'utf-8', bom, ...(most.strays ? { strays: most.strays } : {}), ...(most.cut ? { cut: true } : {}) };
    if (bom) return null;
  }
  // Not UTF-8: Western text from an older program (accents and € as one byte each), unless it holds bytes text never has.
  for (const b of bytes) {
    if (b < 9 || (b >= 0x0e && b < 0x20 && b !== 0x1b) || b === 0x81 || b === 0x8d || b === 0x8f || b === 0x90 || b === 0x9d) return null;
  }
  return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'windows-1252', bom: false };
}

/** What to tell the person about a mostly-UTF-8 file on opening, or null when it was all UTF-8 (or not UTF-8 at all). */
export function strayNote(file: { strays?: number; cut?: boolean }): string | null {
  const notes: string[] = [];
  const n = file.strays ?? 0;
  if (n) notes.push(`Most of this file is UTF-8 text, but ${n === 1 ? '1 byte in it is' : `${n} bytes in it are`} not, so ${n === 1 ? 'it was' : 'they were'} read as Western (Windows-1252) letters. Saving writes ${n === 1 ? 'it' : 'them'} as UTF-8.`);
  if (file.cut) notes.push('The file ends part-way through a letter (it may have been cut short): that letter shows as \ufffd.');
  return notes.length ? notes.join(' ') : null;
}
