// The Local runner in Settings › AI (server/api/localrunner.php): an AI model running in Tomlin or llama-server, on this
// PC or another PC at home. The owner sets its address (and an optional key, which goes to the server once and never
// comes back, only its last four characters); everyone signed in can then talk to it in Assistant and Chat › Agents,
// where it shows as "Local runner: <model>". The server checks the address is this PC or the home network only.
import { askIdentity } from '../../auth/identity.ts';
import { h, on } from '../../core/dom.ts';
import { infoTip } from '../../shell/infotip.ts';
import { errorWords } from '../../shell/dialogs.ts';
import type { ServiceApi } from '../../net/service.ts';
import type { Shell } from '../../shell/types.ts';
import { keyTile } from './keytile.ts';
import { runnerName, type LocalRunnerSettings } from './runner.ts';
import { aiSettingsChanged } from '../../ai/changed.ts';

export interface RunnerSection {
  el: HTMLElement;
  refresh: () => Promise<void>;
  settings: () => LocalRunnerSettings | null;
}

/**
 * The Local runner tile of Settings › AI: "Connect a Local runner" and whether it is set. For the owner it opens a
 * pop-up with the address, the optional key, Test, Save, Use and Remove; for everyone else it only says what is set.
 */
export function localRunnerSection(api: ServiceApi | null, shell: Shell, signal: AbortSignal, onUse: (s: LocalRunnerSettings) => void): RunnerSection {
  const { dialogs } = shell;
  let current: LocalRunnerSettings | null = null;
  let open = false;
  const tile = keyTile('localrunner', 'Connect a Local runner', !!api);
  tile.show(null, api ? 'Checking...' : 'The Local runner needs the desktop\'s server, which this copy does not have.');

  const urlInput = h('input', { type: 'text', class: 'field', autocomplete: 'off', spellcheck: false, 'aria-label': 'Runner address' });
  const keyInput = h('input', { type: 'password', class: 'field', autocomplete: 'new-password', 'data-1p-ignore': '', 'data-lpignore': 'true', spellcheck: false, 'aria-label': 'Runner key (optional)' });
  const clearKey = h('input', { type: 'checkbox' });
  const clearRow = h('label', { class: 'check-row' }, clearKey, ' Remove the saved key');
  const testBtn = h('button', { type: 'button', class: 'btn' }, 'Test');
  const forgetBtn = h('button', { type: 'button', class: 'btn danger' }, 'Remove the Local runner');
  const testLine = h('p', { class: 'ai-cloud-hint', role: 'status' });
  const formMsg = h('p', { class: 'ai-cloud-msg', role: 'status' });
  const keyNote = h('span', { class: 'ai-cloud-hint' });
  const stateLine = h('p', { class: 'ai-key-state' });
  const body = h('div', { class: 'ai-key-dialog' },
    h('p', { class: 'ai-key-about' }, 'An AI model running in Tomlin or llama-server, on this PC or another PC at home. It is free, and what you send stays on your home network. ',
      infoTip('the Local runner', 'Start the model in Tomlin (or llama-server) first, then type its address here. Everyone signed in to this TOMLIN OS can use it; only you can change it.')),
    stateLine,
    h('label', { class: 'ai-row' }, h('span', {}, 'Address'), urlInput),
    h('p', { class: 'ai-cloud-hint' }, 'This PC (127.0.0.1) or a PC on your home network (an address starting 10., 172.16. to 172.31. or 192.168.), with its port. Nothing on the internet.'),
    h('label', { class: 'ai-row' }, h('span', {}, 'Key (optional)'), keyInput),
    h('p', { class: 'ai-cloud-hint' }, keyNote),
    clearRow,
    h('div', { class: 'row-buttons' }, testBtn, forgetBtn),
    testLine,
    formMsg);

  function paint(): void {
    const s = current;
    if (!s) return;
    tile.show(s.set, s.set ? runnerName(s) : (s.owner ? '' : 'The owner of this desktop sets it up.'));
    tile.el.disabled = !api || (!s.owner && !s.set);
    stateLine.textContent = s.set ? `Saved: ${s.url}${s.hasKey ? ` with a key ending ${s.hint}` : ''} · ${runnerName(s)}.` : 'Not set up yet.';
    if (!urlInput.value) urlInput.value = s.url || s.defaultUrl;
    keyNote.textContent = s.hasKey
      ? `A key ending ${s.hint} is saved. Leave the box empty to keep it. A new address clears it unless you type the key again.`
      : 'Only if you started the runner with a key (llama-server --api-key). Most home runners have none.';
    clearRow.hidden = !s.hasKey;
    forgetBtn.hidden = !s.set;
  }

  async function refresh(): Promise<void> {
    if (!api) return;
    try {
      current = await api.call<LocalRunnerSettings>('settings');
      paint();
      // The model it has loaded now (a few seconds at most: a runner switched off keeps the name last seen).
      // Not waited for, so Save and the pop-up never hang on a runner that is slow to answer.
      if (current.set) {
        const s = current;
        void api.call<{ model: string }>('models', { signal: AbortSignal.timeout(4000) }).then(r => {
          s.model = r.model || s.model;
          if (current === s) paint();
        }, () => {
          // Not answering just now.
        });
      }
    } catch (error) {
      tile.show(null, errorWords(error, 'The Local runner settings could not be read.'));
    }
  }

  async function test(): Promise<void> {
    if (!api) return;
    testBtn.disabled = true;
    testLine.textContent = 'Asking the runner which model it has loaded...';
    try {
      const r = await api.call<{ model: string; models: string[] }>('test', { body: { url: urlInput.value.trim(), key: keyInput.value.trim() } });
      testLine.textContent = r.model ? `It answers. Loaded: ${r.model}${r.models.length > 1 ? ` (and ${r.models.length - 1} more)` : ''}.` : 'It answers, but has no model loaded. Load one in Tomlin, then test again.';
      if (current?.url === urlInput.value.trim() && r.model) current.model = r.model;
    } catch (error) {
      testLine.textContent = errorWords(error, 'The runner did not answer.');
    } finally {
      testBtn.disabled = false;
    }
  }

  /** Saves what is in the boxes, after the owner's password. */
  async function save(): Promise<boolean> {
    if (!api) return false;
    const who = await askIdentity(shell, { title: 'Save the Local runner?', text: `This TOMLIN OS will talk to the AI runner at ${urlInput.value.trim() || 'the address typed'}, for everyone signed in to it.`, ok: 'Save', signal });
    if (!who) return false;
    formMsg.textContent = 'Saving...';
    try {
      await api.call('save', { body: { url: urlInput.value.trim(), key: keyInput.value.trim(), clearKey: clearKey.checked, ...who } });
      aiSettingsChanged.emit();
      keyInput.value = '';
      clearKey.checked = false;
      formMsg.textContent = '';
      await refresh();
      return true;
    } catch (error) {
      formMsg.textContent = errorWords(error, 'It could not be saved.');
      return false;
    }
  }

  const changed = (): boolean => !!keyInput.value.trim() || clearKey.checked || urlInput.value.trim() !== (current?.url ?? '');

  async function openDialog(): Promise<void> {
    if (!api || open || !current) return;
    if (!current.owner) {
      if (current.set) onUse(current);
      return;
    }
    open = true;
    urlInput.value = '';
    testLine.textContent = '';
    paint();
    try {
      for (;;) {
        const answer = await dialogs.ask<'save' | 'use' | 'cancel'>({
          title: 'Connect a Local runner',
          body,
          buttons: [
            { label: 'Save', value: 'save', primary: true },
            ...(current?.set ? [{ label: 'Use the Local runner', value: 'use' as const }] : []),
            { label: 'Cancel', value: 'cancel' },
          ],
          cancel: 'cancel',
          focus: () => urlInput,
        });
        if (answer === 'cancel') break;
        if ((answer === 'save' || changed()) && !(await save())) continue;
        if (answer === 'use' && current?.set) onUse(current);
        break;
      }
    } finally {
      keyInput.value = '';
      clearKey.checked = false;
      formMsg.textContent = '';
      open = false;
    }
  }

  if (api) {
    on(tile.el, 'click', () => void openDialog(), signal);
    on(testBtn, 'click', () => void test(), signal);
    on(forgetBtn, 'click', async () => {
      const ok = await dialogs.confirm({ title: 'Remove the Local runner?', text: 'Its address and key are deleted from this TOMLIN OS, for everyone. The runner itself keeps running.', ok: 'Remove', danger: true });
      if (!ok) return;
      try {
        await api.call('forget', { body: {} });
        aiSettingsChanged.emit();
        urlInput.value = '';
        await refresh();
        formMsg.textContent = 'The Local runner was removed from this TOMLIN OS.';
      } catch (error) {
        formMsg.textContent = errorWords(error, 'It could not be removed.');
      }
    }, signal);
  }
  return { el: tile.el, refresh, settings: () => current };
}
