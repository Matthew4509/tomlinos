// Light Code's file text: what it reads from a file's bytes and the bytes it writes back. The line-ending and
// control-letter sums are Light Notes' own (../notepad/text.ts), so both editors keep a file's bytes the same way.
import { detectEol, fileBytes, hasBom, hasControlBytes, keptEndings, lineEndings, toBox, withEndings, type Eol } from '../notepad/text.ts';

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
  /** Null when every line ends the same way. */
  mixed: Mixed | null;
  /** Why the bytes may not be text (asked about before opening), or null. */
  odd: 'utf-16' | 'binary' | null;
}

/**
 * Why bytes that read as UTF-8 may still not be text: Windows "Unicode" (UTF-16) written without its mark is valid UTF-8
 * full of NULs, and so is some binary. A single NUL in a text file is left alone.
 */
export function oddBytes(bytes: Uint8Array, text: string): CodeFile['odd'] {
  if (!hasControlBytes(text)) return null;
  let nul = 0;
  for (const b of bytes) if (b === 0) nul++;
  if (bytes.length % 2 === 0 && nul * 4 >= bytes.length) {
    for (const encoding of ['utf-16le', 'utf-16be']) {
      try {
        if (!hasControlBytes(new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes))) return 'utf-16';
      } catch {
        // not that one
      }
    }
  }
  let control = 0;
  for (let i = 0; i < text.length; i++) if (hasControlBytes(text[i])) control++;
  return control * 10 > text.length ? 'binary' : null;
}

/** The file's bytes read as Light Code's text, or null when they are not UTF-8. */
export function readCodeFile(bytes: Uint8Array): CodeFile | null {
  let raw: string;
  try {
    raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  const text = toBox(raw);
  const ends = lineEndings(raw);
  return { text, eol: detectEol(raw, '\n'), bom: hasBom(bytes), mixed: ends ? { text, ends } : null, odd: oddBytes(bytes, raw) };
}

/** Each "\n" of the editor's text as it is written: kept from the file when it had mixed endings, otherwise `eol`. */
export function savedEndings(text: string, eol: Eol, mixed: Mixed | null): Eol[] | null {
  return mixed ? keptEndings(text, mixed.text, mixed.ends, eol) : null;
}

/** The bytes Save writes. */
export function codeFileBytes(text: string, eol: Eol, bom: boolean, ends: Eol[] | null): Uint8Array {
  return ends ? fileBytes(withEndings(text, ends, eol), '\n', bom) : fileBytes(text, eol, bom);
}
