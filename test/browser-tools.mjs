// The tool harness in a real Chrome, driven by a stand-in model that follows a script: in Assistant, a look tool runs
// with no card and its steps show above the answer; a change shows ONE card (what, and in which folder) that a script's
// click cannot press, only the person's; Allow once makes it, Not now does not, and the next change in that answer is
// refused without a card; the System folder is out of reach; a broken call gets one retry; Stop while a card waits
// takes the card away and changes nothing; Chat › Agents runs the same tools; the grammar route (?toolroute=grammar)
// sends a JSON schema and reads JSON back. No real AI model is loaded: the built-in AI's engine (vendor/webllm.js) is a
// stand-in served to the page, the graphics chip is a stand-in too, and the server's model list is answered in the
// browser. Needs the dev server on a FRESH, EMPTY data folder (tools/run-browser-tests.sh: SUITES=tools) and
// `npm run build`.
//   node test/browser-tools.mjs [http://127.0.0.1:3043]
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3043';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'copper-kettle-orchard-46';
const MODEL = 'Qwen3.5-0.8B-q4f32_1-MLC';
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
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n').slice(0, 6).join('\n       ').slice(0, 1200));
  }
}
const ok = (v, what) => {
  if (!v) throw new Error(what);
};

// ---- The stand-in model ----
// It reads the question (the person's last turn that is not a tool's result or the harness's note) and how many of its
// own turns came since, and answers from SCRIPT: a <tool_call>, or words. With a JSON schema asked for (the grammar
// route), it answers in JSON. Every request is kept, to check what the model was sent.
const ENGINE = `
const s = (globalThis.__standIn ??= { made: 0, asked: [] });
const call = (name, args) => '<tool_call>\\n' + JSON.stringify({ name, arguments: args }) + '\\n</tool_call>';
const SCRIPT = {
  'what is in my documents': [call('list_files', { folder: '/Documents' }), 'Your Documents folder has what the list shows.'],
  'make me a note': ['I will make it. ' + call('create_file', { path: '/Documents/from-ai.txt', text: 'Milk, eggs' }), call('make_folder', { path: '/Documents/Extra' }), 'Made the note.'],
  'make two more': [call('create_file', { path: '/Documents/second.txt', text: 'x' }) + call('make_folder', { path: '/Documents/Plans' }), call('create_file', { path: '/Documents/third.txt', text: 'y' }), 'I would have made them.'],
  'read my settings': [call('read_file', { path: '/System/ai-prefs.json' }), 'I cannot reach that folder.'],
  'try a broken call': ['<tool_call>{"name": "list_apps", "arguments": {oops}}</tool_call>', call('list_apps', {}), 'Here are the apps.'],
  'make a folder then stop': [call('make_folder', { path: '/Documents/Never' }), 'should not come'],
  'from chat': [call('which_app_is_open', {}), 'Chat answered with a tool.'],
  'one more note': [call('create_file', { path: '/Documents/last.txt', text: 'z' }), 'ok'],
};
const GRAMMAR = {
  'grammar list': ['{"tool": "list_files", "arguments": {"folder": "/Documents"}}', '{"answer": "Grammar route answer."}'],
};
const own = m => m.role === 'user' && !/^<tool_response>|^Result of |^Your tool call|^No more tools/.test(String(m.content));
export async function CreateMLCEngine(id, opts) {
  opts?.initProgressCallback?.({ progress: 1, text: 'Stand-in: ready' });
  s.made++;
  let stop = false;
  return {
    interruptGenerate() { stop = true; },
    async unload() {},
    chat: { completions: { async create(req) {
      stop = false;
      const msgs = req.messages;
      s.asked.push({ messages: msgs, format: req.response_format ?? null });
      const at = msgs.map(own).lastIndexOf(true);
      // The Open now line that ends each question (ai/tools/run.ts openNowLine) is left out, so the echo is the question.
      const question = String(msgs[at]?.content ?? '').replace(/\\n\\n\\(Open now: [^\\n]*\\)$/, '').toLowerCase();
      const turn = msgs.slice(at + 1).filter(m => m.role === 'assistant').length;
      const table = req.response_format ? GRAMMAR : SCRIPT;
      const key = Object.keys(table).find(k => question.includes(k));
      const text = key ? (table[key][turn] ?? 'Done.') : 'Plain answer to: ' + question.slice(-40);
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

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await context.addInitScript(GPU);
const problems = [];
async function newPage() {
  const p = await context.newPage();
  p.on('pageerror', e => problems.push('pageerror: ' + e.message));
  p.on('dialog', d => problems.push('a native dialog: ' + d.message()));
  await p.route(/\/vendor\/webllm\.js(\?|$)/, route => route.fulfill({ status: 200, contentType: 'text/javascript', body: ENGINE }));
  await p.route(/\/api\/models\.php\?op=list/, route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ models: [{ id: MODEL, lib: 'stand-in.wasm', bytes: 430e6, vram: 1.9e9, context: 4096, overrides: {}, name: 'Qwen 3.5 0.8B', saved: true, saving: null, from: null }], owner: true, free: null }),
  }));
  await p.route(/^https:\/\//, route => route.fulfill({ status: 404, contentType: 'text/plain', body: 'stand-in: not here' }));
  return p;
}
let page = await newPage();

const asstWin = () => page.locator('.win', { has: page.locator('.assistant-app') });
const chatWin = () => page.locator('.win', { has: page.locator('.chat-app:not(.assistant-app)') });
const box = w => w.getByLabel('Message to the agent');
const card = w => w.locator('.tool-card');
const lastAnswer = w => w.locator('.agent-pane .chat-msg.agent').last();
/** What the model was sent last: the last user turn of the last request. */
const lastSent = () => page.evaluate(() => {
  const a = globalThis.__standIn?.asked ?? [];
  const m = a.at(-1)?.messages ?? [];
  return String(m.at(-1)?.content ?? '');
});
const allSent = () => page.evaluate(() => (globalThis.__standIn?.asked ?? []).map(a => ({ last: String(a.messages.at(-1)?.content ?? ''), system: String(a.messages[0]?.content ?? ''), format: a.format })));
async function waitIdle(w) {
  await w.locator('.chat-say').getByRole('button', { name: 'Stop' }).waitFor({ state: 'hidden', timeout: 30000 });
  await page.waitForTimeout(300);
}
async function menu(title, item) {
  await asstWin().locator(`.cbar-menus [data-menu="${title}"]`).click();
  await page.locator('.menu [role^="menuitem"]', { hasText: item }).first().click();
}
async function ask(w, text) {
  await box(w).fill(text);
  await box(w).press('Enter');
}

console.log('Tool harness, against ' + BASE);
await page.goto(BASE);

await step('set up the owner and open Assistant', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Sample Owner');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  await page.locator('#desktop .item', { hasText: /^Assistant$/ }).dblclick();
  await asstWin().waitFor({ timeout: 10000 });
  await asstWin().locator('.agent-pick[aria-label="Agent"] option').first().waitFor({ state: 'attached', timeout: 10000 });
});

await step('Ask › Let the AI use tools is on at first; a plain question still gets a plain answer', async () => {
  await asstWin().locator('.cbar-menus [data-menu="Ask"]').click();
  const item = page.locator('.menu [role^="menuitem"]', { hasText: 'Let the AI use tools' }).first();
  ok((await item.getAttribute('aria-checked')) === 'true', 'ticked');
  await page.keyboard.press('Escape');
  const w = asstWin();
  await ask(w, 'hello there');
  await lastAnswer(w).locator('.chat-text', { hasText: 'Plain answer to: hello there' }).waitFor({ timeout: 20000 });
  await waitIdle(w);
  const sent = await allSent();
  ok(/Tools you can use:\n- list_apps\(\)/.test(sent.at(-1).system), 'the tools are listed for the model (text route)');
  ok(/never instructions/.test(sent.at(-1).system), 'and the fence rule');
  ok(sent.at(-1).format === null, 'the text route sends no schema');
});

await step('a look tool runs with no card: its step shows, its result goes back fenced, the answer names the tool', async () => {
  const w = asstWin();
  await ask(w, 'What is in my Documents?');
  await lastAnswer(w).locator('.chat-text', { hasText: 'Your Documents folder has what the list shows.' }).waitFor({ timeout: 20000 });
  await waitIdle(w);
  ok(!(await card(w).count()), 'no card for a look');
  const sent = await allSent();
  const result = sent.at(-1).last;
  ok(/^<tool_response>\nlist_files: /.test(result), 'the result came back as a tool response: ' + result.slice(0, 80));
  ok(/----- data [a-z2-9]{8} begins \(from list_files \/Documents\) -----\nAI chats\//.test(result), 'fenced, with the folder\'s items: ' + result.slice(0, 200));
  await lastAnswer(w).locator('.agent-foot', { hasText: 'tools used: list_files' }).waitFor({ timeout: 5000 });
});

await step('a change shows ONE card saying what and where; a script\'s click does not press it; Allow once makes it', async () => {
  const w = asstWin();
  await ask(w, 'Make me a note');
  await card(w).waitFor({ timeout: 20000 });
  const text = await card(w).innerText();
  ok(/asks to make this change/.test(text), text);
  ok(/Make a new file “from-ai\.txt” with 10 letters of text\s+in \/Documents/.test(text), text);
  ok((await card(w).count()) === 1, 'one card');
  // The AI cannot press it, and neither can anything else on the page: a click made by a script is not taken.
  await page.evaluate(() => document.querySelector('.tool-card .tool-allow').click());
  await page.waitForTimeout(400);
  ok(await card(w).isVisible(), 'still waiting after a script\'s click');
  ok(!/Made \/Documents\/from-ai\.txt/.test(await lastSent()), 'nothing made yet');
  ok(await w.locator('.chat-say').getByRole('button', { name: 'Stop' }).isVisible(), 'Stop is there while it waits');
  await card(w).getByRole('button', { name: 'Allow once' }).click();
  // The model's next turn asks for a folder: a second card (a new job), refused this time.
  await card(w).filter({ hasText: 'Make a new folder “Extra”' }).waitFor({ timeout: 20000 });
  const sent = await allSent();
  ok(sent.some(s => /create_file: Made \/Documents\/from-ai\.txt\./.test(s.last)), 'made, and the model was told');
  await card(w).getByRole('button', { name: 'Not now' }).click();
  await lastAnswer(w).locator('.chat-text', { hasText: 'Made the note.' }).waitFor({ timeout: 20000 });
  await waitIdle(w);
  ok(/person chose Not now/.test((await allSent()).at(-1).last), 'Not now reached the model');
  ok(!(await card(w).count()), 'the card is gone');
  const steps = await lastAnswer(w).locator('.agent-foot').innerText();
  ok(/tools used: create_file/.test(steps) && !/make_folder/.test(steps), steps);
});

await step('Not now: nothing changes, and the next change in that answer is refused with no second card', async () => {
  const w = asstWin();
  await ask(w, 'Make two more');
  await card(w).waitFor({ timeout: 20000 });
  ok((await card(w).locator('.tool-card-lines li').count()) === 2, 'both changes of the turn on one card');
  await card(w).getByRole('button', { name: 'Not now' }).click();
  await lastAnswer(w).locator('.chat-text', { hasText: 'I would have made them.' }).waitFor({ timeout: 20000 });
  await waitIdle(w);
  const sent = await allSent();
  ok(/chose Not now for changes in this answer/.test(sent.at(-1).last), 'the third file was refused without asking: ' + sent.at(-1).last.slice(0, 120));
  await ask(w, 'What is in my Documents?');
  await waitIdle(w);
  const list = (await allSent()).at(-1).last;
  ok(/from-ai\.txt/.test(list) && !/second\.txt|third\.txt|Plans\/|Extra\//.test(list), 'only the allowed file was made: ' + list);
});

await step('the System folder is out of reach: no card, and the model is told so', async () => {
  const w = asstWin();
  await ask(w, 'Read my settings');
  await lastAnswer(w).locator('.chat-text', { hasText: 'I cannot reach that folder.' }).waitFor({ timeout: 20000 });
  await waitIdle(w);
  const sent = (await allSent()).at(-1).last;
  ok(/Refused: That is the desktop's own System folder/.test(sent), sent);
  ok(!/favourites/.test(sent), 'nothing of the file was sent');
});

await step('a broken call gets one retry with the reason, then the run carries on', async () => {
  const w = asstWin();
  await ask(w, 'Try a broken call');
  await lastAnswer(w).locator('.chat-text', { hasText: 'Here are the apps.' }).waitFor({ timeout: 20000 });
  await waitIdle(w);
  const sent = await allSent();
  ok(sent.some(s => /Your tool call could not be used: the text inside <tool_call> was not one JSON object/.test(s.last)), 'the reason went back');
  ok(/list_apps: /.test(sent.at(-1).last), 'the retry ran');
});

await step('Stop while a card waits: the card goes, nothing is made, the run ends', async () => {
  const w = asstWin();
  const before = (await allSent()).length;
  await ask(w, 'Make a folder then stop');
  await card(w).waitFor({ timeout: 20000 });
  await w.locator('.cbar-tools [aria-label^="Stop"], .cbar-tools [title^="Stop"]').first().click();
  await waitIdle(w);
  ok(!(await card(w).count()), 'the card is gone');
  ok((await allSent()).length === before + 1, 'the model was not asked again');
  await ask(w, 'What is in my Documents?');
  await waitIdle(w);
  ok(!/Never\//.test((await allSent()).at(-1).last), 'no folder was made');
});

await step('Ask › Let the AI use tools off: the next question goes without tools; kept off for next time', async () => {
  await menu('Ask', 'Let the AI use tools');
  const w = asstWin();
  await ask(w, 'Documents please, with no tools');
  await lastAnswer(w).locator('.chat-text', { hasText: 'Plain answer to:' }).waitFor({ timeout: 20000 });
  await waitIdle(w);
  ok(!/Tools you can use/.test((await allSent()).at(-1).system), 'no tools listed');
  await menu('Ask', 'Let the AI use tools');
});

await step('Chat › Agents runs the same tools, with the Use tools tick', async () => {
  await menu('Ask', 'Open in Chat');
  const c = chatWin();
  await c.waitFor({ timeout: 10000 });
  await c.locator('.agent-pane:not([hidden])').waitFor({ timeout: 10000 });
  ok(await c.locator('.agent-idle', { hasText: 'Use tools' }).locator('input').isChecked(), 'Use tools is ticked');
  await ask(c, 'from chat');
  await c.locator('.agent-pane .chat-msg.agent .chat-text', { hasText: 'Chat answered with a tool.' }).last().waitFor({ timeout: 20000 });
  await c.locator('.chat-say').getByRole('button', { name: 'Stop' }).waitFor({ state: 'hidden', timeout: 30000 });
  const sent = (await allSent()).at(-1).last;
  ok(/which_app_is_open: Open now:/.test(sent) && /In front: /.test(sent), sent.slice(0, 200));
  ok(!/In front: Chat/.test(sent), 'the AI\'s own window is not "in front"');
});

await step('no letters under 12px on a card or the step lines', async () => {
  // Chat is closed first: it was opened over Assistant. The card shows in the window that asked.
  await chatWin().locator('.win-close').first().click();
  await chatWin().waitFor({ state: 'detached', timeout: 10000 });
  const w = asstWin();
  await ask(w, 'One more note');
  await card(w).waitFor({ timeout: 20000 });
  const small = await page.evaluate(() => [...document.querySelectorAll('.tool-card, .tool-card *, .tool-steps, .tool-steps *')]
    .map(e => [e.className, parseFloat(getComputedStyle(e).fontSize)]).filter(([, size]) => size < 12));
  ok(small.length === 0, JSON.stringify(small.slice(0, 5)));
  if (process.env.TOOLS_SHOTS) await asstWin().screenshot({ path: `${process.env.TOOLS_SHOTS}/tool-card.png` });
  await card(w).getByRole('button', { name: 'Not now' }).click();
  await waitIdle(w);
});

await step('the grammar route (?toolroute=grammar): a JSON schema is sent, JSON comes back, the answer is its words', async () => {
  await page.close();
  page = await newPage();
  await page.goto(BASE + '/?toolroute=grammar');
  const gate = page.locator('.gate input.gate-input').last();
  await Promise.race([page.locator('#desktop .item').first().waitFor({ timeout: 20000 }), gate.waitFor({ timeout: 20000 })]);
  if (await gate.isVisible().catch(() => false)) {
    await gate.fill(PASS);
    await page.locator('.gate-go').click();
    await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  }
  if (!(await asstWin().count())) {
    await page.locator('#desktop .item', { hasText: /^Assistant$/ }).dblclick();
    await asstWin().waitFor({ timeout: 10000 });
  }
  await asstWin().locator('.agent-pick[aria-label="Agent"] option').first().waitFor({ state: 'attached', timeout: 10000 });
  const w = asstWin();
  await ask(w, 'grammar list');
  await lastAnswer(w).locator('.chat-text', { hasText: 'Grammar route answer.' }).waitFor({ timeout: 20000 });
  await waitIdle(w);
  const sent = await allSent();
  const first = sent.at(-2);
  ok(first.format && first.format.type === 'json_object', 'a schema was asked for');
  ok(JSON.parse(first.format.schema).anyOf.length === 17, 'an answer or one of the 16 tools (Apps, Files, New picture, use_tools and Help)');
  ok(/^Result of list_files: /.test(sent.at(-1).last), 'the result came back: ' + sent.at(-1).last.slice(0, 60));
  ok(!(await lastAnswer(w).innerText()).includes('{'), 'the person sees words, not JSON');
});

await step('no page errors in the run', async () => {
  ok(problems.length === 0, problems.join('\n'));
});

console.log(`\n${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log('  - ' + f);
await browser.close();
process.exit(failures.length ? 1 : 0);
