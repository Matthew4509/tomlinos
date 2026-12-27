/** A problem to show the person as it is: the message already says what went wrong and what to do. */
export class FsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FsError';
  }
}

/**
 * A save meant to replace the copy the person opened found a different copy there (saved meanwhile in another window
 * or on another device). Nothing was written; `current` is the copy there now, for asking before replacing it.
 */
export class FileChanged extends FsError {
  readonly current: string;
  constructor(name: string, current: string) {
    super(`“${name}” was changed after you opened it (in another window or on another device), so it was not replaced.`);
    this.name = 'FileChanged';
    this.current = current;
  }
}

/**
 * A folder's record is there but cannot be read as a folder (cut short or written over). Never taken as "not there"
 * or "empty": FileSystem.mendFolder can keep a copy of it aside and put back every entry that can still be read.
 */
export class FolderDamaged extends FsError {
  readonly key: string;
  constructor(key: string) {
    super("A folder's record (its list of what it holds) is damaged, so it could not be read. Its files may still be safe; the store needs repairing.");
    this.name = 'FolderDamaged';
    this.key = key;
  }
}

/**
 * A file's entry is in its folder but the record holding its bytes is gone (a damaged store: store-check calls it
 * "missing"), or was replaced between the look and the read. Not a read that failed for now: the store answered that
 * there is nothing at that key. A small file the desktop keeps for itself may then be written again over that entry.
 */
export class RecordMissing extends FsError {
  readonly key: string;
  constructor(key: string, name: string) {
    super(`"${name}" is not there any more. It may have been deleted in another window.`);
    this.name = 'RecordMissing';
    this.key = key;
  }
}
