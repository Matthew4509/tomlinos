// Audit round 3, unit "game": Planetziods (src/apps/planetziods.ts, src/apps/planetziods/engine.ts). Faults found by
// trying to break the rules engine and the saved game. Each P0 test fails now and passes once fixed; P1 tests are todo.
// The screen-level faults (keys, saves, two tabs) are in test/browser-audit3-game.mjs.
// Run: node --test test/audit3-game.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { computerMoves, endTurn, loadGame, newGame, type Game } from '../src/apps/planetziods/engine.ts';

const ENGINE = new URL('../src/apps/planetziods/engine.ts', import.meta.url).href;
const base = (): Game => newGame({ seed: 11, people: ['You'], computers: [{ name: 'Orion', level: 'normal' }], neutral: 4 });

/** Loads `text` with the real loadGame and ends one turn in a worker; resolves 'done', 'refused' or 'hung' (after `ms`). */
function endTurnInWorker(text: string, ms = 4000): Promise<'done' | 'refused' | 'hung'> {
  const code = `
    const { parentPort, workerData } = require('node:worker_threads');
    import(workerData.engine).then(({ loadGame, endTurn }) => {
      let g;
      try { g = loadGame(workerData.text); } catch { parentPort.postMessage('refused'); return; }
      endTurn(g);
      parentPort.postMessage('done');
    });`;
  return new Promise(resolve => {
    const w = new Worker(code, { eval: true, workerData: { engine: ENGINE, text } });
    const timer = setTimeout(() => {
      void w.terminate();
      resolve('hung');
    }, ms);
    w.once('message', m => {
      clearTimeout(timer);
      void w.terminate();
      resolve(m);
    });
    w.once('error', () => {
      clearTimeout(timer);
      resolve('refused');
    });
  });
}

/** A saved game whose one fleet lands on a neutral planet at the end of this turn, with the given values. */
function landing(planet: { strength?: number; ships?: number }, fleet: { strength?: number; ships?: number }): string {
  const g = base();
  const target = g.planets.find(p => p.owner === -1)!;
  Object.assign(target, planet);
  g.fleets.push({ owner: 0, from: 0, to: target.id, ships: fleet.ships ?? 5, strength: fleet.strength ?? 0.5, arrives: g.turn });
  if (fleet.strength === undefined) delete (g.fleets[0] as Partial<Game['fleets'][number]>).strength;
  return JSON.stringify(g);
}

test('control: an ordinary saved game with a fleet landing ends its turn in the worker', async () => {
  assert.equal(await endTurnInWorker(landing({}, {})), 'done');
});

test('GAM3-P0-10a: a saved game where both sides always hit (strength 1) is refused or ends its turn, never hangs the desktop', async () => {
  assert.notEqual(await endTurnInWorker(landing({ strength: 1 }, { strength: 1 })), 'hung', 'End turn ran for ever: the battle loop never ends when neither side can miss');
});

test('GAM3-P0-10b: a saved game where neither side can hit (strength 0, a fleet with no strength) is refused or ends its turn', async () => {
  assert.notEqual(await endTurnInWorker(landing({ strength: 0 }, {})), 'hung', 'End turn ran for ever: the battle loop never ends when neither side can hit');
});

test('GAM3-P0-10c: a saved game with a trillion ships on a planet under attack is refused or ends its turn in time', async () => {
  assert.notEqual(await endTurnInWorker(landing({ ships: 1e12 }, { ships: 1e12 })), 'hung', 'End turn ran one exchange per ship: a trillion ships froze the page');
});

test('GAM3-P1-2: a saved game with values out of shape is refused when read', { todo: 'P1' }, () => {
  const bad: Array<[string, (o: any) => void]> = [
    ['a planet owned by a player who does not exist', o => { o.planets[2].owner = 99; }],
    ['an owner that is not a whole number', o => { o.planets[2].owner = 0.5; }],
    ['no players at all', o => { o.players = []; }],
    ['no person playing (every player a computer)', o => { o.players[0].ai = 'hard'; }],
    ['a galaxy ten million squares wide (the map draws one line per square)', o => { o.width = 1e7; }],
    ['a fleet of a player who does not exist', o => { o.fleets = [{ owner: 7, from: 0, to: 2, ships: 3, arrives: 1, strength: 0.5 }]; }],
    ['a planet with fewer than no ships', o => { o.planets[2].ships = -5; }],
    ['a planet name that is not text', o => { o.planets[2].name = { a: 1 }; }],
  ];
  const accepted: string[] = [];
  for (const [what, change] of bad) {
    const o = JSON.parse(JSON.stringify(base()));
    change(o);
    try {
      loadGame(JSON.stringify(o));
      accepted.push(what);
    } catch {
      // refused: good
    }
  }
  assert.deepEqual(accepted, [], 'accepted although out of shape');
});

test('control: a whole game the computers play out after you are out ends in well under a second (no freeze)', () => {
  for (const rules of ['classic', 'trade'] as const) {
    const g = newGame({ seed: 7, people: ['You'], computers: ['A', 'B', 'C', 'D', 'E'].map(name => ({ name, level: 'hard' as const })), neutral: 30, width: 22, height: 15, rules, maxTurns: rules === 'trade' ? 200 : 0, neutralProduction: true });
    g.players[0].out = true;
    for (const p of g.planets) if (p.owner === 0) p.owner = -1;
    const t = performance.now();
    while (!g.over && g.turn < 1000) {
      for (const p of g.players) if (p.ai) computerMoves(g, p.id);
      endTurn(g);
    }
    assert.ok(performance.now() - t < 2000, `${rules}: the fast finish took ${Math.round(performance.now() - t)} ms`);
  }
});

test('control: the balance tool runs with its output sent to a file and odd arguments, and exits 0', () => {
  const tool = fileURLToPath(new URL('../tools/planetziods-balance.mjs', import.meta.url));
  const out = execFileSync(process.execPath, [tool, '3', '20'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  assert.match(out, /3 games, turn limit 20/);
});
