// Help from the apps' own words in a real Chrome, driven by a stand-in model that follows a script: Help › Ask... in
// Light Notes opens Assistant on Light Notes (its title says so); with tools on, search_help brings back Light Notes'
// own Edit menu and show_me lights the Edit menu title in Light Notes' window (no menu opens, nothing is clicked);
// Help › Ask... in Write moves Assistant to Write; with tools off, a plain help question is sent with Write's passages
// (its Tools menu, "Place: Tools") and the rule to say plainly when they do not answer; and with Qwen 3.5 0.8B chosen,
// a help question is not answered by it: "Start help with" offers Gemma 2 2B, which starts and answers. No real AI
// model is loaded: the built-in AI's engine (vendor/webllm.js) and the graphics chip are stand-ins served to the page,
// and the server's model list is answered in the browser. Needs the dev server on a FRESH, EMPTY data folder
// (tools/run-browser-tests.sh: SUITES=help) and `npm run build` (which writes app/help-index.json).
//   node test/browser-help.mjs [http://127.0.0.1:3043]
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3043';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'willow-lantern-meadow-58';
const SMALL = 'Qwen3.5-0.8B-q4f32_1-MLC';
const GEMMA = 'gemma-2-2b-it-q4f32_1-MLC';
let passed = 0;
const failures = [];
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
async function step(name, fn) {
  if (ONLY && !ONLY.test(name)) return;
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n').slice(0, 8).join('\n       ').slice(0, 1500));
  }
}
const ok = (v, what) => {
  if (!v) throw new Error(what);
};

// ---- The stand-in model (as in browser-tools.mjs): a script by question, every request kept ----
const ENGINE = `
const s = (globalThis.__standIn ??= { made: [], asked: [] });
const call = (name, args) => '<tool_call>\\n' + JSON.stringify({ name, arguments: args }) + '\\n</tool_call>';
const SCRIPT = {
  'how do i undo here': [call('search_help', { question: 'how do I undo' }), call('show_me', { place: 'Edit › Undo' }), 'Use Edit › Undo (Ctrl+Z).'],
};
const own = m => m.role === 'user' && !/^<tool_response>|^Result of |^Your tool call|^No more tools/.test(String(m.content));
export async function CreateMLCEngine(id, opts) {
  opts?.initProgressCallback?.({ progress: 1, text: 'Stand-in: ready' });
  s.made.push(id);
  let stop = false;
  return {
    interruptGenerate() { stop = true; },
    async unload() {},
    chat: { completions: { async create(req) {
      stop = false;
      const msgs = req.messages;
      s.asked.push({ model: id, messages: msgs });
      const at = msgs.map(own).lastIndexOf(true);
      const question = String(msgs[at]?.content ?? '').toLowerCase();
      const turn = msgs.slice(at + 1).filter(m => m.role === 'assistant').length;
      const key = Object.keys(SCRIPT).find(k => question.includes(k));
      const text = key ? (SCRIPT[key][turn] ?? 'Done.') : 'Plain answer from ' + id + ' to: ' + question.slice(-40);
      const pieces = text.match(/[\\s\\S]{1,8}/g) ?? [];
      return (async function* () {
        for (const p of pieces) {
          if (stop) break;
          await new Promise(r => setTimeout(r, 15));
          yield { choices: [{ delta: { content: p } }] };
        }
        yield { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { completion_tokens: pieces.length, extra: { decode_tokens_per_s: 20 } } };
      })();
    } } },
  };
}
export async function deleteModelAllInfoInCache() {}
`;
const GPU = `
Object.defineProperty(Navigator.prototype, 'gpu', { configurable: true, get: () => ({
  requestAdapter: async () => ({ features: new Set(['shader-f16']), info: { vendor: 'stand-in', architecture: '', description: 'test chip' } }),
}) });
`;
const model = (id, name, bytes) => ({ id, lib: 'stand-in.wasm', bytes, vram: bytes * 4, context: 4096, overrides: {}, name, saved: true, saving: null, from: null });

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
await context.addInitScript(GPU);
const problems = [];
const page = await context.newPage();
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
page.on('dialog', d => problems.push('a native dialog: ' + d.message()));
await page.route(/\/vendor\/webllm\.js(\?|$)/, route => route.fulfill({ status: 200, contentType: 'text/javascript', body: ENGINE }));
await page.route(/\/api\/models\.php\?op=list/, route => route.fulfill({
  status: 200, contentType: 'application/json',
  body: JSON.stringify({ models: [model(SMALL, 'Qwen 3.5 0.8B', 430e6), model(GEMMA, 'Gemma 2 2B', 1.4e9)], owner: true, free: null }),
}));
await page.route(/^https:\/\//, route => route.fulfill({ status: 404, contentType: 'text/plain', body: 'stand-in: not here' }));

const asstWin = () => page.locator('.win', { has: page.locator('.assistant-app') });
const notesWin = () => page.locator('.win', { has: page.locator('.editor') });
const writeWin = () => page.locator('.win', { has: page.locator('.write-app, .pm-wrap, .write') }).first();
const box = () => asstWin().getByLabel('Message to the agent');
const lastAnswer = () => asstWin().locator('.agent-pane .chat-msg.agent').last();
const asked = () => page.evaluate(() => (globalThis.__standIn?.asked ?? []).map(a => ({ model: a.model, system: String(a.messages[0]?.content ?? ''), last: String(a.messages.at(-1)?.content ?? '') })));
async function waitIdle() {
  await asstWin().locator('.chat-say').getByRole('button', { name: 'Stop' }).waitFor({ state: 'hidden', timeout: 30000 });
  await page.waitForTimeout(300);
}
async function openApp(id, label) {
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill(label);
  await page.locator(`.start-menu [data-app="${id}"]`).first().click();
}
/** Help › Ask... in a window's own menu bar, as the person would choose it. */
async function askFrom(win) {
  await win.locator('.cbar-menus [data-menu="Help"]').click();
  await page.locator('.menu [role^="menuitem"]', { hasText: 'Ask...' }).first().click();
  await asstWin().waitFor({ timeout: 10000 });
}
async function ask(text) {
  await box().fill(text);
  await box().press('Enter');
}
async function setTools(on) {
  await asstWin().locator('.cbar-menus [data-menu="Ask"]').click();
  const item = page.locator('.menu [role^="menuitem"]', { hasText: 'Let the AI use tools' }).first();
  const now = (await item.getAttribute('aria-checked')) === 'true';
  if (now !== on) await item.click();
  else await page.keyboard.press('Escape');
}

console.log('Help from the apps\' own words, against ' + BASE);
await page.goto(BASE);

await step('set up the owner', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Sample Owner');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
});

await step('the build wrote the help index beside the code', async () => {
  const r = await page.evaluate(async () => {
    const res = await fetch('app/help-index.json');
    const j = await res.json();
    return { ok: res.ok, n: j.passages.length, edit: j.passages.find(p => p.id === 'editor:menu:edit')?.text ?? '' };
  });
  ok(r.ok && r.n > 300, JSON.stringify(r).slice(0, 200));
  ok(/Edit › Undo \(Ctrl\+Z\)/.test(r.edit), r.edit);
});

await step('Help › Ask... in Light Notes opens Assistant on Light Notes', async () => {
  await openApp('editor', 'Light Notes');
  await notesWin().waitFor({ timeout: 10000 });
  await askFrom(notesWin());
  await asstWin().locator('.win-title-text', { hasText: 'Assistant: help with Light Notes' }).waitFor({ timeout: 5000 });
  await asstWin().locator('.agent-pick[aria-label="Agent"] option').first().waitFor({ state: 'attached', timeout: 10000 });
  ok((await asstWin().locator('.agent-pick[aria-label="Agent"]').inputValue()) === `device:${GEMMA}`, 'Gemma 2 2B is the pick (the 0.8B is not chosen first)');
});

await step('tools on: search_help gives Light Notes\' own Edit menu, show_me lights the Edit menu title (no menu opens, nothing clicked)', async () => {
  await setTools(true);
  await ask('How do I undo here?');
  await lastAnswer().locator('.chat-text', { hasText: 'Use Edit › Undo (Ctrl+Z).' }).waitFor({ timeout: 30000 });
  const sent = await asked();
  ok(/opened you from Light Notes's Help menu/.test(sent.at(-1).system), 'the model is told where it was asked from');
  const result = sent.find(s => /^<tool_response>\nsearch_help: /.test(s.last))?.last ?? '';
  ok(/\[1\] Light Notes: the Edit menu\nPlace: Edit\nEdit › Undo \(Ctrl\+Z\)/.test(result), 'Light Notes\' Edit menu first: ' + result.slice(0, 300));
  ok(/show_me: Lit the Edit menu in Light Notes's window \(Undo is in it\)/.test(sent.at(-1).last), sent.at(-1).last.slice(0, 200));
  const lit = notesWin().locator('.cbar-menus [data-menu="Edit"].help-lit');
  ok(await lit.count() === 1, 'the Edit menu title in Light Notes is lit');
  ok((await notesWin().locator('.cbar-menus [data-menu="Edit"]').getAttribute('aria-expanded')) === 'false', 'its menu is not open');
  ok(!(await page.locator('.menu').filter({ hasText: 'Find next' }).isVisible().catch(() => false)), 'no Edit menu showing');
  await page.locator('.help-lit-note', { hasText: 'Undo is in this menu' }).waitFor({ timeout: 2000 });
  await waitIdle();
  await lastAnswer().locator('.agent-foot', { hasText: 'tools used: search_help, show_me' }).waitFor({ timeout: 5000 });
  // The light goes by itself.
  await lit.waitFor({ state: 'detached', timeout: 9000 });
});

await step('Help › Ask... in Write moves Assistant to Write; with tools off a help question goes with Write\'s passages', async () => {
  await openApp('write', 'Write');
  const w = page.locator('.win.active');
  await w.locator('.cbar-menus [data-menu="Help"]').waitFor({ timeout: 15000 });
  await askFrom(w);
  await asstWin().locator('.win-title-text', { hasText: 'Assistant: help with Write' }).waitFor({ timeout: 5000 });
  await setTools(false);
  await ask('How can I count the words in my essay?');
  await lastAnswer().locator('.chat-text', { hasText: 'Plain answer from' }).waitFor({ timeout: 30000 });
  await waitIdle();
  const sent = (await asked()).at(-1);
  ok(/The person asked from Write's Help menu/.test(sent.system), 'asked from Write: ' + sent.system.slice(0, 200));
  ok(/name the place as the passage gives it, with menus joined by ›/.test(sent.system), 'the rule to name the place');
  ok(/say plainly that you did not find it in TOMLIN OS's help/.test(sent.system), 'the rule to say plainly');
  ok(/Write: the Tools menu\nPlace: Tools\n[\s\S]*Tools › Word count\.\.\./.test(sent.system), 'Write\'s Tools menu: ' + sent.system.slice(0, 900));
  ok(sent.system.length < 4200, `fitted to the built-in model's room: ${sent.system.length} letters`);
});

await step('a plain question that is not about the apps goes without passages', async () => {
  await ask('write me a short poem about rain');
  await lastAnswer().locator('.chat-text', { hasText: 'poem about rain' }).waitFor({ timeout: 30000 });
  await waitIdle();
  const sent = (await asked()).at(-1);
  // Asked from Write's Help menu, so the "say plainly" line stays; no passages are sent with it.
  ok(!/\[1\] /.test(sent.system), 'no passages: ' + sent.system.slice(0, 400));
});

await step('the Help model rule: with Qwen 3.5 0.8B chosen, "Start help with" offers Gemma 2 2B instead of answering', async () => {
  const before = (await asked()).length;
  await asstWin().locator('.agent-pick[aria-label="Agent"]').selectOption(`device:${SMALL}`);
  await ask('How do I add page numbers?');
  const offer = asstWin().locator('.agent-note', { hasText: 'Qwen 3.5 0.8B is too small to answer help questions well. Start help with:' });
  await offer.waitFor({ timeout: 10000 });
  ok((await asked()).length === before, 'nothing was sent to the 0.8B');
  ok((await box().inputValue()) === 'How do I add page numbers?', 'the question waits in the box');
  await offer.getByRole('button', { name: 'Gemma 2 2B' }).click();
  await lastAnswer().locator('.chat-text', { hasText: 'Plain answer from ' + GEMMA }).waitFor({ timeout: 30000 });
  await waitIdle();
  const sent = (await asked()).at(-1);
  ok(sent.model === GEMMA && /Format › Page › Page numbers/.test(sent.system), 'Gemma answered with Write\'s passages');
});

await step('no page errors in the run', async () => {
  ok(problems.length === 0, problems.join('\n'));
});

console.log(`\n${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log('  - ' + f);
await browser.close();
process.exit(failures.length ? 1 : 0);
