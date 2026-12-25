// W18-P2-3 (Chat walk): Chat's problem line says the latest failure, not the first one it saw.
// Run: node --test test/w18-p2-3-chat-problem-words.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatSession } from '../src/apps/chat/session.ts';

test('W18-P2-3: after a "try again" failure and then a different one, the problem line gives the second one\'s words', async () => {
  const shell = { account: { api: { base: '/api/auth.php' } }, lockChanged: { on() {} } };
  const s = ChatSession.for(shell as never);
  // Keys already loaded: only the state call is made.
  (s as unknown as { starting: Promise<void> }).starting = Promise.resolve();
  const fail: Error[] = [new Error('Chat could not read its files just now. Try again in a moment.'), new Error('A chat file on the server is damaged.')];
  (s as unknown as { api: { call: () => Promise<never> } }).api = { call: () => Promise.reject(fail.shift()) };
  await s.refresh();
  assert.match(s.problem ?? '', /Try again in a moment/);
  await s.refresh();
  assert.equal(s.problem, 'A chat file on the server is damaged.');
});
