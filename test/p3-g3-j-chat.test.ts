// Chat's Agents tab talks to each AI through one Agent shape (aichat/agent.ts, aichat/agentkinds.ts): ask, stop and how much
// one question may carry. A service (Claude, OpenRouter) and the built-in AI each do as the pane did before.
// Run: node --test test/p3-g3-j-chat.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { OnDeviceAgent, ServiceAgent, SHORT_ANSWER } from '../src/apps/aichat/agentkinds.ts';
import { CLAUDE_MAX_INPUT } from '../src/apps/assistant/claude.ts';
import type { ServiceApi } from '../src/net/service.ts';
import { SYSTEM_PROMPT, type OnDevice } from '../src/apps/assistant/engine.ts';

/** A stand-in for the server's streamed answer: the lines given, then the end (or a wait for Stop). */
function service(lines: Array<Record<string, unknown>>, holdOpen = false): ServiceApi {
  return {
    async stream(_op: string, _body: unknown, onLine: (l: Record<string, unknown>) => void, signal?: AbortSignal) {
      for (const l of lines) onLine(l);
      if (holdOpen) {
        await new Promise((_, reject) => signal!.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }));
      }
      return { unreadable: 0 };
    },
  } as unknown as ServiceApi;
}

const question = [{ role: 'user' as const, content: 'Hello' }];
const done = { done: true, model: 'm', in: 1, out: 1, cost: 0.01, stop: 'end_turn', spent: 1.5, cap: 10 };

test('T-chat-ai-4: a service agent gives the answer, its closing line, and the length-limit note', async () => {
  const agent = new ServiceAgent('claude', service([{ t: 'Hi ' }, { t: 'there' }, done]));
  const seen: string[] = [];
  const r = await agent.ask(question, t => seen.push(t), { short: false, soFar: () => '' });
  assert.deepEqual(seen, ['Hi ', 'Hi there']);
  assert.equal(r.text, 'Hi there');
  assert.equal(r.done?.spent, 1.5);
  assert.equal(r.stopped, false);
  assert.equal(r.note, null);
  assert.equal(await agent.maxInput(), CLAUDE_MAX_INPUT);
  const cut = await new ServiceAgent('openrouter', service([{ t: 'Part' }, { ...done, stop: 'max_tokens' }])).ask(question, () => undefined, { short: false, soFar: () => '' });
  assert.match(cut.note ?? '', /reached the length limit/);
  const broke = await new ServiceAgent('claude', service([{ t: 'Part' }])).ask(question, () => undefined, { short: false, soFar: () => '' });
  assert.match(broke.error ?? '', /broke off/);
  assert.equal(broke.note, null);
});

test('T-chat-ai-4: Stop ends a service answer, keeping what the pane showed', async () => {
  const agent = new ServiceAgent('claude', service([{ t: 'So far' }], true));
  const asked = agent.ask(question, () => undefined, { short: false, soFar: () => 'So far (shown)' });
  await new Promise(resolve => setTimeout(resolve, 5));
  agent.stop();
  const r = await asked;
  assert.equal(r.stopped, true);
  assert.equal(r.text, 'So far (shown)');
  assert.equal(r.error, null);
});

test('T-chat-ai-4: the built-in AI agent: the plain prompt, the answer as written, the short limit and Stop', async () => {
  const calls: Array<{ max: number | undefined; turns: Array<{ role: string; content: string }> }> = [];
  let stops = 0;
  const reply = { text: 'Hello!', tokens: 2, perSecond: 12, looped: false, cut: false };
  const ai = {
    ask: async (turns: Array<{ role: string; content: string }>, onText: (t: string) => void, max?: number) => {
      calls.push({ max, turns });
      onText(reply.text);
      return { ...reply };
    },
    stop: () => void stops++,
  } as unknown as OnDevice;
  const agent = new OnDeviceAgent('device:gemma', ai);
  const chat = await agent.ask(question, () => undefined, { short: false, soFar: () => '' });
  assert.equal(chat.perSecond, 12);
  assert.equal(chat.note, null);
  assert.equal(calls[0].max, undefined);
  assert.deepEqual(calls[0].turns.map(t => t.role), ['system', 'user']);
  assert.ok(calls[0].turns[0].content.startsWith(SYSTEM_PROMPT), 'the plain helper prompt, nothing else');
  reply.text = 'As a fake personality would say, hello.';
  assert.equal((await agent.ask(question, () => undefined, { short: false, soFar: () => '' })).text, reply.text, 'the answer is kept as written');
  calls.splice(1);
  await agent.ask([{ role: 'user', content: 'Summarise' }], () => undefined, { short: true, soFar: () => '' });
  assert.equal(calls[1].max, SHORT_ANSWER);
  reply.looped = true;
  assert.match((await agent.ask(question, () => undefined, { short: false, soFar: () => '' })).note ?? '', /repeating itself/);
  reply.looped = false;
  reply.cut = true;
  assert.match((await agent.ask(question, () => undefined, { short: false, soFar: () => '' })).note ?? '', /Ask it to carry on/);
  agent.stop();
  assert.equal(stops, 1);
});

test('T-chat-ai-4: the pane asks, stops and measures through the agent, with no service or engine calls of its own', () => {
  const pane = readFileSync(new URL('../src/apps/aichat/agentpane.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(pane, /askClaude|trimHistory|ai\.ask\(|CLAUDE_MAX_INPUT/);
  // `system`: the help passages a built-in model's plain answer is sent with (ai/help/), worked out by the pane, asked by the agent.
  assert.match(pane, /const r = await talker\.ask\(turns, show, \{ short: mode === 'short', soFar: \(\) => live\.pending\?\.text \?\? '', system: helpWords \|\| undefined \}\);/);
  assert.match(pane, /stop: \(\) => \{\s*answering\.stopAsked = true;\s*talker\.stop\(\);\s*\}/);
});
