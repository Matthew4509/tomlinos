// The Assistant's side panels (src/apps/assistant/sides.ts), the shorter model names in the pickers, and the default model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('snippets: only names with text are kept, cut to size, at most 200', async () => {
  const { cleanSnippets } = await import('../src/apps/assistant/sides.ts');
  assert.equal(cleanSnippets({}), null, 'not a list: damaged');
  assert.deepEqual(cleanSnippets([{ name: ' Tidy ', text: 'Make it tidy' }, { name: '', text: 'x' }, { name: 'n', text: '  ' }, 5, { name: 'a' }]), [{ name: 'Tidy', text: 'Make it tidy' }]);
  assert.equal(cleanSnippets(Array.from({ length: 300 }, (_, i) => ({ name: `s${i}`, text: 't' })))!.length, 200);
  assert.equal(cleanSnippets([{ name: 'x'.repeat(200), text: 't' }])![0].name.length, 80);
});

test('a snippet goes in where the cursor is, with a space either side where needed', async () => {
  const { insertAt } = await import('../src/apps/assistant/sides.ts');
  assert.deepEqual(insertAt('', 0, 0, 'Hello'), { value: 'Hello', cursor: 5 });
  assert.deepEqual(insertAt('Please fix', 10, 10, 'this text'), { value: 'Please fix this text', cursor: 20 });
  assert.deepEqual(insertAt('ab', 1, 1, 'X'), { value: 'a X b', cursor: 3 });
  assert.deepEqual(insertAt('a old b', 2, 5, 'new'), { value: 'a new b', cursor: 5 }, 'a selection is replaced');
});

test('the Tools panel lists every tool group, the core ones as always there', async () => {
  const { toolGroups } = await import('../src/apps/assistant/sides.ts');
  const groups = toolGroups();
  const names = groups.map(g => g.name);
  for (const n of ['Apps', 'Files', 'Documents', 'Sheet', 'CAD', 'Saving', 'Help']) assert.ok(names.includes(n), n);
  assert.ok(groups.find(g => g.name === 'Apps')!.always, 'Apps is a core group');
  assert.ok(!groups.find(g => g.name === 'CAD')!.always, 'CAD comes while CAD Draft is open');
  assert.ok(groups.every(g => g.count === g.tools.length && g.count > 0));
});

test('the Assistant window has recent chats on the left and tools and snippets on the right', () => {
  const src = read('src/apps/assistant.ts');
  assert.match(src, /h\('div', \{ class: 'assistant-body' \}, side\.left, pane\.el, side\.right\)/);
  const css = read('public/style.css');
  assert.match(css, /@container \(max-width: 640px\) \{ \.assistant-side \{ display: none; \} \}/, 'a narrow window shows the chat only');
  assert.doesNotMatch(css.split('/* The side panels')[1].split('/* Night')[0], /font-size: (?:[0-9]|1[01])px/, 'no text under 12px');
});

test('model names in the pickers are short: no maker, no file path or part number', async () => {
  const { modelLabel } = await import('../src/apps/assistant/engine.ts');
  assert.equal(modelLabel('Qwen3.5-4B-q4f32_1-MLC'), 'Qwen 3.5 4B');
  assert.equal(modelLabel('gemma-2-2b-it-q4f32_1-MLC'), 'Gemma 2 2B');
  const { shortModelName, runnerName } = await import('../src/apps/assistant/runner.ts');
  assert.equal(shortModelName('D:\\TOMLIN\\models\\chat\\Qwen4-35B-A3B-UD-Q2_K_XL-00001-of-00002.gguf'), 'Qwen4-35B-A3B');
  assert.equal(shortModelName('gpt-oss-20b-MXFP4.gguf'), 'gpt-oss-20b');
  assert.equal(shortModelName('/models/Mistral-7B-Instruct.Q4_K_M.gguf'), 'Mistral-7B-Instruct');
  assert.equal(shortModelName('llama3'), 'llama3');
  assert.equal(runnerName({ model: 'Qwen4-35B-A3B-UD-Q2_K_XL-00001-of-00002.gguf' }), 'Local runner: Qwen4-35B-A3B');
  const pane = read('src/apps/aichat/agentpane.ts');
  assert.match(pane, /\$\{modelName\(m\.id\)\} \(this device, \$\{formatSize\(m\.bytes\)\}\)`/);
  assert.doesNotMatch(pane, /\(this PC or your home network\)`\)/);
});

test('a long typed message for a built-in model says only its first part was given', () => {
  assert.match(read('src/apps/aichat/agentkinds.ts'), /r\.inputCut \? 'Your message is long, so only its first part was given to the AI\.'/);
});
