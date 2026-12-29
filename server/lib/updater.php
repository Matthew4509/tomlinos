<?php
// System update: a newer TOMLIN OS from this project's GitHub repository, installed by the owner with one press.
// The repository holds releases/latest.json = {"release": base64 of a JSON payload, "sig": base64 Ed25519 signature of those
// payload bytes}. The payload: {version, date, notes, zip (https address), sha256, bytes}. Only a payload signed with
// the TOMLIN OS release key (its public half is lib/release-key.txt) is believed, so a changed copy anywhere cannot hand out
// a zip that installs. The zip is the same one cPanel unzips: public_html/... and tomlinos/...; people's things
// (tomlinos/config.php, data/, models/, apps/) are never written. Every file it replaces is copied to a backup first;
// Go back (or tools/rollback-update.php from the cPanel Terminal) puts the backup back.
//
// One install or Go back at a time (update/.lock). While one runs, update/operation.json says which, so one cut off
// part-way (a host's time limit, a restart) is undone by the next request instead of leaving two versions mixed; the other
// pages of the desktop wait meanwhile (api_guard). The site's files are replaced one by one in place: a cPanel host serves
// public_html directly, so there is no second folder to switch to in one step.
declare(strict_types=1);

require_once __DIR__ . '/download.php';
require_once __DIR__ . '/folders.php';
require_once __DIR__ . '/jsonfile.php';
require_once __DIR__ . '/seen.php';

const UPDATE_DEFAULT_SOURCE = 'https://raw.githubusercontent.com/Matthew4509/tomlinos/main/releases/latest.json';
const UPDATE_MAX_ZIP = 96 * 1024 * 1024;

/** The private folder (tomlinos/ on a live host, server/ here). */
function update_private_dir(): string
{
    return dirname(__DIR__);
}

/** The version running now: tomlinos/VERSION (written by tools/package.mjs), or package.json beside it here. */
function update_current_version(?string $priv = null): string
{
    $priv ??= update_private_dir();
    $file = $priv . '/VERSION';
    clearstatcache(true, $file);
    if (is_file($file)) {
        // A byte-order mark in front (an editor added it) is not part of the version: kept, it would rank above every
        // number, so every release, older ones too, would look newer.
        return trim(preg_replace('/^\xEF\xBB\xBF/', '', (string) file_get_contents($file)));
    }
    $pkg = json_decode((string) @file_get_contents(dirname($priv) . '/package.json'), true);

    return is_array($pkg) ? (string) ($pkg['version'] ?? '0') : '0';
}

/** What this host lacks for updating itself, in words for the owner (empty = nothing). */
function update_missing(string $webRoot): array
{
    $missing = [];
    foreach (['sodium' => 'sodium (checks the release signature)', 'zip' => 'zip (opens the update)', 'openssl' => 'openssl (secure downloads)'] as $ext => $why) {
        if (!extension_loaded($ext)) {
            $missing[] = "The PHP extension $why is off.";
        }
    }
    foreach ([$webRoot, update_private_dir()] as $dir) {
        if (!is_writable($dir)) {
            $missing[] = "PHP may not write to $dir.";
        }
    }

    return $missing;
}

/** Why the update address gave no note, from its answer's status: none there yet (404, 410), or failing just now. */
function update_feed_words(int $status): string
{
    return in_array($status, [404, 410], true)
        ? "The update address has no update note yet (it answered $status). Nothing was changed."
        : "The update address could not give its update note just now (it answered $status). Try again later. Nothing was changed.";
}

/** Fetches, checks and reads the signed release note. Throws RuntimeException with words for the owner. */
function update_fetch_release(array $config): array
{
    $source = (string) ($config['update_source'] ?? UPDATE_DEFAULT_SOURCE);
    $signed = outbound_get_json($source);
    if (isset($signed['_status'])) {
        throw new RuntimeException(update_feed_words((int) $signed['_status']));
    }

    return update_read_release($signed, trim((string) @file_get_contents(__DIR__ . '/release-key.txt')));
}

/**
 * Checks a signed release note against the release key ($keyB64: its public half, base64) and reads it.
 * A note dated before the newest one this server has already believed is refused: whoever sits between this server and
 * GitHub (or a stale cache) could keep answering with an old signed note, so the owner is told "Up to date" while a
 * newer release waits. The newest believed note is remembered in update/release-seen.json. A note dated more than a day
 * ahead of this server's clock is refused and never remembered (lib/seen.php, W23-P1-4).
 */
function update_read_release(array $signed, string $keyB64, ?string $priv = null): array
{
    $payload = base64_decode((string) ($signed['release'] ?? ''), true);
    $sig = base64_decode((string) ($signed['sig'] ?? ''), true);
    $key = base64_decode($keyB64, true);
    if (!extension_loaded('sodium')) {
        throw new RuntimeException('This server\'s PHP has no sodium extension, so the update\'s signature cannot be checked. Switch it on in the host\'s PHP settings, or update by unzipping in cPanel.');
    }
    if ($payload === false || $sig === false || $key === false || strlen($sig) !== SODIUM_CRYPTO_SIGN_BYTES || strlen($key) !== SODIUM_CRYPTO_SIGN_PUBLICKEYBYTES
        || !sodium_crypto_sign_verify_detached($sig, $payload, $key)) {
        throw new RuntimeException('The update note is not signed by TOMLIN OS, so it was ignored. Nothing was changed.');
    }
    $r = json_decode($payload, true);
    if (!is_array($r) || !preg_match('/^\d+\.\d+\.\d+$/', (string) ($r['version'] ?? '')) || !str_starts_with((string) ($r['zip'] ?? ''), 'https://')
        || !preg_match('/^[0-9a-f]{64}$/', (string) ($r['sha256'] ?? ''))) {
        throw new RuntimeException('The update note could not be read.');
    }

    $release = ['version' => (string) $r['version'], 'date' => (string) ($r['date'] ?? ''), 'notes' => (string) ($r['notes'] ?? ''),
        'zip' => (string) $r['zip'], 'sha256' => (string) $r['sha256'], 'bytes' => (int) ($r['bytes'] ?? 0)];
    $dated = static fn (string $d): bool => (bool) preg_match('/^\d{4}-\d{2}-\d{2}/', $d);
    // A note dated with the day only ("2026-12-28") is compared by the day: as text it would sort before every time on
    // that same day, so a newer note would be refused as older.
    $order = static fn (string $a, string $b): int => strlen($a) === 10 || strlen($b) === 10 ? strcmp(substr($a, 0, 10), substr($b, 0, 10)) : strcmp($a, $b);
    if ($dated($release['date']) && seen_date_too_far_ahead($release['date'])) {
        throw new RuntimeException(sprintf('The update note offered (%s) is dated %s, more than a day ahead of this server\'s clock (%s), so it was ignored. If this server\'s date is wrong, the host can set it right. Nothing was changed.',
            $release['version'], substr($release['date'], 0, 10), gmdate('Y-m-d')));
    }
    $seen = update_release_seen($priv);
    if ($dated($release['date'])) {
        $cmp = $seen === null ? 1 : $order($release['date'], $seen['date']);
        // The same day, one of them dated by the day only: the time cannot tell them apart, so the version does. A
        // lower version that day is an older note replayed; a higher one is newer.
        $sameDay = $seen !== null && $cmp === 0 && (strlen($release['date']) === 10 || strlen($seen['date']) === 10);
        if ($sameDay) {
            $cmp = version_compare($release['version'], $seen['version']);
        }
        if ($seen !== null && $cmp < 0) {
            throw new RuntimeException(sprintf('The update note offered (%s, dated %s) is older than one this server has already seen (%s, dated %s), so it was ignored: it may be a replayed copy. Nothing was changed.',
                $release['version'], substr($release['date'], 0, 10), $seen['version'], substr($seen['date'], 0, 10)));
        }
        // Remembered: a newer note; the same note with its full time in place of the day alone. A full time is never
        // replaced by the day alone of that same day, which would lose the time.
        $keep = $seen === null
            || ($cmp > 0 && !($sameDay && strlen($release['date']) === 10 && strlen($seen['date']) > 10))
            || ($cmp === 0 && $sameDay && strlen($release['date']) > 10);
        if ($keep) {
            // Not remembered, an older replayed note would be believed next time: refused instead.
            if (!update_write_file(update_dir($priv) . '/release-seen.json', (string) json_encode(['version' => $release['version'], 'date' => $release['date']]))) {
                throw new RuntimeException('The update folder could not be written (is the disk full?). Nothing was changed.');
            }
        }
    }

    return $release;
}

/**
 * Refuses (409) when the release on offer now is not the one the owner was shown and agreed to install: a newer one
 * published in between is shown first, not installed unseen.
 */
function update_check_offered(array $release, string $wanted): void
{
    if ($wanted !== $release['version']) {
        throw new RuntimeException('A different release (' . $release['version'] . ') is on offer now than the one shown. Check for updates again to see it. Nothing was changed.', 409);
    }
}

/**
 * The newest release note this server has believed (version and date), or null before the first. One dated more than a
 * day ahead of this server's clock (remembered before that was refused) is not believed: it would block every real note
 * until that date. A damaged one is kept as release-seen.damaged-<time>.json for the owner (W23-P2-8).
 */
function update_release_seen(?string $priv = null): ?array
{
    // One that cannot be read just now throws: read as "none seen", an older replayed note would be believed.
    try {
        $s = json_read_strict(update_dir($priv) . '/release-seen.json', null);
    } catch (JsonFileUnreadable) {
        throw new RuntimeException('The update folder could not be read just now. Try again in a moment. Nothing was changed.');
    } catch (JsonFileDamaged) {
        json_set_aside(update_dir($priv) . '/release-seen.json');
        $s = null;
    }
    if (!is_array($s) || !preg_match('/^\d{4}-\d{2}-\d{2}/', (string) ($s['date'] ?? '')) || seen_date_too_far_ahead((string) $s['date'])) {
        return null;
    }

    return ['version' => (string) ($s['version'] ?? ''), 'date' => (string) $s['date']];
}

function update_newer(string $a, string $b): bool
{
    return version_compare($a, $b, '>');
}

/** True for a version this updater can compare: three whole numbers, as 0.3.1. */
function update_version_known(string $v): bool
{
    return (bool) preg_match('/^\d+\.\d+\.\d+$/', $v);
}

/**
 * Plain words for the person running updates when the VERSION file does not hold a version (empty, a word, two lines: hand-edited or cut short),
 * or null when it does (W23-P1-6). Compared as it is, any release could look newer or older wrongly; it is said so
 * instead, and the newest signed release may still be installed, which writes a good VERSION.
 */
function update_version_words(string $v): ?string
{
    if (update_version_known($v)) {
        return null;
    }
    $shown = preg_replace('/[^\x20-\x7E]+/', ' ', $v);
    $held = trim($shown) === '' ? 'is empty' : 'holds "' . (strlen($shown) > 40 ? substr($shown, 0, 40) . '...' : $shown) . '"';

    return "The version running here could not be read (its VERSION file $held; a version looks like 0.3.1).";
}

/** Whether a signed release may be installed over what runs now: a higher version, or any when that is unknown. */
function update_can_install(string $current, string $version): bool
{
    return !update_version_known($current) || update_newer($version, $current);
}

/** A path inside the zip that may be written, mapped to its place on disk; null = left alone. */
function update_target(string $name, string $webRoot, ?string $priv = null): ?string
{
    if ($name === '' || str_contains($name, '..') || str_contains($name, '\\') || str_contains($name, "\0") || str_ends_with($name, '/')) {
        return null;
    }
    // Only one spelling of each path: "tomlinos//config.php", "tomlinos/./data/x" or a ":" (a Windows drive or stream)
    // would otherwise reach the very files the list below keeps out of every update.
    if (str_contains($name, '//') || str_contains($name, ':') || preg_match('#(^|/)\.(/|$)#', $name)) {
        return null;
    }
    if (str_starts_with($name, 'public_html/')) {
        return $webRoot . '/' . substr($name, strlen('public_html/'));
    }
    if (str_starts_with($name, 'tomlinos/')) {
        $rest = substr($name, strlen('tomlinos/'));
        // Compared without case: on a disk that ignores it (Windows, macOS), Data/ is data/.
        if (strtolower($rest) === 'config.php' || preg_match('#^(data|models|apps|update)/#i', $rest)) {
            return null;
        }

        return ($priv ?? update_private_dir()) . '/' . $rest;
    }

    return null;
}

/** Where updates are downloaded and backups kept (tomlinos/update/, outside the web root). */
function update_dir(?string $priv = null): string
{
    $dir = ($priv ?? update_private_dir()) . '/update';
    if (!is_dir($dir)) {
        @mkdir($dir, 0700, true);
        @file_put_contents($dir . '/.htaccess', "Require all denied\n");
    }

    return $dir;
}

// What an install may unpack: far above a real release (about 3,000 files and 30 MB unpacked), far below what would run a
// shared host out of disk. Each file is copied to disk in pieces, never held whole in memory.
const UPDATE_MAX_FILES = 20000;
const UPDATE_MAX_UNPACKED = 384 * 1024 * 1024;

/**
 * Runs $fn(update folder) holding the update lock, so an install and a Go back (or two of either) never run at once; a
 * second one is refused at once rather than queued. First, one cut off part-way (a host's time limit, a restart) is
 * finished: its backup is put back, so the site is one whole version again.
 */
function update_locked(callable $fn, ?string $priv = null): mixed
{
    $dir = update_dir($priv);
    $lock = @fopen($dir . '/.lock', 'c');
    if ($lock === false) {
        throw new RuntimeException("PHP may not write to $dir, so nothing was changed.");
    }
    if (!flock($lock, LOCK_EX | LOCK_NB)) {
        fclose($lock);
        throw new RuntimeException('An update or a Go back is running now. Wait a minute, then look again.');
    }
    try {
        return $fn($dir);
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

/** The install or Go back under way, or cut off: update/operation.json, or null when there is none. */
function update_operation(string $dir): ?array
{
    // One that cannot be read just now throws: read as "none", a half-installed site would be called up to date.
    try {
        $op = json_read_strict($dir . '/operation.json', null);
    } catch (JsonFileUnreadable) {
        throw new RuntimeException('The update folder could not be read just now. Try again in a moment. Nothing was changed.');
    } catch (JsonFileDamaged) {
        $op = null;
    }

    return is_array($op) && in_array($op['op'] ?? '', ['install', 'rollback', 'finish'], true) ? $op : null;
}

/** Writes a small file whole or not at all (a temporary copy renamed into place), and says whether it worked. */
function update_write_file(string $path, string $bytes): bool
{
    try {
        file_write_atomic($path, $bytes);
    } catch (RuntimeException) {
        return false;
    }

    return true;
}

function update_set_operation(string $dir, array $op): void
{
    if (!update_write_file($dir . '/operation.json', (string) json_encode($op + ['started' => time()]))) {
        throw new RuntimeException('The update folder could not be written (is the disk full?). Nothing was changed.');
    }
}

/** Copies one file into place: a temporary copy beside it, renamed over it, then checked. */
function update_place(string $from, string $to): bool
{
    if (!is_dir(dirname($to)) && !@mkdir(dirname($to), 0755, true) && !is_dir(dirname($to))) {
        return false;
    }
    $tmp = $to . '.new';
    if (!@copy($from, $tmp) || !@rename($tmp, $to)) {
        @unlink($tmp);

        return false;
    }
    clearstatcache(true, $to);

    return @filesize($to) === @filesize($from) && hash_file('sha256', $to) === hash_file('sha256', $from);
}

/**
 * Puts a backup back, checking every file and then the version. Throws RuntimeException naming what failed, and the backup
 * is left as it is, so Go back (or tools/rollback-update.php) can be tried again. Returns the version put back.
 */
function update_restore(string $backup, ?string $priv = null, ?string $webRoot = null): string
{
    [$manifest, $paths] = update_restore_plan($backup, $priv, $webRoot);
    $failed = [];
    foreach ($manifest['files'] as $i => $f) {
        $path = $paths[$i] ?? '';
        if ($path === '') {
            continue;
        }
        // A copy cut off between written and renamed (update_place) is removed: in public_html it would be served as it is.
        if (is_file($path . '.new')) {
            @unlink($path . '.new');
        }
        if (($f['saved'] ?? null) === null) {
            // A file the update added: removed again (only a file: a folder standing there was never the update's).
            @unlink($path);
            clearstatcache(true, $path);
            if (is_file($path)) {
                $failed[] = $path;
            }
        } elseif (!update_place($backup . '/' . $f['saved'], $path)) {
            $failed[] = $path;
        }
    }
    $version = (string) ($manifest['version'] ?? '');
    if (!$failed && update_current_version($priv) !== $version) {
        $failed[] = ($priv ?? update_private_dir()) . '/VERSION';
    }
    if ($failed) {
        throw new RuntimeException(sprintf('%d %s could not be put back (the first: %s). The kept copy of %s is still there: check that PHP may write to that folder, then press Go back again, or run php tomlinos/tools/rollback-update.php from the cPanel Terminal.',
            count($failed), count($failed) === 1 ? 'file' : 'files', $failed[0], $version));
    }

    return $version;
}

/**
 * A backup's list of files and where each goes back to now (update_restore_paths). Reads and writes nothing else, so Go
 * back can be refused with it before anything is written. Throws RuntimeException when the backup cannot be used.
 *
 * @return array{0: array, 1: array<int, string>}
 */
function update_restore_plan(string $backup, ?string $priv, ?string $webRoot): array
{
    $manifest = json_read_loose($backup . '/manifest.json', null);
    if (!is_array($manifest) || !is_array($manifest['files'] ?? null)) {
        throw new RuntimeException('The kept copy of the earlier version is damaged (its list of files cannot be read), so it was not used. Put the earlier version back by unzipping it in cPanel.');
    }

    return [$manifest, update_restore_paths($manifest, $priv ?? update_private_dir(), $webRoot)];
}

/** The same place on disk, however the slashes (and, on Windows, the letter case) are written. */
function update_same_path(string $a, string $b): bool
{
    $norm = static fn (string $p): string => rtrim(str_replace('\\', '/', $p), '/');
    [$a, $b] = [$norm($a), $norm($b)];

    return PHP_OS_FAMILY === 'Windows' ? strcasecmp($a, $b) === 0 : $a === $b;
}

/**
 * Where each file of a backup goes back to now. A backup keeps each file's place under the web root (public_html/...) or
 * the private folder (tomlinos/...), so a site moved to another folder or host since puts its files back where it is
 * now. The web root is the one given, or, when none is given (the cPanel tool) and the private folder has not moved, the
 * one recorded. A backup made before places were kept (only full paths) is refused when its VERSION file is not the
 * one here (the site has moved), and otherwise used as before. Throws RuntimeException, before anything is written,
 * when the places cannot be told.
 *
 * @return array<int, string> the path for each entry of $manifest['files'] ("" for an entry with none)
 */
function update_restore_paths(array $manifest, string $priv, ?string $webRoot): array
{
    $moved = 'This site was moved to another folder since the kept copy of %s was made, so Go back was not used: it would have written to the old places. Put the earlier version back by unzipping it in cPanel.';
    $version = (string) ($manifest['version'] ?? '');
    $paths = [];
    if (!isset($manifest['priv'], $manifest['web'])) {
        // An older backup: full paths only. Every install keeps the private folder's VERSION file: one kept from another
        // folder than this one means the site has moved.
        foreach ($manifest['files'] as $i => $f) {
            $paths[$i] = (string) ($f['path'] ?? '');
            if (basename(str_replace('\\', '/', $paths[$i])) === 'VERSION' && !update_same_path($paths[$i], $priv . '/VERSION')) {
                throw new RuntimeException(sprintf($moved, $version));
            }
        }

        return $paths;
    }
    $sameHome = update_same_path((string) $manifest['priv'], $priv);
    $web = $webRoot ?? ($sameHome ? (string) $manifest['web'] : null);
    foreach ($manifest['files'] as $i => $f) {
        $rel = (string) ($f['rel'] ?? '');
        if ($rel === '') {
            // No place kept for this file: its full path, only where neither folder has moved.
            $path = (string) ($f['path'] ?? '');
            if ($path !== '' && (!$sameHome || ($webRoot !== null && !update_same_path((string) $manifest['web'], $webRoot)))) {
                throw new RuntimeException(sprintf($moved, $version));
            }
            $paths[$i] = $path;
            continue;
        }
        if ($web === null && str_starts_with($rel, 'public_html/')) {
            throw new RuntimeException(sprintf($moved, $version));
        }
        $path = update_target($rel, $web ?? '', $priv);
        if ($path === null) {
            throw new RuntimeException('The kept copy of the earlier version is damaged (its list of files names a place it may not write), so it was not used. Put the earlier version back by unzipping it in cPanel.');
        }
        $paths[$i] = $path;
    }

    return $paths;
}

/**
 * Refuses a backup's web root, taken from the backup itself (the cPanel tool gives none), that no longer holds this site:
 * the folder is gone, or none of the files the update put there is (a site whose web folder was moved, the private
 * folder not). Written to, it would change a folder the site is no longer served from, leaving the live one on the newer
 * version while VERSION says the older. One file missing (deleted by hand) is not refused: Go back puts it back. The
 * files the update took away are not counted. $web null: an older backup, whose web root is known only by its files'
 * full paths. Checked as a Go back starts (update_rollback), not when one cut off part-way is finished: that one may
 * already have taken some files away, and was checked when it started; a cut-off install writes where it wrote before.
 */
function update_check_web_root(array $manifest, array $paths, string $priv, ?string $web): void
{
    $put = [];
    foreach ($manifest['files'] as $i => $f) {
        $path = $paths[$i] ?? '';
        // Saved as "r..": a file the update took away (update_apply_zip). Under the private folder: not the web root's.
        if ($path !== '' && !str_starts_with((string) ($f['saved'] ?? ''), 'r') && update_rel_path($path, "\0", $priv) === null) {
            $put[] = $path;
        }
    }
    if (!$put) {
        return;
    }
    if ($web !== null && !is_dir($web)) {
        $missing = "the folder $web is not there";
    } else {
        foreach ($put as $path) {
            clearstatcache(true, $path);
            if (is_file($path)) {
                return;
            }
        }
        $missing = sprintf('none of the %d %s the update put there is (%s should be)', count($put), count($put) === 1 ? 'file' : 'files', $put[0]);
    }
    throw new RuntimeException(sprintf('The web folder recorded with the kept copy of %s no longer holds this site: %s. Go back was not used and nothing was written, since it would have changed a folder the site is not in now. Press Go back on the desktop instead (it uses the web folder the site is in now), or put the earlier version back by unzipping it in cPanel.',
        (string) ($manifest['version'] ?? ''), $missing));
}

/** A file's place as a backup keeps it: public_html/... under the web root, tomlinos/... under the private folder. */
function update_rel_path(string $path, string $webRoot, string $priv): ?string
{
    foreach (['tomlinos/' => $priv, 'public_html/' => $webRoot] as $name => $root) {
        $root = rtrim(str_replace('\\', '/', $root), '/') . '/';
        $p = str_replace('\\', '/', $path);
        if (strlen($p) > strlen($root) && (PHP_OS_FAMILY === 'Windows' ? strncasecmp($p, $root, strlen($root)) === 0 : str_starts_with($p, $root))) {
            return $name . substr($p, strlen($root));
        }
    }

    return null;
}

/**
 * Finishes an install or Go back that was cut off part-way. An install that had not finished is undone from its own
 * backup; one that had finished only has its backup moved into place. Returns the version put back, or null when there
 * was nothing to put back.
 */
function update_recover(string $dir, ?string $priv = null, ?string $webRoot = null): ?string
{
    $op = update_operation($dir);
    if ($op === null) {
        folder_remove($dir . '/backup.next');

        return null;
    }
    $put = null;
    if ($op['op'] === 'install') {
        $put = update_restore($dir . '/backup.next', $priv, $webRoot);
        folder_remove($dir . '/backup.next');
    } elseif ($op['op'] === 'rollback') {
        $put = update_restore($dir . '/backup', $priv, $webRoot);
        folder_remove($dir . '/backup');
    } elseif (is_dir($dir . '/backup.next')) {
        folder_remove($dir . '/backup');
        if (!@rename($dir . '/backup.next', $dir . '/backup')) {
            throw new RuntimeException('The kept copy of the earlier version could not be moved into place. Check that PHP may write to ' . $dir . '.');
        }
    }
    @unlink($dir . '/operation.json');
    // What a cut-off run left in the update folder: its unpacked files and its download.
    foreach (glob($dir . '/stage-*', GLOB_ONLYDIR) ?: [] as $stage) {
        folder_remove($stage);
    }
    foreach (glob($dir . '/download-*.zip') ?: [] as $zip) {
        @unlink($zip);
    }
    update_reset_cache();

    return $put;
}

function update_reset_cache(): void
{
    if (function_exists('opcache_reset')) {
        @opcache_reset();
    }
}

/**
 * Downloads, checks and installs the release. Returns the version now running. Throws RuntimeException. $commit, when
 * given, runs once the download matches its signed fingerprint, just before anything is installed (the owner's two-step
 * code is used up there); when it throws, nothing is changed.
 */
function update_install(array $release, string $webRoot, ?callable $commit = null): string
{
    if ($missing = update_missing($webRoot)) {
        throw new RuntimeException(implode(' ', $missing) . ' Update by unzipping in cPanel instead.');
    }

    return update_locked(static function (string $dir) use ($release, $webRoot, $commit): string {
        if (($back = update_recover($dir, null, $webRoot)) !== null) {
            throw new RuntimeException("An earlier update was cut off part-way, so $back was put back first. Press Install again.");
        }
        $zipPath = $dir . '/download-' . bin2hex(random_bytes(4)) . '.zip';
        // A GitHub release file answers with a redirect to GitHub's file host: followed (on https only), and the signed
        // fingerprint below decides what is kept, wherever the bytes came from.
        $in = download_open((string) $release['zip']);
        if ($in === false) {
            throw new RuntimeException('The update could not be downloaded. Try again in a minute.');
        }
        try {
            $out = @fopen($zipPath, 'wb');
            $n = $out === false ? false : stream_copy_to_stream($in, $out, UPDATE_MAX_ZIP + 1);
            fclose($in);
            if ($out !== false) {
                fclose($out);
            }
            if ($n === false || $n > UPDATE_MAX_ZIP || !hash_equals($release['sha256'], (string) @hash_file('sha256', $zipPath))) {
                throw new RuntimeException('The downloaded update did not match its signed fingerprint, so it was thrown away. Nothing was changed.');
            }
            if ($commit !== null) {
                $commit();
            }

            return update_apply_zip($zipPath, $webRoot, $dir);
        } finally {
            @unlink($zipPath);
        }
    });
}

/**
 * Installs a checked release zip (run under update_locked). Every file is unpacked to a staging folder first, the files it
 * replaces are copied to a new backup (the last one is kept until this install is done), each replacement is checked,
 * and then the version. Any failure puts the backup back. Returns the version now running.
 */
function update_apply_zip(string $zipPath, string $webRoot, string $dir, ?string $priv = null): string
{
    $priv ??= update_private_dir();
    $zip = new ZipArchive();
    if ($zip->open($zipPath) !== true) {
        throw new RuntimeException('The update could not be opened. Nothing was changed.');
    }
    $stage = $dir . '/stage-' . bin2hex(random_bytes(4));
    try {
        // What it holds, from the zip's own list, before anything is unpacked.
        $plan = [];
        $total = 0;
        for ($i = 0; $i < $zip->numFiles; $i++) {
            $stat = $zip->statIndex($i);
            $target = $stat === false ? null : update_target((string) $stat['name'], $webRoot, $priv);
            if ($target === null) {
                continue;
            }
            $total += (int) $stat['size'];
            $plan[] = ['index' => $i, 'target' => $target, 'size' => (int) $stat['size']];
            if (count($plan) > UPDATE_MAX_FILES || $total > UPDATE_MAX_UNPACKED) {
                throw new RuntimeException('The update holds far more than a TOMLIN OS release does, so it was not unpacked. Nothing was changed.');
            }
        }
        if (!in_array($priv . '/VERSION', array_column($plan, 'target'), true)) {
            throw new RuntimeException('The update is missing its version file. Nothing was changed.');
        }
        // Files the new release no longer ships, in the folders that are the release's own (the API doors, the PHP code,
        // its libraries and tools): removed at the end, or an old API door would stay live after the update. Each goes
        // into the backup first, so Go back puts it back. People's folders (data, models, apps, config.php) are never these.
        $stale = update_stale_files($plan, $webRoot, $priv);
        $replacing = 0;
        foreach ($plan as $p) {
            $replacing += is_file($p['target']) ? (int) @filesize($p['target']) : 0;
        }
        foreach ($stale as $file) {
            $replacing += (int) @filesize($file);
        }
        $free = @disk_free_space($dir);
        if ($free !== false && $free < $total + $replacing + 16 * 1024 * 1024) {
            throw new RuntimeException(sprintf('The server has %.0f MB free, and this update needs about %.0f MB while it installs. Free some space, then try again. Nothing was changed.', $free / 1048576, ($total + $replacing) / 1048576 + 16));
        }

        // Unpacked to the staging folder, in pieces, each checked against the size the zip states.
        if (!@mkdir($stage, 0700, true)) {
            throw new RuntimeException("PHP may not write to $dir. Nothing was changed.");
        }
        foreach ($plan as $k => $p) {
            $in = method_exists($zip, 'getStreamIndex') ? $zip->getStreamIndex($p['index']) : $zip->getStream((string) $zip->getNameIndex($p['index']));
            $out = @fopen("$stage/f$k", 'wb');
            $n = ($in === false || $out === false) ? false : stream_copy_to_stream($in, $out, $p['size'] + 1);
            if (is_resource($in)) {
                fclose($in);
            }
            if ($out !== false) {
                fclose($out);
            }
            if ($n !== $p['size']) {
                throw new RuntimeException('Part of the update could not be read. Nothing was changed.');
            }
        }
        $zip->close();
        $zip = null;
        $next = trim((string) file_get_contents($stage . '/f' . array_search($priv . '/VERSION', array_column($plan, 'target'), true)));
        // The host keeps settings of its own in two of the web root's files (cPanel writes the chosen PHP version into
        // public_html/.htaccess, and PHP settings into .user.ini): carried over into the new copies, or the site could
        // fall back to the host's default PHP after an update.
        foreach ($plan as $k => $p) {
            $kept = update_host_settings($p['target'], $webRoot, (string) @file_get_contents("$stage/f$k"));
            if ($kept !== null && !update_write_file("$stage/f$k", $kept)) {
                throw new RuntimeException("PHP may not write to $dir. Nothing was changed.");
            }
        }

        // The new backup, beside the last one (kept until this install has finished).
        $backup = $dir . '/backup.next';
        folder_remove($backup);
        if (!@mkdir($backup, 0700, true)) {
            throw new RuntimeException("PHP may not write to $dir. Nothing was changed.");
        }
        // Each file is kept with its place under the web root or the private folder (rel) as well as its full path, so a
        // site moved since still goes back to where it is now (update_restore_paths). The full path is for older versions.
        $manifest = ['version' => update_current_version($priv), 'to' => $next, 'web' => $webRoot, 'priv' => $priv, 'files' => []];
        foreach ($plan as $k => $p) {
            $saved = is_file($p['target']) ? "f$k" : null;
            if ($saved !== null && !update_place($p['target'], "$backup/$saved")) {
                folder_remove($backup);
                throw new RuntimeException('A backup copy could not be made (is the disk full?). Nothing was changed.');
            }
            $manifest['files'][] = ['path' => $p['target'], 'rel' => update_rel_path($p['target'], $webRoot, $priv), 'saved' => $saved];
        }
        foreach ($stale as $k => $file) {
            if (!update_place($file, "$backup/r$k")) {
                folder_remove($backup);
                throw new RuntimeException('A backup copy could not be made (is the disk full?). Nothing was changed.');
            }
            $manifest['files'][] = ['path' => $file, 'rel' => update_rel_path($file, $webRoot, $priv), 'saved' => "r$k"];
        }
        if (!update_write_file($backup . '/manifest.json', (string) json_encode($manifest, JSON_UNESCAPED_SLASHES))) {
            folder_remove($backup);
            throw new RuntimeException('The backup\'s list of files could not be written (is the disk full?). Nothing was changed.');
        }

        // From here a cut-off install is undone by the next update request, Go back, or tools/rollback-update.php.
        update_set_operation($dir, ['op' => 'install', 'from' => $manifest['version'], 'to' => $next]);
        $failed = null;
        foreach ($plan as $k => $p) {
            if (!update_place("$stage/f$k", $p['target'])) {
                $failed = $p['target'];
                break;
            }
        }
        foreach ($failed === null ? $stale : [] as $file) {
            @unlink($file);
            clearstatcache(true, $file);
            if (is_file($file)) {
                $failed = $file;
                break;
            }
        }
        if ($failed === null && update_current_version($priv) !== $next) {
            $failed = $priv . '/VERSION';
        }
        if ($failed !== null) {
            $back = update_recover($dir, $priv, $webRoot);
            throw new RuntimeException("A file could not be written ($failed), so $back was put back. Nothing else was changed.");
        }

        // Done: the new backup replaces the last one.
        update_set_operation($dir, ['op' => 'finish']);
        update_recover($dir, $priv, $webRoot);

        return update_current_version($priv);
    } finally {
        if ($zip instanceof ZipArchive) {
            $zip->close();
        }
        folder_remove($stage);
        update_reset_cache();
    }
}

/** The folders a release owns outright: every file in them comes from the release, so one it no longer ships is stale. */
const UPDATE_OWNED = ['public_html/api', 'tomlinos/api', 'tomlinos/lib', 'tomlinos/tools', 'tomlinos/vendor'];

/** Files now on disk in the release's own folders that the release being installed ($plan) does not carry. */
function update_stale_files(array $plan, string $webRoot, string $priv): array
{
    $targets = array_fill_keys(array_column($plan, 'target'), true);
    $stale = [];
    foreach (UPDATE_OWNED as $owned) {
        $folder = dirname((string) update_target("$owned/x", $webRoot, $priv));
        foreach (update_files_under($folder) as $file) {
            // A copy left between written and renamed (update_place) is tidied by a recovery, not an install; a file whose
            // name starts with a dot is a setting (.htaccess), never the release's code.
            if (!isset($targets[$file]) && !str_ends_with($file, '.new') && !str_starts_with(basename($file), '.')) {
                $stale[] = $file;
            }
        }
    }

    return $stale;
}

/** Every file under $dir, at any depth (folders whose name starts with a dot left out). */
function update_files_under(string $dir): array
{
    $out = [];
    if (!is_dir($dir)) {
        return $out;
    }
    foreach (scandir($dir) ?: [] as $n) {
        if ($n === '.' || $n === '..') {
            continue;
        }
        $p = $dir . '/' . $n;
        if (is_dir($p)) {
            if (!str_starts_with($n, '.')) {
                array_push($out, ...update_files_under($p));
            }
        } else {
            $out[] = $p;
        }
    }

    return $out;
}

/**
 * For public_html/.htaccess and .user.ini: the new file's text with the host's own lines from the copy now on disk
 * carried over; null for any other file, or when there is nothing to carry.
 */
function update_host_settings(string $target, string $webRoot, string $new): ?string
{
    $name = basename($target);
    if (!in_array($name, ['.htaccess', '.user.ini'], true) || $target !== $webRoot . '/' . $name || !is_file($target)) {
        return null;
    }
    $old = (string) @file_get_contents($target);
    if ($name === '.htaccess') {
        // cPanel's own blocks: "# php -- BEGIN cPanel-generated handler, do not edit" ... "# php -- END cPanel-generated
        // handler, do not edit" (the PHP version), and its "php ini directives" block of the same shape.
        preg_match_all('/^#[^\n]*BEGIN cPanel-generated[^\n]*\n.*?^#[^\n]*END cPanel-generated[^\n]*\n?/ms', $old, $m);
        $blocks = array_filter(array_map('trim', $m[0]), static fn (string $b): bool => !str_contains($new, $b));
        if (!$blocks) {
            return null;
        }

        return rtrim($new, "\n") . "\n\n" . implode("\n", $blocks) . "\n";
    }
    // .user.ini: every setting the host (or the owner) put there that the new file does not set itself.
    $setting = static fn (string $line): ?string => preg_match('/^\s*([A-Za-z0-9_.]+)\s*=/', $line, $k) ? strtolower($k[1]) : null;
    $set = [];
    foreach (preg_split('/\R/', $new) ?: [] as $line) {
        if (($k = $setting($line)) !== null) {
            $set[$k] = true;
        }
    }
    $kept = [];
    foreach (preg_split('/\R/', $old) ?: [] as $line) {
        if (($k = $setting($line)) !== null && !isset($set[$k])) {
            $kept[] = trim($line);
            $set[$k] = true;
        }
    }
    if (!$kept) {
        return null;
    }

    return rtrim($new, "\n") . "\n\n; Kept from this server's own settings (cPanel's MultiPHP INI Editor writes here):\n" . implode("\n", $kept) . "\n";
}

/**
 * Puts the last backup back (or finishes an install or Go back that was cut off). Returns the version restored, or null
 * when there is no backup. Throws RuntimeException when a file could not be put back; the backup is then kept.
 */
function update_rollback(?string $priv = null, ?callable $commit = null, ?string $webRoot = null): ?string
{
    return update_locked(static function (string $dir) use ($priv, $commit, $webRoot): ?string {
        $op = update_operation($dir);
        if ($op !== null && $op['op'] !== 'finish') {
            if ($commit !== null) {
                $commit();
            }

            return update_recover($dir, $priv, $webRoot);
        }
        update_recover($dir, $priv, $webRoot);
        if (!is_file($dir . '/backup/manifest.json')) {
            return null;
        }
        // A backup that cannot go back to the places it would be put (the site or its web folder moved, a damaged list) is
        // refused here, before operation.json is written: left behind, every later request would try that Go back again.
        // With no web root given (the cPanel tool), the one kept in the backup must still hold this site.
        [$manifest, $paths] = update_restore_plan($dir . '/backup', $priv, $webRoot);
        if ($webRoot === null) {
            update_check_web_root($manifest, $paths, $priv ?? update_private_dir(), isset($manifest['priv'], $manifest['web']) ? (string) $manifest['web'] : null);
        }
        // $commit (the owner's two-step code used up) only once there is a version to go back to.
        if ($commit !== null) {
            $commit();
        }
        update_set_operation($dir, ['op' => 'rollback']);

        return update_recover($dir, $priv, $webRoot);
    }, $priv);
}

/** The version Go back would put back, or null when none is kept. */
function update_backup_version(?string $priv = null): ?string
{
    $dir = ($priv ?? update_private_dir()) . '/update';
    $op = update_operation($dir);
    $from = $op !== null && $op['op'] === 'install' ? 'backup.next' : 'backup';
    $m = json_read_loose("$dir/$from/manifest.json", null);

    return is_array($m) ? (string) ($m['version'] ?? '') : null;
}
