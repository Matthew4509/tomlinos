#!/usr/bin/env node
// Lists every open item: the unit tests marked `todo` in test/*.test.ts, by app and by level (P0, P1, P2, held).
// The app is taken from the test file's name (audit-, audit2-, audit3-, retest- and browser- left off), so new tests
// belong in the app's own file (sheet-*.test.ts) to be filed under it.
//   node tools/todo-index.mjs            a list by app
//   node tools/todo-index.mjs --json     the same as JSON (for scripts and the test of this script)
//   node tools/todo-index.mjs sheet      one app only
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const dir = join(root, 'test');

/** The app a test file belongs to: "audit3-sheet.test.ts" and "sheet-dates.test.ts" are both "sheet". */
export function appOf(file) {
  return file.replace(/\.test\.ts$/, '').replace(/^(audit\d*|retest|browser)-/, '').split('-')[0];
}

/** P0, P1, P2 or "held", from the todo's own words, else from an id such as "SET-P1-1" in the title. */
export function levelOf(todo, title) {
  const said = /\bP([0-2])\b/.exec(todo) ?? /-P([0-2])-\d+/.exec(title);
  if (/held/i.test(todo) && !/^P[0-2]\b/.test(todo)) return 'held';
  return said ? `P${said[1]}` : 'other';
}

/** Every todo test in one file's source: title, the todo's words, and the line it starts on. */
export function todosIn(source) {
  const out = [];
  const re = /\btest\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1\s*,\s*\{[^{}]*?\btodo:\s*(?:(['"`])((?:\\.|(?!\3)[^\\])*)\3|true)/g;
  let m;
  while ((m = re.exec(source))) {
    out.push({ title: m[2].replace(/\\(.)/g, '$1'), todo: m[4] ?? '', line: source.slice(0, m.index).split('\n').length });
  }
  return out;
}

export function index() {
  const items = [];
  for (const file of readdirSync(dir).filter(f => f.endsWith('.test.ts')).sort()) {
    for (const t of todosIn(readFileSync(join(dir, file), 'utf8'))) {
      items.push({ app: appOf(file), level: levelOf(t.todo, t.title), file: `test/${file}`, line: t.line, title: t.title, todo: t.todo });
    }
  }
  return items;
}

// Run as a command (not when the test of this script imports it).
if (/todo-index\.mjs$/.test(process.argv[1] ?? '')) {
  const args = process.argv.slice(2);
  const only = args.find(a => !a.startsWith('--'));
  const items = index().filter(i => !only || i.app === only);
  if (args.includes('--json')) {
    process.stdout.write(JSON.stringify(items, null, 1) + '\n');
  } else {
    const order = ['P0', 'P1', 'P2', 'held', 'other'];
    const apps = [...new Set(items.map(i => i.app))].sort();
    for (const app of apps) {
      const mine = items.filter(i => i.app === app);
      const counts = order.map(l => [l, mine.filter(i => i.level === l).length]).filter(([, n]) => n).map(([l, n]) => `${n} ${l}`).join(', ');
      console.log(`\n${app} (${counts})`);
      for (const level of order) {
        for (const i of mine.filter(x => x.level === level)) console.log(`  ${level.padEnd(5)} ${i.title.slice(0, 110)}  [${i.file}:${i.line}]`);
      }
    }
    const total = order.map(l => [l, items.filter(i => i.level === l).length]).filter(([, n]) => n).map(([l, n]) => `${n} ${l}`).join(', ');
    console.log(`\n${items.length} open items: ${total}`);
  }
}
