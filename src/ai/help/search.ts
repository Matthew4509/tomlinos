// Help from the apps' own words: the passages a question about TOMLIN OS is answered from. The index is made at build
// time from the apps' menus, toolbar buttons, Keys lists, dialogs, CAD Draft's help and the README
// (tools/help-index.mjs, written to app/help-index.json); this file finds the best few for a question, by word match
// (no model, no network), and fits them to the room the model has. Pure: tested in Node on the real index.
//
// The models are not retrained on the apps: each help question is sent with the passages that match it, and the
// answer names the place ("Edit › Undo") as the passage gives it, or says plainly that the help does not cover it.

/** One passage of the index. `place`: where in the app it is ("Edit", "Help › Keys", "toolbar"), '' when it has none. */
export interface HelpPassage {
  id: string;
  /** The app's id; '' for the desktop as a whole and the README. */
  app: string;
  kind: 'menu' | 'toolbar' | 'labels' | 'dialog' | 'keys' | 'help' | 'readme';
  place: string;
  title: string;
  text: string;
}

/** The index file as the build writes it. `apps`: each app's id and title. */
export interface HelpIndexFile {
  apps: Record<string, string>;
  passages: HelpPassage[];
}

export interface Found extends HelpPassage {
  score: number;
}

/** The letters of passages one plain help question is sent with on a built-in model (its room is short). */
export const DEVICE_HELP_LETTERS = 2400;
/** At most this many passages for one question. */
export const MOST_PASSAGES = 5;
/** Below this the best passage is only a word or two in common: nothing is said to match. */
export const MIN_SCORE = 3;

/** What a passage of each kind counts for: a menu or a Keys list names a place; a list of box labels barely does. */
const KIND_WEIGHT: Record<HelpPassage['kind'], number> = { menu: 1.25, keys: 1.15, help: 1.2, toolbar: 1, readme: 0.9, dialog: 0.7, labels: 0.6 };

// ---- Words ----

const STOP = new Set(('a an and are as at be but by can could do does did doing for from has have had how i if in into is it its me my no not of on ' +
  'or our so that the their them then there these they this to was we what when where which who why will with you your about please tell ' +
  'want need way am im dont cant would should just also any some one thing get got use using used make able there here').split(' '));

/** Words people use for the same thing, folded into the word the apps use. Short on purpose: each pair changes every answer. */
const SAME: Array<[string, string[]]> = [
  ['picture', ['image', 'photo', 'pic', 'img', 'jpg', 'jpeg', 'png']],
  ['delete', ['remove', 'erase', 'bin', 'trash', 'rubbish']],
  ['folder', ['directory', 'dir']],
  ['undo', ['revert']],
  ['print', ['printer', 'printing']],
  ['find', ['search', 'look']],
  ['replace', ['swap', 'substitute']],
  ['zoom', ['magnify', 'enlarge']],
  ['bigger', ['larger', 'increase']],
  ['smaller', ['decrease', 'shrink']],
  ['rename', ['retitle']],
  ['shortcut', ['hotkey', 'keyboard']],
  ['layer', ['layers']],
  ['colour', ['color', 'colours', 'colors']],
  ['grey', ['gray']],
  ['centre', ['center']],
  ['table', ['grid']],
  ['bullet', ['bullets', 'dot', 'dots']],
  ['numbering', ['numbered']],
  ['save', ['store', 'keep']],
  ['open', ['load']],
  ['close', ['exit', 'quit']],
  ['spelling', ['spell', 'spellcheck', 'typo', 'typos']],
  ['word', ['docx']],
  ['font', ['typeface']],
  ['chart', ['graph']],
  ['formula', ['formulas', 'equation', 'function']],
  ['dxf', ['autocad']],
];

/** Ways of asking, read as the apps' own words (before the stop words, which would drop "back" and "up"). */
const PHRASES: Array<[RegExp, string]> = [
  [/\b(?:take|go|step)\s+(?:it\s+|that\s+|this\s+)?back\b|\bmade\s+a\s+mistake\b|\bby\s+mistake\b/g, ' undo '],
  [/\b(?:do|put)\s+(?:it\s+)?again\b/g, ' redo '],
  [/\bmake\s+(?:it|the\s+text|text|words?|letters?)\s+(?:thick|heavy|dark)\w*|\bthick\s+(?:text|letters?)\b/g, ' bold '],
  [/\bslant\w*|\bslop\w*\s+(?:text|letters?)\b/g, ' italic '],
  [/\bline\s+under\b/g, ' underline '],
  // "the selected words" are the text, not a Word file.
  [/\b(?:the|these|those|some|my|selected|chosen|highlighted)\s+words\b/g, ' text '],
  [/\bcross(?:ed)?\s+out\b|\bline\s+through\b/g, ' strikethrough '],
  [/\bspell\w*\s+check\w*\b/g, ' spelling '],
  [/\bword\s+count\b|\bhow\s+many\s+words\b|\bcount\w*\s+(?:the\s+)?words\b/g, ' word count '],
  [/\b(?:mail|letter)\s+merge\b|\bsame\s+letter\s+to\s+(?:many|lots|everyone)\b/g, ' mail merge letters '],
  [/\bpage\s+numbers?\b|\bnumber\s+(?:the\s+)?pages\b/g, ' page numbers '],
  [/\btable\s+of\s+contents\b/g, ' contents page '],
  [/\bfull\s*screen\b|\bwhole\s+screen\b/g, ' fill screen '],
  [/\bside\s+by\s+side\b|\bhalf\s+(?:the|of\s+the)\s+screen\b/g, ' snap half '],
  [/\bswitch\w*\s+(?:between\s+)?(?:windows|apps)\b/g, ' switch windows '],
  [/\bkey\s*board\s+short\s*cuts?\b|\bshort\s*cuts?\b|\bhot\s*keys?\b/g, ' shortcut keys '],
  [/\bdark\s+(?:mode|theme)\b|\bnight\s+mode\b/g, ' night '],
  [/\blight\s+(?:mode|theme)\b/g, ' day '],
  [/\b(?:add\s+up|sum\s+up|total\s+up|adds?\s+up)\b/g, ' sum '],
  [/\bfreeze\s+(?:the\s+)?(?:top\s+)?(?:row|panes?|header)\b/g, ' freeze '],
  [/\bfill\s+(?:in\s+)?colour\b|\bpaint\s+bucket\b|\bbucket\s+fill\b/g, ' fill '],
  [/\bcut\s+out\b|\btrim\s+(?:the\s+)?(?:edges?|picture|photo|image)\b/g, ' crop '],
  [/\bblack\s+and\s+white\b/g, ' greyscale '],
  [/\bturn\w*\s+(?:it\s+|the\s+\w+\s+)?(?:sideways|round|around|upside\s+down)\b/g, ' rotate '],
  [/\bmirror\s+image\b/g, ' flip '],
  [/\bsee\s+through\b/g, ' opacity '],
  [/\b(?:a|the)\s+hole\s+pattern\b|\bholes?\s+in\s+a\s+(?:circle|ring)\b/g, ' array round centre circle '],
  [/\bto\s+scale\b/g, ' scale '],
  [/\blook\s+up\b/g, ' find '],
  [/\bline\s+endings?\b/g, ' line endings '],
  [/\bwrap\w*\s+(?:the\s+)?(?:long\s+)?(?:lines?|text|words)\b|\bword\s+wrap\b/g, ' wrap '],
  [/\bgo\s+to\s+(?:a\s+)?line\b|\bjump\s+to\s+(?:a\s+)?line\b/g, ' go line '],
  [/\bctrl\s*\+\s*/g, ' ctrl+'],
  [/\bshift\s*\+\s*/g, 'shift+'],
  [/\balt\s*\+\s*/g, ' alt+'],
];

const FOLD = new Map<string, string>();

/** A word cut to its stem: plurals, -ing, -ed and a last e off, so "saved", "saving" and "saves" meet. Same both sides. */
export function stem(w: string): string {
  if (w.includes('+')) return w;
  if (w.length > 4 && w.endsWith('ies')) w = `${w.slice(0, -3)}y`;
  else if (w.endsWith('sses')) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us')) w = w.slice(0, -1);
  if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
  if (w.length > 3 && w.endsWith('e')) w = w.slice(0, -1);
  if (w.length > 3 && /([b-df-hj-km-np-tv-z])\1$/.test(w)) w = w.slice(0, -1);
  return w;
}

for (const [to, from] of SAME) for (const f of from) FOLD.set(stem(f), stem(to));

/** The words of a text that carry meaning: lower case, stop words out, the same things folded together, stems. */
export function helpWords(text: string): string[] {
  let t = ` ${String(text ?? '').toLowerCase().replace(/['’]s\b/g, '').replace(/['’]/g, '')} `;
  for (const [re, to] of PHRASES) t = t.replace(re, to);
  const out: string[] = [];
  for (const raw of t.match(/(?:ctrl\+|alt\+|shift\+)*[\p{L}\p{N}]+(?:\+[\p{L}\p{N}]+)*/gu) ?? []) {
    if (raw.length < 2 && !/\d/.test(raw)) continue;
    if (STOP.has(raw)) continue;
    const s = stem(raw);
    out.push(FOLD.get(s) ?? s);
  }
  return out;
}

/** Edit distance between two words, giving up past `most` (then most + 1). Two letters swapped count as one. */
function distance(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let older: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let low = i;
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], older[j - 2] + 1);
      low = Math.min(low, row[j]);
    }
    if (low > most) return most + 1;
    older = prev;
    prev = row;
  }
  return prev[b.length];
}

// ---- The index ----

interface Words {
  tf: Map<string, number>;
  len: number;
}

interface Entry extends Words {
  p: HelpPassage;
  title: Set<string>;
  /** A list's lines (a menu's items, a toolbar's buttons, a Keys list's rows), each with the title's words. */
  lines: Words[];
}

/** The kinds that are lists: one line of one ("Edit › Undo (Ctrl+Z)") can be the whole answer. */
const LISTS = new Set<HelpPassage['kind']>(['menu', 'toolbar', 'labels', 'keys']);

function counted(words: string[]): Words {
  const tf = new Map<string, number>();
  for (const w of words) tf.set(w, (tf.get(w) ?? 0) + 1);
  return { tf, len: words.length };
}

/** Names people give the apps, beside their titles (an app named in the question is the one asked about). */
const APP_NAMES: Record<string, string[]> = {
  write: ['write', 'word processor', 'microsoft word', 'ms word', 'wordpad'],
  sheet: ['spreadsheet', 'excel', 'sheet'],
  editor: ['light notes', 'notepad', 'notes app'],
  notepadpro: ['light code', 'code editor', 'notepad++'],
  photoedit: ['photo editor', 'photoshop', 'gimp', 'paint'],
  photos: ['pictures app', 'photo viewer'],
  cad: ['cad draft', 'cad', 'autocad', 'drafting'],
  explorer: ['file explorer', 'explorer', 'file manager'],
  pdf: ['pdf viewer'],
  calculator: ['calculator'],
  calendar: ['calendar'],
  contacts: ['contacts', 'address book'],
  terminal: ['terminal', 'command line'],
  projects: ['my projects'],
  assistant: ['assistant'],
  shortcuts: ['keyboard shortcuts'],
};

export class HelpSearch {
  readonly apps: Record<string, string>;
  private readonly entries: Entry[];
  private readonly df = new Map<string, number>();
  private readonly avg: number;

  constructor(file: HelpIndexFile) {
    this.apps = { ...file.apps };
    this.entries = file.passages.map(p => {
      // The title counts twice: "Write: the Edit menu" says what the passage is about.
      const head = helpWords(`${p.title} ${p.place}`);
      const lines = LISTS.has(p.kind) ? p.text.split(/\n|; | · |   +/).filter(l => l.trim()).map(l => counted([...head, ...helpWords(l)])) : [];
      return { p, ...counted([...head, ...helpWords(`${p.title} ${p.text}`)]), title: new Set(head), lines };
    });
    for (const e of this.entries) for (const w of e.tf.keys()) this.df.set(w, (this.df.get(w) ?? 0) + 1);
    this.avg = this.entries.reduce((n, e) => n + e.len, 0) / Math.max(1, this.entries.length);
  }

  get size(): number {
    return this.entries.length;
  }

  /** An app by its id, its title or a name people give it ("Excel" is Spreadsheet); null when none. */
  appOf(name: string | null | undefined): string | null {
    const want = String(name ?? '').trim().toLowerCase();
    if (!want) return null;
    if (this.apps[want]) return want;
    const byTitle = Object.entries(this.apps).find(([, t]) => t.toLowerCase() === want);
    if (byTitle) return byTitle[0];
    return Object.entries(APP_NAMES).find(([id, names]) => this.apps[id] && names.includes(want))?.[0] ?? null;
  }

  /** The app a question names ("in Write", "CAD Draft's", "Excel"), the longest name first; null when none. */
  namedIn(question: string): string | null {
    const q = ` ${String(question ?? '').replace(/['’]s\b/g, '')} `;
    const low = q.toLowerCase();
    const names: Array<[string, string]> = [];
    for (const [id, title] of Object.entries(this.apps)) names.push([id, title.toLowerCase()]);
    for (const [id, more] of Object.entries(APP_NAMES)) if (this.apps[id]) for (const n of more) names.push([id, n]);
    names.sort((a, b) => b[1].length - a[1].length);
    for (const [id, name] of names) {
      const at = low.search(new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u'));
      if (at < 0) continue;
      // "write" is also a plain verb: it names the app only as a name ("in Write", "Write's", a capital W mid-sentence).
      if (name === 'write' && !/\b(?:in|into|open|opened|using|with|the|from|of)\s+write\b/i.test(q) && !/[^.!?]\s+Write\b/.test(q.trim().slice(1))) continue;
      return id;
    }
    return null;
  }

  /** A word as the index has it: itself when known, else for a word of 5 letters or more the nearest known one (a slip). */
  private known(w: string): string {
    if (this.df.has(w) || w.length < 5 || /[\d+]/.test(w)) return w;
    const most = w.length >= 8 ? 2 : 1;
    let best = w;
    let bestD = most + 1;
    let bestN = 0;
    for (const [k, n] of this.df) {
      if (k.length < 4) continue;
      const d = distance(w, k, most);
      if (d < bestD || (d === bestD && n > bestN)) {
        best = k;
        bestD = d;
        bestN = n;
      }
    }
    return best;
  }

  /**
   * The best passages for a question, best first, no more than `letters` letters in all (the first one cut to fit if
   * it alone is longer). `app`: the app the person asked from (Help › Ask...), whose passages count a little more; an
   * app the question names counts much more. Empty when nothing matches well enough (MIN_SCORE).
   */
  find(question: string, o: { app?: string | null; letters?: number; most?: number } = {}): Found[] {
    const letters = o.letters ?? DEVICE_HELP_LETTERS;
    const most = o.most ?? MOST_PASSAGES;
    const named = this.namedIn(question);
    const from = this.appOf(o.app ?? null);
    // The words of the app named or asked from are the app, not the thing asked ("rename a file in File Explorer";
    // "write me a poem" asked from Write's Help menu is not about Write).
    const about = named ?? from;
    const nameWords = new Set(about ? helpWords([this.apps[about], ...(APP_NAMES[about] ?? [])].join(' ')) : []);
    const all = [...new Set(helpWords(question).map(w => this.known(w)))];
    const asked = all.some(w => !nameWords.has(w)) ? all.filter(w => !nameWords.has(w)) : all;
    if (!asked.length || letters < 80 || most < 1) return [];
    const n = this.entries.length;
    const scored: Found[] = [];
    /** BM25 of some words, times how many of the question's words they hold (more of them beats one said often). */
    const rate = (w: Words, title: Set<string>): number => {
      let score = 0;
      let hit = 0;
      let inTitle = 0;
      for (const q of asked) {
        const f = w.tf.get(q) ?? 0;
        if (!f) continue;
        hit++;
        if (title.has(q)) inTitle++;
        const d = this.df.get(q) ?? 0;
        const idf = Math.log(1 + (n - d + 0.5) / (d + 0.5));
        score += (idf * f * 2.2) / (f + 1.2 * (0.25 + 0.75 * (w.len / this.avg)));
      }
      // The words in the title say what it is about ("Write: the Edit menu").
      return score * (0.5 + (0.5 * hit) / asked.length) * (1 + (0.5 * inTitle) / asked.length);
    };
    for (const e of this.entries) {
      let score = rate(e, e.title);
      if (!score) continue;
      // A list is as good as its best line: "Format › Bold (Ctrl+B)" answers "make it bold" however long the menu.
      for (const line of e.lines) score = Math.max(score, 0.9 * rate(line, e.title));
      score *= KIND_WEIGHT[e.p.kind];
      if (named) score *= e.p.app === named ? 2.2 : e.p.app === '' || e.p.app === 'shortcuts' ? 0.7 : 0.45;
      else if (from) score *= e.p.app === from ? 1.6 : 1;
      scored.push({ ...e.p, score });
    }
    scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    if (!scored.length || scored[0].score < MIN_SCORE) return [];
    const out: Found[] = [];
    let used = 0;
    const floor = scored[0].score * 0.3;
    for (const f of scored) {
      if (out.length >= most || f.score < floor) break;
      const size = shownSize(f);
      if (used + size > letters) {
        if (out.length) continue;
        out.push({ ...f, text: f.text.slice(0, Math.max(40, letters - (size - f.text.length))) });
        break;
      }
      out.push(f);
      used += size;
    }
    return out;
  }
}

/** The letters a passage takes as the model is shown it (passageBlock). */
const shownSize = (p: HelpPassage) => p.title.length + p.place.length + p.text.length + 16;

/** The passages as the model is shown them: a number, the title, the place, then the passage. */
export function passageBlock(found: readonly HelpPassage[]): string {
  return found.map((p, i) => `[${i + 1}] ${p.title}${p.place ? `\nPlace: ${p.place}` : ''}\n${p.text}`).join('\n\n');
}

/** How help answers are given, said with the passages (short: small models keep short rules). */
export const HELP_RULES = [
  'Help passages from TOMLIN OS\'s own menus, buttons and help follow, for questions about its apps.',
  'Answer such a question from them: name the place as the passage gives it, with menus joined by ›, for example "Edit › Undo (Ctrl+Z)".',
  'Use a passage only when it is about the thing asked. If none answers the question, say plainly that you did not find it in TOMLIN OS\'s help.',
  'Never make up a menu, button, key or setting.',
].join(' ');

/** The words a plain help question's system prompt is given: the rules and the passages; '' when none matched. */
export function helpPrompt(found: readonly HelpPassage[], from: string | null): string {
  if (!found.length) return from ? `The person asked from ${from}'s Help menu. If the question is about TOMLIN OS and you do not know the answer, say plainly that you did not find it in TOMLIN OS's help; never make up a menu, button or key.` : '';
  return `${from ? `The person asked from ${from}'s Help menu, so a question is most likely about ${from}. ` : ''}${HELP_RULES}\n\n${passageBlock(found)}`;
}

/**
 * Whether a question typed to a built-in model (tools off) reads as one about using TOMLIN OS, so its passages are worth
 * the room: asked from an app's Help menu, or worded as a how-to ("how do I", "where is", a menu, a key, an app's name).
 * "Write me a poem" and "hello" are not, and go without passages.
 */
export function asksForHelp(question: string, help: HelpSearch, from: string | null): boolean {
  if (from) return true;
  const q = String(question ?? '').toLowerCase();
  if (/\b(?:how\s+(?:do|can|to|would|should)|where\s+(?:is|are|do|can|does)|is\s+there\s+a|can\s+(?:i|you)|what\s+(?:does|is\s+the)\s+\w+\s+(?:key|button|menu)|which\s+(?:key|button|menu)|shortcut|menu|toolbar|button)\b/.test(q)) return true;
  return help.namedIn(question) !== null;
}
