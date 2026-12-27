// A stand-in for a local AI runner (Tomlin or llama-server) for the tests: the OpenAI-style doors TOMLIN OS uses
// (GET /v1/models, POST /v1/chat/completions, streamed), on 127.0.0.1 only. No model runs: the answers are made up.
// With tools in the request and a question about files or Documents, it answers with a tool call (list_files when
// offered, else the first tool), streamed in pieces as llama-server does; after a tool result it answers in words. Any
// other question is answered in words, tools or not, as a real model would answer "hello". Every request is kept in `requests`.
//   import { startFakeRunner } from './fake-runner.mjs';  const runner = await startFakeRunner(0);  runner.port
// Options: { key }: a key the runner wants (Bearer); { model }: the model it reports; runner.mode = 'ok' | 'slow' |
// 'cut' | 'fault' | 'redirect' | 'busy' can be changed between requests.
import { createServer } from 'node:http';

export const RUNNER_MODEL = 'gpt-oss-20b-MXFP4.gguf';

export async function startFakeRunner(port = 0, options = {}) {
  const requests = [];
  const state = { mode: 'ok' };
  const model = options.model ?? RUNNER_MODEL;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      let parsed = null;
      try { parsed = body ? JSON.parse(body) : null; } catch { parsed = { unreadable: body }; }
      const entry = { method: req.method, path: req.url, auth: req.headers.authorization ?? null, body: parsed };
      requests.push(entry);
      const json = (status, obj) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      if (state.mode === 'redirect') {
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
        return res.end();
      }
      if (state.mode === 'busy') return json(503, { error: { code: 503, message: 'Loading model' } });
      if (options.key && entry.auth !== `Bearer ${options.key}`) return json(401, { error: { code: 401, message: 'Invalid API Key' } });
      if (req.method === 'GET' && req.url === '/v1/models') {
        return json(200, { object: 'list', data: [{ id: model, object: 'model', owned_by: 'llamacpp' }] });
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        const msgs = parsed?.messages ?? [];
        const last = msgs.at(-1) ?? {};
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        const chunk = (delta, finish = null, extra = {}) => res.write(`data: ${JSON.stringify({ id: 'chatcmpl-test', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`);
        const end = (finish, out) => {
          chunk({}, finish);
          res.write(`data: ${JSON.stringify({ id: 'chatcmpl-test', object: 'chat.completion.chunk', model, choices: [], usage: { prompt_tokens: 57, completion_tokens: out, total_tokens: 57 + out } })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
        };
        if (state.mode === 'fault') {
          chunk({ content: 'Half' });
          res.write(`data: ${JSON.stringify({ error: { code: 500, message: 'C:\\secret\\path out of memory' } })}\n\n`);
          return res.end();
        }
        // A tool call when tools were sent and the person asks about files: the name first, the arguments in pieces.
        if (Array.isArray(parsed?.tools) && parsed.tools.length && last.role === 'user' && /documents|files/i.test(String(last.content))) {
          const name = (parsed.tools.find(t => t.function?.name === 'list_files') ?? parsed.tools[0]).function.name;
          chunk({ role: 'assistant', content: null, tool_calls: [{ index: 0, id: 'call_test1', type: 'function', function: { name, arguments: '' } }] });
          chunk({ tool_calls: [{ index: 0, function: { arguments: '{"folder":' } }] });
          chunk({ tool_calls: [{ index: 0, function: { arguments: '"/Documents"}' } }] });
          return end('tool_calls', 12);
        }
        const heard = last.role === 'tool' ? `the tool said ${String(last.content).slice(0, 30)}` : `heard: ${String(last.content).slice(0, 40)}`;
        const words = `Stand-in runner ${heard}`.match(/.{1,6}/g) ?? [];
        if (state.mode === 'cut') {
          chunk({ content: words[0] });
          return res.end();
        }
        let i = 0;
        const tick = setInterval(() => {
          // The other end hung up part-way (Stop): marked, so a test can see the request to the runner ended there.
          if (res.destroyed || req.socket.destroyed) {
            entry.hungUp = true;
            return clearInterval(tick);
          }
          if (i < words.length) return chunk({ content: words[i++] });
          clearInterval(tick);
          end('stop', words.length);
        }, state.mode === 'slow' ? 400 : 15);
        return;
      }
      json(404, { error: { code: 404, message: 'not in the stand-in' } });
    });
  });
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
  const address = server.address();
  return {
    requests,
    get mode() { return state.mode; },
    set mode(m) { state.mode = m; },
    port: typeof address === 'object' && address ? address.port : port,
    close: () => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); }),
  };
}
