// Mail: read and send email from your own mailbox (IMAP and SMTP, through the desktop's server). Folders on the left,
// messages in the middle, the open message on the right. HTML mail is shown through safehtml.ts (no scripts, no styles,
// no pictures from the web); attachments save into your files. Settings and the password: see mail/account.ts.
//
// Inside the Panel (launched with "panel") Mail takes the shape of a help-desk ticket screen: folder tabs over the
// list, the open message
// under the list, a new message written in that same place, and a column on the right with your Contacts (click one
// to write to them) and what you sent last. It is your real mailbox: nothing of a help desk's make-believe comes across
// (no invented priorities, nothing answers on your behalf).
import { AuthFailure } from '../auth/api.ts';
import { errorWords } from '../shell/dialogs.ts';
import { h, on } from '../core/dom.ts';
import { infoTip } from '../shell/infotip.ts';
import { formatSize, plural } from '../core/format.ts';
import { pictureTooBig } from '../core/imagesize.ts';
import { writeChosen } from '../shell/docwindow.ts';
import { pickSave } from '../shell/filepicker.ts';
import { extensionOf, fileTypeOf } from '../shell/filetypes.ts';
import type { AppDef, AppHandle } from '../shell/types.ts';
import { fromBase64, loadAccount, MailClient, PRESETS, rememberChoice, rememberForNow, saveAccount, forgetAccount, type FolderRow, type MailAccount, type Security } from './mail/account.ts';
import { composeApp, openCompose, stageDraft, type Draft } from './mail/compose.ts';
import { fromMailto, parseMessage, quoteForReply, replySubject, showAddress, summary, type Message } from './mail/mime.ts';
import { htmlToText, localLink, localLinkElement, LOCAL_LINK_WORDS, safeHtml } from './mail/safehtml.ts';
import { APPS } from './catalog.ts';
import { CONTACTS_PATH } from './contacts.ts';
import { parseVcf } from '../core/vcard.ts';

export interface Row {
  uid: number;
  seen: boolean;
  flagged: boolean;
  size: number;
  from: string;
  to: string;
  subject: string;
  date: Date | null;
  attachment: boolean;
}

const USE_ORDER = ['inbox', 'drafts', 'sent', 'archive', 'junk', 'trash'];
const USE_NAMES: Record<string, string> = { inbox: 'Inbox', drafts: 'Drafts', sent: 'Sent', archive: 'Archive', junk: 'Junk', trash: 'Deleted' };
/** Mail windows showing the ticket layout (opened inside the Panel). */
const TICKET = new WeakSet<AppHandle>();
/** How many of the last sent messages the ticket layout lists on the right. */
const SENT_PEEK = 5;

export const mailApp: AppDef = {
  ...APPS.mail,
  async launch(app, arg) {
    app.root.classList.add('mail');
    if (arg === 'panel') {
      TICKET.add(app);
      app.root.classList.add('ticket');
    }
    if (!app.shell.account) {
      app.root.append(h('p', { class: 'app-message' }, 'Mail needs the desktop running on its server, which fetches your mail; this copy keeps its files in this browser only.'));
      return;
    }
    const acct = await loadAccount(app.shell);
    if (!acct) return setup(app, null);
    if (!acct.password && !(await askPassword(app, acct))) return setup(app, acct);
    await run(app, acct);
  },
};

/** Asks for a password that is not remembered. False when cancelled. */
async function askPassword(app: AppHandle, acct: MailAccount): Promise<boolean> {
  const input = h('input', { type: 'password', class: 'field', autocomplete: 'current-password', 'aria-label': 'Mailbox password' });
  const ok = await app.shell.dialogs.ask({
    title: 'Mailbox password',
    body: h('div', {}, h('p', { class: 'dialog-text' }, `The password for ${acct.email}. It is kept in this page's memory until you sign out.`), h('label', { class: 'dialog-label' }, 'Password', input)),
    buttons: [{ label: 'Open mail', value: true, primary: true }, { label: 'Mail settings', value: false }],
    cancel: false,
    primaryEnabled: () => input.value !== '',
    focus: () => input,
  });
  if (ok) rememberForNow(acct, input.value);
  return ok;
}

const VIEWS = new WeakMap<object, AbortController>();

/**
 * A fresh life for what Mail shows in its window (the set-up form or the mailbox), ending the one before: going to
 * Mailbox settings and back draws both again in the same window, and the old one's keys, timer and listeners must not
 * stay live behind it (its Delete key would move a message no longer shown). It ends with the window, too.
 */
export function mailView(app: Pick<AppHandle, 'signal'>): AbortSignal {
  VIEWS.get(app)?.abort();
  const view = new AbortController();
  VIEWS.set(app, view);
  if (app.signal.aborted) view.abort();
  else app.signal.addEventListener('abort', () => view.abort(), { once: true, signal: view.signal });
  return view.signal;
}

// ---- Setting up a mailbox ------------------------------------------------------------------------------------------

function setup(app: AppHandle, existing: MailAccount | null): void {
  const signal = mailView(app);
  const shell = app.shell;
  app.setTitle('Mail - set up');
  const field = (label: string, input: HTMLElement, hint?: string) => h('label', { class: 'mail-field' }, h('span', {}, label), input, hint ? h('small', {}, hint) : null);
  const preset = h('select', { class: 'field', 'aria-label': 'Provider' }, ...PRESETS.map(p => h('option', { value: p.id }, p.label)));
  const name = h('input', { type: 'text', class: 'field', value: existing?.name ?? '', autocomplete: 'name' });
  const email = h('input', { type: 'email', class: 'field', value: existing?.email ?? '', autocomplete: 'email' });
  const user = h('input', { type: 'text', class: 'field', value: existing?.user ?? '', autocomplete: 'username', spellcheck: false });
  const password = h('input', { type: 'password', class: 'field', value: existing?.password ?? '', autocomplete: 'current-password' });
  const choice = rememberChoice(shell.account?.user().vault, existing);
  const remember = h('input', { type: 'checkbox', checked: choice.checked });
  const sec = (v: Security) => h('select', { class: 'field' }, h('option', { value: 'ssl', selected: v === 'ssl' }, 'SSL/TLS'), h('option', { value: 'starttls', selected: v === 'starttls' }, 'STARTTLS'), h('option', { value: 'none', selected: v === 'none' }, 'None (own network only)'));
  const iHost = h('input', { type: 'text', class: 'field', value: existing?.imap.host ?? '', spellcheck: false });
  const iPort = h('input', { type: 'number', class: 'field num', value: existing?.imap.port ?? 993 });
  const iSec = sec(existing?.imap.security ?? 'ssl');
  const sHost = h('input', { type: 'text', class: 'field', value: existing?.smtp.host ?? '', spellcheck: false });
  const sPort = h('input', { type: 'number', class: 'field num', value: existing?.smtp.port ?? 465 });
  const sSec = sec(existing?.smtp.security ?? 'ssl');
  const note = h('p', { class: 'mail-note' });
  const result = h('div', { class: 'mail-test', role: 'status' });
  const testBtn = h('button', { type: 'button', class: 'btn primary' }, 'Test and save');
  const cancelBtn = existing ? h('button', { type: 'button', class: 'btn' }, 'Back to mail') : null;
  let savesSent = existing?.providerSavesSent ?? false;
  let userTouched = !!existing;

  /** The six server fields a preset fills in, for an address on the given domain. */
  const presetServers = (id: string, domain: string) => {
    const p = PRESETS.find(x => x.id === id)!;
    return [p.imap.host === 'mail.' ? `mail.${domain}` : p.imap.host, String(p.imap.port), p.imap.security,
      p.smtp.host === 'mail.' ? `mail.${domain}` : p.smtp.host, String(p.smtp.port), p.smtp.security];
  };
  const serverFields = () => [iHost.value.trim(), iPort.value, iSec.value, sHost.value.trim(), sPort.value, sSec.value];
  // A saved account shows the preset its servers came from, if any (otherwise Other).
  if (existing) {
    const d = existing.email.split('@')[1] ?? '';
    const now = JSON.stringify(serverFields());
    preset.value = PRESETS.find(p => JSON.stringify(presetServers(p.id, d)) === now)?.id ?? 'other';
  }
  /** The domain the server fields were last filled in for: they still hold a preset's values only if they match it. */
  let presetDomain = (existing?.email ?? '').split('@')[1] ?? '';
  const serversArePreset = () => (!iHost.value.trim() && !sHost.value.trim()) || JSON.stringify(serverFields()) === JSON.stringify(presetServers(preset.value, presetDomain));

  const applyPreset = () => {
    const p = PRESETS.find(x => x.id === preset.value)!;
    const domain = email.value.split('@')[1] ?? '';
    presetDomain = domain;
    [iHost.value, iPort.value, iSec.value, sHost.value, sPort.value, sSec.value] = presetServers(p.id, domain);
    savesSent = !!p.providerSavesSent;
    note.textContent = p.note;
    note.classList.toggle('warn', !!p.blocked);
    testBtn.disabled = !!p.blocked;
  };
  const guessPreset = () => {
    // Servers typed in by hand (or saved that way) are kept: a new address does not replace them.
    if (!serversArePreset()) return;
    const d = (email.value.split('@')[1] ?? '').toLowerCase();
    const id = /gmail|googlemail/.test(d) ? 'gmail' : /yahoo|ymail/.test(d) ? 'yahoo' : /icloud|me\.com|mac\.com/.test(d) ? 'icloud' : /outlook|hotmail|live\.|msn\./.test(d) ? 'outlook' : 'own';
    if (preset.value !== id) {
      preset.value = id;
    }
    applyPreset();
  };

  const form = h('div', { class: 'mail-setup' },
    h('h2', {}, existing ? 'Mail settings' : 'Set up your mailbox'),
    h('p', { class: 'hint' }, 'Mail reads and sends through your existing mailbox; your mail stays with your provider. ', infoTip('Mail', 'It reads with IMAP and sends with SMTP. Nothing is copied into your files.')),
    field('Your name (shown to people you write to)', name),
    field('Email address', email),
    field('Provider', preset),
    note,
    field('User name (usually the whole email address)', user),
    field('Password', password),
    h('label', { class: 'check-row' }, remember, choice.words),
    h('details', { class: 'mail-adv', open: !!existing },
      h('summary', {}, 'Server settings'),
      h('div', { class: 'mail-servers' },
        h('strong', {}, 'Incoming (IMAP)'), field('Server', iHost), field('Port', iPort), field('Security', iSec),
        h('strong', {}, 'Sending (SMTP)'), field('Server', sHost), field('Port', sPort), field('Security', sSec))),
    h('div', { class: 'row-buttons' }, testBtn, cancelBtn),
    result);
  app.root.replaceChildren(form);
  if (!existing) applyPreset();
  else note.textContent = '';

  on(email, 'input', () => {
    if (!userTouched) user.value = email.value;
    guessPreset();
  }, signal);
  on(user, 'input', () => (userTouched = true), signal);
  on(preset, 'change', applyPreset, signal);
  if (cancelBtn) on(cancelBtn, 'click', () => void run(app, existing!), signal);
  on(testBtn, 'click', async () => {
    const acct: MailAccount = {
      name: name.value.trim(), email: email.value.trim(), user: user.value.trim() || email.value.trim(), password: password.value, remember: remember.checked,
      imap: { host: iHost.value.trim().toLowerCase(), port: Number(iPort.value), security: iSec.value as Security },
      smtp: { host: sHost.value.trim().toLowerCase(), port: Number(sPort.value), security: sSec.value as Security },
      providerSavesSent: savesSent,
    };
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(acct.email)) return void (result.textContent = 'Type your whole email address.');
    if (!acct.password) return void (result.textContent = 'Type the mailbox password.');
    if (!acct.imap.host || !acct.smtp.host) return void (result.textContent = 'Fill in both servers under Server settings.');
    testBtn.disabled = true;
    result.textContent = 'Signing in to both servers...';
    try {
      const t = await new MailClient(shell, acct).test();
      const line = (what: string, r: { ok: boolean; error?: string }) => h('p', { class: r.ok ? 'ok' : 'bad' }, `${r.ok ? '✓' : '✗'} ${what}: ${r.ok ? 'signed in' : r.error}`);
      result.replaceChildren(line('Reading mail (IMAP)', t.imap), line('Sending mail (SMTP)', t.smtp));
      if (t.imap.ok) {
        await saveAccount(shell, acct);
        if (!t.smtp.ok) result.append(h('p', {}, 'Saved. Reading works; sending will not until the sending server is fixed here.'));
        await run(app, acct);
      }
    } catch (error) {
      result.textContent = errorWords(error, 'The test did not finish.');
    } finally {
      testBtn.disabled = false;
    }
  }, signal);
  (existing ? password : email).focus();
}

// ---- Reading -------------------------------------------------------------------------------------------------------

async function run(app: AppHandle, acct: MailAccount): Promise<void> {
  const signal = mailView(app);
  const shell = app.shell;
  const client = new MailClient(shell, acct);
  let folders: FolderRow[] = [];
  let folder: FolderRow | null = null;
  let rows: Row[] = [];
  let more = false;
  let selected: number | null = null;
  let open: { uid: number; msg: Message; folder: string; validity: number } | null = null;
  /** The shown folder's numbering (IMAP UIDVALIDITY) from its last listing: sent back with every change by number. */
  let shownValidity = 0;
  let query = '';
  /** Messages in the folder (or matching the search), as the server counted them; -1 before the first answer. */
  let total = -1;
  let listing: AbortController | null = null;
  const urls: string[] = [];
  signal.addEventListener('abort', () => urls.forEach(u => URL.revokeObjectURL(u)), { once: true });

  const tool = (label: string, title: string) => h('button', { type: 'button', class: 'tool wide', title }, label);
  const newBtn = tool('✉ New', 'Write a new message (Ctrl+N)');
  const replyBtn = tool('Reply', 'Reply to the sender (Ctrl+R)');
  const replyAllBtn = tool('Reply all', 'Reply to everyone (Ctrl+Shift+R)');
  const fwdBtn = tool('Forward', 'Forward (Ctrl+F)');
  const delBtn = tool('Delete', 'Move to Deleted (Delete)');
  const readBtn = tool('Mark unread', 'Mark read or unread (Ctrl+U)');
  const flagBtn = tool('☆ Flag', 'Flag for follow-up');
  const moveBtn = tool('Move to ▾', 'Move to another folder');
  const refreshBtn = tool('⟳', 'Check for new mail (F5)');
  refreshBtn.setAttribute('aria-label', 'Check for new mail');
  const search = h('input', { type: 'search', class: 'field mail-search', placeholder: 'Search this folder', 'aria-label': 'Search this folder' });
  const settingsBtn = tool('Settings', 'Mailbox settings');
  const ticket = TICKET.has(app);
  const folderList = ticket ? h('div', { class: 'mail-tabs', role: 'tablist', 'aria-label': 'Folders' }) : h('div', { class: 'mail-folders', role: 'tree', 'aria-label': 'Folders' });
  const list = h('div', { class: 'mail-list', role: 'listbox', 'aria-label': 'Messages', tabindex: '0' });
  const reader = h('div', { class: 'mail-reader', tabindex: '0', 'aria-label': 'Message' });
  const status = h('div', { class: 'statusbar', role: 'status' });
  const bar = h('div', { class: 'toolbar mail-bar' }, newBtn, replyBtn, replyAllBtn, fwdBtn, delBtn, readBtn, flagBtn, moveBtn, refreshBtn, search, settingsBtn);
  // The ticket layout's parts: the open message (or a message being written) sits under the list; Contacts and Sent
  // are on the right, where a help desk keeps its phone directory and sent messages.
  const readerWrap = h('div', { class: 'mail-open' }, reader);
  const contactsBox = h('div', { class: 'mail-side-list' });
  const sentBox = h('div', { class: 'mail-side-list' });
  if (ticket) {
    app.root.replaceChildren(bar,
      h('div', { class: 'mail-ticket' },
        h('div', { class: 'mail-ticket-main' }, folderList, list, readerWrap),
        h('aside', { class: 'mail-ticket-side', 'aria-label': 'Contacts and sent messages' },
          h('section', { class: 'mail-card' }, h('header', {}, h('h3', {}, 'Contacts')), contactsBox),
          h('section', { class: 'mail-card' }, h('header', {}, h('h3', {}, 'Sent')), sentBox))),
      status);
  } else {
    app.root.replaceChildren(bar, h('div', { class: 'mail-body' }, folderList, list, reader), status);
  }
  app.setTitle(`Mail - ${acct.email}`);

  const fail = async (error: unknown, what: string) => {
    if (error instanceof AuthFailure && (error.signedOut || error.locked)) return void shell.account?.signOut(error.message);
    const text = errorWords(error, 'Something went wrong.');
    status.textContent = `${what}: ${text}`;
    if (error instanceof AuthFailure && /refused the name or password/.test(text)) {
      // A message being written in the window is asked about first: the settings take the whole window.
      if (await shell.dialogs.confirm({ title: 'Mailbox password', text: `${text}\n\nOpen the mail settings to fix it?`, ok: 'Mail settings' }) && (await leaveCompose()) && !signal.aborted) setup(app, acct);
    }
  };

  // ---- Folders ----
  const folderLabel = (f: FolderRow) => (f.use && USE_NAMES[f.use] ? USE_NAMES[f.use] : f.name.split(f.delim || '/').pop() || f.name);
  function paintFolders() {
    const sorted = [...folders].sort((a, b) => {
      const ra = a.use ? USE_ORDER.indexOf(a.use) : -1;
      const rb = b.use ? USE_ORDER.indexOf(b.use) : -1;
      return (ra < 0 ? 99 : ra) - (rb < 0 ? 99 : rb) || a.name.localeCompare(b.name);
    });
    if (ticket) {
      // The usual folders as tabs, in the usual order; any others under More (and the one open, if it is one of them).
      const main = sorted.filter(f => f.use && USE_ORDER.includes(f.use));
      const others = sorted.filter(f => !main.includes(f));
      const tab = (f: FolderRow) => {
        const b = h('button', { type: 'button', class: `mail-tab${f === folder ? ' on' : ''}`, role: 'tab', 'aria-selected': String(f === folder), title: f.name },
          folderLabel(f), f.unread ? h('span', { class: 'mail-count' }, String(f.unread)) : null);
        on(b, 'click', () => void choose(f), signal);
        return b;
      };
      const tabs = main.map(tab);
      if (folder && others.includes(folder)) tabs.push(tab(folder));
      if (others.length) {
        const more = h('button', { type: 'button', class: 'mail-tab more', 'aria-haspopup': 'menu' }, 'More ▾');
        on(more, 'click', () => {
          const r = more.getBoundingClientRect();
          shell.menus.show(others.map(f => ({ label: f.name, action: () => void choose(f) })), r.left, r.bottom, { returnFocus: more });
        }, signal);
        tabs.push(more);
      }
      folderList.replaceChildren(...tabs);
      return;
    }
    folderList.replaceChildren(...sorted.map(f => {
      const depth = f.use ? 0 : Math.max(0, f.name.split(f.delim || '/').length - 1);
      const b = h('button', { type: 'button', class: `mail-folder${f === folder ? ' on' : ''}`, role: 'treeitem', 'aria-selected': String(f === folder), title: f.name },
        h('span', { class: 'mail-folder-name' }, folderLabel(f)), f.unread ? h('span', { class: 'mail-count' }, String(f.unread)) : null);
      b.style.paddingLeft = `${8 + depth * 12}px`;
      on(b, 'click', () => void choose(f), signal);
      return b;
    }));
  }
  const byUse = (use: string) => folders.find(f => f.use === use) ?? folders.find(f => new RegExp(`^(${use === 'trash' ? 'trash|deleted( items| messages)?|bin' : use === 'sent' ? 'sent( items| messages| mail)?' : use === 'junk' ? 'junk|spam' : use})$`, 'i').test(f.name.split(f.delim || '/').pop() ?? ''));

  async function loadFolders() {
    try {
      const got = (await client.folders())?.folders;
      // An empty or odd reply (a proxy's page) is a failed read, not a script error that closes Mail.
      if (!Array.isArray(got)) throw new Error('The server sent back something that is not a folder list.');
      folders = got;
      // Special folders a server does not mark are found by their usual names.
      for (const use of ['sent', 'trash', 'junk', 'drafts']) {
        const f = byUse(use);
        if (f && !f.use) f.use = use;
      }
      paintFolders();
    } catch (error) {
      await fail(error, 'The folders could not be read');
    }
  }

  // ---- Messages ----
  const toRow = (r: { uid: number; flags: string[]; size: number; date: string; head: string }): Row => {
    const s = summary(r.head);
    return {
      uid: r.uid, seen: r.flags.includes('\\Seen'), flagged: r.flags.includes('\\Flagged'), size: r.size,
      from: s.from.map(a => a.name || a.email).join(', ') || '(no sender)', to: s.to.map(a => a.name || a.email).join(', '),
      subject: s.subject || '(no subject)', date: s.date ?? (r.date ? new Date(r.date) : null), attachment: s.attachment,
    };
  };
  const when = (d: Date | null) => {
    if (!d || Number.isNaN(d.getTime())) return '';
    const now = new Date();
    return d.toDateString() === now.toDateString() ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.getFullYear() === now.getFullYear() ? d.toLocaleDateString([], { day: 'numeric', month: 'short' }) : d.toLocaleDateString();
  };

  // Each listed message keeps its row while it stays listed: a change (picked, read, flagged, a new message above it)
  // changes only what changed in it, so the row keeps the keyboard, a screen reader is not read the whole list again,
  // and both clicks of a double-click land on the same row.
  const rowEls = new Map<number, MailRowEl>();
  const olderBtn = h('button', { type: 'button', class: 'btn mail-more' }, 'Show older messages');
  on(olderBtn, 'click', () => void loadList('older'), signal);
  const emptyNote = h('p', { class: 'mail-empty' });

  function paintList() {
    const sent = folder?.use === 'sent' || folder?.use === 'drafts';
    const drawn = new Set<number>();
    const wanted: HTMLElement[] = rows.map(r => {
      // The same message twice in the list (never expected) gets a row of its own rather than sharing one.
      const again = drawn.has(r.uid);
      drawn.add(r.uid);
      let row = again ? undefined : rowEls.get(r.uid);
      if (!row) {
        row = mailRowEl(r.uid, () => void openMessage(r.uid), signal);
        if (!again) rowEls.set(r.uid, row);
      }
      paintRow(row, r, r.uid === selected, sent ? `To: ${r.to}` : r.from, when(r.date));
      return row.el;
    });
    for (const uid of [...rowEls.keys()]) if (!drawn.has(uid)) rowEls.delete(uid);
    if (more) wanted.push(olderBtn);
    if (!rows.length) {
      emptyNote.textContent = query ? `Nothing matches “${query}”.` : 'No messages here.';
      wanted.push(emptyNote);
    }
    const now = [...list.children];
    if (now.length !== wanted.length || now.some((el, i) => el !== wanted[i])) {
      // Putting rows in a new order takes the keyboard from the one that had it; it is given back.
      const had = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement : null;
      list.replaceChildren(...wanted);
      if (had && had.isConnected && document.activeElement !== had) had.focus({ preventScroll: true });
    }
    refreshTools();
  }

  /** The folder's counts in the status line (after loading, and when a message is read or marked unread). */
  function showCounts() {
    if (folder && total >= 0) status.textContent = `${folderLabel(folder)}: ${plural(total, 'message')}${folder.unread ? `, ${folder.unread} unread` : ''}${query ? ` matching “${query}”` : ''}.`;
  }

  /**
   * 'open': the newest page. 'older': the page below the oldest shown ("Show older messages"). 'again': the newest page
   * read again (Refresh, the two-minute check), keeping the older messages loaded by hand (keepOlder).
   */
  async function loadList(how: 'open' | 'older' | 'again' = 'open') {
    if (!folder) return;
    listing?.abort();
    const ctl = new AbortController();
    listing = ctl;
    status.textContent = how === 'older' ? 'Loading older messages...' : `Opening ${folderLabel(folder)}...`;
    try {
      const before = how === 'older' && rows.length ? Math.min(...rows.map(r => r.uid)) : 0;
      const res = await client.list(folder.raw, before, query, ctl.signal);
      if (ctl.signal.aborted) return;
      shownValidity = typeof res.validity === 'number' ? res.validity : 0;
      const got = res.rows.map(toRow);
      if (how === 'again') ({ rows, more } = keepOlder(rows, more, got, res.more));
      else {
        rows = how === 'older' ? [...rows, ...got] : got;
        more = res.more;
      }
      total = res.total;
      paintList();
      showCounts();
    } catch (error) {
      if ((error as Error).name !== 'AbortError') await fail(error, 'The messages could not be read');
    }
  }

  async function choose(f: FolderRow) {
    if (!(await leaveCompose())) return;
    folder = f;
    selected = null;
    open = null;
    rows = [];
    total = -1;
    query = '';
    search.value = '';
    paintFolders();
    paintList();
    paintReader();
    await loadList();
  }

  // ---- The open message ----
  function paintReader() {
    if (!open) {
      reader.replaceChildren(h('p', { class: 'mail-empty' }, rows.length ? 'Choose a message to read it.' : ''));
      return;
    }
    const m = open.msg;
    const line = (label: string, value: string) => (value ? h('div', { class: 'mail-hline' }, h('span', {}, label), h('span', {}, value)) : null);
    const pics = new Map<string, string>();
    // A picture that says it is bigger than the desktop decodes (pictureTooBig) gets no address: it is not shown in the
    // text (its alt words stand in), and one sent as part of the message is offered as a file below instead.
    const blobUrl = (type: string, data: Uint8Array): string | null => {
      if (pictureTooBig(data)) return null;
      const u = URL.createObjectURL(new Blob([data as BlobPart], { type }));
      urls.push(u);
      return u;
    };
    for (const a of m.attachments) {
      const u = a.cid && PICTURE.test(a.type) ? blobUrl(a.type, a.data) : null;
      if (u) pics.set(a.cid!, u);
    }
    const body = h('div', { class: 'mail-text' });
    let blockedNote: HTMLElement | null = null;
    const showText = () => body.replaceChildren(...linkify(m.text ?? '(This message has no text.)'));
    if (m.html) {
      const safe = safeHtml(m.html, document, pics, blobUrl);
      body.classList.add('html');
      body.replaceChildren(safe.fragment);
      if (safe.blocked) blockedNote = h('p', { class: 'mail-blocked' }, `${plural(safe.blocked, 'picture')} from the web ${safe.blocked === 1 ? 'was' : 'were'} not loaded (they can tell the sender when you read this).`);
    } else showText();
    const toggle = m.html && m.text ? h('button', { type: 'button', class: 'tool wide' }, 'Show plain text') : null;
    if (toggle) {
      on(toggle, 'click', () => {
        const plain = toggle.textContent === 'Show plain text';
        body.classList.toggle('html', !plain);
        if (plain) showText();
        else body.replaceChildren(safeHtml(m.html!, document, pics, blobUrl).fragment);
        toggle.textContent = plain ? 'Show formatted' : 'Show plain text';
      }, signal);
    }
    // A link to this computer or the local network is not opened: it says why, and offers to copy the address.
    const refuseLocal = (e: Event): boolean => {
      const el = e.target instanceof Element ? e.target.closest('[data-local-link]') : null;
      if (!el) return false;
      e.preventDefault();
      const href = el.getAttribute('data-local-link') ?? '';
      void app.shell.dialogs.ask({
        title: 'Link not opened',
        body: h('div', {}, h('p', { class: 'dialog-text' }, LOCAL_LINK_WORDS), h('p', { class: 'dialog-text mail-local-address' }, href)),
        buttons: [{ label: 'Copy link', value: true }, { label: 'Close', value: false, primary: true }],
        cancel: false,
      }).then(copy => {
        if (copy) void navigator.clipboard.writeText(href).then(() => app.shell.toast('Link copied.'), () => app.shell.toast('The browser did not allow copying. Select the address and press Ctrl+C.'));
      });
      return true;
    };
    on(body, 'keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') refuseLocal(e);
    }, signal);
    // A mail address in the message writes a new message here, instead of being handed to the browser.
    on(body, 'click', (e: MouseEvent) => {
      if (refuseLocal(e)) return;
      const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
      const href = a?.getAttribute('href') ?? '';
      if (!/^mailto:/i.test(href)) return;
      e.preventDefault();
      compose('new', fromMailto(href));
    }, signal);
    const isDraft = open.folder === folders.find(f => f.use === 'drafts')?.raw;
    const carryOn = isDraft ? h('button', { type: 'button', class: 'tool wide', title: 'Open this draft to carry on writing it' }, '✎ Continue writing') : null;
    if (carryOn) on(carryOn, 'click', () => compose('draft'), signal);
    const files = m.attachments.filter(a => !shownPicture(a) || !pics.has(a.cid!));
    const chips = files.map(a => {
      const b = h('button', { type: 'button', class: 'mail-att', title: `Save “${a.name}” to your files` }, `📎 ${a.name} (${formatSize(a.data.length)})`);
      on(b, 'click', () => void saveAttachment(a.name, a.data), signal);
      return b;
    });
    reader.replaceChildren(
      h('div', { class: 'mail-head' },
        h('h2', {}, m.subject || '(no subject)'),
        line('From', m.from.map(showAddress).join(', ')),
        line('To', m.to.map(showAddress).join(', ')),
        line('Cc', m.cc.map(showAddress).join(', ')),
        line('Date', m.date ? m.date.toLocaleString() : ''),
        carryOn,
        toggle),
      ...(chips.length ? [h('div', { class: 'mail-atts' }, ...chips)] : []),
      ...(m.partsLeftOut ? [h('p', { class: 'mail-blocked' }, `This message has more parts than this reader opens: ${plural(m.partsLeftOut, 'part')} ${m.partsLeftOut === 1 ? 'was' : 'were'} left out.`)] : []),
      ...(blockedNote ? [blockedNote] : []),
      body);
    reader.scrollTop = 0;
  }

  async function saveAttachment(name: string, data: Uint8Array) {
    // The attachment's own kind first, so the window starts on it; then every file.
    const ext = extensionOf(name);
    const types = [...(ext ? [{ label: fileTypeOf(name).label, ext: [ext] }] : []), { label: 'All files', ext: [] }];
    const target = await pickSave(shell, { title: 'Save attachment', folder: '/Documents', name, types });
    if (!target) return;
    try {
      // Replace replaces only the copy that was there when the person agreed; a save made to it since is asked about.
      const entry = await writeChosen(shell, target, data);
      if (!entry) return;
      shell.toast(`Saved “${entry.name}”.`, { label: 'Open', run: () => void shell.openPath(target.path) });
    } catch (error) {
      await shell.report('Could not save the attachment', error);
    }
  }

  /** The message being opened just now (a click on a row), so a double-click can wait for it rather than ask again. */
  let opening: { uid: number; done: Promise<void> } | null = null;
  function openMessage(uid: number): Promise<void> {
    const done = readMessage(uid);
    opening = { uid, done };
    return done;
  }

  /**
   * A draft double-clicked in Drafts opens in a compose window to carry on writing it, as other mail programs do (the
   * same as Continue writing). The first click has already started opening it: that is waited for.
   */
  async function carryOnWithDraft(uid: number) {
    if (folder?.use !== 'drafts') return;
    await (opening?.uid === uid ? opening.done : openMessage(uid));
    if (open?.uid === uid && selected === uid && open.folder === folders.find(f => f.use === 'drafts')?.raw) compose('draft');
  }

  /** Counts message opens, so a slow answer for an earlier click (success or failure) does not replace what is shown now. */
  let reading = 0;
  async function readMessage(uid: number) {
    if (!folder || !(await leaveCompose())) return;
    const mine = ++reading;
    const f = folder.raw;
    // UIDs are per folder: the same number chosen in another folder is another message.
    const moved = () => mine !== reading || selected !== uid || folder?.raw !== f;
    selected = uid;
    paintList();
    reader.replaceChildren(h('p', { class: 'mail-empty' }, 'Opening...'));
    try {
      const res = await client.message(f, uid);
      if (moved()) return;
      open = { uid, msg: parseMessage(fromBase64(res.raw)), folder: f, validity: shownValidity };
      const row = rows.find(r => r.uid === uid);
      if (row && !row.seen) {
        row.seen = true;
        if (folder.unread) folder.unread--;
        paintFolders();
        paintList();
        showCounts();
      }
      paintReader();
      // Reply and Forward follow the open message; a message already read changes no row, so nothing else asks.
      refreshTools();
    } catch (error) {
      // The person has moved on: the message now shown stays. Only a lost sign-in still needs saying.
      if (moved()) {
        if (error instanceof AuthFailure && (error.signedOut || error.locked)) await fail(error, 'The message could not be opened');
        return;
      }
      await fail(error, 'The message could not be opened');
      reader.replaceChildren(h('p', { class: 'mail-empty' }, 'This message could not be opened.'));
    }
  }

  // ---- Actions ----
  function refreshTools() {
    const has = selected !== null;
    for (const b of [replyBtn, replyAllBtn, fwdBtn]) b.disabled = !open || open.uid !== selected;
    for (const b of [delBtn, readBtn, flagBtn, moveBtn]) b.disabled = !has;
    const row = rows.find(r => r.uid === selected);
    readBtn.textContent = row && !row.seen ? 'Mark read' : 'Mark unread';
    flagBtn.textContent = row?.flagged ? '★ Unflag' : '☆ Flag';
  }

  function compose(kind: 'new' | 'reply' | 'all' | 'forward' | 'draft', start?: Partial<Draft>) {
    const draft: Draft = { to: [], cc: [], bcc: [], subject: '', text: '', attachments: [], ...start };
    if (kind !== 'new' && open) {
      const m = open.msg;
      // The words of an HTML-only message, a line for each paragraph and line break (no style sheet, no script).
      const plain = m.text ?? (m.html ? htmlToText(m.html) : '');
      // Everything the reader lists as a file goes along, an attachment sent "inline" (as Apple Mail does) too; only
      // pictures the message shows within its text stay behind.
      const files = () => m.attachments.filter(a => !shownPicture(a)).map(a => ({ name: a.name, type: a.type, data: a.data }));
      if (kind === 'draft') {
        // Carrying on with a draft: the message as it was saved; its copy in Drafts is replaced when saved again.
        draft.to = m.to.map(showAddress);
        draft.cc = m.cc.map(showAddress);
        draft.bcc = m.bcc.map(showAddress);
        draft.subject = m.subject;
        draft.text = plain.replace(/(\r?\n)+$/, '');
        // A draft keeps everything it had: the pictures shown within its text come along as attachments, since this
        // window writes plain text (a draft from another mail program would otherwise lose them when saved over).
        draft.attachments = m.attachments.map(a => ({ name: a.name, type: a.type, data: a.data }));
        if (m.html) shell.toast('This draft was written with formatting in another mail program. It carries on here as plain text: its links are kept as addresses and its pictures as attachments.');
        draft.inReplyTo = m.inReplyTo || undefined;
        draft.references = m.references || undefined;
        draft.draftUid = open.uid;
        draft.draftValidity = open.validity;
      } else if (kind === 'forward') {
        draft.subject = replySubject(m.subject, true);
        draft.text = `\n\n---------- Forwarded message ----------\nFrom: ${m.from.map(showAddress).join(', ')}\nDate: ${m.date?.toLocaleString() ?? ''}\nSubject: ${m.subject}\nTo: ${m.to.map(showAddress).join(', ')}\n\n${plain}`;
        draft.attachments = files();
      } else {
        const me = acct.email.toLowerCase();
        // A message you sent (in Sent, or from your own address) is answered to the people it went to, not to you.
        const sentFolder = folders.find(f => f.use === 'sent')?.raw;
        const fromMe = (sentFolder !== undefined && open.folder === sentFolder) || (m.from.length > 0 && m.from.every(a => a.email.toLowerCase() === me));
        const mineTo = m.to.filter(a => a.email.toLowerCase() !== me);
        const replyTo = fromMe && mineTo.length ? mineTo : m.replyTo.length ? m.replyTo : m.from;
        draft.to = replyTo.map(showAddress);
        if (kind === 'all') {
          const seen = new Set(replyTo.map(a => a.email.toLowerCase()));
          draft.cc = [...(fromMe ? [] : m.to), ...m.cc].filter(a => a.email.toLowerCase() !== me && !seen.has(a.email.toLowerCase())).map(showAddress);
        }
        draft.subject = replySubject(m.subject);
        draft.text = quoteForReply(m, plain);
        draft.inReplyTo = m.messageId;
        draft.references = m.references;
      }
    }
    if (ticket) void composeInline(draft);
    else openCompose(shell, acct, draft, folders.find(f => f.use === 'sent')?.raw ?? '', folders.find(f => f.use === 'drafts')?.raw ?? '');
  }

  // ---- Writing in place (ticket layout) ----
  // The compose code is the same as the New message window's; it is given this spot instead of a window.
  let composing: { ctl: AbortController; area: HTMLElement; dirty: boolean } | null = null;
  function endCompose() {
    if (!composing) return;
    composing.ctl.abort();
    composing.area.remove();
    composing = null;
    reader.hidden = false;
    app.setDirty(false);
  }
  /** Leaves the message being written, asking first if anything was typed. False: they chose to keep writing. */
  async function leaveCompose(): Promise<boolean> {
    if (!composing) return true;
    if (composing.dirty && !(await shell.dialogs.confirm({ title: 'Discard this message?', text: 'The message you are writing has not been sent. If you leave it, it is lost.', ok: 'Discard it', danger: true, cancel: 'Keep writing' }))) return false;
    endCompose();
    return true;
  }
  async function composeInline(draft: Draft) {
    if (!(await leaveCompose())) return;
    const ctl = new AbortController();
    signal.addEventListener('abort', () => ctl.abort(), { once: true, signal: ctl.signal });
    const heading = h('b', {}, 'New message');
    const discard = h('button', { type: 'button', class: 'tool wide' }, 'Discard');
    const body = h('div', { class: 'mail-compose-body' });
    const area = h('div', { class: 'mail-compose' }, h('div', { class: 'mail-compose-head' }, heading, discard), body);
    const mine = { ctl, area, dirty: false };
    composing = mine;
    on(discard, 'click', () => void leaveCompose(), ctl.signal);
    reader.hidden = true;
    readerWrap.append(area);
    const handle: AppHandle = {
      id: `${app.id}-compose`,
      root: body,
      signal: ctl.signal,
      shell,
      setTitle: t => (heading.textContent = t),
      setIcon: () => undefined,
      setWidth: () => undefined,
      // Sent: back to the message that was open, and the Sent column shows it.
      close: () => {
        if (composing === mine) endCompose();
        void loadSent();
      },
      setDirty: d => {
        mine.dirty = d;
        app.setDirty(d);
      },
      onClose: () => undefined,
      onReopen: () => undefined,
    };
    await composeApp.launch(handle, stageDraft(acct, draft, folders.find(f => f.use === 'sent')?.raw ?? '', folders.find(f => f.use === 'drafts')?.raw ?? ''));
  }

  // ---- The right-hand column (ticket layout) ----
  async function loadContacts() {
    let people: ReturnType<typeof parseVcf> = [];
    try {
      people = parseVcf(await shell.fs.readText(CONTACTS_PATH));
    } catch {
      people = [];
    }
    const withMail = people.filter(p => p.emails.length).sort((a, b) => (a.name || a.emails[0]).localeCompare(b.name || b.emails[0], undefined, { sensitivity: 'base' }));
    contactsBox.replaceChildren(...withMail.map(p => {
      const address = p.emails[0];
      const b = h('button', { type: 'button', class: 'mail-side-row', title: `Write to ${address}` }, h('b', {}, p.name || address), h('span', { class: 'mail-side-sub' }, address));
      on(b, 'click', () => void composeInline({ to: [p.name ? `${p.name} <${address}>` : address], cc: [], bcc: [], subject: '', text: '', attachments: [] }), signal);
      return b;
    }));
    if (!withMail.length) contactsBox.append(h('p', { class: 'mail-empty' }, people.length ? 'None of your contacts has an email address yet.' : 'No contacts yet. People you add in Contacts with an email address appear here.'));
  }

  async function loadSent() {
    if (!ticket) return;
    const sentFolder = folders.find(f => f.use === 'sent');
    if (!sentFolder) {
      sentBox.replaceChildren(h('p', { class: 'mail-empty' }, 'This mailbox has no Sent folder.'));
      return;
    }
    try {
      const got = (await client.list(sentFolder.raw, 0, '')).rows.slice(0, SENT_PEEK).map(toRow);
      sentBox.replaceChildren(...got.map(r => {
        const b = h('button', { type: 'button', class: 'mail-side-row' }, h('b', {}, r.subject), h('span', { class: 'mail-side-sub' }, `To ${r.to || '(nobody)'} · ${when(r.date)}`));
        on(b, 'click', async () => {
          if (folder !== sentFolder) await choose(sentFolder);
          if (folder === sentFolder) await openMessage(r.uid);
        }, signal);
        return b;
      }));
      if (!got.length) sentBox.append(h('p', { class: 'mail-empty' }, 'Nothing sent yet.'));
    } catch {
      sentBox.replaceChildren(h('p', { class: 'mail-empty' }, 'Sent could not be read just now. It is tried again with ⟳.'));
    }
  }

  /**
   * A message has left a folder (deleted or moved): its counts follow it, and the list loses its row only while that
   * folder is still the one shown. Gives where the row was in the list, or -1.
   */
  function gone(from: FolderRow, row: Row, to: FolderRow | null): number {
    const view = { folder, rows, total };
    const i = settleGone(view, live(from), row, to && live(to));
    rows = view.rows;
    total = view.total;
    return i;
  }

  /** The folder as the list beside shows it now (⟳ reads the folders again, as new objects). */
  function live(f: FolderRow): FolderRow {
    return folders.find(x => x.raw === f.raw) ?? f;
  }

  /** Whether the window still shows the folder `f`. */
  function shows(f: FolderRow): boolean {
    return folder?.raw === f.raw;
  }

  async function del() {
    if (!folder || selected === null) return;
    const uid = selected;
    const from = folder;
    const fromValidity = shownValidity;
    // Found now: once the answer comes, another folder may be shown, with a message of the same number.
    const row = rows.find(r => r.uid === uid);
    const trash = folders.find(f => f.use === 'trash');
    const forGood = !trash || trash === folder;
    if (forGood && !(await shell.dialogs.confirm({ title: 'Delete for good?', text: trash ? 'This message is already in Deleted. Delete it for good? It cannot be brought back.' : 'This mailbox has no Deleted folder, so the message would be deleted for good. It cannot be brought back.', ok: 'Delete for good', danger: true }))) return;
    try {
      await client.remove(from.raw, [uid], forGood ? '' : trash!.raw, fromValidity);
      const done = forGood ? 'Deleted for good.' : 'Moved to Deleted.';
      const i = row ? gone(from, row, forGood ? null : trash!) : -1;
      if (!shows(from)) {
        // Another folder is open now: only the counts beside the folders change.
        paintFolders();
        return;
      }
      selected = rows[Math.min(Math.max(i, 0), rows.length - 1)]?.uid ?? null;
      open = null;
      paintFolders();
      paintList();
      paintReader();
      status.textContent = done;
      // Opening the next message (one not read yet shows the folder's counts) must not hide what just happened.
      if (selected !== null) void openMessage(selected).then(() => (status.textContent = done));
    } catch (error) {
      await fail(error, 'Could not delete');
    }
  }

  async function toggleRead() {
    const row = rows.find(r => r.uid === selected);
    const from = folder;
    const fromValidity = shownValidity;
    if (!row || !from) return;
    try {
      await client.flag(from.raw, [row.uid], 'seen', !row.seen, fromValidity);
      settleSeen(live(from), row, !row.seen);
      paintFolders();
      if (!shows(from)) return; // another folder is open now: its list and counts are not this message's
      paintList();
      showCounts();
    } catch (error) {
      await fail(error, 'Could not change it');
    }
  }

  async function toggleFlag() {
    const row = rows.find(r => r.uid === selected);
    const from = folder;
    const fromValidity = shownValidity;
    if (!row || !from) return;
    try {
      await client.flag(from.raw, [row.uid], 'flagged', !row.flagged, fromValidity);
      row.flagged = !row.flagged;
      if (shows(from)) paintList();
    } catch (error) {
      await fail(error, 'Could not change it');
    }
  }

  function moveMenu() {
    if (!folder || selected === null) return;
    const r = moveBtn.getBoundingClientRect();
    shell.menus.show(folders.filter(f => f !== folder).map(f => ({
      label: folderLabel(f),
      action: async () => {
        const uid = selected;
        const from = folder;
        const fromValidity = shownValidity;
        if (uid === null || !from) return;
        const row = rows.find(x => x.uid === uid);
        try {
          await client.move(from.raw, [uid], f.raw, fromValidity);
          if (row) gone(from, row, f);
          if (!shows(from)) {
            paintFolders(); // another folder is open now: only the counts change
            return;
          }
          selected = null;
          open = null;
          paintFolders();
          paintList();
          paintReader();
          status.textContent = `Moved to ${folderLabel(f)}.`;
        } catch (error) {
          await fail(error, 'Could not move it');
        }
      },
    })), r.left, r.bottom, { returnFocus: moveBtn });
  }

  async function refresh() {
    const before = folder?.unread ?? 0;
    await loadFolders();
    if (folder) folder = folders.find(f => f.raw === folder!.raw) ?? folder;
    paintFolders();
    await loadList('again');
    void loadSent();
    const now = folder?.unread ?? 0;
    if (folder?.use === 'inbox' && now > before) shell.notify('New mail', `${plural(now - before, 'new message')} in ${acct.email}.`, { label: 'Open Mail', run: () => void shell.openApp('mail') });
  }

  // A double-click on a draft carries on writing it (the rows stay the same elements while picked and read, so the
  // browser sees both clicks on one row).
  on(list, 'dblclick', (e: MouseEvent) => {
    const row = e.target instanceof Element ? e.target.closest<HTMLElement>('.mail-row') : null;
    const uid = Number(row?.dataset.uid);
    if (uid > 0) void carryOnWithDraft(uid);
  }, signal);
  on(newBtn, 'click', () => compose('new'), signal);
  on(replyBtn, 'click', () => compose('reply'), signal);
  on(replyAllBtn, 'click', () => compose('all'), signal);
  on(fwdBtn, 'click', () => compose('forward'), signal);
  on(delBtn, 'click', () => void del(), signal);
  on(readBtn, 'click', () => void toggleRead(), signal);
  on(flagBtn, 'click', () => void toggleFlag(), signal);
  on(moveBtn, 'click', moveMenu, signal);
  on(refreshBtn, 'click', () => void refresh(), signal);
  on(settingsBtn, 'click', () => {
    const r = settingsBtn.getBoundingClientRect();
    shell.menus.show([
      // The settings take the whole window: a message being written is asked about first.
      { label: 'Mailbox settings...', action: async () => {
        if ((await leaveCompose()) && !signal.aborted) setup(app, acct);
      } },
      { label: acct.remember ? 'Forget the saved password' : 'Password is not saved', disabled: !acct.remember, action: async () => {
        await forgetAccount(shell, acct);
        shell.toast('The mailbox password is no longer saved. Mail will ask for it next time.');
      } },
    ], r.left, r.bottom, { returnFocus: settingsBtn });
  }, signal);
  on(search, 'keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      query = search.value.trim();
      void loadList();
    }
  }, signal);
  on(search, 'search', () => {
    if (search.value === '' && query) {
      query = '';
      void loadList();
    }
  }, signal);
  on(app.root, 'keydown', (e: KeyboardEvent) => {
    const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    const ctrl = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    const act = (fn: () => void) => {
      e.preventDefault();
      fn();
    };
    if (ctrl && k === 'n') return act(() => compose('new'));
    if (ctrl && k === 'r' && !replyBtn.disabled) return act(() => compose(e.shiftKey ? 'all' : 'reply'));
    if (e.key === 'F5') return act(() => void refresh());
    if (typing) return;
    if (ctrl && k === 'f' && !fwdBtn.disabled) return act(() => compose('forward'));
    if (ctrl && k === 'u') return act(() => void toggleRead());
    if (e.key === 'Delete' && selected !== null) return act(() => void del());
    // Enter on a draft in the list carries on writing it, as a double-click does.
    if (e.key === 'Enter' && e.target instanceof HTMLElement && !(e.target instanceof HTMLButtonElement) && list.contains(e.target) && selected !== null && folder?.use === 'drafts') {
      const uid = selected;
      return act(() => void carryOnWithDraft(uid));
    }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && rows.length) {
      const i = rows.findIndex(r => r.uid === selected);
      const next = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
      if (next) act(() => void openMessage(next.uid).then(() => list.querySelector<HTMLElement>(`[data-uid="${next.uid}"]`)?.scrollIntoView({ block: 'nearest' })));
    }
  }, signal);

  // New mail is checked every two minutes while Mail is open (not while the screen is locked, nor while the browser tab
  // is hidden: a check missed then is made as soon as the tab shows again).
  let locked = false;
  let missed = false;
  shell.lockChanged.on(l => (locked = l), signal);
  const check = () => {
    if (locked || folder?.use !== 'inbox') return;
    missed = document.hidden;
    if (!missed) void refresh();
  };
  document.addEventListener('visibilitychange', () => !document.hidden && missed && check(), { signal });
  const timer = window.setInterval(check, 120_000);
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });

  paintReader();
  await loadFolders();
  // Settings opened while the folders were on their way: this mailbox view is gone, and the new one draws its own.
  if (signal.aborted) return;
  const inbox = folders.find(f => f.use === 'inbox') ?? folders[0];
  if (inbox) await choose(inbox);
  if (ticket) {
    void loadContacts();
    void loadSent();
    shell.changes.on(paths => paths.includes('/Documents') && void loadContacts(), signal);
  }
  list.focus();
}

/**
 * The newest page read again (`got`) over the rows shown (`held`, newest first): the older messages loaded with "Show
 * older messages" stay below it, and the oldest shown still says whether there are more. Only while the new page
 * reaches down to the rows held: with more new mail than one page, messages between could be missing, so the new page
 * is shown alone, as when the folder is opened. The new page's own rows win (they were read just now).
 */
/** A message's row in the list, with the parts a change repaints. */
export interface MailRowEl {
  el: HTMLElement;
  who: HTMLElement;
  when: HTMLElement;
  sub: HTMLElement;
  /** What the second line was last drawn from (flag, attachment, subject). */
  drew: string;
}

export function mailRowEl(uid: number, choose: () => void, signal: AbortSignal): MailRowEl {
  const who = h('span', { class: 'mail-who' });
  const whenEl = h('span', { class: 'mail-when' });
  const sub = h('div', { class: 'mail-row-sub' });
  const el = h('div', { class: 'mail-row', role: 'option', 'aria-selected': 'false', tabindex: '-1', 'data-uid': String(uid) }, h('div', { class: 'mail-row-top' }, who, whenEl), sub);
  on(el, 'click', choose, signal);
  return { el, who, when: whenEl, sub, drew: '' };
}

/** Brings a row up to date with its message, touching only what differs. */
export function paintRow(row: MailRowEl, r: Pick<Row, 'seen' | 'flagged' | 'attachment' | 'subject'>, picked: boolean, who: string, when: string): void {
  row.el.classList.toggle('unread', !r.seen);
  row.el.classList.toggle('on', picked);
  if (row.el.getAttribute('aria-selected') !== String(picked)) row.el.setAttribute('aria-selected', String(picked));
  if (row.who.textContent !== who) row.who.textContent = who;
  if (row.when.textContent !== when) row.when.textContent = when;
  const drew = JSON.stringify([r.flagged, r.attachment, r.subject]);
  if (row.drew === drew) return;
  row.drew = drew;
  const parts = [r.flagged ? h('span', { class: 'mail-flag', title: 'Flagged' }, '★') : null, r.attachment ? h('span', { title: 'Has attachments' }, '📎') : null, h('span', { class: 'mail-subj' }, r.subject)];
  row.sub.replaceChildren(...parts.filter((p): p is HTMLSpanElement => p !== null));
}

export function keepOlder(held: Row[], heldMore: boolean, got: Row[], gotMore: boolean): { rows: Row[]; more: boolean } {
  if (!gotMore || !got.length || !held.length) return { rows: got, more: gotMore };
  const low = Math.min(...got.map(r => r.uid));
  if (low > Math.max(...held.map(r => r.uid))) return { rows: got, more: gotMore };
  const older = held.filter(r => r.uid < low);
  return older.length ? { rows: [...got, ...older], more: heldMore } : { rows: got, more: gotMore };
}

/**
 * A message has left the folder `from` (deleted, or moved to `to`): the unread counts follow it. The list shown
 * loses its row only while it still shows `from`: by the time the server answers another folder may be open, and a
 * message there can have the same number. Gives where the row was in the shown list, or -1.
 */
export function settleGone(view: { folder: FolderRow | null; rows: Row[]; total: number }, from: FolderRow, row: Row, to: FolderRow | null): number {
  if (!row.seen) {
    from.unread = Math.max(0, (from.unread ?? 0) - 1);
    if (to) to.unread = (to.unread ?? 0) + 1;
  }
  if (view.folder?.raw !== from.raw) return -1;
  if (view.total > 0) view.total--;
  const i = view.rows.findIndex(r => r.uid === row.uid);
  if (i >= 0) view.rows.splice(i, 1);
  return i;
}

/** A message marked read or not read: the unread count of its own folder follows (not of whichever folder is open by then). */
export function settleSeen(from: FolderRow, row: Row, seen: boolean): void {
  if (row.seen === seen) return;
  row.seen = seen;
  from.unread = Math.max(0, (from.unread ?? 0) + (seen ? -1 : 1));
}

/** The picture kinds Mail shows from a message's own bytes. */
const PICTURE = /^image\/(png|jpeg|gif|webp)$/;

/** A picture the message shows within its text (cid:), so it is not offered as a file or forwarded as one. */
function shownPicture(a: Message['attachments'][number]): boolean {
  return a.inline && !!a.cid && PICTURE.test(a.type);
}

/**
 * Web addresses in plain text. One ends at a space, a quote, ")" or "]" (so "(https://x)" leaves its bracket out), but
 * an IPv6 host's own brackets are part of it: "http://[fe80::1]/" was cut to "http://[fe80::1".
 */
const LINK_IN_TEXT = /\bhttps?:\/\/(?:\[[0-9a-f:.]+\][^\s<>"')\]]*|[^\s<>"')\]]+)/gi;

/** The web addresses plain text holds, as linkify finds them. For the tests. */
export const linksIn = (text: string): string[] => [...text.matchAll(LINK_IN_TEXT)].map(m => m[0]);

/** Plain text with its web addresses made into links (built as elements; nothing is read as HTML). */
function linkify(text: string): Node[] {
  const out: Node[] = [];
  let at = 0;
  for (const m of text.matchAll(LINK_IN_TEXT)) {
    if (m.index! > at) out.push(document.createTextNode(text.slice(at, m.index)));
    // A link to this computer or the local network is shown as words only (see localLink).
    const a = localLink(m[0]) ? localLinkElement(document, m[0]) : h('a', { href: m[0], target: '_blank', rel: 'noopener noreferrer' });
    a.textContent = m[0];
    out.push(a);
    at = m.index! + m[0].length;
  }
  if (at < text.length) out.push(document.createTextNode(text.slice(at)));
  return out;
}
