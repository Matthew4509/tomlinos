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
    if (bom) return null;
  }
  // Not UTF-8: Western text from an older program (accents and € as one byte each), unless it holds bytes text never has.
  for (const b of bytes) {
    if (b < 9 || (b >= 0x0e && b < 0x20 && b !== 0x1b) || b === 0x81 || b === 0x8d || b === 0x8f || b === 0x90 || b === 0x9d) return null;
  }
  return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'windows-1252', bom: false };
}
