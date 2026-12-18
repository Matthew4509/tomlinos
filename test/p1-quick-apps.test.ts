// Chat's message box (one draft per conversation, one send at a time), the Calculator's cap on cells in a sum, and the
// Panel's Today list with an event that began on an earlier day.
// Run: node --test test/p1-quick-apps.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatComposer } from '../src/apps/chat.ts';
import { MAX_SUM_CELLS, emptySheet, parseSheet, sumProblem, type Op } from '../src/apps/calculator/model.ts';
import { dayRows } from '../src/apps/panel.ts';
import type { CalEvent } from '../src/core/ical.ts';

// ---- Chat ----------------------------------------------------------------------------------------------------------

test('Chat: a draft written to one person stays with that conversation and is not left in the box for General', () => {
  const box = { value: '' };
  const composer = new ChatComposer(box);
  composer.switchTo('general', 'dm-sam');
  box.value = 'private words for Sam';
  composer.switchTo('dm-sam', 'general');
  assert.equal(box.value, '', 'General starts with its own (empty) box');
  box.value = 'hello all';
  composer.switchTo('general', 'dm-sam');
  assert.equal(box.value, 'private words for Sam', 'the draft for Sam comes back');
  composer.switchTo('dm-sam', 'general');
  assert.equal(box.value, 'hello all', 'and General keeps its own');
});

test('Chat: a second Enter while a message is still going does not send it again', async () => {
  const box = { value: 'once only' };
  const composer = new ChatComposer(box);
  const sent: string[] = [];
  const waiting: Array<() => void> = [];
  const post = (text: string) => {
    sent.push(text);
    return new Promise<void>(r => void waiting.push(r));
  };
  const first = composer.submit('general', post, () => 'general');
  const second = composer.submit('general', post, () => 'general');
  for (const go of waiting) go();
  await Promise.all([first, second]);
  assert.deepEqual(sent, ['once only']);
  assert.equal(box.value, '');
});

test('Chat: words typed while a message is on its way are kept; a move to another conversation keeps that box', async () => {
  const box = { value: 'first' };
  const composer = new ChatComposer(box);
  let release = () => {};
  const post = () => new Promise<void>(r => (release = r));
  const going = composer.submit('general', post, () => 'general');
  box.value = 'first and more';
  release();
  await going;
  assert.equal(box.value, 'first and more', 'text typed during the send is not wiped');

  // Sent from General, then moved to Sam before it finished: Sam's box is left alone, and General's sent words go.
  box.value = 'to everyone';
  let where = 'general';
  const again = composer.submit('general', post, () => where);
  composer.switchTo('general', 'dm-sam');
  where = 'dm-sam';
  box.value = 'for Sam';
  release();
  await again;
  assert.equal(box.value, 'for Sam');
  composer.switchTo('dm-sam', 'general');
  assert.equal(box.value, '', 'the sent message is not put back as a draft in General');
});

test('Chat: a send that fails keeps the words in the box and lets the next try go', async () => {
  const box = { value: 'try me' };
  const composer = new ChatComposer(box);
  await assert.rejects(composer.submit('general', () => Promise.reject(new Error('offline')), () => 'general'), /offline/);
  assert.equal(box.value, 'try me');
  const sent: string[] = [];
  await composer.submit('general', async t => void sent.push(t), () => 'general');
  assert.deepEqual(sent, ['try me']);
});

// ---- Calculator ----------------------------------------------------------------------------------------------------

const bigSum = (cells: number) => {
  const refs = Array.from({ length: cells }, (_, i) => (i % 2 ? 'B' : 'A') + String(Math.floor(i / 2) + 1));
  const ops: Op[] = Array.from({ length: cells - 1 }, () => '+');
  return { refs, ops };
};

test('Calculator: a sum of more cells than a saved sheet keeps is refused when it is made, in plain words', () => {
  const data = emptySheet(200);
  assert.equal(MAX_SUM_CELLS, 100);
  assert.equal(sumProblem(data, 'R1', bigSum(MAX_SUM_CELLS)), null, 'the most cells allowed is fine');
  assert.match(sumProblem(data, 'R1', bigSum(MAX_SUM_CELLS + 1)) ?? '', /at most 100 cells/);
});

test('Calculator: a sum of the most cells allowed comes back when the sheet is opened again', () => {
  const data = emptySheet(200);
  data.sums.R1 = bigSum(MAX_SUM_CELLS);
  assert.deepEqual(parseSheet(JSON.stringify(data)).sums.R1, data.sums.R1);
});

// ---- Panel ---------------------------------------------------------------------------------------------------------

const ev = (over: Partial<CalEvent>): CalEvent => ({ uid: 'x', title: 'X', date: '2026-11-02', start: '09:00', end: '10:00', notes: '', repeat: 'none', remind: -1, ...over });

test('Panel: a three-day event is on the Today list on its second and last days, not only its first', () => {
  const trip = ev({ uid: 'trip', title: 'Trip', start: '', end: '', endDate: '2026-11-04' });
  for (const day of ['2026-11-02', '2026-11-03', '2026-11-04']) {
    assert.deepEqual(dayRows([trip], day, new Date(2026, 10, 3, 12, 0)).map(r => r.event.title), ['Trip'], day);
  }
  assert.equal(dayRows([trip], '2026-11-05', new Date(2026, 10, 5, 12, 0)).length, 0);
});

test('Panel: a timed event that began yesterday is on now, not "in N min" against today\'s clock', () => {
  const course = ev({ uid: 'c', title: 'Course', start: '14:00', end: '12:00', endDate: '2026-11-04' });
  const [row] = dayRows([course], '2026-11-03', new Date(2026, 10, 3, 13, 0));
  assert.equal(row.event.title, 'Course');
  assert.equal(row.live, true, 'it started yesterday at 14:00 and ends tomorrow');
  assert.equal(row.done, false);
  const [last] = dayRows([course], '2026-11-04', new Date(2026, 10, 4, 12, 30));
  assert.equal(last.live, false);
  assert.equal(last.done, true, 'over at 12:00 on its last day');
});
