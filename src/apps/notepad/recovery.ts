// Where Light Notes and Light Code keep their recovery copies (shell/recovery.ts, as Write, the spreadsheet, Photo
// Editor and CAD Draft keep theirs): each app its own hidden folder, so each offers only its own. A copy is the bytes a
// save would write (the file's own encoding, line endings and mark), so it opens again just as it was. It is kept in the
// files of the person signed in, so it is offered to them only.
import type { RecoveryOptions } from '../../shell/recovery.ts';

type Where = Pick<RecoveryOptions, 'appId' | 'folder' | 'ext' | 'appName' | 'one' | 'many'>;

export const NOTES_COPIES = {
  appId: 'editor', folder: '/System/editor-recovery', ext: '.txt', appName: 'Light Notes', one: 'note', many: 'notes',
} as const satisfies Where;

export const CODE_COPIES = {
  appId: 'notepadpro', folder: '/System/notepadpro-recovery', ext: '.txt', appName: 'Light Code', one: 'file', many: 'files',
} as const satisfies Where;
