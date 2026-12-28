// A light check for a new TOMLIN OS, once a day, when the owner signs in: one question to this server (api/update.php
// op=check, which reads the signed release note on GitHub), and a quiet notice in the bell (its count lights up in the
// tray, lower right; no toast) when a newer version is out, with
// Open Updates and a "Don't remind me" box. Only the owner is told, as only the owner installs. Ticking the box turns
// the reminder off; App manager › Updates has the box to turn it on again. The day of the last check and the choice are
// kept in the owner's files (/System/update-reminder.json), so another computer does not ask again the same day.
import { ServiceApi } from '../net/service.ts';
import type { FileSystem } from '../fs/fs.ts';
import { jsonFile } from './jsonfile.ts';
import type { Shell } from './types.ts';

export const REMINDER_PATH = '/System/update-reminder.json';

export interface Reminder {
  /** The day of the last check, as YYYY-MM-DD in this computer's time. */
  last?: string;
  /** "Don't remind me" ticked. */
  off?: boolean;
}

export function cleanReminder(raw: unknown): Reminder {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    ...(typeof r.last === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.last) ? { last: r.last } : {}),
    ...(r.off === true ? { off: true } : {}),
  };
}

const reminderFile = (fs: FileSystem) =>
  jsonFile<Reminder>(fs, REMINDER_PATH, raw => (raw && typeof raw === 'object' && !Array.isArray(raw) ? cleanReminder(raw) : null), () => ({}));

export const readReminder = (fs: FileSystem): Promise<Reminder> => reminderFile(fs).load();

/** "Don't remind me" on (true) or off. */
export function setReminderOff(fs: FileSystem, off: boolean): Promise<Reminder> {
  return reminderFile(fs).change(r => cleanReminder({ ...r, off }));
}

/** This computer's date, as YYYY-MM-DD. */
export const today = (now = new Date()): string =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/** Whether today's check is still to do. */
export const due = (r: Reminder, day: string): boolean => !r.off && r.last !== day;

interface Answer {
  owner?: boolean;
  newer?: boolean;
  latest?: { version?: string } | null;
}

/**
 * A desktop served from this computer itself (a test or a try-out) does not check by itself, so test runs never ask
 * GitHub; ?updatecheck in the address checks there too.
 */
export function checksHere(where: { hostname: string; search: string }): boolean {
  return !/^(localhost|127\.0\.0\.1|\[::1\])$/i.test(where.hostname) || new URLSearchParams(where.search).has('updatecheck');
}

/** Runs the day's check once, after sign-in. Every failure is quiet: the Updates shelf says it when opened. */
export async function dailyUpdateCheck(shell: Shell, signal: AbortSignal): Promise<void> {
  if (!shell.account || !checksHere(location)) return;
  try {
    const day = today();
    if (!due(await readReminder(shell.fs), day)) return;
    const answer = await new ServiceApi(shell.account.api.base, 'update').call<Answer>('check', { signal });
    if (signal.aborted || answer?.owner !== true) return;
    // Marked only once asked, so a check the server could not answer is tried at the next sign-in.
    await reminderFile(shell.fs).change(r => cleanReminder({ ...r, last: day }));
    const version = answer.latest?.version;
    if (!answer.newer || !version) return;
    shell.notify(`TOMLIN OS ${version} is out`, 'You can install it in App manager › Updates.', {
      label: 'Open Updates', run: () => void shell.openApp('appmanager', 'updates'),
    }, {
      label: "Don't remind me", run: (off: boolean) => void setReminderOff(shell.fs, off).catch(error => shell.report('Could not keep your choice', error)),
    }, true);
  } catch {
    // Offline, signed out, or the server has no update service: nothing to say at sign-in.
  }
}
