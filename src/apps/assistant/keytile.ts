// The parts the "your own key" AIs share in Settings › AI (claude.ts, openrouter.ts): a tile that says whether the key
// is set and opens that AI's settings in a pop-up (keyedProvider: the key box, the monthly limit, Save, Use, Remove my
// key and the cost log, so the key and money handling exist once), and the cost log in its own pop-up. Each AI gives
// only its own words and its model picker.
import { h, on, svg, type Child } from '../../core/dom.ts';
import { infoTip } from '../../shell/infotip.ts';
import { errorWords } from '../../shell/dialogs.ts';
import type { ServiceApi } from '../../net/service.ts';
import type { DialogLayer } from '../../shell/dialogs.ts';
import { aiSettingsChanged } from '../../ai/changed.ts';

/** Dollars as the cost log and limits show them: cents, or four places for less than a cent. */
export const money = (d: number): string => (d > 0 && d < 0.01 ? `$${d.toFixed(4)}` : `$${d.toFixed(2)}`);

interface LogRow {
  at: number;
  model: string;
  in: number;
  out: number;
  cost: number;
  note: string;
}

/** A reply this month whose reported cost was above the most it could cost (the server's ai_ledger_over). */
interface OverReply {
  at: number;
  model: string;
  cost: number;
  most: number;
}

/** Which tile: each has its own small picture. */
export type TileKind = 'claude' | 'openrouter' | 'localrunner';

/**
 * A small drawn picture for each tile: a speech bubble with a spark (Claude), a hub with routes (OpenRouter), a screen on
 * a stand (the Local runner, a PC at home).
 */
function tileIcon(kind: TileKind): SVGElement {
  const parts = kind === 'localrunner'
    ? [
      svg('rect', { x: 3, y: 5, width: 30, height: 20, rx: 2.5, class: 'ai-tile-fill' }),
      svg('rect', { x: 7, y: 9, width: 22, height: 12, rx: 1, class: 'ai-tile-mark' }),
      svg('path', { d: 'M18 25v5M11 31h14', class: 'ai-tile-line' }),
    ]
    : kind === 'claude'
    ? [
      svg('path', { d: 'M5 6h26a3 3 0 0 1 3 3v15a3 3 0 0 1-3 3H15l-7 6v-6H5a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3z', class: 'ai-tile-fill' }),
      svg('path', { d: 'M18 9.5l1.6 4.4 4.4 1.6-4.4 1.6-1.6 4.4-1.6-4.4-4.4-1.6 4.4-1.6z', class: 'ai-tile-mark' }),
    ]
    : [
      svg('path', { d: 'M18 18L6 7M18 18L30 7M18 18L6 29M18 18L30 29', class: 'ai-tile-line' }),
      svg('circle', { cx: 18, cy: 18, r: 6, class: 'ai-tile-fill' }),
      svg('circle', { cx: 6, cy: 7, r: 3.5, class: 'ai-tile-fill' }),
      svg('circle', { cx: 30, cy: 7, r: 3.5, class: 'ai-tile-fill' }),
      svg('circle', { cx: 6, cy: 29, r: 3.5, class: 'ai-tile-fill' }),
      svg('circle', { cx: 30, cy: 29, r: 3.5, class: 'ai-tile-fill' }),
    ];
  return svg('svg', { class: `ai-tile-icon ai-tile-${kind}`, viewBox: '0 0 36 36', width: 36, height: 36, 'aria-hidden': 'true' }, ...parts);
}

export interface KeyTile {
  el: HTMLButtonElement;
  /** `set`: "Set" (with `detail` under it, the model and this month's spend) or "Not set"; `null` shows `detail` alone. */
  show(set: boolean | null, detail: string): void;
}

/** The tile: picture, "Connect ..." and whether a key is set. The whole tile is the button that opens the pop-up. */
export function keyTile(kind: TileKind, title: string, enabled: boolean): KeyTile {
  const state = h('span', { class: 'ai-tile-state' });
  const detail = h('span', { class: 'ai-tile-detail' });
  const el = h('button', { type: 'button', class: 'ai-tile', disabled: !enabled, 'aria-haspopup': 'dialog' },
    tileIcon(kind),
    h('span', { class: 'ai-tile-text' }, h('span', { class: 'ai-tile-title' }, title), state, detail));
  return {
    el,
    show(set, text) {
      el.classList.toggle('set', set === true);
      state.textContent = set === null ? '' : set ? 'Set' : 'Not set';
      state.hidden = set === null;
      detail.textContent = text;
      detail.hidden = !text;
    },
  };
}

/** "Remove my key" asks first, naming the provider: the key is never shown again, so it would have to be pasted anew. */
export function confirmRemoveKey(dialogs: DialogLayer, provider: string): Promise<boolean> {
  return dialogs.confirm({
    title: `Remove your ${provider} key?`,
    text: `Your ${provider} key is deleted from this TOMLIN OS, and ${provider} cannot be asked until you paste a key again. The key itself still works at ${provider}.`,
    ok: 'Remove',
    danger: true,
  });
}

/** The month's cost log in its own pop-up: numbers only, as the server keeps them. */
export function showCostLog(dialogs: DialogLayer, api: ServiceApi, title: string): void {
  const logBody = h('tbody');
  const logHead = h('p', { class: 'ai-cloud-hint' }, 'Reading the cost log...');
  const body = h('div', { class: 'ai-key-dialog ai-cloud-log' }, logHead,
    h('table', { class: 'ai-log-table' }, h('thead', {}, h('tr', {}, h('th', {}, 'When'), h('th', {}, 'Model'), h('th', {}, 'Tokens in'), h('th', {}, 'Tokens out'), h('th', {}, 'Cost'), h('th', {}, 'Note'))), logBody));
  void dialogs.ask({ title, body, buttons: [{ label: 'Close', value: true, primary: true }], cancel: true });
  void (async () => {
    try {
      const r = await api.call<{ month: string; spent: number; cap: number; rows: LogRow[]; over?: OverReply | null }>('log');
      logHead.textContent = `${r.month}: ${money(r.spent)} of your ${money(r.cap)} limit. The log keeps numbers only, never what was asked or answered.`;
      // A reply reported above the most it could cost was booked in full, and the month now counts as at its limit.
      if (r.over) {
        logHead.after(h('p', { class: 'ai-cloud-hint ai-log-over', role: 'note' },
          `No more questions are sent this month: the reply on ${new Date(r.over.at * 1000).toLocaleDateString()} from ${r.over.model} was reported to cost ${money(r.over.cost)}, more than the most it could cost (${money(r.over.most)}). It was booked in full, as the service bills it.`));
      }
      logBody.replaceChildren(...r.rows.map(row => h('tr', {},
        h('td', {}, new Date(row.at * 1000).toLocaleString()), h('td', {}, row.model), h('td', {}, row.in.toLocaleString()),
        h('td', {}, row.out.toLocaleString()), h('td', {}, money(row.cost)), h('td', {}, row.note))));
      if (!r.rows.length) logBody.append(h('tr', {}, h('td', { colspan: '6' }, 'Nothing yet this month.')));
    } catch (error) {
      logHead.textContent = errorWords(error, 'The cost log could not be read.');
    }
  })();
}

/** What both services' settings say about the key and the money. */
export interface KeySettings {
  hasKey: boolean;
  /** The key's last four characters. */
  hint: string;
  model: string;
  cap: number;
  spent: number;
}

/** A service's model picker in its pop-up. */
export interface ModelPicker<S extends KeySettings> {
  /** Its rows, put between the key and the monthly limit. */
  rows: HTMLElement[];
  /** The model's name for the tile and the line saying what is saved. */
  name(s: S): string;
  /** Fills the picker from the settings just read. */
  paint?(s: S): void;
  /** Each time the pop-up opens. */
  open?(): void;
  /** The model in the picker differs from the saved one. */
  changed(saved: S): boolean;
  /** The model to send with Save. */
  toSave(saved: S | null): string;
  /** Before Use: null when it can be used, or what to do first. */
  missing?(saved: S): string | null;
}

export interface KeyedService<S extends KeySettings> {
  kind: 'claude' | 'openrouter';
  /** "Claude", "OpenRouter": in the title, the buttons and every message. */
  name: string;
  /** The key box's label and its name for screen readers. */
  keyLabel: string;
  keyName: string;
  /** What a key starts with ("sk-ant-"). */
  prefix: string;
  /** The words at the top of the pop-up. */
  about: Child[];
  /** Where to make a key, in the key's info tip. */
  makeKey: string;
  /** Shown on the tile while a new key is tried. */
  trying: string;
  /** The model picker; `say` puts words in the pop-up's message line. */
  picker(say: (text: string) => void): ModelPicker<S>;
}

export interface KeyedSection<S> {
  el: HTMLElement;
  refresh: () => Promise<void>;
  settings: () => S | null;
}

/**
 * A service's tile in Settings › AI and its pop-up: the key (sent once, never shown again, only its last four
 * characters), the model, the monthly limit, Save, Use, Remove my key and the cost log. The pop-up opens again after a
 * refused save with what was typed and the server's reason.
 */
export function keyedProvider<S extends KeySettings>(api: ServiceApi | null, dialogs: DialogLayer, signal: AbortSignal, onUse: (settings: S) => void, service: KeyedService<S>): KeyedSection<S> {
  const { name } = service;
  let current: S | null = null;
  let open = false;
  const tile = keyTile(service.kind, `Connect ${name}`, !!api);
  tile.show(null, api ? 'Checking...' : `${name} needs the desktop's server, which this copy does not have.`);

  const keyInput = h('input', { type: 'password', class: 'field', autocomplete: 'new-password', 'data-1p-ignore': '', 'data-lpignore': 'true', spellcheck: false, 'aria-label': service.keyName, placeholder: `${service.prefix}...` });
  const capInput = h('input', { type: 'number', class: 'field ai-cap', min: '0', max: '1000', step: '0.5', 'aria-label': 'Monthly limit in US dollars' });
  const forgetBtn = h('button', { type: 'button', class: 'btn danger' }, 'Remove my key');
  const logBtn = h('button', { type: 'button', class: 'btn' }, 'Cost log...');
  const formMsg = h('p', { class: 'ai-cloud-msg', role: 'status' });
  const keyNote = h('span', { class: 'ai-cloud-hint' });
  const stateLine = h('p', { class: 'ai-key-state' });
  const picker = service.picker(text => (formMsg.textContent = text));
  const body = h('div', { class: 'ai-key-dialog' },
    h('p', { class: 'ai-key-about' }, ...service.about),
    stateLine,
    h('label', { class: 'ai-row' }, h('span', {}, service.keyLabel), keyInput),
    h('p', { class: 'ai-cloud-hint' }, keyNote),
    ...picker.rows,
    h('label', { class: 'ai-row' }, h('span', {}, 'Monthly limit, US$'), capInput),
    h('p', { class: 'ai-cloud-hint' }, `${name} is not asked once a question could take the month past this limit. $0 stops it. `, infoTip('the monthly limit', 'Before each question, the most it could cost is checked against this limit.')),
    h('p', { class: 'ai-cloud-hint' }, 'Whoever runs this server could use your key: save it only on a server you trust. ', infoTip('your key', `It is kept encrypted on this server and never shown again, only its last four characters. ${service.makeKey}`)),
    h('div', { class: 'row-buttons' }, logBtn, forgetBtn),
    formMsg);

  const summary = (s: S): string => `${picker.name(s)} · ${money(s.spent)} of your ${money(s.cap)} limit used this month`;
  function paintTile(): void {
    const s = current;
    if (s) tile.show(s.hasKey, s.hasKey ? summary(s) : '');
  }

  function paint(): void {
    const s = current;
    if (!s) return;
    paintTile();
    stateLine.textContent = s.hasKey ? `Your key ending ${s.hint} · ${summary(s)}.` : 'No key saved yet.';
    picker.paint?.(s);
    capInput.value = String(s.cap);
    keyNote.textContent = s.hasKey ? `A key ending ${s.hint} is saved. Leave the box empty to keep it; paste a new one to replace it.` : `Paste your key; it starts with ${service.prefix}.`;
    forgetBtn.hidden = !s.hasKey;
  }

  async function refresh(): Promise<void> {
    if (!api) return;
    try {
      current = await api.call<S>('settings');
      paint();
    } catch (error) {
      tile.show(null, errorWords(error, `The ${name} settings could not be read.`));
    }
  }

  /** What is in the boxes differs from what is saved. */
  const changed = (): boolean => !!keyInput.value.trim() || (!!current && (picker.changed(current) || Number(capInput.value) !== current.cap));

  /** Saves what is in the boxes. A refusal leaves the server's words in the pop-up, and the boxes as they were. */
  async function save(): Promise<boolean> {
    if (!api) return false;
    tile.show(null, keyInput.value.trim() ? service.trying : 'Saving...');
    try {
      await api.call('save', { body: { key: keyInput.value.trim(), model: picker.toSave(current), cap: capInput.value } });
      aiSettingsChanged.emit();
      keyInput.value = '';
      formMsg.textContent = '';
      await refresh();
      return true;
    } catch (error) {
      formMsg.textContent = errorWords(error, 'It could not be saved.');
      paintTile();
      return false;
    }
  }

  async function openDialog(): Promise<void> {
    if (!api || open) return;
    open = true;
    paint();
    picker.open?.();
    try {
      for (;;) {
        const answer = await dialogs.ask<'save' | 'use' | 'cancel'>({
          title: `Connect ${name}`,
          body,
          buttons: [
            { label: 'Save', value: 'save', primary: true },
            ...(current?.hasKey ? [{ label: `Use ${name}`, value: 'use' as const }] : []),
            { label: 'Cancel', value: 'cancel' },
          ],
          cancel: 'cancel',
          focus: () => keyInput,
        });
        if (answer === 'cancel') break;
        // Use keeps what was changed in the boxes first.
        if ((answer === 'save' || changed()) && !(await save())) continue;
        if (answer === 'use' && current?.hasKey) {
          const first = picker.missing?.(current) ?? null;
          if (first) {
            formMsg.textContent = first;
            continue;
          }
          onUse(current);
        }
        break;
      }
    } finally {
      keyInput.value = '';
      formMsg.textContent = '';
      open = false;
    }
  }

  if (api) {
    on(tile.el, 'click', () => void openDialog(), signal);
    on(forgetBtn, 'click', async () => {
      if (!(await confirmRemoveKey(dialogs, name))) return;
      formMsg.textContent = 'Removing...';
      try {
        await api.call('forget', { body: {} });
        aiSettingsChanged.emit();
        keyInput.value = '';
        await refresh();
        formMsg.textContent = 'Your key was removed from this TOMLIN OS.';
      } catch (error) {
        formMsg.textContent = errorWords(error, 'It could not be removed.');
      }
    }, signal);
    on(logBtn, 'click', () => showCostLog(dialogs, api, `${name} cost log`), signal);
  }
  return { el: tile.el, refresh, settings: () => current };
}
