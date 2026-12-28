<?php
// The server's small JSON files (accounts, app list, model list, update notes, rate brakes): one way to read them and one
// way to write them. A file that is not there is "nothing yet"; one that is there but cannot be read just now is never
// read as empty (the caller would write it back holding only its own entry); a damaged one is either refused or set
// aside as <name>.damaged-<time>.json, never quietly written over. Every write is whole or not at all.
declare(strict_types=1);

/** A file that is there but could not be read for a moment. Never a sign that it is empty: answer "try again". */
class JsonFileUnreadable extends RuntimeException
{
}

/** A file that was read but does not hold a JSON object or list. */
final class JsonFileDamaged extends RuntimeException
{
}

/**
 * The JSON object or list in $path, or $default when the file is not there. Throws JsonFileUnreadable when it is there
 * but cannot be read just now, and JsonFileDamaged when it does not hold an object or list.
 */
function json_read_strict(string $path, mixed $default): mixed
{
    $raw = @file_get_contents($path);
    if ($raw === false) {
        clearstatcache(true, $path);
        if (file_exists($path)) {
            throw new JsonFileUnreadable('a data file cannot be read just now (' . basename($path) . ')');
        }

        return $default;
    }
    // A file saved by Notepad starts with a byte-order mark, which JSON does not allow: read past it.
    if (str_starts_with($raw, "\xEF\xBB\xBF")) {
        $raw = substr($raw, 3);
    }
    $value = json_decode($raw, true);
    if (!is_array($value)) {
        throw new JsonFileDamaged('a data file is damaged (' . basename($path) . ')');
    }

    return $value;
}

/**
 * For a file the server can do without, read before it is changed: a damaged one is set aside as
 * <name>.damaged-<time>.json and read as $default, so it is kept for the owner and not written over. One that cannot
 * be read just now still throws JsonFileUnreadable. $valid, when given, is a further shape check (false = damaged).
 */
function json_read_mendable(string $path, mixed $default, ?callable $valid = null): mixed
{
    try {
        $value = json_read_strict($path, $default);
        if ($valid === null || $value === $default || $valid($value)) {
            return $value;
        }
    } catch (JsonFileDamaged) {
    }
    json_set_aside($path);

    return $default;
}

/** Only for showing: anything that is not a readable object or list reads as $default. Never write the result back. */
function json_read_loose(string $path, mixed $default): mixed
{
    try {
        return json_read_strict($path, $default);
    } catch (RuntimeException) {
        return $default;
    }
}

/**
 * Moves a damaged file aside as <name>.damaged-<time and a random part>.json (logged), digits only, so the housekeeping
 * still keeps the newest few by the number. Two set aside in one second never take the same name (a rename would
 * replace the first copy). Returns the new path, or null if it stayed.
 */
function json_set_aside(string $path): ?string
{
    $stem = preg_replace('/\.json$/', '', $path);
    do {
        $aside = $stem . '.damaged-' . time() . sprintf('%06d', random_int(0, 999999)) . '.json';
    } while (file_exists($aside));
    if (!@rename($path, $aside)) {
        return null;
    }
    error_log('TOMLIN OS: a damaged ' . basename($path) . ' was set aside as ' . basename($aside));

    return $aside;
}

/**
 * Asks the disk to keep what was written to $fh before anything is renamed over it: without that, a power cut can keep
 * the rename but not the bytes, and leave an empty file where a good one was. fsync is PHP 8.1 and later; where it is
 * missing or refused, the write still counts (the bytes are flushed to the system, as before).
 *
 * @param resource $fh
 */
function file_sync($fh): void
{
    if (function_exists('fsync')) {
        @fsync($fh);
    }
}

/** Writes $bytes as the whole of a new or emptied file, flushed and synced to the disk (file_sync). False on any fault. */
function file_put_synced(string $path, string $bytes): bool
{
    $fh = @fopen($path, 'wb');
    if ($fh === false) {
        return false;
    }
    $ok = @flock($fh, LOCK_EX);
    for ($at = 0, $len = strlen($bytes); $ok && $at < $len; $at += $n) {
        $n = @fwrite($fh, $at === 0 ? $bytes : substr($bytes, $at));
        $ok = is_int($n) && $n > 0;
    }
    $ok = $ok && @fflush($fh);
    if ($ok) {
        file_sync($fh);
    }
    @flock($fh, LOCK_UN);

    return @fclose($fh) && $ok;
}

/**
 * Writes $bytes to $path whole or not at all: a temporary copy beside it, synced to the disk, renamed into place. Windows
 * refuses to replace a file another request is reading at that moment, so the rename is tried for up to 0.2 s. Throws
 * RuntimeException.
 */
function file_write_atomic(string $path, string $bytes): void
{
    $tmp = $path . '.' . bin2hex(random_bytes(4)) . '.tmp';
    if (!file_put_synced($tmp, $bytes)) {
        @unlink($tmp);
        throw new RuntimeException('the disk refused a write (is it full?)');
    }
    for ($try = 0; $try < 10; $try++) {
        if (@rename($tmp, $path)) {
            return;
        }
        usleep(20000);
    }
    @unlink($tmp);
    throw new RuntimeException('a data file could not be replaced (' . basename($path) . ')');
}

/** $value as JSON, written by file_write_atomic. Text that is not UTF-8 becomes U+FFFD instead of failing the write. */
function json_write_atomic(string $path, mixed $value, int $flags = JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT): void
{
    $text = json_encode($value, $flags | JSON_INVALID_UTF8_SUBSTITUTE);
    if ($text === false) {
        throw new RuntimeException('a data file could not be written (' . basename($path) . ')');
    }
    file_write_atomic($path, $text);
}
