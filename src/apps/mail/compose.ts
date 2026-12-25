// Mail's compose window: To, Cc, Bcc, subject, text, and files attached from your desktop. Sending waits for the
// sending server to accept the message before it says "Sent" (a message only handed over is not sent).
import { h, on } from '../../core/dom.ts';
import { errorWords } from '../../shell/dialogs.ts';
import { formatSize, plural } from '../../core/format.ts';
import { baseName } from '../../fs/names.ts';
import { pickFile } from '../../shell/filepicker.ts';
import { formBusy } from '../../shell/formbusy.ts';
import type { AppDef, Shell } from '../../shell/types.ts';
import { mediaTypeOf } from '../../core/media.ts';
import { loadAccount, MailClient, toBase64, type MailAccount } from './account.ts';
import { AuthFailure } from '../../auth/api.ts';
import { APPS } from '../catalog.ts';

export interface Draft {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  inReplyTo?: string;
  references?: string;
  attachments: Array<{ name: string; type: string; data: Uint8Array }>;
  /** The copy of this message in Drafts it was opened from: replaced when saved again, removed once sent. */
  draftUid?: number;
  /** The Drafts folder's numbering that number belongs to (IMAP UIDVALIDITY), so a renumbered folder is never changed by it. */
  draftValidity?: number;
}

/** The most attached in one message: mail servers limit the ENCODED message (Gmail: 25 MB), and encoding adds a third, so about 18 MB of files is the real ceiling. It also keeps the server within a 128 MB PHP memory limit while it builds the message. */
const MAX_ATTACH = 18 * 1024 * 1024;
const drafts = new Map<string, { acct: MailAccount; draft: Draft; sent: string; draftsFolder: string }>();

/** `draftsFolder`: where Save draft keeps the message (the mailbox's Drafts folder); '' when it has none. */
export function openCompose(shell: Shell, acct: MailAccount, draft: Draft, sentFolder: string, draftsFolder = ''): void {
  void shell.openApp('mailcompose', stageDraft(acct, draft, sentFolder, draftsFolder));
}

/** Hands a draft to the compose code, for a window (openCompose) or for Mail's ticket layout, which runs it inline. */
export function stageDraft(acct: MailAccount, draft: Draft, sentFolder: string, draftsFolder = ''): string {
  const id = crypto.randomUUID();
  drafts.set(id, { acct, draft, sent: sentFolder, draftsFolder });
  return id;
}

/** "a@b.c, Ann <d@e.f>; "Lee, Bo" <g@h.i>" -> the addresses alone (the server checks each again). */
export function splitAddresses(text: string): string[] {
  return splitRecipients(text).map(r => r.email);
}

/**
 * The same, with the name typed before each address kept ("Dee Example <dee@example.org>" -> that name and address),
 * so the To line the other person sees still names them.
 */
export function splitRecipients(text: string): Array<{ name: string; email: string }> {
  // Split only on commas, semicolons and new lines outside a quoted name and outside <...>.
  const parts: string[] = [];
  let cur = '';
  let quoted = false;
  let angle = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted && c === '\\') {
      cur += c + (text[++i] ?? '');
      continue;
    }
    if (c === '"' && !angle) quoted = !quoted;
    else if (!quoted && c === '<') angle = true;
    else if (!quoted && c === '>') angle = false;
    if (!quoted && !angle && (c === ',' || c === ';' || c === '\n')) {
      parts.push(cur);
      cur = '';
    } else cur += c;
  }
  parts.push(cur);
  return parts.map(s => {
    const m = /^([\s\S]*?)<([^<>]+)>\s*$/.exec(s);
    if (!m) return { name: '', email: s.trim() };
    let name = m[1].trim();
    if (/^"[\s\S]*"$/.test(name)) name = name.slice(1, -1).replace(/\\(.)/g, '$1');
    return { name: name.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim(), email: m[2].trim() };
  }).filter(r => r.email);
}

/** The names typed with addresses, by address, for the server to write into the To and Cc lines. */
function namesOf(...lists: Array<Array<{ name: string; email: string }>>): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  for (const list of lists) for (const r of list) if (r.name && !(r.email in out)) out[r.email] = r.name;
  return out;
}

/**
 * The message as it stands, for telling whether it changed: the boxes, and each attachment's name and size (not only how
 * many there are, so one file swapped for another is a change).
 */
export function draftSnapshot(boxes: string[], attachments: Array<{ name: string; data: Uint8Array }>): string {
  return JSON.stringify([...boxes, attachments.map(a => [a.name, a.data.length])]);
}

/** A quick print of a file's bytes (two 32-bit FNV-1a runs from different starts): another file all but never matches. */
function bytesPrint(data: Uint8Array): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ data.length;
  for (let i = 0; i < data.length; i++) {
    a = Math.imul(a ^ data[i], 0x01000193);
    b = Math.imul(b ^ data[i], 0x5bd1e995);
  }
  return (a >>> 0).toString(36) + '.' + (b >>> 0).toString(36);
}

/**
 * What a message is, for its send id: every field, and each attachment's name, type, size and bytes, so a file swapped
 * for another of the same name and size after a lost answer is a new message and really goes.
 */
export function sendKey(fields: unknown[], attachments: Array<{ name: string; type: string; data: Uint8Array }>): string {
  return JSON.stringify([...fields, attachments.map(a => [a.name, a.type, a.data.length, bytesPrint(a.data)])]);
}

/**
 * The id sent with a message, so a try whose answer was lost and is sent again is never sent twice (the server answers
 * the same id with what the first try got). The id belongs to the message as it was sent: once anything in it changes
 * (another address, other words), it is a different message and gets a new id, so it is really sent.
 */
export class SendIds {
  private id = '';
  private content = '';
  idFor(content: string): string {
    if (!this.id || content !== this.content) {
      this.id = crypto.randomUUID();
      this.content = content;
    }
    return this.id;
  }
}

export const composeApp: AppDef = {
  ...APPS.mailcompose,
  async launch(app, arg) {
    const shell = app.shell;
    app.root.classList.add('compose');
    let entry = arg ? drafts.get(arg) : undefined;
    if (arg) drafts.delete(arg);
    if (!entry) {
      const acct = await loadAccount(shell);
      if (!acct || !acct.password) {
        app.root.append(h('p', { class: 'app-message' }, 'Open Mail first, so it knows your mailbox.'));
        return;
      }
      entry = { acct, draft: { to: [], cc: [], bcc: [], subject: '', text: '', attachments: [] }, sent: '', draftsFolder: '' };
    }
    const { acct, draft, sent, draftsFolder } = entry;
    const client = new MailClient(shell, acct);

    const input = (label: string, value: string) => h('input', { type: 'text', class: 'field', value, 'aria-label': label, spellcheck: false, autocomplete: 'off' });
    const to = input('To', draft.to.join(', '));
    const cc = input('Cc', draft.cc.join(', '));
    const bcc = input('Bcc', draft.bcc.join(', '));
    // 500 letters: what the server keeps of a subject (a longer one was cut short in Drafts without a word).
    const subject = h('input', { type: 'text', class: 'field', value: draft.subject, 'aria-label': 'Subject', maxlength: 500 });
    const text = h('textarea', { class: 'compose-text', 'aria-label': 'Message' });
    text.value = draft.text;
    const sendBtn = h('button', { type: 'button', class: 'btn primary' }, 'Send');
    const draftBtn = h('button', { type: 'button', class: 'tool wide', title: draftsFolder ? 'Keep it in Drafts to finish later (Ctrl+S)' : 'This mailbox has no Drafts folder' }, '💾 Save draft');
    draftBtn.disabled = !draftsFolder;
    const attachBtn = h('button', { type: 'button', class: 'tool wide' }, '📎 Attach from files...');
    const atts = h('div', { class: 'compose-atts' });
    const from = `From ${acct.name ? `${acct.name} <${acct.email}>` : acct.email}`;
    const status = h('div', { class: 'statusbar', role: 'status' }, from);
    const row = (label: string, el: HTMLElement) => h('label', { class: 'compose-row' }, h('span', {}, label), el);
    app.root.append(
      h('div', { class: 'toolbar' }, sendBtn, draftBtn, attachBtn),
      h('div', { class: 'compose-fields' }, row('To', to), row('Cc', cc), row('Bcc', bcc), row('Subject', subject)),
      atts, text, status);

    const snapshot = () => draftSnapshot([to.value, cc.value, bcc.value, subject.value, text.value], draft.attachments);
    let original = snapshot();
    const changed = () => snapshot() !== original;
    /** The status line says "Saved in Drafts": true until the message is changed again. */
    let savedNote = false;
    const title = () => {
      app.setTitle(subject.value.trim() || 'New message');
      app.setDirty(changed());
      if (savedNote && changed()) {
        savedNote = false;
        status.textContent = from;
      }
    };
    const total = () => draft.attachments.reduce((n, a) => n + a.data.length, 0);
    function paintAtts() {
      atts.replaceChildren(...draft.attachments.map((a, i) => {
        const x = h('button', { type: 'button', class: 'compose-x', 'aria-label': `Remove ${a.name}` }, '×');
        on(x, 'click', () => {
          draft.attachments.splice(i, 1);
          paintAtts();
          title();
        }, app.signal);
        return h('span', { class: 'mail-att' }, `📎 ${a.name} (${formatSize(a.data.length)})`, x);
      }));
    }

    async function attach() {
      const path = await pickFile(shell, { title: 'Attach a file', folder: '/Documents', types: [{ label: 'All files', ext: [] }] });
      if (!path) return;
      try {
        const e = await shell.fs.stat(path);
        if (!e) return;
        if (total() + e.size > MAX_ATTACH) {
          await shell.dialogs.alert('Too much to attach', `Attachments can add up to ${formatSize(MAX_ATTACH)} in one message (mail servers such as Gmail refuse bigger messages once they are encoded for sending). This file is ${formatSize(e.size)}.`);
          return;
        }
        draft.attachments.push({ name: baseName(path), type: mediaTypeOf(path) ?? (/\.pdf$/i.test(path) ? 'application/pdf' : 'application/octet-stream'), data: await shell.fs.readFile(path) });
        paintAtts();
        title();
      } catch (error) {
        await shell.report('Could not attach the file', error);
      }
    }

    // One send at a time: a second Ctrl+Enter (or Send) while one is being checked or sent does nothing, so a message
    // never goes twice.
    let sending = false;
    /** The id sent with each try: the same for the same message (a lost answer, Send again), new once it is changed. */
    const sendIds = new SendIds();
    /** The fields as the server takes them, for sending or for Drafts. */
    const fields = () => {
      const r = { to: splitRecipients(to.value), cc: splitRecipients(cc.value), bcc: splitRecipients(bcc.value) };
      return {
        to: r.to.map(x => x.email), cc: r.cc.map(x => x.email), bcc: r.bcc.map(x => x.email), names: namesOf(r.to, r.cc, r.bcc),
        subject: subject.value, text: text.value, inReplyTo: draft.inReplyTo ?? '', references: draft.references ?? '',
        attachments: draft.attachments.map(a => ({ name: a.name, type: a.type, data: toBase64(a.data) })),
      };
    };
    /** A Save draft on its way: a second one waits for it, and Send goes once it is done instead of doing nothing. */
    let savingDraft: Promise<void> | null = null;
    function saveDraft(): Promise<void> {
      if (savingDraft) return savingDraft;
      if (sending || !draftsFolder) return Promise.resolve();
      savingDraft = saveDraftOnce().finally(() => (savingDraft = null));
      return savingDraft;
    }
    async function saveDraftOnce() {
      draftBtn.disabled = true;
      status.textContent = 'Saving in Drafts...';
      try {
        // What is sent now is what counts as saved: words typed while it is on its way stay unsaved.
        const sentNow = snapshot();
        const res = await client.draft({ ...fields(), folder: draftsFolder, replace: draft.draftUid ?? 0, validity: draft.draftValidity ?? 0 });
        if (res?.saved !== true) throw new Error("the server did not say the draft was saved. Try again.");
        if (res.uid > 0) {
          draft.draftUid = res.uid;
          draft.draftValidity = res.validity;
        }
        original = sentNow;
        title();
        status.textContent = `Saved in Drafts at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`;
        savedNote = !changed();
      } catch (error) {
        status.textContent = `Not saved: ${errorWords(error, 'something went wrong.')}`;
      } finally {
        draftBtn.disabled = false;
      }
    }
    async function send() {
      if (sending) return;
      sending = true;
      try {
        if (savingDraft) {
          // The draft first (its Drafts copy is then removed once the message has gone), then the message.
          sendBtn.disabled = true;
          status.textContent = 'Saving in Drafts first, then sending...';
          await savingDraft;
          sendBtn.disabled = false;
        }
        await sendOnce();
      } finally {
        sending = false;
      }
    }
    async function sendOnce() {
      const all = fields();
      if (!all.to.length && !all.cc.length && !all.bcc.length) {
        status.textContent = 'Add who it goes to.';
        to.focus();
        return;
      }
      if (!subject.value.trim() && !(await shell.dialogs.confirm({ title: 'No subject', text: 'Send without a subject?', ok: 'Send anyway' }))) return;
      sendBtn.disabled = true;
      status.textContent = `Sending${draft.attachments.length ? ` with ${plural(draft.attachments.length, 'attachment')}` : ''}...`;
      // Locked while it goes: what is sent is what was there at Send, and the window closes once it has gone, so words
      // typed meanwhile would be lost without a word.
      const unlock = formBusy(app.root, [draftBtn, attachBtn, ...atts.querySelectorAll('button')]);
      try {
        const sendId = sendIds.idFor(sendKey([all.to, all.cc, all.bcc, all.names, all.subject, all.text, all.inReplyTo, all.references], draft.attachments));
        const res = await client.send({ ...all, sentFolder: sent, sendId });
        if (res?.sent !== true) throw new Error("the server did not say the message was sent.");
        // Sent: its copy in Drafts has done its job. (If that fails, the draft stays; the message has gone either way.)
        if (draft.draftUid && draftsFolder) await client.remove(draftsFolder, [draft.draftUid], '', draft.draftValidity ?? 0).catch(() => undefined);
        shell.toast(`Sent to ${plural(res.recipients, 'address', 'addresses')}.${res.copy.startsWith('failed') ? ' (A copy could not be put in Sent.)' : ''}${typeof res.note === 'string' && res.note ? ` ${res.note}` : ''}`);
        app.setDirty(false);
        app.close();
      } catch (error) {
        // The answer was lost on the way back (or the server could not tell): it may have gone. Send again unchanged is
        // safe, as the same id is answered with what the first send got and never sent twice; changed, it goes anew.
        const maybe = error instanceof AuthFailure && (error.status === 0 || error.data.maybeSent === true);
        const words = errorWords(error, 'something went wrong.');
        status.textContent = maybe
          ? `It may have been sent: ${words} Check Sent before sending again. Your message is still here.`
          : `Not sent: ${words} Your message is still here.`;
        // The window was closed while it was on its way: its status line is gone, so the person is told in a box.
        if (app.signal.aborted) {
          const what = all.subject.trim() ? `"${all.subject.trim()}"` : 'The message';
          void shell.dialogs.alert(maybe ? 'The message may have been sent' : 'The message was not sent', maybe
            ? `${what} may have been sent: ${words} Check Sent before writing it again.`
            : `${what} was not sent: ${words} Its window was closed while it was sending, so it was not kept.`);
        }
        savedNote = false;
        sendBtn.disabled = false;
      } finally {
        unlock();
      }
    }

    for (const el of [to, cc, bcc, subject, text]) on(el, 'input', title, app.signal);
    on(sendBtn, 'click', () => void send(), app.signal);
    on(draftBtn, 'click', () => void saveDraft(), app.signal);
    on(attachBtn, 'click', () => void attach(), app.signal);
    on(app.root, 'keydown', (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        void send();
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void saveDraft();
      }
    }, app.signal);
    paintAtts();
    title();
    if (!to.value) to.focus();
    else {
      text.focus();
      text.setSelectionRange(0, 0);
    }
  },
};
