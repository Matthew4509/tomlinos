// Settings › AI: where the built-in AI and the keys for AI services are set up. Talking to an AI happens in Chat ›
// Agents (and the Panel's chat); this part only chooses and keeps things.
//   Built-in AI: which models there are and where each comes from; the owner can save a model's files on this TOMLIN OS
//   (so browsers fetch it from here, not Hugging Face) or remove them; Find AI models adds more.
//   On a drive: Save model to a drive... and Load model from a drive... (drivemodel.ts), with a progress bar and Stop.
//   Your model list: each person's favourites (listed first in Chat › Agents), models hidden from that list, and
//   "Disconnect when idle" (assistant/prefs.ts).
//   Claude: the person's own Anthropic key, model and monthly limit (claude.ts).
//   OpenRouter: the person's own OpenRouter key, for hundreds of models from many makers (openrouter.ts).
//   Local runner: a model in Tomlin or llama-server on this PC or the home network, set by the owner (localrunner.ts).
import { askIdentity } from '../../auth/identity.ts';
import { errorWords } from '../../shell/dialogs.ts';
import { h, on } from '../../core/dom.ts';
import { formatSize } from '../../core/format.ts';
import { ServiceApi } from '../../net/service.ts';
import type { Shell } from '../../shell/types.ts';
import { infoTip } from '../../shell/infotip.ts';
import { BUILT_IN_MODELS, checkDevice, modelLabel, OnDevice } from './engine.ts';
import { claudeSection } from './claude.ts';
import { aiSettingsChanged } from '../../ai/changed.ts';
import { openRouterSection } from './openrouter.ts';
import { localRunnerSection } from './localrunner.ts';
import { hasFolderPicker, NO_FOLDER_PICKER, pickDriveFolder, pickUploadFolder } from '../../shell/drive.ts';
import { copyToServer, DriveRefused, downloadModel, filesFromPins, loadModelFromDrive, moveInBrowser, saveModelToDrive, type ModelFile } from './drivemodel.ts';
import { listModels, removeModel, saveModel, sourceWords, withMyModels, type ModelInfo } from './models.ts';
import { IDLE_MINUTES, orderModels, readPrefs, withFavourite, withHidden, changePrefs as changePrefsFile, type AiPrefs } from './prefs.ts';
import { onTrustedChoice } from './trusted.ts';

export function aiSettings(shell: Shell, signal: AbortSignal): HTMLElement {
  const modelsApi = shell.account ? new ServiceApi(shell.account.api.base, 'models') : null;
  const service = shell.account ? new ServiceApi(shell.account.api.base, 'ai') : null;

  let models: ModelInfo[] = [];
  let owner = false;
  let savingId: string | null = null;
  const deviceLine = h('p', { class: 'hint' }, 'Checking this device...');
  const listProblem = h('p', { class: 'hint', role: 'status', hidden: true });
  const pick = h('select', { class: 'field', 'aria-label': 'Built-in model' });
  const modelNote = h('p', { class: 'hint' });
  const sourceLine = h('p', { class: 'hint' });
  const saveBtn = h('button', { type: 'button', class: 'btn' }, 'Save to this TOMLIN OS');
  const stopSaveBtn = h('button', { type: 'button', class: 'btn', hidden: true }, 'Stop saving');
  const removeBtn = h('button', { type: 'button', class: 'btn danger' }, 'Remove from this TOMLIN OS');
  const saveBar = h('progress', { class: 'ai-progress', max: 1, value: 0, hidden: true });
  const saveText = h('p', { class: 'hint ai-save-text', role: 'status' });
  const waitLine = h('p', { class: 'hint', hidden: true });
  const retiredBox = h('div', {});
  const ownerBox = h('div', { hidden: true },
    h('p', { class: 'hint' }, 'As the owner you can save this model on your server, so browsers fetch it from here, not Hugging Face.'),
    h('div', { class: 'row-buttons' }, saveBtn, stopSaveBtn, removeBtn), waitLine, saveBar, saveText);
  const findBtn = h('button', { type: 'button', class: 'btn' }, 'Find AI models...');
  // ---- On a drive (a USB stick, another disk) ----
  const driveSaveBtn = h('button', { type: 'button', class: 'btn' }, 'Save model to a drive...');
  const driveLoadBtn = h('button', { type: 'button', class: 'btn' }, 'Load model from a drive...');
  const driveStopBtn = h('button', { type: 'button', class: 'btn', hidden: true }, 'Stop');
  const driveServer = h('input', { type: 'checkbox' });
  const driveServerRow = h('label', { class: 'check-row', hidden: true }, driveServer, ' When loading, also copy it onto this TOMLIN OS (the owner only), so browsers get it from here');
  const driveBar = h('progress', { class: 'ai-progress', max: 1, value: 0, hidden: true, 'aria-label': 'Drive progress' });
  const driveText = h('p', { class: 'hint', role: 'status' });
  const driveBox = h('div', { class: 'ai-drive' },
    h('p', { class: 'hint' }, 'Put a model on a USB stick or another drive, or load one from it: it then starts with no download. Every file is checked against its checksum.'),
    h('div', { class: 'row-buttons' }, driveSaveBtn, driveLoadBtn, driveStopBtn), driveServerRow, driveBar, driveText);
  let driveJob: AbortController | null = null;
  // Closing Settings stops a drive job that is running (one listener, whichever job it is).
  signal.addEventListener('abort', () => driveJob?.abort(), { once: true });
  const myList = h('div', { class: 'ai-mylist', role: 'list', 'aria-label': 'Your model list' });
  const idleBox = h('input', { type: 'checkbox' });
  const chatBtn = h('button', { type: 'button', class: 'btn primary' }, 'Open Chat › Agents');
  // What the AI may do by itself, and what a locked screen does to a model on this computer.
  const autoBox = h('input', { type: 'checkbox' });
  const saveBox = h('input', { type: 'checkbox' });
  const bakBox = h('input', { type: 'checkbox', checked: true });
  const lockPick = h('select', { class: 'field', 'aria-label': 'When the screen locks' },
    h('option', { value: 'keep' }, 'Keep the model loaded'),
    h('option', { value: 'free' }, 'Free the CPU and GPU'));

  const chosen = () => models.find(m => m.id === pick.value) ?? null;
  function paint(): void {
    const m = chosen();
    const b = BUILT_IN_MODELS.find(x => x.id === pick.value);
    modelNote.textContent = b && m ? `${b.name}, made by ${b.maker} (${b.licence}): ${b.note} (about ${(m.vram / 1024).toFixed(1)} GB of graphics memory).`
      : m?.mine ? `${modelLabel(m.id)}: one you added from Hugging Face. Read its model card for its licence. About ${(m.vram / 1024).toFixed(1)} GB of graphics memory.` : '';
    sourceLine.textContent = m ? sourceWords(m, formatSize) : '';
    // Saving on the server is for the built-in models; one a person added always comes from Hugging Face.
    ownerBox.hidden = !owner || !m || !!m.mine;
    const saving = savingId !== null;
    // Removed less than a day ago: it can be saved again only then (gigabytes are not pulled again and again).
    const wait = !saving && m && !m.saved && !m.saving ? (m.resaveWait ?? 0) : 0;
    saveBtn.hidden = !m || m.saved || saving || wait > 0;
    saveBtn.textContent = m?.saving ? 'Carry on saving' : 'Save to this TOMLIN OS';
    waitLine.hidden = wait <= 0;
    if (wait > 0 && m) {
      const at = new Date(Date.now() + wait * 1000);
      waitLine.textContent = `${m.name} can be saved here again after ${at.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}; until then browsers fetch it from Hugging Face.`;
    }
    stopSaveBtn.hidden = !saving;
    removeBtn.hidden = !m || (!m.saved && !m.saving) || saving;
    pick.disabled = saving || !!driveJob;
    driveSaveBtn.hidden = !m || !!driveJob;
    driveLoadBtn.hidden = !!driveJob;
    driveStopBtn.hidden = !driveJob;
    driveServerRow.hidden = !owner || !!driveJob;
  }

  async function fill(): Promise<void> {
    const list = await listModels(modelsApi);
    listProblem.textContent = list.problem ? `The built-in models could not be listed: ${list.problem}` : '';
    listProblem.hidden = !list.problem;
    models = await withMyModels(list.models, shell.fs);
    owner = list.owner;
    const was = pick.value;
    pick.replaceChildren(...models.map(m => h('option', { value: m.id }, `${modelLabel(m.id)} (${formatSize(m.bytes)}${m.mine ? ', you added it' : m.saved ? ', saved here' : ', from Hugging Face'})`)));
    // A model this TOMLIN OS no longer offers but still holds: the owner can free its space.
    retiredBox.replaceChildren(...(list.owner ? list.retired : []).map(r => {
      const b = h('button', { type: 'button', class: 'btn danger' }, `Remove ${r.name}`);
      on(b, 'click', async () => {
        const who = await askIdentity(shell, { title: `Remove ${r.name} from this TOMLIN OS?`, text: `It is no longer one of the built-in models. Its files (${formatSize(r.bytes)}) are deleted from the server.`, ok: 'Remove', danger: true, signal });
        if (!who || !modelsApi) return;
        try {
          await removeModel(modelsApi, r.id, who);
          saveText.textContent = `${r.name} was removed from this TOMLIN OS.`;
        } catch (error) {
          saveText.textContent = errorWords(error, 'It could not be removed.');
        }
        await fill();
      }, signal);
      return h('p', { class: 'hint' }, `${r.name} is still saved on this TOMLIN OS (${formatSize(r.bytes)}) but is no longer offered. `, b);
    }));
    pick.value = models.some(m => m.id === was) ? was : (models[0]?.id ?? '');
    paint();
    await paintMyList();
  }

  // ---- Your model list ----
  async function changePrefs(change: (p: AiPrefs) => AiPrefs): Promise<void> {
    try {
      await changePrefsFile(shell.fs, change);
      aiSettingsChanged.emit();
    } catch (error) {
      await shell.report('Could not keep your AI choices', error);
    }
    await paintMyList();
  }
  async function paintMyList(): Promise<void> {
    const prefs = await readPrefs(shell.fs);
    idleBox.checked = prefs.idleDisconnect;
    autoBox.checked = prefs.autoApprove === true;
    saveBox.checked = prefs.autoSave === true;
    bakBox.checked = prefs.noBak !== true;
    lockPick.value = prefs.lockFrees ? 'free' : 'keep';
    // In Chat's order (favourites first, in the order starred); hidden ones stay here, so they can come back.
    const ordered = orderModels(models, { ...prefs, hidden: [] });
    myList.replaceChildren(...ordered.map(m => {
      const fav = prefs.favourites.includes(m.id);
      const hidden = prefs.hidden.includes(m.id);
      const star = h('button', { type: 'button', class: 'btn ai-star', 'aria-pressed': String(fav), 'aria-label': `Favourite: ${modelLabel(m.id)}`, title: fav ? 'A favourite: listed first in Chat › Agents. Press to take it off.' : 'Make it a favourite: listed first in Chat › Agents, and the first is chosen when Chat opens.' }, fav ? '★' : '☆');
      const show = h('input', { type: 'checkbox', checked: !hidden, 'aria-label': `Show ${modelLabel(m.id)} in Chat › Agents` });
      on(star, 'click', () => void changePrefs(p => withFavourite(p, m.id, !fav)), signal);
      on(show, 'change', () => void changePrefs(p => withHidden(p, m.id, !show.checked)), signal);
      return h('div', { class: 'ai-mylist-row' + (hidden ? ' off' : ''), role: 'listitem' }, star,
        h('span', { class: 'ai-mylist-name' }, modelLabel(m.id), h('span', { class: 'hint' }, ` ${formatSize(m.bytes)}${m.mine ? ', you added it' : ''}`)),
        h('label', { class: 'ai-mylist-show' }, show, ' Show in Chat'));
    }));
  }

  on(pick, 'change', paint, signal);
  on(saveBtn, 'click', async () => {
    const m = chosen();
    if (!m || !modelsApi || savingId) return;
    // Starting a save asks for the owner's password; carrying on a stopped one was asked for when it started.
    const who = m.saving ? null : await askIdentity(shell, { title: `Save ${m.name} to this TOMLIN OS?`, text: `Its files (${formatSize(m.bytes)}) are fetched onto the server, and browsers then get it from here.`, ok: 'Save', signal });
    if ((!m.saving && !who) || savingId) return;
    savingId = m.id;
    paint();
    saveBar.hidden = false;
    saveText.textContent = 'Starting the save...';
    try {
      const done = await saveModel(modelsApi, m.id, (have, total) => {
        saveBar.value = total ? have / total : 0;
        saveText.textContent = `Saving ${m.name} to this TOMLIN OS: ${formatSize(have)} of ${formatSize(total)}. You can keep using TOMLIN OS; closing Settings pauses it.`;
      }, () => savingId !== m.id || signal.aborted, who);
      saveText.textContent = done ? `${m.name} is saved on this TOMLIN OS. Browsers now get it from here.` : 'Saving paused. "Carry on saving" picks it up where it stopped.';
    } catch (error) {
      saveText.textContent = errorWords(error, 'The save stopped.');
    } finally {
      savingId = null;
      saveBar.hidden = true;
      await fill();
    }
  }, signal);
  on(stopSaveBtn, 'click', () => {
    savingId = null;
    saveText.textContent = 'Stopping after this piece...';
  }, signal);
  on(removeBtn, 'click', async () => {
    const m = chosen();
    if (!m || !modelsApi) return;
    const who = await askIdentity(shell, { title: `Remove ${m.name} from this TOMLIN OS?`, text: `Its files (${formatSize(m.bytes)}) are deleted from the server. Browsers then fetch it from Hugging Face when it starts. It can be saved here again after a day.`, ok: 'Remove', danger: true, signal });
    if (!who) return;
    try {
      await removeModel(modelsApi, m.id, who);
      saveText.textContent = `${m.name} was removed from this TOMLIN OS.`;
    } catch (error) {
      saveText.textContent = errorWords(error, 'It could not be removed.');
    }
    await fill();
  }, signal);
  // ---- Save model to a drive... / Load model from a drive... ----
  const pinsFor = async (id: string): Promise<ModelFile[] | null> => {
    if (!modelsApi || !BUILT_IN_MODELS.some(b => b.id === id)) return null;
    try {
      const r = await modelsApi.call<{ files: Array<{ kind: string; path: string; size: number; sha256: string }> | null }>('files', { query: { id } });
      return r.files ? filesFromPins(r.files) : null;
    } catch {
      return null;
    }
  };
  const driveProgress = (done: number, total: number, words: string) => {
    driveBar.value = total ? Math.min(1, done / total) : 0;
    driveText.textContent = total ? `${words}: ${formatSize(done)} of ${formatSize(total)}.` : `${words}...`;
  };
  const driveRun = async (work: (stop: AbortSignal) => Promise<void>) => {
    if (driveJob || savingId) return;
    driveJob = new AbortController();
    const stop = driveJob.signal;
    paint();
    driveBar.hidden = false;
    driveBar.value = 0;
    try {
      await work(stop);
    } catch (error) {
      driveText.textContent = error instanceof DriveRefused
        ? `Not loaded from the drive: ${error.message}. Nothing was put in this browser.`
        : errorWords(error, 'It stopped.');
    } finally {
      driveJob = null;
      driveBar.hidden = true;
      paint();
    }
  };
  // A link to a file: the browser downloads it to disk as it arrives (a model file can be hundreds of MB).
  const downloadLink = (name: string, url: string) => {
    const a = h('a', { href: url, download: name, class: 'visually-hidden' });
    document.body.append(a);
    a.click();
    a.remove();
  };
  on(driveSaveBtn, 'click', async () => {
    const m = chosen();
    if (!m) return;
    if (!hasFolderPicker()) {
      const go = await shell.dialogs.confirm({ title: 'Save model to a drive', text: `${NO_FOLDER_PICKER} ${m.name}'s files are downloaded instead, one by one, with its checksum list (tomlinos-model.json). Put them all in one folder on the drive; Load model from a drive... reads that folder.`, ok: 'Download' });
      if (!go) return;
      await driveRun(async stop => {
        driveText.textContent = `Downloading ${m.name}'s files...`;
        const done = await downloadModel(m, await pinsFor(m.id), (name, data) => (typeof data === 'string' ? downloadLink(name, data) : shell.transfers.save(name, data)), stop);
        driveText.textContent = done ? `${m.name}'s files are downloading (see the browser's downloads). Copy them all, with tomlinos-model.json, into one folder on the drive.` : 'Stopped.';
      });
      return;
    }
    const folder = await pickDriveFolder('readwrite', 'tomlinos-model-drive');
    if (!folder) return;
    await driveRun(async stop => {
      const r = await saveModelToDrive({
        model: m, folder, pins: await pinsFor(m.id), signal: stop, onProgress: driveProgress,
        replace: names => shell.dialogs.confirm({ title: 'Replace the files on the drive?', text: `The folder ${m.id} on the drive already has ${names.length === 1 ? 'a file' : `${names.length} files`} of this name (${names.slice(0, 3).join(', ')}${names.length > 3 ? ', ...' : ''}). Replace ${names.length === 1 ? 'it' : 'them'}?`, ok: 'Replace', danger: true, cancel: 'Keep them' }),
      });
      driveText.textContent = r === 'saved' ? `${m.name} is saved on the drive, in the folder ${m.id}, with its checksum list.`
        : r === 'kept' ? 'Nothing was changed on the drive.'
          : 'Stopped. The drive has no checksum list for this copy, so it is not loaded from until it is saved again.';
    });
  }, signal);
  on(driveLoadBtn, 'click', async () => {
    let folder;
    if (hasFolderPicker()) folder = await pickDriveFolder('read', 'tomlinos-model-drive');
    else {
      const go = await shell.dialogs.confirm({ title: 'Load model from a drive', text: `${NO_FOLDER_PICKER} Pick the model's folder on the drive in the next window instead: its files are read (never changed) and checked, then kept in this browser.`, ok: 'Pick the folder' });
      folder = go ? await pickUploadFolder() : null;
    }
    if (!folder) return;
    const toServer = owner && driveServer.checked && !!modelsApi;
    const who = toServer ? await askIdentity(shell, { title: 'Copy the model onto this TOMLIN OS too?', text: 'After it is checked and loaded here, its files are copied onto the server, and browsers then get it from here. The server checks each file against its pinned version.', ok: 'Copy', signal }) : null;
    if (toServer && !who) return;
    await driveRun(async stop => {
      const loaded = await loadModelFromDrive({ folder, known: models, pinsFor, signal: stop, onProgress: driveProgress });
      if (loaded === 'stopped') {
        driveText.textContent = 'Stopped. Nothing was put in this browser.';
        return;
      }
      const name = loaded.model.name;
      driveText.textContent = `${name} is loaded from the drive: every file matched its checksum. It starts in Chat › Agents with no download.`;
      if (!toServer || !modelsApi || !BUILT_IN_MODELS.some(b => b.id === loaded.model.id) || loaded.model.saved) return;
      const done = await copyToServer(modelsApi, loaded, who, driveProgress, stop);
      if (done) {
        await moveInBrowser(loaded.model, { ...loaded.model, saved: true }, loaded.manifest);
        driveText.textContent = `${name} is loaded from the drive and copied onto this TOMLIN OS: browsers now get it from here.`;
      } else {
        driveText.textContent = `${name} is loaded in this browser. The copy onto this TOMLIN OS was stopped part-way; loading again carries it on.`;
      }
      await fill();
    });
  }, signal);
  on(driveStopBtn, 'click', () => {
    driveJob?.abort();
    driveText.textContent = 'Stopping...';
  }, signal);
  on(findBtn, 'click', () => void shell.openApp('aimodels'), signal);
  on(idleBox, 'change', async () => {
    const want = idleBox.checked;
    await changePrefs(p => ({ ...p, idleDisconnect: want }));
    OnDevice.idleAfter(want ? IDLE_MINUTES : null);
  }, signal);
  on(chatBtn, 'click', () => void shell.openApp('chat', 'agents'), signal);
  // Only a real click turns Auto-approve on or off: a script's click (or one a model could ever cause) is undone.
  onTrustedChoice(autoBox, async want => {
    await changePrefs(p => ({ ...p, autoApprove: want || undefined }));
  }, signal);
  onTrustedChoice(saveBox, async want => {
    await changePrefs(p => ({ ...p, autoSave: want || undefined }));
  }, signal);
  onTrustedChoice(bakBox, async want => {
    await changePrefs(p => ({ ...p, noBak: want ? undefined : true }));
  }, signal);
  on(lockPick, 'change', async () => {
    const want = lockPick.value === 'free';
    await changePrefs(p => ({ ...p, lockFrees: want || undefined }));
  }, signal);

  // Claude and OpenRouter: two tiles side by side, each opening its settings in a pop-up. "Use Claude" (or "Use
  // OpenRouter") goes to where the talking is, with that AI chosen there.
  const cloud = claudeSection(service, shell.dialogs, signal, () => void shell.openApp('chat', 'agents:claude'));
  const router = openRouterSection(shell.account ? new ServiceApi(shell.account.api.base, 'openrouter') : null, shell.dialogs, signal, () => void shell.openApp('chat', 'agents:openrouter'));
  // The Local runner: a model in Tomlin or llama-server at home. The owner sets it; it is not a key of one's own.
  const runner = localRunnerSection(shell.account ? new ServiceApi(shell.account.api.base, 'localrunner') : null, shell, signal, () => void shell.openApp('chat', 'agents:localrunner'));

  const el = h('div', { class: 'set-ai' },
    h('h3', { class: 'set-sub' }, 'Built-in AI ', infoTip('the built-in AI', 'It downloads once and runs as fast as your graphics chip allows. You talk to it in Chat › Agents and on the Panel.')),
    h('p', {}, 'An AI that runs on this device: free and private.'),
    deviceLine, listProblem,
    h('label', { class: 'bin-set' }, 'Model ', pick),
    modelNote, sourceLine, ownerBox, retiredBox, driveBox,
    h('div', { class: 'row-buttons' }, chatBtn, findBtn),
    h('h4', { class: 'ai-mylist-head' }, 'Your model list ', infoTip('your model list', 'Favourites (★) come first in Chat › Agents, and the first is chosen when Chat opens. Untick "Show in Chat" to leave a model out; it stays here, so you can bring it back.')),
    myList,
    h('div', { class: 'bin-line' }, h('label', { class: 'check-row' }, idleBox, ' Disconnect when idle'),
      infoTip('disconnecting when idle', `After ${IDLE_MINUTES} minutes without a question the built-in AI stops and frees its graphics memory. Your next message starts it again.`)),
    h('h3', { class: 'set-sub' }, 'What the AI may do'),
    h('div', { class: 'bin-line' }, h('label', { class: 'check-row' }, autoBox, ' Auto-approve'),
      infoTip('Auto-approve', 'With Use tools on, the AI normally shows a card for each change and waits for you to press Allow once. With this ticked, changes are made without the card; the chat still lists what was done, Stop still works, and the AI still cannot reach the System folder or hidden files or write over a file with a new one.')),
    h('p', { class: 'hint' }, 'Off: each change waits for you on its card. On: changes are made without asking, and the chat lists them.'),
    h('div', { class: 'bin-line' }, h('label', { class: 'check-row' }, saveBox, ' Allow auto-save'),
      infoTip('Allow auto-save', 'With this ticked, a file the AI has changed is saved straight after the change, through the app\'s own Save; the card says so first. Unticked, a change stays unsaved until you save it, or the AI asks to with a card (with Auto-approve ticked, it saves without one).')),
    h('p', { class: 'hint' }, 'Off: you save what the AI changes. On: the AI saves its own changes, along with anything else unsaved in that window.'),
    h('div', { class: 'bin-line' }, h('label', { class: 'check-row' }, bakBox, ' Keep the original as a .bak'),
      infoTip('keeping the original', 'Before the AI first saves a file, the file as it was is copied beside it as, for example, letter.docx.bak (then letter.docx (2).bak). A .bak already there is never written over, and if the copy cannot be made the file is not saved. To go back, delete or rename the changed file and take .bak off the copy\'s name.')),
    h('div', { class: 'bin-line' }, h('label', { class: 'bin-set' }, 'When the screen locks ', lockPick),
      infoTip('when the screen locks', '"Free the CPU and GPU" stops an answer from a model on this computer and unloads the built-in model; your next question loads it again. "Keep the model loaded" lets an answer carry on. Either way, a job that needs your files waits until you unlock. The Local runner\'s model stays loaded in its runner, which TOMLIN OS cannot unload: it only stops its own question. (llama-server started with --sleep-idle-seconds unloads it by itself after that long idle.)')),
    h('p', { class: 'hint' }, 'Free: a locked screen unloads the built-in model. Keep: it stays loaded and an answer carries on.'),
    h('h3', { class: 'set-sub ai-keys-head' }, 'Your own AI keys and the Local runner'),
    h('div', { class: 'ai-keys' }, cloud.el, router.el, runner.el));

  void (async () => {
    try {
      await fill();
      deviceLine.textContent = (await checkDevice()).advice;
    } catch (error) {
      deviceLine.textContent = `The models could not be listed: ${errorWords(error, 'unknown error')}.`;
    }
    void cloud.refresh();
    void router.refresh();
    void runner.refresh();
  })();
  return el;
}
