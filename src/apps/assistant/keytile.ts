// The parts the "your own key" AIs share in Settings › AI (claude.ts, openrouter.ts): a tile that says whether the key
// is set and opens that AI's settings in a pop-up, and the cost log in its own pop-up.
import { h, svg } from '../../core/dom.ts';
import { errorWords } from '../../shell/dialogs.ts';
import type { ServiceApi } from '../../net/service.ts';
import type { DialogLayer } from '../../shell/dialogs.ts';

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

/** A small drawn picture for each tile: a speech bubble with a spark (Claude), a hub with routes (OpenRouter). */
function tileIcon(kind: 'claude' | 'openrouter'): SVGElement {
  const parts = kind === 'claude'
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
export function keyTile(kind: 'claude' | 'openrouter', title: string, enabled: boolean): KeyTile {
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
