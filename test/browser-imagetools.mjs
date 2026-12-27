// The Images tools in a real Chrome, driven by a stand-in model that replays a fixed tool list: "a red house with a
// blue sky and a sun", "a smiley face" and "a sign that says OPEN" drawn on new pictures (new_canvas, then draw_shape
// and draw_text), each checked pixel by pixel where the shapes should be, one Ctrl+Z per job taking back that job and
// only it, then saved as PNG by the person (the AI never saves) and opened again from the file to check the saved
// pixels. Then a photo-like JPEG made in the page and put in Pictures: looked at in Pictures (image_info, and a crop
// refused there, as Pictures only shows), then opened in Photo Editor and "crop this and brighten it": crop, resize,
// brightness and a blur on ONE card, each its own step on Photo Editor's Undo. Also a pixel slip refused before any
// card. No real AI model is loaded: the built-in AI's engine (vendor/webllm.js) and the graphics chip are stand-ins.
// Needs the dev server on a FRESH, EMPTY data folder (tools/run-browser-tests.sh: SUITES=imagetools) and `npm run build`.
//   node test/browser-imagetools.mjs [http://127.0.0.1:3043]
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3043';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SHOTS = process.env.IMAGE_SHOTS ?? '';
const PASS = 'linden-teapot-harbour-71';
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
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/fail-${failures.length}.png` }).catch(() => {});
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n').slice(0, 8).join('\n       ').slice(0, 1500));
  }
}
const ok = (v, what) => {
  if (!v) throw new Error(what);
};

// ---- The stand-in model: a fixed tool list per question (see browser-tools.mjs for how it reads the turns) ----
const call = (name, args) => '<tool_call>\n' + JSON.stringify({ name, arguments: args }) + '\n</tool_call>';
const HOUSE = [
  'rect 0 0 100 70 fill=sky blue',
  'rect 0 70 100 100 fill=green',
  'circle 84 17 9 fill=yellow',
  'rect 30 45 62 88 fill=red outline=dark red width=3',
  'triangle 26 46 46 22 66 46 fill=brown',
  'rect 42 66 50 88 fill=dark brown',
  'rect 34 52 40 60 fill=light blue outline=white',
  'rect 52 52 58 60 fill=light blue outline=white',
].join('\n');
const SMILEY = [
  'circle 50 50 42 fill=yellow outline=black width=6',
  'circle 36 38 6 fill=black',
  'circle 64 38 6 fill=black',
  'curve 30 60 70 60 25 colour=black width=10',
].join('\n');
const SCRIPT = {
  'draw a red house with a blue sky and a sun': [call('new_canvas', { width: 800, height: 600 }), call('draw_shape', { shapes: HOUSE }), 'I drew a red house under a blue sky with a yellow sun.'],
  'draw a smiley face': [call('new_canvas', { width: 600, height: 600 }), call('draw_shape', { shapes: SMILEY }), 'I drew a smiley face.'],
  'draw a sign that says open': [
    call('new_canvas', { width: 800, height: 400, background: 'light grey' }),
    call('draw_shape', { shapes: 'rect 8 12 92 88 fill=white outline=red width=12' }) + call('draw_text', { text: 'OPEN', x: 50, y: 50, size: 45, colour: 'red', bold: true }),
    'I drew a sign that says OPEN.',
  ],
  'look at the picture now': [call('image_info', {}), 'Looked.'],
  'open the house drawing': [call('open_file_in', { path: '/Pictures/house.png', app: 'photoedit' }), 'Opened.'],
  'open the smiley drawing': [call('open_file_in', { path: '/Pictures/smiley.png', app: 'photoedit' }), 'Opened.'],
  'open the sign drawing': [call('open_file_in', { path: '/Pictures/sign.png', app: 'photoedit' }), 'Opened.'],
  'draw with pixel places': [call('draw_shape', { shapes: 'rect 0 0 800 600 fill=blue' }), 'I could not draw that.'],
  'show the photo': [call('open_file_in', { path: '/Pictures/photo.jpg' }), 'Opened.'],
  'what is in this photo': [call('image_info', {}), 'A photo of a barn under a blue sky.'],
  'crop the photo in pictures': [call('crop', { x1: 10, y1: 10, x2: 90, y2: 90 }), 'Pictures cannot change it.'],
  'edit the photo': [call('open_file_in', { path: '/Pictures/photo.jpg', app: 'photoedit' }), 'Opened.'],
  'crop this and brighten it': [
    call('crop', { x1: 10, y1: 10, x2: 90, y2: 90 }) + call('resize', { width: 600 }) + call('adjust', { brightness: 30 }) + call('apply_filter', { filter: 'blur', amount: 20 }),
    'I cropped it, made it 600 pixels wide, brightened it and softened it.',
  ],
};
const ENGINE = `
const s = (globalThis.__standIn ??= { made: 0, asked: [] });
const SCRIPT = ${JSON.stringify(SCRIPT)};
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
      s.asked.push({ messages: msgs });
      const at = msgs.map(own).lastIndexOf(true);
      const question = String(msgs[at]?.content ?? '').toLowerCase();
      const turn = msgs.slice(at + 1).filter(m => m.role === 'assistant').length;
      const key = Object.keys(SCRIPT).find(k => question.includes(k));
      const text = key ? (SCRIPT[key][turn] ?? 'Done.') : 'Plain answer to: ' + question.slice(-40);
      const pieces = text.match(/[\\s\\S]{1,64}/g) ?? [];
      return (async function* () {
        for (const p of pieces) {
          if (stop) break;
          await new Promise(r => setTimeout(r, 5));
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
const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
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

const asstWin = () => page.locator('.win', { has: page.locator('.assistant-app') });
const box = () => asstWin().getByLabel('Message to the agent');
const card = () => asstWin().locator('.tool-card');
const lastAnswer = () => asstWin().locator('.agent-pane .chat-msg.agent').last();
const allSent = () => page.evaluate(() => (globalThis.__standIn?.asked ?? []).map(a => ({ last: String(a.messages.at(-1)?.content ?? ''), system: String(a.messages[0]?.content ?? '') })));
const lastSent = async () => (await allSent()).at(-1)?.last ?? '';
async function waitIdle() {
  await asstWin().locator('.chat-say').getByRole('button', { name: 'Stop' }).waitFor({ state: 'hidden', timeout: 30000 });
  await page.waitForTimeout(250);
}
/** Brings a window to the front by its taskbar button, as the person would. */
async function front(win) {
  if (await win.evaluate(el => el.classList.contains('active'))) return;
  const title = (await win.locator('.win-title-text').first().innerText()).trim();
  await page.locator(`.tasks button[title="${title}"]`).first().click();
  await page.waitForFunction(el => el.classList.contains('active'), await win.elementHandle(), { timeout: 5000 });
}
/** Asks Assistant; each card that comes is pressed Allow once (or Not now). Gives the cards' lines. */
async function ask(text, allow = true) {
  await front(asstWin());
  await box().fill(text);
  await box().press('Enter');
  const cards = [];
  const stop = asstWin().locator('.chat-say').getByRole('button', { name: 'Stop' });
  await stop.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
  for (;;) {
    const which = await Promise.race([
      card().waitFor({ timeout: 30000 }).then(() => 'card', () => 'timeout'),
      stop.waitFor({ state: 'hidden', timeout: 30000 }).then(() => page.waitForTimeout(300)).then(() => card().count()).then(n => (n ? 'card' : 'done'), () => 'timeout'),
    ]);
    if (which === 'timeout') throw new Error('the answer did not end, nor a card come, in 30 s');
    if (which === 'done') break;
    cards.push(await card().locator('.tool-card-lines li').allInnerTexts());
    await front(asstWin());
    await card().getByRole('button', { name: allow ? 'Allow once' : 'Not now' }).click();
    await card().waitFor({ state: 'detached', timeout: 10000 });
  }
  await waitIdle();
  return cards;
}

// ---- Photo Editor's window, its picture and its keys ----
const pe = () => page.locator('.win', { has: page.locator('.pe') });
/** A picture pixel as shown (every layer together). */
const px = (win, x, y) => win.locator('.pe-doc').evaluate((c, [x, y]) => [...c.getContext('2d').getImageData(x, y, 1, 1).data], [x, y]);
const sizeOf = win => win.locator('.pe-doc').evaluate(c => [c.width, c.height]);
const undoTitle = win => win.locator('[data-tool="undo"]').first().getAttribute('title');
const near = (got, want, tol = 40) => want.every((v, i) => Math.abs(got[i] - v) <= tol);
async function expectAt(win, x, y, want, what, tol = 40) {
  const got = await px(win, x, y);
  ok(near(got, want, tol), `${what} at ${x},${y}: expected about ${want.join(',')}, got ${got.slice(0, 3).join(',')}`);
}
/** Counts over the shown picture: mean brightness, how rough it is (neighbours' difference), and the share of red in a box. */
const stats = (win, b = null) => win.locator('.pe-doc').evaluate((c, b) => {
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let sum = 0, rough = 0, red = 0, inBox = 0;
  for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
    const i = (y * c.width + x) * 4;
    sum += (d[i] + d[i + 1] + d[i + 2]) / 3;
    if (x + 1 < c.width) rough += Math.abs(d[i] - d[i + 4]) + Math.abs(d[i + 1] - d[i + 5]) + Math.abs(d[i + 2] - d[i + 6]);
    if (b && x >= b[0] && x < b[2] && y >= b[1] && y < b[3]) {
      inBox++;
      if (d[i] > 180 && d[i + 1] < 90 && d[i + 2] < 90) red++;
    }
  }
  const n = c.width * c.height;
  return { mean: sum / n, rough: rough / n, red: inBox ? red / inBox : 0 };
}, b);
/** Presses keys in Photo Editor (brought to the front, its picture focused, as a click on it would without painting). */
async function peKeys(win, ...keys) {
  await front(win);
  await win.locator('.pe-stage').focus();
  for (const k of keys) {
    await page.keyboard.press(k);
    await page.waitForTimeout(200);
  }
}
/** The person saves the picture as a new PNG in Pictures (Save flat when it has layers), as File › Save as does. */
async function saveAs(win, name) {
  await peKeys(win, 'Control+Shift+s');
  await page.locator('.dialog input[aria-label="File name"]').fill(name);
  await page.locator('.dialog').getByRole('button', { name: 'Save', exact: true }).click();
  const flat = page.locator('.dialog').getByRole('button', { name: 'Save flat' });
  if (await flat.waitFor({ timeout: 2000 }).then(() => true, () => false)) await flat.click();
  await page.locator('.toast', { hasText: `Saved “${name}”` }).first().waitFor({ timeout: 15000 });
}
/** Closes a window. `saved`: it has nothing unsaved, so it must not ask; else Close without saving is pressed (a
 *  picture with layers saved as a flat PNG stays unsaved: its layers are not in the file). */
async function closeWin(win, saved = true) {
  await front(win);
  await win.getByRole('button', { name: 'Close', exact: true }).first().click();
  if (!saved) await page.locator('.dialog').getByRole('button', { name: 'Close without saving' }).click({ timeout: 5000 });
  await win.waitFor({ state: 'detached', timeout: 5000 });
}
/** Opens a saved drawing again through the AI's open_file_in (a card), and gives its Photo Editor window. */
async function reopen(question, name) {
  const cards = await ask(question);
  ok(cards.length === 1 && cards[0][0].includes(`Open “${name}” in Photo Editor`), JSON.stringify(cards));
  const win = page.locator('.win', { has: page.locator('.pe-status', { hasText: name }) }).last();
  await win.waitFor({ timeout: 15000 });
  return win;
}

console.log('Image tools, against ' + BASE);
await page.goto(BASE);

await step('set up the owner and open Assistant: with no picture open, new_canvas is offered and the drawing tools are not', async () => {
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
  const cards = await ask('draw with pixel places');
  ok(!cards.length, 'no card');
  const sent = await allSent();
  ok(/new_canvas/.test(sent[0].system) && !/draw_shape\(/.test(sent[0].system), 'new_canvas offered, draw_shape not, with no picture open');
});

await step('"draw a red house with a blue sky and a sun": a card to open a new picture, a card for the shapes, each where it should be', async () => {
  const cards = await ask('draw a red house with a blue sky and a sun');
  ok(cards.length === 2, 'two cards (the new picture, then the drawing): ' + JSON.stringify(cards));
  ok(/^Open a new 800 × 600 picture with a white background\s+in a new Photo Editor window$/.test(cards[0][0]), cards[0][0]);
  ok(/^Draw 8 shapes: a sky blue rectangle, a green rectangle, a yellow circle, a red rectangle with a dark red outline, a brown triangle, a dark brown rectangle and 2 more\s+in the unsaved “Untitled\.png” in Photo Editor$/.test(cards[1][0]), cards[1][0]);
  const sent = await allSent();
  ok(sent.some(s => /draw_shape\(/.test(s.system)), 'the turn after new_canvas is offered the drawing tools');
  ok(/one step on Photo Editor's Undo/.test(sent.at(-1).last), sent.at(-1).last.slice(0, 300));
  await lastAnswer().locator('.chat-text', { hasText: 'I drew a red house' }).waitFor({ timeout: 10000 });
  const win = pe().last();
  ok((await sizeOf(win)).join('x') === '800x600', 'an 800 × 600 picture');
  await expectAt(win, 100, 50, [135, 206, 235], 'sky blue at the top');
  await expectAt(win, 400, 100, [135, 206, 235], 'sky above the roof');
  await expectAt(win, 100, 560, [46, 158, 46], 'green grass at the bottom');
  await expectAt(win, 672, 102, [255, 224, 0], 'a yellow sun top right');
  await expectAt(win, 300, 450, [224, 16, 16], 'the red house');
  await expectAt(win, 460, 300, [224, 16, 16], 'the red house, right of the window');
  await expectAt(win, 368, 200, [139, 69, 19], 'the brown roof');
  await expectAt(win, 368, 480, [92, 51, 23], 'the dark brown door');
  await expectAt(win, 296, 336, [173, 216, 230], 'a light blue window');
  ok(/^Undo Draw 8 shapes \(Ctrl\+Z\)$/.test(await undoTitle(win)), 'one Undo step: ' + (await undoTitle(win)));
  if (SHOTS) await win.screenshot({ path: `${SHOTS}/house.png` });
  // One Ctrl+Z takes back the whole drawing (the picture as new_canvas made it), Ctrl+Y brings it back.
  await peKeys(win, 'Control+z');
  await expectAt(win, 100, 50, [255, 255, 255], 'white again after one Ctrl+Z', 2);
  await expectAt(win, 300, 450, [255, 255, 255], 'the house gone too', 2);
  ok(/^Undo \(Ctrl\+Z\)$/.test(await undoTitle(win)), 'nothing left to undo: ' + (await undoTitle(win)));
  await peKeys(win, 'Control+y');
  await expectAt(win, 300, 450, [224, 16, 16], 'back after Ctrl+Y');
});

await step('image_info on the drawing: no card; size, colours by name, not saved; the AI never saves', async () => {
  const cards = await ask('look at the picture now');
  ok(!cards.length, 'a look: no card');
  const sent = await lastSent();
  ok(/Size: 800 × 600 pixels/.test(sent) && /Main colours: sky blue \d+%.*green \d+%/.test(sent) && /not saved, 1 Undo step/.test(sent), sent.slice(0, 600));
  ok(/----- data [a-z2-9]{8} begins \(from image_info Untitled\.png\) -----/.test(sent), 'fenced');
  ok(/not saved/.test(await pe().last().locator('.pe-status').innerText()), 'the window says not saved');
});

await step('the house saved as PNG by the person, opened again from the file: the saved pixels are the drawing', async () => {
  const win = pe().last();
  await saveAs(win, 'house.png');
  await closeWin(win);
  const again = await reopen('open the house drawing', 'house.png');
  ok((await sizeOf(again)).join('x') === '800x600', 'the saved size');
  await expectAt(again, 100, 50, [135, 206, 235], 'saved sky');
  await expectAt(again, 672, 102, [255, 224, 0], 'saved sun');
  await expectAt(again, 300, 450, [224, 16, 16], 'saved red house');
  await expectAt(again, 100, 560, [46, 158, 46], 'saved grass');
  await closeWin(again);
});

await step('"draw a smiley face": a yellow face with a black outline, two eyes and a smile (a curve), one Undo step, saved and read back', async () => {
  const cards = await ask('draw a smiley face');
  ok(cards.length === 2 && /^Draw 4 shapes: a yellow circle with a black outline, a black circle, a black circle, a black curve/.test(cards[1][0]), JSON.stringify(cards));
  const win = pe().last();
  ok((await sizeOf(win)).join('x') === '600x600', 'a square picture');
  await expectAt(win, 300, 300, [255, 224, 0], 'the face');
  await expectAt(win, 300, 150, [255, 224, 0], 'the face, above the eyes');
  await expectAt(win, 216, 228, [0, 0, 0], 'the left eye');
  await expectAt(win, 384, 228, [0, 0, 0], 'the right eye');
  await expectAt(win, 300, 420, [0, 0, 0], 'the bottom of the smile');
  await expectAt(win, 300, 390, [255, 224, 0], 'the face above the smile');
  await expectAt(win, 190, 364, [0, 0, 0], 'the left end of the smile', 60);
  await expectAt(win, 300, 48, [0, 0, 0], 'the black outline at the top of the face', 60);
  await expectAt(win, 10, 10, [255, 255, 255], 'white round the face', 2);
  ok(/^Undo Draw 4 shapes \(Ctrl\+Z\)$/.test(await undoTitle(win)), await undoTitle(win));
  if (SHOTS) await win.screenshot({ path: `${SHOTS}/smiley.png` });
  await saveAs(win, 'smiley.png');
  await closeWin(win);
  const again = await reopen('open the smiley drawing', 'smiley.png');
  await expectAt(again, 300, 300, [255, 224, 0], 'saved face');
  await expectAt(again, 216, 228, [0, 0, 0], 'saved eye');
  await expectAt(again, 300, 420, [0, 0, 0], 'saved smile');
  await closeWin(again);
});

await step('"draw a sign that says OPEN": the board and the words on ONE card, each its own Undo step (the words on a text layer)', async () => {
  const cards = await ask('draw a sign that says open');
  ok(cards.length === 2 && /with a light grey background/.test(cards[0][0]), JSON.stringify(cards));
  ok(cards[1].length === 2, 'the board and the words on one card: ' + JSON.stringify(cards[1]));
  ok(/^Draw a white rectangle with a red outline\s+in the unsaved “Untitled\.png” in Photo Editor$/.test(cards[1][0]), cards[1][0]);
  ok(/^Write “OPEN” in red, 45% of the picture's height, its middle at 50 50 \(on a text layer of its own\)/.test(cards[1][1]), cards[1][1]);
  const win = pe().last();
  const words = [150, 100, 650, 300];
  await expectAt(win, 20, 20, [211, 211, 211], 'the light grey background', 4);
  await expectAt(win, 64, 200, [224, 16, 16], 'the red edge of the sign', 60);
  await expectAt(win, 100, 80, [255, 255, 255], 'the white board', 4);
  const withWords = await stats(win, words);
  ok(withWords.red > 0.1, `red letters in the middle of the sign: ${(withWords.red * 100).toFixed(1)}% red`);
  ok(/^Undo Add text \(Ctrl\+Z\)$/.test(await undoTitle(win)), await undoTitle(win));
  ok((await win.locator('.pe-status').innerText()).includes('2 layers'), 'the words on a layer of their own');
  if (SHOTS) await win.screenshot({ path: `${SHOTS}/sign.png` });
  // One Ctrl+Z takes back the words only; a second the board.
  await peKeys(win, 'Control+z');
  ok((await stats(win, words)).red < 0.01, 'the words gone after one Ctrl+Z');
  await expectAt(win, 64, 200, [224, 16, 16], 'the board still there', 60);
  await peKeys(win, 'Control+z');
  await expectAt(win, 100, 80, [211, 211, 211], 'the board gone after a second', 4);
  await peKeys(win, 'Control+y', 'Control+y');
  ok((await stats(win, words)).red > 0.1, 'both back after two Ctrl+Y');
  await saveAs(win, 'sign.png');
  ok(/not saved/.test(await win.locator('.pe-status').innerText()), 'its layers are not in the flat PNG, so the window still says not saved');
  await closeWin(win, false);
  const again = await reopen('open the sign drawing', 'sign.png');
  ok((await stats(again, words)).red > 0.1, 'the saved PNG has the red words');
  await expectAt(again, 100, 80, [255, 255, 255], 'and the white board', 4);
  await closeWin(again);
});

await step('a pixel slip ("rect 0 0 800 600") is refused before any card, in words that say places are percent', async () => {
  // A picture open, so the drawing tools are offered.
  await ask('draw a smiley face');
  const cards = await ask('draw with pixel places');
  ok(!cards.length, 'no card');
  const last = await lastSent();
  ok(/Refused: .*800 is past 100\. Places are percent of the picture \(0 to 100\), not pixels/.test(last), last.slice(0, 400));
  const win = pe().last();
  await peKeys(win, 'Control+z');
  await closeWin(win);
});

await step('a photo in Pictures: image_info looks at it (no card); a crop there is refused with words to open it in Photo Editor', async () => {
  // A photo-like JPEG made in the page: a sky, a sun's glow, hills, a barn, and grain all over.
  const b64 = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 1200;
    c.height = 800;
    const x = c.getContext('2d');
    const sky = x.createLinearGradient(0, 0, 0, 520);
    sky.addColorStop(0, '#3a6fb0');
    sky.addColorStop(1, '#b9d7ee');
    x.fillStyle = sky;
    x.fillRect(0, 0, 1200, 520);
    const sun = x.createRadialGradient(950, 140, 10, 950, 140, 160);
    sun.addColorStop(0, 'rgba(255,250,210,1)');
    sun.addColorStop(1, 'rgba(255,250,210,0)');
    x.fillStyle = sun;
    x.fillRect(700, 0, 500, 400);
    x.fillStyle = '#4f7d2e';
    x.beginPath();
    x.moveTo(0, 520);
    for (let i = 0; i <= 1200; i += 20) x.lineTo(i, 480 + 40 * Math.sin(i / 130));
    x.lineTo(1200, 800);
    x.lineTo(0, 800);
    x.fill();
    x.fillStyle = '#9b2d20';
    x.fillRect(300, 430, 220, 170);
    x.fillStyle = '#5a1a12';
    x.beginPath();
    x.moveTo(280, 430);
    x.lineTo(410, 350);
    x.lineTo(540, 430);
    x.fill();
    const img = x.getImageData(0, 0, 1200, 800);
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let i = 0; i < img.data.length; i += 4) {
      const n = (rnd() - 0.5) * 50;
      img.data[i] += n;
      img.data[i + 1] += n;
      img.data[i + 2] += n;
    }
    x.putImageData(img, 0, 0);
    return c.toDataURL('image/jpeg', 0.9).split(',')[1];
  });
  const dir = mkdtempSync(join(tmpdir(), 'imagetools-'));
  try {
    writeFileSync(join(dir, 'photo.jpg'), Buffer.from(b64, 'base64'));
    await page.keyboard.press('Control+Alt+e');
    const x = page.locator('.win.active');
    await x.locator('.item', { hasText: 'Pictures' }).first().dblclick();
    const chooser = page.waitForEvent('filechooser');
    await x.getByRole('button', { name: 'Upload' }).click();
    (await chooser).setFiles([join(dir, 'photo.jpg')]);
    await x.locator('.item', { hasText: 'photo' }).first().waitFor({ timeout: 15000 });
    await x.getByRole('button', { name: 'Close', exact: true }).first().click();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const opened = await ask('show the photo');
  ok(opened.length === 1 && /Open “photo\.jpg” in Pictures/.test(opened[0][0]), JSON.stringify(opened));
  await page.locator('.win', { has: page.locator('.photos') }).locator('.statusbar', { hasText: '1,200 × 800 pixels' }).waitFor({ timeout: 15000 });
  const looked = await ask('what is in this photo');
  ok(!looked.length, 'a look: no card');
  const info = await lastSent();
  ok(/Picture: photo\.jpg in Pictures \(\/Pictures\/photo\.jpg\)/.test(info) && /Size: 1200 × 800 pixels/.test(info) && /Main colours: /.test(info) && /JPG file/.test(info), info.slice(0, 700));
  ok(/which only shows pictures: to change it, open it in Photo Editor with open_file_in/.test(info), 'it says how to change it');
  const none = await ask('crop the photo in pictures');
  ok(!none.length, 'no card in Pictures');
  ok(/Refused: Pictures only shows pictures\. To change this one, open it in Photo Editor first with open_file_in/.test(await lastSent()), (await lastSent()).slice(0, 300));
  await closeWin(page.locator('.win', { has: page.locator('.photos') }).last());
});

await step('"crop this and brighten it" on the photo in Photo Editor: crop, resize, brightness and a blur on ONE card, each one Ctrl+Z', async () => {
  const opened = await ask('edit the photo');
  ok(opened.length === 1 && /Open “photo\.jpg” in Photo Editor/.test(opened[0][0]), JSON.stringify(opened));
  const win = page.locator('.win', { has: page.locator('.pe-status', { hasText: 'photo.jpg' }) }).last();
  await win.waitFor({ timeout: 15000 });
  ok((await sizeOf(win)).join('x') === '1200x800', 'the photo as opened');
  const cards = await ask('crop this and brighten it');
  ok(cards.length === 1 && cards[0].length === 4, 'one card, four lines: ' + JSON.stringify(cards));
  ok(/^Crop to the box 10 10 to 90 90 \(percent of the picture\)\s+in \/Pictures\/photo\.jpg$/.test(cards[0][0]), cards[0][0]);
  ok(/^Resize the picture to 600 pixels wide \(its shape kept\)/.test(cards[0][1]), cards[0][1]);
  ok(/^Brightness \+30 on the layer in use/.test(cards[0][2]), cards[0][2]);
  ok(/^Apply Gaussian blur \(amount 20 of 100\) to the layer in use/.test(cards[0][3]), cards[0][3]);
  await lastAnswer().locator('.chat-text', { hasText: 'I cropped it' }).waitFor({ timeout: 20000 });
  const told = (await allSent()).map(s => s.last).join('\n');
  ok(/Cropped the picture in “photo\.jpg”.*It is 960 × 640 pixels now/.test(told) && /Resized it to 600 × 400 pixels/.test(told) && /Applied Gaussian blur/.test(told), told.slice(-1500));
  ok((await sizeOf(win)).join('x') === '600x400', 'cropped and resized: ' + (await sizeOf(win)).join('x'));
  ok(/^Undo Gaussian blur \(Ctrl\+Z\)$/.test(await undoTitle(win)), await undoTitle(win));
  const all = await stats(win);
  // Each Ctrl+Z takes back one job, the last first.
  await peKeys(win, 'Control+z');
  const noBlur = await stats(win);
  ok((await sizeOf(win)).join('x') === '600x400' && noBlur.rough > all.rough * 1.3, `the blur taken back (rougher: ${noBlur.rough.toFixed(1)} against ${all.rough.toFixed(1)})`);
  ok(/^Undo Brightness and contrast \(Ctrl\+Z\)$/.test(await undoTitle(win)), await undoTitle(win));
  await peKeys(win, 'Control+z');
  const plain = await stats(win);
  ok(plain.mean < noBlur.mean - 10, `the brightening taken back (mean ${plain.mean.toFixed(1)} against ${noBlur.mean.toFixed(1)})`);
  await peKeys(win, 'Control+z');
  ok((await sizeOf(win)).join('x') === '960x640', 'the resize taken back: ' + (await sizeOf(win)).join('x'));
  await peKeys(win, 'Control+z');
  ok((await sizeOf(win)).join('x') === '1200x800', 'the crop taken back: ' + (await sizeOf(win)).join('x'));
  ok(/^Undo \(Ctrl\+Z\)$/.test(await undoTitle(win)), 'all four taken back, nothing else: ' + (await undoTitle(win)));
  await peKeys(win, 'Control+y', 'Control+y', 'Control+y', 'Control+y');
  ok((await sizeOf(win)).join('x') === '600x400' && /^Undo Gaussian blur/.test(await undoTitle(win)), 'all four again with Ctrl+Y');
  if (SHOTS) await win.screenshot({ path: `${SHOTS}/photo.png` });
  await saveAs(win, 'photo-edited.png');
  const after = await ask('look at the picture now');
  ok(!after.length && /Picture: photo-edited\.png in Photo Editor \(\/Pictures\/photo-edited\.png\)/.test(await lastSent()) && /Size: 600 × 400 pixels/.test(await lastSent()) && /PNG file, [\d.]+ KB, saved/.test(await lastSent()), (await lastSent()).slice(0, 500));
});

await step('no page errors in the run', async () => {
  ok(problems.length === 0, problems.join('\n'));
});

await browser.close();
console.log(`\n${passed} passed, ${failures.length} failed${failures.length ? ': ' + failures.join('; ') : ''}`);
process.exit(failures.length ? 1 : 0);
