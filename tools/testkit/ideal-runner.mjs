// A stand-in runner that answers every task in tasks.json the way a faultless model would: the calls written in the
// task's "ideal" turns, then words. No model is loaded. It checks the kit itself: run.mjs --selftest should pass every
// machine check, so a failure there is a fault in the kit or the app, not in a model.
import { createServer } from 'node:http';

export async function startIdealRunner(tasks) {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      const json = obj => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      if (req.url === '/v1/models') return json({ object: 'list', data: [{ id: 'ideal-stand-in', object: 'model' }] });
      if (req.url === '/health') return json({ status: 'ok' });
      if (req.url !== '/v1/chat/completions') {
        res.writeHead(404);
        return res.end();
      }
      const msgs = JSON.parse(body).messages ?? [];
      let at = -1;
      let task;
      msgs.forEach((m, i) => {
        const found = m.role === 'user' && tasks.find(t => t.prompt === m.content);
        if (found) [at, task] = [i, found];
      });
      const turn = msgs.slice(at + 1).filter(m => m.role === 'assistant').length;
      const step = task?.ideal[turn] ?? 'Done.';
      const delta = typeof step === 'string' ? { content: step }
        : { tool_calls: step.map((c, index) => ({ index, id: `call_${turn}_${index}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments) } })) };
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const part = o => res.write(`data: ${JSON.stringify(o)}\n\n`);
      part({ choices: [{ index: 0, delta, finish_reason: null }] });
      part({ choices: [{ index: 0, delta: {}, finish_reason: typeof step === 'string' ? 'stop' : 'tool_calls' }] });
      part({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 10 }, timings: { prompt_n: 100, prompt_ms: 100, predicted_n: 10, predicted_ms: 100 } });
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(null)));
  return { url: `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`, close: () => new Promise(r => { server.closeAllConnections(); server.close(r); }) };
}
