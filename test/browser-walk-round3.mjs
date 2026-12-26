// Faults from the app walk (26 Dec 2026, Store, Application manager, Archive Opener, Player and Reader), third round
// of fixes, that only show in a real Chrome: each step is named by its fault ID and failed before its fix. Needs the dev
// server on a FRESH, EMPTY data folder (the first step sets up the owner), and `npm run build` done.
//   node test/browser-walk-round3.mjs [http://127.0.0.1:3720] [screenshot folder]
// ONLY=<words> runs just the steps whose names hold them (and the set-up). Every request not to the server is refused.
import { chromium } from 'playwright-core';
import { crc32, deflateRawSync } from 'node:zlib';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3720';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'meadow-lantern-quarry-73';
let passed = 0;
const failures = [];
const blocked = [];

const ONLY = process.env.ONLY ?? '';
async function step(name, fn) {
  if (ONLY && !name.includes(ONLY) && !name.startsWith('set up')) return;
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    await shot('fail-' + failures.length).catch(() => {});
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n')[0].slice(0, 600));
  }
  await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
  await closeAll().catch(() => {});
}
const eq = (a, b, what) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const ok = (v, what) => {
  if (!v) throw new Error(what);
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const guard = () => context.route('**/*', route => {
  const u = route.request().url();
  if (u.startsWith(BASE + '/') || u.startsWith('blob:') || u.startsWith('data:')) return route.continue();
  blocked.push(u);
  return route.abort();
});
await guard();
const page = await context.newPage();
page.setDefaultTimeout(10000);
const problems = [];
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
const shot = async name => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
const D = () => page.locator('.dialog');

async function closeAll() {
  for (let i = 0; i < 60; i++) {
    const dialog = D();
    if (await dialog.count()) {
      await dialog.first().getByRole('button', { name: /without saving|Do not save|Discard|Cancel|Close anyway|OK/ }).first().click({ timeout: 2000 }).catch(() => dialog.first().getByRole('button').last().click());
      continue;
    }
    if (!(await page.locator('.win').count())) return;
    await page.evaluate(() => document.querySelectorAll('.win .win-close').forEach(b => b.click()));
    await page.waitForTimeout(200);
  }
}
const openApp = async label => {
  if (!(await page.locator('.start-filter').isVisible())) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill(label);
  await page.locator(`.start-menu [data-label="${label}"]`).first().click();
};
/** Writes a file straight into the person's store, as a test set-up (not through an app): text, or bytes as a list. */
const fsWrite = (path, data) =>
  page.evaluate(
    async ([p, d]) => {
      const { FileSystem } = await import('/app/fs/fs.js');
      const { ServerStore } = await import('/app/store/server-store.js');
      const fs = new FileSystem(new ServerStore('api/store.php'));
      const parts = p.split('/').filter(Boolean);
      for (let i = 1; i < parts.length; i++) await fs.ensureFolder('/' + parts.slice(0, i).join('/'));
      if (typeof d === 'string') await fs.writeText(p, d);
      else await fs.writeFile(p, new Uint8Array(d));
    },
    [path, data],
  );
const exact = name => new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
const ew = () => page.locator('.win', { has: page.locator('.explorer') }).last();
const item = name => ew().locator('.item', { has: page.locator('.item-name', { hasText: exact(name) }) }).first();
/** Opens /<folder>/<name> by double-clicking it in File Explorer (which is closed after, unless `keep`). */
async function openInExplorer(folder, name, { keep = false } = {}) {
  await page.keyboard.press('Control+Alt+e');
  await item(folder).waitFor({ timeout: 15000 });
  await item(folder).dblclick();
  await item(name).waitFor({ timeout: 15000 });
  await item(name).dblclick();
  await page.waitForTimeout(300);
  if (!keep) await ew().locator('.win-close').click().catch(() => {});
}
/** The longest time the page stood still, in ms, since the watch was (re)started. */
const watchStalls = () => page.evaluate(() => {
  window.__gap = 0;
  let last = performance.now();
  clearInterval(window.__watch);
  window.__watch = setInterval(() => {
    const now = performance.now();
    window.__gap = Math.max(window.__gap, now - last - 50);
    last = now;
  }, 50);
});
const longestStall = () => page.evaluate(() => Math.round(window.__gap));

console.log('Walk fixes, round 3, against ' + BASE);
await page.goto(BASE);

let clip = null;
await step('set up the owner, and record a short WebM video in this browser', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Sample Owner');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  if (await page.locator('.gate-encrypt').count()) await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate .check-row input').check({ timeout: 30000 });
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  // A 2-second 64 x 48 WebM (VP8) recorded by the browser.
  clip = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 48;
    const g = c.getContext('2d');
    const r = new MediaRecorder(c.captureStream(15), { mimeType: 'video/webm' });
    const parts = [];
    r.ondataavailable = e => parts.push(e.data);
    r.start(100);
    for (let i = 0; i < 30; i++) {
      g.fillStyle = `hsl(${i * 12},80%,50%)`;
      g.fillRect(0, 0, 64, 48);
      await new Promise(z => setTimeout(z, 60));
    }
    r.stop();
    await Promise.race([new Promise(z => (r.onstop = z)), new Promise(z => setTimeout(z, 3000))]);
    return [...new Uint8Array(await new Blob(parts, { type: 'video/webm' }).arrayBuffer())];
  });
  ok(clip.length > 1000, 'no video was recorded');
});

// ---- Player (W25) ----

const playerWin = () => page.locator('.win', { has: page.locator('.player') }).last();

await step('W25-P0-1: a video whose subtitles show 3,000 lines at once plays without the desktop standing still, and the status bar says the subtitles were left off', async () => {
  const t = s => new Date(s * 1000).toISOString().slice(11, 23);
  const lines = ['WEBVTT', ''];
  for (let i = 0; i < 3000; i++) lines.push(`${t(0)} --> ${t(2)}`, 'line ' + i, '');
  await fsWrite('/Videos/crowd.webm', clip);
  await fsWrite('/Videos/crowd.vtt', lines.join('\n'));
  await openInExplorer('Videos', 'crowd.webm');
  await playerWin().locator('video').waitFor({ timeout: 20000 });
  await watchStalls();
  await playerWin().locator('video').evaluate(v => v.play());
  await page.waitForTimeout(2500);
  const stall = await longestStall();
  const status = await playerWin().locator('.statusbar').innerText();
  ok(stall < 1500, `the page stood still for ${stall} ms`);
  ok(/crowd\.vtt not shown: 3,000 lines show at the same moment/.test(status), 'status: ' + status);
});

/** A WAV of `seconds` of a quiet tone, 8 kHz mono. */
function wav(seconds) {
  const rate = 8000;
  const n = rate * seconds;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(3000 * Math.sin((i * 2 * Math.PI * 440) / rate)), 44 + i * 2);
  return b;
}
const inPlayer = () => page.evaluate(() => !!document.activeElement?.closest('.win .player'));

await step('W25-P1-1: a playlist with lines the Player cannot follow says how many and why; one of only Windows paths says so', async () => {
  await fsWrite('/Music/tone.wav', [...wav(2)]);
  await fsWrite('/Music/mixed.m3u', ['#EXTM3U', 'tone.wav', 'C:\\Music\\far.mp3', 'http://example.invalid/a.mp3', 'notes.txt', ''].join('\r\n'));
  await fsWrite('/Music/wmp.m3u', 'C:\\Music\\a.mp3\r\nD:\\b.mp3\r\n');
  await openInExplorer('Music', 'mixed.m3u');
  await page.locator('.toast', { hasText: '3 lines of mixed.m3u were left out: 1 is a Windows path' }).first().waitFor({ timeout: 15000 });
  await closeAll();
  await openInExplorer('Music', 'wmp.m3u');
  const said = await playerWin().locator('.app-message').innerText({ timeout: 15000 });
  ok(/^Nothing in wmp\.m3u can be played\. 2 lines of wmp\.m3u were left out: 2 are Windows paths/.test(said), 'it says: ' + said);
});

await step('W25-P2-8: a playlist where nothing can be played says so, not only the last item\'s words', async () => {
  await fsWrite('/Music/allbad.m3u', 'gone-one.wav\ngone-two.wav\n');
  await openInExplorer('Music', 'allbad.m3u');
  await playerWin().locator('.app-message', { hasText: 'Nothing in allbad.m3u could be played: none of the 2 files it names could be opened.' }).waitFor({ timeout: 15000 });
});

await step('W25-P1-1, W25-P2-2: Windows paths beside the playlist play; Next and Previous move along it, greyed at the ends', async () => {
  await fsWrite('/Music/pc-one.wav', [...wav(20)]);
  await fsWrite('/Music/Album/pc-two.wav', [...wav(20)]);
  await fsWrite('/Music/pc-three.wav', [...wav(20)]);
  await fsWrite('/Music/pc.m3u', 'D:\\Media\\Music\\pc-one.wav\r\nD:\\Media\\Music\\Album\\pc-two.wav\r\npc-three.wav\r\n');
  await openInExplorer('Music', 'pc.m3u');
  await page.locator('.toast', { hasText: '2 Windows paths (such as C:\\Music\\song.mp3) were found beside the playlist' }).first().waitFor({ timeout: 15000 });
  const status = () => playerWin().locator('.statusbar').innerText();
  const button = name => playerWin().getByRole('button', { name, exact: true });
  await playerWin().locator('.statusbar', { hasText: '1 of 3 in pc.m3u' }).waitFor({ timeout: 15000 });
  ok((await button('Previous').getAttribute('aria-disabled')) === 'true', 'Previous is not greyed at the first item');
  await button('Next').click();
  await playerWin().locator('.statusbar', { hasText: '2 of 3 in pc.m3u' }).waitFor({ timeout: 15000 });
  ok((await playerWin().locator('.player-name').innerText()) === 'pc-two.wav', 'the second item is not pc-two.wav');
  await playerWin().locator('audio').focus();
  await page.keyboard.press('Control+f');
  await playerWin().locator('.statusbar', { hasText: '3 of 3 in pc.m3u' }).waitFor({ timeout: 15000 });
  ok((await button('Next').getAttribute('aria-disabled')) === 'true', 'Next is not greyed at the last item: ' + (await status()));
  await page.keyboard.press('Control+b');
  await playerWin().locator('.statusbar', { hasText: '2 of 3 in pc.m3u' }).waitFor({ timeout: 15000 });
  await closeAll();
  // A single file has no Previous or Next.
  await openInExplorer('Music', 'tone.wav');
  await playerWin().locator('audio').waitFor({ timeout: 15000 });
  ok(!(await button('Next').isVisible()), 'Next shows for a single file');
  await closeAll();
});

/** The store address of a file's bytes, found by opening it once in the Player: the GET whose body is `size` bytes or near. */
async function recordUrl(folder, name, size) {
  let found = null;
  const seen = r => {
    const len = Number(r.headers()['content-length'] ?? 0);
    if (/api\/store/.test(r.url()) && r.request().method() === 'GET' && len >= size && len < size + 4096) found = r.url();
  };
  page.on('response', seen);
  await openInExplorer(folder, name);
  await playerWin().locator('audio').waitFor({ timeout: 15000 });
  page.off('response', seen);
  await closeAll();
  ok(found, 'the file\'s store address was not seen');
  return found;
}

await step('W25-P1-4: right after the Player opens a file, Ctrl+O opens its Open window', async () => {
  // As File Explorer opens it: the Player comes up in front, Explorer stays open behind it.
  await openInExplorer('Music', 'tone.wav', { keep: true });
  await playerWin().locator('audio').waitFor({ timeout: 15000 });
  await page.waitForTimeout(300);
  ok(await inPlayer(), 'the keyboard is not in the Player');
  await page.keyboard.press('Control+o');
  await D().filter({ hasText: 'Open music or video' }).first().waitFor({ timeout: 5000 });
});

let toneUrl = null;
await step('W25-P1-5, W25-P2-1: Escape stops a load as Cancel does, and after Cancel the keyboard stays in the Player', async () => {
  await fsWrite('/Music/long.wav', [...wav(40)]);
  toneUrl = await recordUrl('Music', 'long.wav', 640000);
  await page.route(toneUrl, async route => {
    await new Promise(z => setTimeout(z, 4000));
    await route.continue().catch(() => {});
  });
  await openInExplorer('Music', 'long.wav', { keep: true });
  await playerWin().locator('.player-loading').waitFor({ timeout: 10000 });
  await page.keyboard.press('Escape');
  await playerWin().locator('.app-message', { hasText: 'long.wav was not opened: loading it was cancelled.' }).waitFor({ timeout: 3000 });
  await closeAll();
  await openInExplorer('Music', 'long.wav');
  const cancel = playerWin().getByRole('button', { name: 'Cancel' });
  await cancel.waitFor({ timeout: 10000 });
  await cancel.focus();
  await page.keyboard.press('Enter');
  await playerWin().locator('.app-message', { hasText: 'was not opened' }).waitFor({ timeout: 3000 });
  ok(await inPlayer(), 'after Cancel the keyboard left the Player: ' + (await page.evaluate(() => document.activeElement?.tagName)));
});

await step('W25-P2-7: when a read fails, the window behind the report says so, not "Loading"', async () => {
  ok(toneUrl, 'no store address from the step before');
  await page.route(toneUrl, route => route.fulfill({ status: 503, body: 'busy' }));
  await openInExplorer('Music', 'long.wav');
  await D().first().waitFor({ timeout: 15000 });
  const behind = await playerWin().locator('.viewer-body').innerText();
  ok(!/Loading/.test(behind) && !(await playerWin().locator('progress').count()), 'behind the report: ' + behind);
});

await step('W25-P1-6: at its smallest the Player keeps its play control within reach', async () => {
  await openInExplorer('Music', 'tone.wav');
  const win = playerWin();
  await win.locator('audio').waitFor({ timeout: 15000 });
  const corner = await win.locator('.win-edge.edge-se').boundingBox();
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
  await page.mouse.down();
  await page.mouse.move(10, 10, { steps: 8 });
  await page.mouse.up();
  const box = await win.boundingBox();
  ok(box.width >= 320 && box.height >= 300, `the window shrank to ${Math.round(box.width)} x ${Math.round(box.height)}`);
  const reach = await win.evaluate(w => {
    const stage = w.querySelector('.player-stage');
    stage.scrollTop = stage.scrollHeight;
    const a = w.querySelector('audio').getBoundingClientRect();
    const s = stage.getBoundingClientRect();
    return a.top >= s.top - 1 && a.bottom <= s.bottom + 1;
  });
  ok(reach, 'the play control is cut off');
});

// ---- Application manager and the Store (W22, W23) ----
// The store list (op=list) and the update check (op=check) are answered here by stand-ins, so the server never asks the
// internet; the install, rollback, download and delete answers are stand-ins too, so nothing on the server changes.

const amWin = () => page.locator('.win', { has: page.locator('.ast-nav') }).last();
const shelf = name => amWin().locator('.ast-kind', { hasText: name }).click();
const json = body => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
const later = ms => new Promise(z => setTimeout(z, ms));
const check = (over = {}) => ({ current: '0.3.0', owner: true, back: null, latest: { version: '0.4.0', date: '2026-12-20', notes: 'Better things.', bytes: 30 * 1024 * 1024 }, newer: true, error: null, missing: [], ...over });
const alpha = { id: 'alpha', title: 'Alpha Game', icon: 'app', kind: 'games', version: '1.0', size: [640, 480] };
/** Stands in for the store list and the update check (each after `ms` if given). */
async function standIns({ list = { owner: true, here: [], apps: [], error: null }, listMs = 0, checked = check(), checkMs = 0 } = {}) {
  await page.route('**/api/apps.php?op=list*', async r => { await later(listMs); await r.fulfill(typeof list === 'string' ? { status: 200, contentType: 'application/json', body: list } : json(list)).catch(() => {}); });
  await page.route('**/api/update.php?op=check*', async r => { await later(checkMs); await r.fulfill(typeof checked === 'string' ? { status: 200, contentType: 'application/json', body: checked } : json(checked)).catch(() => {}); });
}
async function openManager() {
  await openApp('application manager');
  await amWin().locator('.ast-nav').waitFor({ timeout: 15000 });
}
const panelText = () => amWin().locator('.ast-panel').innerText();
const versionRows = async () => ((await panelText()).match(/This TOMLIN OS is version/g) ?? []).length;

await step('W23-P1-1: the Updates shelf shows its rows once when the store list lands while the check is on its way, and after two quick presses', async () => {
  await standIns({ listMs: 1500, checkMs: 3000 });
  await openManager();
  await shelf('Updates');
  await page.waitForTimeout(5000);
  eq(await versionRows(), 1, 'times the version line shows');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await standIns({ checkMs: 800 });
  await shelf('Games');
  await shelf('Updates');
  await shelf('Updates');
  await page.waitForTimeout(2500);
  eq(await versionRows(), 1, 'times the version line shows after two presses');
});

await step('W23-P1-2: an update check that answers after the person moved to Games is not added to Games', async () => {
  await standIns({ checkMs: 2000 });
  await openManager();
  await page.waitForTimeout(500);
  await shelf('Updates');
  await page.waitForTimeout(200);
  await shelf('Games');
  await page.waitForTimeout(3000);
  ok(!/This TOMLIN OS is version|Install 0\.4\.0/.test(await panelText()), 'Games shows: ' + (await panelText()));
});

await step('W23-P1-3: drawing the Updates shelf again while an install runs keeps its note and Install off, and its refusal shows', async () => {
  await standIns();
  await page.route('**/api/update.php?op=install*', async r => { await later(2500); await r.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'The release could not be fetched. Nothing was changed.' }) }).catch(() => {}); });
  await openManager();
  await shelf('Updates');
  await amWin().getByRole('button', { name: 'Install 0.4.0' }).click();
  await D().last().locator('input[autocomplete=current-password]').fill(PASS);
  await D().last().getByRole('button', { name: 'Install', exact: true }).click();
  await page.waitForTimeout(300);
  await amWin().getByRole('button', { name: 'Search for more apps and updates' }).click();
  await page.waitForTimeout(600);
  ok(/Installing 0\.4\.0\.\.\. keep this window open\./.test(await panelText()), 'the install note was lost: ' + (await panelText()));
  ok(await amWin().getByRole('button', { name: 'Install 0.4.0' }).isDisabled(), 'Install can be pressed again while the first install runs');
  await amWin().locator('.ast-panel', { hasText: 'The release could not be fetched' }).waitFor({ timeout: 6000 });
  ok(await amWin().getByRole('button', { name: 'Install 0.4.0' }).isEnabled(), 'Install stays off after the refusal');
});

await step('W23-P1-7, W22-P2-5: an update check or store list answered with nothing in it says it could not be read', async () => {
  await standIns({ list: '', checked: '{}' });
  await openManager();
  await amWin().locator('.ast-panel', { hasText: "The server's answer could not be read" }).waitFor({ timeout: 8000 });
  await shelf('Updates');
  await page.waitForTimeout(800);
  const said = await panelText();
  ok(/The server's answer could not be read/.test(said) && !/Up to date|undefined/.test(said), 'Updates says: ' + said);
});

await step('W22-P1-4: after Install from the keyboard, the keyboard stays on the app\'s tile', async () => {
  await standIns({ list: { owner: false, here: [alpha], apps: [], error: null } });
  await openManager();
  const install = amWin().getByRole('button', { name: 'Install', exact: true });
  await install.waitFor({ timeout: 8000 });
  await install.focus();
  await page.keyboard.press('Enter');
  await amWin().getByRole('button', { name: 'Remove', exact: true }).waitFor({ timeout: 8000 });
  await page.waitForTimeout(300);
  const on = await page.evaluate(() => document.activeElement?.closest('[data-app]')?.getAttribute('data-app') ?? document.activeElement?.tagName);
  eq(on, 'alpha', 'where the keyboard is');
  await page.keyboard.press('Enter');
  await amWin().getByRole('button', { name: 'Install', exact: true }).waitFor({ timeout: 8000 });
});

await step('W22-P2-6: an App manager left open hears that the store changed in another tab', async () => {
  let here = [alpha];
  await page.route('**/api/apps.php?op=list*', r => r.fulfill(json({ owner: true, here, apps: [], error: null })));
  await page.route('**/api/update.php?op=check*', r => r.fulfill(json(check())));
  await openManager();
  await amWin().getByRole('button', { name: 'Delete from server' }).waitFor({ timeout: 8000 });
  here = [];
  await page.evaluate(() => { const c = new BroadcastChannel('tomlinos-store-apps'); c.postMessage('changed'); c.close(); });
  await page.waitForTimeout(1500);
  ok(!(await amWin().getByRole('button', { name: 'Delete from server' }).count()), 'it still offers Delete for an app no longer there');
});

await step('W23-P2-6: a preview app that is switched off shows greyed on its shelf, with the reason', async () => {
  await standIns();
  await openManager();
  await shelf('Office');
  const tile = amWin().locator('.ast-tile', { hasText: 'Tomlin' });
  await tile.waitFor({ timeout: 8000 });
  ok(/Switched off on purpose/.test(await tile.innerText()), 'the tile says: ' + (await tile.innerText()));
  eq(await tile.locator('.ast-app').getAttribute('aria-disabled'), 'true', 'its button is greyed');
});

await step('W23-P2-11: the shelves are one Tab stop, and the arrow keys move along them', async () => {
  await standIns();
  await openManager();
  const stops = await amWin().locator('.ast-kind').evaluateAll(bs => bs.filter(b => b.tabIndex >= 0).length);
  eq(stops, 1, 'shelf buttons that are Tab stops');
  await amWin().locator('.ast-kind[tabindex="0"]').focus();
  await page.keyboard.press('ArrowDown');
  eq(await page.evaluate(() => document.activeElement?.textContent), 'Office', 'after ArrowDown from Games');
});

await step('W23-P2-2, W23-P2-12, W23-P2-5: Install keeps a gap above the search button, a long version stays inside, and no date gives no stray separator', async () => {
  await standIns({ checked: check({ latest: { version: '9'.repeat(400) + '.0.0', date: '', notes: 'x'.repeat(5000), bytes: 30 * 1024 * 1024 } }) });
  await openManager();
  await shelf('Updates');
  const install = amWin().locator('.ast-act').first();
  await install.waitFor({ timeout: 8000 });
  const [i, again, panel] = await Promise.all([install.boundingBox(), amWin().locator('.ast-again').boundingBox(), amWin().locator('.ast-panel').boundingBox()]);
  ok(again.y - (i.y + i.height) >= 8, `gap above the search button: ${again.y - (i.y + i.height)} px`);
  ok(i.x + i.width <= panel.x + panel.width + 1, `Install ends at ${i.x + i.width}, past the panel at ${panel.x + panel.width}`);
  const notes = await amWin().locator('.ast-notes').boundingBox();
  ok(notes.x + notes.width <= panel.x + panel.width + 1, 'the notes run off as one line');
  eq((await amWin().locator('.ast-update .hint').first().innerText()).trim(), '30 MB', 'the date and size line');
});

const alphaListed = { ...alpha, version: '1.2', date: '2026-12-20', notes: 'Faster.', bytes: 2048 };

await step('W23-P2-1: the Updates shelf lists a store app with a newer version, and its search button asks again for both', async () => {
  let lists = 0;
  let checks = 0;
  await page.route('**/api/apps.php?op=list*', r => { lists++; return r.fulfill(json({ owner: true, here: [alpha], apps: [alphaListed], error: null })); });
  await page.route('**/api/update.php?op=check*', r => { checks++; return r.fulfill(json(check({ newer: false, latest: null }))); });
  await openManager();
  await shelf('Updates');
  const tile = amWin().locator('.ast-store-updates .ast-tile[data-app="alpha"]');
  await tile.waitFor({ timeout: 8000 });
  await tile.getByRole('button', { name: 'Update to 1.2' }).waitFor();
  await page.waitForTimeout(500);
  const [l, c] = [lists, checks];
  await amWin().getByRole('button', { name: 'Search for more apps and updates' }).click();
  await page.waitForTimeout(1200);
  eq([lists - l, checks - c], [1, 1], 'store lists and update checks asked by one press');
  eq(await amWin().locator('.ast-store-updates .ast-tile').count(), 1, 'store apps listed under Updates');
});

await step('W23-P2-10: a tab left open across an update says it runs the old version, with Reload, not "Up to date"', async () => {
  await standIns({ checked: check({ newer: false, latest: null }) });
  await openManager();
  await shelf('Updates');
  await amWin().locator('.ast-panel', { hasText: 'Up to date.' }).waitFor({ timeout: 8000 });
  eq(await amWin().locator('.ast-stale').count(), 0, 'a tab on the version served is told it is behind');
  // The server's files move ahead while this tab stays open.
  await page.route('**/version.json', r => r.fulfill(json({ version: '9.9.9' })));
  await amWin().getByRole('button', { name: 'Search for more apps and updates' }).click();
  const stale = amWin().locator('.ast-stale');
  await stale.waitFor({ timeout: 8000 });
  ok(/^This tab is still running TOMLIN OS \d+\.\d+\.\d+\. Reload to use 9\.9\.9\.$/.test(await stale.innerText()), 'it says: ' + (await stale.innerText()));
  ok(!/Up to date\./.test(await panelText()), 'it still says "Up to date": ' + (await panelText()));
  await amWin().getByRole('button', { name: 'Reload', exact: true }).waitFor();
});

await step('W22-P2-4: a download whose answer is lost says it may have been done, and the list is read again', async () => {
  let here = [];
  await page.route('**/api/apps.php?op=list*', r => r.fulfill(json({ owner: true, here, apps: [alphaListed], error: null })));
  await page.route('**/api/update.php?op=check*', r => r.fulfill(json(check())));
  // The server did it, but its answer never came back.
  await page.route('**/api/apps.php?op=download*', r => { here = [{ ...alpha, version: '1.2' }]; return r.abort('connectionreset'); });
  await openManager();
  await amWin().getByRole('button', { name: 'Download to this server' }).click();
  await D().last().locator('input[autocomplete=current-password]').fill(PASS);
  await D().last().getByRole('button', { name: 'Download', exact: true }).click();
  const report = D().filter({ hasText: 'its answer was lost on the way, so this may have been done all the same' });
  await report.waitFor({ timeout: 8000 });
  ok(!/Check the connection, then try again\.$/.test(await report.innerText()), 'the old words: ' + (await report.innerText()));
  await report.getByRole('button').last().click();
  await amWin().locator('.ast-tile[data-app="alpha"]').getByRole('button', { name: 'Install', exact: true }).waitFor({ timeout: 8000 });
});

// Last of the manager's steps: a Go back that worked reloads the desktop.
await step('W23-P2-4: a Go back that worked says the earlier version is back', async () => {
  await standIns({ checked: check({ back: '0.2.0', newer: false, latest: null }) });
  await page.route('**/api/update.php?op=rollback*', r => r.fulfill(json({ version: '0.2.0' })));
  await openManager();
  await shelf('Updates');
  await amWin().getByRole('button', { name: 'Go back to 0.2.0' }).click();
  await D().last().locator('input[autocomplete=current-password]').fill(PASS);
  await D().last().getByRole('button', { name: 'Go back', exact: true }).click();
  await amWin().locator('.ast-panel', { hasText: 'The earlier version, TOMLIN OS 0.2.0, is back.' }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(2500);
  await page.locator('#desktop .item').first().waitFor({ timeout: 30000 });
});

// ---- Reader (W26) ----

/** A zip of [name, text or bytes] files, each deflated. */
function makeZip(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of files) {
    const nameBuf = Buffer.from(name);
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const data = deflateRawSync(raw);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x800, 6); head.writeUInt16LE(8, 8);
    head.writeUInt16LE(0x6000, 10); head.writeUInt16LE(0x5a21, 12);
    head.writeUInt32LE(crc32(raw), 14); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(raw.length, 22); head.writeUInt16LE(nameBuf.length, 26);
    locals.push(head, nameBuf, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt16LE(0x6000, 12); c.writeUInt16LE(0x5a21, 14);
    c.writeUInt32LE(crc32(raw), 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(nameBuf.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
/** An EPUB book: its pages (name to body markup) in the order `spine` gives (by number), or as listed. */
function epub(title, pages, spine) {
  const names = Object.keys(pages);
  const container = '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title></metadata><manifest>${names.map((n, i) => `<item id="c${i}" href="${n}" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${(spine ?? names.map((_, i) => i)).map(i => `<itemref idref="c${i}"/>`).join('')}</spine></package>`;
  const xhtml = body => `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title></head><body>${body}</body></html>`;
  return makeZip([['mimetype', 'application/epub+zip'], ['META-INF/container.xml', container], ['OEBPS/content.opf', opf], ...names.map(n => [`OEBPS/${n}`, xhtml(pages[n])])]);
}
const readerWin = () => page.locator('.win', { has: page.locator('.reader-app-frame') }).last();
const RF = () => page.frameLocator('.reader-app-frame').last();
const readerWhere = async () => [await RF().locator('.r-chapter-title').textContent(), await RF().locator('.r-count').textContent()];

await step('W26-P0-1: minimising and restoring the Reader keeps the page: the count stays a number and Next turns one page', async () => {
  await openApp('reader');
  await RF().locator('.r-tile', { hasText: 'Sherlock' }).first().click({ timeout: 20000 });
  await RF().locator('.r-tile-book', { hasText: 'The Sign of the Four' }).first().click();
  await RF().locator('.r-count', { hasText: /Page/ }).waitFor({ timeout: 20000 });
  await RF().locator('.r-side-book .r-chapter').nth(2).click();
  await page.waitForTimeout(500);
  await RF().locator('.r-page-btn.is-next').click();
  await page.waitForTimeout(500);
  const before = await readerWhere();
  ok(/^Page 2 of \d+/.test(before[1]), 'not on page 2 before: ' + before[1]);
  await readerWin().getByRole('button', { name: 'Minimise' }).click();
  await page.waitForTimeout(600);
  await page.locator('.task.minimised').first().click();
  await page.waitForTimeout(1000);
  const after = await readerWhere();
  eq(after, before, 'where the Reader is after restoring');
  await RF().locator('.r-page-btn.is-next').click();
  await page.waitForTimeout(500);
  const next = await readerWhere();
  eq(next[0], before[0], 'the chapter after Next');
  ok(/^Page 3 of /.test(next[1]), 'after Next: ' + next[1]);
});

await step('W26-P1-2: a damaged places file is kept aside once, and said once, when a collection asks for every place at once', async () => {
  await fsWrite('/System/reader-places.json', '{"lib-the-sign-of-the-four":{"chapter":2,"ratio":0.1},"lib-a-study-in-scarlet":{"chapter":1,"ra');
  await openApp('reader');
  await RF().locator('.r-tile', { hasText: 'Sherlock' }).first().click({ timeout: 20000 });
  await RF().locator('.r-tile-book').first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(3000);
  const told = await page.locator('.toast', { hasText: 'The list of reading places was damaged' }).count();
  const kept = await page.evaluate(async () => {
    const { FileSystem } = await import('/app/fs/fs.js');
    const { ServerStore } = await import('/app/store/server-store.js');
    const fs = new FileSystem(new ServerStore('api/store.php'));
    return (await fs.list('/System', true)).filter(e => e.name.startsWith('reader-places.damaged')).length;
  });
  eq([told, kept], [1, 1], 'messages and copies kept aside');
});

await step('W26-P0-2: a 2 KB EPUB whose page nests 60,000 tags deep is refused in plain words, without the desktop standing still', async () => {
  await fsWrite('/Documents/Deep Nest.epub', [...epub('Deep Nest', { 'd.xhtml': '<div>'.repeat(60000) + 'Deep words' + '</div>'.repeat(60000) + '<p>After the nest.</p>' })]);
  await watchStalls();
  await openInExplorer('Documents', 'Deep Nest.epub');
  const said = RF().getByText(/tags inside tags more than 1,000 deep/).first();
  await said.waitFor({ timeout: 30000 });
  const stall = await longestStall();
  ok(stall < 1500, `the page stood still for ${stall} ms`);
});

await step('W26-P0-3: an EPUB naming one big empty page 300 times opens at once, and its words show', async () => {
  const empty = '<i></i>'.repeat(1_000_000);
  await fsWrite('/Documents/Empty Pages.epub', [...epub('Empty Pages', { 'e.xhtml': empty, 'w.xhtml': '<p>The only words.</p>' }, [...Array(300).fill(0), 1])]);
  await watchStalls();
  const t0 = Date.now();
  await openInExplorer('Documents', 'Empty Pages.epub');
  await RF().getByText('The only words.').first().waitFor({ timeout: 30000 });
  const took = Date.now() - t0;
  const stall = await longestStall();
  ok(took < 15000, `it took ${took} ms to open`);
  ok(stall < 4000, `the page stood still for ${stall} ms`);
});

await step('W26-P0-3: closing the Reader while a book of many big pages is read stops the reading', async () => {
  const big = n => `<i>${n}</i>`.repeat(1_000_000);
  await fsWrite('/Documents/Many Big Pages.epub', [...epub('Many Big Pages', Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`p${i}.xhtml`, big(i)])))]);
  await openInExplorer('Documents', 'Many Big Pages.epub');
  await readerWin().waitFor();
  await page.waitForTimeout(1500);
  await readerWin().locator('.win-close').click();
  await page.waitForTimeout(500);
  await watchStalls();
  await page.waitForTimeout(6000);
  const stall = await longestStall();
  ok(stall < 500, `6 s after the Reader closed the page still stood still for ${stall} ms`);
});

// ---- Write (the W26-P0-2 sibling) ----

await step('W26-P0-2 sibling: pasting HTML nested 60,000 deep into Write pastes its words without the desktop standing still', async () => {
  await openApp('write');
  const editor = page.locator('.win', { has: page.locator('.ProseMirror') }).last().locator('.ProseMirror');
  await editor.waitFor({ timeout: 20000 });
  await editor.click();
  await watchStalls();
  await editor.evaluate(el => {
    const data = new DataTransfer();
    data.setData('text/html', '<div>'.repeat(60000) + 'Deep pasted words' + '</div>'.repeat(60000));
    data.setData('text/plain', 'Deep pasted words');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await editor.getByText('Deep pasted words').waitFor({ timeout: 30000 });
  const stall = await longestStall();
  ok(stall < 1500, `the page stood still for ${stall} ms`);
});

// ---- (new steps go above this line) ----

await closeAll();
await browser.close();
if (problems.length) console.log('page errors:\n  ' + problems.join('\n  '));
if (blocked.length) console.log('refused requests: ' + [...new Set(blocked)].join(', '));
console.log(`\n${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log('  - ' + f);
process.exit(failures.length || blocked.length ? 1 : 0);
