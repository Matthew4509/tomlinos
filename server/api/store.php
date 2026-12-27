<?php
// The desktop's file store API. Two operations, for the signed-in person's own files only:
//   GET  store.php?key=<key>   one record: its blob as the body, its version in X-Store-Version; 404 if absent
//        (with If-None-Match: <version>, the version the page holds: 304 and no body when the record still has it)
//        (&absent=empty: a record that is not there is a 200 with X-Store-Absent: 1 and no body instead, so the page's
//        console does not print a 404 for an ordinary "not there yet", such as the top folder at a new account's start)
//   POST store.php?op=commit   a batch of puts and deletes, applied all-or-nothing (see lib/store.php)
//   GET  store.php?op=keys     every key (for rewriting each record when encryption is turned on or off)
//   GET  store.php?op=charge   what one record counts against the storage limit: {min, stamp} (see store_charge)
// Nobody signed in: 401. Screen locked: 423 (the lock is held by the server, so reloading the page does not open it).
declare(strict_types=1);

require __DIR__ . '/../lib/http.php';
require __DIR__ . '/../lib/auth.php';
require __DIR__ . '/../lib/store.php';

api_headers();
api_guard();

$config = api_config();
$root = rtrim((string) $config['data_dir'], '/\\');
[, , $user] = require_full($root);
$dataDir = auth_user_store($root, $user['id']);
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

try {
    if ($method === 'GET' && ($_GET['op'] ?? '') === 'charge') {
        // A record counts its bytes and its version stamp, but at least STORE_MIN_CHARGE (the commit's own rule).
        api_json(['min' => STORE_MIN_CHARGE, 'stamp' => STORE_VERSION_LEN]);
    }
    if ($method === 'GET' && ($_GET['op'] ?? '') === 'keys') {
        api_json(['keys' => store_reading($dataDir, static fn (): array => store_list_keys($dataDir))]);
    }
    if ($method === 'GET') {
        $key = query_str('key');
        if (!store_valid_key($key)) {
            api_fail(400, 'That is not a file-store key.');
        }
        // The page already holds this version (it reads a folder fresh to see a change made elsewhere): "not changed",
        // and none of the record's bytes are sent again.
        $known = (string) ($_SERVER['HTTP_IF_NONE_MATCH'] ?? '');
        if (strlen($known) === STORE_VERSION_LEN && store_reading($dataDir, static fn (): ?string => store_version($dataDir, $key)) === $known) {
            http_response_code(304);
            header('X-Store-Version: ' . $known);
            exit;
        }
        $record = store_reading($dataDir, static fn (): ?array => store_get($dataDir, $key));
        if ($record === null) {
            if (($_GET['absent'] ?? '') === 'empty') {
                header('Content-Type: application/octet-stream');
                header('X-Store-Absent: 1');
                header('Content-Length: 0');
                exit;
            }
            http_response_code(404);
            exit;
        }
        header('Content-Type: application/octet-stream');
        header('X-Store-Version: ' . $record[0]);
        header('Content-Length: ' . strlen($record[1]));
        // The length again, in a line a host that packs (gzips) the answer leaves alone: a reply cut short on the way is
        // then told from a changed file (an encrypted one would read as tampering).
        header('X-Store-Bytes: ' . strlen($record[1]));
        echo $record[1];
        exit;
    }

    if ($method === 'POST' && ($_GET['op'] ?? '') === 'commit') {
        // The smaller of our own limit and PHP's: above post_max_size PHP throws the body away without a word, which
        // would otherwise reach the person as "could not read the request".
        // A config.php without the line (an older one, say) gets the example's 256 MB, not 0 (which refused every save).
        $max = min((int) ($config['max_commit_bytes'] ?? 256 * 1024 * 1024) ?: 256 * 1024 * 1024, store_ini_bytes((string) ini_get('post_max_size')) ?: PHP_INT_MAX);
        $length = (int) ($_SERVER['CONTENT_LENGTH'] ?? 0);
        if ($length > $max) {
            api_fail(413, sprintf('That save is %.1f MB; this server takes up to %.1f MB at once. Split it into smaller files, or the owner can raise post_max_size in the host PHP settings (see tomlinos/tools/server-check.php).', $length / 1048576, $max / 1048576));
        }
        $quota = (int) ($config['quota_mb'] ?? 0) * 1048576;
        // Read at most one byte over the limit: a body sent in chunks has no Content-Length to check above.
        $raw = read_request_body($max + 1);
        if (strlen($raw) > $max) {
            api_fail(413, sprintf('That save is over %.1f MB, the most this server takes at once. Split it into smaller files.', $max / 1048576));
        }
        $ops = store_parse_commit($raw);
        unset($raw); // the body and its parsed copy must not both be held while writing (a 50 MB file would need 150 MB)
        // The page says whether it sealed what it sends (X-Store-Sealed). Checked under the store lock against the account's
        // encryption as it is now: a page left behind by a switch made elsewhere is refused, and while encryption is on (or
        // turning on) nothing plain is taken at all, so no file can be left readable on the server.
        // While sealing, the page also names the file key it sealed with (X-Store-Key, the key's public id): only the
        // account's current key is taken, so a tab or device left open while encryption was turned off and on again
        // elsewhere cannot store files that open nowhere else (auth_key_current).
        $claim = $_SERVER['HTTP_X_STORE_SEALED'] ?? null;
        $claimKey = $_SERVER['HTTP_X_STORE_KEY'] ?? null;
        $userId = $user['id'];
        $check = static function (array $final) use ($root, $userId, $claim, $claimKey): void {
            $now = auth_users($root)[$userId] ?? [];
            $state = (string) ($now['vault']['state'] ?? 'off');
            $sealing = store_sealing($state);
            if ($claim !== null && ($claim === '1') !== $sealing) {
                throw new StoreVaultChanged();
            }
            if ($sealing && !auth_key_current($now, $claimKey)) {
                throw new StoreVaultChanged(true);
            }
            if ($sealing) {
                foreach ($final as $o) {
                    if ($o['op'] === STORE_OP_PUT && !store_is_sealed($o['data'])) {
                        throw new StoreVaultChanged();
                    }
                }
            }
        };
        $versions = store_commit($dataDir, $ops, $quota, (int) ($config['max_files'] ?? 50000), $check);
        api_json(['versions' => (object) $versions]);
    }

    api_fail(405, 'The file store only reads records and commits changes.');
} catch (StoreConflict $conflict) {
    api_fail(409, 'Another window or device changed these files first.', ['keys' => $conflict->keys]);
} catch (StoreVaultChanged $changed) {
    if ($changed->oldKey) {
        api_fail(409, AUTH_KEY_STALE, ['vault' => true]);
    }
    api_fail(409, 'Encryption of your files was switched on or off in another window or on another device, so this was not saved. This page is catching up now: save again in a moment.', ['vault' => true]);
} catch (StoreFileLimit $many) {
    api_fail(507, sprintf('You have %s files and folders, the most this desktop keeps for one person (%s). Empty the Recycle Bin or delete files you no longer need, then try again.', number_format($many->count), number_format($many->max)), ['quota' => true]);
} catch (StoreUnreadable $busy) {
    error_log('store.php: ' . $busy->getMessage());
    header('Retry-After: 5');
    // Said as what was asked: a save that met a file held open is not "could not read".
    api_fail(503, $method === 'POST'
        ? 'The server could not save your changes just now (another program may have one of your files open). Try again in a moment; nothing was changed.'
        : 'The server could not read your files just now (another program may have one open). Try again in a moment; nothing was changed.');
} catch (StoreQuota $full) {
    // Under 1 MB is said in KB: "needs 0.0 MB more" told the person nothing.
    $needs = $full->adding < 1048576 ? sprintf('%d KB', (int) ceil($full->adding / 1024)) : sprintf('%.1f MB', $full->adding / 1048576);
    api_fail(507, sprintf('Your storage is full: you are using %.0f MB of %.0f MB, and this needs %s more. Empty the Recycle Bin or delete files you no longer need, then try again.', $full->used / 1048576, $full->quota / 1048576, $needs), ['quota' => true]);
} catch (InvalidArgumentException $bad) {
    api_fail(400, 'The desktop sent a request the store could not read: ' . $bad->getMessage() . '.');
} catch (Throwable $error) {
    error_log('store.php: ' . $error->getMessage());
    api_fail(500, 'The file store could not finish (the reason is in the server error log). Nothing was lost; try again.');
}
