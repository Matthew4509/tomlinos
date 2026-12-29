<?php
// The desktop's file store (phase 2; one per person since accounts arrived). The browser runs the desktop's own file-system logic (src/fs) and hands this server
// opaque records: a key (a random ID, or "/" for the root) and a blob. Directory listings, inodes and file
// contents are all such blobs; the server never sees a file name in the clear, which is what phase 4's
// encryption in the browser needs.
//
// Every record carries a version: 32 hex characters written in front of its blob. A commit names the version
// it last read for each key it changes, and the whole commit is refused if any of them has moved on, so two
// browsers can never silently overwrite each other's changes.
//
// All or nothing, for readers too: a commit moves its records into place holding the store's lock exclusively, and
// every read holds it shared, so a read sees a whole commit or none of it. A commit cut off part-way (a killed process)
// left a journal of the moves still to make; whoever comes next, reading or writing, finishes it first. The totals
// (.usage, .count) are in the journal too, so they never disagree with the records after a cut-off commit.
// tools/store-check.php compares them with the records, read-only unless asked to repair.
declare(strict_types=1);

require_once __DIR__ . '/jsonfile.php';

const STORE_KEY_RE = '/^(\/|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/D';
const STORE_VERSION_LEN = 32;
const STORE_OP_PUT = 1;
const STORE_OP_DEL = 2;
// Writes nothing: the commit goes ahead only if that record is still at the version given (a folder a save went through).
const STORE_OP_CHECK = 3;
// Far above any real change (a folder copy of thousands of files), far below a flood of empty records meant to use up
// the disk's file slots, which the byte quota alone would not stop.
const STORE_MAX_OPS = 10000;
// A commit body that is not in the store's form, or stops part-way through a change: said as that (it is not always cut
// short; JSON or text sent here is not the form at all). The page shows it after "could not read: ".
const STORE_NOT_A_COMMIT = 'the change is not in the form the store expects';

final class StoreConflict extends RuntimeException
{
    /** @param string[] $keys */
    public function __construct(public readonly array $keys)
    {
        parent::__construct('changed elsewhere: ' . implode(', ', $keys));
    }
}

/**
 * A save from a page that still thinks the files are not encrypted (or still are), after encryption was switched on or
 * off in another window or on another device. Nothing was written: the page catches up, then saves again. $oldKey: the
 * page sealed with a file key that is no longer the account's (encryption was turned off and on again elsewhere).
 */
final class StoreVaultChanged extends RuntimeException
{
    public function __construct(public readonly bool $oldKey = false)
    {
        parent::__construct('encryption changed');
    }
}

/**
 * A record that is there but cannot be opened just now (held open by another program on Windows, wrong owner after a
 * restore, out of file handles). Never a sign that it is missing: the answer is "try again", and a commit that expected
 * it not to exist is refused, or the page would make a new empty one that replaces it once the hold ends.
 */
final class StoreUnreadable extends RuntimeException
{
}

/** A save that would take a person past the number of files (and folders) their account may hold. */
final class StoreFileLimit extends RuntimeException
{
    public function __construct(public readonly int $count, public readonly int $max)
    {
        parent::__construct('too many files');
    }
}

/** A save that would take a person past the storage their account allows. */
final class StoreQuota extends RuntimeException
{
    public function __construct(public readonly int $used, public readonly int $quota, public readonly int $adding)
    {
        parent::__construct('over quota');
    }
}

/**
 * What one record counts against the quota: its bytes, but at least STORE_MIN_CHARGE. Empty or tiny records would
 * otherwise cost nothing, and a flood of them fills the host's file slots (every hosting account has a file limit).
 */
const STORE_MIN_CHARGE = 16384;
function store_charge(int $bytes): int
{
    return $bytes <= 0 ? 0 : max(STORE_MIN_CHARGE, $bytes);
}

/**
 * Bytes the store counts as held: kept in .usage, worked out by adding up the records when that file is missing or does
 * not hold a number the store can use.
 */
function store_usage(string $dataDir): int
{
    $kept = store_total_kept($dataDir . '/.usage');

    return $kept >= 0 ? $kept : store_tally($dataDir)[0];
}

/**
 * How many records (files and folders) the store holds: kept in .count, worked out by counting when that file is
 * missing or unusable. Every hosting account has a limit on files, so each person has one too (max_files in the config).
 */
function store_count(string $dataDir): int
{
    $kept = store_total_kept($dataDir . '/.count');

    return $kept >= 0 ? $kept : store_tally($dataDir)[1];
}

/**
 * A total as kept in .usage or .count: -1 when there is none (or it cannot be read just now), -2 when it is there but is
 * not a number the store can use. Fifteen digits is far beyond any disk (999 terabytes); a longer run of digits is damage,
 * and read as a number it would say every save is over the quota for good.
 */
function store_total_kept(string $path): int
{
    $raw = @file_get_contents($path);
    if ($raw === false) {
        return -1;
    }

    return preg_match('/^\d{1,15}$/D', $raw) ? (int) $raw : -2;
}

/** @return array{0: int, 1: int} the bytes charged and the number of records, counted from the record files themselves. */
function store_tally(string $dataDir): array
{
    $usage = 0;
    $count = 0;
    if (is_dir($dataDir . '/objects')) {
        $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($dataDir . '/objects', FilesystemIterator::SKIP_DOTS));
        foreach ($it as $file) {
            if ($file->isFile() && !str_ends_with($file->getFilename(), '.tmp')) {
                $usage += store_charge($file->getSize());
                $count++;
            }
        }
    }

    return [$usage, $count];
}

// How the browser marks a sealed (encrypted) record: src/auth/vault.ts MAGIC, then a 12-byte nonce and at least the 16-byte
// tag. OLD is the marker earlier versions wrote. The server cannot open a record, but it can tell sealed from plain.
const STORE_SEAL_MAGIC = "\x00MYIENC\x01";
const STORE_SEAL_OLD = "\x00ALNENC\x01";
const STORE_SEAL_MIN = 8 + 12 + 16;

function store_is_sealed(string $data): bool
{
    return strlen($data) >= STORE_SEAL_MIN && (str_starts_with($data, STORE_SEAL_MAGIC) || str_starts_with($data, STORE_SEAL_OLD));
}

/** Whether records must be written sealed in this encryption state (while turning on, and once on). */
function store_sealing(string $state): bool
{
    return $state === 'on' || $state === 'migrating-on';
}

/**
 * How many records are not yet the kind wanted (sealed, or plain). Run under the store lock before encryption is said to
 * be on or off, so a file saved by another page during the change cannot be left behind in the wrong kind.
 *
 * The marker is all this server can see: it holds no key, so a person's plain file that happens to start with the marker
 * looks sealed. $plain (record key => SHA-256 of its bytes) is what the person's page, which holds the key and found that
 * the key does not open it, says about such files while turning off. It counts only for those exact bytes, so a file
 * sealed or changed since is still counted.
 */
function store_count_unconverted(string $dataDir, bool $sealed, array $plain = []): int
{
    $wrong = 0;
    foreach (glob($dataDir . '/objects/*/*') ?: [] as $file) {
        if (str_ends_with($file, '.tmp') || !store_valid_key(($n = basename($file)) === 'root' ? '/' : $n)) {
            continue;
        }
        $fh = @fopen($file, 'rb');
        if ($fh === false) {
            throw new RuntimeException('a record could not be read while checking the encryption');
        }
        $head = (string) fread($fh, STORE_VERSION_LEN + STORE_SEAL_MIN);
        $wrongKind = store_is_sealed(substr($head, STORE_VERSION_LEN)) !== $sealed;
        if ($wrongKind && !$sealed && isset($plain[$n === 'root' ? '/' : $n])) {
            fseek($fh, STORE_VERSION_LEN);
            $hash = hash_init('sha256');
            hash_update_stream($hash, $fh);
            $wrongKind = !hash_equals((string) $plain[$n === 'root' ? '/' : $n], hash_final($hash));
        }
        fclose($fh);
        if ($wrongKind) {
            $wrong++;
        }
    }

    return $wrong;
}

/**
 * Runs $fn holding the store's lock shared: no commit is moving records into place meanwhile (any number of readers at
 * once). A commit cut off part-way is finished first. A store with no folder yet has nothing to wait for.
 */
function store_reading(string $dataDir, callable $fn, bool $finish = true): mixed
{
    if (!is_dir($dataDir)) {
        return $fn();
    }
    $lock = @fopen($dataDir . '/.lock', 'c');
    if ($lock === false || !flock($lock, LOCK_SH)) {
        // Held open by another program for a moment (a virus scanner, a backup): "try again", not a fault.
        throw new StoreUnreadable('the store lock is held by another program just now');
    }
    try {
        // $finish false: look only (tools/store-check.php without --repair changes nothing, a cut-off commit included).
        if ($finish && is_file($dataDir . '/.journal')) {
            // Finishing it needs the lock to itself: let go, take it whole, finish, and go back to sharing it.
            flock($lock, LOCK_UN);
            flock($lock, LOCK_EX);
            store_apply_journal($dataDir);
            flock($lock, LOCK_UN);
            flock($lock, LOCK_SH);
        }

        return $fn();
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

/**
 * Runs $fn holding the store's lock, so no commit is part-way through while it runs. $recovered: what was done about a
 * damaged journal found on the way in (see store_recover_journal), or null when there was none.
 */
function store_locked(string $dataDir, callable $fn, ?array &$recovered = null): mixed
{
    if (!is_dir($dataDir) && !@mkdir($dataDir, 0700, true) && !is_dir($dataDir)) {
        throw new RuntimeException('the data folder cannot be created');
    }
    $lock = @fopen($dataDir . '/.lock', 'c');
    if ($lock === false || !flock($lock, LOCK_EX)) {
        // Held open by another program for a moment (a virus scanner, a backup): "try again", not a fault.
        throw new StoreUnreadable('the store lock is held by another program just now');
    }
    try {
        $recovered = store_apply_journal($dataDir);

        return $fn();
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

/** Every key in a store (for the browser to rewrite each record when encryption is turned on or off). */
function store_list_keys(string $dataDir): array
{
    $keys = [];
    foreach (glob($dataDir . '/objects/*/*') ?: [] as $file) {
        $name = basename($file);
        if (str_ends_with($name, '.tmp')) {
            continue;
        }
        $key = $name === 'root' ? '/' : $name;
        if (store_valid_key($key)) {
            $keys[] = $key;
        }
    }
    sort($keys);

    return $keys;
}

function store_valid_key(string $key): bool
{
    return preg_match(STORE_KEY_RE, $key) === 1;
}

function store_path(string $dataDir, string $key): string
{
    if (!store_valid_key($key)) {
        throw new InvalidArgumentException('not a store key');
    }
    $name = $key === '/' ? 'root' : $key;

    return $dataDir . '/objects/' . substr($name, 0, 2) . '/' . $name;
}

/** @return array{0: string, 1: string}|null [version, data], or null when the key does not exist */
function store_get(string $dataDir, string $key): ?array
{
    $path = store_path($dataDir, $key);
    $raw = @file_get_contents($path);
    if ($raw === false) {
        // Only a record that is not there is "not there"; one that is there but cannot be read just now throws.
        store_unreadable_if_there($path, $key);

        return null;
    }
    if (strlen($raw) < STORE_VERSION_LEN) {
        throw new RuntimeException("record $key is damaged (shorter than its version stamp)");
    }

    return [substr($raw, 0, STORE_VERSION_LEN), substr($raw, STORE_VERSION_LEN)];
}

/** Only a record's version stamp (its first bytes), or null when it is not there: to answer "not changed" cheaply. */
function store_version(string $dataDir, string $key): ?string
{
    $path = store_path($dataDir, $key);
    $fh = @fopen($path, 'rb');
    if ($fh === false) {
        store_unreadable_if_there($path, $key);

        return null;
    }
    try {
        $version = (string) fread($fh, STORE_VERSION_LEN);
    } finally {
        fclose($fh);
    }
    if (strlen($version) < STORE_VERSION_LEN) {
        throw new RuntimeException("record $key is damaged (shorter than its version stamp)");
    }

    return $version;
}

/** Throws StoreUnreadable when a record that could not be opened is there all the same (see StoreUnreadable). */
function store_unreadable_if_there(string $path, string $key): void
{
    clearstatcache(true, $path);
    if (file_exists($path)) {
        throw new StoreUnreadable("record $key is there but cannot be read just now");
    }
}

function store_version_of(string $dataDir, string $key): string
{
    $path = store_path($dataDir, $key);
    $fh = @fopen($path, 'rb');
    if ($fh === false) {
        // "" means "no such record": never said of one that is there but held (a commit expecting none would pass).
        store_unreadable_if_there($path, $key);

        return '';
    }
    $version = (string) fread($fh, STORE_VERSION_LEN);
    fclose($fh);

    return $version;
}

/**
 * Parses a commit body: repeated [u8 op][u16 key length][key][u8 expected-version length][expected version]
 * and, for a put, [u32 data length][data]. Little-endian. An expected version of "*" means "whatever is there";
 * an empty one means "must not exist yet".
 *
 * @return list<array{op: int, key: string, expect: string, data: string}>
 */
function store_parse_commit(string $body): array
{
    $ops = [];
    $at = 0;
    $len = strlen($body);
    $take = static function (int $n) use ($body, $len, &$at): string {
        if ($n < 0 || $at + $n > $len) {
            // A body that stops part-way through a change (or is not this form at all, read as if it were).
            throw new InvalidArgumentException(STORE_NOT_A_COMMIT);
        }
        $chunk = substr($body, $at, $n);
        $at += $n;

        return $chunk;
    };
    while ($at < $len) {
        $op = ord($take(1));
        // Said before the rest is read: JSON or text sent here starts with a byte that is no operation.
        if ($op !== STORE_OP_PUT && $op !== STORE_OP_DEL && $op !== STORE_OP_CHECK) {
            throw new InvalidArgumentException(STORE_NOT_A_COMMIT);
        }
        $key = $take(unpack('v', $take(2))[1]);
        $expect = $take(ord($take(1)));
        if (!store_valid_key($key)) {
            throw new InvalidArgumentException('commit names something that is not a store key');
        }
        if ($expect !== '*' && $expect !== '' && !preg_match('/^[0-9a-f]{32}$/', $expect)) {
            throw new InvalidArgumentException('commit carries a malformed version');
        }
        $data = $op === STORE_OP_PUT ? $take(unpack('V', $take(4))[1]) : '';
        $ops[] = ['op' => $op, 'key' => $key, 'expect' => $expect, 'data' => $data];
        if (count($ops) > STORE_MAX_OPS) {
            throw new InvalidArgumentException('it changes more than ' . number_format(STORE_MAX_OPS) . ' files at once; do it in smaller parts, a few folders at a time');
        }
    }

    return $ops;
}

/**
 * Applies a commit all-or-nothing. Each new record is first written to a temporary file; then, under the store's lock,
 * every expected version is checked and the files are renamed into place, so a reader never sees half a record or half
 * a commit. $check (if given) sees the collapsed operations under the lock and may refuse them by throwing.
 *
 * @param list<array{op: int, key: string, expect: string, data: string}> $ops
 * @return array<string, string> the new version of every key the commit wrote ("" for a deleted key)
 */
function store_commit(string $dataDir, array $ops, int $quotaBytes = 0, int $maxFiles = 0, ?callable $check = null): array
{
    if (!is_dir($dataDir . '/objects') && !@mkdir($dataDir . '/objects', 0700, true) && !is_dir($dataDir . '/objects')) {
        throw new RuntimeException('the data folder cannot be created');
    }
    // The last operation on a key wins, as it would inside the browser's own transaction, checked against
    // the version the first one expected (the version the browser read before the transaction began).
    $final = [];
    foreach ($ops as $o) {
        $prev = $final[$o['key']] ?? null;
        if ($prev !== null && $o['op'] === STORE_OP_CHECK) {
            continue; // a check never takes the place of a write to the same key
        }
        $final[$o['key']] = $prev === null ? $o : array_merge($o, ['expect' => $prev['expect']]);
    }
    // A save plainly over the quota is refused before anything is written: its temporary files would otherwise take
    // the disk space the quota keeps, and many such saves at once could fill the disk. Only the kept total is read
    // here (no count of every record without the lock); the check under the lock below is still the one that counts.
    // No total kept yet (a new account) or an unreadable one is taken as nothing used: a save that alone is over the
    // quota is still refused here, and the rest go on to that check.
    if ($quotaBytes > 0) {
        $used = max(0, store_total_kept($dataDir . '/.usage'));
        [$delta] = store_commit_growth($dataDir, $final);
        if ($delta > 0 && $used + $delta > $quotaBytes) {
            throw new StoreQuota($used, $quotaBytes, $delta);
        }
    }
    // Every new record is written to a temporary file before the lock is taken, so readers wait only for the moves.
    $versions = [];
    $renames = [];
    $temps = [];
    $journaled = false;
    try {
        foreach ($final as $key => $o) {
            $path = store_path($dataDir, $key);
            if ($o['op'] === STORE_OP_CHECK) {
                continue;
            }
            if ($o['op'] === STORE_OP_DEL) {
                $renames[] = [null, $path];
                $versions[$key] = '';
                continue;
            }
            $dir = dirname($path);
            if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) {
                throw new RuntimeException('a data sub-folder cannot be created');
            }
            $version = bin2hex(random_bytes(16));
            $tmp = $path . '.' . bin2hex(random_bytes(4)) . '.tmp';
            $temps[] = $tmp;
            // Synced to the disk before the journal names it: a move kept by a power cut must find its bytes there.
            if (!file_put_synced($tmp, $version . $o['data'])) {
                throw new RuntimeException('the disk refused a write (is it full?)');
            }
            $renames[] = [$tmp, $path];
            $versions[$key] = $version;
        }

        return store_locked($dataDir, static function () use ($dataDir, $final, $quotaBytes, $maxFiles, $check, $renames, $versions, &$journaled): array {
            return store_publish($dataDir, $final, $quotaBytes, $maxFiles, $check, $renames, $versions, $journaled);
        });
    } finally {
        // Refused or failed before the journal: these go now. Once in the journal, they are its to move (now or by
        // whoever comes next), and are gone already when the moves were made.
        if (!$journaled) {
            foreach ($temps as $tmp) {
                @unlink($tmp);
            }
        }
    }
}

/**
 * What a commit's collapsed operations add to the store: [bytes charged, records]. Either can be below 0 (it frees).
 *
 * @return array{0: int, 1: int}
 */
function store_commit_growth(string $dataDir, array $final): array
{
    $delta = 0;
    $added = 0;
    foreach ($final as $key => $o) {
        if ($o['op'] === STORE_OP_CHECK) {
            continue;
        }
        $exists = is_file(store_path($dataDir, $key));
        $old = store_charge($exists ? (@filesize(store_path($dataDir, $key)) ?: 0) : 0);
        $delta += ($o['op'] === STORE_OP_DEL ? 0 : store_charge(STORE_VERSION_LEN + strlen($o['data']))) - $old;
        $added += $o['op'] === STORE_OP_DEL ? ($exists ? -1 : 0) : ($exists ? 0 : 1);
    }

    return [$delta, $added];
}

/** The checks and moves of store_commit, under the store's lock. */
function store_publish(string $dataDir, array $final, int $quotaBytes, int $maxFiles, ?callable $check, array $renames, array $versions, bool &$journaled): array
{
    $conflicts = [];
    foreach ($final as $key => $o) {
        if ($o['expect'] === '*') {
            continue;
        }
        if (store_version_of($dataDir, $key) !== $o['expect']) {
            $conflicts[] = $key;
        }
    }
    if ($conflicts) {
        throw new StoreConflict($conflicts);
    }
    if ($check !== null) {
        $check($final);
    }
    // Every record this commit replaces or deletes must be free to move before anything is written down. Windows
    // refuses to replace or delete a file another program (a virus scanner, a backup) holds open; found only half-way
    // through the moves, the save was answered "try again" yet landed later by itself, and a delete was answered "done"
    // while the file stayed. Renaming a file to its own name asks the same question and changes nothing (on Linux it
    // always succeeds).
    foreach ($final as $key => $o) {
        $path = store_path($dataDir, $key);
        if ($o['op'] !== STORE_OP_CHECK && is_file($path) && !store_rename($path, $path)) {
            throw new StoreUnreadable("record $key is held by another program just now");
        }
    }
    // The totals are replaced too, once the journal is written: asked the same way first, so a held one refuses the
    // save with nothing changed, rather than leaving a journal behind that lands the save later by itself.
    foreach (['.usage', '.count'] as $total) {
        if (store_total_held($dataDir . '/' . $total)) {
            throw new StoreUnreadable("the store's $total is held by another program just now");
        }
    }
    // What the commit adds or frees. Only a commit that grows the store can be refused, so deleting always works.
    [$delta, $added] = store_commit_growth($dataDir, $final);
    $used = store_usage($dataDir);
    if ($quotaBytes > 0 && $delta > 0 && $used + $delta > $quotaBytes) {
        throw new StoreQuota($used, $quotaBytes, $delta);
    }
    $count = store_count($dataDir);
    if ($maxFiles > 0 && $added > 0 && $count + $added > $maxFiles) {
        throw new StoreFileLimit($count, $maxFiles);
    }
    // Every new record is on disk. Write down the moves still to make, and the totals they lead to, before making
    // them: a commit cut off half-way (power loss, a killed process) is finished by whoever comes next, totals and all.
    // Each path is written as its part under the objects folder (ab/<key>), so a data folder moved or put back
    // elsewhere still finishes the journal it holds.
    $journal = $dataDir . '/.journal';
    $under = static fn (string $path): string => substr($path, strlen($dataDir . '/objects/'));
    $moves = array_map(static fn (array $m): array => [$m[0] === null ? null : $under($m[0]), $under($m[1])], $renames);
    $record = (string) json_encode(['moves' => $moves, 'usage' => max(0, $used + $delta), 'count' => max(0, $count + $added)], JSON_UNESCAPED_SLASHES);
    try {
        file_write_atomic($journal, $record);
    } catch (RuntimeException) {
        throw new RuntimeException('the disk refused a write (is it full?)');
    }
    $journaled = true;
    store_apply_journal($dataDir);

    return $versions;
}

/**
 * A journal's moves and totals, or null when it cannot be read whole (cut short, empty, not the shape store_publish
 * writes). Earlier versions wrote the moves alone (a list) and the totals beside it. A byte-order mark (the file opened
 * and saved in Notepad) is read past, as jsonfile.php does.
 *
 * @return array{moves: list<array{0: ?string, 1: string}>, usage: ?int, count: ?int}|null
 */
function store_journal_read(string $raw): ?array
{
    if (str_starts_with($raw, "\xEF\xBB\xBF")) {
        $raw = substr($raw, 3);
    }
    $record = json_decode($raw, true);
    $moves = is_array($record) && array_is_list($record) ? $record : (is_array($record) ? ($record['moves'] ?? null) : null);
    if (!is_array($moves) || !array_is_list($moves)) {
        return null;
    }
    foreach ($moves as $move) {
        if (!is_array($move) || !array_is_list($move) || count($move) !== 2 || !(is_string($move[0]) || $move[0] === null) || !is_string($move[1])) {
            return null;
        }
    }
    $total = static fn (string $k): ?int => is_int($record[$k] ?? null) && $record[$k] >= 0 ? $record[$k] : null;

    return ['moves' => $moves, 'usage' => array_is_list($record) ? null : $total('usage'), 'count' => array_is_list($record) ? null : $total('count')];
}

/**
 * Where a path named in a journal is in this store now: <objects>/<sub-folder>/<file>, from the path's last two parts.
 * Journals are written with those two parts alone; earlier versions wrote the whole path, which no longer holds once
 * the data folder is moved or put back elsewhere, so a whole path is read by its part under "objects". Null when it
 * cannot be placed there: nothing outside the objects folder, nor in a folder beside it ("objects-old"), is ever reached.
 */
function store_journal_place(string $objects, string $named): ?string
{
    $parts = preg_split('#[\\\\/]+#', $named, -1, PREG_SPLIT_NO_EMPTY) ?: [];
    $n = count($parts);
    if ($n < 2 || ($n > 2 && $parts[$n - 3] !== 'objects')) {
        return null;
    }
    [$dir, $file] = [$parts[$n - 2], $parts[$n - 1]];
    if (in_array($dir, ['.', '..'], true) || in_array($file, ['.', '..'], true)) {
        return null;
    }

    return $objects . '/' . $dir . '/' . $file;
}

/** A temporary file is the one a commit writes for that very record (<record>.<8 hex>.tmp). */
function store_journal_pair(string $tmp, string $path): bool
{
    return strlen($tmp) === strlen($path) + 13 && str_starts_with($tmp, $path) && preg_match('/^\.[0-9a-f]{8}\.tmp$/D', substr($tmp, strlen($path))) === 1;
}

/**
 * Finishes the moves a commit wrote down in its journal (see store_commit), then removes the journal. Run under the
 * store lock. Safe to repeat: a move already made has no temporary file left, and deleting twice is harmless. A journal
 * that cannot be read whole is mended by store_recover_journal; what it did is returned (null when nothing was damaged).
 */
function store_apply_journal(string $dataDir): ?array
{
    $journal = $dataDir . '/.journal';
    if (!is_file($journal)) {
        return null;
    }
    $raw = @file_get_contents($journal);
    if ($raw === false) {
        // Held by another program for a moment: never taken for damage.
        throw new StoreUnreadable('the store journal cannot be read just now');
    }
    $record = store_journal_read($raw);
    if ($record === null) {
        return store_recover_journal($dataDir, $raw);
    }
    // Every move is placed in this store's objects folder before any is made. One that cannot be placed there is not a
    // move a commit writes: the journal is mended as a damaged one is (kept aside, said in the log), and that move is
    // never made.
    $objects = $dataDir . '/objects';
    $moves = [];
    foreach ($record['moves'] as [$tmp, $named]) {
        $path = store_journal_place($objects, $named);
        $from = $tmp === null ? null : store_journal_place($objects, $tmp);
        if ($path === null || ($tmp !== null && $from === null)) {
            return store_recover_journal($dataDir, $raw);
        }
        $moves[] = [$from, $path];
    }
    // A move that cannot be made keeps the journal (to be tried again) and writes no totals: they would count a save
    // that is not in place.
    foreach ($moves as [$tmp, $path]) {
        if ($tmp === null) {
            // A record already gone counts as deleted; one still there keeps the journal, so the delete is tried again.
            if (!@unlink($path) && file_exists($path)) {
                throw new RuntimeException('a record could not be deleted');
            }
        } elseif (is_file($tmp) && !store_rename($tmp, $path)) {
            throw new RuntimeException('a record could not be moved into place');
        }
    }
    foreach (['usage', 'count'] as $total) {
        if ($record[$total] !== null && !store_write_total($dataDir . '/.' . $total, $record[$total])) {
            throw new RuntimeException('the store\'s totals could not be written (is the disk full?)');
        }
    }
    @unlink($journal);

    return null;
}

/**
 * Mends a journal that cannot be read whole (disk trouble, a sync client, a backup put back part-way), under the store
 * lock. Refusing every read and save until someone deletes it by hand helps nobody, so only what the disk itself proves
 * is done, and the rest is kept and said:
 * - A move whose pair survives whole in the readable part, whose temporary file names that very record
 *   (<record>.<8 hex>.tmp) and is still there, is made: the commit passed every check before its journal was written,
 *   and its temporary files were written whole before that. Temporary files of other saves waiting for the lock are
 *   never named in this journal, so they are left alone.
 * - A delete is never made from a damaged journal: the record is kept (store-check then reports it as one no folder
 *   reaches). Keeping a record too many loses nothing.
 * - Every other temporary file is left as it is, and counted in the log.
 * - The totals are counted again from the records on disk.
 * - The journal is set aside, never deleted, as .journal.damaged-<date>-<time>-<random> (two in one second never clash).
 * The moves are made before it is set aside, so a run cut off here is simply done again.
 *
 * @return array{aside: string, moved: int, kept: int, temps: int}
 */
function store_recover_journal(string $dataDir, string $raw): array
{
    $journal = $dataDir . '/.journal';
    $objects = $dataDir . '/objects';
    $moved = 0;
    $kept = 0;
    // A pair of two JSON strings, or null and a string: the moves as store_publish writes them.
    preg_match_all('/\[\s*(null|"(?:[^"\\\\]|\\\\.)*")\s*,\s*("(?:[^"\\\\]|\\\\.)*")\s*\]/', $raw, $pairs, PREG_SET_ORDER);
    foreach ($pairs as $pair) {
        $tmp = $pair[1] === 'null' ? null : json_decode($pair[1]);
        $path = json_decode($pair[2]);
        if (!is_string($path) || ($tmp !== null && !is_string($tmp))) {
            continue;
        }
        // Placed as a whole journal's moves are: only a record of the store's own shape, in this objects folder.
        $path = store_journal_place($objects, $path);
        $tmp = $tmp === null ? null : store_journal_place($objects, $tmp);
        if ($path === null || ($pair[1] !== 'null' && $tmp === null) || !store_valid_key(basename($path) === 'root' ? '/' : basename($path))) {
            continue;
        }
        if ($tmp === null) {
            if (is_file($path)) {
                $kept++;
            }
            continue;
        }
        if (store_journal_pair($tmp, $path) && is_file($tmp)) {
            if (!store_rename($tmp, $path)) {
                throw new RuntimeException('a record could not be moved into place');
            }
            $moved++;
        }
    }
    [$usage, $count] = store_tally($dataDir);
    if (!store_write_total($dataDir . '/.usage', $usage) || !store_write_total($dataDir . '/.count', $count)) {
        throw new RuntimeException('the store\'s totals could not be written (is the disk full?)');
    }
    $temps = 0;
    if (is_dir($objects)) {
        foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($objects, FilesystemIterator::SKIP_DOTS)) as $file) {
            $temps += $file->isFile() && str_ends_with($file->getFilename(), '.tmp') ? 1 : 0;
        }
    }
    $aside = $journal . '.damaged-' . date('Ymd-His') . '-' . bin2hex(random_bytes(4));
    if (!@rename($journal, $aside)) {
        throw new StoreUnreadable('the damaged store journal could not be set aside just now');
    }
    error_log('TOMLIN OS: the store journal of ' . basename($dataDir) . ' was damaged and was set aside as ' . basename($aside)
        . "; $moved move(s) it still named whole were finished"
        . ($kept ? "; $kept record(s) it was to delete were kept" : '')
        . ($temps ? "; $temps temporary file(s) could not be proved part of it and were left as they are" : '')
        . '; the totals were counted again from the files. A save cut off part-way may be only partly in place:'
        . ' the files it changed may hold their earlier version.');

    return ['aside' => basename($aside), 'moved' => $moved, 'kept' => $kept, 'temps' => $temps];
}

/**
 * Checks one person's store against itself: a cut-off commit still to finish, the totals against the records, temporary
 * files left by cut-off saves, damaged records, and (for files that are not encrypted, whose folders the server can
 * read) folder entries whose record is missing and records no folder reaches. Read-only unless $repair: then the commit
 * is finished (a damaged journal mended as store_recover_journal says), the totals are written again and temporary files
 * over an hour old are removed, except in the run that mended a damaged journal (they may be the rest of its save).
 * Records are never deleted. A total kept as -1 is none kept; -2 is one that is there but not a usable number.
 *
 * @return array{journal: bool, journal_damaged: bool, recovered: ?array, usage: array{0: int, 1: int}, count: array{0: int, 1: int}, temps: int, damaged: list<string>, missing: list<string>, unreached: list<string>, encrypted: bool}
 */
function store_check(string $dataDir, bool $repair = false): array
{
    // Seen before any lock is taken: taking the lock to repair finishes a cut-off commit at once, so looking for its
    // journal afterwards would never find one to report. A journal that cannot be read just now is not called damaged.
    $journal = is_file($dataDir . '/.journal');
    $raw = $journal ? @file_get_contents($dataDir . '/.journal') : false;
    $journalDamaged = $raw !== false && store_journal_read($raw) === null;
    $recovered = null;
    $run = static function () use ($dataDir, $repair, $journal, $journalDamaged, &$recovered): array {
        $report = ['journal' => $journal, 'journal_damaged' => $journalDamaged, 'recovered' => null, 'temps' => 0, 'damaged' => [], 'missing' => [], 'unreached' => [], 'encrypted' => false];
        if ($repair && is_file($dataDir . '/.journal')) {
            $recovered = store_apply_journal($dataDir) ?? $recovered;
        }
        $report['recovered'] = $recovered;
        $usage = 0;
        $count = 0;
        $keys = [];
        if (is_dir($dataDir . '/objects')) {
            foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($dataDir . '/objects', FilesystemIterator::SKIP_DOTS)) as $file) {
                if (!$file->isFile()) {
                    continue;
                }
                if (str_ends_with($file->getFilename(), '.tmp')) {
                    $report['temps']++;
                    if ($repair && $recovered === null && $file->getMTime() < time() - 3600) {
                        @unlink($file->getPathname());
                    }
                    continue;
                }
                $usage += store_charge($file->getSize());
                $count++;
                $key = $file->getFilename() === 'root' ? '/' : $file->getFilename();
                if (store_valid_key($key)) {
                    $keys[$key] = true;
                    if ($file->getSize() < STORE_VERSION_LEN) {
                        $report['damaged'][] = $key;
                    }
                }
            }
        }
        $report['usage'] = [store_total_kept($dataDir . '/.usage'), $usage];
        $report['count'] = [store_total_kept($dataDir . '/.count'), $count];
        if ($repair && ($report['usage'][0] !== $usage || $report['count'][0] !== $count)) {
            store_write_total($dataDir . '/.usage', $usage);
            store_write_total($dataDir . '/.count', $count);
        }
        // Folders the server can read: walk them from the top folder.
        $reached = [];
        $walk = ['/'];
        while ($walk && isset($keys['/'])) {
            $key = array_pop($walk);
            if (isset($reached[$key])) {
                continue;
            }
            $reached[$key] = true;
            $record = store_get($dataDir, $key);
            $data = $record[1] ?? '';
            if (store_is_sealed($data)) {
                $report['encrypted'] = true;
                break;
            }
            $folder = json_decode($data, true);
            // A big folder is kept in parts (src/fs/fs.ts): its head names the others, each a record of entries.
            foreach (is_array($folder) && is_array($folder['parts'] ?? null) ? $folder['parts'] : [] as $part) {
                $part = (string) $part;
                if (!isset($keys[$part])) {
                    $report['missing'][] = $part;
                } else {
                    $walk[] = $part;
                }
            }
            foreach (is_array($folder) && is_array($folder['entries'] ?? null) ? $folder['entries'] : [] as $e) {
                $id = (string) ($e['id'] ?? '');
                if (!isset($keys[$id])) {
                    $report['missing'][] = $id;
                } elseif (($e['kind'] ?? '') === 'folder') {
                    $walk[] = $id;
                } else {
                    $reached[$id] = true;
                    // A file's earlier versions (src/fs/fs.ts Version) are records its entry names too.
                    foreach (is_array($e['versions'] ?? null) ? $e['versions'] : [] as $v) {
                        $vid = is_array($v) ? (string) ($v['id'] ?? '') : '';
                        if ($vid === '') {
                            continue;
                        }
                        if (!isset($keys[$vid])) {
                            $report['missing'][] = $vid;
                        } else {
                            $reached[$vid] = true;
                        }
                    }
                }
            }
        }
        if (!$report['encrypted'] && isset($keys['/'])) {
            $report['unreached'] = array_values(array_diff(array_keys($keys), array_keys($reached)));
        }

        return $report;
    };

    return $repair ? store_locked($dataDir, $run, $recovered) : store_reading($dataDir, $run, false);
}

/**
 * Writes a total whole (a temporary file renamed into place), so a reader never sees half a number. False when the disk
 * refused it. A total held open by another program for a moment (a virus scanner, a backup) is StoreUnreadable: "try
 * again", not a fault.
 */
function store_write_total(string $path, int $value): bool
{
    try {
        file_write_atomic($path, (string) $value);
    } catch (RuntimeException) {
        if (store_total_held($path)) {
            throw new StoreUnreadable('the store\'s ' . basename($path) . ' is held by another program just now');
        }

        return false;
    }

    return true;
}

/** A total (.usage or .count) that is there but cannot be replaced just now: held open by another program on Windows. */
function store_total_held(string $path): bool
{
    return is_file($path) && !store_rename($path, $path);
}

// Windows refuses to replace a file another request is reading at that moment; on Linux this succeeds first time.
function store_rename(string $from, string $to): bool
{
    for ($try = 0; $try < 10; $try++) {
        if (@rename($from, $to)) {
            return true;
        }
        usleep(20000);
    }

    return false;
}

/** "8M" / "1G" / "512K" from php.ini, in bytes; 0 when unset or unlimited. */
function store_ini_bytes(string $value): int
{
    $n = (int) $value;
    return match (strtolower(substr(trim($value), -1))) { 'g' => $n << 30, 'm' => $n << 20, 'k' => $n << 10, default => $n };
}
