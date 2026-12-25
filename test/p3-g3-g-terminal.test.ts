// The Terminal reads quotes and escapes in one place (shellChars in src/apps/terminal/shell.ts). The three scanners it
// replaces are copied here as they were, and the new words, redirect and ; && || | splitting are checked against them
// over every line up to five characters of quotes, backslashes, operators, spaces and letters, and many longer ones.
// Its commands are described in one table (COMMAND_TABLE): Tab's list and the option checks come from it, and the
// hand-grouped help names only commands from it.
// Run: node --test test/p3-g3-g-terminal.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COMMANDS, commandSpec, findRedirect, isCommand, shellChars, splitPipelines, splitWordsQuoted, TYPED_COMMANDS } from '../src/apps/terminal/shell.ts';

// ---- As they were ----
function oldWords(line: string) {
  const out: Array<{ text: string; literal: boolean }> = [];
  let cur = '';
  let literal = false;
  let quote: string | null = null;
  let started = false;
  const add = (c: string, quoted: boolean) => {
    cur += c;
    if (quoted && (c === '*' || c === '?')) literal = true;
  };
  const push = () => {
    out.push({ text: cur, literal });
    cur = '';
    literal = false;
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && i + 1 < line.length) add(line[++i], true);
      else add(c, true);
    } else if (c === '"' || c === "'") {
      quote = c;
      started = true;
    } else if (c === '\\' && i + 1 < line.length) {
      add(line[++i], true);
      started = true;
    } else if (/\s/.test(c)) {
      if (started) push();
      cur = '';
      started = false;
    } else {
      add(c, false);
      started = true;
    }
  }
  if (started) push();
  return out;
}
function oldRedirect(line: string) {
  let quote: string | null = null;
  let at = -1;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"') i++;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '\\') i++;
    else if (c === '>') at = i;
  }
  if (at < 0) return null;
  const append = at > 0 && line[at - 1] === '>';
  const start = append ? at - 1 : at;
  if (start === 0 || !/\s/.test(line[start - 1])) return null;
  const target = oldWords(line.slice(at + 1));
  if (target.length !== 1 || !target[0].text) return null;
  return { before: line.slice(0, start - 1), path: target[0].text, append };
}
function oldPipelines(line: string) {
  const out: Array<{ after: string; stages: string[] }> = [];
  let stages: string[] = [];
  let after = ';';
  let start = 0;
  let quote: string | null = null;
  const cut = (i: number) => {
    stages.push(line.slice(start, i).trim());
  };
  const end = (next: string) => {
    out.push({ after, stages });
    stages = [];
    after = next;
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"') i++;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '\\') i++;
    else if (c === ';' || c === '|' || c === '&') {
      const two = line[i + 1] === c && c !== ';';
      if (c === '&' && !two) throw new Error('background');
      cut(i);
      if (c === '|' && !two) {
        start = i + 1;
        continue;
      }
      end(c === ';' ? ';' : c === '&' ? '&&' : '||');
      if (two) i++;
      start = i + 1;
    }
  }
  cut(line.length);
  if (stages.length === 1 && stages[0] === '' && after === ';' && out.length) return out.some(p => p.stages.some(x => !x)) ? null : out;
  out.push({ after, stages });
  return out.some(p => p.stages.some(x => !x)) ? null : out;
}
const outcome = (f: () => unknown) => {
  try {
    return JSON.stringify(f());
  } catch (error) {
    return /background/.test((error as Error).message) ? 'throws: background' : `throws: ${(error as Error).message}`;
  }
};

function* lines(): Generator<string> {
  const alphabet = ['a', ' ', '"', "'", '\\', '|', '&', ';', '>', '*'];
  let level = [''];
  for (let len = 1; len <= 5; len++) {
    const next: string[] = [];
    for (const s of level) for (const c of alphabet) next.push(s + c);
    yield* next;
    level = next;
  }
  let x = 3;
  const rnd = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
  const wide = [...alphabet, 'b', '?', '\t', 'x'];
  for (let n = 0; n < 150000; n++) {
    let s = '';
    const len = 7 + Math.floor(rnd() * 20);
    for (let j = 0; j < len; j++) s += wide[Math.floor(rnd() * wide.length)];
    yield s;
  }
}

test('words, the redirect and the pipelines are read exactly as the three old scanners read them', () => {
  let n = 0;
  for (const line of lines()) {
    assert.deepEqual(splitWordsQuoted(line), oldWords(line), `words of ${JSON.stringify(line)}`);
    assert.deepEqual(findRedirect(line), oldRedirect(line), `redirect of ${JSON.stringify(line)}`);
    const now = outcome(() => splitPipelines(line));
    const was = outcome(() => oldPipelines(line));
    assert.equal(now.startsWith('throws: bash: &') ? 'throws: background' : now, was, `pipelines of ${JSON.stringify(line)}`);
    n++;
  }
  assert.ok(n > 250_000);
});

test('shellChars: what is bare, quoted and read as a mark', () => {
  const kinds = (line: string) => shellChars(line).map(ch => `${ch.c}${ch.kind[0]}`).join(' ');
  assert.equal(kinds(`a "b|" 'c\\d' \\> e\\`), 'ab  b "m bq |q "m  b \'m cq \\q dq \'m  b \\m >q  b eb \\b');
});

test('one table of commands: Tab offers the same words as before, the options are the same, and the help agrees', () => {
  assert.deepEqual(TYPED_COMMANDS, [
    'cat', 'cd', 'clear', 'cp', 'date', 'dir', 'du', 'echo', 'exit', 'find', 'grep', 'head', 'help', 'history', 'hostname',
    'logout', 'ls', 'mkdir', 'mv', 'nano', 'open', 'pwd', 'rm', 'rmdir', 'scp', 'ssh', 'tail', 'touch', 'tree', 'uname',
    'vi', 'vim', 'wc', 'whoami',
  ]);
  const before: Record<string, string> = {
    ls: 'lah', dir: 'lah', cd: '', pwd: '', cat: '', wc: 'lwc', grep: 'vclnirR', du: 'hs', tree: '', mkdir: 'p', touch: '',
    cp: 'rR', mv: '', rm: 'rRf', rmdir: '', open: '', uname: 'a', ssh: '', scp: '', nano: '', vi: '', vim: '',
  };
  for (const name of [...TYPED_COMMANDS, 'sudo', 'apt', 'apt-get', 'dpkg']) assert.equal(commandSpec(name)?.options, before[name], name);
  assert.ok(isCommand('sudo') && !TYPED_COMMANDS.includes('sudo'), 'sudo answers but is not offered');
  assert.ok(!isCommand('toString') && !isCommand('frobnicate'));
  // Every command the help names is one this shell runs, and every command Tab offers is in the help.
  const named = COMMANDS.flatMap(([usage]) => usage.split(/[\s,/]+/)).filter(w => /^[a-z][a-z-]*$/.test(w) && !['path', 'file', 'text', 'folder', 'from', 'to', 'training', 'training:file'].includes(w));
  for (const w of named) assert.ok(isCommand(w), `help names "${w}"`);
  const missing = TYPED_COMMANDS.filter(c => !named.includes(c));
  assert.deepEqual(missing, ['dir', 'help', 'logout', 'nano', 'rmdir', 'vi', 'vim'], 'offered but not in the help (as before)');
});
