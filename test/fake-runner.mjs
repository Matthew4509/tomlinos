// A stand-in for a local AI runner (Tomlin or llama-server) for the tests: the OpenAI-style doors TOMLIN OS uses
// (GET /v1/models, POST /v1/chat/completions, streamed), on 127.0.0.1 only. No model runs: the answers are made up.
// With tools in the request and a question about files or Documents, it answers with a tool call (list_files when
// offered, else the first tool), streamed in pieces as llama-server does; after a tool result it answers in words. Any
// other question is answered in words, tools or not, as a real model would answer "hello". Every request is kept in `requests`.
//   import { startFakeRunner } from './fake-runner.mjs';  const runner = await startFakeRunner(0);  runner.port
// Options: { key }: a key the runner wants (Bearer); { model }: the model it reports; runner.mode = 'ok' | 'slow' |
// 'cut' | 'fault' | 'redirect' | 'busy' can be changed between requests. runner.vision = true | false | undefined: what
// GET /props says in modalities.vision, as llama-server does (true when started with --mmproj; undefined: no /props
// door, as another runner). With view_image offered and a question about a picture, it calls view_image; a person's
// turn with image_url parts is answered with what it got ("saw 1 picture: image/png 64x48, 1234 bytes").
import { createServer } from 'node:http';

export const RUNNER_MODEL = 'gpt-oss-20b-MXFP4.gguf';

/** A data: picture as the stand-in reads it: "image/png 64x48, 1234 bytes" (the size from its header). */
function describePicture(url) {
  const m = /^data:(image\/[a-z]+);base64,(.*)$/.exec(url);
  if (!m) return `not a data: picture (${url.slice(0, 30)})`;
  const b = Buffer.from(m[2], 'base64');
  let size = '?x?';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) size = `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
  else if (b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length; ) {
      if (b[i] !== 0xff) break;
      const marker = b[i + 1];
      if (marker >= 0xc0 && marker <= 0xc2) {
        size = `${b.readUInt16BE(i + 7)}x${b.readUInt16BE(i + 5)}`;
        break;
      }
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return `${m[1]} ${size}, ${b.length} bytes`;
}

export async function startFakeRunner(port = 0, options = {}) {
  const requests = [];
  const state = { mode: 'ok', vision: options.vision };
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
      if (req.method === 'GET' && req.url === '/props' && state.vision !== undefined) {
        return json(200, { default_generation_settings: { n_ctx: 8192 }, total_slots: 1, modalities: { vision: state.vision, audio: false } });
      }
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
        // A person's turn with pictures: said back, what came (type, size from the PNG or JPEG header, bytes).
        if (last.role === 'user' && Array.isArray(last.content)) {
          const pics = last.content.filter(p => p?.type === 'image_url').map(p => describePicture(String(p.image_url?.url ?? '')));
          entry.pictures = pics;
          const said = `Stand-in runner saw ${pics.length} picture${pics.length === 1 ? '' : 's'}: ${pics.join('; ')}`.match(/.{1,6}/g) ?? [];
          for (const w of said) chunk({ content: w });
          return end('stop', said.length);
        }
        const viewTool = Array.isArray(parsed?.tools) && parsed.tools.some(t => t.function?.name === 'view_image');
        if (viewTool && last.role === 'user' && /picture/i.test(String(last.content))) {
          chunk({ role: 'assistant', content: null, tool_calls: [{ index: 0, id: 'call_view1', type: 'function', function: { name: 'view_image', arguments: '{}' } }] });
          return end('tool_calls', 6);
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
    get vision() { return state.vision; },
    set vision(v) { state.vision = v; },
    port: typeof address === 'object' && address ? address.port : port,
    close: () => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); }),
  };
}
