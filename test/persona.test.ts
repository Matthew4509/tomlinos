// The built-in AI's character (src/apps/assistant/persona.ts): Gemma talks like a person, helps with anything, keeps her
// files hidden, remembers what she is asked to, and drops asides. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  addFacts, DEFAULT_MEMORY, MEMORY_MAX, DEFAULT_PROFILE, DEFAULT_STORY, inHerOwnWords, jobAsked, memoryLines, MEMORY_PATH, nameFrom, personaSystem, personaTurns,
  PROFILE_MAX, PROFILE_PATH, rememberFrom, STORY_PATH, storyFor, storyParts, stripNotes, withAges,
} from '../src/apps/assistant/persona.ts';
import { jobPrompt, systemPrompt } from '../src/apps/assistant/engine.ts';

const NOW = new Date(2026, 8, 30, 12);

test('her character: Gemma, talks like a person, helps with anything, has fun, no lectures', () => {
  const text = withAges(stripNotes(DEFAULT_PROFILE), NOW);
  assert.equal(nameFrom(DEFAULT_PROFILE), 'Gemma');
  for (const words of ['You are Gemma, 35', 'say hi back', 'what they are up to', 'You help with anything', 'no lectures and no warnings', 'flirt back', 'No lists of options, no remarks in brackets', 'Never say "as an AI"', 'only when they fit']) {
    assert.ok(text.includes(words), words);
  }
  assert.ok(text.length <= PROFILE_MAX, `short enough for a small model (${text.length} letters)`);
  assert.ok(!/\b(role|pretend|persona)\b/i.test(text), 'no words that make a small model talk about her instead of as her');
});

test('nothing in her character or story sets levels of adult talk', () => {
  for (const text of [DEFAULT_PROFILE, DEFAULT_STORY, DEFAULT_MEMORY]) {
    assert.ok(!/\b(dirty talk|explicit|nudes?|sexual|18 or over|trust meter|horny)\b/i.test(text));
  }
});

test('her instructions: character, who she talks to, what she knows, and the date last, as background', () => {
  const memory = addFacts(DEFAULT_MEMORY, ['Drives a forklift, 4 years']);
  const s = personaSystem(DEFAULT_PROFILE, memory, 'Matt', NOW);
  assert.match(s, /You are Gemma, 35\./);
  assert.match(s, /The person you are talking with is Matt\./);
  assert.match(s, /- Drives a forklift, 4 years/);
  assert.match(s, /\(For reference, mention it only if asked: today is Wednesday,? 30 September 2026\.\)$/);
  assert.ok(!personaSystem(DEFAULT_PROFILE, DEFAULT_MEMORY, '', NOW).includes('What you know about them'), 'no memory, no heading');
});

test('her memory file says how much of it she reads, and she reads the newest lines up to that', () => {
  assert.match(DEFAULT_MEMORY, new RegExp(`newest lines, up to ${MEMORY_MAX.toLocaleString('en-GB')} letters`));
  const facts = Array.from({ length: 40 }, (_, i) => `Fact number ${i} about them, long enough to count for something`);
  const s = personaSystem(DEFAULT_PROFILE, addFacts(DEFAULT_MEMORY, facts), 'Matt', NOW);
  assert.ok(s.includes('Fact number 39 about'), 'the newest is read');
  assert.ok(!s.includes('Fact number 0 about'), 'the oldest, past the limit, is not');
});

test('"remember ..." becomes a fact about them', () => {
  assert.equal(rememberFrom('remember that my sister is called Kate'), 'their sister is called Kate');
  assert.equal(rememberFrom("Please remember I'm vegetarian."), "they're vegetarian");
  assert.equal(rememberFrom('Remember: I work nights'), null, 'too odd a shape is left alone rather than guessed');
  assert.equal(rememberFrom('do you remember when we talked about Rome?'), null, 'a question about the past is not a fact');
  assert.equal(rememberFrom('hi there'), null);
  assert.equal(rememberFrom('remember me'), null);
});

test('an aside in brackets, and talk about her rather than as her, are dropped', () => {
  assert.equal(inHerOwnWords("Hey Matt! Whatcha been up to?\n\n(I'm just popping in, like a hidden gem at a street food stall!)"), 'Hey Matt! Whatcha been up to?');
  assert.equal(inHerOwnWords('A fake personality would say hello back. Hey you! How was work?'), 'Hey you! How was work?');
  assert.equal(inHerOwnWords('As Gemma, I would say: "Hi! Missed you."'), 'Hi! Missed you.');
  assert.equal(inHerOwnWords('I love tacos (the crunchy ones) most.'), 'I love tacos (the crunchy ones) most.', 'brackets inside a sentence stay');
  assert.equal(inHerOwnWords('(just this)'), '(just this)', 'when nothing else is left, the answer stays as it came');
});

test('ordinary sentences about a character or a personality stay; talk about how her persona would answer goes', () => {
  for (const kept of [
    'Here is your story opening. The character would open the old door slowly. Behind it was rain.',
    'The character will be escaped in the string, so use a backslash.',
    'Your personality might suit a quiet job. My personality could be described as nosy!',
    'In the next scene, this character could hide in the barn.',
  ]) assert.equal(inHerOwnWords(kept), kept);
  assert.equal(inHerOwnWords('The persona would greet you warmly. Hey you! How was work?'), 'Hey you! How was work?');
  assert.equal(inHerOwnWords('This personality might say something cheeky. Hey! Long day?'), 'Hey! Long day?');
  assert.equal(inHerOwnWords('My character would probably reply with a joke. Ha, you again!'), 'Ha, you again!');
  assert.equal(inHerOwnWords('The character would say hi back. Hi back!'), 'Hi back!');
});

test('quotes are taken off only when they wrap the whole reply, not when it starts and ends with two different quotes', () => {
  assert.equal(inHerOwnWords('"Hi! Missed you."'), 'Hi! Missed you.');
  assert.equal(inHerOwnWords('“Hi! Missed you.”'), 'Hi! Missed you.');
  assert.equal(inHerOwnWords('"Tacos," she said, "are the best."'), '"Tacos," she said, "are the best."');
  assert.equal(inHerOwnWords('"Home" is where the "heart" is'), '"Home" is where the "heart" is');
});

test('her story: found out a part at a time, under her name', () => {
  assert.deepEqual(storyParts(DEFAULT_STORY).map(p => p.title), ['Always', 'Family', 'Growing up', 'Home now', 'Food', 'Work', 'Birthday']);
  assert.match(storyFor(DEFAULT_STORY, 'hello', NOW), /everyone calls you Gemma/);
  assert.ok(!storyFor(DEFAULT_STORY, 'hello', NOW).includes('jeepney'), 'nothing more until asked');
  assert.match(storyFor(DEFAULT_STORY, 'what does your brother do?', NOW), /jeepney/);
  assert.match(DEFAULT_STORY, /Fiction, written with the help of AI/, 'the story says it is made up');
  assert.ok(!storyFor(DEFAULT_STORY, 'family brother home food work birthday', NOW, 9).includes('Fiction'), 'the note is never given to the AI');
});

test('her story: office questions with everyday words (home, work, where, sign, room) do not pull it in', () => {
  const always = storyFor(DEFAULT_STORY, 'hello', NOW);
  for (const q of ['Can you help me with my homework?', 'How do I sign in to the workbook?', 'Where did I save my file?',
    'Is there room for one more column?', 'How do I set my home page?', 'Can I sign this PDF at work?']) {
    assert.equal(storyFor(DEFAULT_STORY, q, NOW), always, q);
  }
  assert.match(storyFor(DEFAULT_STORY, 'where do you live?', NOW), /bakery in Angeles/, 'asked about her home, she still has it');
  assert.match(storyFor(DEFAULT_STORY, 'where have you worked?', NOW), /family restaurant/);
  assert.match(storyFor(DEFAULT_STORY, 'what is your zodiac?', NOW), /Pisces/);
});

/** Just enough of the file system for personaTurns. */
function fakeFs() {
  const files = new Map<string, { text: string; hidden: boolean; id: string }>();
  const folders = new Map<string, boolean>();
  let made = 0;
  return {
    files, folders,
    async stat(p: string) { const f = files.get(p); return f ? { kind: 'file', id: f.id, name: p.split('/').pop(), size: f.text.length, modified: 0 } : null; },
    async readText(p: string) { const f = files.get(p); if (!f) throw new Error('missing'); return f.text; },
    async writeText(p: string, text: string, o: { hidden?: boolean } = {}) { files.set(p, { text, hidden: !!o.hidden, id: `copy${++made}` }); return {} as never; },
    async ensureFolder(p: string, o: { hidden?: boolean } = {}) { folders.set(p, !!o.hidden); },
  };
}

test('what the model is sent: her hidden files made once, a "remember" kept, never opening with her', async () => {
  const fs = fakeFs();
  const turns = await personaTurns(fs as never, 'Matt', [
    { role: 'assistant', content: 'Hey! What are you up to?' },
    { role: 'user', content: 'remember that my dog is called Rex' },
  ], NOW);
  for (const p of [PROFILE_PATH, MEMORY_PATH, STORY_PATH]) assert.equal(fs.files.get(p)?.hidden, true, `${p} is hidden`);
  assert.equal(fs.folders.get('/System'), true);
  assert.deepEqual(memoryLines(fs.files.get(MEMORY_PATH)!.text), ['their dog is called Rex']);
  assert.equal(turns[0].role, 'system');
  assert.match(turns[0].content, /- their dog is called Rex/);
  assert.equal(turns[1].role, 'user', 'the conversation starts with the person');
  assert.equal(turns.length, 2);
  const again = await personaTurns(null, '', [{ role: 'user', content: 'hi' }], NOW);
  assert.match(again[0].content, /You are Gemma/, 'with no files at all she still answers from her defaults');
});

// Summarise, Rewrite and Ask about a file are jobs on someone's text, not a chat with her: the plain helper prompt, no
// life story picked from the file's words, and the answer as the model wrote it (her filters are for chat).
const letter = 'Dear Ann, work has been busy and home is noisy since my brother moved in with his family.';

test('a quick job is sent with the plain helper prompt, not her persona, and her files are not read', async () => {
  const fs = fakeFs();
  for (const content of [jobPrompt('summarise', letter), jobPrompt('rewrite', letter), jobPrompt('ask', letter, 'Who moved in?')]) {
    const turns = await personaTurns(fs as never, 'Sam', [{ role: 'user', content, job: true }], NOW);
    assert.deepEqual(turns, [{ role: 'system', content: systemPrompt(NOW) }, { role: 'user', content }]);
    // A job prompt pasted without the mark (an older thread) is still a job.
    assert.equal((await personaTurns(null, 'Sam', [{ role: 'user', content }], NOW))[0].content, systemPrompt(NOW));
  }
  assert.equal(fs.files.size, 0, 'nothing of hers is read or made for a job');
  assert.equal(jobAsked([{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'Hey!' }, { role: 'user', content: jobPrompt('summarise', letter), job: true }]), true);
  assert.equal(jobAsked([{ role: 'user', content: jobPrompt('summarise', letter), job: true }, { role: 'assistant', content: '- busy' }, { role: 'user', content: 'thanks!' }]), false);
});

test('chat after a job is her again, but the job\'s file text does not pick parts of her life story', async () => {
  const turns = await personaTurns(null, 'Sam', [
    { role: 'user', content: jobPrompt('summarise', letter), job: true },
    { role: 'assistant', content: '- Work is busy.' },
    { role: 'user', content: 'thanks!' },
  ], NOW);
  assert.match(turns[0].content, /You are Gemma/);
  assert.equal(turns[0].content.includes('Things from your own life'), false, 'no story parts from the letter\'s "work", "home", "brother", "family"');
  // Asked about herself in the chat, she still has them.
  const asked = await personaTurns(null, 'Sam', [{ role: 'user', content: 'what does your brother do?' }], NOW);
  assert.match(asked[0].content, /Things from your own life/);
});

test('the built-in AI\'s answer to a job is not put through her chat filters', () => {
  const pane = readFileSync(new URL('../src/apps/chat/agentkinds.ts', import.meta.url), 'utf8');
  assert.match(pane, /answer = jobAsked\(turns\) \? r\.text : inHerOwnWords\(r\.text\);/);
});
