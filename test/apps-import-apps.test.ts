// An app does not reach into another app's files: code two apps share lives in src/core/ (or another shared folder),
// not inside one app's folder, where a change made for that app breaks the other without a word. A few modules in
// src/apps/ are shared on purpose (the app list, the classic menus, media types, the file viewer, the calendar's
// sources and its words, and aichat/, the AI conversation Chat › Agents and Assistant both show); every other import of one app's files from another app is listed below, as debt still to move, so a new one
// fails here and a moved one must come off the list.
// Run: node --test test/apps-import-apps.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const APPS = join(import.meta.dirname, '..', 'src', 'apps');

/** Modules in src/apps/ any app may use. The app list (catalog) also imports every app: that is its job. */
const SHARED = new Set(['catalog', 'classic-menus', 'viewer', 'calendar-sources', 'calendar-words', 'aichat']);

/** Imports still to move, as "importing app -> imported file" (debt: move the file to src/core/ or a shared folder). */
const DEBT = [
  // The shared AI conversation still uses the built-in AI and the key services in the Assistant's own folder.
  'aichat -> assistant/claude.ts', 'aichat -> assistant/engine.ts', 'aichat -> assistant/models.ts', 'aichat -> assistant/openrouter.ts', 'aichat -> assistant/prefs.ts',
  'aichat -> assistant/runner.ts',
  'aichat -> notepadpro/findfiles.ts',
  'aimodels -> assistant/hfsearch.ts', 'aimodels -> assistant/suggest.ts',
  'appmanager -> storeapp.ts',
  'editor -> notepad/history.ts', 'editor -> notepad/recovery.ts', 'editor -> notepad/text.ts',
  'mail -> contacts.ts',
  'notepadpro -> notepad/recovery.ts', 'notepadpro -> notepad/text.ts',
  'panel -> chat/session.ts', 'panel -> projects/data.ts',
  'projects -> contacts.ts',
  'reader -> reader-epub.ts',
  'settings -> assistant/aisettings.ts',
  // Inserting a table from a spreadsheet file reads it with Spreadsheet's own reader (loaded only then).
  'write -> link.ts', 'write -> sheet/workbook.ts', 'write -> sheet/xlsx.ts',
];

const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith('.ts') ? [join(d, e.name)] : []));
/** The app a file of src/apps/ belongs to: its folder, or its own name for a file at the top. */
const appOf = (rel: string) => rel.split(sep)[0].replace(/\.ts$/, '');

function crossImports(): string[] {
  const found = new Set<string>();
  for (const file of walk(APPS)) {
    const from = appOf(relative(APPS, file));
    if (from === 'catalog') continue;
    for (const m of readFileSync(file, 'utf8').matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const rel = relative(APPS, resolve(dirname(file), m[1]));
      if (rel.startsWith('..')) continue;
      const to = appOf(rel);
      if (to !== from && !SHARED.has(to)) found.add(`${from} -> ${rel.split(sep).join('/')}`);
    }
  }
  return [...found].sort();
}

test('no app imports another app\'s files, beyond the shared modules and the listed debt', () => {
  const found = crossImports();
  const extra = found.filter(x => !DEBT.includes(x));
  assert.deepEqual(extra, [], `new imports of one app's files from another: move the shared code to src/core/ instead`);
  const moved = DEBT.filter(x => !found.includes(x));
  assert.deepEqual(moved, [], 'these are gone: take them off the DEBT list');
});

test('the zip reader every document format needs is shared code, not the Archive app\'s', () => {
  assert.ok(!crossImports().some(x => x.includes('archive/')));
});
