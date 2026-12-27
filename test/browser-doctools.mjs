// The Documents, Sheet and PDF tools in a real Chrome, each app in turn, driven by a stand-in model that replays a fixed
// tool list: Write ("make the title a heading and fix the spelling"), Light Notes, Light Code, Spreadsheet ("add a total
// row" and a chart) and PDF Viewer ("what does page 3 of this PDF say"). For each: the jobs of one turn come on ONE
// card, Allow once does them in the open document, the person's Ctrl+S saves the file and the saved file is read back,
// and each job is one step on the app's own Undo (one Ctrl+Z takes back the last job and only it). The files are made by
// the stand-in through the AI's own create_file (Allow once), and opened with open_file_in. No real AI model is loaded:
// the built-in AI's engine (vendor/webllm.js) and the graphics chip are stand-ins served to the page. Needs the dev
// server on a FRESH, EMPTY data folder (tools/run-browser-tests.sh: SUITES=doctools) and `npm run build`.
//   node test/browser-doctools.mjs [http://127.0.0.1:3043]
import { chromium } from 'playwright-core';
import { Workbook } from '../src/apps/sheet/workbook.ts';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3043';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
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
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n').slice(0, 8).join('\n       ').slice(0, 1500));
  }
}
const ok = (v, what) => {
  if (!v) throw new Error(what);
};

// ---- The files, made here and handed to the stand-in to write with create_file ----
/** A small PDF with no compression (so it is plain text): one line of words a page. */
function pdfText(lines) {
  const objs = { 1: '<< /Type /Catalog /Pages 2 0 R >>', 3: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>' };
  const kids = [];
  lines.forEach((line, i) => {
    const id = 10 + i * 2;
    const content = `BT /F1 20 Tf 72 700 Td (${line}) Tj ET`;
    kids.push(`${id} 0 R`);
    objs[id] = `<< /Type /Page /Parent 2 0 R /Contents ${id + 1} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`;
    objs[id + 1] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  });
  objs[2] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} /MediaBox [0 0 612 792] >>`;
  return `%PDF-1.4\n${Object.entries(objs).map(([id, body]) => `${id} 0 obj\n${body}\nendobj\n`).join('')}trailer\n<< /Root 1 0 R >>\n%%EOF\n`;
}
const budget = (() => {
  const wb = new Workbook();
  [['Item', 'Cost'], ['Rent', '500'], ['Food', '200'], ['Bus', '50']].forEach((r, row) => r.forEach((v, col) => wb.setInput(0, col, row, v)));
  return wb.serialize();
})();
const FILES = {
  '/Documents/report.md': 'Quarterly report\n\nTeh sales were good. Teh costs were low.\n',
  '/Documents/shopping.txt': 'Shopping\napples\npears',
  '/Documents/plan.md': '# Plan\n\nteh first step\n',
  '/Documents/budget.sheet': budget,
  '/Documents/manual.pdf': pdfText(['Welcome to the kettle', 'Fill it to the line', 'Page three says keep the lid shut while it boils']),
};

// ---- The stand-in model: a fixed tool list per question (see browser-tools.mjs for how it reads the turns) ----
const call = (name, args) => '<tool_call>\n' + JSON.stringify({ name, arguments: args }) + '\n</tool_call>';
const SCRIPT = {
  'make the test files': [Object.entries(FILES).map(([path, text]) => call('create_file', { path, text })).join(''), 'Made the files.'],
  'open the report': [call('open_file_in', { path: '/Documents/report.md', app: 'write' }), 'Opened.'],
  'make the title a heading and fix the spelling': [
    call('read_document', { path: '/Documents/report.md' }),
    call('format_text', { path: '/Documents/report.md', text: 'Quarterly report', style: 'heading' }) + call('replace_text', { path: '/Documents/report.md', find: 'Teh', with: 'The' }),
    'I made the title a heading and fixed the spelling.',
  ],
  'read back the report now': [call('read_document', { path: '/Documents/report.md' }), 'Read.'],
  'read the saved report': [call('read_file', { path: '/Documents/report.md' }), 'Read.'],
  'open the shopping list': [call('open_file_in', { path: '/Documents/shopping.txt', app: 'editor' }), 'Opened.'],
  'tidy the shopping list': [
    call('format_text', { path: '/Documents/shopping.txt', text: 'apples\npears', style: 'bullet_list' }) + call('insert_text', { path: '/Documents/shopping.txt', text: '- plums', where: 'end' }),
    'Tidied.',
  ],
  'read back the shopping list now': [call('read_document', { path: '/Documents/shopping.txt' }), 'Read.'],
  'read the saved shopping list': [call('read_file', { path: '/Documents/shopping.txt' }), 'Read.'],
  'open the plan': [call('open_file_in', { path: '/Documents/plan.md', app: 'notepadpro' }), 'Opened.'],
  'fix the plan': [
    call('replace_text', { path: '/Documents/plan.md', find: 'teh', with: 'the' }) + call('insert_table', { path: '/Documents/plan.md', rows: 'Step | Who\nOne | Sam', where: 'end' }),
    'Fixed.',
  ],
  'read back the plan now': [call('read_document', { path: '/Documents/plan.md' }), 'Read.'],
  'read the saved plan': [call('read_file', { path: '/Documents/plan.md' }), 'Read.'],
  'open the budget': [call('open_file_in', { path: '/Documents/budget.sheet', app: 'sheet' }), 'Opened.'],
  'add a total row': [
    call('read_cells', { path: '/Documents/budget.sheet' }),
    call('write_cells', { path: '/Documents/budget.sheet', cell: 'A5', values: 'Total | =SUM(B2:B4)' }) + call('add_chart', { path: '/Documents/budget.sheet', range: 'A1:B4', type: 'pie', title: 'Costs' }),
    'I added a total row and a chart.',
  ],
  'read back the budget now': [call('sheet_info', { path: '/Documents/budget.sheet' }) + call('read_cells', { path: '/Documents/budget.sheet', range: 'A5:B5' }), 'Read.'],
  'read the saved budget': [call('read_file', { path: '/Documents/budget.sheet' }), 'Read.'],
  'open the manual': [call('open_file_in', { path: '/Documents/manual.pdf', app: 'pdf' }), 'Opened.'],
  'what does page 3 of this pdf say': [call('read_pdf_page', { page: 3 }), 'Page 3 says to keep the lid shut while it boils.'],
  'where does the manual mention the line': [call('find_in_pdf', { words: 'the line' }), 'Page 2.'],
  'make the book': [call('create_file', { path: '/Documents/A Small Tale - Sam Writer.txt', text: Array.from({ length: 80 }, (_, i) => `Line ${i + 1} of the tale, which goes on for a while to fill the part${i === 60 ? ', where the fox hides' : ''}.`).join('\n') }), 'Made it.'],
  'open the book': [call('open_file_in', { path: '/Documents/A Small Tale - Sam Writer.txt', app: 'reader' }), 'Opened.'],
  'read part 1 of the book': [call('read_pdf_page', { page: 1 }), 'Read.'],
  'where is the fox': [call('find_in_pdf', { words: 'the fox' }), 'Found.'],
  'change the pdf': [call('replace_text', { path: '/Documents/manual.pdf', find: 'kettle', with: 'pot' }), 'I cannot change a PDF.'],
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
/** Brings Assistant to the front (by its taskbar button, as the person would) when a document window is over it. */
async function toFront() {
  if (await asstWin().evaluate(el => el.classList.contains('active'))) return;
  await page.locator('.tasks button', { hasText: /^Assistant/ }).first().click();
  await page.waitForFunction(() => document.querySelector('.win.active .assistant-app'), null, { timeout: 5000 });
}
/** Asks Assistant; each card that comes is checked by `onCard` (its lines) and pressed Allow once (or Not now). */
async function ask(text, onCard = null, allow = true) {
  await toFront();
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
    const lines = await card().locator('.tool-card-lines li').allInnerTexts();
    cards.push(lines);
    if (onCard) onCard(lines);
    await toFront();
    await card().getByRole('button', { name: allow ? 'Allow once' : 'Not now' }).click();
    await card().waitFor({ state: 'detached', timeout: 10000 });
  }
  await waitIdle();
  return cards;
}
/** The fenced text of the last tool result the model was sent. */
const lastData = async () => {
  const t = await lastSent();
  const m = /----- data [a-z2-9]{8} begins \(from [^)]*\) -----\n([\s\S]*?)\n----- data [a-z2-9]{8} ends -----/.exec(t);
  return m ? m[1] : t;
};
const winOf = cls => page.locator('.win', { has: page.locator(cls) }).last();
/** Presses keys in a document window, with its text (or grid) clicked first so the keys go to it. */
async function keys(win, target, ...presses) {
  // The document window to the front first, by its taskbar button (Assistant was in front for the card).
  if (!(await win.evaluate(el => el.classList.contains('active')))) {
    const title = await win.locator('.win-title-text').first().innerText();
    await page.locator(`.tasks button[title="${title.trim()}"]`).first().click();
    await page.waitForFunction(el => el.classList.contains('active'), await win.elementHandle(), { timeout: 5000 });
  }
  await win.locator(target).first().click({ position: target === '.sheet-main' ? { x: 90, y: 70 } : { x: 5, y: 5 } });
  for (const k of presses) {
    await page.keyboard.press(k);
    await page.waitForTimeout(150);
  }
}
/** Reads the saved file back through read_file until it holds `want` (a save takes a moment). */
async function savedHas(question, want) {
  let text = '';
  for (let i = 0; i < 8; i++) {
    await ask(question);
    text = await lastData();
    if (want.every(w => (w instanceof RegExp ? w.test(text) : text.includes(w)))) return text;
    await page.waitForTimeout(500);
  }
  throw new Error(`the saved file does not hold ${want.join(' / ')}: ${text.slice(0, 400)}`);
}

console.log('Document tools, against ' + BASE);
await page.goto(BASE);

await step('set up the owner, open Assistant, and make the test files with create_file (one card, Allow once)', async () => {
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
  const cards = await ask('make the test files');
  ok(cards.length === 1 && cards[0].length === 5, 'one card for the five files: ' + JSON.stringify(cards));
  const sent = await allSent();
  ok(!/read_document|read_cells|read_pdf_page/.test(sent.at(-1).system), 'with no document open, the small model is not offered the document tools');
});

await step('Write: "make the title a heading and fix the spelling": one card, both done, saved, and one Ctrl+Z takes back one job', async () => {
  await ask('open the report');
  const write = winOf('.wp-doc-host');
  await write.waitFor({ timeout: 15000 });
  await write.locator('.ProseMirror', { hasText: 'Quarterly report' }).waitFor({ timeout: 15000 });
  const cards = await ask('make the title a heading and fix the spelling');
  ok(/read_document/.test((await allSent()).at(-1).system), 'the document tools are offered now Write is open');
  ok(cards.length === 1, 'one card: ' + JSON.stringify(cards));
  ok(/Make “Quarterly report” a heading \(level 1\)\s+in \/Documents\/report\.md/.test(cards[0][0]), cards[0][0]);
  ok(/Replace “Teh” with “The” \(2 places\)\s+in \/Documents\/report\.md/.test(cards[0][1]), cards[0][1]);
  await lastAnswer().locator('.chat-text', { hasText: 'I made the title a heading' }).waitFor({ timeout: 10000 });
  ok(/one step on Write's Undo/.test(await lastSent()), 'the model is told it is one Undo step');
  await keys(write, '.ProseMirror', 'Control+s');
  await savedHas('read the saved report', ['# Quarterly report', 'The sales were good. The costs were low.']);
  await keys(write, '.ProseMirror', 'Control+z');
  await ask('read back the report now');
  let now = await lastData();
  ok(/^# Quarterly report/.test(now) && /Teh sales were good\. Teh costs/.test(now), 'one Ctrl+Z took back the spelling job only: ' + now);
  await keys(write, '.ProseMirror', 'Control+z');
  await ask('read back the report now');
  now = await lastData();
  ok(/^Quarterly report/.test(now) && !/^#/.test(now), 'a second Ctrl+Z took back the heading: ' + now);
});

await step('Light Notes: a list and a new line: one card, saved, each job one Ctrl+Z', async () => {
  await ask('open the shopping list');
  const notes = winOf('.editor textarea');
  await notes.waitFor({ timeout: 15000 });
  const cards = await ask('tidy the shopping list');
  ok(cards.length === 1 && cards[0].length === 2, JSON.stringify(cards));
  ok(/Make “apples pears” a bulleted list \(as Markdown marks\)\s+in \/Documents\/shopping\.txt/.test(cards[0][0]), cards[0][0]);
  await keys(notes, 'textarea', 'Control+s');
  await savedHas('read the saved shopping list', ['Shopping\n- apples\n- pears\n- plums']);
  await keys(notes, 'textarea', 'Control+z');
  await ask('read back the shopping list now');
  ok((await lastData()) === 'Shopping\n- apples\n- pears', 'one Ctrl+Z took back the new line only: ' + (await lastData()));
  await keys(notes, 'textarea', 'Control+z');
  await ask('read back the shopping list now');
  ok((await lastData()) === 'Shopping\napples\npears', 'a second took back the list: ' + (await lastData()));
});

await step('Light Code: a spelling fix and a table: one card, saved, each job one Ctrl+Z', async () => {
  await ask('open the plan');
  const code = winOf('.cm-editor');
  await code.waitFor({ timeout: 15000 });
  await code.locator('.cm-content', { hasText: 'teh first step' }).waitFor({ timeout: 15000 });
  const cards = await ask('fix the plan');
  ok(cards.length === 1 && cards[0].length === 2, JSON.stringify(cards));
  ok(/Put in a table of 2 rows and 2 columns at the end \(as Markdown marks\)/.test(cards[0][1]), cards[0][1]);
  await keys(code, '.cm-content', 'Control+s');
  await savedHas('read the saved plan', ['# Plan\n\nthe first step\n\n| Step | Who |\n| --- | --- |\n| One | Sam |']);
  await keys(code, '.cm-content', 'Control+z');
  await ask('read back the plan now');
  ok((await lastData()) === '# Plan\n\nthe first step\n', 'one Ctrl+Z took back the table only: ' + JSON.stringify(await lastData()));
  await keys(code, '.cm-content', 'Control+z');
  await ask('read back the plan now');
  ok((await lastData()) === '# Plan\n\nteh first step\n', 'a second took back the spelling: ' + JSON.stringify(await lastData()));
});

await step('Spreadsheet: "add a total row" and a chart: one card, saved, each job one Ctrl+Z', async () => {
  await ask('open the budget');
  const sheet = winOf('.sheet-main');
  await sheet.waitFor({ timeout: 15000 });
  const cards = await ask('add a total row');
  ok(cards.length === 1 && cards[0].length === 2, JSON.stringify(cards));
  ok(/Type 2 cells in from A5: Total \| =SUM\(B2:B4\)\s+in \/Documents\/budget\.sheet/.test(cards[0][0]), cards[0][0]);
  ok(/Add a pie chart of A1:B4 titled “Costs”/.test(cards[0][1]), cards[0][1]);
  ok(/B5 now shows|Typed in 2 cells/.test((await allSent()).map(s => s.last).join('\n')), 'the model was told');
  await sheet.locator('.chart-frame').first().waitFor({ timeout: 10000 });
  await keys(sheet, '.sheet-main', 'Escape', 'Control+s');
  const saved = await savedHas('read the saved budget', ['SUM(B2:B4)', '"pie"', 'Costs']);
  ok(/Total/.test(saved), 'the total row is in the saved file');
  await keys(sheet, '.sheet-main', 'Escape', 'Control+z');
  await ask('read back the budget now');
  let sent = (await allSent()).at(-1).last;
  ok(!/chart/.test(sent.split('read_cells')[0]) && /B5: 750/.test(sent), 'one Ctrl+Z took back the chart only: ' + sent.slice(0, 600));
  await keys(sheet, '.sheet-main', 'Escape', 'Control+z');
  await ask('read back the budget now');
  sent = (await allSent()).at(-1).last;
  ok(/A1:B4/.test(sent) && /is empty/.test(sent), 'a second took back the total row: ' + sent.slice(0, 600));
});

await step('PDF Viewer: "what does page 3 of this PDF say" reads the page in front, fenced; find_in_pdf finds a page; nothing can change it', async () => {
  await ask('open the manual');
  const pdf = winOf('.pdf-canvas');
  await pdf.waitFor({ timeout: 15000 });
  const cards = await ask('what does page 3 of this pdf say');
  ok(!cards.length, 'a look: no card');
  const sent = await allSent();
  const result = sent.at(-1).last;
  ok(/Page 3 of 3 of “manual\.pdf”/.test(result) && /Page three says keep the lid shut while it boils/.test(result), result.slice(0, 400));
  ok(/----- data [a-z2-9]{8} begins \(from read_pdf_page \/Documents\/manual\.pdf page 3\) -----/.test(result), 'fenced');
  await lastAnswer().locator('.chat-text', { hasText: 'keep the lid shut' }).waitFor({ timeout: 10000 });
  await ask('where does the manual mention the line');
  ok(/page 2: Fill it to the line/.test(await lastSent()), await lastSent());
  const none = await ask('change the pdf');
  ok(!none.length, 'no card');
  ok(/Refused: .*not open in Write, Light Notes or Light Code/.test((await allSent()).at(-1).last), (await allSent()).at(-1).last.slice(0, 300));
});

await step('Reader: a book from the files is read in parts by the same tools, and found in', async () => {
  const made = await ask('make the book');
  ok(made.length === 1, 'one card to make it: ' + JSON.stringify(made) + ' ' + (await lastSent()).slice(0, 200));
  const opened = await ask('open the book');
  ok(opened.length === 1 && /in Reader/.test(opened[0][0]), 'one card to open it: ' + JSON.stringify(opened) + ' ' + (await lastSent()).slice(0, 200));
  await winOf('.reader-app-frame').waitFor({ timeout: 15000 });
  await ask('read part 1 of the book');
  const one = await lastSent();
  ok(/Part 1 of 2 of “A Small Tale - Sam Writer\.txt”/.test(one) && /Line 1 of the tale, which goes on/.test(one), one.slice(0, 300));
  await ask('where is the fox');
  ok(/Found 1 time on 1 part/.test(await lastSent()) && /part 2: .*where the fox hides/.test(await lastSent()), (await lastSent()).slice(0, 400));
});

await step('no page errors in the run', async () => {
  ok(problems.length === 0, problems.join('\n'));
});

await browser.close();
console.log(`\n${passed} passed, ${failures.length} failed${failures.length ? ': ' + failures.join('; ') : ''}`);
process.exit(failures.length ? 1 : 0);
