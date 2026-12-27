// The CAD tools in a real Chrome, driven by a stand-in model that replays fixed tool lists: "a 100 x 50 plate with four
// 6 mm holes 10 mm in" (open_app, then cad_rect and cad_hole_pattern on ONE card), an L-shaped bracket outline (one
// closed polyline and two holes), and a dimensioned rectangle (cad_rect and cad_dimension width_and_height). Each is
// checked through list_shapes and drawing_info in the real CAD Draft window, taken back by ONE Ctrl+Z (and brought
// back by Ctrl+Y), saved by the person as .tcad (the AI never saves), closed, opened again from the file and checked
// again, and the saved file read back. Also: a hole pattern with no rectangle refused before any card, Not now
// drawing nothing, and the CAD tools not offered until a drawing is open. No real AI model is loaded: the built-in
// AI's engine (vendor/webllm.js) and the graphics chip are stand-ins.
// Needs the dev server on a FRESH, EMPTY data folder (tools/run-browser-tests.sh: SUITES=cadtools) and `npm run build`.
//   node test/browser-cadtools.mjs [http://127.0.0.1:3043]
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3043';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SHOTS = process.env.CAD_SHOTS ?? '';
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
const SCRIPT = {
  'draw a 100 x 50 plate with four 6 mm holes 10 mm in': [
    call('open_app', { app: 'cad' }),
    call('cad_rect', { width: 100, height: 50 }) + call('cad_hole_pattern', { diameter: 6, inset: 10 }),
    'I drew a 100 x 50 mm plate with four 6 mm holes, 10 mm in from each corner.',
  ],
  'list the shapes': [call('list_shapes', {}), 'Listed.'],
  'what units is the drawing in': [call('drawing_info', {}), 'Millimetres.'],
  'open the plate drawing': [call('open_file_in', { path: '/Documents/plate.tcad', app: 'cad' }), 'Opened.'],
  'read the saved plate': [call('read_file', { path: '/Documents/plate.tcad' }), 'Read.'],
  'holes with no plate': [call('cad_hole_pattern', { diameter: 6, inset: 10 }), 'There is no plate yet.'],
  'a new drawing please': [call('open_app', { app: 'cad' }), 'Opened.'],
  'draw a bracket outline': [
    call('cad_line', { points: '0 0, 80 0, 80 10, 10 10, 10 60, 0 60', closed: true, polyline: true }) + call('cad_circle', { x: 5, y: 50, diameter: 5 }) + call('cad_circle', { x: 70, y: 5, diameter: 5 }),
    'I drew an L-shaped bracket, 80 x 60 mm in 10 mm stock, with two 5 mm holes.',
  ],
  'draw a dimensioned rectangle': [
    call('cad_rect', { width: 120, height: 80 }) + call('cad_dimension', { kind: 'width_and_height' }),
    'I drew a 120 x 80 mm rectangle with its width and height dimensioned.',
  ],
  'open the box drawing': [call('open_file_in', { path: '/Documents/box.tcad', app: 'cad' }), 'Opened.'],
  'draw a circle i will refuse': [call('cad_circle', { x: 0, y: 0, diameter: 30 }), 'You chose not to.'],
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

// ---- CAD Draft's window ----
const cad = () => page.locator('.win', { has: page.locator('.cad') }).last();
const D = () => page.locator('.dialog').last();
/** The drawing's items as list_shapes gives them to the model (one line an item), from the real window. */
async function shapes() {
  const cards = await ask('list the shapes');
  ok(!cards.length, 'a look: no card');
  const sent = await lastSent();
  const m = /----- data [a-z2-9]{8} begins \(from list_shapes [^)]*\) -----\n([\s\S]*?)\n----- data [a-z2-9]{8} ends -----/.exec(sent);
  if (!m) {
    ok(/has no items/.test(sent), 'list_shapes said neither items nor none: ' + sent.slice(0, 400));
    return [];
  }
  return m[1].split('\n');
}
/** Presses keys in CAD Draft (brought to the front, its drawing focused). */
async function cadKeys(win, ...keys) {
  await front(win);
  await win.locator('.cad-canvas').focus();
  for (const k of keys) {
    await page.keyboard.press(k);
    await page.waitForTimeout(200);
  }
}
/** The person saves the drawing as a new .tcad (File › Save as, Ctrl+Shift+S). */
async function saveAs(win, name) {
  await cadKeys(win, 'Control+Shift+S');
  await D().locator('input[aria-label="File name"]').fill(name);
  await D().getByRole('button', { name: 'Save', exact: true }).click();
  await win.locator('.win-bar', { hasText: name }).waitFor({ timeout: 15000 });
}
async function closeWin(win, saved = true) {
  await front(win);
  await win.getByRole('button', { name: 'Close', exact: true }).first().click();
  if (!saved) await page.locator('.dialog').getByRole('button', { name: 'Close without saving' }).click({ timeout: 5000 });
  await win.waitFor({ state: 'detached', timeout: 5000 });
}
const PLATE = [
  /^#1 Polyline on layer Geometry; 4 points, closed; Length 300 mm; corners 0, 0; 100, 0; 100, 50; 0, 50$/,
  /^#2 Circle on layer Geometry; Centre 10, 10; Radius 3, diameter 6 mm;/,
  /^#3 Circle on layer Geometry; Centre 90, 10; Radius 3, diameter 6 mm;/,
  /^#4 Circle on layer Geometry; Centre 90, 40; Radius 3, diameter 6 mm;/,
  /^#5 Circle on layer Geometry; Centre 10, 40; Radius 3, diameter 6 mm;/,
];
const isPlate = lines => lines.length === 5 && PLATE.every((re, i) => re.test(lines[i]));

console.log('CAD tools, against ' + BASE);
await page.goto(BASE);

await step('set up the owner and open Assistant: with no drawing open the CAD tools are not offered', async () => {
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
  const cards = await ask('holes with no plate');
  ok(!cards.length, 'no card');
  const sent = await allSent();
  ok(!/cad_hole_pattern\(/.test(sent[0].system) && /open_app\(/.test(sent[0].system), 'no CAD tools with no drawing open');
  ok(/Your tool call could not be used|not offered|cannot be used|is not one of/i.test(sent.at(-1).last) || /cad_hole_pattern/.test(sent.at(-1).last), 'the call was not run: ' + sent.at(-1).last.slice(0, 300));
});

await step('"a 100 x 50 plate with four 6 mm holes 10 mm in": CAD Draft opened on a card, then the plate and its holes on ONE card', async () => {
  const cards = await ask('draw a 100 x 50 plate with four 6 mm holes 10 mm in');
  ok(cards.length === 2, 'two cards (open CAD Draft, then the plate): ' + JSON.stringify(cards));
  ok(/^Open CAD Draft\s+in a new window$/.test(cards[0][0]), cards[0][0]);
  ok(cards[1].length === 2, 'the rectangle and the holes on one card: ' + JSON.stringify(cards[1]));
  ok(/^Draw a rectangle 100 x 50 mm from 0, 0 to 100, 50\s+in the unsaved “Drawing” in CAD Draft$/.test(cards[1][0]), cards[1][0]);
  ok(/^Draw 4 holes 6 mm across, 10 mm in from the corners of the rectangle drawn on this card \(100 x 50 mm from 0, 0\): at 10, 10; 90, 10; 90, 40; 10, 40\s+in the unsaved “Drawing” in CAD Draft$/.test(cards[1][1]), cards[1][1]);
  const sent = await allSent();
  ok(sent.some(s => /cad_rect\(width: number, height: number/.test(s.system)), 'the turn after open_app is offered the CAD tools');
  ok(/Everything allowed on this card is one step on CAD Draft's Undo/.test(sent.at(-1).last), sent.at(-1).last.slice(0, 400));
  await lastAnswer().locator('.chat-text', { hasText: 'I drew a 100 x 50 mm plate' }).waitFor({ timeout: 10000 });
  ok(/The Assistant drew 4 items\./.test(await cad().locator('.cad-history').innerText()), 'CAD Draft says what was drawn');
  const lines = await shapes();
  ok(isPlate(lines), 'the plate and its four holes in the window: ' + lines.join(' | '));
  if (SHOTS) await cad().screenshot({ path: `${SHOTS}/plate.png` });
});

await step('drawing_info: millimetres said first, 0,0 with y up, not saved, ONE Undo step for the plate', async () => {
  const cards = await ask('what units is the drawing in');
  ok(!cards.length, 'a look: no card');
  const sent = await lastSent();
  ok(/It is in millimetres: every size and place the CAD tools take and give is in millimetres \(mm\)/.test(sent) && /x goes right and y goes UP/.test(sent), sent.slice(0, 500));
  ok(/Items: 5 \(1 Polyline, 4 Circle\)/.test(sent) && /Size: from -?[\d.]+, -?[\d.]+ to [\d.]+, [\d.]+/.test(sent) && /not saved, 1 Undo step/.test(sent), sent.slice(0, 900));
  ok(/----- data [a-z2-9]{8} begins \(from drawing_info Drawing\) -----/.test(sent), 'fenced');
});

await step('one Ctrl+Z takes back the whole plate (rectangle and holes), Ctrl+Y brings it all back', async () => {
  await cadKeys(cad(), 'Control+z');
  ok((await shapes()).length === 0, 'nothing left after one Ctrl+Z');
  await cadKeys(cad(), 'Control+y');
  const lines = await shapes();
  ok(isPlate(lines), 'all five back after Ctrl+Y: ' + lines.join(' | '));
});

await step('the plate saved as plate.tcad by the person, closed, opened again from the file: the same five items; the saved JSON', async () => {
  await saveAs(cad(), 'plate.tcad');
  await closeWin(cad());
  const cards = await ask('open the plate drawing');
  ok(cards.length === 1 && /^Open “plate\.tcad” in CAD Draft/.test(cards[0][0]), JSON.stringify(cards));
  await page.locator('.win .win-bar', { hasText: 'plate.tcad' }).waitFor({ timeout: 15000 });
  const lines = await shapes();
  ok(isPlate(lines), 'the plate as saved: ' + lines.join(' | '));
  await ask('what units is the drawing in');
  ok(/File: a CAD Draft drawing, saved, 0 Undo steps/.test(await lastSent()) && /\(\/Documents\/plate\.tcad\)/.test(await lastSent()), (await lastSent()).slice(0, 900));
  await ask('read the saved plate');
  const file = await lastSent();
  ok(/"tomlinCad":1,"units":"mm"/.test(file), 'a .tcad in millimetres: ' + file.slice(0, 300));
  ok((file.match(/"type":"circle"/g) ?? []).length === 4 && (file.match(/"type":"poly"/g) ?? []).length === 1, 'four circles and a polyline saved');
  ok(/"type":"circle","c":\{"x":90,"y":40\},"r":3/.test(file), 'a hole at 90, 40 of radius 3');
  await closeWin(cad());
});

await step('a hole pattern with no rectangle in a new drawing: refused before any card, nothing drawn', async () => {
  const opened = await ask('a new drawing please');
  ok(opened.length === 1, JSON.stringify(opened));
  await page.locator('.win .win-bar', { hasText: /^Drawing - CAD Draft/ }).last().waitFor({ timeout: 15000 }).catch(() => {});
  const cards = await ask('holes with no plate');
  ok(!cards.length, 'no card');
  ok(/Refused: There is no rectangle to put the holes in\. Draw it first with cad_rect/.test(await lastSent()), (await lastSent()).slice(0, 300));
  ok((await shapes()).length === 0, 'nothing drawn');
});

await step('Not now draws nothing', async () => {
  const cards = await ask('draw a circle i will refuse', false);
  ok(cards.length === 1 && /^Draw a circle 30 mm across \(radius 15\), its centre at 0, 0/.test(cards[0][0]), JSON.stringify(cards));
  ok((await shapes()).length === 0, 'nothing drawn after Not now');
});

await step('an L-shaped bracket outline: one closed polyline and two holes on ONE card, ONE Ctrl+Z', async () => {
  const cards = await ask('draw a bracket outline');
  ok(cards.length === 1 && cards[0].length === 3, JSON.stringify(cards));
  ok(/^Draw a closed polyline joining 0, 0; 80, 0; 80, 10; 10, 10; 10, 60; 0, 60, and back to the first/.test(cards[0][0]), cards[0][0]);
  const lines = await shapes();
  ok(lines.length === 3, lines.join(' | '));
  ok(/^#1 Polyline on layer Geometry; 6 points, closed; Length 280 mm; corners 0, 0; 80, 0; 80, 10; 10, 10; 10, 60; 0, 60$/.test(lines[0]), lines[0]);
  ok(/^#2 Circle on layer Geometry; Centre 5, 50; Radius 2\.5, diameter 5 mm/.test(lines[1]) && /^#3 Circle on layer Geometry; Centre 70, 5;/.test(lines[2]), lines.slice(1).join(' | '));
  if (SHOTS) await cad().screenshot({ path: `${SHOTS}/bracket.png` });
  await cadKeys(cad(), 'Control+z');
  ok((await shapes()).length === 0, 'one Ctrl+Z takes back the bracket and its holes');
  await cadKeys(cad(), 'Control+y');
  ok((await shapes()).length === 3, 'back with Ctrl+Y');
  await closeWin(cad(), false);
});

await step('a dimensioned rectangle: cad_rect and cad_dimension width_and_height on ONE card; saved as box.tcad and read back', async () => {
  await ask('a new drawing please');
  const cards = await ask('draw a dimensioned rectangle');
  ok(cards.length === 1 && cards[0].length === 2, JSON.stringify(cards));
  ok(/^Dimension the width \(120 mm\) under the rectangle from 0, 0 and its height \(80 mm\) on its right, 10 mm out \(on the Dimensions layer\)/.test(cards[0][1]), cards[0][1]);
  const lines = await shapes();
  ok(lines.length === 3, lines.join(' | '));
  ok(/^#1 Polyline on layer Geometry; 4 points, closed; Length 400 mm; corners 0, 0; 120, 0; 120, 80; 0, 80$/.test(lines[0]), lines[0]);
  ok(/^#2 Dimension on layer Dimensions; Linear dimension: 120; Words 3\.5 mm high, arrows 2\.5 mm, 2 decimal places$/.test(lines[1]), lines[1]);
  ok(/^#3 Dimension on layer Dimensions; Linear dimension: 80;/.test(lines[2]), lines[2]);
  if (SHOTS) await cad().screenshot({ path: `${SHOTS}/dimensioned.png` });
  await cadKeys(cad(), 'Control+z');
  ok((await shapes()).length === 0, 'one Ctrl+Z takes back the rectangle and both dimensions');
  await cadKeys(cad(), 'Control+y');
  await saveAs(cad(), 'box.tcad');
  await closeWin(cad());
  const opened = await ask('open the box drawing');
  ok(opened.length === 1 && /^Open “box\.tcad” in CAD Draft/.test(opened[0][0]), JSON.stringify(opened));
  await page.locator('.win .win-bar', { hasText: 'box.tcad' }).waitFor({ timeout: 15000 });
  const again = await shapes();
  ok(again.length === 3 && /Linear dimension: 120/.test(again[1]) && /Linear dimension: 80/.test(again[2]), again.join(' | '));
  await closeWin(cad());
});

await step('no page errors in the run', async () => {
  ok(problems.length === 0, problems.join('\n'));
});

await browser.close();
console.log(`\n${passed} passed, ${failures.length} failed${failures.length ? ': ' + failures.join('; ') : ''}`);
process.exit(failures.length ? 1 : 0);
