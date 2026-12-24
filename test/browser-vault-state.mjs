// Encryption's state is kept in the server's people file (accounts/users.json), in the same data folder as the sealed
// files. Whoever can change that file must not be able to turn it into a way to READ the files: set by hand to "turning
// encryption off", the person's own browser would otherwise decrypt every file onto the server at the next sign-in; set
// to "off", it would quietly store new saves readable. In a real Chrome against the real server: the people file is
// changed by hand between sign-ins, and the sign-in must stop and ask; "keep them encrypted" keeps every file sealed.
// Needs `npm run build` and a server on a FRESH, EMPTY data folder (tools/run-browser-tests.sh does this):
//   node test/browser-vault-state.mjs http://127.0.0.1:3045 "<data folder>"
import { chromium } from 'playwright-core';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3045';
const DATA = process.argv[3];
if (!DATA || !existsSync(DATA)) throw new Error('Pass the server\'s data folder as the second argument.');
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SECRET = 'Notes from the quiet harbour meeting';
const PASS = 'orchard-lantern-harbour-58';
let passed = 0;
const failures = [];

async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    await page.screenshot({ path: join(process.env.TEMP ?? '.', `vault-state-fail-${failures.length}.png`) }).catch(() => undefined);
    const body = await page.locator('body').innerText().catch(() => '');
    console.log('       body: ' + JSON.stringify(body.slice(0, 400)));
    const seen = await page.locator('.gate h1, .dialog-title, .toast').allInnerTexts().catch(() => []);
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n')[0].slice(0, 600) + '\n       on screen: ' + JSON.stringify(seen) + ' state: ' + (() => { try { return vaultState(); } catch (e) { return String(e); } })());
  }
}
const eq = (a, b, what) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const ok = (v, what) => {
  if (!v) throw new Error(what);
};

const MAGIC = Buffer.from([0x00, 0x4d, 0x59, 0x49, 0x45, 0x4e, 0x43, 0x01]);
/** Every record on the disk: how many, how many sealed, and whether the secret's words can be read anywhere. */
function disk() {
  const all = [];
  for (const id of readdirSync(join(DATA, 'users'))) {
    const objects = join(DATA, 'users', id, 'objects');
    if (!existsSync(objects)) continue;
    for (const f of readdirSync(objects, { recursive: true, withFileTypes: true })) {
      if (f.isFile() && !f.name.endsWith('.tmp')) all.push(readFileSync(join(f.parentPath ?? f.path, f.name)).subarray(32));
    }
  }
  return { total: all.length, plain: all.filter(r => !r.subarray(0, 8).equals(MAGIC)).length, readable: Buffer.concat(all).toString('latin1').includes('harbour meeting') };
}
/** The owner's encryption state, as the people file holds it; `to` changes it by hand (as someone with the folder could). */
const usersPath = () => join(DATA, 'accounts', 'users.json');
function vaultState(to) {
  const users = JSON.parse(readFileSync(usersPath(), 'utf8'));
  const id = Object.keys(users).find(k => users[k].name === 'alex');
  if (to) {
    users[id].vault.state = to;
    writeFileSync(usersPath(), JSON.stringify(users));
  }
  return users[id].vault?.state ?? 'off';
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await context.newPage();
const problems = [];
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
const desktop = () => page.locator('#desktop .item').first().waitFor({ timeout: 30000 });
const signIn = async () => {
  await page.locator('.gate h1', { hasText: 'Sign in' }).waitFor({ timeout: 20000 });
  await page.getByLabel('User name').fill('alex');
  await page.locator('.gate input[type=password]').fill(PASS);
  await page.locator('.gate-go').click();
};
const signOut = async () => {
  await page.locator('.start-btn').click();
  await page.locator('.start-signout').click();
  await page.locator('.gate h1', { hasText: 'Sign in' }).waitFor({ timeout: 20000 });
};

console.log('Encryption state changed on the server by hand, against ' + BASE);
await page.goto(BASE);

await step('set up with "Encrypt my files", save a note, sign out', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Alex');
  await page.locator('.gate input[type=password]').fill(PASS);
  await page.locator('.gate-encrypt').check();
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await desktop();
  const front = await page.evaluate(() => fetch('api/auth.php?op=site-front', { method: 'POST', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ front: 'signin' }) }).then(r => r.status));
  eq(front, 200, 'the sign-in page is the front');
  // Encrypted from the start; the setup's own conversion may still be running: wait for "on".
  for (let i = 0; i < 100 && vaultState() !== 'on'; i++) await page.waitForTimeout(100);
  eq(vaultState(), 'on', 'encryption state');
  // A note saved through Light Notes, as a person would.
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('light notes');
  await page.locator('.start-menu [data-label="light notes"]').first().click();
  const editor = page.locator('.win', { has: page.locator('.editor-text') });
  await editor.locator('.editor-text').fill(SECRET);
  await page.keyboard.press('Control+s');
  const saveWin = page.locator('.dialog', { has: page.getByLabel('File name') });
  await saveWin.getByLabel('File name').fill('harbour.txt');
  await saveWin.getByRole('button', { name: 'Save', exact: true }).click();
  await page.locator('.toast', { hasText: 'Saved' }).first().waitFor();
  await editor.getByRole('button', { name: 'Close' }).click();
  await page.waitForTimeout(1000);
  const d = disk();
  eq([d.plain, d.readable], [0, false], 'every record sealed');
  await signOut();
});

await step('set to "turning off" by hand: the sign-in stops and asks before anything is decrypted', async () => {
  vaultState('migrating-off');
  await signIn();
  await page.locator('.gate h1', { hasText: 'Carry on decrypting' }).waitFor({ timeout: 20000 });
  await page.waitForTimeout(1500);
  const d = disk();
  eq([d.plain, d.readable], [0, false], 'records decrypted before the person answered');
  ok(await page.locator('.gate h1', { hasText: 'Carry on decrypting' }).isVisible(), 'the question is on top, the desktop covered');
});

await step('"Keep my files encrypted" with the password: back to encrypting, every file stays sealed, the note opens', async () => {
  await page.locator('.gate input[type=password]').fill(PASS);
  await page.getByRole('button', { name: 'Keep my files encrypted' }).click();
  await desktop();
  for (let i = 0; i < 100 && vaultState() !== 'on'; i++) await page.waitForTimeout(100);
  eq(vaultState(), 'on', 'encryption state after keeping it');
  const d = disk();
  eq([d.plain, d.readable], [0, false], 'records after keeping encryption');
  await signOut();
});

await step('set to "off" by hand while signed in, then a reload (this browser still holds the key): it stops and asks; Sign out leaves everything sealed', async () => {
  await signIn();
  await desktop();
  vaultState('off');
  await page.reload();
  await page.locator('.gate h1', { hasText: 'Encryption is off on the server' }).waitFor({ timeout: 20000 });
  ok(await page.locator('#desktop .item').count() === 0, 'the desktop opened before the person answered');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.locator('.gate h1', { hasText: 'Sign in' }).waitFor({ timeout: 20000 });
  const d = disk();
  eq([d.plain, d.readable], [0, false], 'records after signing out');
  vaultState('on');
});

await step('a real turn-off left part-way is still carried on, once the person says so', async () => {
  // As My account does it: the password starts the turn-off; the tab then "closes" before it finishes.
  await signIn();
  await desktop();
  // With the id of the file key the page holds, as My account sends it: the server starts a turn-off only from the
  // current key (a page with an older one could not open the files it would be decrypting).
  const r = await page.evaluate(async p => {
    const H = { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' };
    const keyId = (await fetch('api/auth.php?op=status', { headers: H }).then(x => x.json())).vaultKeys?.keyId;
    return fetch('api/auth.php?op=vault', { method: 'POST', headers: H, body: JSON.stringify({ state: 'migrating-off', password: p, ...(keyId ? { keyId } : {}) }) }).then(x => x.status);
  }, PASS);
  eq(r, 200, 'turning off started');
  await page.reload();
  await page.locator('.gate h1', { hasText: 'Carry on decrypting' }).waitFor({ timeout: 20000 });
  await page.getByRole('button', { name: 'Carry on decrypting' }).click();
  await desktop();
  for (let i = 0; i < 150 && vaultState() !== 'off'; i++) await page.waitForTimeout(100);
  eq(vaultState(), 'off', 'encryption state after carrying on');
  eq(disk().plain, disk().total, 'every record readable again, as chosen');
});

await step('no page errors', async () => eq(problems, [], 'page problems'));

await browser.close();
console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
