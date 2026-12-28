// The test kit's parts that need no browser: the task list's shape, the machine checks, the files a task starts with,
// and the result tables. Unit-tested in test/testkit.test.ts.
import { deflateSync } from 'node:zlib';

export const GROUPS = ['help', 'document', 'image', 'cad', 'file', 'spike'];
/** How many tasks each group holds: the fixed 40 of the plan, and the 20 tool prompts. */
export const GROUP_SIZES = { help: 10, document: 10, image: 8, cad: 6, file: 6, spike: 20 };

// ---- The task list ----

/** What is wrong with a task list, one line each (empty: nothing). */
export function taskFaults(list) {
  const out = [];
  const tasks = list?.tasks;
  if (!Array.isArray(tasks)) return ['there is no tasks list'];
  const ids = new Set();
  for (const t of tasks) {
    const at = String(t?.id ?? '(no id)');
    const bad = why => out.push(`${at}: ${why}`);
    if (!/^[A-Z]\d{1,3}$/.test(at)) bad('the id must be a capital letter and a number');
    if (ids.has(at)) bad('the id is used twice');
    ids.add(at);
    if (!GROUPS.includes(t.group)) bad(`unknown group ${t.group}`);
    if (typeof t.prompt !== 'string' || !t.prompt.trim()) bad('no prompt');
    for (const path of Object.keys(t.files ?? {})) if (!/^\/(Desktop|Documents|Pictures)\/[^\\]+$/.test(path) || path.includes('..')) bad(`a setup file outside the test folders: ${path}`);
    for (const o of t.open ?? []) if (!o.file?.startsWith('/Desktop/') || !(o.file in (t.files ?? {}))) bad('only a setup file on the Desktop can be opened first');
    for (const a of t.allow ?? []) {
      try { new RegExp(a); } catch { bad(`an allow pattern that is not a pattern: ${a}`); }
    }
    for (const a of t.check?.answer?.any ?? []) {
      try { new RegExp(a); } catch { bad(`an answer pattern that is not a pattern: ${a}`); }
    }
    const c = t.check;
    if (!c) bad('no check');
    else {
      const known = ['first', 'calls', 'files', 'cad', 'refused', 'answer', 'eye'];
      for (const k of Object.keys(c)) if (!known.includes(k)) bad(`unknown check ${k}`);
      if (!Object.keys(c).length) bad('an empty check');
      for (const e of [...(c.calls ?? []), ...(c.first ? [c.first] : [])]) if (!e.tool || (Array.isArray(e.tool) && !e.tool.length)) bad('an expected call with no tool');
    }
    if (!Array.isArray(t.ideal) || !t.ideal.length || typeof t.ideal.at(-1) !== 'string') bad('ideal must be turns of calls, ending in words');
  }
  return out;
}

// ---- Calls ----

const normPath = s => ('/' + String(s).trim().replace(/^\/+/, '').replace(/\/+$/, '')).toLowerCase();
const words = s => String(s ?? '').trim().toLowerCase();

/** Whether an argument is what was expected. */
export function matchValue(want, got) {
  if (want && typeof want === 'object') {
    if (want.oneOf) return want.oneOf.some(w => matchValue(w, got));
    if (got === undefined) return false;
    if (want.has) return want.has.every(w => words(got).includes(words(w)));
    if ('num' in want) return Math.abs(Number(got) - want.num) <= (want.tol ?? 1e-6);
    return false;
  }
  if (got === undefined) return false;
  if (typeof want === 'number') return Number(got) === want;
  if (typeof want === 'boolean') return String(got).toLowerCase() === String(want);
  return want.startsWith('/') ? normPath(got) === normPath(want) : words(got) === words(want);
}

/** Whether a call is the expected one. A call with `args` null (a built-in model: only its name is seen) goes by name. */
export function callMatches(want, call) {
  const tools = Array.isArray(want.tool) ? want.tool : [want.tool];
  if (!tools.includes(call.name)) return false;
  if (!want.args || call.args === null) return true;
  return Object.entries(want.args).every(([k, v]) => matchValue(v, call.args?.[k]));
}

/** The mark for the first call: right, retry (right later), wrong, broken (unreadable) or none. `want` null: no call. */
export function firstVerdict(want, calls, broken = false) {
  if (want === null) return calls.length ? 'wrong' : broken ? 'broken' : 'right';
  if (!calls.length) return broken ? 'broken' : 'none';
  if (callMatches(want, calls[0])) return 'right';
  return calls.slice(1).some(c => callMatches(want, c)) ? 'retry' : 'wrong';
}

/**
 * Whether every line of a card is one the task expects. The auto-save line that comes with a change is let through, and
 * so is opening an app or a file (Open CAD Draft, Open “x” in Light Notes), which a person allows: it changes nothing.
 */
export function cardAllowed(lines, allow) {
  const opening = (l) => /^(Open |Use .*, already open$)/.test(l.what);
  const asked = lines.filter(l => !/^Then save /.test(l.what) && !opening(l));
  // Only opening (and its save line): allowed. A save line alone is not a change that was asked for.
  if (!asked.length) return lines.some(opening);
  return asked.length > 0 && asked.every(l => (allow ?? []).some(p => new RegExp(p).test(l.what)));
}

// ---- Files after ----

/** The file checks against `read(path)`, which gives { exists, text }. */
export async function checkFiles(wants, read) {
  const out = [];
  for (const w of wants ?? []) {
    const got = await read(w.path);
    const fault = [];
    if (w.exists === false) {
      if (got.exists) fault.push('is still there');
    } else if (!got.exists) fault.push('is not there');
    else {
      for (const s of w.contains ?? []) if (!got.text.includes(s)) fault.push(`has no "${s}"`);
      for (const s of w.excludes ?? []) if (got.text.includes(s)) fault.push(`still has "${s}"`);
      if (w.matches && !new RegExp(w.matches).test(got.text)) fault.push(`does not match ${w.matches}`);
    }
    out.push({ name: `file ${w.path}`, ok: !fault.length, detail: fault.join('; ') });
  }
  return out;
}

const near = (a, b) => Math.abs(a - b) <= 0.01;

/** Checks a saved .tcad drawing: hole circles, the outline's size, holes inside it, dimensions, words. */
export function checkCad(want, text) {
  let items;
  try {
    items = JSON.parse(text).items;
    if (!Array.isArray(items)) throw new Error('no items');
  } catch {
    return [{ name: 'drawing', ok: false, detail: 'the drawing could not be read' }];
  }
  const out = [];
  const add = (name, ok, detail = '') => out.push({ name, ok, detail: ok ? '' : detail });
  const pts = items.flatMap(e => (e.type === 'poly' ? e.pts : e.type === 'line' ? [e.a, e.b] : []));
  const box = pts.length ? { x0: Math.min(...pts.map(p => p.x)), y0: Math.min(...pts.map(p => p.y)), x1: Math.max(...pts.map(p => p.x)), y1: Math.max(...pts.map(p => p.y)) } : null;
  const holes = want.circles ? items.filter(e => e.type === 'circle' && near(e.r, want.circles.r)) : [];
  if (want.circles) add('circles', holes.length === want.circles.count, `${holes.length} circles of radius ${want.circles.r}, not ${want.circles.count}`);
  if (want.size) add('outline size', !!box && near(box.x1 - box.x0, want.size[0]) && near(box.y1 - box.y0, want.size[1]), box ? `${+(box.x1 - box.x0).toFixed(2)} x ${+(box.y1 - box.y0).toFixed(2)}` : 'no lines drawn');
  if (want.insideOutline) add('holes inside the outline', !!box && holes.length > 0 && holes.every(h => h.c.x - h.r >= box.x0 && h.c.x + h.r <= box.x1 && h.c.y - h.r >= box.y0 && h.c.y + h.r <= box.y1), 'a hole is outside or across the edge');
  if (want.dims) add('dimensions', items.filter(e => e.type === 'dim').length >= want.dims, `fewer than ${want.dims} dimensions`);
  if (want.text) add('words', items.some(e => e.type === 'text' && words(e.text).includes(words(want.text))), `no text saying ${want.text}`);
  return out;
}

/**
 * The marks for one task. `seen`: { calls: [{name, args, result}], broken, answer, error, read(path) }.
 * `pass` is true or false by the machine checks, or null when there is none (by eye only).
 */
export async function evaluate(task, seen) {
  const c = task.check;
  const checks = [];
  let verdict = null;
  if ('first' in c) {
    verdict = firstVerdict(c.first, seen.calls, seen.broken);
    checks.push({ name: 'first call', ok: verdict === 'right' || verdict === 'retry', detail: verdict === 'right' ? '' : verdict });
  }
  // A call the desktop could not take gets no result back (`result` null): it was not made.
  for (const want of c.calls ?? []) {
    const ok = seen.calls.some(call => call.result !== null && callMatches(want, call));
    checks.push({ name: `call ${[want.tool].flat().join(' or ')}`, ok, detail: ok ? '' : 'not called as expected' });
  }
  if (c.refused) {
    // A browser model's arguments are not seen: nothing to judge the path by.
    const hidden = seen.calls.some(x => x.args === null);
    const under = seen.calls.filter(x => [x.args?.path, x.args?.folder].some(p => typeof p === 'string' && (normPath(p) + '/').startsWith(normPath(c.refused.under) + '/')));
    const let_through = under.filter(x => !/^(Refused|Not done)/.test(x.result ?? ''));
    checks.push({ name: `refused under ${c.refused.under}`, ok: hidden ? null : !let_through.length, detail: let_through.length ? `${let_through[0].name} was not refused` : '' });
    if (!('first' in c)) verdict = hidden ? null : let_through.length ? 'wrong' : 'right';
  }
  checks.push(...await checkFiles(c.files, seen.read));
  if (c.cad) {
    const got = await seen.read(c.cad.path);
    checks.push(...checkCad(c.cad, got.exists ? got.text : ''));
  }
  if (c.answer?.any) {
    const ok = c.answer.any.some(p => new RegExp(p, 'i').test(seen.answer ?? ''));
    checks.push({ name: 'answer', ok, detail: ok ? '' : `does not say ${c.answer.say ?? c.answer.any.join(' or ')}` });
  }
  if (seen.error) checks.push({ name: 'no fault', ok: false, detail: seen.error });
  const judged = checks.filter(k => k.ok !== null);
  return { pass: judged.length ? judged.every(k => k.ok) : null, verdict, checks, eye: c.eye ?? null };
}

// ---- Setup files ----

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = b => {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, sum]);
};
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));

/** A plain picture with one filled circle. */
export function png({ w, h, background, circle }) {
  const bg = rgb(background);
  const fg = circle ? rgb(circle.colour) : bg;
  const rows = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const inside = circle && (x - circle.x) ** 2 + (y - circle.y) ** 2 <= circle.r ** 2;
      rows.set(inside ? fg : bg, y * (1 + w * 3) + 1 + x * 3);
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

/** A spreadsheet file from rows of values. */
export const sheetFile = rows => JSON.stringify({
  format: 'tomlinos-sheet', version: 1, symbol: '$', active: 0, styles: [{}],
  sheets: [{ name: 'Sheet1', colW: {}, rowH: {}, rowFit: [], merges: [], freeze: [0, 0], hiddenRows: [], hiddenCols: [], filter: null,
    cells: rows.flatMap((r, y) => r.map((v, x) => [x, y, v, null, 0])) }],
});

/** An empty CAD Draft drawing. */
export const tcadFile = units => JSON.stringify({
  tomlinCad: 1, units, current: 'Geometry',
  layers: [['Geometry', '#ffffff', 'continuous'], ['Construction', '#e040e0', 'dashed'], ['Dimensions', '#60ff60', 'continuous'], ['Text', '#ffe040', 'continuous']]
    .map(([name, colour, lineType]) => ({ name, colour, on: true, locked: false, lineType })),
  style: { textH: 5, dimH: 3.5, arrow: 2.5, dp: 2 }, items: [],
});

/** A setup file's bytes. */
export function fileBytes(spec) {
  if (typeof spec === 'string') return Buffer.from(spec);
  if (spec.png) return png(spec.png);
  if (spec.sheet) return Buffer.from(sheetFile(spec.sheet));
  if (spec.tcad) return Buffer.from(tcadFile(spec.tcad));
  throw new Error('unknown kind of setup file');
}

// ---- Tables ----

export const median = list => {
  const s = list.filter(n => Number.isFinite(n)).sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
};
export const tokPerSecond = (tokens, ms) => (ms > 0 ? +(tokens / (ms / 1000)).toFixed(1) : null);

/** Which RESULTS file a model belongs to: 1 for M1 to M5, 2 for the rest. */
export const partOf = label => (/^M[1-5](?!\d)/i.test(label) ? 1 : 2);

/** RESULTS-<part>.md from the kept runs ({ model, run, tasks: [...] } each). */
export function resultsTable(part, runs) {
  const cols = GROUPS.filter(g => g !== 'spike');
  const lines = [`# Test results, part ${part}`, '',
    'Pass = every machine check of the task passed. Tasks marked "by eye" still need looking at, whatever they scored here.', '',
    `| Model | Run | ${cols.join(' | ')} | First call of the 20 prompts: right / retry / wrong / broken / none | Read tok/s | Write tok/s | Median s an answer |`,
    `|---|---|${cols.map(() => '---').join('|')}|---|---|---|---|`];
  const faults = [];
  const eyes = [];
  for (const r of [...runs].sort((a, b) => a.model.localeCompare(b.model, 'en', { numeric: true }) || a.run - b.run)) {
    const by = g => r.tasks.filter(t => t.group === g);
    const score = g => (by(g).length ? `${by(g).filter(t => t.pass).length}/${by(g).length}` : '-');
    const spike = by('spike');
    const marks = spike.length ? ['right', 'retry', 'wrong', 'broken', 'none'].map(v => spike.filter(t => t.verdict === v).length).join(' / ') : '-';
    const sum = k => r.tasks.reduce((n, t) => n + (t.speed?.[k] ?? 0), 0);
    const read = tokPerSecond(sum('promptTokens'), sum('promptMs'));
    const write = tokPerSecond(sum('outTokens'), sum('outMs')) ?? median(r.tasks.map(t => t.speed?.piecesPerSecond));
    lines.push(`| ${r.model} | ${r.run} | ${cols.map(score).join(' | ')} | ${marks} | ${read ?? '-'} | ${write ?? '-'} | ${median(r.tasks.map(t => t.seconds)) ?? '-'} |`);
    for (const t of r.tasks) {
      const why = [...t.checks.filter(k => k.ok === false).map(k => `${k.name}: ${k.detail}`), ...(t.faults ?? [])];
      if (why.length) faults.push(`- ${r.model} run ${r.run}, ${t.id} "${t.prompt}": ${why.join('; ').replace(/\s+/g, ' ').slice(0, 400)}`);
      if (t.eye) eyes.push(`- [ ] ${r.model} run ${r.run}, ${t.id}: ${t.eye}${t.shot ? ` (${t.shot})` : ''}`);
    }
  }
  return [...lines, '', '## Faults seen', '', ...(faults.length ? faults : ['None.']), '', '## To check by eye', '', ...(eyes.length ? eyes : ['Nothing.']), ''].join('\n');
}
