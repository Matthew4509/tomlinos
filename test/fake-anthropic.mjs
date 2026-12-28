// A stand-in for Anthropic's API for the browser tests: the two calls TOMLIN OS makes (list models, to try a key; and a
// streamed message), on 127.0.0.1 only. The PHP server reaches it because the test run sets DESKTOP_AI_TEST_URL (a
// real install ignores anything but that variable, and only a 127.0.0.1 address). Every request is kept in
// `requests`, so a test can check exactly what would have gone to Anthropic.
// A request with tools is a step of a tool run: it answers with a thinking block and a tool call when the question asks
// for one (SCRIPT), and with words once the call's result comes back.
//   import { startFakeAnthropic, KEY } from './fake-anthropic.mjs';  const ai = await startFakeAnthropic(3190);
import { createServer } from 'node:http';

export const KEY = 'sk-ant-api03-tomlinos-test-key-0000000000000000000000000000-wxyz';

/** The calls the stand-in makes, by words in the question: [tool, arguments]. */
const SCRIPT = [
  [/what is in my documents/i, 'list_files', { folder: '/Documents' }],
  [/make me a note/i, 'create_file', { path: '/Documents/from-claude.txt', text: 'Milk, eggs' }],
  [/read my settings/i, 'read_file', { path: '/System/ai-prefs.json' }],
  [/look at my picture/i, 'view_image', {}],
  [/list the apps/i, 'list_apps', {}],
  [/make a folder for me/i, 'make_folder', { path: '/Documents/Never' }],
];
export const SIGNATURE = 'sig-stand-in-0123456789';

/** Jobs of more than one step, by words in the question: the calls made one turn after another. */
const SEQUENCES = [
  // A file that is not open: opened first (the person is asked), then changed.
  [/fix the spelling in letter/i, [['open_file_in', { path: '/Documents/letter.txt' }], ['replace_text', { find: 'Teh', with: 'The' }]]],
  [/change the sheet and save it/i, [['open_file_in', { path: '/Documents/totals.sheet' }], ['write_cells', { cell: 'B1', values: 'Total' }], ['save_file', {}]]],
  [/draw in the drawing and save it/i, [['open_file_in', { path: '/Documents/plate.tcad' }], ['cad_circle', { x: 5, y: 5, radius: 3 }], ['save_file', {}]]],
  [/paint the picture and save it/i, [['open_file_in', { path: '/Pictures/dot.png', app: 'photoedit' }], ['fill_area', { colour: 'red' }], ['save_file', {}]]],
  [/note in the code and save it/i, [['open_file_in', { path: '/Documents/code.js', app: 'notepadpro' }], ['insert_text', { text: '// seen', where: 'start' }], ['save_file', {}]]],
  [/word in the report and save it/i, [['open_file_in', { path: '/Documents/report.md', app: 'write' }], ['insert_text', { text: 'Added line.' }], ['save_file', {}]]],
];

/** The next step of a sequence whose question was asked: the results since the question say how far it is. */
function sequence(body) {
  const asked = body.messages.map(m => m.role === 'user' && typeof m.content === 'string' && !m.content.startsWith('No more tools')).lastIndexOf(true);
  if (asked < 0) return null;
  const found = SEQUENCES.find(([re]) => re.test(body.messages[asked].content));
  if (!found) return null;
  const turns = body.messages.slice(asked + 1).filter(m => m.role === 'assistant').length;
  const next = found[1][turns];
  const last = body.messages.at(-1).content;
  if (!next) return { words: `Stand-in Claude finished: ${Array.isArray(last) ? textOf(last.filter(b => b.type === 'tool_result')[0]?.content ?? '').slice(0, 200) : ''}` };
  return body.tools.some(t => t.name === next[0]) ? { name: next[0], input: next[1] } : { words: `Stand-in Claude was not offered ${next[0]}` };
}

const textOf = content => (typeof content === 'string' ? content : content.map(b => (b.type === 'text' ? b.text : '')).join(' '));

/** What the stand-in answers to a step of a tool run: {words} or {name, input}. */
function step(body) {
  const script = body.tool_choice?.type === 'none' ? null : sequence(body);
  if (script) return script;
  const last = body.messages.at(-1).content;
  const results = Array.isArray(last) ? last.filter(b => b.type === 'tool_result') : [];
  if (results.length) {
    const c = results[0].content;
    const pictures = Array.isArray(c) ? c.filter(b => b.type === 'image') : [];
    return { words: pictures.length ? `Stand-in Claude saw a picture: ${pictures[0].source.media_type}` : `Stand-in Claude was told: ${textOf(c).slice(0, 60)}` };
  }
  const call = body.tool_choice?.type === 'none' ? null : SCRIPT.find(([re, name]) => re.test(textOf(last)) && body.tools.some(t => t.name === name));
  return call ? { name: call[1], input: call[2] } : { words: `Stand-in Claude heard: ${textOf(last).slice(0, 40)}` };
}

export async function startFakeAnthropic(port) {
  const requests = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      const entry = { method: req.method, path: req.url, key: req.headers['x-api-key'] ?? null, auth: req.headers.authorization ?? null, body: body ? JSON.parse(body) : null };
      requests.push(entry);
      const json = (status, obj) => {
        res.writeHead(status, { 'Content-Type': 'application/json', 'request-id': 'req_test' });
        res.end(JSON.stringify(obj));
      };
      if (entry.key !== KEY) return json(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
      if (req.method === 'GET' && req.url.startsWith('/v1/models')) {
        return json(200, { data: [{ type: 'model', id: 'claude-opus-5', display_name: 'Claude Opus 5', created_at: '2026-01-01T00:00:00Z' }], has_more: false, first_id: 'claude-opus-5', last_id: 'claude-opus-5' });
      }
      if (req.method === 'POST' && req.url.startsWith('/v1/messages')) {
        const last = entry.body.messages.at(-1).content;
        const reply = entry.body.tools ? step(entry.body) : { words: `Stand-in Claude heard: ${textOf(last).slice(0, 40)}` };
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
        send('message_start', { message: { id: 'msg_test', type: 'message', role: 'assistant', model: entry.body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 120, output_tokens: 1 } } });
        if (reply.name) {
          send('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } });
          send('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: SIGNATURE } });
          send('content_block_stop', { index: 0 });
          send('content_block_start', { index: 1, content_block: { type: 'tool_use', id: `toolu_${requests.length}`, name: reply.name, input: {} } });
          const json = JSON.stringify(reply.input);
          for (let at = 0; at < json.length; at += 9) send('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: json.slice(at, at + 9) } });
          send('content_block_stop', { index: 1 });
          send('message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 42 } });
          send('message_stop', {});
          res.end();
          return;
        }
        const words = reply.words.match(/[\s\S]{1,6}/g);
        send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
        let i = 0;
        const tick = setInterval(() => {
          if (i < words.length) return send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: words[i++] } });
          clearInterval(tick);
          send('content_block_stop', { index: 0 });
          send('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 42 } });
          send('message_stop', {});
          res.end();
        }, 20);
        return;
      }
      json(404, { type: 'error', error: { type: 'not_found_error', message: 'not in the stand-in' } });
    });
  });
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
  return { requests, close: () => new Promise(resolve => server.close(resolve)) };
}
