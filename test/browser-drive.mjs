// USB and hard disk in a real Chrome: Settings › AI's "Save model to a drive..." and "Load model from a drive...", and
// Files' "Copy to a drive..." and "Copy from a drive...", against a stand-in folder: an in-page fake of the File System
// Access API (showDirectoryPicker and its directory and file handles, kept in memory; a write is kept only on close(),
// as Chrome does). A small made-up model (the stand-in pins' files) is put in WebLLM's caches, saved to the stand-in
// drive with its checksum list, loaded back, refused when a file on the drive is damaged, stopped part-way both ways,
// and copied onto the server by the owner. No real model is fetched or run; nothing outside this computer is reached.
// Needs the dev server on a FRESH data folder and models folder, with the stand-in pins (tools/run-browser-tests.sh):
//   SUITES=drive bash tools/run-browser-tests.sh <scratch>
//   node test/browser-drive.mjs <base> <models dir> [screenshot folder]
import { chromium } from 'playwright-core';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SHARD_BYTES } from './fake-huggingface.mjs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3147';
const MODELS = process.argv[3];
const SHOTS = process.argv[4] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'orchard-lantern-harbour-58';
const ORIGIN = new URL(BASE).origin;
const Q08 = 'Qwen3.5-0.8B-q4f32_1-MLC';
const LIB = 'Qwen3.5-0.8B-q4f32_1_cs1k-webgpu.wasm';
if (!MODELS || !existsSync(MODELS)) {
  console.log('Drive suite cannot start: give the server\'s models folder (its DESKTOP_MODELS_DIR) as the second argument\n  node test/browser-drive.mjs <base> <models dir> [screenshot folder]');
  process.exit(2);
}
// The stand-in pins' files (test/fake-huggingface.mjs writeStandInPins): what the pins say, byte for byte.
const config = Buffer.from('{"model_type": "qwen3", "stand_in": true}');
const shard = Buffer.alloc(SHARD_BYTES, 3);
const wasm = Buffer.from('\0asm stand-in program');
const sha = b => createHash('sha256').update(b).digest('hex');

let passed = 0;
const failures = [];
async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    await shot('fail-' + failures.length).catch(() => {});
    console.log('  FAIL ' + name + '\n       ' + String(error.message).slice(0, 900));
  }
  for (let i = 0; i < 4 && (await page.locator('.dialog').count()); i++) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
  }
}
const ok = (v, what) => {
  if (!v) throw new Error(what);
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const outside = [];
const hfAsked = [];
await context.route('**/*', route => {
  const url = route.request().url();
  if (url.startsWith(ORIGIN) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
  // The one file the page fetches itself (this browser does not hold it): answered here, never sent.
  if (url.startsWith('https://huggingface.co/') && url.endsWith('/params_shard_0.bin')) {
    hfAsked.push(url);
    return route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/octet-stream' }, body: shard });
  }
  outside.push(url);
  return route.abort();
});

// ---- The stand-in folder: the File System Access API in memory ----
await context.addInitScript(() => {
  const notFound = () => new DOMException('A requested file or directory could not be found.', 'NotFoundError');
  const drive = { picks: 0, cancel: false, pick: null, hold: null, holdWrite: null };
  class FileHandle {
    constructor(dir, name) {
      this.kind = 'file';
      this.name = name;
      this.dir = dir;
    }
    async getFile() {
      if (drive.hold && drive.hold.name === this.name) await drive.hold.promise;
      const blob = this.dir.files.get(this.name);
      if (!blob) throw notFound();
      return new File([blob], this.name);
    }
    async createWritable() {
      if (drive.holdWrite && drive.holdWrite.name === this.name) await drive.holdWrite.promise;
      const parts = [];
      let open = true;
      const dir = this.dir;
      const name = this.name;
      return {
        async write(data) {
          if (!open) throw new TypeError('closed');
          parts.push(data instanceof Uint8Array ? data.slice() : data);
        },
        async close() {
          open = false;
          dir.files.set(name, new Blob(parts));
        },
        async abort() {
          open = false;
          parts.length = 0;
        },
      };
    }
  }
  class DirHandle {
    constructor(name) {
      this.kind = 'directory';
      this.name = name;
      this.files = new Map();
      this.dirs = new Map();
    }
    async getFileHandle(name, o = {}) {
      if (this.dirs.has(name)) throw new DOMException('It is a folder.', 'TypeMismatchError');
      if (!this.files.has(name)) {
        if (!o.create) throw notFound();
        this.files.set(name, new Blob([]));
      }
      return new FileHandle(this, name);
    }
    async getDirectoryHandle(name, o = {}) {
      if (this.files.has(name)) throw new DOMException('It is a file.', 'TypeMismatchError');
      if (!this.dirs.has(name)) {
        if (!o.create) throw notFound();
        this.dirs.set(name, new DirHandle(name));
      }
      return this.dirs.get(name);
    }
    async removeEntry(name) {
      if (!this.files.delete(name) && !this.dirs.delete(name)) throw notFound();
    }
    async *values() {
      for (const n of this.files.keys()) yield new FileHandle(this, n);
      for (const d of this.dirs.values()) yield d;
    }
  }
  drive.root = new DirHandle('USB STICK');
  drive.Dir = DirHandle;
  /** Holds getFile (or createWritable) of one name until release() is called. */
  drive.holdOn = (name, write = false) => {
    let release;
    const promise = new Promise(r => (release = r));
    drive[write ? 'holdWrite' : 'hold'] = { name, promise };
    drive.release = () => {
      drive.hold = null;
      drive.holdWrite = null;
      release();
    };
  };
  window.__drive = drive;
  window.showDirectoryPicker = async () => {
    drive.picks++;
    if (drive.cancel) throw new DOMException('The user aborted a request.', 'AbortError');
    return drive.pick ?? drive.root;
  };
});

const page = await context.newPage();
page.setDefaultTimeout(10000);
const problems = [];
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
const shot = async name => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
const settle = ms => page.waitForTimeout(ms);
const openApp = async label => {
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill(label);
  await page.locator(`.start-menu [data-label="${label}"]`).first().click();
};
const api = (op, body) => page.evaluate(async ([op, body]) => {
  const r = await fetch('/api/models.php?op=' + op, body ? { method: 'POST', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { headers: { 'X-Desktop-Store': '1' } });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [op, body]);
const settingsWin = () => page.locator('.win', { has: page.locator('.set-ai') });
const ai = () => settingsWin().locator('.set-ai');
const driveSaid = () => ai().locator('.ai-drive p.hint[role=status]');
const until = async (re, timeout = 30000) => {
  try {
    await driveSaid().filter({ hasText: re }).waitFor({ timeout });
  } catch {
    throw new Error(`waited ${timeout / 1000} s for ${re}; the drive's status line says: ${JSON.stringify(await driveSaid().textContent())}`);
  }
};
/** The drive's files under a folder path, as name -> SHA-256 (or the text of the checksum list). */
const driveFiles = (path = []) => page.evaluate(async path => {
  let d = window.__drive.root;
  for (const p of path) d = d.dirs.get(p);
  if (!d) return null;
  const out = {};
  for (const [n, b] of d.files) {
    const buf = await b.arrayBuffer();
    out[n] = n.endsWith('.json') && n.startsWith('tomlinos') ? new TextDecoder().decode(buf) : [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map(x => x.toString(16).padStart(2, '0')).join('');
  }
  return out;
}, path);
/** WebLLM's caches: every address kept, with the SHA-256 of what is kept there. */
const cached = () => page.evaluate(async () => {
  const out = {};
  for (const name of ['webllm/model', 'webllm/config', 'webllm/wasm']) {
    const c = await caches.open(name);
    for (const req of await c.keys()) {
      const buf = await (await c.match(req)).arrayBuffer();
      out[`${name} ${req.url}`] = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map(x => x.toString(16).padStart(2, '0')).join('');
    }
  }
  return out;
});
const clearCaches = () => page.evaluate(async () => {
  for (const name of ['webllm/model', 'webllm/config', 'webllm/wasm']) await caches.delete(name);
});

console.log('Drive suite, against ' + BASE);
await page.goto(BASE);

let from = null;
await step('set up the owner; the stand-in model is put in this browser\'s WebLLM caches (all but its shard)', async () => {
  await page.locator('.gate h1').first().waitFor({ timeout: 30000 });
  await page.getByLabel('Your name').fill('Sample Owner');
  const user = page.getByLabel('User name (for signing in)');
  if (await user.count()) await user.fill('tester');
  await page.locator('.gate input[type=password]').last().fill(PASS);
  const encrypt = page.locator('.gate-encrypt');
  if (await encrypt.count()) await encrypt.uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  const l = (await api('list')).body;
  const q = l.models.find(m => m.id === Q08);
  ok(l.owner && q && !q.saved && q.libSha256 === sha(wasm), 'needs empty folders and the stand-in pins: ' + JSON.stringify(q).slice(0, 300));
  from = q.from;
  const files = (await api('files&id=' + Q08)).body.files;
  ok(files.length === 3 && files.map(f => f.path).join() === `mlc-chat-config.json,params_shard_0.bin,${LIB}`, 'op=files gives the pinned list: ' + JSON.stringify(files));
  await page.evaluate(async ([from, config, wasm]) => {
    await (await caches.open('webllm/config')).put(from.model + 'mlc-chat-config.json', new Response(new TextEncoder().encode(config)));
    await (await caches.open('webllm/wasm')).put(from.lib, new Response(new TextEncoder().encode(wasm)));
  }, [from, config.toString(), wasm.toString()]);
});

const expectOnDrive = {
  'mlc-chat-config.json': sha(config),
  'params_shard_0.bin': sha(shard),
  [LIB]: sha(wasm),
};

await step('Save model to a drive...: the folder picker, a progress bar, then the files and the checksum list on the drive', async () => {
  await openApp('settings');
  const pick = ai().getByLabel('Built-in model');
  await pick.locator('option').first().waitFor({ state: 'attached', timeout: 15000 });
  await pick.selectOption(Q08);
  await ai().getByRole('button', { name: 'Save model to a drive...' }).click();
  await until(/is saved on the drive, in the folder Qwen3\.5-0\.8B-q4f32_1-MLC, with its checksum list/);
  const files = await driveFiles([Q08]);
  const list = JSON.parse(files['tomlinos-model.json']);
  delete files['tomlinos-model.json'];
  ok(JSON.stringify(files) === JSON.stringify(expectOnDrive), 'the files on the drive: ' + JSON.stringify(files));
  ok(list.tomlinosModel === 1 && list.id === Q08 && list.lib === LIB && list.files.length === 3 && list.files.every(f => expectOnDrive[f.name] === f.sha256 && /^(model|lib)$/.test(f.kind)), 'the checksum list: ' + JSON.stringify(list));
  ok(list.files.find(f => f.name === 'params_shard_0.bin').size === SHARD_BYTES, 'sizes in the list');
  ok(hfAsked.length === 1 && hfAsked[0] === from.model + 'params_shard_0.bin', 'only the shard this browser did not hold was fetched, from where WebLLM would: ' + hfAsked.join(', '));
  await shot('saved-to-drive');
});

await step('saving again asks before replacing anything on the drive; "Keep them" changes nothing', async () => {
  await page.evaluate(() => window.__drive.root.dirs.get('Qwen3.5-0.8B-q4f32_1-MLC').files.set('params_shard_0.bin', new Blob(['not this'])));
  await ai().getByRole('button', { name: 'Save model to a drive...' }).click();
  const dialog = page.locator('.dialog', { hasText: 'Replace the files on the drive?' });
  await dialog.waitFor();
  ok(/already has 4 files of this name/.test(await dialog.textContent()), await dialog.textContent());
  await dialog.getByRole('button', { name: 'Keep them' }).click();
  await until(/Nothing was changed on the drive/);
  const files = await driveFiles([Q08]);
  ok(files['params_shard_0.bin'] === sha(Buffer.from('not this')), 'the file on the drive was not replaced');
  // Replace puts it right.
  await ai().getByRole('button', { name: 'Save model to a drive...' }).click();
  await page.locator('.dialog', { hasText: 'Replace the files on the drive?' }).getByRole('button', { name: 'Replace' }).click();
  await until(/is saved on the drive/);
  ok((await driveFiles([Q08]))['params_shard_0.bin'] === sha(shard), 'replaced when the person said so');
});

await step('Load model from a drive...: every checksum checked, then the files are where WebLLM looks (its caches, its addresses)', async () => {
  await clearCaches();
  const asked = hfAsked.length;
  await ai().getByRole('button', { name: 'Load model from a drive...' }).click();
  await until(/is loaded from the drive: every file matched its checksum/);
  const c = await cached();
  const want = {
    [`webllm/config ${from.model}mlc-chat-config.json`]: sha(config),
    [`webllm/model ${from.model}params_shard_0.bin`]: sha(shard),
    [`webllm/wasm ${from.lib}`]: sha(wasm),
  };
  ok(JSON.stringify(Object.fromEntries(Object.entries(c).sort())) === JSON.stringify(Object.fromEntries(Object.entries(want).sort())), 'caches: ' + JSON.stringify(c));
  ok(hfAsked.length === asked, 'nothing fetched while loading');
});

await step('a damaged file on the drive is refused by its checksum, and nothing is put in this browser', async () => {
  await clearCaches();
  await page.evaluate(async () => {
    const d = window.__drive.root.dirs.get('Qwen3.5-0.8B-q4f32_1-MLC');
    const bytes = new Uint8Array(await d.files.get('params_shard_0.bin').arrayBuffer());
    bytes[12345] ^= 1;
    window.__drive.good = d.files.get('params_shard_0.bin');
    d.files.set('params_shard_0.bin', new Blob([bytes]));
  });
  await ai().getByRole('button', { name: 'Load model from a drive...' }).click();
  await until(/^Not loaded from the drive: “params_shard_0\.bin” on the drive does not match its checksum/);
  ok(Object.keys(await cached()).length === 0, 'nothing put in: ' + JSON.stringify(await cached()));
  // A checksum list edited to match the damaged file: the pins still refuse it.
  await page.evaluate(async () => {
    const d = window.__drive.root.dirs.get('Qwen3.5-0.8B-q4f32_1-MLC');
    const buf = await d.files.get('params_shard_0.bin').arrayBuffer();
    const hex = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map(x => x.toString(16).padStart(2, '0')).join('');
    const list = JSON.parse(await d.files.get('tomlinos-model.json').text());
    list.files.find(f => f.name === 'params_shard_0.bin').sha256 = hex;
    window.__drive.goodList = d.files.get('tomlinos-model.json');
    d.files.set('tomlinos-model.json', new Blob([JSON.stringify(list)]));
  });
  await ai().getByRole('button', { name: 'Load model from a drive...' }).click();
  await until(/^Not loaded from the drive: .*is not the version of Qwen 3\.5 0\.8B this TOMLIN OS is pinned to/);
  // A path in a name: refused before any file is read.
  await page.evaluate(async () => {
    const d = window.__drive.root.dirs.get('Qwen3.5-0.8B-q4f32_1-MLC');
    const list = JSON.parse(await window.__drive.goodList.text());
    list.files[0].name = '../../mlc-chat-config.json';
    d.files.set('tomlinos-model.json', new Blob([JSON.stringify(list)]));
  });
  await ai().getByRole('button', { name: 'Load model from a drive...' }).click();
  await until(/^Not loaded from the drive: .*cannot be loaded: its name is not a plain file name/);
  ok(Object.keys(await cached()).length === 0, 'still nothing put in');
  await page.evaluate(() => {
    const d = window.__drive.root.dirs.get('Qwen3.5-0.8B-q4f32_1-MLC');
    d.files.set('params_shard_0.bin', window.__drive.good);
    d.files.set('tomlinos-model.json', window.__drive.goodList);
  });
});

await step('Stop while loading: nothing is put in this browser; Stop while saving: no checksum list is left on the drive', async () => {
  await clearCaches();
  await page.evaluate(() => window.__drive.holdOn('params_shard_0.bin'));
  await ai().getByRole('button', { name: 'Load model from a drive...' }).click();
  await ai().getByRole('button', { name: 'Stop', exact: true }).waitFor();
  ok(await ai().locator('.ai-drive progress').isVisible(), 'the progress bar shows');
  ok(await ai().getByRole('button', { name: 'Load model from a drive...' }).isHidden(), 'no second start while one runs');
  await ai().getByRole('button', { name: 'Stop', exact: true }).click();
  await page.evaluate(() => window.__drive.release());
  await until(/^Stopped\. Nothing was put in this browser/);
  ok(Object.keys(await cached()).length === 0, 'nothing put in: ' + JSON.stringify(await cached()));
  // Saving, stopped while the shard is being written (this browser holds the whole model now: load it first).
  await ai().getByRole('button', { name: 'Load model from a drive...' }).click();
  await until(/is loaded from the drive/);
  await page.evaluate(() => {
    window.__drive.root.dirs.delete('Qwen3.5-0.8B-q4f32_1-MLC');
    window.__drive.holdOn('params_shard_0.bin', true);
  });
  await ai().getByRole('button', { name: 'Save model to a drive...' }).click();
  await ai().getByRole('button', { name: 'Stop', exact: true }).click();
  await page.evaluate(() => window.__drive.release());
  await until(/^Stopped\. The drive has no checksum list for this copy/);
  const left = await driveFiles([Q08]);
  ok(!('tomlinos-model.json' in left) && !('params_shard_0.bin' in left), 'no checksum list, no half shard: ' + Object.keys(left).join(', '));
  await ai().getByRole('button', { name: 'Load model from a drive...' }).click();
  await until(/^Not loaded from the drive: .*tomlinos-model\.json/i);
  await ai().getByRole('button', { name: 'Save model to a drive...' }).click();
  const replace = page.locator('.dialog', { hasText: 'Replace the files on the drive?' });
  if (await replace.count() || await replace.waitFor({ timeout: 2000 }).then(() => true, () => false)) await replace.getByRole('button', { name: 'Replace' }).click();
  await until(/is saved on the drive/);
});

await step('the owner: Load also copies it onto this TOMLIN OS (password first; each file checked by the server against its pin)', async () => {
  await clearCaches();
  const asked = hfAsked.length;
  await ai().getByText('When loading, also copy it onto this TOMLIN OS').click();
  await ai().getByRole('button', { name: 'Load model from a drive...' }).click();
  const dialog = page.locator('.dialog', { hasText: 'Copy the model onto this TOMLIN OS too?' });
  await dialog.getByLabel('Your password').fill(PASS);
  await dialog.getByRole('button', { name: 'Copy', exact: true }).click();
  await until(/is loaded from the drive and copied onto this TOMLIN OS: browsers now get it from here/, 60000);
  const q = (await api('list')).body.models.find(m => m.id === Q08);
  ok(q.saved && q.bytes === config.length + SHARD_BYTES, 'listed as saved on the server: ' + JSON.stringify(q).slice(0, 200));
  ok(readFileSync(join(MODELS, Q08, 'resolve', 'main', 'params_shard_0.bin')).equals(shard), 'the shard on the server');
  ok(readFileSync(join(MODELS, 'libs', LIB)).equals(wasm), 'the program in libs/');
  ok(!existsSync(join(MODELS, Q08, 'resolve', 'main', 'params_shard_0.bin.part')), 'no part file');
  const c = await cached();
  ok(c[`webllm/model ${ORIGIN}/models/${Q08}/resolve/main/params_shard_0.bin`] === sha(shard) && c[`webllm/wasm ${ORIGIN}/models/libs/${LIB}`] === sha(wasm) && !Object.keys(c).some(k => k.includes('huggingface')),
    'this browser\'s copy moved to this site\'s addresses: ' + JSON.stringify(Object.keys(c)));
  ok(hfAsked.length === asked, 'the server copy fetched nothing from outside');
  await ai().getByText('When loading, also copy it onto this TOMLIN OS').click();
});

await step('the server refuses a piece from anyone but the owner\'s page, out of order, or for a file not in the plan', async () => {
  const r = await page.evaluate(async id => {
    const send = async (q, body = 'x') => {
      const res = await fetch('/api/models.php?' + new URLSearchParams({ op: 'driveput', id, ...q }), { method: 'POST', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/octet-stream' }, body });
      return [res.status, (await res.json().catch(() => ({}))).error ?? ''];
    };
    return {
      noPlan: await send({ kind: 'model', path: 'params_shard_0.bin', at: '0' }),
      badId: await send({ id: '../../etc', kind: 'model', path: 'x', at: '0' }),
      badAt: await send({ kind: 'model', path: 'params_shard_0.bin', at: '-1' }),
      noHeader: (await fetch('/api/models.php?op=driveput&id=' + id + '&kind=model&path=params_shard_0.bin&at=0', { method: 'POST', body: 'x' })).status,
    };
  }, Q08);
  ok(r.noPlan[0] === 409 && /no copy of this model under way/.test(r.noPlan[1]), JSON.stringify(r.noPlan));
  ok(r.badId[0] === 400 && r.badAt[0] === 400 && r.noHeader === 400, JSON.stringify(r));
});

await step('Firefox or Safari (no folder picker): a plain message and a download instead', async () => {
  await page.evaluate(() => {
    window.__picker = window.showDirectoryPicker;
    delete window.showDirectoryPicker;
  });
  await ai().getByRole('button', { name: 'Save model to a drive...' }).click();
  const d = page.locator('.dialog', { hasText: 'Save model to a drive' });
  await d.waitFor();
  ok(/only Chrome and Edge on a computer can/.test(await d.textContent()) && /downloaded instead/.test(await d.textContent()), await d.textContent());
  ok(await d.getByRole('button', { name: 'Download' }).count() === 1, 'a Download button');
  await d.getByRole('button', { name: 'Cancel' }).click();
  await ai().getByRole('button', { name: 'Load model from a drive...' }).click();
  const l = page.locator('.dialog', { hasText: 'Load model from a drive' });
  ok(/Pick the model's folder on the drive in the next window instead/.test(await l.textContent()), await l.textContent());
  await l.getByRole('button', { name: 'Cancel' }).click();
  await page.evaluate(() => (window.showDirectoryPicker = window.__picker));
});

// ---- Files: Copy to a drive... / Copy from a drive... ----
const ew = () => page.locator('.win', { has: page.locator('.explorer') }).first();
const item = name => ew().locator('.item', { has: page.locator('.item-name', { hasText: new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$') }) }).first();
const fileMenu = async label => {
  await ew().locator('.menubar, [role=menubar]').first().getByText('File', { exact: true }).click();
  await page.locator('.menu-item').filter({ hasText: label }).first().click();
};

await step('Files › Copy to a drive...: the chosen file goes into the picked folder; one already there is replaced only when asked', async () => {
  await settingsWin().locator('.win-close').first().click();
  await page.keyboard.press('Control+Alt+e');
  await item('Documents').waitFor({ timeout: 15000 });
  await item('Documents').dblclick();
  await ew().locator('.crumb', { hasText: 'Documents' }).waitFor();
  await ew().locator('.explorer-view').focus();
  await page.keyboard.press('ContextMenu');
  await page.locator('.menu-item').filter({ has: page.locator('.menu-label', { hasText: /^New$/ }) }).first().click();
  await page.locator('.menu-item').filter({ hasText: /^Text document/ }).first().click();
  const input = ew().locator('input.rename');
  await input.waitFor();
  await input.fill('trip.txt');
  await input.press('Enter');
  await item('trip.txt').waitFor();
  await page.evaluate(() => (window.__drive.pick = null));
  await item('trip.txt').click();
  await fileMenu('Copy to a drive...');
  await page.waitForFunction(() => window.__drive.root.files.has('trip.txt'), null, { timeout: 10000 });
  // On the drive, a different trip.txt: Keep it leaves it; Replace replaces it.
  await page.evaluate(() => window.__drive.root.files.set('trip.txt', new Blob(['the drive\'s own'])));
  await item('trip.txt').click();
  await fileMenu('Copy to a drive...');
  const ask = page.locator('.dialog', { hasText: 'Replace the file on the drive?' });
  await ask.waitFor();
  await ask.getByRole('button', { name: 'Keep it' }).click();
  await settle(500);
  ok(await page.evaluate(async () => (await window.__drive.root.files.get('trip.txt').text()) === 'the drive\'s own'), 'not replaced without asking');
  await item('trip.txt').click();
  await fileMenu('Copy to a drive...');
  await page.locator('.dialog', { hasText: 'Replace the file on the drive?' }).getByRole('button', { name: 'Replace', exact: true }).click();
  await page.waitForFunction(async () => (await window.__drive.root.files.get('trip.txt').text()) !== 'the drive\'s own', null, { timeout: 10000 });
});

await step('Files › Copy from a drive...: the picked folder and what is in it are copied here; a taken name gets " (2)"', async () => {
  await page.evaluate(() => {
    const d = new window.__drive.Dir('Holiday');
    d.files.set('trip.txt', new Blob(['from the stick']));
    d.files.set('list.txt', new Blob(['sun hat']));
    const inner = new window.__drive.Dir('Pictures');
    inner.files.set('beach.txt', new Blob(['sand']));
    d.dirs.set('Pictures', inner);
    window.__drive.pick = d;
  });
  await fileMenu('Copy from a drive...');
  await item('Holiday').waitFor({ timeout: 10000 });
  await fileMenu('Copy from a drive...');
  await item('Holiday (2)').waitFor({ timeout: 10000 });
  await item('Holiday').dblclick();
  await item('Pictures').waitFor();
  ok(await item('list.txt').count() && await item('trip.txt').count(), 'the files came');
  await page.evaluate(() => (window.__drive.pick = null));
});

await step('Files: the System folder is never copied to a drive (checked only when it is shown at the top)', async () => {
  await ew().locator('.crumb').first().click();
  await item('System').waitFor({ timeout: 10000 }).catch(() => {});
  const shown = (await item('System').count()) > 0;
  console.log('       (the System folder is ' + (shown ? 'shown at the top, and was chosen' : 'not shown at the top: nothing to choose') + ')');
  if (!shown) return;
  await item('System').click();
  await fileMenu('Copy to a drive...');
  const d = page.locator('.dialog', { hasText: 'Nothing to copy' });
  await d.waitFor();
  ok(!(await page.evaluate(() => window.__drive.root.dirs.has('System'))), 'no System folder on the drive');
});

await step('no page errors; nothing outside this computer was asked for', async () => {
  ok(!problems.length, problems.join('\n'));
  ok(!outside.length, outside.join('\n'));
});

console.log(`\n${passed} passed, ${failures.length} failed`);
await browser.close();
process.exit(failures.length ? 1 : 0);
