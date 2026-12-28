// The AI chat pane after the consultant audit (CA7, CA9-CA20): chat files that were hand-edited still open, the
// person's own lines and files are kept, a New chat stays new, and the pane's words, drafts and errors behave.
// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AGENT_FOLDER, clearOldThreads, isChatFile, listThreads, openThread, saveThread, threadFromText, threadToText, type AgentThread } from '../src/apps/aichat/agents.ts';
import { LiveChat } from '../src/apps/aichat/live.ts';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';

const at = Date.UTC(2026, 8, 27, 4, 5, 6);
const pane = readFileSync(new URL('../src/apps/aichat/agentpane.ts', import.meta.url), 'utf8');

test('CA17: a heading edited into a date that does not exist reads as time 0, and the file still saves', () => {
  const t = threadFromText('# Hand edited\n\n### You · 2026-13-45T00:00:00Z\n\nhello\n\n### AI (Qwen 3.5 4B) · 2026-09-27T04:05:06.000Z\n\nhi');
  assert.equal(t.turns.length, 2);
  assert.equal(t.turns[0].at, 0);
  assert.equal(t.turns[1].at, at);
  assert.doesNotThrow(() => threadToText(t));
  // The pane draws no time for it rather than calling toISOString on a bad date.
  assert.match(pane, /t\.at > 0 && Number\.isFinite\(when\.getTime\(\)\)/);
});

test('CA19: lines the person wrote above the first message are kept and written back', async () => {
  const text = '# Trip\n\n<!-- TOMLIN OS AI chat. Each message starts with a "### " line; keep those lines as they are. -->\n\nMy own note.\nSecond line.\n\n### You · 2026-09-27T04:05:06.000Z\n\nwhere to go?\n';
  const t = threadFromText(text);
  assert.equal(t.preamble, 'My own note.\nSecond line.');
  assert.equal(t.turns.length, 1);
  const again = threadToText(t);
  assert.equal(threadFromText(again).preamble, 'My own note.\nSecond line.');
  assert.equal((again.match(/TOMLIN OS AI chat/g) ?? []).length, 1, 'the note line is written once');
  // Through a save and a read.
  const fs = new FileSystem(new MemoryStore());
  const name = await saveThread(fs, t, null);
  t.turns.push({ role: 'assistant', by: 'Qwen 3.5 4B', text: 'Lisbon', at: at + 1000 });
  await saveThread(fs, t, name);
  const back = await openThread(fs, name);
  assert.equal(back.preamble, 'My own note.\nSecond line.');
  assert.equal(back.turns.length, 2);
  // A file with nothing above its first message has no preamble.
  assert.equal(threadFromText(threadToText({ title: 'x', turns: [] })).preamble, undefined);
});

test('CA18: clearing old chats deletes only the chat\'s own files, not others put in the folder', async () => {
  const fs = new FileSystem(new MemoryStore());
  const t: AgentThread = { title: 'Holiday plans', turns: [{ role: 'user', text: 'hi', at }] };
  await saveThread(fs, t, null);
  await fs.writeText(`${AGENT_FOLDER}/My notes.md`, '# My notes\n\nnot a chat');
  assert.ok(isChatFile(threadToText(t)));
  assert.ok(!isChatFile('# My notes\n\nnot a chat'));
  assert.equal(await clearOldThreads(fs, 3, Date.now() + 4 * 86400000), 1);
  assert.deepEqual((await listThreads(fs)).map(f => f.name), ['My notes.md']);
});

test('CA20: New chat pressed while the newest chat is still being read stays new', async () => {
  const fs = new FileSystem(new MemoryStore());
  const kept = new LiveChat();
  kept.thread.title = 'Old';
  kept.thread.turns.push({ role: 'user', text: 'old question', at });
  await kept.keep(fs);
  // The read is slow: New chat is pressed before it ends.
  const readText = fs.readText.bind(fs);
  let release!: () => void;
  const gate = new Promise<void>(r => (release = r));
  fs.readText = async (path: string) => {
    await gate;
    return readText(path);
  };
  const page = new LiveChat();
  const starting = page.start(fs);
  await new Promise(r => setTimeout(r, 20));
  page.open({ title: '', turns: [] });
  release();
  await starting;
  assert.equal(page.file, null, 'the old chat did not replace the New chat');
  assert.equal(page.thread.turns.length, 0);
});

test('CA10: a kept chat whose only question was taken back lets its file go, in turn with the saves', async () => {
  const fs = new FileSystem(new MemoryStore());
  const chat = new LiveChat();
  chat.thread.title = 'Taken back';
  chat.thread.turns.push({ role: 'user', text: 'q', at });
  const saving = chat.keep(fs);
  chat.thread.turns.splice(0);
  const removed: string[] = [];
  const gone = await chat.letGo(chat.thread, async name => {
    removed.push(name);
    await fs.remove([`${AGENT_FOLDER}/${name}`]);
  });
  assert.equal(await saving, 'Taken back.md');
  assert.equal(gone, 'Taken back.md');
  assert.deepEqual(removed, ['Taken back.md']);
  assert.equal(chat.file, null);
  assert.deepEqual(await listThreads(fs), []);
  // A thread with messages again is left alone.
  chat.thread.turns.push({ role: 'user', text: 'again', at });
  await chat.keep(fs);
  assert.equal(await chat.letGo(chat.thread, async () => assert.fail('not removed')), null);
  // The pane sends the file to the Recycle Bin.
  assert.match(pane, /live\.letGo\(thread, name => shell\.actions\.deleteToBin\(\[joinPath\(AGENT_FOLDER, name\)\]\)\)/);
});

test('CA9: Stop before any words came keeps the question, answered "Stopped."', () => {
  assert.match(pane, /const stoppedEarly = stopped && !earlier && !answer\.trim\(\) && !lockStopped\.has\(talker\) && !failed;/);
  assert.match(pane, /if \(\(done\.length \|\| stoppedEarly\) && !earlier && !answer\.trim\(\)\) answer = stopped \? 'Stopped\.' : 'No answer came back\.';/);
});

test('CA11: "Send them too" by file name is dropped on Delete and when a thread first takes a name', () => {
  assert.match(pane, /forgetEarlier\(file\);\s+live\.open\(\{ title: '', turns: \[\] \}\);/);
  assert.match(pane, /const name = await live\.keep\(shell\.fs, thread\);\s+if \(!had\) forgetEarlier\(name\);/);
  assert.ok(!/await live\.keep\(shell\.fs, thread\);\s+await fillRecent\(\);\s+setNote\(`“\$\{baseName/.test(pane), 'Open a saved thread goes through keepFile');
});

test('CA12: the button says what it does', () => {
  assert.match(pane, /label: "Leave this device's answers out", value: 'only'/);
  assert.ok(!pane.includes("'Only this question'"));
});

test('CA13: the thread is no live region; one hidden region says when an answer begins and ends', () => {
  assert.match(pane, /h\('ol', \{ class: 'chat-msgs', 'aria-label': 'Thread' \}\)/);
  assert.ok(!/agent-foot', title: PIECE_HINT, role: 'status'/.test(pane), 'the ticking foot is not a status');
  assert.match(pane, /h\('p', \{ class: 'visually-hidden', 'aria-live': 'polite' \}\)/);
  assert.match(pane, /announce\(`\$\{by\} is answering\.`\)/);
  assert.match(pane, /announce\(failed\)/);
});

test('CA14 and CA15: only text sent from the box empties it; a quick job names the thread by its label', () => {
  assert.match(pane, /if \(fromBox\) \{\s+boxWas = box\.value;\s+box\.value = '';/);
  assert.match(pane, /void send\(box\.value\.trim\(\), undefined, 'new', true\)/);
  assert.match(pane, /await send\(jobPrompt\('ask', fit\.text, q\), `About “\$\{chosen\.name\}”: \$\{q\}`\);/, 'Ask about a file leaves the box alone');
  assert.match(pane, /await send\(jobPrompt\(job, fit\.text\), label, 'new', fromBox\)/);
  assert.match(pane, /thread\.title = titleFrom\(shown\)/);
});

test('CA16: the error is kept on the chat and drawn by renderThread until the next question', () => {
  assert.match(pane, /if \(failed\) live\.lastError = \{ thread, words: failed, help: !!trouble \};/);
  assert.match(pane, /live\.lastError\?\.thread === thread \? live\.lastError : null/);
  assert.match(pane, /live\.lastError = null;/);
  assert.equal(new LiveChat().lastError, null);
});

test('CA7: closing the pane stops its answer unless another view shows a plain Claude or OpenRouter answer', () => {
  assert.match(pane, /const onlyHere = !!toolCardEl \|\| agent instanceof ToolAgent \|\| isDevice\(agent\.id\) \|\| isHome\(agent\.id\);\s+if \(!onlyHere && live\.watched\) return;\s+state\.stopAsked = true;\s+agent\.stop\(\);/);
  assert.ok(!/if \(!live\.watched && state\.k === 'answering' && isCloud\(state\.agent\.id\)\) state\.agent\.stop\(\);/.test(pane), 'not only an unwatched paid answer');
});
