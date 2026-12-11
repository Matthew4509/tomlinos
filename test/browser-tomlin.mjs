// "Tomlin - connect to local LLM network" in a real Chrome, with a stand-in home PC (test/tomlin-home.ts) dialling out
// to the same server: Connect shows this desktop's code and address and a box for the home PC's code, the two link,
// what the home PC chose is asked for every time the window opens (a PIN on a number pad, a password in a text box, or
// nothing; wrong tries, tries left, paused), the home PC's models and a chat that arrives in pieces, Stop, no model
// loaded, the home PC not answering, and the link ended from either end. The owner's files are encrypted here, so the link's keys
// must be sealed on the server's disk: the data folder is read to check.
// Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner), and `npm run build` done.
//   node test/browser-tomlin.mjs [http://127.0.0.1:3158] <the server's data folder> [screenshot folder]
import { chromium } from 'playwright-core';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { StandInHome } from './tomlin-home.ts';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3158';
const DATA = process.argv[3];
const SHOTS = process.argv[4] ?? null;
if (!DATA || !existsSync(DATA)) throw new Error('Pass the server\'s data folder as the second argument.');
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'meadow-copper-lantern-71';
const PIN = '482915';
const PASSWORD = 'kettle-harbour-91';
const TITLE = 'Tomlin - connect to local LLM network';
let passed = 0;
const failures = [];
const problems = [];

async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    await shot('fail-' + failures.length).catch(() => {});
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n')[0].slice(0, 600) + ' ' + (String(error.stack).match(/tomlin\.mjs:\d+/g) ?? []).join(' '));
  }
}
const ok = (v, what) => {
  if (!v) throw new Error(what);
};
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} (wanted ${JSON.stringify(b)})`);
const until = async (what, why, ms = 8000) => {
  const end = Date.now() + ms;
  while (!(await what())) {
    if (Date.now() > end) throw new Error('waited too long: ' + why);
    await new Promise(r => setTimeout(r, 50));
  }
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await context.newPage();
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
page.on('console', m => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && problems.push('console: ' + m.text().split('\n')[0]));
page.on('response', r => r.status() >= 400 && problems.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}${new URL(r.url()).search}`));
const shot = async name => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });

const win = () => page.locator('.win', { has: page.locator('.tomlin') }).last();
async function openApp() {
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('tomlin');
  await page.locator('.start-menu [data-app="tomlin"]', { hasText: TITLE }).first().click();
  await win().locator('.tomlin-body:not([data-view="loading"])').waitFor({ timeout: 15000 });
  return win();
}
async function closeApp() {
  await win().locator('.win-close').first().click();
  await page.locator('.win', { has: page.locator('.tomlin') }).waitFor({ state: 'detached' });
}
async function menu(w, title, item) {
  await w.locator('.cbar-title', { hasText: title }).click();
  const it = page.locator('.menu').last().locator('.menu-item', { has: page.locator('.menu-label', { hasText: item }) }).first();
  await it.waitFor();
  await it.click();
}
async function typePin(w, pin) {
  await w.locator('[data-pin]').fill(pin);
  await w.locator('[data-act="unlock"]').click();
}
/** Connect (or New code) is pressed: this desktop's code as shown. */
async function webCode(w) {
  await w.locator('[data-code]').waitFor();
  return (await w.locator('[data-code]').innerText()).trim();
}
/** Both codes typed, each into the other app, and the home PC's choice of what is asked. */
async function linkBoth(w, guard, secret) {
  rmSync(join(DATA, 'accounts', 'rates.json'), { force: true });
  rmSync(join(DATA, 'accounts', 'rates-address.json'), { force: true });
  await w.locator('[data-act="connect"]').click();
  const code = await webCode(w);
  await w.locator('[data-homecode]').fill(home.shownCode);
  await w.locator('[data-act="link"]').click();
  await w.locator('[data-linking]', { hasText: 'Waiting for the home PC' }).waitFor({ timeout: 10000 });
  eq(await home.link(code, guard, secret), '', 'the stand-in home PC links');
  home.start(100);
  return code;
}
/** Everything the server keeps for the link and for the owner's files, as one text. */
function disk() {
  const out = [];
  const walk = dir => {
    for (const f of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
      if (f.isDirectory()) walk(join(dir, f.name));
      else out.push(readFileSync(join(dir, f.name)).toString('latin1'));
    }
  };
  walk(DATA);
  return out.join('\n');
}

const home = new StandInHome(BASE);
let code = '';
let homeCode = '';
/** The first letters of one of the link's keys: they must never be found readable anywhere but in memory. */
let keyMark = 'not-linked-yet';

console.log(`${TITLE}, against ${BASE}`);
// The app is built but not released (AppDef.preview): ?preview=1 lets this page open it, to test it.
await page.goto(BASE + '/?preview=1');

await step('set up the owner, with their files encrypted', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Sample Owner');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  await page.locator('.gate-encrypt').check();
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
});

await step('the app is in the Start menu under its full name, with a menu bar and a small toolbar', async () => {
  const w = await openApp();
  eq((await w.locator('.win-title-text').first().innerText()).trim(), TITLE, 'the window\'s title');
  eq((await w.locator('.cbar-title').allInnerTexts()).filter(t => t !== '»'), ['File', 'Chat', 'Link', 'Help'], 'the menus');
  ok((await w.locator('.cbar-tool[data-tool]').count()) >= 5, 'a toolbar of small pictures');
  await w.locator('h2', { hasText: 'Remote connection to your home PC' }).waitFor();
  ok(await w.locator('.cbar-tool[data-tool="remove"]').isDisabled(), 'nothing to remove yet');
  const small = await w.evaluate(el => [...el.querySelectorAll('*')].filter(e => e.childNodes.length && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 12).map(e => e.className || e.tagName));
  eq(small, [], 'no text under 12 px');
});

await step('before Connect: it says it is a remote connection, what is needed, how to connect, and how to get TOMLIN', async () => {
  const w = win();
  ok((await w.locator('[data-what]').innerText()).startsWith('This is a remote connection to a PC at home that runs TOMLIN'), 'the first line says what this is');
  ok(await w.locator('[data-act="connect"]').isVisible(), 'Connect is in view without scrolling');
  eq(await w.locator('.tomlin-sub').allInnerTexts(), ['What you need', 'How to connect'], 'the two parts');
  const need = await w.locator('[data-need] li').allInnerTexts();
  eq(need.length, 4, 'four things needed');
  for (const [i, words] of [[0, 'nothing loads by itself'], [1, 'TOMLIN 2.2.2 or newer'], [1, 'Allow remote connections'], [2, 'side by side'], [3, 'no port is opened or forwarded']]) ok(need[i].includes(words), `need ${i + 1} says "${words}": ${need[i]}`);
  const how = await w.locator('[data-how] li').allInnerTexts();
  eq(how.length, 5, 'five steps');
  for (const [i, words] of [[0, 'switch it on'], [1, 'Press Connect'], [2, 'which is typed first does not matter'], [3, 'a PIN, a password, or neither'], [4, 'open this window anywhere']]) ok(how[i].includes(words), `step ${i + 1} says "${words}": ${how[i]}`);
  // How to install TOMLIN is folded until asked for; its link opens the public release page in a new tab.
  const install = w.locator('[data-install]');
  ok(!(await install.locator('[data-release]').isVisible()), 'folded to begin with');
  await install.locator('summary', { hasText: 'Don\'t have TOMLIN yet? How to install it' }).click();
  const a = install.locator('[data-release]');
  await a.waitFor();
  eq([await a.getAttribute('href'), await a.getAttribute('target'), await a.getAttribute('rel')], ['https://github.com/Matthew4509/Tomlin/releases/latest', '_blank', 'noopener noreferrer'], 'the release link');
  const text = await install.innerText();
  for (const words of ['64-bit Windows 11 or 10', 'TOMLIN-Setup-<version>.exe', 'tomlin-<version>.zip', 'Install TOMLIN.cmd', 'hire someone or load a chat model']) ok(text.includes(words), `the install fold says "${words}"`);
  // B12: what the server can read is said as it is: the owner's files are encrypted here, so it cannot read the keys.
  const server = await w.locator('[data-server]').innerText();
  ok(server.includes('It cannot read them') && server.includes('which are encrypted'), `the server's words fit encrypted files: ${server}`);
  const small = await w.evaluate(el => [...el.querySelectorAll('*')].filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 12).map(e => e.className || e.tagName));
  eq(small, [], 'no text under 12 px');
  await shot('guide');
});

await step('Connect shows this desktop\'s code in fours, the address to type at home, a countdown, and a box for the home PC\'s code', async () => {
  const w = win();
  await w.locator('[data-act="connect"]').click();
  code = await webCode(w);
  ok(/^[2-9A-HJKMNP-Z]{4}(-[2-9A-HJKMNP-Z]{4}){3}$/.test(code), 'the code: ' + code);
  eq((await w.locator('[data-address]').innerText()).trim(), BASE + '/', 'the address to type into TOMLIN at home');
  const left = (await w.locator('.tomlin-left').innerText()).trim();
  ok(/^(9:\d\d|10:00)$/.test(left), 'about ten minutes left: ' + left);
  await page.waitForTimeout(1200);
  ok((await w.locator('.tomlin-left').innerText()).trim() !== left, 'the countdown moves');
  ok(await w.locator('[data-homecode]').isVisible(), 'a box for the home PC\'s code');
  // Nothing has been sent yet: one code is not enough to say which pair this is, so the home PC finds nothing.
  homeCode = home.shownCode;
  eq(await home.link(code, 'pin', PIN), 'pair-ask 404', 'the home PC before its own code is typed here');
  eq(home.shownCode, homeCode, 'the home PC keeps its code');
  await shot('codes');
});

await step('a home code that is not one is said so; typed right, the window waits for the home PC', async () => {
  const w = win();
  await w.locator('[data-homecode]').fill('ABCD-EFGH');
  await w.locator('[data-act="link"]').click();
  await w.locator('[data-linking].bad', { hasText: '16 letters and digits' }).waitFor({ timeout: 10000 });
  eq((await w.locator('[data-code]').innerText()).trim(), code, 'this desktop\'s code is still the same');
  await w.locator('[data-homecode]').fill(homeCode.toLowerCase());
  await w.locator('[data-homecode]').press('Enter');
  await w.locator('[data-linking]', { hasText: 'Waiting for the home PC' }).waitFor({ timeout: 10000 });
});

await step('the home PC types this desktop\'s code and chooses a PIN: the window moves on to the number pad by itself', async () => {
  eq(await home.link(code, 'pin', PIN), '', 'the stand-in home PC links');
  keyMark = home.keys.toHome.toString('base64url').slice(0, 20);
  home.start(100);
  const w = win();
  await w.locator('[data-pin][data-guard="pin"]').waitFor({ timeout: 15000 });
  ok((await w.locator('[data-tries]').innerText()).includes('Linked to Workshop PC'), 'says it is linked');
  await w.locator('h2', { hasText: 'Workshop PC' }).waitFor();
  eq(await w.locator('.tomlin-key').count(), 11, 'a number pad: ten digits and a delete key');
  // It has just answered "hello": the line under its name says so, never that it has not been seen.
  eq((await w.locator('.tomlin-page .hint').first().innerText()).trim(), 'This home PC was seen just now (TOMLIN 9.9.9).', 'when the home PC was last seen');
  ok(home.asked.includes('hello'), 'the home PC was asked what it wants typed');
});

await step('the link\'s keys are in the owner\'s files, sealed: the server\'s disk holds no key, code, pass or PIN', async () => {
  const all = disk();
  for (const [what, secret] of [['toHome', home.keys.toHome.toString('base64url')], ['toWeb', home.keys.toWeb.toString('base64url')], ['the home PC\'s pass', home.keys.token], ['this desktop\'s code', code.replaceAll('-', '')], ['the home PC\'s code', homeCode.replaceAll('-', '')], ['the PIN', PIN]]) {
    ok(!all.includes(secret), `${what} is readable on the server's disk`);
  }
  ok(all.includes(home.keys.tokenHash), 'the pass\'s hash is what the server keeps');
  const kept = await page.evaluate(async () => {
    const res = await fetch('/api/tomlin.php?op=links', { method: 'POST', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' }, body: '{}' });
    return (await res.json()).links.length;
  });
  eq(kept, 1, 'one link on the server');
});

await step('the number pad: digits only, Open waits for six, a wrong PIN says how many tries are left, the right one opens', async () => {
  const w = win();
  ok(await w.locator('[data-act="unlock"]').isDisabled(), 'Open waits for a PIN');
  await w.locator('[data-pin]').fill('12ab3');
  eq(await w.locator('[data-pin]').inputValue(), '123', 'letters are not taken');
  for (const k of ['4', '5']) await w.locator(`.tomlin-key[data-key="${k}"]`).click();
  ok(await w.locator('[data-act="unlock"]').isDisabled(), 'five digits are not enough');
  await w.locator('.tomlin-key[data-key="6"]').click();
  await w.locator('.tomlin-key[data-key="7"]').click();
  await w.locator('.tomlin-key[data-key="back"]').click();
  eq(await w.locator('[data-pin]').inputValue(), '123456', 'the pad types, and its delete key takes one away');
  eq(await w.locator('[data-pin]').getAttribute('type'), 'password', 'the PIN is not shown as typed');
  await w.locator('[data-act="unlock"]').click();
  await w.locator('[data-tries].bad', { hasText: 'That PIN is not right. 4 tries left' }).waitFor({ timeout: 10000 });
  eq(await w.locator('[data-pin]').inputValue(), '', 'the box is empty again');
  for (const k of PIN) await w.locator(`.tomlin-key[data-key="${k}"]`).click();
  await w.locator('[data-act="unlock"]').click();
  await w.locator('.tomlin-body[data-view="open"]').waitFor({ timeout: 10000 });
  await w.locator('[data-facts]', { hasText: 'Workshop PC, TOMLIN 9.9.9. One model is loaded.' }).waitFor({ timeout: 10000 });
  eq(await w.locator('.tomlin-model option').allInnerTexts(), ['qwen-test'], 'the loaded models');
});

await step('a chat with the loaded model shows the answer as its pieces arrive', async () => {
  const w = win();
  home.reply = ['Hello', ' there', ', from home.'];
  home.pieceMs = 500;
  await w.locator('.tomlin-text').fill('Are you there?');
  await w.locator('[data-act="send"]').click();
  await w.locator('.tomlin-turn.assistant .tomlin-said', { hasText: /^Hello/ }).waitFor({ timeout: 10000 });
  ok(await w.locator('[data-act="send"]').isDisabled(), 'Send waits while an answer is arriving');
  ok(await w.locator('[data-act="stop"]').isEnabled(), 'Stop is there');
  await w.locator('.tomlin-turn.assistant .tomlin-said', { hasText: /^Hello there, from home\.$/ }).waitFor({ timeout: 10000 });
  await until(() => w.locator('[data-act="send"]').isEnabled(), 'Send comes back');
  eq(await w.locator('.tomlin-turn').evaluateAll(l => l.map(e => e.dataset.role)), ['user', 'assistant'], 'the turns');
  eq(home.chats.at(-1).messages, [{ role: 'user', content: 'Are you there?' }], 'what the home PC was sent');
  eq(home.chats.at(-1).model, 'qwen-test', 'the model chosen');
  // The next turn carries the chat so far.
  home.pieceMs = 20;
  await w.locator('.tomlin-text').fill('And again?');
  await w.locator('.tomlin-text').press('Enter');
  await until(async () => (await w.locator('.tomlin-turn.assistant').count()) === 2 && (await w.locator('[data-act="send"]').isEnabled()), 'the second answer');
  eq(home.chats.at(-1).messages.map(m => m.role), ['user', 'assistant', 'user'], 'the chat so far goes with it');
  await shot('chat');
});

await step('Stop ends the answer at the home PC, and what had arrived stays', async () => {
  const w = win();
  home.reply = Array.from({ length: 300 }, (_, i) => `w${i} `);
  home.pieceMs = 60;
  await menu(w, 'Chat', 'New chat');
  eq(await w.locator('.tomlin-turn').count(), 0, 'a new chat is empty');
  await w.locator('.tomlin-text').fill('Count for me.');
  await w.locator('[data-act="send"]').click();
  await w.locator('.tomlin-turn.assistant .tomlin-said', { hasText: 'w3 ' }).waitFor({ timeout: 10000 });
  await w.locator('.cbar-tool[data-tool="stop"]').click();
  await w.locator('.tomlin-turn.assistant .hint', { hasText: 'Stopped.' }).waitFor({ timeout: 10000 });
  const text = await w.locator('.tomlin-turn.assistant .tomlin-said').innerText();
  ok(text.startsWith('w0 w1 w2 w3') && !text.includes('w299'), 'stopped part-way: ' + text.slice(0, 40));
  ok(await w.locator('[data-act="send"]').isEnabled(), 'ready for the next message');
});

await step('no model loaded, and a home PC that is switched off, are said in plain words', async () => {
  const w = win();
  home.models = [];
  await w.locator('.cbar-tool[data-tool="refresh"]').click();
  await w.locator('[data-facts].bad', { hasText: 'No model is loaded there' }).waitFor({ timeout: 10000 });
  await w.locator('.tomlin-text').fill('Anyone?');
  await w.locator('[data-act="send"]').click();
  await w.locator('.tomlin-turn.problem', { hasText: 'No model is loaded on the home PC' }).waitFor({ timeout: 10000 });
  home.models = [{ id: 'qwen-test', kind: 'chat' }];
  home.stop();
  await page.waitForTimeout(300);
  await w.locator('.tomlin-text').fill('Still there?');
  await w.locator('[data-act="send"]').click();
  await w.locator('.tomlin-turn.problem', { hasText: 'The home PC did not answer' }).waitFor({ timeout: 40000 });
  home.start(100);
  await shot('problems');
});

await step('closing the window shuts the session at the home PC; opening it again asks for the PIN', async () => {
  eq(home.sessions.size, 1, 'one opened session');
  await closeApp();
  await until(() => home.sessions.size === 0, 'the home PC is told to lock');
  const w = await openApp();
  await w.locator('[data-pin][data-guard="pin"]').waitFor({ timeout: 10000 });
  eq(await w.locator('.tomlin-body').getAttribute('data-view'), 'pin', 'the PIN again');
  const stored = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]));
  ok(!stored.includes(PIN) && !stored.includes(keyMark), 'nothing of the PIN or the keys is in the browser\'s own storage');
});

await step('five wrong PINs pause remote use: even the right PIN is refused until the home PC allows it again', async () => {
  const w = win();
  for (const left of ['4 tries', '3 tries', '2 tries', '1 try']) {
    await typePin(w, '333444');
    await w.locator('[data-tries].bad', { hasText: `${left} left` }).waitFor({ timeout: 10000 });
  }
  await typePin(w, '333444');
  await w.locator('[data-paused]').waitFor({ timeout: 10000 });
  await w.locator('[data-tries].bad', { hasText: 'allowed again at the home PC' }).waitFor();
  await typePin(w, PIN);
  await w.locator('[data-tries].bad', { hasText: 'allowed again at the home PC' }).waitFor({ timeout: 10000 });
  eq(await w.locator('.tomlin-body').getAttribute('data-view'), 'pin', 'still shut');
  home.paused = false;
  home.pinFails = 0;
  await typePin(w, PIN);
  await w.locator('.tomlin-body[data-view="open"]').waitFor({ timeout: 10000 });
});

await step('the home PC changing what it asks (now a password) shuts the app: it starts again and shows a text box', async () => {
  const w = win();
  await w.locator('[data-facts]', { hasText: 'One model is loaded.' }).waitFor({ timeout: 10000 });
  home.reply = ['Fine.'];
  await w.locator('.tomlin-text').fill('A chat to keep');
  await w.locator('[data-act="send"]').click();
  await w.locator('.tomlin-turn.assistant .tomlin-said', { hasText: 'Fine.' }).waitFor({ timeout: 10000 });
  await until(() => w.locator('[data-act="send"]').isEnabled(), 'Send comes back');
  home.guard = 'password';
  home.pin = PASSWORD;
  home.sessions.clear();
  await w.locator('.tomlin-text').fill('Hello again');
  await w.locator('[data-act="send"]').click();
  await w.locator('[data-pin][data-guard="password"]').waitFor({ timeout: 10000 });
  ok((await w.locator('[data-tries]').innerText()).includes('asked to be opened again'), 'says why');
  eq(await w.locator('.tomlin-key').count(), 0, 'no number pad for a password');
  await w.locator('[data-pin]').fill('short');
  ok(await w.locator('[data-act="unlock"]').isDisabled(), 'a password is at least 8 characters');
  await typePin(w, 'not-the-password');
  await w.locator('[data-tries].bad', { hasText: 'That password is not right. 4 tries left' }).waitFor({ timeout: 10000 });
  await typePin(w, PASSWORD);
  await w.locator('.tomlin-body[data-view="open"]').waitFor({ timeout: 10000 });
  eq(await w.locator('.tomlin-text').inputValue(), 'Hello again', 'the message waits in the box, to send again');
  ok((await w.locator('.tomlin-turn').count()) >= 2, 'the chat so far is still on screen');
});

await step('a home PC that asks for neither: the window opens with nothing typed; Lock still shuts it', async () => {
  home.guard = 'none';
  home.sessions.clear();
  await closeApp();
  const w = await openApp();
  await w.locator('.tomlin-body[data-view="open"]').waitFor({ timeout: 15000 });
  await w.locator('[data-facts]', { hasText: 'One model is loaded.' }).waitFor({ timeout: 10000 });
  eq(home.sessions.size, 1, 'opened through "unlock", with a session like any other');
  await w.locator('.cbar-tool[data-tool="lock"]').click();
  await w.locator('[data-act="unlock"]').waitFor({ timeout: 10000 });
  eq(await w.locator('[data-pin]').count(), 0, 'nothing to type');
  await until(() => home.sessions.size === 0, 'the home PC shut the session');
  await w.locator('[data-act="unlock"]').click();
  await w.locator('.tomlin-body[data-view="open"]').waitFor({ timeout: 10000 });
  await w.locator('[data-facts]', { hasText: 'One model is loaded.' }).waitFor({ timeout: 10000 });
});

await step('linked: the same guide is in the Help menu', async () => {
  const w = win();
  await menu(w, 'Help', 'What you need and how to connect');
  const d = page.locator('.dialog', { hasText: 'Remote connection to your home PC' });
  await d.locator('[data-guide]').waitFor();
  eq(await d.locator('.tomlin-sub').allInnerTexts(), ['What you need', 'How to connect'], 'the guide');
  eq(await d.locator('[data-how] li').count(), 5, 'its steps');
  eq(await d.locator('[data-release]').getAttribute('rel'), 'noopener noreferrer', 'its link');
  await d.getByRole('button', { name: 'Close' }).click();
  eq(await w.locator('.tomlin-body').getAttribute('data-view'), 'open', 'the window is as it was');
});

await step('Remove link asks first, then the home PC is refused and the window is back at Connect', async () => {
  const w = win();
  await menu(w, 'Link', 'Remove link');
  await page.locator('.dialog', { hasText: 'Remove this link?' }).getByRole('button', { name: 'Keep it' }).click();
  eq(await w.locator('.tomlin-body').getAttribute('data-view'), 'open', 'kept');
  await w.locator('.cbar-tool[data-tool="remove"]').click();
  await page.locator('.dialog', { hasText: 'Remove this link?' }).getByRole('button', { name: 'Remove link' }).click();
  await w.locator('h2', { hasText: 'Remote connection to your home PC' }).waitFor({ timeout: 10000 });
  await until(() => home.lastPoll === 401, 'the home PC\'s next poll is refused');
  ok(!disk().includes(keyMark), 'no key on the server\'s disk afterwards either');
  await closeApp();
  const again = await openApp();
  await again.locator('h2', { hasText: 'Remote connection to your home PC' }).waitFor();
});

await step('removed at the home PC: the window says so, deletes its keys, and is back at Connect', async () => {
  const w = win();
  await linkBoth(w, 'none', '');
  await w.locator('.tomlin-body[data-view="open"]').waitFor({ timeout: 15000 });
  await w.locator('[data-facts]', { hasText: 'One model is loaded.' }).waitFor({ timeout: 10000 });
  home.stop();
  await page.waitForTimeout(300);
  eq((await home.call('bye', { v: 1, token: home.keys.token })).status, 200, 'the home PC removes the link');
  await w.locator('.cbar-tool[data-tool="refresh"]').click();
  await w.locator('h2', { hasText: 'Remote connection to your home PC' }).waitFor({ timeout: 10000 });
  ok((await w.locator('.tomlin-note').innerText()).includes('The home PC removed this link'), 'says the home PC removed it');
  ok(await w.locator('.cbar-tool[data-tool="remove"]').isDisabled(), 'no link left to remove');
  await closeApp();
  const again = await openApp();
  await again.locator('h2', { hasText: 'Remote connection to your home PC' }).waitFor();
  eq((await again.locator('.tomlin-note').innerText()).trim(), '', 'and a window opened later just offers Connect');
});

await step('New code, Cancel and closing the window each kill the code before it', async () => {
  rmSync(join(DATA, 'accounts', 'rates.json'), { force: true });
  rmSync(join(DATA, 'accounts', 'rates-address.json'), { force: true });
  const other = new StandInHome(BASE);
  const w = win();
  await w.locator('[data-act="connect"]').click();
  const first = await webCode(w);
  await w.locator('[data-homecode]').fill(other.shownCode);
  await w.locator('[data-act="link"]').click();
  await w.locator('[data-linking]', { hasText: 'Waiting for the home PC' }).waitFor({ timeout: 10000 });
  await w.locator('[data-act="newcode"]').click();
  await until(async () => (await webCode(w)) !== first, 'a new code is shown');
  const second = await webCode(w);
  eq(await w.locator('[data-homecode]').inputValue(), '', 'the home code is typed again for the new pair');
  eq(await other.link(first, 'pin', PIN), 'pair-ask 404', 'the code before the new one');
  await w.locator('[data-homecode]').fill(other.shownCode);
  await w.locator('[data-act="link"]').click();
  await w.locator('[data-linking]', { hasText: 'Waiting for the home PC' }).waitFor({ timeout: 10000 });
  await w.locator('[data-act="cancel"]').click();
  await w.locator('.tomlin-note', { hasText: 'Cancelled' }).waitFor();
  await page.waitForTimeout(300);
  eq(await other.link(second, 'pin', PIN), 'pair-ask 404', 'a cancelled code');
  await w.locator('[data-act="connect"]').click();
  const third = await webCode(w);
  ok(third !== second, 'a new code each time');
  await w.locator('[data-homecode]').fill(other.shownCode);
  await w.locator('[data-act="link"]').click();
  await w.locator('[data-linking]', { hasText: 'Waiting for the home PC' }).waitFor({ timeout: 10000 });
  await closeApp();
  await page.waitForTimeout(500);
  eq(await other.link(third, 'pin', PIN), 'pair-ask 404', 'a code whose window was closed');
});

await step('the dark theme: still readable', async () => {
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  const w = await openApp();
  const colours = await w.locator('.tomlin-h').evaluate(el => [getComputedStyle(el).color, getComputedStyle(el.closest('.tomlin')).backgroundColor]);
  ok(colours[0] !== colours[1], 'the heading can be told from its background: ' + colours.join(' on '));
  await shot('dark');
  await page.evaluate(() => document.documentElement.removeAttribute('data-theme'));
  await closeApp();
});

await step('not let in to test it: greyed in Start with the reason, and it does not open', async () => {
  await page.goto(BASE);
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  await page.locator('.start-btn').click();
  await page.locator('.start-menu .start-group', { hasText: 'Internet' }).click();
  const item = page.locator('.start-item-preview', { hasText: TITLE }).first();
  await item.waitFor();
  eq(await item.getAttribute('aria-disabled'), 'true', 'marked as not available');
  ok((await item.innerText()).includes('Switched off on purpose'), 'says why');
  ok(Number(await item.evaluate(el => getComputedStyle(el).opacity)) < 1, 'greyed out');
  await item.click({ force: true });
  await page.waitForTimeout(400);
  eq(await page.locator('.win', { has: page.locator('.tomlin') }).count(), 0, 'no window opened from Start');
  await page.locator('.start-filter').fill('tomlin');
  eq(await page.locator('.start-menu .start-item', { hasText: TITLE }).count(), 0, 'not offered by search');
  await page.keyboard.press('Escape');
});

// Last: it adds a second person and makes the sign-in page the front page.
await step('files not encrypted: every start warns, plainly; Continue opens the app; Encrypt my files now opens that form', async () => {
  const made = await page.evaluate(([pass]) => fetch('api/auth.php?op=user-create', {
    method: 'POST', credentials: 'same-origin', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'robin', display: 'Robin', next: 'pebble-orchard-candle-44', password: pass }),
  }).then(r => r.status), [PASS]);
  eq(made, 200, 'a second person, files not encrypted');
  const front = await page.evaluate(() => fetch('api/auth.php?op=site-front', {
    method: 'POST', credentials: 'same-origin', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ front: 'signin' }),
  }).then(r => r.status));
  eq(front, 200, 'the sign-in page is the front page');
  const other = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const p2 = await other.newPage();
  p2.on('pageerror', e => problems.push('pageerror (robin): ' + e.message));
  await p2.goto(BASE + '/?preview=1');
  await p2.locator('.gate input[autocomplete=username]').waitFor({ timeout: 20000 });
  await p2.locator('.gate input[autocomplete=username]').fill('robin');
  await p2.locator('.gate input[type=password]').fill('pebble-orchard-candle-44');
  await p2.locator('.gate-go').click();
  // The first sign-in asks how the files are kept: left unencrypted here.
  await p2.locator('.gate h1', { hasText: 'Your files' }).waitFor({ timeout: 20000 });
  await p2.locator('.gate-encrypt').uncheck();
  await p2.locator('.gate-go').click();
  // Then their recovery key (for a forgotten password) is shown once, a few seconds later: the gate goes between the two
  // screens, so waiting for it to go is not enough. A new person's desktop may have no icons yet: the Start button counts.
  await p2.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await p2.locator('.gate .check-row input').check();
  await p2.getByRole('button', { name: 'Continue' }).click();
  await p2.locator('.start-btn').waitFor({ timeout: 20000 });
  const tomlinWin = () => p2.locator('.win', { has: p2.locator('.tomlin') });
  const open = async () => {
    await p2.locator('.start-btn').click();
    await p2.locator('.start-filter').fill('tomlin');
    await p2.locator('.start-menu [data-app="tomlin"]', { hasText: TITLE }).first().click();
    return p2.locator('.dialog', { hasText: 'Your files are not encrypted' });
  };
  for (let round = 1; round <= 2; round++) {
    const warn = await open();
    await warn.waitFor({ timeout: 15000 });
    const words = await warn.innerText();
    ok(words.includes('Storing a key in plain text is not safe') && words.includes('strongly recommend'), `round ${round}: says it plainly: ${words.slice(0, 200)}`);
    await warn.getByRole('button', { name: 'Continue without encryption' }).click();
    await tomlinWin().locator('h2', { hasText: 'Remote connection to your home PC' }).waitFor({ timeout: 15000 });
    await tomlinWin().locator('.win-close').first().click();
    await tomlinWin().waitFor({ state: 'detached' });
  }
  // Escape closes the window and changes nothing.
  await (await open()).waitFor({ timeout: 15000 });
  await p2.keyboard.press('Escape');
  await p2.locator('.dialog', { hasText: 'Your files are not encrypted' }).waitFor({ state: 'detached' });
  await tomlinWin().waitFor({ state: 'detached' });
  const warn = await open();
  await warn.getByRole('button', { name: 'Encrypt my files now' }).click();
  await tomlinWin().waitFor({ state: 'detached', timeout: 10000 });
  const acct = p2.locator('.win', { has: p2.locator('.account') });
  await acct.getByText('I understand: if I lose both my password and my recovery key').waitFor({ timeout: 15000 });
  ok(await acct.getByRole('button', { name: 'Encrypt my files', exact: true }).isVisible(), 'the form to encrypt is open, one click from the warning');
  await other.close();
});

home.stop();
// 400/401/404/429 from the link's own door happen on purpose here: only faults nobody asked for count.
// 404 GET store.php: a new person's files have no root folder until the first save.
const real = problems.filter(p => !/^(400|401|404|429) POST \/api\/tomlin\.php/.test(p) && !/^404 GET \/api\/store\.php\?key=%2F$/.test(p));
await step('no errors in the page along the way', async () => eq(real, [], 'page problems'));
await browser.close();
console.log(`${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
