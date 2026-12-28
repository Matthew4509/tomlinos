// A stand-in for OpenRouter for the tests: its model list, the key check and a streamed chat, on 127.0.0.1 only (the
// PHP server reaches it because the test run sets DESKTOP_OR_TEST_URL). A request with tools asks for a tool when the
// question asks for one, its arguments in pieces, and answers in words once the result comes back. One model takes no
// tools and refuses them, as some of OpenRouter's do. Every chat request is kept in `requests`.
import { createServer } from 'node:http';

export const OR_KEY = `sk-or-v1-${'a1'.repeat(32)}`;
const price = { prompt: '0.000001', completion: '0.000002' };
const MODELS = [
  { id: 'stand-in/tools', name: 'Stand-in: Tools', context_length: 32000, pricing: price },
  { id: 'stand-in/no-tools', name: 'Stand-in: No Tools', context_length: 32000, pricing: price },
];
const SCRIPT = [
  [/what is in my documents/i, 'list_files', { folder: '/Documents' }],
  [/make me a note/i, 'create_file', { path: '/Documents/from-router.txt', text: 'Milk, eggs' }],
];

export async function startFakeOpenRouter(port) {
  const requests = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      const json = (status, obj) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      if (req.url === '/api/v1/models') return json(200, { data: MODELS });
      if (req.headers.authorization !== `Bearer ${OR_KEY}`) return json(401, { error: { code: 401, message: 'bad key' } });
      if (req.url === '/api/v1/key') return json(200, { data: { label: 'stand-in' } });
      if (req.method !== 'POST' || req.url !== '/api/v1/chat/completions') return json(404, { error: { code: 404, message: 'not in the stand-in' } });
      const b = JSON.parse(body);
      requests.push(b);
      if (b.tools && b.model === 'stand-in/no-tools') return json(404, { error: { code: 404, message: 'No endpoints found that support tool use' } });
      const last = b.messages.at(-1);
      const question = String(last.content ?? '');
      const call = b.tools && b.tool_choice !== 'none' && last.role !== 'tool' && SCRIPT.find(([re]) => re.test(question));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const data = o => res.write(`data: ${JSON.stringify(o)}\n\n`);
      if (call) {
        const args = JSON.stringify(call[2]);
        data({ choices: [{ delta: { tool_calls: [{ index: 0, id: `call_${requests.length}`, type: 'function', function: { name: call[1], arguments: args.slice(0, 5) } }] } }] });
        data({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(5) } }] } }] });
      } else {
        data({ choices: [{ delta: { content: last.role === 'tool' ? `Stand-in OpenRouter was told: ${question.slice(0, 60)}` : 'Stand-in OpenRouter answer.' } }] });
      }
      data({ choices: [{ delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 30, completion_tokens: 5, cost: 0.0001 } });
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
  return { requests, close: () => new Promise(resolve => server.close(resolve)) };
}
