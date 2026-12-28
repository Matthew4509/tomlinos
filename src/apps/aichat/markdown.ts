// An AI's answer is mostly Markdown. This shows a safe, small part of it: bold, italics, `code`, fenced code blocks,
// bulleted and numbered lists, and headings (as bold lines). Everything else, links, pictures, tables and HTML
// included, stays as the letters the model wrote. The words are a model's, so nothing in them is ever read as HTML:
// only the elements named here are made, with h(), which puts every string in the page as a text node (core/dom.ts).
// No attribute is ever taken from the text, except the number a numbered list starts at (digits only).
import { h } from '../../core/dom.ts';

/** How deep bold inside italics inside bold... is read; past it the letters are shown as written. */
const DEPTH = 4;
const WORD = /[\p{L}\p{N}]/u;
const PUNCT = /[!-/:-@[-`{-~]/;

/** Whether a delimiter at `at` can open: something follows it, and it is not in the middle of a word (2*3, my_file). */
const opens = (s: string, at: number, mark: string): boolean => {
  const next = s[at + mark.length];
  return next !== undefined && !/\s/.test(next) && next !== mark[0] && !WORD.test(s[at - 1] ?? '') && s[at - 1] !== mark[0];
};

/** Where `mark` closes, from `from` on; -1 when it does not. */
function closing(s: string, mark: string, from: number): number {
  for (let i = s.indexOf(mark, from); i >= 0; i = s.indexOf(mark, i + 1)) {
    if (i === from || /\s/.test(s[i - 1]) || s[i - 1] === '\\') continue;
    // A single * or _ does not close on a double one.
    if (mark.length === 1 && (s[i + 1] === mark || s[i - 1] === mark)) continue;
    if (mark[0] === '_' && WORD.test(s[i + mark.length] ?? '')) continue;
    return i;
  }
  return -1;
}

/** One line's words with their bold, italics and code. */
function inline(s: string, depth = 0): Array<Node | string> {
  const out: Array<Node | string> = [];
  /** Marks already searched for without finding a close: none further on will find one either. */
  const unclosed = new Set<string>();
  let plain = '';
  const push = (node: Node) => {
    if (plain) out.push(plain);
    plain = '';
    out.push(node);
  };
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (c === '\\' && PUNCT.test(s[i + 1] ?? '')) {
      plain += s[i + 1];
      i += 2;
      continue;
    }
    if (c === '`') {
      let n = 1;
      while (s[i + n] === '`') n++;
      const ticks = '`'.repeat(n);
      const end = unclosed.has(ticks) ? -1 : s.indexOf(ticks, i + n);
      if (end > i + n) {
        push(h('code', {}, s.slice(i + n, end)));
        i = end + n;
      } else {
        unclosed.add(ticks);
        plain += ticks;
        i += n;
      }
      continue;
    }
    if ((c === '*' || c === '_') && depth < DEPTH) {
      const mark = s[i + 1] === c ? c + c : c;
      if (!unclosed.has(mark) && opens(s, i, mark)) {
        const end = closing(s, mark, i + mark.length);
        if (end >= 0) {
          push(h(mark.length === 2 ? 'strong' : 'em', {}, ...inline(s.slice(i + mark.length, end), depth + 1)));
          i = end + mark.length;
          continue;
        }
        unclosed.add(mark);
      }
      plain += mark;
      i += mark.length;
      continue;
    }
    plain += c;
    i++;
  }
  if (plain) out.push(plain);
  return out;
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const HEADING = /^\s{0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/;
const ITEM = /^(\s*)(?:([-*+])|(\d{1,9})[.)])\s+(.*)$/;

/** The elements an answer is shown as, in order. */
export function markdownNodes(text: string): HTMLElement[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: HTMLElement[] = [];
  let para: string[] = [];
  const endPara = () => {
    if (!para.length) return;
    out.push(h('p', {}, ...para.flatMap((l, i) => [...(i ? ['\n'] : []), ...inline(l)])));
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = FENCE.exec(line);
    if (fence) {
      endPara();
      const code: string[] = [];
      // A block not closed yet (an answer still being written) is code to the end.
      for (i++; i < lines.length && !(lines[i].trim().startsWith(fence[1]) && /^[`~]+$/.test(lines[i].trim())); i++) code.push(lines[i]);
      out.push(h('pre', {}, h('code', {}, code.join('\n'))));
      continue;
    }
    if (!line.trim()) {
      endPara();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      endPara();
      out.push(h('p', { class: 'md-heading' }, h('strong', {}, ...inline(heading[1]))));
      continue;
    }
    const first = ITEM.exec(line);
    if (first) {
      endPara();
      const numbered = first[3] !== undefined;
      const list = numbered ? h('ol', { start: Number(first[3]) === 1 ? null : String(Number(first[3])) }) : h('ul', {});
      let last: HTMLElement | null = null;
      for (; i < lines.length; i++) {
        const item = ITEM.exec(lines[i]);
        if (item) {
          if (item[1].length <= first[1].length && (item[3] !== undefined) !== numbered) break;
          // An item set further in is shown indented under the list (one level).
          list.append((last = h('li', item[1].length >= first[1].length + 2 ? { class: 'md-sub' } : {}, ...inline(item[4]))));
        } else if (/^\s{2,}\S/.test(lines[i]) && last) {
          last.append('\n', ...inline(lines[i].trim()));
        } else if (!lines[i].trim() && ITEM.test(lines[i + 1] ?? '')) {
          continue;
        } else break;
      }
      i--;
      out.push(list);
      continue;
    }
    para.push(line);
  }
  endPara();
  return out;
}
