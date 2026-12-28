// Assistant: a small window to ask an AI something. One box, the answer written as it comes, Stop and New chat, a model
// picker, and a classic menu bar for the rest. It is the same conversation and the same AI as Chat › Agents
// (aichat/agentpane.ts in its compact form, aichat/live.ts): the built-in model runs once for the whole page, so a model
// started here is the one Chat shows as "Already connected", and the other way round. Claude or OpenRouter answer
// instead when the person's key is set (Settings › AI). Chats are kept in Documents › AI chats, as Chat keeps them.
//
// Help › Ask... in any app opens it with "ask:<app id>" (classic-menus.ts askItem): the title says which app it helps
// with, and the AI is told (help passages and search_help favour that app's own words: ai/help/).
//
// Day and Night: the window follows the desktop (the Dark scheme is Night, every other one Day) until the person
// chooses one in View; that choice is kept with their other AI choices (assistant/prefs.ts).
import { h, on } from '../core/dom.ts';
import type { AppDef } from '../shell/types.ts';
import { classicBar, shortcutMatches, type BarItem, type ClassicBar } from '../shell/menubar.ts';
import { APPS } from './catalog.ts';
import { helpMenu, textBoxEdits } from './classic-menus.ts';
import { agentPane } from './aichat/agentpane.ts';
import { threadLabel } from './aichat/agents.ts';
import { changePrefs, readPrefs } from './assistant/prefs.ts';
import { askedApp } from './aichat/helprule.ts';
import { assistantSides, type Sides } from './assistant/sides.ts';

type Look = 'day' | 'night';

/** The look the window shows: the person's choice, else the desktop's (the Dark scheme reads as Night). */
export function lookFor(chosen: Look | undefined, desktopTheme: string | undefined): Look {
  return chosen ?? (desktopTheme === 'dark' ? 'night' : 'day');
}

export const assistantApp: AppDef = {
  ...APPS.assistant,
  async launch(app, arg) {
    const { shell, signal, root } = app;
    root.classList.add('chat-app', 'assistant-app');
    let bar: ClassicBar | null = null;
    // The app whose Help › Ask... opened this window (a later Ask... from another app changes it).
    let from = askedApp(arg) ?? null;
    const paintTitle = () => {
      const title = from ? shell.apps().find(a => a.id === from)?.title : null;
      app.setTitle(title ? `Assistant: help with ${title}` : APPS.assistant.title);
    };
    app.onReopen(again => {
      const asked = askedApp(again);
      if (asked === undefined) return;
      from = asked;
      paintTitle();
    });
    paintTitle();
    let sides: Sides | null = null;
    const pane = agentPane(app, { compact: true, changed: () => { bar?.refresh(); sides?.refresh(); }, openedFrom: () => from });
    const b = pane.buttons;
    /** A control of the pane, used from the menu: only when the pane would let it be pressed. */
    const usable = (el: HTMLButtonElement) => () => !el.hidden && !el.disabled;
    const press = (el: HTMLButtonElement) => () => {
      if (!el.hidden && !el.disabled) el.click();
    };

    // ---- Day and Night ----
    let chosen: Look | undefined;
    const paintLook = () => {
      root.dataset.look = lookFor(chosen, document.documentElement.dataset.theme);
    };
    const watchTheme = new MutationObserver(paintLook);
    watchTheme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    signal.addEventListener('abort', () => watchTheme.disconnect(), { once: true });
    async function setLook(look: Look | undefined): Promise<void> {
      const was = chosen;
      chosen = look;
      paintLook();
      bar?.refresh();
      try {
        await changePrefs(shell.fs, p => ({ ...p, look }));
      } catch (error) {
        chosen = was;
        paintLook();
        await shell.report('Could not keep the look you chose', error);
      }
    }
    paintLook();

    const recentItems = (): BarItem[] => {
      const names = pane.recent();
      if (!names.length) return [{ label: 'No kept chats yet', enabled: () => false }];
      return names.slice(0, 15).map(name => ({
        label: threadLabel(name),
        checked: () => pane.file() === name,
        enabled: usable(b.newChat),
        action: () => pane.openRecent(name),
      }));
    };

    bar = classicBar({
      menus: [
        { label: 'File', items: [
          { label: 'New chat', icon: 'new', shortcut: 'Alt+N', enabled: usable(b.newChat), action: press(b.newChat) },
          { label: 'Open a recent chat', icon: 'open', submenu: recentItems },
          { label: 'Open a saved chat...', enabled: usable(b.openSaved), action: press(b.openSaved) },
          { label: 'Save a copy as...', icon: 'save-as', enabled: usable(b.saveAs), action: press(b.saveAs) },
          { separator: true },
          { label: 'Delete this chat', icon: 'delete', danger: true, enabled: usable(b.remove), action: press(b.remove) },
          { separator: true },
          { label: 'Close', icon: 'close', action: () => app.close() },
        ] },
        { label: 'Edit', items: textBoxEdits(() => pane.box, () => !pane.box.disabled, undefined, text => shell.toast(text)) },
        { label: 'Ask', items: [
          { label: 'Stop the answer', icon: 'stop', enabled: usable(b.stop), action: press(b.stop) },
          { separator: true },
          { label: 'Summarise', enabled: usable(b.summarise), action: press(b.summarise) },
          { label: 'Rewrite', enabled: usable(b.rewrite), action: press(b.rewrite) },
          { label: 'Ask about a file...', enabled: usable(b.askFile), action: press(b.askFile) },
          { separator: true },
          { label: 'Pin this AI', checked: () => b.pin.getAttribute('aria-pressed') === 'true', enabled: usable(b.pin), action: press(b.pin) },
          { label: 'Disconnect', enabled: usable(b.disconnect), action: press(b.disconnect) },
          { label: 'Disconnect when idle', checked: () => pane.idle.checked, action: () => {
            pane.idle.checked = !pane.idle.checked;
            pane.idle.dispatchEvent(new Event('change'));
          } },
          { label: 'Let the AI use tools', checked: () => pane.tools.checked, action: () => {
            pane.tools.checked = !pane.tools.checked;
            pane.tools.dispatchEvent(new Event('change'));
          } },
          { separator: true },
          { label: 'AI keys...', icon: 'settings', shown: () => !b.keys.hidden, action: press(b.keys) },
          { label: 'Open in Chat', shown: () => shell.hasApp('chat') && !!shell.account, action: () => void shell.openApp('chat', 'agents') },
        ] },
        { label: 'View', items: [
          { label: 'Day', checked: () => chosen === 'day', action: () => void setLook('day') },
          { label: 'Night', checked: () => chosen === 'night', action: () => void setLook('night') },
          { label: 'Same as the desktop', checked: () => chosen === undefined, action: () => void setLook(undefined) },
        ] },
        helpMenu(shell, [], app),
      ],
      tools: [
        { id: 'new', label: 'New chat', icon: 'new', enabled: usable(b.newChat), action: press(b.newChat) },
        { id: 'stop', label: 'Stop the answer', icon: 'stop', enabled: usable(b.stop), action: press(b.stop) },
        '|',
        { widget: h('span', { class: 'assistant-model', title: 'Which AI answers' }, pane.pick) },
        // Pin: the AI chosen first on every computer this person uses (the pane keeps it in their files).
        { widget: b.pin },
      ],
    }, { layer: shell.menus, signal, scope: root, doc: () => pane.box, label: 'Assistant menu bar' });
    // Recent chats on the left, the tools and the snippet library on the right (assistant/sides.ts).
    const side = (sides = assistantSides(shell, pane, usable(b.newChat), signal));
    root.append(bar.el, h('div', { class: 'assistant-body' }, side.left, pane.el, side.right));

    // Alt+N, as File › New chat shows. Only this key is taken here: the bar's own shortcut binding would also take
    // Ctrl+C, Ctrl+A and the rest of Edit from the answers (copying a passage), so it is not turned on. No menu uses N.
    on(root, 'keydown', (e: KeyboardEvent) => {
      if (e.defaultPrevented || !shortcutMatches(e, 'Alt+N') || !usable(b.newChat)()) return;
      e.preventDefault();
      press(b.newChat)();
    }, signal);

    // A key added in Settings › AI (here or in another tab) shows when the person comes back to this window (not while
    // they use the model list, whose open list would close under them). Only the model list and the controls are read
    // again, as the list's own focus does: the conversation is not drawn again, so a selection or the place it was
    // scrolled to stays.
    let lastRead = Date.now();
    const readAgain = (target: EventTarget | null) => {
      if (target === pane.pick || Date.now() - lastRead < 1500) return;
      lastRead = Date.now();
      pane.pick.dispatchEvent(new FocusEvent('focus'));
    };
    on(root, 'focusin', (e: FocusEvent) => {
      const from = e.relatedTarget as Node | null;
      if (!from || !root.contains(from)) readAgain(e.target);
    }, signal);
    on(root, 'pointerdown', (e: PointerEvent) => readAgain(e.target), signal, { capture: true });

    chosen = (await readPrefs(shell.fs)).look;
    paintLook();
    await pane.shown();
    bar.refresh();
    side.refresh();
    pane.box.focus();
  },
};
