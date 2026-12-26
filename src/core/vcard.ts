// Contacts read from and written to a .vcf file (vCard 3.0), so the address book can be downloaded into a phone or
// another program, and a .vcf from elsewhere can be opened here. What a card from elsewhere holds that this app does
// not edit (a photo, web addresses, phone types) is kept and written back as it was; a field changed here is written
// fresh, except that a phone or email still in the list keeps its own line.
// Groups are the card's CATEGORIES (phones and Outlook read them). The favourite star and the one-line description
// have no field of their own in the format, so they are X-TOMLINOS-FAVOURITE and X-TOMLINOS-DESCRIPTION: another
// program keeps them or drops them, and the card is still a plain vCard.
// Import and export (cardsToAdd, exportVcf): cards from another .vcf (2.1, 3.0 or 4.0, any number in a file) are added
// to the address book each on its own, and any chosen contacts are written to a .vcf of their own.
import { copiesInOrder, escapeValue, foldLine, idFromText, isQuotedPrintable, readLines, splitParts, unescapeValue, uniqueIds, writeLine, type ContentLine, type Copy } from './lines.ts';

/**
 * The file with its folded lines joined, before it is split into lines. A quoted-printable value goes on after an "="
 * at a line's end; any other folded line starts with a space, which a vCard 2.1 card keeps in the value ("hello" +
 * " world") and later versions drop. Pieces are joined once per line: joining each onto a growing line made a value
 * with many soft line breaks take seconds.
 */
function unfold(text: string): string {
  const lines: string[] = [];
  let pieces: string[] = [];
  let qp = false;
  let keepSpace = false;
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const end = pieces.length ? pieces[pieces.length - 1] : '';
    if (pieces.length && qp && end.endsWith('=')) {
      pieces[pieces.length - 1] = end.slice(0, -1);
      pieces.push(line);
    } else if (pieces.length && (line.startsWith(' ') || line.startsWith('\t'))) pieces.push(keepSpace ? line : line.slice(1));
    else {
      if (pieces.length) lines.push(pieces.join(''));
      pieces = [line];
      qp = isQuotedPrintable(line);
      if (/^BEGIN:VCARD\s*$/i.test(line)) keepSpace = false;
      else if (/^VERSION:\s*2\.1\s*$/i.test(line)) keepSpace = true;
    }
  }
  if (pieces.length) lines.push(pieces.join(''));
  return lines.join('\n');
}

/**
 * A line folded for a vCard 2.1 card: just before a space (which the 2.1 reader keeps), never inside a word; a line
 * with no space to fold at stays long. A quoted-printable line folds its own way.
 */
function fold21(line: string): string {
  if (isQuotedPrintable(line) || line.length <= 75) return foldLine(line);
  const parts: string[] = [];
  let rest = line;
  while (rest.length > 75) {
    const cut = rest.lastIndexOf(' ', 75);
    if (cut <= 0) break;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  parts.push(rest);
  return parts.join('\r\n');
}

/** A text value given in base64 (ENCODING=b in 3.0, ENCODING=BASE64 in 2.1), read in its CHARSET (UTF-8 if none). */
function base64Text(value: string, charset: string | undefined): string | null {
  try {
    const bin = atob(value.replace(/\s+/g, ''));
    const bytes = Uint8Array.from(bin, ch => ch.charCodeAt(0));
    let decoder: TextDecoder;
    try {
      decoder = new TextDecoder(charset || 'utf-8');
    } catch {
      decoder = new TextDecoder('utf-8');
    }
    return decoder.decode(bytes).replace(/\r\n?/g, '\n');
  } catch {
    return null;
  }
}

/** A line's value as text: a quoted-printable one (old phones: =C3=BC for ü) decoded in its CHARSET (UTF-8 if none). */
function valueText(line: ContentLine): string {
  // Only the fields shown here are decoded from base64; a photo stays as it is.
  if (FIELD_OF[line.name] && /^(b|base64)$/i.test(line.params.ENCODING ?? '')) return base64Text(line.value, line.params.CHARSET) ?? line.value;
  if (!isQuotedPrintable(line.raw)) return line.value;
  const bytes: number[] = [];
  for (let i = 0; i < line.value.length; i++) {
    const hex = line.value[i] === '=' ? /^[0-9A-Fa-f]{2}/.exec(line.value.slice(i + 1, i + 3)) : null;
    if (hex) {
      bytes.push(Number.parseInt(hex[0], 16));
      i += 2;
    } else bytes.push(line.value.charCodeAt(i) & 0xff);
  }
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(line.params.CHARSET || 'utf-8');
  } catch {
    decoder = new TextDecoder('utf-8');
  }
  return decoder.decode(new Uint8Array(bytes)).replace(/\r\n?/g, '\n');
}

export interface Contact {
  uid: string;
  name: string;
  org: string;
  /** Job title (TITLE), shown with the company. */
  title: string;
  /** One line about the person ("Ben's sister, met at the garden club"). */
  description: string;
  /** The groups the person is in (Family, Friends, Work, or any other name), in the order the card gives them. */
  groups: string[];
  /** Starred: kept under Favourites and marked in the list. */
  favourite: boolean;
  phones: string[];
  emails: string[];
  address: string;
  /** YYYY-MM-DD, --MM-DD for a birthday given without a year, or '' */
  birthday: string;
  notes: string;
  /** The card's own first and family names (its N line), when it says which is which; otherwise absent. */
  given?: string;
  family?: string;
  /** What the file held for this card beyond the fields above (absent for a card made here). */
  keep?: CardKeep;
}

type Field = 'name' | 'org' | 'title' | 'description' | 'groups' | 'favourite' | 'phones' | 'emails' | 'address' | 'birthday' | 'notes';
type ListField = 'phones' | 'emails';

interface CardKeep {
  /** The file's own UID ('' when it gave none). */
  uid: string;
  version: string;
  /** Lines this app does not edit, as they were. */
  lines: string[];
  /** Each edited field's own lines, written back while the field is unchanged here; and its value as read. */
  raw: Partial<Record<Field, string[]>>;
  was: Record<Field, string>;
  /** Each phone and email shown here, with its own line (which holds its type: mobile, work, home). */
  listed: Record<ListField, Array<{ value: string; raw: string }>>;
  /** Phone and email lines not shown here (past the 20 a card shows): always written back. */
  unlisted: Record<ListField, string[]>;
  /** Which copy this is, when the file gives several cards the same UID. */
  copy?: Copy;
  /** The parts of the address shown (post box, extended, street, town, region, postcode, country), as the card gave them. */
  adr?: string[];
  /** The groups this card was given only by a group card naming it as a member (not by its own CATEGORIES). */
  memberOf?: string[];
}

/** A group card (Apple's X-ADDRESSBOOKSERVER-KIND:group, vCard 4.0's KIND:group): its lines, its name and its members. */
interface GroupCard {
  lines: string[];
  name: string;
  /** Each member line: the member's UID as matched (see memberKey) and the line's place in lines. */
  members: Array<{ key: string; at: number }>;
}

/** A UID as a group card's member line and a card's UID line are matched: without urn:uuid:, in any letter case. */
const memberKey = (uid: string): string => uid.trim().replace(/^urn:uuid:/i, '').toLowerCase();
/** A group card's name as a group here (a comma would split it into two groups on the form, so it is a space). */
const groupCardName = (name: string): string => cleanGroups([name.replace(/,/g, ' ')])[0] ?? '';
const sameGroup = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

const FAVOURITE = 'X-TOMLINOS-FAVOURITE';
/** Apple's mark on a birthday given without a year: the made-up year written in its place. */
const APPLE_OMIT = 'X-APPLE-OMIT-YEAR';
const DESCRIPTION = 'X-TOMLINOS-DESCRIPTION';
const FIELD_OF: Record<string, Field> = {
  FN: 'name', N: 'name', ORG: 'org', TITLE: 'title', [DESCRIPTION]: 'description', CATEGORIES: 'groups', [FAVOURITE]: 'favourite',
  TEL: 'phones', EMAIL: 'emails', ADR: 'address', BDAY: 'birthday', NOTE: 'notes',
};

/** The groups every address book starts with; a card can name any others. */
export const STANDARD_GROUPS = ['Family', 'Friends', 'Work'] as const;
/** The most groups a card keeps, and the longest a group's name may be. */
export const MAX_GROUPS = 20;
export const MAX_GROUP_NAME = 40;

/**
 * Group names as a card holds them: spaces tidied, each name once (Work and work are one group; a standard group is
 * written its standard way, any other as first given), empty names dropped, long ones cut, at most MAX_GROUPS.
 */
export function cleanGroups(names: Iterable<string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const tidy = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_GROUP_NAME).trim();
    const key = tidy.toLowerCase();
    if (!tidy || seen.has(key) || out.length >= MAX_GROUPS) continue;
    seen.add(key);
    out.push(STANDARD_GROUPS.find(g => g.toLowerCase() === key) ?? tidy);
  }
  return out;
}

export const emptyContact = (): Contact => ({ uid: crypto.randomUUID(), name: '', org: '', title: '', description: '', groups: [], favourite: false, phones: [], emails: [], address: '', birthday: '', notes: '' });

/**
 * A field's value for telling whether it was changed. An address is compared as the form gives it back (a line break
 * inside it as ", "), so a street with a line break that was not edited keeps its own line, parts and TYPE.
 */
const valueOf = (c: Contact, f: Field): string => JSON.stringify(f === 'address' ? oneLine(c.address) : c[f]);
const oneLine = (address: string): string => address.trim().replace(/\s*\n\s*/g, ', ');

/** One phone or email line: shown if there is room, and either way its line is not lost. */
function addTo(c: Contact, keep: CardKeep, field: ListField, value: string, raw: string): void {
  if (value && c[field].length < 20) {
    c[field].push(value);
    keep.listed[field].push({ value, raw });
  } else if (value) keep.unlisted[field].push(raw);
}

/** A line written fresh: its name and its value, in parts (N, ADR) or as one list (CATEGORIES, joined with commas). */
type Fresh = (name: string, parts: string[], sep?: ';' | ',') => string;

/** Text as quoted-printable (UTF-8 bytes; "=" and anything not plain ASCII as =XX), as vCard 2.1 writes such letters. */
function quotedPrintable(text: string): string {
  let out = '';
  const bytes = new TextEncoder().encode(text);
  bytes.forEach((b, i) => {
    out += (b > 32 && b < 127 && b !== 61) || (b === 32 && i < bytes.length - 1) ? String.fromCharCode(b) : `=${b.toString(16).toUpperCase().padStart(2, '0')}`;
  });
  return out;
}

/**
 * vCard 2.1's rules, one set for reading and writing alike: a backslash marks only a semicolon inside one part of a
 * value made of parts (N, ADR, ORG); anywhere else a backslash is just a backslash, "\n" is not a line break, and a
 * comma is not marked. (3.0 and 4.0 mark commas, semicolons, line breaks and backslashes in every value.)
 */
const PARTED_21 = new Set(['N', 'ADR', 'ORG']);
const split21 = (value: string): string[] => value.split(/(?<!\\);/).map(p => p.replace(/\\;/g, ';'));

/**
 * How a card writes a fresh line. vCard 3.0 and 4.0 escape commas, semicolons and line breaks with a backslash. A 2.1
 * card marks only a semicolon inside a part (PARTED_21), and gives letters past plain ASCII, or a line break, only on a
 * line that says CHARSET=UTF-8 and quoted-printable, as phones that write 2.1 do.
 */
function freshFor(version: string): Fresh {
  if (version !== '2.1') return (name, parts, sep = ';') => writeLine(name, parts.map(escapeValue).join(sep));
  return (name, parts, sep = ';') => {
    const text = PARTED_21.has(name) ? parts.map(p => p.replace(/;/g, '\\;')).join(';') : parts.join(sep);
    return /^[\x20-\x7e]*$/.test(text) ? fold21(`${name}:${text}`) : foldLine(`${name};CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:${quotedPrintable(text)}`);
  };
}

/**
 * An edited address as ADR parts. Typed back in as many pieces (between commas) as the card's own address had parts
 * filled, each piece goes back to its own part (street, town, region, postcode, country); otherwise it is all the street.
 */
function adrParts(address: string, was: string[] | undefined): string[] {
  const typed = oneLine(address).split(/\s*,\s*/).filter(Boolean);
  const slots = (was ?? []).flatMap((p, i) => (p && i < 7 ? [i] : []));
  const out = ['', '', '', '', '', '', ''];
  if (slots.length > 1 && typed.length === slots.length) slots.forEach((slot, i) => (out[slot] = typed[i]));
  else out[2] = address;
  return out;
}

/** A list's lines: an unchanged number or address on its own line (keeping its type), a new one written fresh. */
function listLines(c: Contact, field: ListField, name: string, fresh: Fresh, fold: (line: string) => string): string[] {
  const left = [...(c.keep?.listed[field] ?? [])];
  const lines = c[field].map(value => {
    const at = left.findIndex(l => l.value === value);
    return at < 0 ? fresh(name, [value]) : fold(left.splice(at, 1)[0].raw);
  });
  return [...lines, ...(c.keep?.unlisted[field].map(fold) ?? [])];
}

export function parseVcf(text: string): Contact[] {
  return readVcf(text).contacts;
}

/**
 * The cards; the lines of each card that never reached its END:VCARD (a damaged or cut-off file); and the group cards
 * (Apple's X-ADDRESSBOOKSERVER-KIND:group, vCard 4.0's KIND:group), which are not people and are not listed. A save
 * keeps the last two. A group card's members (matched by UID) are given its name in their groups, as CATEGORIES gives
 * one; a member with no card is passed over.
 */
function readVcf(text: string): { contacts: Contact[]; unread: string[][]; groups: GroupCard[] } {
  const out: Contact[] = [];
  const unread: string[][] = [];
  const groups: GroupCard[] = [];
  let group = false;
  let members: GroupCard['members'] = [];
  const seen = new Map<string, number>();
  const ids = uniqueIds();
  let cur: Contact | null = null;
  let keep: CardKeep | null = null;
  let raw: string[] = [];
  let nameFromN = '';
  // How deep inside a card given within this one (a vCard 2.1 AGENT: the person's assistant) the reader is: its lines
  // are kept as they were, and it is not read as a person of its own.
  let inner = 0;
  let last = '';
  for (const line of readLines(unfold(text))) {
    const after = last;
    last = line.name;
    if (cur && keep && (inner || (after === 'AGENT' && line.name === 'BEGIN' && line.value.trim().toUpperCase() === 'VCARD'))) {
      raw.push(line.raw);
      keep.lines.push(line.raw);
      if (line.name === 'BEGIN' && line.value.trim().toUpperCase() === 'VCARD') inner++;
      else if (line.name === 'END' && line.value.trim().toUpperCase() === 'VCARD') inner--;
      continue;
    }
    if (line.name === 'BEGIN' && line.value.toUpperCase() === 'VCARD') {
      if (cur) unread.push(['BEGIN:VCARD', ...raw]);
      cur = emptyContact();
      keep = { uid: '', version: '', lines: [], raw: {}, was: {} as Record<Field, string>, listed: { phones: [], emails: [] }, unlisted: { phones: [], emails: [] } };
      raw = [];
      nameFromN = '';
      group = false;
      members = [];
    } else if (line.name === 'END' && line.value.toUpperCase() === 'VCARD') {
      if (cur && keep && group) groups.push({ lines: ['BEGIN:VCARD', ...raw, line.raw], name: groupCardName(cur.name || nameFromN), members });
      else if (cur && keep) {
        if (!cur.name) cur.name = nameFromN || cur.org || cur.emails[0] || cur.phones[0] || '(no name)';
        // No UID in the file: one worked out from the card itself, the same each time the file is read.
        keep.uid ||= idFromText(raw.join('\n'), seen);
        // Two cards with one UID each get an id of their own here; the file's UID is what is written back.
        const unique = ids(keep.uid);
        cur.uid = unique.id;
        keep.copy = unique.copy;
        for (const f of Object.values(FIELD_OF)) keep.was[f] = valueOf(cur, f);
        cur.keep = keep;
        out.push(cur);
      }
      cur = null;
      keep = null;
    } else if (cur && keep) {
      raw.push(line.raw);
      const value = valueText(line);
      // A 2.1 card is read by the rules it is written by (PARTED_21).
      const v21 = keep.version === '2.1';
      const v = v21 ? value : unescapeValue(value);
      const parts = v21 ? split21 : splitParts;
      const field = FIELD_OF[line.name];
      if (field) (keep.raw[field] ??= []).push(line.raw);
      if (line.name === 'UID') keep.uid = value.slice(0, 200);
      else if (line.name === 'VERSION') keep.version = value.trim().slice(0, 10);
      else if (line.name === 'FN') cur.name = v.slice(0, 500);
      else if (line.name === 'N') {
        const [family, given, middle] = parts(value);
        nameFromN = [given, middle, family].filter(Boolean).join(' ');
        // A card made here has the whole name as "family" and nothing as "given": that says nothing about which is which.
        if (given) [cur.given, cur.family] = [given.slice(0, 500), (family ?? '').slice(0, 500)];
      } else if (line.name === 'ORG') cur.org = parts(value).filter(Boolean).join(', ').slice(0, 500);
      else if (line.name === 'TITLE') cur.title = v.trim().slice(0, 200);
      else if (line.name === DESCRIPTION) cur.description = v.replace(/\s+/g, ' ').trim().slice(0, 300);
      // A list split on unescaped commas (on a 2.1 card, which marks no comma, on every comma); a card may have more
      // than one CATEGORIES line.
      else if (line.name === 'CATEGORIES') cur.groups = cleanGroups([...cur.groups, ...(v21 ? value.split(',') : value.split(/(?<!\\),/).map(unescapeValue))]);
      else if (line.name === FAVOURITE) cur.favourite = /^\s*(1|true|yes)\s*$/i.test(value);
      // A vCard 4.0 number may be a link (tel:+1-555-0100): the number is shown.
      else if (line.name === 'TEL') addTo(cur, keep, 'phones', v.trim().replace(/^tel:/i, '').slice(0, 60), line.raw);
      else if (line.name === 'EMAIL') addTo(cur, keep, 'emails', v.trim().slice(0, 200), line.raw);
      else if (line.name === 'ADR' && !cur.address) {
        keep.adr = parts(value);
        cur.address = keep.adr.filter(Boolean).join(', ').slice(0, 500);
      }
      else if (line.name === 'BDAY') {
        const m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(value.trim());
        // A vCard 4.0 birthday without a year (--0415 or --04-15) is kept as --04-15.
        const noYear = /^--(\d{2})-?(\d{2})(?!\d)/.exec(value.trim());
        // Apple Contacts writes one as a made-up year it names beside it (X-APPLE-OMIT-YEAR=1604:1604-04-15).
        const omitted = !!m && line.params[APPLE_OMIT]?.trim() === m[1];
        if (omitted) cur.birthday = `--${m![2]}-${m![3]}`;
        else if (m) cur.birthday = `${m[1]}-${m[2]}-${m[3]}`;
        else if (noYear) cur.birthday = `--${noYear[1]}-${noYear[2]}`;
      // A note is kept whole (the file itself is capped): cut here, a long note was lost at the next save.
      } else if (line.name === 'NOTE') cur.notes = v;
      else if (!field) keep.lines.push(line.raw);
      if ((line.name === 'KIND' || line.name === 'X-ADDRESSBOOKSERVER-KIND') && value.trim().toLowerCase() === 'group') group = true;
      // Its place in the group card's lines, which start with BEGIN:VCARD.
      if ((line.name === 'MEMBER' || line.name === 'X-ADDRESSBOOKSERVER-MEMBER') && value.trim()) members.push({ key: memberKey(value), at: raw.length });
    }
  }
  if (cur) unread.push(['BEGIN:VCARD', ...raw]);
  const named = new Map<string, string[]>();
  for (const g of groups) {
    for (const m of g.members) if (g.name) named.set(m.key, [...(named.get(m.key) ?? []), g.name]);
  }
  for (const c of out) {
    const names = c.keep && named.get(memberKey(c.keep.uid));
    if (!names || !c.keep) continue;
    const had = c.groups;
    c.groups = cleanGroups([...had, ...names]);
    c.keep.memberOf = c.groups.filter(g => !had.some(h => sameGroup(g, h)));
    // Unchanged until changed here: the card's own CATEGORIES (or none) is written back as it was.
    c.keep.was.groups = valueOf(c, 'groups');
  }
  return { contacts: out, unread, groups };
}

/**
 * A contact written on its own, away from the file it was read from: a group it had only from that file's group card
 * (Apple's, vCard 4.0's) goes in its own CATEGORIES, as the group card does not come with it. Nothing else changes.
 */
export function standAlone(c: Contact): Contact {
  const out: Contact = { ...c, groups: [...c.groups], phones: [...c.phones], emails: [...c.emails] };
  if (c.keep) {
    out.keep = { ...c.keep, lines: [...c.keep.lines], raw: { ...c.keep.raw }, was: { ...c.keep.was } };
    // A value no field ever has: the groups are written fresh, all of them.
    if (c.keep.memberOf?.length) {
      out.keep.memberOf = undefined;
      out.keep.was.groups = '';
    }
  }
  return out;
}

/**
 * What makes two contacts the same, for Import's "skip the ones already there": every field shown here alike, with
 * spaces, the letter case of the name and emails, the spacing of a phone number and the order of a list left aside.
 * The star is not part of it.
 */
export function cardKey(c: Contact): string {
  const t = (s: string) => s.replace(/\s+/g, ' ').trim();
  return JSON.stringify([
    t(c.name).toLowerCase(), t(c.org), t(c.title), t(c.description), c.groups.map(g => g.toLowerCase()).sort(),
    c.phones.map(p => p.replace(/[^\d+]/g, '')).sort(), c.emails.map(e => e.trim().toLowerCase()).sort(),
    t(oneLine(c.address)).toLowerCase(), c.birthday, c.notes.trim(),
  ]);
}

/**
 * Contacts read from another file, made ready to add to an address book that holds `book`: each written on its own
 * (standAlone), with a UID of its own (a new one when the book, or a card added before it, has its UID already). `same`
 * counts those just like one already there or one before it in `incoming` (cardKey); with `skipSame` they are left out.
 */
export function cardsToAdd(book: Contact[], incoming: Contact[], skipSame: boolean): { add: Contact[]; same: number } {
  const keys = new Set(book.map(cardKey));
  const uids = new Set(book.flatMap(c => [memberKey(c.keep?.uid || c.uid), c.uid.toLowerCase()]));
  const add: Contact[] = [];
  let same = 0;
  for (const c of incoming) {
    const key = cardKey(c);
    if (keys.has(key)) {
      same++;
      if (skipSame) continue;
    }
    keys.add(key);
    const out = standAlone(c);
    let uid = (out.keep?.uid || out.uid).trim();
    if (!uid || uids.has(memberKey(uid)) || uids.has(uid.toLowerCase())) uid = crypto.randomUUID();
    uids.add(memberKey(uid));
    uids.add(uid.toLowerCase());
    out.uid = uid;
    if (out.keep) {
      out.keep.uid = uid;
      out.keep.copy = undefined;
    }
    add.push(out);
  }
  return { add, same };
}

/** A .vcf of these contacts alone (File > Export contacts), each card as the address book holds it. */
export function exportVcf(contacts: Contact[]): string {
  return writeVcf(contacts.map(standAlone));
}

/**
 * The first, middle and family names of a card whose file said which is which (its N line), for its name now: after a
 * rename, the family name is kept when the name still ends with it, or the first name when it still starts with it,
 * and the rest is split by words. Null when the card never said, or the new name shows neither (no guess is made).
 */
export function nameParts(c: Pick<Contact, 'name' | 'given' | 'family'>): { given: string; middle: string; family: string } | null {
  const given = c.given?.trim() ?? '';
  const family = c.family?.trim() ?? '';
  const words = c.name.trim().split(/\s+/).filter(Boolean);
  if (!given || words.length < 2) return null;
  const g = given.split(/\s+/);
  const f = family ? family.split(/\s+/) : [];
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((w, i) => w.toLowerCase() === b[i].toLowerCase());
  if (f.length && words.length > f.length && same(words.slice(-f.length), f)) {
    const rest = words.slice(0, -f.length);
    return { given: rest[0], middle: rest.slice(1).join(' '), family: words.slice(-f.length).join(' ') };
  }
  if (words.length > g.length && same(words.slice(0, g.length), g)) {
    const rest = words.slice(g.length);
    return { given: words.slice(0, g.length).join(' '), middle: rest.slice(0, -1).join(' '), family: rest[rest.length - 1] };
  }
  return null;
}

/**
 * The contacts file for these contacts. Given the file's text as it was read before the change (previous), a card in it
 * that never ended (so was not read) is written back as it was, not lost.
 */
export function writeVcf(contacts: Contact[], previous?: string | null): string {
  const out: string[] = [];
  const before = typeof previous === 'string' ? readVcf(previous) : null;
  // Who each group card in the file names as a member: a group a card has only from there is not written on the card.
  const listed = new Map<string, string[]>();
  for (const g of before?.groups ?? []) {
    for (const m of g.members) listed.set(m.key, [...(listed.get(m.key) ?? []), g.name]);
  }
  const people = new Map<string, Contact[]>();
  for (const c of contacts) {
    const key = memberKey(c.keep?.uid || c.uid);
    people.set(key, [...(people.get(key) ?? []), c]);
  }
  for (const c of copiesInOrder(contacts)) {
    const k = c.keep;
    // Unchanged here: the file's own lines for that field. Changed (or a card made here): written fresh.
    // A 2.1 card's lines are folded as 2.1 reads them back (see unfold).
    const fold = k?.version === '2.1' ? fold21 : foldLine;
    const kept = (f: Field): string[] | null => (k && k.raw[f]?.length && k.was[f] === valueOf(c, f) ? k.raw[f]!.map(fold) : null);
    const fresh = freshFor(k?.version || '3.0');
    out.push('BEGIN:VCARD', `VERSION:${k?.version || '3.0'}`, writeLine('UID', k?.uid || c.uid));
    // A card whose file gave no name (a company's card, or one with only a note) is shown under a name worked out
    // here; while that is not changed, the card is written without one, as the file had it.
    const unnamed = !!k && !k.raw.name?.length && k.was.name === valueOf(c, 'name');
    // N is required by the format. A renamed card keeps its first and family names where the new name still shows
    // them; otherwise the whole name goes in the family-name part rather than guessing where it splits.
    const n = nameParts(c);
    out.push(...(kept('name') ?? (unnamed ? [] : [fresh('FN', [c.name]), fresh('N', n ? [n.family, n.given, n.middle, '', ''] : [c.name, '', '', '', ''])])));
    out.push(...(kept('org') ?? (c.org ? [fresh('ORG', [c.org])] : [])));
    out.push(...(kept('title') ?? (c.title ? [fresh('TITLE', [c.title])] : [])));
    out.push(...(kept('description') ?? (c.description ? [fresh(DESCRIPTION, [c.description])] : [])));
    const fromGroupCard = (g: string) => !!k?.memberOf?.some(m => sameGroup(m, g)) && !!listed.get(memberKey(k.uid))?.some(m => sameGroup(m, g));
    const own = c.groups.filter(g => !fromGroupCard(g));
    out.push(...(kept('groups') ?? (own.length ? [fresh('CATEGORIES', own, ',')] : [])));
    out.push(...(kept('favourite') ?? (c.favourite ? [`${FAVOURITE}:1`] : [])));
    out.push(...(kept('phones') ?? listLines(c, 'phones', 'TEL', fresh, fold)));
    out.push(...(kept('emails') ?? listLines(c, 'emails', 'EMAIL', fresh, fold)));
    // Only the first address is shown here: a changed one replaces it, and any others stay.
    out.push(...(kept('address') ?? [...(c.address ? [fresh('ADR', adrParts(c.address, k?.adr))] : []), ...(k?.raw.address?.slice(1).map(fold) ?? [])]));
    // A day and month only, on a card that wrote its birthday the Apple way: written that way again.
    const apple = !!k?.raw.birthday?.some(raw => new RegExp(`^(?:[\\w-]+\\.)?BDAY;[^:]*${APPLE_OMIT}=`, 'i').test(raw));
    const noYear = /^--(\d{2})-(\d{2})$/.exec(c.birthday);
    out.push(...(kept('birthday') ?? (noYear && apple ? [`BDAY;${APPLE_OMIT}=1604:1604-${noYear[1]}-${noYear[2]}`] : c.birthday ? [`BDAY:${c.birthday}`] : [])));
    out.push(...(kept('notes') ?? (c.notes ? [fresh('NOTE', [c.notes])] : [])));
    for (const raw of k?.lines ?? []) out.push(fold(raw));
    out.push('END:VCARD');
  }
  // A group card is kept, less the member line of a person here who was in that group when the file was read and has
  // been taken out of it since (one the group could not be shown for, past the 20 a card keeps, stays in it).
  const takenOut = (p: Contact, name: string): boolean => {
    const was: unknown = p.keep ? JSON.parse(p.keep.was.groups ?? '[]') : [];
    return Array.isArray(was) && was.some(n => sameGroup(String(n), name)) && !p.groups.some(n => sameGroup(n, name));
  };
  for (const g of before?.groups ?? []) {
    const drop = new Set(g.name ? g.members.filter(m => people.get(m.key)?.every(p => takenOut(p, g.name))).map(m => m.at) : []);
    out.push(...g.lines.filter((_, i) => !drop.has(i)).map(foldLine));
  }
  for (const fragment of before?.unread ?? []) out.push(...fragment.map(foldLine));
  return out.join('\r\n') + (out.length ? '\r\n' : '');
}
