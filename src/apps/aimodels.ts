// Find AI models: search Hugging Face for more on-device models and add them to your own list, which Chat › Agents
// then offers beside the built-in ones. At the top: the bigger mixture-of-experts models tested on a Local runner
// (highly recommended, each with a link to its files), then "Recommended for this computer", the group of well-known
// models for the kind of computer this is (See more shows the others; assistant/suggest.ts), each with the graphics
// memory it needs and an Add button. Most popular and Made to use tools are quick searches. The person types words and narrows with
// drop-downs (size, kind of compression, order); results are the models the built-in engine can run (assistant/
// hfsearch.ts has the rule). An added model is fetched from Hugging Face by this browser when started; it is never
// saved on the server (the owner's Save is for the built-in models only).
import { h, on } from '../core/dom.ts';
import { infoTip } from '../shell/infotip.ts';
import { formatSize } from '../core/format.ts';
import { gpuFacts, hasHalfPrecision } from '../core/gpu.ts';
import type { AppDef } from '../shell/types.ts';
import { APPS } from './catalog.ts';
import { pickBuild, recommendedGroup, RUNNER_PICKS, runnerSearch, SUGGESTED } from './assistant/suggest.ts';
import {
  describe, HF, isBuiltIn, KIND_FILTERS, passes, readMyModels, searchHF, SIZE_FILTERS, SORTS, TOOL_FILTERS, toMyModel, changeMyModels, usesTools,
  type Filters, type Found, type Listed, type MyModel,
} from './assistant/hfsearch.ts';

/** Results shown at a time; "Show more" reads the next ones. */
const PAGE = 12;
/** Repositories read at once (each is two small requests to Hugging Face). */
const AT_ONCE = 6;
/** The most repositories one Search or Show more reads (about twice as many requests); the next press reads on. */
const MOST_PER_PRESS = 48;
/** How long a repository that could not be read is remembered as unreadable (a lost connection must not stick). */
const UNREADABLE_MS = 30_000;

/**
 * Keeps what was read about each repository (by its name), so a filter change or a new search does not ask Hugging
 * Face again. One that could not be read is asked again after a short while.
 */
export function describeCache(read: (item: Listed) => Promise<Found & { stopped?: boolean }>, now: () => number = Date.now) {
  const kept = new Map<string, { at: number; found: Promise<Found & { stopped?: boolean }> }>();
  return async (item: Listed): Promise<Found> => {
    let hit = kept.get(item.repo);
    // A read that was stopped (a newer search began) says nothing about the repository: it is read again.
    if (hit && ((await hit.found).stopped || ((await hit.found).unreadable && now() - hit.at > UNREADABLE_MS))) hit = undefined;
    if (!hit) {
      hit = { at: now(), found: read(item) };
      kept.set(item.repo, hit);
    }
    // The counts come from the newest listing.
    return { ...(await hit.found), downloads: item.downloads, likes: item.likes, updated: item.updated };
  };
}

/**
 * Runs one search and hands back its answer, or its failure, only if no newer search started while it ran (null
 * then): an older search that answers late must not replace the newer one's list or status.
 */
export async function newestOnly<T>(mine: number, current: () => number, work: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown } | null> {
  let answer: { ok: true; value: T } | { ok: false; error: unknown };
  try {
    answer = { ok: true, value: await work() };
  } catch (error) {
    answer = { ok: false, error };
  }
  return mine === current() ? answer : null;
}

/** The words for a search that failed. The browser's own words for a lost connection ("Failed to fetch") mean nothing to most people. */
export function searchFailure(error: unknown): string {
  // fetch() fails with a TypeError only when no answer came back at all (offline, or the site could not be reached).
  if (error instanceof TypeError) return 'No connection. Check the internet and try again.';
  return error instanceof Error ? error.message : 'The search did not work.';
}

export const aiModelsApp: AppDef = {
  ...APPS.aimodels,
  async launch(app) {
    const { shell, signal } = app;
    app.root.classList.add('aim');
    let mine: MyModel[];
    try {
      mine = await readMyModels(shell.fs, true);
    } catch (error) {
      await shell.report('Could not read your saved models', error);
      app.close();
      return;
    }

    const query = h('input', { type: 'search', class: 'field aim-query', placeholder: 'Model name, e.g. gemma, qwen, llama, uncensored', 'aria-label': 'Search Hugging Face', spellcheck: false, autocomplete: 'off' });
    const select = <T extends { id: string; label: string }>(label: string, options: readonly T[]) =>
      h('select', { class: 'field aim-filter', 'aria-label': label }, ...options.map(o => h('option', { value: o.id }, o.label)));
    const size = select('Model size', SIZE_FILTERS);
    const kind = select('Kind of model', KIND_FILTERS);
    const sort = select('Order', SORTS);
    const tools = select('Tools', TOOL_FILTERS);
    size.value = '2';
    const go = h('button', { type: 'submit', class: 'btn primary' }, 'Search');
    const form = h('form', { class: 'aim-bar' }, query, go, h('label', { class: 'aim-lab' }, 'Size ', size), h('label', { class: 'aim-lab' }, 'Kind ', kind), h('label', { class: 'aim-lab' }, 'Tools ', tools), h('label', { class: 'aim-lab' }, 'Order ', sort));
    const mineBox = h('div', { class: 'aim-mine' });
    const startBox = h('div', { class: 'aim-start' });
    const runnerBox = h('div', { class: 'aim-start' });
    // The group for this computer is shown; See more opens the others. The device is read once, as the window opens.
    let forHere = recommendedGroup(null);
    let seeAll = false;
    const seeMore = h('button', { type: 'button', class: 'btn' }, 'See more');
    on(seeMore, 'click', () => {
      seeAll = !seeAll;
      paintStart();
    }, signal);
    // A phone or tablet, or a browser with no WebGPU, gets the small ones (assistant/suggest.ts recommendedGroup).
    void gpuFacts().then(gpu => {
      if (signal.aborted) return;
      forHere = recommendedGroup({ phone: /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent), webgpu: !!gpu });
      paintStart();
    }, () => undefined);
    const popular = h('button', { type: 'button', class: 'btn' }, 'Most popular');
    const toolMade = h('button', { type: 'button', class: 'btn' }, 'Made to use tools');
    // Half precision (newer graphics chips) takes the smaller, quicker builds; older chips the ones that run everywhere.
    // The window shows at once with the builds that run everywhere, and changes them if the chip says it can.
    let halfPrecision = false;
    void hasHalfPrecision().then(half => {
      if (!half || signal.aborted) return;
      halfPrecision = true;
      paintStart();
    });
    const results = h('div', { class: 'aim-results', role: 'list', 'aria-label': 'Models found' });
    const more = h('button', { type: 'button', class: 'btn', hidden: true }, 'Show more');
    const status = h('div', { class: 'statusbar', role: 'status' });
    app.root.append(
      form,
      h('div', { class: 'aim-body' },
        h('p', { class: 'hint aim-warn' }, 'These models are made by other people, and TOMLIN OS checks only that it can run one. Read a model\'s card (its licence, and whether it is made for chat) before you add it. ', infoTip('models from Hugging Face', 'TOMLIN OS does not check what a model says or how good it is. An added model downloads from Hugging Face into this browser when you start it.')),
        h('div', { class: 'aim-quick' }, 'Show on Hugging Face: ', popular, toolMade),
        h('h2', { class: 'aim-head' }, 'Highly recommended: bigger models on a Local runner ', infoTip('bigger models on a Local runner', 'These run in llama-server on a PC of yours with 32 GB of memory, no graphics card needed, and TOMLIN OS reaches them as the Local runner (Settings › AI). Each uses only 2 or 3 billion of its parameters for each word, so it is quick for its size, and far better at using tools than the small models above. Start llama-server with the file and --jinja, for example: llama-server -m <file>.gguf --jinja -c 16384')),
        h('p', { class: 'hint' }, 'Tested in TOMLIN OS on 8 jobs (files, CAD Draft, Photo Editor, Write, Spreadsheet) on a 4-core processor alone.'),
        runnerBox,
        h('h2', { class: 'aim-head' }, 'Recommended for this computer ', infoTip('recommended for this computer', 'Models that run in this browser on its graphics chip. A smaller model answers sooner; a larger one answers better but needs more graphics memory. See more shows the ones for other kinds of computer.')),
        startBox,
        h('h2', { class: 'aim-head' }, 'My models'), mineBox,
        h('h2', { class: 'aim-head' }, 'Found on Hugging Face'), results, more),
      status,
    );

    function paintMine(): void {
      mineBox.replaceChildren(...(mine.length ? mine.map(m => {
        const remove = h('button', { type: 'button', class: 'btn' }, 'Remove');
        on(remove, 'click', async () => {
          await save(list => list.filter(x => x.id !== m.id), `${m.name} was taken off your list.`);
        }, signal);
        return h('div', { class: 'aim-row', role: 'listitem' },
          h('div', { class: 'aim-main' }, h('strong', {}, m.name), h('span', { class: 'aim-meta' }, `uploaded by ${m.uploader} · ${formatSize(m.bytes)} · ${m.quant} · about ${(m.vram / 1024).toFixed(1)} GB of graphics memory`)),
          cardLink(m.repo), remove);
      }) : [h('p', { class: 'hint' }, 'None yet. Search below and press Add; the model then shows in Chat › Agents.')]));
    }

    /** One change, made on the list as kept now (another window may have added to it), and the list shown again. */
    async function save(apply: (list: MyModel[]) => MyModel[], done: string): Promise<void> {
      try {
        mine = await changeMyModels(shell.fs, apply);
        status.textContent = done;
      } catch (error) {
        await shell.report('Could not save your list of models', error);
      }
      paintMine();
      paintStart();
      repaintResults();
    }

    function paintRunner(): void {
      runnerBox.replaceChildren(...RUNNER_PICKS.map(p => h('div', { class: 'aim-row', role: 'listitem' },
        h('div', { class: 'aim-main' },
          h('strong', {}, `${p.name} by ${p.maker}`, h('span', { class: 'aim-tag' }, 'highly recommended')),
          h('span', { class: 'aim-meta' }, `mixture of experts: ${p.active}B of ${p.total}B used a word · ${p.file} · ${p.gb} GB · passed ${p.firstTry} of 8 tests${p.passed > p.firstTry ? ` (${p.passed} once the failed ones were run again)` : ''} · writes about ${p.write} tokens a second on a processor alone`)),
        h('a', { class: 'btn', href: runnerSearch(p), target: '_blank', rel: 'noopener noreferrer', title: 'Opens Hugging Face\'s list of its GGUF files in a new browser tab' }, 'Find the file'))));
    }

    function paintStart(): void {
      const groups = SUGGESTED.map((group, i) => ({ group, i })).filter(g => seeAll || g.i === forHere);
      seeMore.textContent = seeAll ? 'See fewer' : 'See more';
      startBox.replaceChildren(...groups.map(({ group, i }) => h('div', { class: 'aim-group' },
        h('h3', { class: 'aim-group-head' }, group.title, h('span', { class: 'aim-spec' }, ` (${group.spec})`), i === forHere ? h('span', { class: 'aim-tag' }, 'for this computer') : null),
        ...group.models.map(m => pickBuild(m, halfPrecision)).filter(m => !!m).map(m => {
          const have = mine.some(x => x.repo === m.repo);
          const add = h('button', { type: 'button', class: 'btn primary', disabled: have || m.builtIn }, m.builtIn ? 'Built in' : have ? 'Added' : 'Add');
          on(add, 'click', async () => {
            add.disabled = true;
            status.textContent = `Reading ${m.name}'s details from Hugging Face...`;
            const found = await describe({ repo: m.repo, downloads: 0, likes: 0, updated: '' });
            const row = toMyModel(found);
            if (!row) {
              status.textContent = `${m.name} could not be read from Hugging Face just now, or TOMLIN OS's engine cannot run it. Try again in a minute.`;
              add.disabled = false;
              return;
            }
            if (mine.some(x => x.repo === row.repo)) return;
            await save(list => [...list.filter(x => x.repo !== row.repo), row], `${m.name} was added. Choose it in Chat › Agents.`);
          }, signal);
          return h('div', { class: 'aim-row', role: 'listitem' },
            h('div', { class: 'aim-main' },
              h('strong', {}, `${m.name} by ${m.maker}`),
              h('span', { class: 'aim-meta' }, `about ${(m.vram / 1024).toFixed(1)} GB of graphics memory · ${m.quant}${m.builtIn ? ' · already in TOMLIN OS' : ''}`)),
            cardLink(m.repo), add);
        }))), seeMore);
    }

    const cardLink = (repo: string) => h('a', { class: 'btn', href: `${HF}/${repo}`, target: '_blank', rel: 'noopener noreferrer', title: 'Opens the model\'s page on Hugging Face in a new browser tab' }, 'Model card');

    // ---- The search ----
    let listed: Listed[] = [];
    let next = 0;
    let shown: Found[] = [];
    /** Every repository read for this search, in its order, before the filters. */
    let read: Found[] = [];
    let run = 0;
    // Stops the requests of a search that a newer one (or closing the window) replaced, not only its repaint.
    let requests = new AbortController();
    signal.addEventListener('abort', () => requests.abort(), { once: true });
    /** A page of results is being read now (for the newest search). */
    let filling = false;
    // A read cut short by a newer search is marked, so the cache never keeps it as "could not be read".
    const details = describeCache(async item => {
      const stop = requests.signal;
      const found = await describe(item, fetch, stop);
      return stop.aborted ? { ...found, stopped: true } : found;
    });
    const filters = (): Filters => ({ size: size.value as Filters['size'], kind: kind.value as Filters['kind'], tools: tools.value as Filters['tools'], sort: sort.value as Filters['sort'] });

    function resultRow(m: Found): HTMLElement {
      const have = mine.some(x => x.repo === m.repo);
      const builtIn = isBuiltIn(m.repo);
      const add = h('button', { type: 'button', class: 'btn primary', disabled: have || builtIn || !m.lib }, have ? 'Added' : builtIn ? 'Built in' : 'Add');
      on(add, 'click', async () => {
        const row = toMyModel(m);
        if (!row || mine.some(x => x.repo === m.repo)) return;
        await save(list => [...list.filter(x => x.repo !== row.repo), row], `${m.name} was added. Choose it in Chat › Agents.`);
      }, signal);
      const why = m.unreadable ? 'Its details could not be read from Hugging Face (offline?), so it cannot be added now. Search again to retry.'
        : !m.lib ? 'TOMLIN OS\'s engine has no program for this kind of model, so it cannot start here.' : builtIn ? 'This is one of the built-in models already.' : '';
      return h('div', { class: 'aim-row', role: 'listitem' },
        h('div', { class: 'aim-main' },
          h('strong', {}, m.name),
          h('span', { class: 'aim-meta' }, [
            `uploaded by ${m.uploader}`,
            m.bytes ? formatSize(m.bytes) : 'size not listed',
            m.quant || 'kind not listed',
            m.lib ? `about ${(m.lib.vram / 1024).toFixed(1)} GB of graphics memory` : '',
            `${m.downloads.toLocaleString()} downloads`,
            usesTools(m.repo) ? 'made to use tools' : '',
          ].filter(Boolean).join(' · ')),
          why ? h('span', { class: 'aim-why' }, why) : null),
        cardLink(m.repo), add);
    }

    function repaintResults(): void {
      results.replaceChildren(...shown.map(resultRow));
    }

    /** Reads repositories until another page of results passes the filters, or the list runs out. */
    async function fill(mineRun: number): Promise<void> {
      filling = true;
      try {
        await fillPage(mineRun);
      } finally {
        if (mineRun === run) filling = false;
      }
    }

    async function fillPage(mineRun: number): Promise<void> {
      more.hidden = true;
      const want = shown.length + PAGE;
      const stopAt = next + MOST_PER_PRESS;
      while (shown.length < want && next < listed.length && next < stopAt) {
        const batch = listed.slice(next, Math.min(next + AT_ONCE, stopAt));
        next += batch.length;
        status.textContent = `Reading the models' details: ${next} of ${listed.length} found...`;
        const got = await Promise.all(batch.map(details));
        if (mineRun !== run || signal.aborted) return;
        read.push(...got);
        const f = filters();
        // Those the engine cannot run are still listed, with the reason, so none silently vanish.
        shown.push(...got.filter(m => passes(m, f)));
        repaintResults();
      }
      const runnable = shown.filter(m => m.lib).length;
      status.textContent = listed.length
        ? `${shown.length} shown (${runnable} can start in TOMLIN OS), ${listed.length - next} more not read yet.${next < listed.length ? ' Show more reads on.' : ''}`
        : 'Nothing found. Try other words, or "Any size".';
      if (!shown.length && next >= listed.length && listed.length) status.textContent = `None of the ${listed.length} found match the filters. Try a larger size or "Any kind".`;
      more.hidden = next >= listed.length;
    }

    async function search(): Promise<void> {
      const mineRun = ++run;
      requests.abort();
      requests = new AbortController();
      filling = false;
      shown = [];
      read = [];
      next = 0;
      results.replaceChildren();
      status.textContent = 'Searching Hugging Face...';
      const got = await newestOnly(mineRun, () => run, () => searchHF(query.value, filters().sort, fetch, requests.signal));
      if (!got) return; // a newer search fills the list and the status
      if (!got.ok) {
        status.textContent = searchFailure(got.error);
        return;
      }
      listed = got.value;
      await fill(mineRun);
    }

    on(form, 'submit', (e: SubmitEvent) => {
      e.preventDefault();
      void search();
    }, signal);
    // Size and kind are judged from what was read, so a change filters that again; a new order is a new search.
    // A read still going on carries on with the new filters (it looks at them after each batch).
    const refilter = () => {
      if (!listed.length) return void search();
      const f = filters();
      shown = read.filter(m => passes(m, f));
      repaintResults();
      if (!filling) void fill(run);
    };
    for (const s of [size, kind, tools]) on(s, 'change', refilter, signal);
    // The two quick lists: the most downloaded of all, and those made to use tools; both are searches with no words.
    const quick = (onlyTools: boolean) => {
      query.value = '';
      sort.value = 'downloads';
      size.value = 'any';
      tools.value = onlyTools ? 'yes' : 'any';
      void search();
      results.scrollIntoView({ block: 'start' });
    };
    on(popular, 'click', () => quick(false), signal);
    on(toolMade, 'click', () => quick(true), signal);
    on(sort, 'change', () => void search(), signal);
    on(more, 'click', () => void fill(run), signal);

    paintMine();
    paintRunner();
    paintStart();
    status.textContent = 'Type a name (or nothing, for the most downloaded) and press Search.';
    query.focus();
  },
};
