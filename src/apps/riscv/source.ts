// The RISC-V Studio's program text outside the editor: how a file's lines end and whether it starts with a byte-order
// mark (kept, so Save changes only what was typed), and indenting or outdenting the lines a selection covers.

export type Eol = '\n' | '\r\n' | '\r';

/** A program file's text with its lines ending in "\n" for the editor, and how the file had them. Null: not UTF-8. */
export function readSource(bytes: Uint8Array): { text: string; eol: Eol; bom: boolean } | null {
  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  let raw: string;
  try {
    raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bom ? bytes.subarray(3) : bytes);
  } catch {
    return null;
  }
  // The ending most of its lines have (a file of one line, or of mixed ones, is saved with that one throughout).
  let crlf = 0;
  let lf = 0;
  let cr = 0;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c === 13) {
      if (raw.charCodeAt(i + 1) === 10) {
        crlf++;
        i++;
      } else cr++;
    } else if (c === 10) lf++;
  }
  const eol: Eol = crlf > lf && crlf >= cr ? '\r\n' : cr > lf && cr > crlf ? '\r' : '\n';
  return { text: raw.replace(/\r\n?/g, '\n'), eol, bom };
}

/** The bytes Save writes: the editor's text with the file's own line ending and byte-order mark. */
export function sourceBytes(text: string, eol: Eol, bom: boolean): Uint8Array {
  const body = new TextEncoder().encode(eol === '\n' ? text : text.replace(/\n/g, eol));
  if (!bom) return body;
  const out = new Uint8Array(body.length + 3);
  out.set([0xef, 0xbb, 0xbf]);
  out.set(body, 3);
  return out;
}

/**
 * Tab (or Shift+Tab) over a selection of more than one line: every line it covers moves right by `width` spaces, or
 * left by up to that many (a tab counts as a full step). A line the selection only reaches the start of is left out.
 * The lines to replace (from, to), their new text, and the selection over them afterwards. Null: one line only.
 */
export function indentLines(value: string, start: number, end: number, outdent: boolean, width = 8): { from: number; to: number; text: string; selStart: number; selEnd: number } | null {
  if (start === end || !value.slice(start, end).includes('\n')) return null;
  const from = value.lastIndexOf('\n', start - 1) + 1;
  const last = value[end - 1] === '\n' ? end - 1 : end;
  let to = value.indexOf('\n', last);
  if (to < 0) to = value.length;
  const pad = ' '.repeat(width);
  const lines = value.slice(from, to).split('\n').map(line => {
    if (!outdent) return line.length ? pad + line : line;
    if (line.startsWith('\t')) return line.slice(1);
    let n = 0;
    while (n < width && line[n] === ' ') n++;
    return line.slice(n);
  });
  const text = lines.join('\n');
  return { from, to, text, selStart: from, selEnd: from + text.length };
}
