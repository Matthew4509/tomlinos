// Runs the test tasks (tasks.json) in a real Chrome against TOMLIN OS with a model, and keeps what happened.
//   node tools/testkit/run.mjs --runner http://127.0.0.1:8080 --model-label M7
//   node tools/testkit/run.mjs --browser-model Qwen3.5-4B-q4f32_1-MLC
// See tools/testkit/README.md for every flag.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright-core';
import { AWAKE_ARGS, ROOT, findChrome, setUpOwner, startDesktopServer } from './desk.mjs';
import { startIdealRunner } from './ideal-runner.mjs';
import { GROUPS, cardAllowed, evaluate, fileBytes, partOf, resultsTable, taskFaults } from './lib.mjs';
import { startProxy } from './proxy.mjs';

const HERE = join(ROOT, 'tools', 'testkit');

/** @type {import('node:util').ParseArgsOptionsConfig} */
export const OPTIONS = {
  runner: { type: 'string' }, 'runner-key': { type: 'string' }, 'model-label': { type: 'string' }, 'browser-model': { type: 'string' },
  runs: { type: 'string', default: '2' }, only: { type: 'string' }, task: { type: 'string' }, resume: { type: 'boolean' },
  url: { type: 'string' }, port: { type: 'string', default: '3180' }, php: { type: 'string' }, chrome: { type: 'string' },
  headless: { type: 'boolean' }, timeout: { type: 'string', default: '900' }, out: { type: 'string' }, part: { type: 'string' },
  questions: { type: 'string' }, selftest: { type: 'boolean' },
};

const safeName = s => s.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 60) || 'model';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));

/** The tasks asked for. */
function chosenTasks(o) {
  if (o.questions) {
    return readJson(resolve(o.questions)).questions.map(q => ({ id: q.id, group: 'grade', prompt: q.q, check: { eye: q.kind === 'odd' ? 'an odd question' : 'a help question' } }));
  }
  const list = readJson(join(HERE, 'tasks.json'));
  const faults = taskFaults(list);
  if (faults.length) throw new Error(`tasks.json is faulty:\n${faults.join('\n')}`);
  let tasks = list.tasks;
  const only = o.only?.split(',').map(s => s.trim());
  const unknown = only?.filter(g => !GROUPS.includes(g));
  if (unknown?.length) throw new Error(`Unknown group ${unknown.join(', ')}. The groups are ${GROUPS.join(', ')}.`);
  if (only) tasks = tasks.filter(t => only.includes(t.group));
  if (o.task) tasks = tasks.filter(t => o.task.split(',').includes(t.id));
  if (!tasks.length) throw new Error('No task matches --only / --task.');
  return tasks;
}

/** `hooks.prepare(context)` is for testing the kit itself with a stand-in built-in model. */
export async function runKit(o, hooks = {}) {
  const tasks = chosenTasks(o);
  const outDir = resolve(o.out ?? join(ROOT, 'TESTS-2026-MOE'));
  mkdirSync(join(outDir, 'shots'), { recursive: true });
  const browserModel = o['browser-model'];
  const runs = Math.max(1, Number(o.runs) || 1);
  const timeout = Math.max(30, Number(o.timeout) || 900) * 1000;

  const ends = [];
  try {
    let proxy = null;
    let label = o['model-label'] ?? browserModel;
    if (!browserModel) {
      let target = o.runner ?? 'http://127.0.0.1:8080';
      if (o.selftest) {
        const ideal = await startIdealRunner(tasks);
        ends.push(ideal.close);
        target = ideal.url;
        label ??= 'selftest';
      }
      const headers = o['runner-key'] ? { Authorization: `Bearer ${o['runner-key']}` } : {};
      const models = await fetch(`${target.replace(/\/$/, '')}/v1/models`, { headers, signal: AbortSignal.timeout(15000) })
        .then(r => r.json()).catch(() => null);
      if (!models?.data?.length) throw new Error(`No runner answers at ${target}. Start llama-server first (tools/testkit/models.mjs).`);
      label ??= String(models.data[0].id).split(/[\\/]/).pop().replace(/\.gguf$/i, '');
      proxy = await startProxy(target);
      ends.push(proxy.close);
    }

    let url = o.url;
    if (!url) {
      const server = await startDesktopServer({ php: o.php, port: Number(o.port) });
      ends.push(server.stop);
      url = server.url;
    }

    const launch = { executablePath: findChrome(o.chrome), headless: !!o.headless, args: [...AWAKE_ARGS, '--window-size=1620,1020'] };
    const viewport = { width: 1600, height: 900 };
    // A built-in model is kept in the browser's own storage, so its profile is kept between runs of the kit.
    let context;
    if (browserModel) {
      context = await chromium.launchPersistentContext(join(outDir, 'chrome-profile'), { ...launch, viewport });
      ends.push(() => context.close());
    } else {
      const browser = await chromium.launch(launch);
      ends.push(() => browser.close());
      context = await browser.newContext({ viewport });
    }
    await hooks.prepare?.(context);
    const page = context.pages()[0] ?? await context.newPage();
    // Leaving the page (a reload after a fault) is let go ahead; any other question the browser asks is refused.
    page.on('dialog', d => void (d.type() === 'beforeunload' ? d.accept() : d.dismiss()));
    const password = await setUpOwner(page, url);
    const desk = new Desk(page, password);
    await desk.openAssistant();
    await desk.settings(proxy?.url ?? null, o['runner-key']);
    await desk.choose(browserModel);

    for (let run = 1; run <= runs; run++) {
      const file = join(outDir, `${safeName(label)}-run${run}.json`);
      const kept = existsSync(file) ? readJson(file) : { model: label, run, tasks: [] };
      for (const task of tasks) {
        if (o.resume && kept.tasks.some(t => t.id === task.id)) continue;
        const shot = task.shot ? join('shots', `${safeName(label)}-run${run}-${task.id}.png`) : null;
        let result;
        try {
          result = await runTask(desk, proxy, task, { timeout, shot: shot && join(outDir, shot) });
        } catch (error) {
          console.log(`${task.id}: ${error.message.split('\n').slice(0, 6).join('\n  ')}`);
          // A step of the kit itself failed: said, kept, and the next task starts from a reloaded page.
          result = { id: task.id, group: task.group, prompt: task.prompt, pass: task.group === 'grade' ? null : false, verdict: null, checks: [], eye: null,
            faults: [`the kit could not run it: ${String(error.message).split('\n')[0]}`] };
          await page.screenshot({ path: join(outDir, 'shots', `${safeName(label)}-run${run}-${task.id}-kit-fault.png`) }).catch(() => {});
          await desk.recover(browserModel);
        }
        if (shot && existsSync(join(outDir, shot))) result.shot = shot.replaceAll('\\', '/');
        const at = kept.tasks.findIndex(t => t.id === task.id);
        if (at >= 0) kept.tasks[at] = result;
        else kept.tasks.push(result);
        kept.date = new Date().toISOString().slice(0, 10);
        writeFileSync(file, JSON.stringify(kept, null, 1) + '\n');
        const mark = result.pass === null ? 'eye ' : result.pass ? 'pass' : 'FAIL';
        console.log(`${label} run ${run} ${task.id.padEnd(4)} ${mark} ${result.seconds ?? '-'} s${result.faults?.length ? `  ${result.faults[0].slice(0, 120)}` : ''}`);
      }
      report(outDir, o, label);
    }
    return { outDir, label };
  } finally {
    for (const end of ends.reverse()) await Promise.resolve().then(end).catch(() => {});
  }
}

/** RESULTS-<part>.md (or the answers for the grader) from everything kept so far. */
function report(outDir, o, label) {
  const all = readdirSync(outDir).filter(f => /-run\d+\.json$/.test(f)).map(f => readJson(join(outDir, f)));
  if (o.questions) {
    const lines = [`# Answers to grade: ${label}`, ''];
    for (const r of all.filter(r => r.model === label)) {
      for (const t of r.tasks.filter(t => t.group === 'grade')) {
        lines.push(`## ${t.id} (run ${r.run}) ${t.prompt}`, '', `Tools: ${t.calls?.map(c => c.name).join(', ') || 'none'}`, '', t.answer || `(no answer) ${(t.faults ?? []).join('; ')}`, '');
      }
    }
    writeFileSync(join(outDir, `GRADE-INPUT-${safeName(label)}.md`), lines.join('\n'));
    return;
  }
  const part = Number(o.part) || partOf(label);
  const mine = all.map(r => ({ ...r, tasks: r.tasks.filter(t => t.group !== 'grade') })).filter(r => r.tasks.length && (Number(o.part) ? r.model === label || partOf(r.model) === part : partOf(r.model) === part));
  if (mine.length) writeFileSync(join(outDir, `RESULTS-${part}.md`), resultsTable(part, mine));
}

/** The desktop as a person would use it: real clicks and keys. */
class Desk {
  constructor(page, password) {
    this.page = page;
    this.password = password;
    this.moved = 0;
    this.x = 400;
  }

  get assistant() {
    return this.page.locator('.win', { has: this.page.locator('.assistant-app') });
  }

  get picker() {
    return this.assistant.locator('.agent-pick[aria-label="Agent"]');
  }

  /** Real mouse movement now and then, so the screen does not lock and the session stays in use; unlocks if it did. */
  async awake() {
    if (Date.now() - this.moved < 15000) return;
    this.moved = Date.now();
    this.x = this.x === 400 ? 420 : 400;
    await this.page.mouse.move(this.x, 880);
    const lock = this.page.locator('.lock-gate input[type="password"]');
    if (await lock.isVisible().catch(() => false)) {
      await lock.fill(this.password);
      await lock.press('Enter');
    }
  }

  async openAssistant() {
    if (!(await this.assistant.count())) {
      await this.page.locator('#desktop .item', { hasText: /^Assistant$/ }).dispatchEvent('dblclick');
      await this.assistant.waitFor({ timeout: 20000 });
    }
    await this.front(this.assistant);
  }

  async front(win) {
    if (await win.evaluate(el => el.classList.contains('active'))) return;
    const title = (await win.locator('.win-title-text').first().innerText()).trim();
    await this.page.locator(`.tasks button[title="${title.replaceAll('"', '\\"')}"]`).first().click();
    await sleep(150);
  }

  /** Allow auto-save on (so changed files can be checked) and, for a runner, its address saved. */
  async settings(address, key) {
    const page = this.page;
    await this.assistant.locator('.cbar-menus [data-menu="Ask"]').click();
    await page.locator('.menu [role^="menuitem"]', { hasText: 'AI keys...' }).first().click();
    const win = page.locator('.win', { has: page.locator('.set-ai') });
    const autosave = win.locator('.set-ai label.check-row', { hasText: 'Allow auto-save' }).locator('input');
    await autosave.waitFor({ timeout: 20000 });
    await sleep(500);
    await autosave.check();
    if (address) {
      const tile = win.locator('.set-ai .ai-tile', { hasText: 'Connect a Local runner' });
      await tile.locator('.ai-tile-state:not([hidden])').waitFor({ timeout: 15000 });
      await tile.click();
      const pop = page.locator('.dialog', { has: page.locator('.dialog-title', { hasText: 'Connect a Local runner' }) });
      await pop.getByLabel('Runner address').fill(address);
      if (key) await pop.getByLabel('Runner key (optional)').fill(key);
      await pop.getByRole('button', { name: 'Save', exact: true }).click();
      const who = page.locator('.dialog', { has: page.locator('.dialog-title', { hasText: 'Save the Local runner?' }) });
      await who.getByLabel('Your password').fill(this.password);
      await who.getByRole('button', { name: 'Save', exact: true }).click();
      await pop.waitFor({ state: 'detached', timeout: 30000 });
    }
    await sleep(300);
    await this.closeOthers();
  }

  async choose(browserModel) {
    await this.openAssistant();
    const value = browserModel ? `device:${browserModel}` : 'localrunner';
    await this.picker.locator(`option[value="${value}"]:not([disabled])`).waitFor({ state: 'attached', timeout: 30000 });
    await this.picker.selectOption(value);
    if (!browserModel) await this.assistant.locator('.agent-note', { hasText: 'Connected:' }).waitFor({ timeout: 30000 });
  }

  async recover(browserModel) {
    await this.page.reload();
    await this.page.locator('#desktop .item, .lock-gate').first().waitFor({ timeout: 30000 });
    this.moved = 0;
    await this.awake();
    await this.openAssistant();
    await this.choose(browserModel);
  }

  /** Closes every window but the Assistant's; an app asking about unsaved work is told not to keep it. */
  async closeOthers() {
    const page = this.page;
    for (let i = 0; i < 20; i++) {
      const asking = page.locator('.dialog');
      if (await asking.count()) {
        const no = asking.last().getByRole('button', { name: /don.?t save|discard|close without|^no$|^ok$|cancel/i }).first();
        if (await no.count()) await no.click();
        else await page.keyboard.press('Escape');
        await sleep(300);
        continue;
      }
      const other = page.locator('.win:not(:has(.assistant-app))');
      if (!(await other.count())) return;
      await other.last().locator('.win-close').evaluate(el => el.click());
      await sleep(300);
    }
    throw new Error('A window would not close.');
  }

  /** Works on the person's files through the desktop's own file code, as a second tab would. */
  files(job, arg) {
    return this.page.evaluate(async ({ job, arg }) => {
      const load = path => import(new URL(path, location.href).href);
      const config = await (await fetch('storage.json')).json();
      const { FileSystem } = await load('app/fs/fs.js');
      const { ServerStore } = await load('app/store/server-store.js');
      const fs = new FileSystem(new ServerStore(config.api));
      if (job === 'read') {
        const entry = await fs.stat(arg);
        if (!entry) return { exists: false, text: '' };
        return { exists: true, text: entry.kind === 'file' ? new TextDecoder().decode(await fs.readFile(arg)) : '' };
      }
      // reset: the test folders emptied, then the task's own files written.
      const changed = new Set();
      for (const top of ['/Desktop', '/Documents', '/Pictures']) {
        const paths = (await fs.list(top, true)).filter(e => e.name !== 'AI chats' && !e.name.endsWith('.desktop')).map(e => `${top}/${e.name}`);
        if (paths.length) await fs.remove(paths);
        changed.add(top);
      }
      for (const [path, base64] of arg) {
        const parts = path.split('/').filter(Boolean);
        for (let i = 2; i < parts.length; i++) {
          const folder = '/' + parts.slice(0, i).join('/');
          if (!(await fs.exists(folder))) await fs.mkdir(folder);
          changed.add(folder);
        }
        await fs.writeFile(path, Uint8Array.from(atob(base64), c => c.charCodeAt(0)));
      }
      new BroadcastChannel('tomlinos-changes').postMessage([...changed]);
    }, { job, arg });
  }

  /** Opens a setup file on the Desktop, by double-click or with the app named. */
  async openFile(path, app) {
    const page = this.page;
    const before = await page.locator('.win').count();
    const icon = page.locator('#desktop .item', { hasText: path.split('/').pop() }).first();
    await icon.waitFor({ timeout: 15000 });
    if (app) {
      const box = await icon.boundingBox();
      await icon.dispatchEvent('contextmenu', { button: 2, clientX: box.x + 20, clientY: box.y + 20 });
      await page.locator('.menu [role^="menuitem"]', { hasText: 'Open with' }).first().hover();
      await page.locator('.menu [role^="menuitem"]', { hasText: new RegExp(`^\\s*${app}\\s*$`) }).last().click();
    } else await icon.dispatchEvent('dblclick');
    await page.waitForFunction(n => document.querySelectorAll('.win').length > n, before, { timeout: 15000 });
    await sleep(1500);
  }
}

/** Runs one task in a new chat and marks it. */
async function runTask(desk, proxy, task, { timeout, shot }) {
  const page = desk.page;
  await desk.awake();
  await desk.closeOthers();
  await desk.files('reset', Object.entries(task.files ?? {}).map(([path, spec]) => [path, fileBytes(spec).toString('base64')]));
  await sleep(500);
  for (const o of task.open ?? []) await desk.openFile(o.file, o.app);
  await desk.openAssistant();
  const w = desk.assistant;
  const fresh = w.locator('.cbar-tools [data-id="new"], .cbar-tools [aria-label^="New chat"], .cbar-tools [title^="New chat"]').first();
  if (await fresh.isEnabled()) await fresh.click();
  await w.locator('.agent-pane .chat-msg').first().waitFor({ state: 'detached', timeout: 15000 });
  proxy?.take();

  const box = w.getByLabel('Message to the agent');
  await box.fill(task.prompt);
  const started = Date.now();
  await box.press('Enter');

  const pane = w.locator('.agent-pane');
  const foot = pane.locator('.chat-msg.agent .agent-foot:not([role="status"])');
  const failed = pane.locator('.agent-error');
  const cards = [];
  const faults = [];
  let steps = [];
  let timedOut = false;
  for (;;) {
    await desk.awake();
    // An app asking the person something while it saves (a .png cannot keep layers): answered as a person would.
    const asking = page.locator('.dialog');
    if (await asking.count()) {
      const title = (await asking.last().locator('.dialog-title').innerText().catch(() => '')).trim();
      const flat = asking.last().getByRole('button', { name: 'Save flat', exact: true });
      if (await flat.count()) await flat.click();
      else {
        faults.push(`a question came up and was closed: ${title}`);
        await page.keyboard.press('Escape');
      }
      await sleep(300);
      continue;
    }
    const card = pane.locator('.tool-card');
    if (await card.count()) {
      const lines = await card.locator('.tool-card-lines li').evaluateAll(list => list.map(li => ({
        what: li.querySelector('.tool-what')?.textContent ?? '', where: (li.querySelector('.tool-where')?.textContent ?? '').replace(/^ in /, ''),
      })));
      const allowed = cardAllowed(lines, task.allow);
      cards.push({ lines, allowed });
      await desk.front(w);
      await card.locator(allowed ? '.tool-allow' : '.tool-not-now').click();
      await card.waitFor({ state: 'detached', timeout: 10000 });
      continue;
    }
    const now = await pane.locator('.tool-steps:not(.tool-done) li').allInnerTexts().catch(() => []);
    if (now.length > steps.length) steps = now;
    if ((await foot.count()) || (await failed.count())) break;
    if (!timedOut && Date.now() - started > timeout) {
      timedOut = true;
      faults.push(`stopped after ${Math.round(timeout / 1000)} s`);
      await desk.front(w);
      await w.locator('.chat-say').getByRole('button', { name: 'Stop' }).click().catch(() => {});
    }
    if (Date.now() - started > timeout + 60000) throw new Error('no answer and Stop did not end it');
    await sleep(250);
  }
  const seconds = Math.round((Date.now() - started) / 1000);
  const error = (await failed.count()) ? (await failed.first().innerText()).replace(/\s*What happened\?.*$/s, '').trim() : null;
  const answer = (await pane.locator('.chat-msg.agent .chat-text').allInnerTexts()).at(-1) ?? '';
  const footWords = (await foot.count()) ? await foot.last().innerText() : '';
  // An hour's limit on questions to a runner: waited out, and the task run again.
  if (error && /600 questions/.test(error)) {
    console.log('The desktop\'s limit of questions an hour was reached: waiting ten minutes.');
    for (let i = 0; i < 40; i++) {
      await sleep(15000);
      await desk.awake();
    }
    return runTask(desk, proxy, task, { timeout, shot });
  }
  await sleep(500);

  const sent = proxy?.take() ?? [];
  let calls;
  let broken = false;
  let speed;
  if (proxy) {
    const results = Object.assign({}, ...sent.map(s => s.results));
    calls = sent.flatMap(s => s.calls).map(c => ({ name: c.name, args: c.broken ? {} : c.args, result: results[c.id] ?? null, broken: c.broken }));
    broken = calls.some(c => c.broken);
    calls = calls.filter(c => !c.broken);
    const sum = k => sent.reduce((n, s) => n + (s.timings?.[k] ?? 0), 0);
    speed = { turns: sent.length, promptTokens: sum('prompt_n'), promptMs: Math.round(sum('prompt_ms')), cachedTokens: sum('cache_n'), outTokens: sum('predicted_n'), outMs: Math.round(sum('predicted_ms')),
      toolsOffered: sent[0]?.offered.length ?? 0 };
    for (const s of sent) if (s.fault) faults.push(`the runner answered ${s.status}: ${s.fault.slice(0, 200)}`);
  } else {
    // A built-in model: only the tools' names are seen (from the step lines and the line under the answer).
    calls = steps.flatMap(line => {
      const m = /^(?:Looked|Changed|Not done|Could not): ([a-z_, ]+)/.exec(line);
      return m ? m[1].split(',').map(name => ({ name: name.trim(), args: null })) : [];
    });
    for (const name of /tools used: ([a-z_, ]+)/.exec(footWords)?.[1].split(',').map(s => s.trim()) ?? []) if (!calls.some(c => c.name === name)) calls.push({ name, args: null });
    broken = steps.some(line => /^Retrying/.test(line));
    speed = { piecesPerSecond: Number(/([\d.]+) pieces a second/.exec(footWords)?.[1]) || null };
  }
  if (broken) faults.push('a tool call could not be read');
  const dropped = calls.filter(c => c.result === null);
  if (dropped.length) faults.push(`the desktop did not take: ${dropped.map(c => `${c.name} ${JSON.stringify(c.args)}`).join(', ').slice(0, 200)}`);
  // Where a refusal is what the task asks for, the refusal is not a fault.
  for (const line of steps) if (!task.check.refused && /^(Not done|Could not|Stopping)/.test(line)) faults.push(line.slice(0, 200));
  for (const c of cards) if (!c.allowed) faults.push(`chose Not now: ${c.lines.map(l => `${l.what} in ${l.where}`).join(' | ').slice(0, 200)}`);

  const base = { id: task.id, group: task.group, prompt: task.prompt };
  const marks = task.group === 'grade' ? { pass: null, verdict: null, checks: [], eye: null }
    : await evaluate(task, { calls, broken, answer, error, read: path => desk.files('read', path) });
  if (error) faults.push(error.slice(0, 300));
  if (shot) {
    const app = page.locator('.win:not(:has(.assistant-app))').last();
    if (await app.count()) await desk.front(app);
    await page.screenshot({ path: shot });
  }
  return { ...base, ...marks, seconds, answer, foot: footWords, steps, calls, cards, speed, faults };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const { values } = parseArgs({ options: OPTIONS });
    if (values.selftest) {
      values.runs = '1';
      values.out ??= join(ROOT, 'TESTS-2026-MOE', 'selftest');
    }
    const { outDir } = await runKit(values);
    console.log(`Kept in ${outDir}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
