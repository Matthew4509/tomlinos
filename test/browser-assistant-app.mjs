// The Assistant app in a real Chrome: it is in the Start menu and on the desktop; it asks, the answer streams in, Stop
// ends it, New chat starts afresh; Chat › Agents opened beside it shows the same model, already connected, with no second
// start; Claude answers it once a key is set; Day and Night; no letters under 12px. No real AI model is loaded: the
// built-in AI's engine (vendor/webllm.js) is a stand-in served to the page, the graphics chip is a stand-in too, the
// server's model list is answered in the browser, and Claude is the stand-in on 127.0.0.1 (test/fake-anthropic.mjs,
// port 3190). Needs the dev server on a FRESH, EMPTY data folder started with DESKTOP_AI_TEST_URL=http://127.0.0.1:3190
// (tools/run-browser-tests.sh does: SUITES=assistant-app), and `npm run build` done.
//   node test/browser-assistant-app.mjs [http://127.0.0.1:3043]
import { chromium } from 'playwright-core';
import { startFakeAnthropic, KEY } from './fake-anthropic.mjs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3043';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'orchard-lantern-harbour-58';
const MODEL = 'Qwen3.5-0.8B-q4f32_1-MLC';
let passed = 0;
const failures = [];
if (process.env.TOMLIN_STAND_INS !== '1') {
  console.log('Not run: needs the stand-in for Anthropic. Run it with tools/run-browser-tests.sh (SUITES=assistant-app), or set TOMLIN_STAND_INS=1 with the server started the same way.');
  console.log('0 passed, 0 failed');
  process.exit(0);
}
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

// ---- Stand-ins ----
// The built-in AI's engine: makes an "engine" that writes a short answer, or 200 words slowly when asked to (so Stop can
// be pressed part-way). It counts how many engines were made, so one model for the whole page can be checked.
const ENGINE = `
const s = (globalThis.__standIn ??= { made: 0, asked: [], unloaded: 0 });
export async function CreateMLCEngine(id, opts) {
  opts?.initProgressCallback?.({ progress: 0.5, text: 'Stand-in: loading ' + id });
  await new Promise(r => setTimeout(r, 200));
  opts?.initProgressCallback?.({ progress: 1, text: 'Stand-in: ready' });
  s.made++;
  let stop = false;
  return {
    interruptGenerate() { stop = true; },
    async unload() { s.unloaded++; },
    chat: { completions: { async create(req) {
      stop = false;
      s.asked.push(req.messages);
      const last = String(req.messages.at(-1).content);
      const slow = /slowly/.test(last);
      const words = slow ? Array.from({ length: 200 }, (_, i) => 'word' + i + ' ') : ['Stand-in ', 'answer ', 'to: ', last.slice(0, 40)];
      return (async function* () {
        for (const w of words) {
          if (stop) break;
          await new Promise(r => setTimeout(r, slow ? 120 : 40));
          yield { choices: [{ delta: { content: w } }] };
        }
        yield { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { completion_tokens: words.length, extra: { decode_tokens_per_s: 12.5 } } };
      })();
    } } },
  };
}
export async function deleteModelAllInfoInCache() {}
`;
// A graphics chip that does half precision, so the built-in AI is offered (headless Chrome may have none).
const GPU = `
Object.defineProperty(Navigator.prototype, 'gpu', { configurable: true, get: () => ({
  requestAdapter: async () => ({ features: new Set(['shader-f16']), info: { vendor: 'stand-in', architecture: '', description: 'test chip' } }),
}) });
`;

const anthropic = await startFakeAnthropic(3190);
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await context.addInitScript(GPU);
const page = await context.newPage();
const problems = [];
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
page.on('dialog', d => problems.push('a native dialog: ' + d.message()));
// Nothing goes to the internet: the engine and the model list are answered here.
await page.route(/\/vendor\/webllm\.js(\?|$)/, route => route.fulfill({ status: 200, contentType: 'text/javascript', body: ENGINE }));
await page.route(/\/api\/models\.php\?op=list/, route => route.fulfill({
  status: 200, contentType: 'application/json',
  body: JSON.stringify({ models: [{ id: MODEL, lib: 'stand-in.wasm', bytes: 430e6, vram: 1.9e9, context: 4096, overrides: {}, name: 'Qwen 3.5 0.8B', saved: true, saving: null, from: null }], owner: true, free: null }),
}));
await page.route(/^https:\/\//, route => route.fulfill({ status: 404, contentType: 'text/plain', body: 'stand-in: not here' }));

const openApp = async label => {
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill(label);
  await page.locator(`.start-menu [data-label="${label}"]`).first().click();
};
const asstWin = () => page.locator('.win', { has: page.locator('.assistant-app') });
const chatWin = () => page.locator('.win', { has: page.locator('.chat-app:not(.assistant-app)') });
const box = w => w.getByLabel('Message to the agent');
const turns = w => w.locator('.agent-pane .chat-msg');
const standIn = () => page.evaluate(() => ({ made: globalThis.__standIn?.made ?? 0, asked: globalThis.__standIn?.asked.length ?? 0 }));
async function waitIdle(w) {
  await w.locator('.chat-say').getByRole('button', { name: 'Stop' }).waitFor({ state: 'hidden', timeout: 30000 });
  await page.waitForTimeout(300);
}
async function closeAll() {
  for (let i = 0; i < 40; i++) {
    const dialog = page.locator('.dialog');
    if (await dialog.count()) {
      await dialog.getByRole('button').last().click();
      continue;
    }
    const wins = page.locator('.win');
    if (!(await wins.count())) return;
    await wins.last().locator('.win-close').first().click();
    await page.waitForTimeout(80);
  }
  throw new Error('windows would not close');
}
/** Opens one menu of the Assistant's menu bar and chooses an item. */
async function menu(title, item) {
  await asstWin().locator(`.cbar-menus [data-menu="${title}"]`).click();
  await page.locator('.menu [role^="menuitem"]', { hasText: item }).first().click();
}

console.log('Assistant app, against ' + BASE);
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

await step('Assistant is in the Start menu (Accessories) and on the desktop', async () => {
  await page.locator('#desktop .item', { hasText: /^Assistant$/ }).waitFor({ timeout: 10000 });
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('assistant');
  await page.locator('.start-menu [data-label="assistant"]').first().waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape');
  await page.locator('#desktop .item', { hasText: /^Assistant$/ }).dblclick();
  await asstWin().waitFor({ timeout: 10000 });
  ok((await asstWin().locator('.win-title, .win-bar').first().innerText()).includes('Assistant'), 'the window is called Assistant');
});

await step('a small window: one box, a model picker, a classic menu bar and small toolbar icons (no Connect button showing)', async () => {
  const w = asstWin();
  const titles = await w.locator('.cbar-menus [data-menu]').evaluateAll(els => els.map(e => e.dataset.menu));
  ok(JSON.stringify(titles) === JSON.stringify(['File', 'Edit', 'Ask', 'View', 'Help']), 'menus: ' + titles.join(', '));
  ok((await w.locator('.cbar-tools .cbar-tool svg').count()) >= 2, 'toolbar buttons have pictures');
  await w.locator('.cbar-tools [aria-label="New chat"], .cbar-tools [title^="New chat"]').first().waitFor({ timeout: 5000 });
  await w.locator('.cbar-tools [aria-label^="Stop"], .cbar-tools [title^="Stop"]').first().waitFor({ timeout: 5000 });
  await w.locator('.agent-pick[aria-label="Agent"] option').first().waitFor({ state: 'attached', timeout: 10000 });
  ok(await w.locator('.cbar-tools .agent-pick[aria-label="Agent"]').isVisible(), 'the model picker is in the toolbar');
  ok((await w.locator('textarea').count()) === 1, 'one box');
  ok(!(await w.getByRole('button', { name: 'Connect', exact: true }).isVisible()), 'no Connect button');
  const value = await w.locator('.agent-pick[aria-label="Agent"]').inputValue();
  ok(value === 'device:' + MODEL, 'the built-in model is chosen: ' + value);
  // The controls are drawn once the kept chats are read too, a moment after the list fills: waited for, not read at once.
  await w.locator('textarea.chat-box:not([disabled])').waitFor({ timeout: 5000 }).catch(() => undefined);
  ok(await box(w).isEnabled(), 'the box can be typed in before anything is connected');
});

await step('type, Enter: the chosen model starts by itself and the answer comes in', async () => {
  const w = asstWin();
  await box(w).fill('hello there');
  await box(w).press('Enter');
  await w.locator('.agent-pane .chat-msg.agent .chat-text', { hasText: 'Stand-in answer to: hello there' }).waitFor({ timeout: 20000 });
  await waitIdle(w);
  await w.locator('.agent-note', { hasText: 'Connected: Qwen 3.5 0.8B, on this device' }).waitFor({ timeout: 5000 });
  ok((await turns(w).count()) === 2, 'one question, one answer');
  ok((await standIn()).made === 1, 'one model started');
  ok((await box(w).inputValue()) === '', 'the box is emptied');
});

await step('the answer streams in, and Stop (toolbar) ends it part-way; what came is kept', async () => {
  const w = asstWin();
  await box(w).fill('please answer slowly');
  await box(w).press('Enter');
  const last = w.locator('.agent-pane .chat-msg.agent .chat-text').last();
  await last.filter({ hasText: 'word3' }).waitFor({ timeout: 15000 });
  const first = await last.innerText();
  await page.waitForTimeout(700);
  const later = await last.innerText();
  ok(later.length > first.length, `the answer grows as it is written (${first.length} then ${later.length} letters)`);
  await w.locator('.cbar-tools [aria-label^="Stop"], .cbar-tools [title^="Stop"]').first().click();
  await waitIdle(w);
  const kept = await w.locator('.agent-pane .chat-msg.agent .chat-text').last().innerText();
  ok(kept.includes('word3') && !kept.includes('word199'), 'stopped part-way, what came is kept: ' + kept.slice(-40));
  await w.locator('.agent-foot', { hasText: 'Stopped after' }).last().waitFor({ timeout: 5000 });
});

await step('Chat › Agents opened beside it shows the same model, already connected, and no second start', async () => {
  await openApp('chat');
  const c = chatWin();
  await c.getByRole('tab', { name: 'Agents' }).click();
  await c.locator('.agent-note', { hasText: 'Already connected: Qwen 3.5 0.8B' }).waitFor({ timeout: 10000 });
  ok(await asstWin().isVisible(), 'Assistant is still open beside it');
  ok((await c.locator('.agent-pane .chat-msg .chat-text', { hasText: 'Stand-in answer to: hello there' }).count()) === 1, 'Chat shows the same chat');
  await box(c).fill('asked from Chat');
  await box(c).press('Enter');
  await c.locator('.agent-pane .chat-msg.agent .chat-text', { hasText: 'Stand-in answer to: asked from Chat' }).waitFor({ timeout: 15000 });
  await waitIdle(c);
  await asstWin().locator('.agent-pane .chat-msg.agent .chat-text', { hasText: 'Stand-in answer to: asked from Chat' }).waitFor({ timeout: 5000 });
  const s = await standIn();
  ok(s.made === 1, 'still one model for the page: made ' + s.made);
  ok(s.asked === 3, 'three questions went to it: ' + s.asked);
  await c.locator('.win-close').first().click();
});

await step('New chat starts an empty chat; the first is kept in Documents › AI chats and opens again from File', async () => {
  const w = asstWin();
  await w.locator('.cbar-tools [aria-label="New chat"], .cbar-tools [title^="New chat"]').first().click();
  await w.locator('.agent-pane .chat-empty').waitFor({ timeout: 5000 });
  ok((await turns(w).count()) === 0, 'empty');
  await menu('File', 'Open a recent chat');
  await page.locator('.menu [role^="menuitem"]', { hasText: 'hello there' }).last().click();
  await w.locator('.agent-pane .chat-msg .chat-text', { hasText: 'Stand-in answer to: hello there' }).waitFor({ timeout: 5000 });
  await w.locator('.cbar-tools [aria-label="New chat"], .cbar-tools [title^="New chat"]').first().click();
  await w.locator('.agent-pane .chat-empty').waitFor({ timeout: 5000 });
});

await step('Claude answers in Assistant once a key is set (Ask › AI keys...)', async () => {
  await menu('Ask', 'AI keys...');
  const s = page.locator('.win', { has: page.locator('.set-ai') });
  const tile = s.locator('.set-ai .ai-tile', { hasText: 'Connect Claude' });
  await tile.locator('.ai-tile-state:not([hidden])').waitFor({ timeout: 15000 });
  await tile.click();
  const pop = page.locator('.dialog', { has: page.locator('.dialog-title', { hasText: 'Connect Claude' }) });
  await pop.getByLabel('Anthropic API key').fill(KEY);
  await pop.getByLabel('Monthly limit in US dollars').fill('50');
  await pop.getByRole('button', { name: 'Save', exact: true }).click();
  await pop.waitFor({ state: 'detached', timeout: 15000 });
  await s.locator('.win-close').first().click();
  const w = asstWin();
  await box(w).click();
  await w.locator('.agent-pick[aria-label="Agent"] option[value="claude"]:not([disabled])').waitFor({ state: 'attached', timeout: 10000 });
  await w.locator('.agent-pick[aria-label="Agent"]').selectOption('claude');
  await w.locator('.agent-note', { hasText: 'Connected: Claude' }).waitFor({ timeout: 10000 });
  await box(w).fill('a question for Claude');
  await box(w).press('Enter');
  await w.locator('.agent-pane .chat-msg.agent .chat-text', { hasText: 'Stand-in Claude heard: a question for Claude' }).waitFor({ timeout: 20000 });
  await waitIdle(w);
  ok(anthropic.requests.some(r => r.path?.startsWith('/v1/messages')), 'the stand-in for Anthropic was asked');
  ok((await standIn()).asked === 3, 'the built-in model was not asked this one');
});

await step('Day and Night: follows the desktop, View › Night and Day change it, and the choice is kept', async () => {
  const w = asstWin();
  const look = () => w.locator('.assistant-app').getAttribute('data-look');
  const bg = () => w.locator('.agent-pane .chat-msgs').evaluate(el => getComputedStyle(el.closest('.assistant-app')).backgroundColor);
  ok((await look()) === 'day', 'the light desktop scheme shows as Day: ' + (await look()));
  const dayBg = await bg();
  await menu('View', 'Night');
  ok((await look()) === 'night', 'Night chosen');
  const nightBg = await bg();
  ok(dayBg !== nightBg, `the colours change (${dayBg} / ${nightBg})`);
  await closeAll();
  await page.locator('#desktop .item', { hasText: /^Assistant$/ }).dblclick();
  await asstWin().waitFor({ timeout: 10000 });
  await page.waitForTimeout(500);
  ok((await asstWin().locator('.assistant-app').getAttribute('data-look')) === 'night', 'Night is kept when it opens again');
  await menu('View', 'Same as the desktop');
  ok((await asstWin().locator('.assistant-app').getAttribute('data-look')) === 'day', 'back to the desktop scheme');
});

await step('no letters under 12px in the Assistant window, in either look', async () => {
  for (const look of ['Day', 'Night']) {
    await menu('View', look);
    const small = await asstWin().evaluate(win => [...win.querySelectorAll('*')]
      .filter(el => el.childNodes.length && [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && el.getClientRects().length)
      .map(el => [el.tagName + '.' + el.className, parseFloat(getComputedStyle(el).fontSize)])
      .filter(([, size]) => size < 12));
    ok(small.length === 0, look + ': ' + JSON.stringify(small.slice(0, 5)));
    // ASSISTANT_SHOTS=<folder>: a picture of the window in each look, to look at by eye.
    if (process.env.ASSISTANT_SHOTS) await asstWin().screenshot({ path: `${process.env.ASSISTANT_SHOTS}/assistant-${look.toLowerCase()}.png` });
  }
  await menu('View', 'Same as the desktop');
});

await step('no page errors in the run', async () => {
  ok(problems.length === 0, problems.join('\n'));
});

console.log(`\n${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log('  - ' + f);
await browser.close();
await anthropic.close();
process.exit(failures.length ? 1 : 0);
