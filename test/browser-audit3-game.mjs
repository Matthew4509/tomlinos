// Audit round 3, unit "game": Planetziods in a real Chrome. Faults found by trying to break it; each failing step names
// a fault still open. P1 steps print an "info" line instead of failing.
//
// Planetziods is hidden in this release (src/release.ts), so the desktop does not register it and it cannot be opened
// from the Start menu. This suite therefore loads the BUILT page module (out/app/apps/planetziods.js, `npm run build`
// first) from the test server and launches it with a stand-in window handle and shell: the files are kept in the page's
// localStorage (shared by two tabs, as the server is), dialogs answer at once, and reads and writes can be made to fail.
// Everything the game itself does is the real code.
//   node test/browser-audit3-game.mjs [http://127.0.0.1:3514] [screenshot folder]
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3514';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
let passed = 0;
const failures = [];
const infos = [];

async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    await shot('fail-' + failures.length).catch(() => {});
    console.log('  FAIL ' + name + '\n       ' + String(error.message).slice(0, 1200));
  }
}
/** A P1: reported as information, never a failure. */
async function info(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    infos.push(name);
    console.log('  info ' + name + '\n       ' + String(error.message).slice(0, 800));
  }
}
const eq = (a, b, what) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const ok = (v, what) => {
  if (!v) throw new Error(what);
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const problems = [];
let page;
const shot = async name => SHOTS && page && page.screenshot({ path: `${SHOTS}/audit3-game-${name}.png` });

/** The stand-in host: one page on the test server's origin with the desktop's style sheet and the built game module. */
async function harness(p) {
  p.on('pageerror', e => problems.push('pageerror: ' + e.message));
  await p.goto(BASE + '/robots.txt');
  await p.evaluate(async () => {
    document.body.replaceChildren();
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = '/style.css';
    document.head.append(link);
    await new Promise(r => (link.onload = r));
    const { planetziodsApp } = await import('/app/apps/planetziods.js');
    const KEY = 'pzfs:';
    window.__fail = { read: null, write: false };
    window.__writes = [];
    window.__dialogs = [];
    window.__toasts = [];
    window.__answer = true;
    window.__errors = [];
    window.addEventListener('unhandledrejection', e => window.__errors.push(String(e.reason?.message ?? e.reason)));
    window.addEventListener('error', e => window.__errors.push(String(e.message)));
    // Live listeners and resize observers, counted at the platform so nothing the game does is missed.
    window.__live = { listeners: 0, observers: 0 };
    const add = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (type, fn, opts) {
      const signal = opts && typeof opts === 'object' ? opts.signal : undefined;
      if (signal && !signal.aborted && signal.__pz) {
        window.__live.listeners++;
        signal.addEventListener('abort', () => window.__live.listeners--, { once: true });
      }
      return add.call(this, type, fn, opts);
    };
    const RO = window.ResizeObserver;
    window.ResizeObserver = class extends RO {
      observe(...a) {
        if (!this.__on) window.__live.observers++;
        this.__on = true;
        return super.observe(...a);
      }
      disconnect() {
        if (this.__on) window.__live.observers--;
        this.__on = false;
        return super.disconnect();
      }
    };
    const tick = () => new Promise(r => setTimeout(r, 5));
    // As the real file system: a missing file is an FsError, every save makes a new id, and a save `replacing` an id
    // that is no longer there (another tab saved meanwhile) is refused with FileChanged; `mustBeNew` refuses a file there.
    const { FsError, FileChanged } = await import('/app/fs/errors.js');
    const ID = 'pzid:';
    const fs = {
      async stat(path) {
        await tick();
        if (window.__fail.read) throw new Error(window.__fail.read);
        const id = localStorage.getItem(ID + path);
        return localStorage.getItem(KEY + path) === null ? null : { name: path.split('/').pop(), id: id ?? 'x', kind: 'file' };
      },
      async readText(path) {
        await tick();
        if (window.__fail.read) throw new Error(window.__fail.read);
        const v = localStorage.getItem(KEY + path);
        if (v === null) throw new FsError('"' + path.split('/').pop() + '" is not there. It may have been moved or deleted.');
        return v;
      },
      async writeText(path, text, opts = {}) {
        await tick();
        if (window.__fail.write) throw new Error('The server refused the save (507).');
        const name = path.split('/').pop();
        const there = localStorage.getItem(KEY + path) !== null;
        const was = localStorage.getItem(ID + path) ?? 'x';
        if (there && opts.mustBeNew) throw new FsError(`There is already a file called "${name}" here.`);
        if (there && opts.replacing && opts.replacing !== was) throw new FileChanged(name, was);
        const id = 'id' + Math.random().toString(36).slice(2);
        localStorage.setItem(KEY + path, text);
        localStorage.setItem(ID + path, id);
        let g = null;
        try { g = JSON.parse(text); } catch { /* not a game */ }
        window.__writes.push({ path, turn: g?.turn, seed: g?.seed });
        return { name, id, kind: 'file', size: text.length, modified: Date.now() };
      },
      async ensureFolder() {
        await tick();
        if (window.__fail.write) throw new Error('The server refused the save (507).');
      },
      async remove(paths) {
        await tick();
        for (const p of paths) {
          localStorage.removeItem(KEY + p);
          localStorage.removeItem(ID + p);
        }
      },
    };
    const dialogs = {
      async confirm(o) { window.__dialogs.push(o.title); return window.__answer; },
      async ask(o) { window.__dialogs.push(o.title); return false; },
    };
    window.__open = async (w = 1000, h = 630) => {
      window.__close?.();
      const frame = document.createElement('div');
      frame.className = 'pz-frame';
      frame.style.cssText = `position:absolute;left:0;top:0;width:${w}px;height:${h}px;display:flex;flex-direction:column;background:#0b1020;color:#e6e9f2`;
      const root = document.createElement('div');
      root.className = 'win-body';
      root.style.cssText = 'flex:1;min-height:0;position:relative;overflow:auto';
      frame.append(root);
      document.body.append(frame);
      const ctl = new AbortController();
      ctl.signal.__pz = true;
      const app = {
        id: 'w' + Math.random(), root, signal: ctl.signal, shell: { fs, dialogs, toast(m) { window.__toasts.push(m); } },
        setTitle(t) { window.__title = t; }, setIcon() {}, setWidth() {}, setDirty() {}, onClose() {}, onReopen() {}, onSave() {},
        close() { ctl.abort(); frame.remove(); },
      };
      window.__close = () => app.close();
      await planetziodsApp.launch(app);
    };
    window.__save = () => {
      const t = localStorage.getItem(KEY + '/System/planetziods.json');
      if (t === null) return null;
      try { const g = JSON.parse(t); return { turn: g.turn, seed: g.seed, over: g.over, text: t }; } catch { return { damaged: true, text: t }; }
    };
  });
}

page = await context.newPage();
await harness(page);
const pz = () => page.locator('.pz');
const turnText = () => pz().locator('.pz-turn').innerText();
// The last step's window is closed first and its save let finish: a save still under way (a kept copy is written before
// the save itself, so a step can see its count reached one write early) would otherwise land in the next step's files.
const reset = async () => page.evaluate(async () => {
  window.__close?.();
  window.__close = null;
  await new Promise(r => setTimeout(r, 150));
  localStorage.clear();
  window.__fail = { read: null, write: false };
  window.__writes = [];
  window.__dialogs = [];
  window.__toasts = [];
  window.__answer = true;
  window.__errors = [];
});
async function newMatch(w, h) {
  await page.evaluate(([a, b]) => window.__open(a, b), [w, h]);
  await pz().locator('.pz-setup').getByRole('button', { name: 'New game' }).click();
  await pz().locator('.pz-turn', { hasText: 'Turn 1' }).waitFor();
}
const endTurn = async () => {
  await pz().getByRole('button', { name: 'End turn' }).click();
};
const waitWrites = n => page.waitForFunction(k => window.__writes.length >= k, n);
/** Waits for `n` writes of the save itself (a kept copy beside it does not count). */
const waitSaves = n => page.waitForFunction(k => window.__writes.filter(w => w.path === '/System/planetziods.json').length >= k, n);

await step('control: the built game opens in the stand-in window, a turn ends and is saved', async () => {
  await reset();
  await newMatch();
  await endTurn();
  await pz().locator('.pz-turn', { hasText: 'Turn 2' }).waitFor();
  await waitWrites(1);
  eq(await page.evaluate(() => window.__save().turn), 2, 'saved turn');
  await page.evaluate(() => window.__open());
  await pz().getByRole('button', { name: 'Continue (turn 2)' }).waitFor();
});

// ---- Stale screens: every Menu/Continue or Restart starts play() again and adds a key listener to the window root ----

await step('GAM3-P0-1: after Menu then Continue, one press of E ends ONE turn (not one per earlier screen)', async () => {
  await reset();
  await newMatch();
  await pz().locator('.pz-bar').getByRole('button', { name: 'Menu' }).click();
  await pz().getByRole('button', { name: /^Continue/ }).click();
  await pz().locator('.pz-bar').getByRole('button', { name: 'Menu' }).click();
  await pz().getByRole('button', { name: /^Continue/ }).click();
  await pz().locator('.pz-turn', { hasText: 'Turn 1' }).waitFor();
  await pz().locator('canvas.pz-map').focus();
  await page.keyboard.press('e');
  await page.waitForTimeout(200);
  eq(await turnText(), 'Turn 2', 'turn after one press of E (the match was played on by the earlier screens too)');
});

await step('GAM3-P0-2: on the menu screen, typing E (to pick Easy) does not play a turn of the match kept for Continue', async () => {
  await reset();
  await newMatch();
  await pz().locator('.pz-bar').getByRole('button', { name: 'Menu' }).click();
  await waitWrites(1);
  await pz().getByLabel('How well they play').focus();
  await page.keyboard.press('e');
  await page.waitForTimeout(200);
  eq(await page.evaluate(() => window.__save().turn), 1, 'saved turn of the parked match after typing E on the menu');
  const label = await pz().getByRole('button', { name: /^Continue/ }).innerText();
  await pz().getByRole('button', { name: /^Continue/ }).click();
  eq(await turnText(), 'Turn 1', `turn shown on Continue (the button said "${label}")`);
});

await step('GAM3-P0-3: after Restart, End turn by key plays and saves only the new match, never the one that was ended', async () => {
  await reset();
  await newMatch();
  await endTurn();
  await waitWrites(1);
  const old = await page.evaluate(() => window.__save().seed);
  await pz().locator('.pz-bar').getByRole('button', { name: 'Restart' }).click();
  await pz().locator('.pz-turn', { hasText: 'Turn 1' }).waitFor();
  const before = await page.evaluate(() => window.__writes.length);
  await pz().locator('canvas.pz-map').focus();
  await page.keyboard.press('e');
  await page.waitForFunction(n => window.__writes.length > n, before);
  await page.waitForTimeout(300);
  const after = await page.evaluate(n => window.__writes.slice(n), before);
  eq(after.filter(w => w.seed === old).length, 0, `saves of the ended match after Restart (writes: ${JSON.stringify(after)})`);
});

// ---- The save: a read that failed, a damaged file, a refused write, two tabs ----

await step('GAM3-P0-4: a saved match that could not be READ (server busy) is not replaced by a new game at its first End turn', async () => {
  await reset();
  await newMatch();
  for (let i = 0; i < 6; i++) {
    await endTurn();
    await waitWrites(i + 1);
  }
  const kept = await page.evaluate(() => window.__save());
  eq(kept.turn, 7, 'the saved match');
  await page.evaluate(() => (window.__fail.read = 'The server is busy (503). Try again in a moment.'));
  await page.evaluate(() => window.__open());
  const setupText = await pz().innerText();
  await pz().locator('.pz-setup').getByRole('button', { name: 'New game' }).click();
  await page.evaluate(() => (window.__fail.read = null));
  await pz().locator('.pz-turn', { hasText: 'Turn 1' }).waitFor();
  await endTurn();
  await waitSaves(7);
  const now = await page.evaluate(() => window.__save());
  const anyCopy = await page.evaluate(t => Object.keys(localStorage).some(k => localStorage.getItem(k) === t), kept.text);
  ok(anyCopy || /could not|not read|try again/i.test(setupText), `the turn-7 match was overwritten by the new game (save now turn ${now.turn}), and the menu said nothing of the failed read`);
  ok(anyCopy, `the turn-7 match is gone: replaced by a new game at turn ${now.turn}`);
});

await step('GAM3-P0-5: a DAMAGED save (cut short) is kept aside and the person told, not silently replaced', async () => {
  await reset();
  await newMatch();
  for (let i = 0; i < 3; i++) {
    await endTurn();
    await waitWrites(i + 1);
  }
  const half = await page.evaluate(() => {
    const t = window.__save().text;
    const cut = t.slice(0, Math.floor(t.length / 2));
    localStorage.setItem('pzfs:/System/planetziods.json', cut);
    return cut;
  });
  await page.evaluate(() => window.__open());
  // The saved match is read before the menu is drawn: read the words once the New game button is there.
  await pz().locator('.pz-setup').getByRole('button', { name: 'New game' }).waitFor();
  const setupText = await pz().innerText();
  await pz().locator('.pz-setup').getByRole('button', { name: 'New game' }).click();
  await endTurn();
  await waitSaves(4);
  const anyCopy = await page.evaluate(t => Object.keys(localStorage).some(k => localStorage.getItem(k) === t), half);
  ok(/damaged|could not/i.test(setupText), 'the menu said nothing about the damaged save');
  ok(anyCopy, 'the damaged save was written over with no copy kept');
});

await step('GAM3-P0-6: a save the server refused at End turn is SAID (the window does not carry on as if saved)', async () => {
  await reset();
  await newMatch();
  await page.evaluate(() => (window.__fail.write = true));
  await endTurn();
  await pz().locator('.pz-turn', { hasText: 'Turn 2' }).waitFor();
  await page.waitForTimeout(400);
  const text = await pz().innerText();
  ok(/not saved|could not (be )?save|was not kept|save failed/i.test(text), 'nothing on screen says the turn was not saved; closing now loses the match');
});

await step('GAM3-P0-7: a double-click on End turn ends one turn, not two (the second turn passes with no orders)', async () => {
  await reset();
  await newMatch();
  await pz().getByRole('button', { name: 'End turn' }).dblclick();
  await page.waitForTimeout(300);
  eq(await turnText(), 'Turn 2', 'turn after a double-click on End turn');
});

await step('GAM3-P0-9: two tabs on one saved match: the tab left on an older turn does not silently wipe the newer progress', async () => {
  await reset();
  await newMatch();
  await endTurn();
  await waitWrites(1);
  // Tab B continues the match at turn 2 and is left open.
  const pageB = await context.newPage();
  await harness(pageB);
  await pageB.evaluate(() => window.__open());
  await pageB.locator('.pz').getByRole('button', { name: 'Continue (turn 2)' }).click();
  await pageB.locator('.pz .pz-turn', { hasText: 'Turn 2' }).waitFor();
  // Tab A plays on to turn 5.
  for (let i = 0; i < 3; i++) {
    await endTurn();
    await waitWrites(i + 2);
  }
  eq(await page.evaluate(() => window.__save().turn), 5, 'tab A saved turn 5');
  // Tab B ends one turn.
  await pageB.locator('.pz').getByRole('button', { name: 'End turn' }).click();
  await pageB.waitForFunction(() => window.__writes.length >= 1);
  const now = await page.evaluate(() => window.__save().turn);
  const said = await pageB.locator('.pz').innerText();
  await pageB.close();
  ok(now >= 5 || /another (tab|window)|changed elsewhere|newer/i.test(said), `turns 3 to 5 played in tab A were wiped: the save is now turn ${now}, and tab B said nothing`);
});

// ---- Keyboard ----

// Held for the owner: keyboard-only play is a design decision, so this step is information, not a failure.
await info('GAM3-P0-8 (held: keyboard play is a design decision): keyboard alone can pick a planet to send from (the map takes focus but no key selects anything)', async () => {
  await reset();
  await page.evaluate(() => window.__open());
  await pz().locator('.pz-setup').getByRole('button', { name: 'New game' }).waitFor();
  await page.keyboard.press('Enter');
  await pz().locator('.pz-turn', { hasText: 'Turn 1' }).waitFor();
  await pz().locator('canvas.pz-map').focus();
  const before = await pz().locator('.pz-order').innerText();
  for (const key of ['ArrowRight', 'ArrowDown', 'Enter', ' ', 'a', 'A', 'Home']) {
    await page.keyboard.press(key);
    if ((await pz().locator('.pz-order').innerText()) !== before) return;
  }
  throw new Error(`no key picks a planet: the order line still says "${before}" (arrows, Enter, Space, the planet's letter, Home tried)`);
});

await info('GAM3-P1-6: Alt+E and a held E (key repeat) do not end turns', async () => {
  await reset();
  await newMatch();
  await pz().locator('canvas.pz-map').focus();
  await page.keyboard.press('Alt+e');
  await page.evaluate(() => {
    const c = document.querySelector('canvas.pz-map');
    for (let i = 0; i < 5; i++) c.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', repeat: true, bubbles: true }));
  });
  await page.waitForTimeout(300);
  eq(await turnText(), 'Turn 1', 'turn after Alt+E and five repeats of a held E');
});

// ---- Memory: listeners and observers ----

await info('GAM3-P1-1: in a Trade & Trust match, pointing across the map does not keep adding listeners (one set per panel rebuild)', async () => {
  await reset();
  await page.evaluate(() => window.__open());
  await pz().getByLabel('Rules').selectOption('trade');
  await pz().getByLabel('Computer players').selectOption('5');
  await pz().locator('.pz-setup').getByRole('button', { name: 'New game' }).click();
  await pz().locator('.pz-turn', { hasText: 'Trade' }).waitFor();
  const box = await pz().locator('canvas.pz-map').boundingBox();
  const before = await page.evaluate(() => window.__live.listeners);
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 10; y < box.height; y += 20) for (let x = 10; x < box.width; x += 20) await page.mouse.move(box.x + x, box.y + y);
  }
  const after = await page.evaluate(() => window.__live.listeners);
  ok(after - before < 50, `live listeners grew from ${before} to ${after} while only pointing at planets (each rebuild of the side panel adds buttons whose listeners live until the window closes)`);
});

await step('rule 7 control: opening and closing the game 20 times (with Menu and Continue inside) leaves no listeners or observers', async () => {
  await reset();
  const base = await page.evaluate(() => { window.__close?.(); return { ...window.__live }; });
  for (let i = 0; i < 20; i++) {
    await newMatch();
    await pz().locator('.pz-bar').getByRole('button', { name: 'Menu' }).click();
    await pz().getByRole('button', { name: /^Continue/ }).click();
    await page.evaluate(() => window.__close());
  }
  const after = await page.evaluate(() => ({ ...window.__live, frames: document.querySelectorAll('.pz-frame').length, canvases: document.querySelectorAll('canvas').length }));
  eq(after, { ...base, frames: 0, canvases: 0 }, 'live after 20 opens and closes');
});

await info('GAM3-P1-1b: Menu then Continue ten times in one window does not leave ten resize observers and key listeners running', async () => {
  await reset();
  await newMatch();
  const before = await page.evaluate(() => ({ ...window.__live }));
  for (let i = 0; i < 10; i++) {
    await pz().locator('.pz-bar').getByRole('button', { name: 'Menu' }).click();
    await pz().getByRole('button', { name: /^Continue/ }).click();
  }
  const after = await page.evaluate(() => ({ ...window.__live }));
  ok(after.observers <= before.observers, `resize observers ${before.observers} -> ${after.observers}; listeners ${before.listeners} -> ${after.listeners}`);
});

// ---- Saves that the person would not expect ----

await info('GAM3-P1-3: Restart ("This match ends") does not leave the ended match on offer as Continue', async () => {
  await reset();
  await newMatch();
  await endTurn();
  await endTurn();
  await waitWrites(2);
  await pz().locator('.pz-bar').getByRole('button', { name: 'Restart' }).click();
  await pz().locator('.pz-turn', { hasText: 'Turn 1' }).waitFor();
  await page.waitForTimeout(200);
  await page.evaluate(() => window.__open());
  await pz().locator('.pz-setup').waitFor();
  eq(await pz().getByRole('button', { name: 'Continue (turn 3)' }).count(), 0, 'the match ended by Restart is still offered');
});

await info('GAM3-P1-4: New game with a match saved asks before the saved match is replaced', async () => {
  await reset();
  await newMatch();
  await endTurn();
  await endTurn();
  await waitWrites(2);
  await page.evaluate(() => { window.__dialogs = []; window.__open(); });
  await pz().getByRole('button', { name: 'Continue (turn 3)' }).waitFor();
  await pz().locator('.pz-setup').getByRole('button', { name: 'New game' }).click();
  await endTurn();
  await waitWrites(3);
  const asked = await page.evaluate(() => window.__dialogs);
  ok(asked.length > 0, `the saved turn-3 match was replaced with no question (save now turn ${await page.evaluate(() => window.__save().turn)})`);
});

await info('GAM3-P1-5: when you are out and the computers finish the match, the result is saved (Continue does not offer a lost match)', async () => {
  await reset();
  await newMatch();
  await endTurn();
  await waitWrites(1);
  // You lose your last planet: a saved match where you own nothing and have no fleets.
  await page.evaluate(() => {
    const g = JSON.parse(window.__save().text);
    for (const p of g.planets) if (p.owner === 0) { p.owner = -1; p.ships = 1; }
    g.fleets = g.fleets.filter(f => f.owner !== 0);
    localStorage.setItem('pzfs:/System/planetziods.json', JSON.stringify(g));
  });
  await page.evaluate(() => window.__open());
  await pz().getByRole('button', { name: /^Continue/ }).click();
  await endTurn();
  await page.waitForFunction(() => window.__dialogs.includes('Game over'), null, { timeout: 10000 });
  const s = await page.evaluate(() => window.__save());
  ok(s === null || s.over, `the save still holds the match at turn ${s?.turn}, not over: reopening offers Continue on a lost match`);
});

// ---- Hostile saved names (rule 8) and damaged values ----

await step('rule 8: player and planet names from the saved file are shown as letters and never run', async () => {
  await reset();
  await newMatch();
  await endTurn();
  await waitWrites(1);
  await page.evaluate(() => {
    const g = JSON.parse(window.__save().text);
    g.players[0].name = '<img src=x onerror="window.__ran=1">';
    g.players[1].name = '<script>window.__ran=2</script><b>Bold</b>';
    g.planets[2].name = '<svg onload="window.__ran=3">';
    g.reports.push({ turn: 1, text: '<img src=y onerror="window.__ran=4">', player: -1 });
    localStorage.setItem('pzfs:/System/planetziods.json', JSON.stringify(g));
  });
  await page.evaluate(() => window.__open());
  await pz().getByRole('button', { name: /^Continue/ }).click();
  const box = await pz().locator('canvas.pz-map').boundingBox();
  for (let y = 10; y < box.height; y += 30) for (let x = 10; x < box.width; x += 30) await page.mouse.move(box.x + x, box.y + y);
  await endTurn();
  await page.waitForTimeout(300);
  eq(await page.evaluate(() => [window.__ran ?? null, document.querySelectorAll('.pz img, .pz script, .pz b, .pz svg').length]), [null, 0], 'script ran or markup became elements');
  ok((await pz().locator('.pz-table').innerText()).includes('<img src=x'), 'the name is shown as letters');
});

await info('GAM3-P1-2: a saved game naming a player who does not exist is refused at Continue, not an error each time a planet is pointed at', async () => {
  await reset();
  await newMatch();
  await endTurn();
  await waitWrites(1);
  await page.evaluate(() => {
    const g = JSON.parse(window.__save().text);
    for (const p of g.planets) p.owner = p.owner === -1 ? 9 : p.owner;
    localStorage.setItem('pzfs:/System/planetziods.json', JSON.stringify(g));
    window.__errors = [];
  });
  const n = problems.length;
  await page.evaluate(() => window.__open());
  const cont = await pz().getByRole('button', { name: /^Continue/ }).count();
  if (!cont) return;
  await pz().getByRole('button', { name: /^Continue/ }).click();
  const box = await pz().locator('canvas.pz-map').boundingBox();
  for (let y = 10; y < box.height; y += 25) for (let x = 10; x < box.width; x += 25) await page.mouse.move(box.x + x, box.y + y);
  const errs = problems.slice(n);
  problems.length = n; // expected here; reported by this step, not as a stray page error
  eq(errs.length, 0, `page errors while pointing at the map: ${errs.slice(0, 2).join(' | ')}`);
});

// ---- Small windows and phone width (rule 6) ----

await step('rule 6: the smallest window (560 x 420) shows the map and End turn can be reached', async () => {
  await reset();
  await newMatch(560, 390);
  const map = await pz().locator('canvas.pz-map').boundingBox();
  ok(map && map.width >= 150 && map.height >= 150, `map ${JSON.stringify(map)}`);
  await pz().getByRole('button', { name: 'End turn' }).scrollIntoViewIfNeeded();
  await endTurn();
  await pz().locator('.pz-turn', { hasText: 'Turn 2' }).waitFor();
});

await step('rule 6: at phone width (375) the map and End turn are shown, and a tap on the map still hits planets', async () => {
  await reset();
  await page.setViewportSize({ width: 375, height: 700 });
  await newMatch(375, 660);
  const map = await pz().locator('canvas.pz-map').boundingBox();
  ok(map && map.width >= 300 && map.height >= 150, `map ${JSON.stringify(map)}`);
  let picked = false;
  for (let y = 6; y < map.height && !picked; y += 12) for (let x = 6; x < map.width && !picked; x += 12) {
    await page.mouse.move(map.x + x, map.y + y);
    if (/^A: You/.test(await pz().locator('.pz-info').innerText())) {
      await page.mouse.click(map.x + x, map.y + y);
      picked = /^From A/.test(await pz().locator('.pz-order').innerText());
    }
  }
  ok(picked, 'your planet could not be picked at phone width');
  await pz().getByRole('button', { name: 'End turn' }).scrollIntoViewIfNeeded();
  await endTurn();
  await pz().locator('.pz-turn', { hasText: 'Turn 2' }).waitFor();
  await shot('phone');
  await page.setViewportSize({ width: 1280, height: 800 });
});

await step('rule 6: a resize in the middle of a match keeps the planets where a click finds them', async () => {
  await reset();
  await newMatch(1000, 630);
  await page.evaluate(() => { document.querySelector('.pz-frame').style.width = '700px'; document.querySelector('.pz-frame').style.height = '450px'; });
  await page.waitForTimeout(200);
  const map = await pz().locator('canvas.pz-map').boundingBox();
  let found = null;
  for (let y = 6; y < map.height && !found; y += 10) for (let x = 6; x < map.width && !found; x += 10) {
    await page.mouse.move(map.x + x, map.y + y);
    if (/^A: You/.test(await pz().locator('.pz-info').innerText())) found = [map.x + x, map.y + y];
  }
  ok(found, 'planet A not found after the resize');
  await page.mouse.click(...found);
  ok(/^From A/.test(await pz().locator('.pz-order').innerText()), 'a click where planet A is drawn does not pick it');
});

await page.evaluate(() => window.__close?.()).catch(() => {});
const stray = problems.filter(p => !/onerror|__ran/.test(p));
await browser.close();
console.log(`\n${passed} passed, ${failures.length} failed${infos.length ? `, ${infos.length} info (P1)` : ''}${stray.length ? '\npage errors:\n  ' + stray.join('\n  ') : ''}`);
process.exit(failures.length ? 1 : 0);
