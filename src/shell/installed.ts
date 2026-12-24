// Which store apps (server/lib/appstore.php) this person has added to their desktop: a short list in their own files, so
// it follows them to every device and never changes anyone else's desktop. A missing or damaged list means none. An
// app on the list that is not on this server (deleted by the owner) is simply not shown.
import type { FileSystem } from '../fs/fs.ts';
import { jsonFile, type JsonFile } from './jsonfile.ts';

export const INSTALLED_PATH = '/System/apps.json';

/** A store app's id, as the server checks it: lower-case letters and digits. */
export const isStoreId = (id: unknown): id is string => typeof id === 'string' && /^[a-z][a-z0-9]{1,30}$/.test(id);

/** Only names that can be store apps, once each; anything else in the file is ignored. */
export function cleanInstalled(raw: unknown): string[] {
  const list = raw && typeof raw === 'object' ? (raw as { installed?: unknown }).installed : null;
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter(isStoreId))];
}

/**
 * The list as a file changed the one way small files are (src/shell/jsonfile.ts): read again strictly, changed, and
 * written only over the copy just read, so two changes at once (in one tab or two) keep both. JSON that is not a list
 * is damaged: kept beside it before a change is written over it.
 */
function installedFile(fs: FileSystem): JsonFile<{ installed: string[] }> {
  return jsonFile(
    fs,
    INSTALLED_PATH,
    raw => (raw && typeof raw === 'object' && Array.isArray((raw as { installed?: unknown }).installed) ? { installed: cleanInstalled(raw) } : null),
    () => ({ installed: [] }),
  );
}

/**
 * `strict`: a list that is there but could not be read (the server out of reach, say) throws. Otherwise it reads as
 * none, for showing.
 */
export async function readInstalled(fs: FileSystem, strict = false): Promise<string[]> {
  const file = installedFile(fs);
  return (strict ? await file.read() : await file.load()).installed;
}

/** Changes the list on top of the copy there now; one that cannot be read just now is not written over (it throws). */
export async function changeInstalled(fs: FileSystem, apply: (ids: Set<string>) => void): Promise<string[]> {
  const saved = await installedFile(fs).change(now => {
    const ids = new Set(now.installed);
    apply(ids);
    return { installed: cleanInstalled({ installed: [...ids] }) };
  });
  return saved.installed;
}
