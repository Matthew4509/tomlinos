// The Assistant window's two side panels. Left: the recent chats, newest first, the open one marked; a click opens one
// (as File › Open a recent chat does). Right: the tools the AI may use (the "Let the AI use tools" box, and the groups
// it gets: some always, the rest while a document of their kind is open or once it asks for them), and the snippet
// library, the person's own saved prompts, kept in Documents › AI snippets.json: a click puts one in the box.
// Both panels go when the window is too narrow for them (style.css, container query on .assistant-body).
import { h, on } from '../../core/dom.ts';
import type { FileSystem } from '../../fs/fs.ts';
import { jsonFile } from '../../shell/jsonfile.ts';
import { GROUPS } from '../../ai/tools/groups.ts';
import type { AgentPane } from '../aichat/agentpane.ts';
import { threadLabel } from '../aichat/agents.ts';

export const SNIPPETS_PATH = '/Documents/AI snippets.json';
const MOST_SNIPPETS = 200;
const MOST_NAME = 80;
const MOST_TEXT = 20_000;

export interface Snippet {
  name: string;
  text: string;
}

/** Only what makes sense: up to 200 snippets, each a name and its text, both cut to size. */
export function cleanSnippets(raw: unknown): Snippet[] | null {
  if (!Array.isArray(raw)) return null;
  return raw
    .filter((s): s is Snippet => !!s && typeof s === 'object' && typeof (s as Snippet).name === 'string' && typeof (s as Snippet).text === 'string')
    .map(s => ({ name: s.name.trim().slice(0, MOST_NAME), text: s.text.slice(0, MOST_TEXT) }))
    .filter(s => s.name && s.text.trim())
    .slice(0, MOST_SNIPPETS);
}

export const snippetsFile = (fs: FileSystem) => jsonFile<Snippet[]>(fs, SNIPPETS_PATH, cleanSnippets, () => [], { hidden: false });

/** Puts `text` into the box where the cursor is (in place of a selection), with a space either side where needed. */
export function insertAt(value: string, start: number, end: number, text: string): { value: string; cursor: number } {
  const before = value.slice(0, start);
  const after = value.slice(end);
  const pad = before && !/\s$/.test(before) ? ' ' : '';
  const tail = after && !/^\s/.test(after) ? ' ' : '';
  const put = pad + text + tail;
  return { value: before + put + after, cursor: before.length + pad.length + text.length };
}

/** The tool groups as the Tools panel lists them: name, how many tools, and whether the AI always has them. */
export function toolGroups(): Array<{ name: string; count: number; always: boolean; tools: string[] }> {
  return GROUPS.map(g => ({ name: g.name, count: g.tools.length, always: !g.offered, tools: g.tools.map(t => t.name) }));
}

interface SideHost {
  fs: FileSystem;
  dialogs: {
    prompt(o: { title: string; label: string; value?: string; ok?: string; check?: (v: string) => string | null }): Promise<string | null>;
    confirm(o: { title: string; text: string; ok?: string; danger?: boolean }): Promise<boolean>;
  };
  report(title: string, error: unknown): Promise<void>;
}

export interface Sides {
  left: HTMLElement;
  right: HTMLElement;
  /** Draw the recent chats again (after a chat was kept, opened, deleted or started). */
  refresh(): void;
}

export function assistantSides(host: SideHost, pane: AgentPane, canOpen: () => boolean, signal: AbortSignal): Sides {
  // ---- Left: recent chats ----
  const recentList = h('ul', { class: 'assistant-recent', 'aria-label': 'Recent chats' });
  const newBtn = h('button', { type: 'button', class: 'assistant-side-btn' }, 'New chat');
  on(newBtn, 'click', () => pane.buttons.newChat.click(), signal);
  const left = h('aside', { class: 'assistant-side assistant-left', 'aria-label': 'Recent chats' },
    h('div', { class: 'assistant-side-head' }, h('span', { class: 'assistant-side-title' }, 'Recent chats'), newBtn),
    recentList);
  let drawn = '';
  function refresh(): void {
    const names = pane.recent();
    const open = pane.file();
    const usable = canOpen();
    useTools.checked = pane.tools.checked;
    const key = JSON.stringify([names, open, usable]);
    newBtn.disabled = pane.buttons.newChat.disabled || !!pane.buttons.newChat.hidden;
    if (key === drawn) return;
    drawn = key;
    if (!names.length) {
      recentList.replaceChildren(h('li', { class: 'assistant-side-empty' }, 'No kept chats yet. A chat is kept in Documents › AI chats once it has an answer.'));
      return;
    }
    recentList.replaceChildren(...names.map(name => {
      const label = threadLabel(name);
      const btn = h('button', { type: 'button', class: 'assistant-recent-item', title: label, disabled: !usable && open !== name }, label);
      if (open === name) btn.setAttribute('aria-current', 'true');
      on(btn, 'click', () => {
        if (open !== name && canOpen()) pane.openRecent(name);
      }, signal);
      return h('li', {}, btn);
    }));
  }

  // ---- Right: tools ----
  const useTools = h('input', { type: 'checkbox' });
  useTools.checked = pane.tools.checked;
  on(useTools, 'change', () => {
    pane.tools.checked = useTools.checked;
    pane.tools.dispatchEvent(new Event('change'));
  }, signal);
  // The pane may undo the change (its choices could not be kept): follow it.
  on(pane.tools, 'change', () => queueMicrotask(() => (useTools.checked = pane.tools.checked)), signal);
  const groups = toolGroups();
  const toolList = h('ul', { class: 'assistant-tools' }, ...groups.map(g => h('li', { title: g.tools.join(', ') },
    h('span', { class: 'assistant-tool-name' }, g.name),
    h('span', { class: 'assistant-tool-when' }, `${g.count} ${g.count === 1 ? 'tool' : 'tools'}, ${g.always ? 'always' : 'while its app is open, or when asked'}`))));
  const toolsBox = h('section', { class: 'assistant-side-part', 'aria-label': 'Tools' },
    h('div', { class: 'assistant-side-head' }, h('span', { class: 'assistant-side-title' }, 'Tools')),
    h('label', { class: 'assistant-tools-use', title: pane.tools.closest('label')?.title ?? '' }, useTools, ' Let the AI use tools'),
    h('p', { class: 'assistant-side-note' }, 'The AI asks on a card before it changes or saves anything, unless you allow that in Settings › AI.'),
    toolList);

  // ---- Right: snippet library ----
  const snipList = h('ul', { class: 'assistant-snippets', 'aria-label': 'Snippets' });
  const addBtn = h('button', { type: 'button', class: 'assistant-side-btn', title: 'Keep the text in the box (or new text) as a snippet' }, 'Add...');
  const snipBox = h('section', { class: 'assistant-side-part', 'aria-label': 'Snippet library' },
    h('div', { class: 'assistant-side-head' }, h('span', { class: 'assistant-side-title' }, 'Snippets'), addBtn),
    snipList);
  let snippets: Snippet[] = [];
  const file = snippetsFile(host.fs);

  function drawSnippets(): void {
    if (!snippets.length) {
      snipList.replaceChildren(h('li', { class: 'assistant-side-empty' }, 'No snippets yet. Type a prompt you use often, then press Add....'));
      return;
    }
    snipList.replaceChildren(...snippets.map((s, i) => {
      const use = h('button', { type: 'button', class: 'assistant-snippet', title: s.text.slice(0, 300) }, s.name);
      const rename = h('button', { type: 'button', class: 'assistant-mini', title: `Rename “${s.name}”`, 'aria-label': `Rename ${s.name}` }, 'Rename');
      const del = h('button', { type: 'button', class: 'assistant-mini', title: `Delete “${s.name}”`, 'aria-label': `Delete ${s.name}` }, 'Delete');
      on(use, 'click', () => putInBox(s.text), signal);
      on(rename, 'click', () => void renameSnippet(i), signal);
      on(del, 'click', () => void deleteSnippet(i), signal);
      return h('li', {}, use, h('span', { class: 'assistant-snippet-acts' }, rename, del));
    }));
  }

  function putInBox(text: string): void {
    const box = pane.box;
    if (box.disabled) return;
    const r = insertAt(box.value, box.selectionStart ?? box.value.length, box.selectionEnd ?? box.value.length, text);
    box.value = r.value;
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.focus();
    box.setSelectionRange(r.cursor, r.cursor);
  }

  async function change(apply: (list: Snippet[]) => Snippet[], what: string): Promise<void> {
    try {
      snippets = await file.change(list => apply(list));
    } catch (error) {
      await host.report(`Could not ${what}`, error);
    }
    drawSnippets();
  }

  const nameCheck = (v: string) => (v.trim() ? (v.trim().length > MOST_NAME ? `Keep the name under ${MOST_NAME} letters.` : null) : 'Type a name.');

  async function addSnippet(): Promise<void> {
    let text = pane.box.value.trim();
    if (!text) {
      const typed = await host.dialogs.prompt({ title: 'New snippet', label: 'The prompt to keep', ok: 'Next', check: v => (v.trim() ? null : 'Type the prompt.') });
      if (typed === null) return;
      text = typed.trim();
    }
    const name = await host.dialogs.prompt({ title: 'Name this snippet', label: 'Name', value: text.split('\n')[0].slice(0, 40), ok: 'Add', check: nameCheck });
    if (name === null) return;
    await change(list => [...list, { name: name.trim(), text }].slice(0, MOST_SNIPPETS), 'keep the snippet');
  }

  async function renameSnippet(i: number): Promise<void> {
    const s = snippets[i];
    if (!s) return;
    const name = await host.dialogs.prompt({ title: 'Rename snippet', label: 'Name', value: s.name, ok: 'Rename', check: nameCheck });
    if (name === null || name.trim() === s.name) return;
    await change(list => list.map(x => (x.name === s.name && x.text === s.text ? { ...x, name: name.trim() } : x)), 'rename the snippet');
  }

  async function deleteSnippet(i: number): Promise<void> {
    const s = snippets[i];
    if (!s) return;
    if (!(await host.dialogs.confirm({ title: 'Delete this snippet?', text: `“${s.name}” is taken out of your snippets.`, ok: 'Delete', danger: true }))) return;
    let gone = false;
    await change(list => list.filter(x => gone || !(x.name === s.name && x.text === s.text) || ((gone = true), false)), 'delete the snippet');
  }

  on(addBtn, 'click', () => void addSnippet(), signal);
  void file.load().then(list => {
    snippets = list;
    drawSnippets();
  }, () => drawSnippets());
  drawSnippets();

  const right = h('aside', { class: 'assistant-side assistant-right', 'aria-label': 'Snippets and tools' }, snipBox, toolsBox);
  refresh();
  return { left, right, refresh };
}
