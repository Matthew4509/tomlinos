// Tools for Claude and OpenRouter, Auto-approve and the lock setting, in a real Chrome. Claude and OpenRouter are
// stand-ins on 127.0.0.1 (test/fake-anthropic.mjs, fake-openrouter.mjs; the PHP server reaches them because the test
// run sets DESKTOP_AI_TEST_URL and DESKTOP_OR_TEST_URL), and the built-in AI's engine and the graphics chip are
// stand-ins served to the page, so no real AI model is loaded and nothing leaves this computer. Needs the dev server
// on a FRESH, EMPTY data folder (tools/run-browser-tests.sh: SUITES=aitools, ports 3190 and 3192) and `npm run build`.
//   node test/browser-aitools.mjs [http://127.0.0.1:3043]
import { chromium } from 'playwright-core';
import { startFakeAnthropic, KEY, SIGNATURE } from './fake-anthropic.mjs';
import { startFakeOpenRouter, OR_KEY } from './fake-openrouter.mjs';
import { Workbook } from '../src/apps/sheet/workbook.ts';
import { newDrawing, writeTcad } from '../src/apps/cad/model.ts';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3043';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'copper-kettle-orchard-46';
const MODEL = 'Qwen3.5-0.8B-q4f32_1-MLC';
let passed = 0;
const failures = [];
async function step(name, fn) {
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

// The built-in stand-in: a question with "slowly" is answered a word at a time over a few seconds; "folder slowly"
// ends in a tool call. It counts its unloads.
const ENGINE = `
const s = (globalThis.__standIn ??= { made: 0, unloaded: 0, stopped: 0 });
export async function CreateMLCEngine(id, opts) {
  opts?.initProgressCallback?.({ progress: 1, text: 'Stand-in: ready' });
  s.made++;
  let stop = false;
  return {
    interruptGenerate() { stop = true; s.stopped++; },
    async unload() { s.unloaded++; },
    chat: { completions: { async create(req) {
      stop = false;
      const msgs = req.messages;
      const last = String(msgs.at(-1).content);
      const slow = 'one two three four five six seven eight nine ten '.repeat(3);
      const text = /^<tool_response>/.test(last) ? 'Folder job finished.'
        : /folder slowly/i.test(last) ? slow + '<tool_call>\\n{"name": "make_folder", "arguments": {"path": "/Documents/Later"}}\\n</tool_call>'
        : /slowly/i.test(last) ? slow + 'THE END' : 'Plain answer.';
      const pieces = text.match(/[\\s\\S]{1,6}/g);
      return (async function* () {
        for (const p of pieces) {
          if (stop) break;
          await new Promise(r => setTimeout(r, 60));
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

const claude = await startFakeAnthropic(3190);
const router = await startFakeOpenRouter(3192);
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await context.addInitScript(GPU);
const problems = [];
const page = await context.newPage();
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
page.on('dialog', d => problems.push('a native dialog: ' + d.message()));
await page.route(/\/vendor\/webllm\.js(\?|$)/, route => route.fulfill({ status: 200, contentType: 'text/javascript', body: ENGINE }));
await page.route(/\/api\/models\.php\?op=list/, route => route.fulfill({
  status: 200, contentType: 'application/json',
  body: JSON.stringify({ models: [{ id: MODEL, lib: 'stand-in.wasm', bytes: 430e6, vram: 1.9e9, context: 4096, overrides: {}, name: 'Qwen 3.5 0.8B', saved: true, saving: null, from: null }], owner: true, free: null }),
}));
await page.route(/^https:\/\//, route => route.fulfill({ status: 404, contentType: 'text/plain', body: 'stand-in: not here' }));

const asst = () => page.locator('.win', { has: page.locator('.assistant-app') });
const settings = () => page.locator('.win', { has: page.locator('.set-ai') });
const box = () => asst().getByLabel('Message to the agent');
const card = () => asst().locator('.tool-card');
const lastAnswer = () => asst().locator('.agent-pane .chat-msg.agent').last();
const pick = () => asst().locator('.agent-pick[aria-label="Agent"]');
const autoBox = () => settings().getByLabel('Auto-approve', { exact: true });
const lockPick = () => settings().getByLabel('When the screen locks', { exact: true });
const api = (file, op, body) => page.evaluate(async ([file, op, body]) => {
  const res = await fetch(`api/${file}.php?op=${op}`, { method: body ? 'POST' : 'GET', headers: { 'X-Desktop-Store': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}, [file, op, body]);
const messagesSent = () => claude.requests.filter(r => r.path.startsWith('/v1/messages')).map(r => r.body);

/** Brings the Assistant to the front (a window the AI opened lies over it), as a person would, by its task button. */
async function front() {
  if (await asst().evaluate(el => el.classList.contains('active'))) return;
  const title = (await asst().locator('.win-title-text').first().innerText()).trim();
  await page.locator(`.tasks button[title="${title}"]`).first().click();
}
async function press(button, having) {
  const c = having ? card().filter({ hasText: having }) : card();
  await c.waitFor({ timeout: 20000 });
  await front();
  await c.getByRole('button', { name: button }).click();
}
async function idle() {
  await asst().locator('.chat-say').getByRole('button', { name: 'Stop' }).waitFor({ state: 'hidden', timeout: 30000 });
  await page.waitForTimeout(300);
}
async function ask(text) {
  await box().fill(text);
  await box().press('Enter');
}
async function answered(words) {
  await lastAnswer().locator('.chat-text', { hasText: words }).waitFor({ timeout: 30000 });
  await idle();
}
async function openStart(label) {
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill(label.toLowerCase());
  await page.locator(`.start-menu [data-label="${label.toLowerCase()}"]`).first().click();
}
async function openAssistant() {
  await page.locator('#desktop .item', { hasText: /^Assistant$/ }).dblclick();
  await asst().waitFor({ timeout: 10000 });
  await pick().locator('option').first().waitFor({ state: 'attached', timeout: 10000 });
  await page.waitForTimeout(500);
}
async function openSettings() {
  await openStart('Settings');
  await autoBox().waitFor({ state: 'attached', timeout: 10000 });
  await page.waitForTimeout(400);
}
const closeSettings = () => settings().locator('.win-close').first().click();

console.log('AI tools, Auto-approve and the lock, against ' + BASE);
await page.goto(BASE);
let userName = '';

await step('set up the owner, save the stand-in keys, open Assistant', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Sample');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  userName = (await api('auth', 'status')).data.user.name;
  ok((await api('ai', 'save', { key: KEY, model: 'claude-sonnet-5', cap: '5' })).status === 200, 'Claude key saved');
  ok((await api('openrouter', 'save', { key: OR_KEY, model: 'stand-in/tools', cap: '5' })).status === 200, 'OpenRouter key saved');
  await openAssistant();
});

await step('Settings › AI: Auto-approve is off at first; a script\'s click on the box or its words does not tick it; a real click does', async () => {
  await openSettings();
  ok(!(await autoBox().isChecked()), 'off at first');
  ok((await lockPick().inputValue()) === 'keep', 'the lock choice is Keep at first');
  await autoBox().evaluate(el => el.click());
  await autoBox().evaluate(el => el.closest('label').click());
  await autoBox().evaluate(el => el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  ok(!(await autoBox().isChecked()), 'still off after scripted clicks');
  await closeSettings();
  await openSettings();
  ok(!(await autoBox().isChecked()), 'and nothing was kept');
});

await step('Claude gets the tools: a change shows the card; Not now changes nothing', async () => {
  await closeSettings();
  await pick().selectOption('claude');
  await ask('Make me a note');
  await card().waitFor({ timeout: 20000 });
  ok(/Make a new file “from-claude\.txt”/.test(await card().innerText()), await card().innerText());
  const sent = messagesSent()[0];
  ok(sent.tools.some(t => t.name === 'create_file') && sent.tools.some(t => t.name === 'use_tools') && !sent.tools.some(t => t.name === 'view_image'), 'the core tools went; no picture is open, so no view_image');
  await card().getByRole('button', { name: 'Not now' }).click();
  await answered('Stand-in Claude was told: Not done');
});

await step('a look runs with no card; Claude\'s thinking block goes back with its call; a System file is not sent', async () => {
  await ask('What is in my Documents?');
  await answered('Stand-in Claude was told: ');
  const turns = messagesSent().at(-1).messages.at(-2).content;
  ok(turns[0].type === 'thinking' && turns[0].signature === SIGNATURE && turns[1].type === 'tool_use', JSON.stringify(turns));
  await ask('read my settings');
  await answered('Stand-in Claude was told: Refused');
  ok(!JSON.stringify(messagesSent().at(-1)).includes('favourites'), 'nothing of the settings file went');
});

await step('Auto-approve ticked by a real click: the change is made with no card, listed in the chat, and kept', async () => {
  await openSettings();
  await autoBox().click();
  ok(await autoBox().isChecked(), 'ticked');
  await page.waitForTimeout(600);
  await closeSettings();
  await openSettings();
  ok(await autoBox().isChecked(), 'kept');
  await closeSettings();
  await ask('Make me a note');
  await answered('Stand-in Claude was told: Made /Documents/from-claude.txt');
  ok(!(await card().count()), 'no card');
  const done = await lastAnswer().locator('.tool-done').innerText();
  ok(/Done without asking: Make a new file “from-claude\.txt” with 10 letters of text in \/Documents/.test(done), done);
  await page.reload();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  await openAssistant();
  await lastAnswer().locator('.tool-done', { hasText: 'from-claude.txt' }).waitFor({ timeout: 10000 });
});

await step('view_image reaches Claude as a picture', async () => {
  await openStart('Photo Editor');
  await page.locator('.win', { has: page.locator('.pe-status') }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(800);
  await pick().selectOption('claude');
  await ask('look at my picture');
  await answered('Stand-in Claude saw a picture: image/png');
  await page.locator('.win', { has: page.locator('.pe-status') }).locator('.win-close').first().click();
});

await step('OpenRouter gets the tools too: with Auto-approve on, its change is made and listed', async () => {
  await pick().selectOption('openrouter');
  await ask('Make me a note please');
  await answered('Stand-in OpenRouter was told: Made /Documents/from-router.txt');
  ok(!(await card().count()), 'no card');
  await lastAnswer().locator('.tool-done', { hasText: 'from-router.txt' }).waitFor();
});

await step('an OpenRouter model that takes no tools answers without them, and says so', async () => {
  ok((await api('openrouter', 'save', { model: 'stand-in/no-tools', cap: '5' })).status === 200, 'model changed');
  await ask('hello');
  await answered('Stand-in OpenRouter answer.');
  await asst().locator('.agent-note', { hasText: 'takes no tools' }).waitFor({ timeout: 5000 });
});

await step('Auto-approve unticked: the card is back, and Stop takes it away with nothing done', async () => {
  await openSettings();
  await autoBox().click();
  await page.waitForTimeout(600);
  await closeSettings();
  await pick().selectOption('claude');
  const before = claude.requests.length;
  await ask('Make a folder for me');
  await card().waitFor({ timeout: 20000 });
  await asst().locator('.chat-say').getByRole('button', { name: 'Stop' }).click();
  await card().waitFor({ state: 'detached', timeout: 10000 });
  await idle();
  ok(claude.requests.length === before + 1, 'no further step was sent');
});

async function lockNow() {
  await page.keyboard.press('Alt+l');
  await page.locator('#layer-lock .saver-reader, #layer-lock .fake-sheet').first().waitFor({ timeout: 15000 });
}
async function unlock() {
  await page.locator('.reader-login-link').click();
  await page.locator('.reader-login input[autocomplete="username"]').fill(userName);
  await page.locator('.reader-login input[type=password]').fill(PASS);
  await page.locator('.reader-login button[type=submit]').click();
  await page.locator('#layer-lock').waitFor({ state: 'hidden', timeout: 15000 });
}
const engine = () => page.evaluate(() => globalThis.__standIn);
const chooseDevice = () => pick().selectOption(`device:${MODEL}`);

await step('"Keep the model loaded": the answer carries on behind the lock; a change waits until the unlock', async () => {
  await openSettings();
  await autoBox().click();
  await page.waitForTimeout(500);
  await closeSettings();
  await chooseDevice();
  await ask('make a folder slowly');
  await lastAnswer().locator('.chat-text', { hasText: 'one two' }).waitFor({ timeout: 20000 });
  await lockNow();
  await page.waitForTimeout(6000);
  ok((await engine()).unloaded === 0 && (await engine()).stopped === 0, 'nothing stopped or unloaded: ' + JSON.stringify(await engine()));
  await unlock();
  await answered('Folder job finished.');
  await lastAnswer().locator('.tool-done', { hasText: 'Later' }).waitFor({ timeout: 5000 });
});

await step('"Free the CPU and GPU": locking stops the answer and unloads the model; the next question loads it again', async () => {
  await openSettings();
  await lockPick().selectOption('free');
  await page.waitForTimeout(600);
  await closeSettings();
  const made = (await engine()).made;
  await ask('count slowly');
  await lastAnswer().locator('.chat-text', { hasText: 'one two' }).waitFor({ timeout: 20000 });
  await lockNow();
  await page.waitForFunction(() => globalThis.__standIn.unloaded === 1, null, { timeout: 15000 });
  await unlock();
  await idle();
  const text = await lastAnswer().locator('.chat-text').innerText();
  ok(/one two/.test(text) && !/THE END/.test(text), 'stopped part-way, what came is kept: ' + text.slice(0, 120));
  await ask('hello again');
  await answered('Plain answer.');
  ok((await engine()).made === made + 1, 'loaded again for the next question');
});

// ---- Opening a file and saving it --------------------------------------------------------------------------------
const saveBox = () => settings().getByLabel('Allow auto-save', { exact: true });
const bakBox = () => settings().getByLabel('Keep the original as a .bak', { exact: true });
/** A file put into the person's own store through the desktop: Upload in My Files. */
async function upload(folder, name, bytes) {
  await openStart(folder);
  const win = page.locator('.win').last();
  await win.waitFor();
  const chooser = page.waitForEvent('filechooser');
  await win.getByRole('button', { name: 'Upload' }).first().click();
  await (await chooser).setFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) });
  await win.locator('.item', { hasText: name }).first().waitFor({ timeout: 15000 });
  await win.locator('.win-close').first().click();
}
/** The names in a folder, as My Files shows them. */
async function filesIn(folder) {
  await openStart(folder);
  const win = page.locator('.win').last();
  await win.locator('.item').first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(500);
  const names = await win.locator('.item').allInnerTexts();
  await win.locator('.win-close').first().click();
  return names.map(n => n.trim());
}

await step('the saving settings: auto-save off, .bak kept; a script cannot change either', async () => {
  await openSettings();
  ok(!(await saveBox().isChecked()) && (await bakBox().isChecked()), 'the defaults');
  await saveBox().evaluate(el => el.click());
  await bakBox().evaluate(el => el.click());
  await bakBox().evaluate(el => el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  await page.waitForTimeout(300);
  ok(!(await saveBox().isChecked()) && (await bakBox().isChecked()), 'unchanged by a script');
  await closeSettings();
  await openSettings();
  ok(!(await saveBox().isChecked()) && (await bakBox().isChecked()), 'and nothing was kept');
});

await step('a file that is not open is opened on a card, then changed on a card; it stays unsaved', async () => {
  // Auto-approve off again.
  if (await autoBox().isChecked()) await autoBox().click();
  await page.waitForTimeout(500);
  await closeSettings();
  await upload('Documents', 'letter.txt', 'Teh letter');
  await pick().selectOption('claude');
  await ask('fix the spelling in letter.txt');
  // The thread holds answers written on this device by now: they stay on this device.
  await page.locator('.dialog').getByRole('button', { name: "Leave this device's answers out" }).click();
  await card().waitFor({ timeout: 20000 });
  ok(/Open “letter\.txt” in Light Notes/.test(await card().innerText()), await card().innerText());
  await press('Allow once');
  await card().filter({ hasText: 'letter.txt' }).filter({ hasText: /Change|Replace/ }).waitFor({ timeout: 20000 });
  ok(!/Then save/.test(await card().innerText()), 'no save on the card: auto-save is off');
  await press('Allow once');
  await answered('Stand-in Claude finished: ');
  ok(!(await filesIn('Documents')).some(n => n.endsWith('.bak')), 'not saved, so no copy');
  const editor = page.locator('.win', { has: page.locator('textarea.editor-area, textarea') }).filter({ hasText: 'letter.txt' }).last();
  await editor.locator('.win-close').first().click();
  await page.locator('.dialog').getByRole('button', { name: 'Close without saving' }).click();
});

await step('"Allow auto-save": the card says it will be saved; it is, and the file as it was is kept as .bak', async () => {
  await openSettings();
  await saveBox().click();
  await page.waitForTimeout(600);
  await closeSettings();
  await ask('fix the spelling in letter.txt again');
  await card().waitFor({ timeout: 20000 });
  await press('Allow once');
  await card().filter({ hasText: 'Then save “letter.txt” (Allow auto-save is on)' }).waitFor({ timeout: 20000 });
  await press('Allow once');
  await answered('Stand-in Claude finished: ');
  const said = await lastAnswer().locator('.chat-text').innerText();
  ok(/Saved “letter\.txt”\. The file as it was is kept beside it as “letter\.txt\.bak”/.test(said), said);
  const names = await filesIn('Documents');
  ok(names.includes('letter.txt.bak'), names.join(', '));
});

await step('save_file saves through each app\'s own Save (Spreadsheet, CAD Draft, Photo Editor, Light Code, Write)', async () => {
  await openSettings();
  await saveBox().click();
  await autoBox().click();
  await page.waitForTimeout(600);
  await closeSettings();
  await upload('Documents', 'totals.sheet', new Workbook().serialize());
  await upload('Documents', 'code.js', 'let a = 1;\n');
  await upload('Documents', 'report.md', '# Report\n');
  await upload('Documents', 'plate.tcad', writeTcad(newDrawing('mm')));
  const png = Buffer.from(await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = c.height = 16;
    c.getContext('2d').fillRect(0, 0, 16, 16);
    return c.toDataURL('image/png').split(',')[1];
  }), 'base64');
  await upload('Pictures', 'dot.png', png);
  for (const [question, file] of [['change the sheet and save it', 'totals.sheet'], ['draw in the drawing and save it', 'plate.tcad'], ['paint the picture and save it', 'dot.png'], ['note in the code and save it', 'code.js'], ['word in the report and save it', 'report.md']]) {
    const before = await asst().locator('.agent-pane .chat-msg.agent').count();
    await ask(question);
    await page.waitForFunction(n => document.querySelectorAll('.assistant-app .chat-msg.agent .chat-acts').length >= n, before + 1, { timeout: 40000 }).catch(() => undefined);
    await idle();
    // A question of the app's own (Write's, about a kind it cannot keep whole) is the person's to answer.
    const said = await lastAnswer().locator('.chat-text').innerText();
    ok(new RegExp(`Saved “${file.replace('.', '\\.')}”`).test(said), `${question}: ${said.slice(0, 300)}`);
  }
  const docs = await filesIn('Documents');
  for (const f of ['totals.sheet.bak', 'plate.tcad.bak', 'code.js.bak', 'report.md.bak']) ok(docs.includes(f), `${f} in ${docs.join(', ')}`);
  ok((await filesIn('Pictures')).includes('dot.png.bak'), 'the picture\'s copy');
});

await step('no page errors in the run', async () => {
  ok(!problems.length, problems.join('; '));
});

await browser.close();
await claude.close();
await router.close();
console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
