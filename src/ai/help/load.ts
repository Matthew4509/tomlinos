// The help index the build writes beside the app's code (tools/help-index.mjs: app/help-index.json), read the first
// time a help question needs it (through core/local.ts, the one door to the desktop's own shipped files) and kept for
// the page. A copy without it (a build made before it existed, a failed read) gets null: Help then says it cannot
// search, and the AI answers as it would without it.
import { readLocalJson } from '../../core/local.ts';
import { HelpSearch, type HelpIndexFile } from './search.ts';

let loading: Promise<HelpSearch | null> | null = null;

export function loadHelp(): Promise<HelpSearch | null> {
  loading ??= readLocalJson<HelpIndexFile>('app/help-index.json')
    .then(file => (file && Array.isArray(file.passages) ? new HelpSearch(file) : null))
    .catch(() => {
      // Tried again next time: a page that was offline for a moment should not lose Help for good.
      loading = null;
      return null;
    });
  return loading;
}
