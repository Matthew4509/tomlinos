// Reads an email as it arrives from the server: headers (with their encoded words), addresses, quoted-printable and
// base64 bodies, character sets, and multipart messages with attachments. Our own code; no browser needed, so it is
// tested in Node. Caps keep a hostile message from making it work forever: 12 levels of parts, 2,000 parts in all
// (parts past that are counted, so the reader can say some were left out).

export interface Address {
  name: string;
  email: string;
}

export interface Attachment {
  name: string;
  type: string;
  data: Uint8Array;
  /** Content-ID, for pictures an HTML body shows with cid: */
  cid: string | null;
  inline: boolean;
}

export interface Message {
  subject: string;
  from: Address[];
  to: Address[];
  cc: Address[];
  /** Only a draft carries one: a message that arrives never names who had a blind copy. */
  bcc: Address[];
  replyTo: Address[];
  date: Date | null;
  messageId: string;
  /** The message this one answers (kept so a draft opened again still answers it). */
  inReplyTo: string;
  references: string;
  text: string | null;
  html: string | null;
  attachments: Attachment[];
  /** Parts past the cap (or nested too deep) that were not read; 0 when the whole message was. */
  partsLeftOut?: number;
}

const MAX_DEPTH = 12;
const MAX_PARTS = 2000;

/** Bytes to a "binary string" (one character per byte), which is how mail is split and scanned. */
export function binary(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return out;
}
export function bytesOf(bin: string): Uint8Array {
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i) & 255;
  return out;
}

/** Text in a named character set; an unknown set is read as Windows Latin-1, which never fails. */
export function decodeCharset(bytes: Uint8Array, charset: string): string {
  const cs = (charset || 'utf-8').trim().toLowerCase().replace(/^["']|["']$/g, '');
  // Plain ASCII (also what a part with no charset is taken to be) holding 8-bit bytes is read as UTF-8 when it is
  // valid UTF-8, else as Windows Latin-1, as Thunderbird reads it.
  const ascii = cs === 'us-ascii' || cs === 'ascii';
  const tries = [ascii ? 'utf-8' : cs, 'windows-1252'];
  for (const c of tries) {
    try {
      return new TextDecoder(c, { fatal: ascii && c === 'utf-8' }).decode(bytes);
    } catch {
      // Not a set the browser knows; try the next.
    }
  }
  return binary(bytes);
}

export function decodeQP(bin: string, header = false): string {
  let s = header ? bin.replace(/_/g, ' ') : bin;
  // A soft line break may have blanks after the "=" that a mail server added on the way.
  s = s.replace(/=[ \t]*\r?\n/g, '');
  return s.replace(/=([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
}

/**
 * Base64 to a binary string. Stray characters are dropped; a run that ends in padding ("=") is decoded on its own,
 * so a part padded on every line still comes out whole; one odd character at the end is dropped rather than the lot.
 */
export function decodeBase64(bin: string): string {
  let out = '';
  for (const run of bin.replace(/[^A-Za-z0-9+/=]/g, '').match(/[A-Za-z0-9+/]+=*/g) ?? []) {
    const clean = run.replace(/=+$/, '');
    const whole = clean.length % 4 === 1 ? clean.slice(0, -1) : clean;
    try {
      out += atob(whole + '='.repeat((4 - (whole.length % 4)) % 4));
    } catch {
      // Not base64 at all: this run gives nothing, the rest still counts.
    }
  }
  return out;
}

/**
 * "=?UTF-8?B?...?=" and friends in a header, decoded. Spaces between two encoded words are dropped (RFC 2047), and
 * words that touch and share a character set are decoded as one: a letter's bytes may be split across two words.
 */
export function decodeWords(value: string): string {
  // A header line is at most 998 letters by the standard; a crafted one of megabytes is cut, so the patterns below
  // cannot run away on it.
  if (value.length > 64 * 1024) value = value.slice(0, 64 * 1024);
  const word = /=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?=/g;
  const joined = value.replace(/(=\?[^?\s]+\?[BbQq]\?[^?\s]*\?=)\s+(?==\?)/g, '$1');
  let out = '';
  let at = 0;
  let run: { charset: string; bin: string } | null = null;
  const flush = () => {
    if (run) out += decodeCharset(bytesOf(run.bin), run.charset);
    run = null;
  };
  for (const m of joined.matchAll(word)) {
    const [whole, charsetRaw, enc, text] = m;
    const charset = charsetRaw.split('*')[0];
    const bin = enc.toUpperCase() === 'B' ? decodeBase64(text) : decodeQP(text, true);
    if (m.index !== at || !run || run.charset.toLowerCase() !== charset.toLowerCase()) {
      flush();
      out += joined.slice(at, m.index);
      run = { charset, bin };
    } else run.bin += bin;
    at = m.index + whole.length;
  }
  flush();
  return out + joined.slice(at);
}

/** Header fields, names in lower case, each with every value it had (folded lines joined). */
export function parseHeaders(bin: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const unfolded = bin.replace(/\r?\n[ \t]+/g, ' ');
  for (const line of unfolded.split(/\r?\n/)) {
    const m = /^([!-9;-~]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const name = m[1].toLowerCase();
    // Added to the list in place: copying it for every line made a message with thousands of one header crawl.
    const list = out.get(name);
    if (list) list.push(m[2].trim());
    else out.set(name, [m[2].trim()]);
  }
  return out;
}

const first = (h: Map<string, string[]>, name: string) => h.get(name)?.[0] ?? '';

/**
 * Raw header bytes (a binary string, one character per byte) as text. Raw 8-bit bytes in a header are almost always
 * UTF-8 nowadays; when they are not, Windows Latin-1. A string that already holds text (a character above U+00FF, which
 * no byte can be: the folder list arrives from the server as text) is left as it is, where it used to be read as bytes
 * and "€" became "¬".
 */
function rawText(raw: string): string {
  if (!/[\x80-\xff]/.test(raw) || /[^\x00-\xff]/.test(raw)) return raw;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytesOf(raw));
  } catch {
    return decodeCharset(bytesOf(raw), 'windows-1252');
  }
}

/** Control characters that have no place in a shown header, and the direction-flipping marks that disguise a name. */
const unseen = (s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩]/g, '');

/** Header text as people read it: bytes read as UTF-8 when they are, encoded words decoded. */
export function headerText(raw: string): string {
  return unseen(decodeWords(rawText(raw)));
}

/**
 * "Ann <a@b.c>, "Lee, Bo" <d@e.f>, g@h.i" -> addresses. Group names ("Team: a@b;") are dropped, members kept. The
 * line is split into people BEFORE encoded words are decoded: a name encoded as "support@bank.com <...>," used to
 * come out as a second sender, and Reply went to it.
 */
export function parseAddresses(raw: string): Address[] {
  const text = rawText(raw);
  const out: Address[] = [];
  let cur = '';
  let quoted = false;
  let angle = 0;
  const flush = () => {
    const part = cur.trim().replace(/^[^:<"]*:(?![^<]*>)/, '').replace(/;$/, '').trim();
    cur = '';
    if (!part) return;
    const m = /^(.*?)<([^<>]+)>\s*$/.exec(part);
    if (m) out.push({ name: unseen(decodeWords(m[1].trim().replace(/^"|"$/g, '').replace(/\\(.)/g, '$1'))), email: unseen(m[2].trim()) });
    else if (part.includes('@')) out.push({ name: '', email: unseen(part.replace(/\s*\(.*\)\s*$/, '')) });
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\' && quoted) {
      cur += c + (text[++i] ?? '');
      continue;
    }
    if (c === '"') quoted = !quoted;
    else if (!quoted && c === '<') angle++;
    else if (!quoted && c === '>') angle = Math.max(0, angle - 1);
    if ((c === ',' || c === ';') && !quoted && angle === 0) {
      if (c === ';') cur += c;
      flush();
      continue;
    }
    cur += c;
  }
  flush();
  return out.slice(0, 500);
}

export function showAddress(a: Address): string {
  if (!a.name) return a.email;
  // A name holding a comma (or another mark that splits addresses) is quoted, so "Lee, Bo" stays one person.
  const name = /[,;:"<>@()[\]\\]/.test(a.name) ? `"${a.name.replace(/(["\\])/g, '\\$1')}"` : a.name;
  return `${name} <${a.email}>`;
}

/** "text/plain; charset=utf-8; name*=UTF-8''r%C3%A9sum%C3%A9.pdf" -> type and parameters (RFC 2231 names decoded). */
export function parseContentType(raw: string): { type: string; params: Record<string, string> } {
  const [typePart, ...rest] = splitParams(raw);
  // No prototype: the names come from the sender, and one called __proto__ or constructor must stay a plain name.
  const params: Record<string, string> = Object.create(null);
  const pieces: Record<string, { charset: string; parts: string[] }> = Object.create(null);
  for (const p of rest) {
    const m = /^([^=\s]+)\s*=\s*(.*)$/.exec(p.trim());
    if (!m) continue;
    let name = m[1].toLowerCase();
    let value = m[2].trim();
    // A quoted value ends at its closing quote; a comment in brackets after a value is not part of it.
    if (value.startsWith('"')) value = (/^"((?:[^"\\]|\\.)*)"?/.exec(value)?.[1] ?? '').replace(/\\(.)/g, '$1');
    else value = value.replace(/\s*\([^)]*\)\s*$/, '');
    // RFC 2231: name*0*=UTF-8''abc, name*1*=def, or name*=UTF-8''abc (a lone * means encoded, not numbered)
    const cont = name.includes('*') ? /^([^*]+)(?:\*(\d{1,3}))?(\*)?$/.exec(name) : null;
    if (cont) {
      name = cont[1];
      const entry = (pieces[name] ??= { charset: '', parts: [] });
      let v = value;
      if (cont[3]) {
        const cs = /^([^']*)'[^']*'(.*)$/.exec(v);
        if (cs && (cont[2] === undefined || cont[2] === '0')) {
          entry.charset = cs[1];
          v = cs[2];
        }
        v = v.replace(/%([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
      }
      entry.parts[Number(cont[2] ?? 0)] = v;
      continue;
    }
    params[name] = value;
  }
  for (const [name, e] of Object.entries(pieces)) params[name] = decodeCharset(bytesOf(e.parts.join('')), e.charset || 'utf-8');
  return { type: (typePart || 'text/plain').trim().toLowerCase(), params };
}

function splitParams(raw: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '"' && raw[i - 1] !== '\\') quoted = !quoted;
    if (c === ';' && !quoted) {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
}

function decodeBody(bin: string, encoding: string): string {
  const e = encoding.trim().toLowerCase();
  if (e === 'base64') return decodeBase64(bin);
  if (e === 'quoted-printable') return decodeQP(bin);
  return bin;
}

function splitHead(bin: string): [string, string] {
  // A part with no headers starts with its blank line: all of it is body.
  const bare = /^\r?\n/.exec(bin);
  if (bare) return ['', bin.slice(bare[0].length)];
  const m = /\r?\n\r?\n/.exec(bin);
  return m ? [bin.slice(0, m.index), bin.slice(m.index + m[0].length)] : [bin, ''];
}

/** Reads a whole message. */
export function parseMessage(bytes: Uint8Array): Message {
  const bin = binary(bytes);
  const [headBin] = splitHead(bin);
  const h = parseHeaders(headBin);
  const msg: Message = {
    subject: headerText(first(h, 'subject')),
    from: parseAddresses(first(h, 'from')),
    to: parseAddresses((h.get('to') ?? []).join(', ')),
    cc: parseAddresses((h.get('cc') ?? []).join(', ')),
    bcc: parseAddresses((h.get('bcc') ?? []).join(', ')),
    replyTo: parseAddresses(first(h, 'reply-to')),
    date: parseDate(first(h, 'date')),
    messageId: first(h, 'message-id').trim(),
    inReplyTo: first(h, 'in-reply-to').trim(),
    references: first(h, 'references').trim(),
    text: null,
    html: null,
    attachments: [],
    partsLeftOut: 0,
  };
  let parts = 0;
  const walk = (partBin: string, depth: number) => {
    if (depth > MAX_DEPTH || ++parts > MAX_PARTS) {
      msg.partsLeftOut = (msg.partsLeftOut ?? 0) + 1;
      return;
    }
    const [ph, body] = splitHead(partBin);
    const headers = parseHeaders(ph);
    const ct = parseContentType(first(headers, 'content-type') || 'text/plain; charset=us-ascii');
    const disp = parseContentType(first(headers, 'content-disposition'));
    const encoding = first(headers, 'content-transfer-encoding');
    if (ct.type.startsWith('multipart/')) {
      const boundary = ct.params.boundary;
      if (!boundary) return;
      const marker = `--${boundary}`;
      const pieces = body.split(new RegExp(`(?:^|\\r?\\n)${marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
      for (const piece of pieces.slice(1)) {
        if (piece.startsWith('--')) break;
        walk(piece.replace(/^[ \t]*\r?\n/, ''), depth + 1);
      }
      return;
    }
    // A name in the modern form (filename*=UTF-8''...) is text already (parseContentType decoded it); headerText
    // leaves text alone and decodes the old forms (raw bytes, encoded words).
    const name = headerText(disp.params.filename ?? ct.params.name ?? '');
    const data = decodeBody(body, encoding);
    // The body is the plain and HTML text that is not marked as an attachment; everything else is an attachment.
    // A second plain part (a mailing list's footer, say) is added to the text rather than hidden. A text part with a
    // file name and no disposition at all is a file someone attached (notes.txt), not more of the letter.
    const named = depth > 0 && !!(disp.params.filename ?? ct.params.name);
    const isBody = disp.type !== 'attachment' && !(named && !first(headers, 'content-disposition')) && (ct.type === 'text/plain' || ct.type === 'text/html');
    if (isBody && ct.type === 'text/plain') {
      let text = decodeCharset(bytesOf(data), ct.params.charset ?? 'us-ascii');
      if ((ct.params.format ?? '').toLowerCase() === 'flowed') text = unflow(text, (ct.params.delsp ?? '').toLowerCase() === 'yes');
      msg.text = msg.text === null ? text : `${msg.text}\n\n${text}`;
      return;
    }
    if (isBody && ct.type === 'text/html') {
      // Apple Mail sends a letter with a picture in the middle as HTML, the picture, then more HTML: each later HTML
      // part is more of the letter, added after what came before, not a file.
      const html = decodeCharset(bytesOf(data), ct.params.charset ?? 'us-ascii');
      msg.html = msg.html === null ? html : `${msg.html}\n${/<body[^>]*>([\s\S]*?)(?:<\/body>|$)/i.exec(html)?.[1] ?? html}`;
      return;
    }
    const cid = first(headers, 'content-id').replace(/^<|>$/g, '') || null;
    const ext = ct.type === 'message/rfc822' ? '.eml' : '';
    msg.attachments.push({
      name: (name || (cid ? `picture-${msg.attachments.length + 1}` : `attachment-${msg.attachments.length + 1}`) + (name ? '' : ext)).replace(/[\\/\u0000-\u001f]/g, '_').slice(0, 200),
      type: ct.type,
      data: bytesOf(data),
      cid,
      inline: disp.type === 'inline' || (!!cid && disp.type !== 'attachment'),
    });
  };
  walk(bin, 0);
  return msg;
}

/**
 * "format=flowed" text (RFC 3676) joined back into its paragraphs: a line ending in a space was wrapped by the sender
 * and runs on into the next line of the same quote depth. A leading space put in front for sending is taken off, and
 * the signature line "-- " is left alone. With delsp=yes the space at the wrap is the sender's, so it goes too.
 */
function unflow(text: string, delsp: boolean): string {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const out: string[] = [];
  let open: { depth: number; line: string } | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const depth = /^>*/.exec(raw)![0].length;
    let line = raw.slice(depth);
    if (line.startsWith(' ')) line = line.slice(1);
    const soft = line.endsWith(' ') && line !== '-- ';
    if (open && open.depth === depth) open.line += line;
    else {
      if (open) out.push('>'.repeat(open.depth) + (open.depth ? ' ' : '') + open.line);
      open = { depth, line };
    }
    if (soft) {
      if (delsp) open.line = open.line.slice(0, -1);
    } else {
      out.push('>'.repeat(open.depth) + (open.depth ? ' ' : '') + open.line);
      open = null;
    }
  }
  if (open) out.push('>'.repeat(open.depth) + (open.depth ? ' ' : '') + open.line);
  return out.join(nl);
}

export function parseDate(raw: string): Date | null {
  if (!raw) return null;
  const d = new Date(raw.replace(/\s*\([^)]*\)\s*$/, ''));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** For the message list: from, subject and date from the header lines the server sends. */
export function summary(headBin: string): { from: Address[]; to: Address[]; subject: string; date: Date | null; messageId: string; attachment: boolean } {
  const h = parseHeaders(headBin);
  const ct = parseContentType(first(h, 'content-type'));
  return {
    from: parseAddresses(first(h, 'from')),
    to: parseAddresses((h.get('to') ?? []).join(', ')),
    subject: headerText(first(h, 'subject')),
    date: parseDate(first(h, 'date')),
    messageId: first(h, 'message-id'),
    attachment: ct.type === 'multipart/mixed',
  };
}

/** The quoted text under a reply: "On <date>, <name> wrote:" and each line with "> ". */
export function quoteForReply(m: Message, plain: string): string {
  const who = m.from[0] ? (m.from[0].name || m.from[0].email) : 'someone';
  // With no date the heading is just "<name> wrote:", not "On , <name> wrote:".
  const heading = m.date ? `On ${m.date.toLocaleString()}, ${who} wrote:` : `${who[0].toUpperCase()}${who.slice(1)} wrote:`;
  return `\n\n${heading}\n` + plain.replace(/\r\n/g, '\n').split('\n').map(l => `> ${l}`).join('\n');
}

/** "Re: " once, never "Re: Re: Re:". */
export function replySubject(subject: string, forward = false): string {
  const bare = subject.replace(/^(\s*(re|fw|fwd|aw|sv)\s*(\[\d+\])?\s*:\s*)+/i, '');
  return `${forward ? 'Fwd' : 'Re'}: ${bare}`;
}

/** What a mailto: link fills in of a new message. */
export interface MailtoStart {
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  text?: string;
}

/**
 * "mailto:bob@example.org?subject=Hi&cc=ann@example.org&body=..." as the start of a new message. Only the address,
 * Cc, Bcc, subject and text are taken; anything else in it (attachments, headers) is left out.
 */
export function fromMailto(href: string): MailtoStart {
  const dec = (s: string) => {
    try {
      return decodeURIComponent(s.replace(/\+/g, '%20'));
    } catch {
      return s;
    }
  };
  const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, 10000);
  const rest = href.replace(/^mailto:/i, '');
  const q = rest.indexOf('?');
  const list = (s: string) => clean(dec(s)).split(/[,;]/).map(x => x.replace(/[\r\n]+/g, ' ').trim()).filter(Boolean).slice(0, 50);
  const out: MailtoStart = { to: list(q < 0 ? rest : rest.slice(0, q)) };
  if (q >= 0) {
    for (const pair of rest.slice(q + 1).split('&')) {
      const eq = pair.indexOf('=');
      const key = dec(eq < 0 ? pair : pair.slice(0, eq)).toLowerCase();
      const value = eq < 0 ? '' : pair.slice(eq + 1);
      if (key === 'to') out.to = [...(out.to ?? []), ...list(value)];
      else if (key === 'cc') out.cc = list(value);
      else if (key === 'bcc') out.bcc = list(value);
      else if (key === 'subject') out.subject = clean(dec(value)).replace(/[\r\n]+/g, ' ');
      else if (key === 'body') out.text = clean(dec(value)).replace(/\r\n/g, '\n');
    }
  }
  return out;
}

