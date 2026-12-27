// The "your own key" pop-ups of Settings › AI (Claude and OpenRouter) are one builder (assistant/keytile.ts,
// keyedProvider): the same tile, key box, monthly limit, Save, Use and Remove my key, with only each service's words
// and model picker its own. Built on the stand-in page (test/dom-stand-in.ts), with the server and the pop-up faked.
// Run: node --test test/p3-g3-g-chat-ai.test.ts
import { StandInElement } from './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const page = globalThis as Record<string, unknown>;
for (const name of ['Node', 'Element', 'HTMLElement']) page[name] ??= StandInElement;
// Boxes start empty, as on a page.
Object.defineProperty(StandInElement.prototype, 'value', {
  get(this: { typed?: string }) { return this.typed ?? ''; },
  set(this: { typed?: string }, v: string) { this.typed = v; },
  configurable: true,
});

const { claudeSection } = await import('../src/apps/assistant/claude.ts');
const { openRouterSection } = await import('../src/apps/assistant/openrouter.ts');
type Api = import('../src/net/service.ts').ServiceApi;
type Dialogs = import('../src/shell/dialogs.ts').DialogLayer;

/** A server that answers from `answers` and keeps every call. */
function fakeApi(answers: Record<string, (body: unknown) => unknown>) {
  const calls: Array<{ op: string; body: unknown }> = [];
  const api = {
    async call(op: string, options: { body?: unknown } = {}) {
      calls.push({ op, body: options.body });
      const answer = answers[op];
      if (!answer) throw new Error(`no ${op}`);
      return answer(options.body);
    },
  } as unknown as Api;
  return { api, calls };
}
/** A pop-up that gives these answers in turn, and lets the test type into it before each. */
function fakeDialogs(steps: Array<{ answer: string; before?: (body: StandInElement) => void }>) {
  const seen: Array<{ title: string; buttons: string[]; message: string }> = [];
  const dialogs = {
    async ask(options: { title: string; body: StandInElement; buttons: Array<{ label: string }> }) {
      const step = steps.shift();
      if (!step) return 'cancel';
      step.before?.(options.body);
      seen.push({ title: options.title, buttons: options.buttons.map(b => b.label), message: options.body.querySelector('.ai-cloud-msg')!.textContent });
      return step.answer;
    },
    async confirm() {
      return true;
    },
  } as unknown as Dialogs;
  return { dialogs, seen };
}
const input = (body: StandInElement, label: string) => body.querySelector(`[aria-label="${label}"]`) as unknown as HTMLInputElement;
const settled = () => new Promise(r => setTimeout(r, 0));

const claudeSaved = { hasKey: true, hint: 'abcd', model: 'c1', models: [{ id: 'c1', name: 'Claude One', in: 3, out: 15, note: 'fast' }], cap: 5, spent: 1.25, month: '2026-01', maxOutput: 1000 };

test('Claude: the tile and the saved line say the model and the spend; Save sends the key, model and limit once', async () => {
  let saved = { ...claudeSaved };
  const { api, calls } = fakeApi({ settings: () => saved, save: body => {
    saved = { ...saved, hint: 'wxyz' };
    return body;
  } });
  const { dialogs, seen } = fakeDialogs([{ answer: 'save', before: body => {
    input(body, 'Anthropic API key').value = 'sk-ant-new';
    input(body, 'Claude model').value = 'c1';
    input(body, 'Monthly limit in US dollars').value = '5';
  } }]);
  const section = claudeSection(api, dialogs, new AbortController().signal, () => {});
  await section.refresh();
  const tile = section.el as unknown as StandInElement;
  assert.equal(tile.querySelector('.ai-tile-detail')!.textContent, 'Claude One · $1.25 of your $5.00 limit used this month');
  tile.click();
  await settled();
  await settled();
  assert.deepEqual(seen[0], { title: 'Connect Claude', buttons: ['Save', 'Use Claude', 'Cancel'], message: '' });
  assert.deepEqual(calls.find(c => c.op === 'save')?.body, { key: 'sk-ant-new', model: 'c1', cap: '5' });
  assert.equal(section.settings()?.hint, 'wxyz', 'read again after saving');
});

test('a refused save opens the pop-up again with the reason; Use keeps a change first', async () => {
  let tries = 0;
  const used: unknown[] = [];
  const { api } = fakeApi({ settings: () => claudeSaved, save: () => {
    if (++tries === 1) throw new Error('That key was refused.');
    return {};
  } });
  const { dialogs, seen } = fakeDialogs([
    { answer: 'save', before: body => (input(body, 'Anthropic API key').value = 'sk-ant-bad') },
    { answer: 'use', before: body => {
      input(body, 'Claude model').value = 'c1';
      input(body, 'Monthly limit in US dollars').value = '5';
    } },
  ]);
  const section = claudeSection(api, dialogs, new AbortController().signal, s => used.push(s));
  await section.refresh();
  (section.el as unknown as StandInElement).click();
  for (let i = 0; i < 6; i++) await settled();
  assert.equal(seen.length, 2);
  assert.match(seen[1].message, /refused/);
  assert.equal(tries, 2, 'Use saved the key still in the box first');
  assert.equal(used.length, 1);
});

test('OpenRouter: Use with no model chosen says to choose one first, and nothing is saved when nothing changed', async () => {
  const saved = { hasKey: true, hint: 'abcd', model: '', modelName: '', cap: 2, spent: 0, month: '2026-01', maxOutput: 1000 };
  const used: unknown[] = [];
  const { api, calls } = fakeApi({ settings: () => saved, models: () => ({ models: [] }), save: () => ({}) });
  const { dialogs, seen } = fakeDialogs([
    { answer: 'use', before: body => (input(body, 'Monthly limit in US dollars').value = '2') },
    { answer: 'cancel' },
  ]);
  const section = openRouterSection(api, dialogs, new AbortController().signal, s => used.push(s));
  await section.refresh();
  const tile = section.el as unknown as StandInElement;
  assert.equal(tile.querySelector('.ai-tile-detail')!.textContent, 'no model chosen yet · $0.00 of your $2.00 limit used this month');
  tile.click();
  for (let i = 0; i < 6; i++) await settled();
  assert.equal(seen[0].title, 'Connect OpenRouter');
  assert.deepEqual(seen[0].buttons, ['Save', 'Use OpenRouter', 'Cancel']);
  assert.equal(seen[1].message, 'Choose a model first, then Use OpenRouter.');
  assert.equal(used.length, 0);
  assert.equal(calls.filter(c => c.op === 'save').length, 0, 'nothing changed, nothing saved');
});

test('an agent id is read and written in one place: a model on this device, or a service', async () => {
  const { agentId, deviceAgent, deviceModel, isCloud, isDevice, serviceName } = await import('../src/apps/aichat/agent.ts');
  assert.equal(deviceAgent('gemma'), 'device:gemma');
  assert.equal(deviceModel('device:gemma'), 'gemma');
  assert.equal(deviceModel('claude'), null);
  assert.equal(deviceModel(null), null);
  assert.ok(isCloud('openrouter') && !isCloud('device:x') && !isCloud(''));
  assert.ok(isDevice('device:x') && !isDevice('claude'));
  assert.equal(agentId('claude'), 'claude');
  assert.equal(agentId('device:x'), 'device:x');
  assert.equal(agentId('something'), null);
  assert.equal(serviceName('claude'), 'Claude');
  assert.equal(serviceName('openrouter'), 'OpenRouter');
});
