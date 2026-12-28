// A pass-through between TOMLIN OS and the runner that keeps, for each chat request: the tool calls the model made
// with their arguments, the results sent back to it, and llama-server's own timings (prompt and write tok/s). The
// request and the answer go on unchanged.
import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

/** Reads a streamed (or whole) OpenAI-form answer: the calls, the timings and the usage. */
export function readAnswer(body) {
  const calls = [];
  let timings = null;
  let usage = null;
  let text = '';
  const take = part => {
    if (part.timings) timings = part.timings;
    if (part.usage) usage = part.usage;
    const d = part.choices?.[0]?.delta ?? part.choices?.[0]?.message;
    if (!d) return;
    if (typeof d.content === 'string') text += d.content;
    (d.tool_calls ?? []).forEach((c, i) => {
      const at = c.index ?? i;
      calls[at] ??= { id: '', name: '', raw: '' };
      if (c.id) calls[at].id = c.id;
      if (c.function?.name) calls[at].name += c.function.name;
      if (c.function?.arguments) calls[at].raw += c.function.arguments;
    });
  };
  const lines = body.split('\n').filter(l => l.startsWith('data:'));
  for (const line of lines.length ? lines.map(l => l.slice(5).trim()) : [body]) {
    try {
      take(JSON.parse(line));
    } catch {
      // [DONE], or a piece cut short by Stop.
    }
  }
  const read = calls.filter(Boolean).map(c => {
    let args = {};
    let broken = false;
    try {
      args = c.raw.trim() ? JSON.parse(c.raw) : {};
    } catch {
      broken = true;
    }
    return { id: c.id, name: c.name, args, broken };
  });
  return { calls: read, timings, usage, text };
}

export async function startProxy(target) {
  const base = new URL(target);
  if (!/^https?:$/.test(base.protocol)) throw new Error('The runner address must start http:// or https://');
  const send = base.protocol === 'https:' ? httpsRequest : httpRequest;
  let kept = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const sent = Buffer.concat(chunks);
      const chat = req.method === 'POST' && req.url.includes('/chat/completions');
      const started = Date.now();
      const entry = chat ? { status: 0, ms: 0, results: {}, offered: [], calls: [], timings: null, usage: null } : null;
      if (entry) {
        kept.push(entry);
        try {
          const body = JSON.parse(sent.toString());
          entry.offered = (body.tools ?? []).map(t => t.function?.name);
          for (const m of body.messages ?? []) if (m.role === 'tool') entry.results[m.tool_call_id] = String(m.content).slice(0, 2000);
        } catch {
          // Passed on as it is.
        }
      }
      const headers = { ...req.headers, host: base.host };
      // Not compressed, so the answer can be read on the way past.
      delete headers['accept-encoding'];
      const up = send(new URL(base.pathname.replace(/\/$/, '') + req.url, base.origin), { method: req.method, headers }, answer => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        const got = [];
        answer.on('data', c => {
          if (entry) got.push(c);
          res.write(c);
        });
        answer.on('end', () => res.end());
        answer.on('close', () => {
          if (!entry) return;
          Object.assign(entry, readAnswer(Buffer.concat(got).toString()), { status: answer.statusCode, ms: Date.now() - started });
          if ((answer.statusCode ?? 0) >= 400) entry.fault = Buffer.concat(got).toString().slice(0, 500);
        });
      });
      up.on('error', error => {
        if (entry) entry.fault = String(error.message);
        if (!res.headersSent) res.writeHead(502);
        res.end();
      });
      // Stop on the page reaches the runner.
      res.on('close', () => !res.writableEnded && up.destroy());
      up.end(sent);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(null)));
  return {
    url: `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`,
    /** The chat requests since the last take. */
    take() {
      const out = kept;
      kept = [];
      return out;
    },
    close: () => new Promise(resolve => {
      server.closeAllConnections();
      server.close(resolve);
    }),
  };
}
