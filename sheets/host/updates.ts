// Updates: the program reads the published list of the newest version (sheets/latest.json in the project's Git
// repository on GitHub, which points at the installer attached to that version's GitHub release). An installer is
// used only if it carries this program's own signature, so a changed or broken download is refused. Installing closes
// the program, runs the installer without questions and starts the program again. The steps themselves are in
// src-tauri/src/update.rs; this side asks and explains.
import { h } from '../../src/core/dom.ts';
import type { DialogLayer } from '../../src/shell/dialogs.ts';
import { appVersion, PRODUCT } from './about.ts';
import { readValue, writeValue } from './prefs.ts';
import { invoke, tauri } from './tauri.ts';

interface UpdateInfo { version: string; notes: string }

export interface UpdateContext {
  dialogs: DialogLayer;
  toast(message: string, action?: { label: string; run: () => void }): void;
  /** Names of other windows with unsaved changes. */
  otherUnsaved(): Promise<string[]>;
  /** This window's "save changes?" question; false when the person cancelled. */
  runGuards(): Promise<boolean>;
}

/** How long a quiet check at start-up waits after the last one. */
const QUIET_GAP_MS = 12 * 60 * 60 * 1000;

/** The program's answer (it starts with what kind of fault it is) in words: the fault, the reason, the way out. */
function offlineWords(error: unknown): string {
  const raw = String(error ?? '');
  if (raw.startsWith('SIGNATURE')) return 'The update that was downloaded does not carry this program\'s signature, so it was not installed. Nothing was changed. Try again later.';
  if (raw.startsWith('BADLIST') || raw.startsWith('BADFILE')) return 'The update that was found could not be read, so nothing was installed. Nothing was changed. Try again later.';
  if (raw.startsWith('CHANGED')) return 'A newer version was published after this one was shown, so nothing was installed. Nothing was changed. Check for updates again to see it.';
  if (raw.startsWith('NOTREADY')) return 'The downloaded update was not found, so nothing was installed. Nothing was changed. Try again.';
  if (raw.startsWith('NOTFOUND')) return 'No list of new versions has been published yet, so there is nothing to install. Nothing was changed.';
  if (raw.startsWith('DISK')) return 'The update was downloaded but could not be started, because Windows did not allow it to be saved in the temporary folder. Nothing was changed. Free some space on drive C, then try again.';
  return 'The list of new versions could not be reached. Check that this computer is connected to the internet, then try again. Nothing was changed.';
}

/** A quiet check a few seconds after start-up, at most twice a day; says something only when there is a new version. */
export function startupUpdateCheck(ctx: UpdateContext): void {
  if (!tauri) return;
  const last = readValue<number>('update-checked') ?? 0;
  if (Date.now() - last < QUIET_GAP_MS) return;
  window.setTimeout(async () => {
    try {
      const update = await invoke<UpdateInfo | null>('update_check');
      writeValue('update-checked', Date.now());
      if (update && readValue<string>('update-skipped') !== update.version) {
        ctx.toast(`${PRODUCT} ${update.version} is available.`, { label: 'See what is new', run: () => void offer(ctx, update) });
      }
    } catch {
      // Offline or GitHub unreachable: tried again next start; Check for updates says why.
    }
  }, 6000);
}

/** File > Check for updates. */
export async function checkForUpdates(ctx: UpdateContext): Promise<void> {
  if (!tauri) {
    await ctx.dialogs.alert('Check for updates', 'Updates are checked by the installed program.');
    return;
  }
  ctx.toast('Checking for updates...');
  let update: UpdateInfo | null;
  try {
    update = await invoke<UpdateInfo | null>('update_check');
    writeValue('update-checked', Date.now());
  } catch (error) {
    await ctx.dialogs.alert('Could not check for updates', offlineWords(error));
    return;
  }
  if (!update) {
    await ctx.dialogs.alert('You are up to date', `${PRODUCT} ${await appVersion()} is the newest version.`);
    return;
  }
  await offer(ctx, update);
}

async function offer(ctx: UpdateContext, manifest: UpdateInfo): Promise<void> {
  const current = await appVersion();
  const notes = manifest.notes.trim();
  const body = h('div', { class: 'update-offer' },
    h('p', { class: 'dialog-text' }, `Version ${manifest.version} is available. You have ${current}.`),
    notes ? h('div', { class: 'update-notes' }, ...notes.split(/\r?\n/).filter(Boolean).map(line => h('p', {}, line.replace(/^[-*]\s*/, '• ')))) : null,
    h('p', { class: 'dialog-detail' }, `Installing closes ${PRODUCT}, updates it and opens it again. It takes under a minute.`),
  );
  const answer = await ctx.dialogs.ask<'install' | 'later' | 'skip'>({
    title: `Update ${PRODUCT}`,
    body,
    buttons: [
      { label: 'Install and restart', value: 'install', primary: true },
      { label: 'Skip this version', value: 'skip' },
      { label: 'Later', value: 'later' },
    ],
    cancel: 'later',
  });
  if (answer === 'skip') writeValue('update-skipped', manifest.version);
  if (answer !== 'install') return;
  await installUpdate(ctx, manifest.version);
}

/**
 * Downloads the version that was shown, then asks every window again right before the program closes: the download
 * can take minutes, and anything changed meanwhile must not be lost. If anything is unsaved, the program stays open.
 */
export async function installUpdate(ctx: UpdateContext, version: string): Promise<void> {
  const unsavedWords = (names: string[]) => unsavedText(names, 'install the update again from File > Check for updates');
  const before = await ctx.otherUnsaved();
  if (before.length) {
    await ctx.dialogs.alert('Save your other work first', unsavedWords(before));
    return;
  }
  ctx.toast(`Downloading ${PRODUCT} ${version}...`);
  try {
    await invoke('update_download', { version });
  } catch (error) {
    if (String(error) === 'UPTODATE') await ctx.dialogs.alert('You are up to date', `${PRODUCT} ${await appVersion()} is the newest version.`);
    else await ctx.dialogs.alert('The update was not installed', offlineWords(error));
    return;
  }
  // Asked again now: the program closes next.
  const after = await ctx.otherUnsaved();
  if (after.length) {
    await ctx.dialogs.alert('Save your other work first', unsavedWords(after));
    return;
  }
  if (!(await ctx.runGuards())) return;
  try {
    // On Windows this ends the program once the installer has started; the installer opens it again.
    await invoke('update_start');
    await tauri!.process.relaunch();
  } catch (error) {
    await ctx.dialogs.alert('The update was not installed', offlineWords(error));
  }
}

/** How a window that is open but gave no answer in time is listed: it may be busy with unsaved work. */
export const NO_ANSWER = 'a window that did not answer';

/** "These windows have changes that are not saved: ..." and the way out; `then` is what to do again afterwards. */
function unsavedText(names: string[], then: string): string {
  const busy = names.includes(NO_ANSWER) ? ' A window that did not answer may be busy, so its work is treated as not saved.' : '';
  return `These windows have changes that are not saved: ${names.join(', ')}.${busy} Save or close them, then ${then}.`;
}

/** The labels of the program's other windows, as the program lists them; null when it cannot say. */
function otherLabels(ownLabel: string): string[] | null {
  try {
    const all = tauri?.window?.getAll?.();
    return all ? all.map(w => w.label).filter(label => label !== ownLabel) : null;
  } catch {
    return null;
  }
}

/**
 * The names of other windows with unsaved changes, told apart from this one by window label (titles can repeat).
 * Every window answers, saved or not, so one that is open but has not answered within the wait (its page busy, or
 * still starting) is counted as unsaved and listed as NO_ANSWER: a late answer must never let the program close over
 * unsaved work. The wait ends early once every open window has answered.
 */
export async function unsavedElsewhere(ownLabel: string, waitMs = 300): Promise<string[]> {
  if (!tauri) return [];
  const nonce = crypto.randomUUID();
  const names: string[] = [];
  const answered = new Set<string>();
  const known = otherLabels(ownLabel);
  let allAnswered: () => void = () => undefined;
  const done = new Promise<void>(resolve => { allAnswered = resolve; });
  const stop = await tauri.event.listen<{ nonce: string; name: string; label?: string; dirty?: boolean }>('sheets-dirty', e => {
    if (e.payload.nonce !== nonce || e.payload.label === ownLabel) return;
    if (e.payload.label !== undefined) answered.add(e.payload.label);
    // An answer without "dirty" comes from a window that answers only when it has changes.
    if (e.payload.dirty !== false) names.push(e.payload.name);
    if (known && known.every(label => answered.has(label))) allAnswered();
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await tauri.event.emit('sheets-who-is-dirty', { nonce });
    if (known && !known.length) allAnswered();
    await Promise.race([done, new Promise<void>(r => { timer = setTimeout(r, waitMs); })]);
  } finally {
    clearTimeout(timer);
    stop();
  }
  for (const label of known ?? []) if (!answered.has(label)) names.push(NO_ANSWER);
  return names;
}

/**
 * File > Exit: ending the program closes every window at once, so the other windows are asked first, as an update
 * does. While any has unsaved work (or does not answer) the program stays open and says which. Then this window's
 * own "save changes?", then the others once more, as that question can stay on screen for a while.
 */
export async function exitProgram(ctx: Pick<UpdateContext, 'dialogs' | 'otherUnsaved' | 'runGuards'>): Promise<void> {
  const refuse = (names: string[]) => ctx.dialogs.alert('Save your other work first', unsavedText(names, `exit ${PRODUCT} again`));
  const before = await ctx.otherUnsaved();
  if (before.length) return refuse(before);
  if (!(await ctx.runGuards())) return;
  const after = await ctx.otherUnsaved();
  if (after.length) return refuse(after);
  await tauri?.process.exit(0);
}
