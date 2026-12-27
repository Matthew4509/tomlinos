// The Assistant app (src/apps/assistant.ts): listed in the Start menu and on the desktop, built on the AI conversation
// Chat › Agents shows (src/apps/aichat/), Day and Night kept with the person's AI choices, and its styles at 12px or
// more. The window itself is driven in a browser by test/browser-assistant-app.mjs.
// Run: node --test test/assistant-app.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APPS, LOADERS } from '../src/apps/catalog.ts';
import { START_GROUPS } from '../src/shell/startgroups.ts';
import { cleanPrefs, changePrefs, readPrefs } from '../src/apps/assistant/prefs.ts';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('Assistant is an app of its own: in the Start menu (Accessories), one window, with the assistant icon', () => {
  const a = APPS.assistant;
  assert.equal(a.title, 'Assistant');
  assert.equal(a.icon, 'assistant');
  assert.equal(a.start, true);
  assert.equal(a.single, true);
  assert.equal(typeof LOADERS.assistant, 'function');
  assert.ok(START_GROUPS.find(g => g.id === 'accessories')?.apps.includes('assistant'));
  assert.equal(START_GROUPS.filter(g => g.apps.includes('assistant')).length, 1, 'filed once');
});

test('Assistant has its own icon on the desktop, next to the Panel', () => {
  const shell = read('src/shell/shell.ts');
  assert.match(shell, /key: 'v-assistant', name: APPS\.assistant\.title, icon: \(\) => 'assistant'/);
  assert.ok(shell.indexOf("'v-panel'") < shell.indexOf("'v-assistant'") && shell.indexOf("'v-assistant'") < shell.indexOf("'v-trash'"));
});

test('a store app can never take the name assistant', () => {
  assert.match(read('server/lib/appstore.php'), /'chat', 'assistant', 'tomlin'/);
});

test('Assistant shows the conversation Chat › Agents shows, from the shared folder, not from Chat', () => {
  const src = read('src/apps/assistant.ts');
  assert.match(src, /from '\.\/aichat\/agentpane\.ts'/);
  assert.match(src, /agentPane\(app, \{ compact: true/);
  assert.doesNotMatch(src, /from '\.\/chat\//);
  // Chat uses the same pane.
  assert.match(read('src/apps/chat.ts'), /from '\.\/aichat\/agentpane\.ts'/);
});

test('the compact pane has no Connect step: the first question starts the chosen model', () => {
  const pane = read('src/apps/aichat/agentpane.ts');
  assert.match(pane, /const startable = \(\): boolean => compact && /);
  assert.match(pane, /if \(!startable\(\)\) return;\s+await connect\(\);/);
  assert.match(pane, /hidden: compact \}, pick, starBtn, connectBtn/, 'the rows of buttons are not shown in the compact form');
});

test('Assistant has a classic menu bar with small toolbar icons: New chat and Stop', () => {
  const src = read('src/apps/assistant.ts');
  assert.match(src, /classicBar\(\{/);
  for (const m of ["label: 'File'", "label: 'Edit'", "label: 'Ask'", "label: 'View'", 'helpMenu(shell)']) assert.ok(src.includes(m), m);
  assert.match(src, /\{ id: 'new', label: 'New chat', icon: 'new'/);
  assert.match(src, /\{ id: 'stop', label: 'Stop the answer', icon: 'stop'/);
  assert.doesNotMatch(src, /ribbon/i);
});

test('Day and Night: the choice is kept with the AI choices; with none, the window follows the desktop', async () => {
  assert.equal(cleanPrefs({ look: 'night' }).look, 'night');
  assert.equal(cleanPrefs({ look: 'day' }).look, 'day');
  assert.equal('look' in cleanPrefs({ look: 'purple' }), false, 'only day or night is kept');
  assert.equal('look' in cleanPrefs({}), false);
  const fs = new FileSystem(new MemoryStore());
  await changePrefs(fs, p => ({ ...p, look: 'night' }));
  assert.equal((await readPrefs(fs)).look, 'night');
  await changePrefs(fs, p => ({ ...p, look: undefined }));
  assert.equal((await readPrefs(fs)).look, undefined, 'Same as the desktop takes the choice away');
  const src = read('src/apps/assistant.ts');
  assert.match(src, /chosen \?\? \(desktopTheme === 'dark' \? 'night' : 'day'\)/);
  assert.match(src, /attributeFilter: \['data-theme'\]/, 'a change of the desktop scheme shows at once');
});

test('the Assistant styles: both looks, and no letters under 12px', () => {
  const css = read('public/style.css');
  const start = css.indexOf('/* ---- Assistant (src/apps/assistant.ts)');
  assert.ok(start > 0);
  const end = css.indexOf('/* ----', start + 10);
  const block = css.slice(start, end > 0 ? end : undefined);
  assert.match(block, /\.assistant-app\[data-look="night"\]/);
  assert.match(block, /\.assistant-app\[data-look="day"\]/);
  for (const m of block.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) assert.ok(Number(m[1]) >= 12, `font-size ${m[1]}px`);
  // The Chat styles the pane takes over keep to 12px too.
  const chat = css.slice(css.indexOf('/* ---- Chat (src/apps/chat.ts)'), start);
  for (const m of chat.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) assert.ok(Number(m[1]) >= 12, `Chat font-size ${m[1]}px`);
});
