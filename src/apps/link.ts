// Web links (.url files, the same "internet shortcut" Windows makes). Opening one shows where it goes first, then opens
// it in a new browser tab on request. Pages are never shown inside the desktop: most sites (YouTube, banks, mail)
// refuse to be framed, and a framed page could not use the person's own sign-ins anyway. Only http and https links
// are followed; the address shown is the real one (international names in their plain "xn--" form), so a
// look-alike name cannot hide where a link leads.
import { h, on } from '../core/dom.ts';
import { baseName } from '../fs/names.ts';
import type { AppDef } from '../shell/types.ts';
import { APPS } from './catalog.ts';

/** A full http(s) address, or null. */
export function webAddress(text: string): URL | null {
  try {
    const url = new URL(text.trim());
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname ? url : null;
  } catch {
    return null;
  }
}

/**
 * The address in a .url file ("URL=" line), or a bare address on its own. A user name or password before the host is
 * taken off: in "https://www.bank.com@evil.example" the bank's name is only a user name, there to make the full line
 * look like the bank's own address, and it is neither shown nor sent.
 */
export function linkTarget(text: string): URL | null {
  const url = linkAddress(text);
  return url && !isThisDesktop(url) ? url : null;
}

/** The address a link file names, before the check that it is not this desktop's own server. */
function linkAddress(text: string): URL | null {
  const line = /^\s*URL\s*=\s*(.+?)\s*$/im.exec(text);
  const url = webAddress(line ? line[1] : text.split(/\r?\n/)[0] ?? '');
  if (url) {
    url.username = '';
    url.password = '';
  }
  return url;
}

/**
 * An address on this computer or this desktop's own server. Opened in a new tab it would run as the signed-in person
 * (a GET to an /api/ address, say), so a link file that arrived from outside is never followed there.
 */
export function isThisDesktop(url: URL): boolean {
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || host === '0.0.0.0') return true;
  if (/^127\.\d+\.\d+\.\d+$/.test(host) || /^::ffff:(127\.|7f)/.test(host)) return true;
  return typeof location !== 'undefined' && url.host.toLowerCase() === location.host.toLowerCase();
}

/**
 * An address on this computer or the home or office network: this desktop (isThisDesktop), or 10.x, 172.16-31.x,
 * 192.168.x, 169.254.x, 100.64-127.x (carrier-grade NAT, which some home networks use), IPv6 unique-local (fc00::/7)
 * or link-local (fe80::/10), or a .local name. A crafted link to one can poke a router page or a local service, so
 * Mail never opens such a link from an email.
 */
export function isLocalAddress(url: URL): boolean {
  if (isThisDesktop(url)) return true;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (host === 'local' || host.endsWith('.local')) return true;
  // IPv6 unique-local fc00::/7 (fc.. and fd..) and link-local fe80::/10 (fe8. to feb.). The browser writes IPv6 in short
  // lower-case form, so such an address always starts with four hex digits and a colon.
  if (/^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host)) return true;
  // An IPv4 address, also written inside IPv6 (the browser writes [::ffff:192.168.1.1] as [::ffff:c0a8:101]).
  const v4 = /^(?:::ffff:)?(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  const mapped = /^::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}$/.exec(host);
  if (!v4 && !mapped) return false;
  const [a, b] = v4 ? [Number(v4[1]), Number(v4[2])] : [parseInt(mapped![1], 16) >> 8, parseInt(mapped![1], 16) & 255];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}

export function openInNewTab(url: URL): void {
  // noopener: the new tab gets no handle back to the desktop; noreferrer: the site is not told where it came from.
  window.open(url.href, '_blank', 'noopener,noreferrer');
}

export const linkApp: AppDef = {
  ...APPS.link,
  async launch(app, arg) {
    const shell = app.shell;
    app.root.classList.add('linkapp');
    if (!arg) {
      app.root.append(h('p', { class: 'pad' }, 'Open a web link file (.url) to use this.'));
      return;
    }
    let url: URL | null = null;
    let named: URL | null = null;
    try {
      const entry = await shell.fs.stat(arg);
      // A real .url file is a few hundred bytes; anything big is not a link file, and is not read.
      if (entry && entry.size > 64 * 1024) throw new Error(`“${entry.name}” is too big to be a web link file.`);
      named = linkAddress(await shell.fs.readText(arg));
      url = named && !isThisDesktop(named) ? named : null;
    } catch (error) {
      await shell.report('Could not open the link', error);
      app.close();
      return;
    }
    app.setTitle(baseName(arg));
    if (!url) {
      app.root.append(h('div', { class: 'pad' },
        h('p', {}, named
          ? 'This link is not followed: it points at this computer or this desktop\'s own server, not at a web page outside.'
          : 'This link is not followed: its address does not start with https:// or http://, so it is not a web page.'),
        h('p', { class: 'hint' }, 'You can open it in Light Notes to see or fix what is inside.')));
      return;
    }
    const target = url;
    const openBtn = h('button', { type: 'button', class: 'btn primary' }, 'Open in a new tab');
    const copyBtn = h('button', { type: 'button', class: 'btn' }, 'Copy address');
    app.root.append(h('div', { class: 'pad' },
      h('p', {}, 'This link goes to:'),
      h('p', { class: 'link-host' }, target.hostname),
      h('p', { class: 'link-full' }, target.href),
      h('p', { class: 'hint' }, 'It opens in a new browser tab; the desktop stays open in this one.'),
      h('div', { class: 'row-buttons' }, openBtn, copyBtn)));
    on(openBtn, 'click', () => {
      openInNewTab(target);
      app.close();
    }, app.signal);
    on(copyBtn, 'click', () => {
      void navigator.clipboard.writeText(target.href).then(
        () => shell.toast('Address copied.'),
        () => shell.toast('The browser did not allow copying. Select the address above and press Ctrl+C.'),
      );
    }, app.signal);
    openBtn.focus();
  },
};
