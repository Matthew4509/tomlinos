<?php
// On-device AI models kept on this TOMLIN OS (lib/models.php has the why and the rules).
//   GET  op=list    the built-in models: saved here or not, a save's progress, where a browser gets one that is not
//                   saved here (Hugging Face at the pinned commit), the program's SHA-256 (the page checks it before
//                   running it), and how long until a removed one can be saved again
//   POST op=piece   {id}  the owner: fetch the next piece (16 MB at most) of a model onto this TOMLIN OS. The page asks
//                   again until the answer says saved; a stopped save carries on where it stopped. A file Hugging Face
//                   or GitHub no longer has stops the save, with the reason. Starting a save also takes {password, code}
//                   (confirm_identity); the pieces after it do not, because a two-step code works only once
//   POST op=remove  {id, password, code}  the owner: delete a saved model (and a save in progress) to free the space;
//                   also a retired one (MODEL_RETIRED) still saved here. It can be saved again a day later
//   GET  op=files   {id}  the pinned files of a built-in model (kind, path, size, SHA-256), for checking a copy on a drive
//   POST op=drivestart  {id, password, code}  the owner: copy a model from a drive onto this TOMLIN OS (the same plan
//                   and checks as op=piece; the password only to start). Answers the files and how much of each is held
//   POST op=driveput    ?id&kind&path&at  raw bytes, 4 MB at most: the owner: the next piece of one planned file; each
//                   finished file is checked against its pin, and the model listed once all are there
// Signed-in people only; saving and removing are the owner's.
declare(strict_types=1);

require __DIR__ . '/../lib/http.php';
require __DIR__ . '/../lib/auth.php';
require __DIR__ . '/../lib/outbound.php';
require __DIR__ . '/../lib/models.php';

api_headers();
api_answer_faults('Saving or listing AI models');
api_guard();

$config = api_config();
$root = rtrim((string) $config['data_dir'], '/\\');
[, , $user] = require_full($root);
$dir = models_dir($config);
$op = query_str('op');
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

/**
 * The plan of a save in progress, or null. A plan made under other pins (from before versions were pinned, or before a
 * System update moved the model to a newer version) is dropped with its part files and with any finished file whose
 * pinned checksum has changed: carried on, its pieces would be fetched at the new version and checked against the old,
 * and fail for ever, or the model would end up half one version and half the other.
 */
$planOf = static function (string $id) use ($root, $dir): ?array {
    $path = models_plan_path($root, $id);
    try {
        $plan = json_read_strict($path, null);
    } catch (JsonFileDamaged) {
        $plan = null; // a cut-short plan is dropped: the save starts again from what is on disk
    } catch (JsonFileUnreadable) {
        api_fail(503, 'The save plan for this model could not be read just now. Try again in a moment.');
    }
    if (!is_array($plan) || !is_array($plan['files'] ?? null)) {
        return null;
    }
    $pins = models_pins();
    $pin = $pins['models'][$id] ?? null;
    $now = [];
    foreach (is_array($pin['files'] ?? null) ? $pin['files'] : [] as $f) {
        $now['model:' . ($f['path'] ?? '')] = (string) ($f['sha256'] ?? '');
    }
    $lib = isset(MODEL_CATALOG[$id]) ? basename(MODEL_CATALOG[$id]['lib']) : '';
    $now['lib:' . $lib] = (string) ($pins['libs'][$lib]['sha256'] ?? '');
    $same = static fn (array $f): bool => ($now[($f['kind'] ?? '') . ':' . ($f['path'] ?? '')] ?? null) === (string) ($f['sha256'] ?? '');
    $stale = ($plan['rev'] ?? '') === '' || !is_array($pin) || $plan['rev'] !== (string) $pin['rev'];
    foreach ($plan['files'] as $f) {
        $stale = $stale || !is_array($f) || !$same($f);
    }
    if ($stale) {
        foreach ($plan['files'] as $f) {
            if (is_array($f) && models_safe_path((string) ($f['path'] ?? '')) && in_array($f['kind'] ?? '', ['model', 'lib'], true)) {
                @unlink(models_target($dir, $id, $f) . '.part');
                if (!$same($f)) {
                    @unlink(models_target($dir, $id, $f));
                }
            }
        }
        @unlink($path);

        return null;
    }

    return $plan;
};
/**
 * The saved program's checksum, as kept in the index. A model saved before it was kept gets its pinned checksum, never
 * one worked out from the file on disk: a program changed by hand would then be vouched for, and run in browsers. The
 * pin is written to the index only when the file on disk matches it; when not, browsers refuse that file, and fetch
 * the program again.
 */
$savedLibSha = static function (array $saved) use ($dir): string {
    $sha = (string) ($saved['libSha256'] ?? '');
    $file = $dir . '/libs/' . basename((string) ($saved['lib'] ?? ''));
    $pin = models_lib_sha((string) ($saved['lib'] ?? ''));
    if ($sha === '' && $pin !== '') {
        if (!is_file($file) || !hash_equals($pin, (string) hash_file('sha256', $file))) {
            return $pin;
        }
        $sha = $pin;
        // Under models.lock, as every change to the index is: a model finishing its save meanwhile keeps its line.
        try {
            models_index_change($dir, static function (array $index) use ($saved, $sha): array {
                foreach ($index['models'] as &$m) {
                    if (($m['id'] ?? '') === ($saved['id'] ?? null)) {
                        $m['libSha256'] = $sha;
                    }
                }
                unset($m);

                return $index;
            });
        } catch (RuntimeException) {
            // Worked out again next time.
        }
    }

    return $sha;
};
/**
 * Whether a saved model's files are all still on disk, each at its pinned size, and its program too. A file deleted by
 * hand would otherwise leave the model listed as saved, and browsers would fail on it. A model saved at another pinned
 * version (before a System update) is checked for its program only, as its own file list is not kept.
 */
$wholeOnDisk = static function (string $id, array $saved) use ($dir): bool {
    clearstatcache();
    if (!is_file($dir . '/libs/' . basename((string) ($saved['lib'] ?? '')))) {
        return false;
    }
    $pin = models_pins()['models'][$id] ?? null;
    if (!is_array($pin) || !is_array($pin['files'] ?? null) || (string) ($pin['rev'] ?? '') !== (string) ($saved['rev'] ?? '')) {
        return true;
    }
    foreach ($pin['files'] as $f) {
        $path = (string) ($f['path'] ?? '');
        $target = models_target($dir, $id, ['kind' => 'model', 'path' => $path]);
        if (!models_safe_path($path) || !is_file($target) || filesize($target) !== (int) ($f['size'] ?? -1)) {
            return false;
        }
    }

    return true;
};
/** Bytes held and bytes in all, for a plan. */
$progress = static function (string $id, array $plan) use ($dir): array {
    $have = 0;
    $total = 0;
    foreach ($plan['files'] as $f) {
        $held = models_have(models_target($dir, $id, $f));
        $have += $f['size'] === null ? $held : min($held, (int) $f['size']);
        $total += $f['size'] ?? 0;
    }

    return ['have' => $have, 'total' => $total];
};
$idFrom = static function (array $body): string {
    $id = body_str($body, 'id');
    if (!isset(MODEL_CATALOG[$id])) {
        api_fail(400, 'That is not one of the built-in models.');
    }

    return $id;
};

switch ("$method $op") {
    case 'GET list': {
        $saved = [];
        foreach (models_index_read($dir)['models'] as $m) {
            $saved[(string) ($m['id'] ?? '')] = $m;
        }
        // A built-in model with a file missing is listed as not saved (Save then fetches what is missing).
        foreach (array_keys($saved) as $id) {
            if (isset(MODEL_CATALOG[$id]) && !$wholeOnDisk($id, $saved[$id])) {
                unset($saved[$id]);
            }
        }
        $out = [];
        foreach (MODEL_CATALOG as $id => $c) {
            $plan = isset($saved[$id]) ? null : $planOf($id);
            $out[] = [
                'id' => $id, 'name' => $c['name'], 'lib' => basename($c['lib']), 'bytes' => (int) ($saved[$id]['bytes'] ?? $c['bytes']),
                'vram' => $c['vram'], 'context' => $c['overrides']['context_window_size'] ?? null, 'overrides' => $c['overrides'],
                'saved' => isset($saved[$id]), 'saving' => $plan ? $progress($id, $plan) : null,
                // Where a browser fetches it when it is not saved here (the page's security policy allows these hosts).
                'from' => models_browser_from($id),
                'libSha256' => isset($saved[$id]) ? $savedLibSha($saved[$id]) : models_lib_sha($c['lib']),
                'resaveWait' => isset($saved[$id]) ? 0 : models_resave_wait($root, $id),
            ];
        }
        foreach (MODEL_RETIRED as $id => $name) {
            if (isset($saved[$id])) {
                $out[] = ['id' => $id, 'name' => $name, 'bytes' => (int) ($saved[$id]['bytes'] ?? 0), 'saved' => true, 'retired' => true];
            }
        }
        $free = @disk_free_space(is_dir($dir) ? $dir : dirname($dir));
        api_json(['models' => $out, 'owner' => !empty($user['admin']), 'free' => $free === false ? null : (int) $free]);
    }

    case 'POST piece': {
        require_admin($user);
        $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
        $id = $idFrom($body);
        if (!is_dir($root . '/models') && !mkdir($root . '/models', 0700, true) && !is_dir($root . '/models')) {
            api_fail(500, 'The server could not make its working folder for model saves.');
        }
        // One save at a time per model: two at once would write into the same file.
        $lock = fopen($root . '/models/' . $id . '.lock', 'c');
        if ($lock === false || !flock($lock, LOCK_EX | LOCK_NB)) {
            api_fail(409, 'This model is already being saved (in another window?). Wait for that to finish.');
        }
        @set_time_limit(180);
        try {
            $kept = array_values(array_filter(models_index_read($dir)['models'], static fn ($m) => ($m['id'] ?? '') === $id))[0] ?? null;
            if ($kept !== null) {
                if ($wholeOnDisk($id, $kept)) {
                    api_json(['saved' => true]);
                }
                // Listed as saved, but a file is missing: taken off the list, and saved again below. The files still
                // there are kept, and each is checked against its pin before it is used.
                models_index_change($dir, static function (array $index) use ($id): array {
                    $index['models'] = array_values(array_filter($index['models'], static fn ($m) => ($m['id'] ?? '') !== $id));

                    return $index;
                });
            }
            $plan = $planOf($id);
            if ($plan === null) {
                if (($wait = models_resave_wait($root, $id)) > 0) {
                    api_fail(429, sprintf('%s was removed from this TOMLIN OS less than a day ago, so it can be saved again in %s. Until then, browsers fetch it from Hugging Face.', MODEL_CATALOG[$id]['name'], wait_words($wait)), ['wait' => $wait]);
                }
                // Filling the server's disk reaches beyond the owner's own account: the owner's own password (and code)
                // first, so someone at the owner's unlocked, unattended desktop cannot start it. Asked once, here: a
                // save with a plan was already confirmed, and only finishes what the owner asked for.
                // The two-step code is used up only once the save will go ahead (the plan made, the room there).
                $proof = confirm_identity($root, $user, $body, false);
                $plan = models_make_plan($id);
                $need = 0;
                foreach ($plan['files'] as $f) {
                    $need += (int) ($f['size'] ?? 0);
                }
                $free = @disk_free_space(is_dir($dir) ? $dir : dirname($dir));
                if ($free !== false && $free < $need + 50 * 1024 * 1024) {
                    api_fail(507, sprintf('This server has %s free, and this model needs %s (and a little room to spare). Free some space, or leave it unsaved: browsers then fetch it from Hugging Face.', round($free / 1048576) . ' MB', round($need / 1048576) . ' MB'));
                }
                auth_proof_use_or_fail($root, $user, $proof);
                models_write_atomic(models_plan_path($root, $id), json_encode($plan));
                auth_history_add($root, (string) $user['id'], 'Started saving the AI model ' . MODEL_CATALOG[$id]['name'] . ' to this TOMLIN OS');
            }
            $step = models_save_step($dir, $id, $plan);
            if ($step['changed']) {
                models_write_atomic(models_plan_path($root, $id), json_encode($plan));
            }
            if (!$step['done']) {
                api_json(['saved' => false] + $progress($id, $plan));
            }
            models_ensure_htaccess($dir);
            models_index_add($dir, $id, $plan);
            @unlink(models_plan_path($root, $id));
            auth_history_add($root, (string) $user['id'], 'Saved the AI model ' . MODEL_CATALOG[$id]['name'] . ' to this TOMLIN OS');
            api_json(['saved' => true] + $progress($id, $plan));
        } catch (RuntimeException $e) {
            api_fail(502, $e->getMessage());
        } finally {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }

    case 'POST remove': {
        require_admin($user);
        $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
        $id = body_str($body, 'id');
        $name = MODEL_RETIRED[$id] ?? MODEL_CATALOG[$idFrom($body)]['name'];
        // Taking a model away from everyone on this TOMLIN OS: the owner's own password (and code) first.
        // The two-step code is used up only once the remove will go ahead (no save of it running).
        $proof = confirm_identity($root, $user, $body, false);
        $lock = is_dir($root . '/models') ? fopen($root . '/models/' . $id . '.lock', 'c') : null;
        if ($lock === false || ($lock && !flock($lock, LOCK_EX | LOCK_NB))) {
            api_fail(409, 'This model is being saved right now. Stop the save first, then remove it.');
        }
        auth_proof_use_or_fail($root, $user, $proof);
        // Only removing a whole saved model starts the day's wait before saving it again. A save that was part-way is
        // removed to start it afresh, as the words for a bad piece advise, so it can be saved again at once.
        $wasSaved = in_array($id, array_column(models_index_read($dir)['models'], 'id'), true);
        try {
            models_remove($dir, $id);
        } catch (Throwable) {
            api_fail(500, 'Some of the model\'s files could not be deleted. Try again; if it keeps failing, delete the folder models/' . $id . ' in the host\'s file manager.');
        }
        @unlink(models_plan_path($root, $id));
        if (isset(MODEL_CATALOG[$id]) && $wasSaved) {
            try {
                models_note_removed($root, $id);
            } catch (RuntimeException) {
                // Not remembered: it can then be saved again at once.
            }
        }
        auth_history_add($root, (string) $user['id'], 'Removed the AI model ' . $name . ' from this TOMLIN OS');
        api_json(['ok' => true]);
    }

    case 'GET files': {
        // The pinned files of one built-in model, for checking a copy on a drive (Load model from a drive...). The pins
        // ship with TOMLIN OS; this only reads them.
        $id = query_str('id');
        if (!isset(MODEL_CATALOG[$id])) {
            api_fail(400, 'That is not one of the built-in models.');
        }
        try {
            $plan = models_make_plan($id);
        } catch (RuntimeException) {
            api_json(['files' => null]);
        }
        api_json(['files' => array_map(static fn ($f) => ['kind' => $f['kind'], 'path' => $f['path'], 'size' => (int) $f['size'], 'sha256' => $f['sha256']], $plan['files'])]);
    }

    case 'POST drivestart': {
        // The owner copies a model from a drive onto this TOMLIN OS: the same save plan as Save (the pinned files, the
        // owner's password to start, the room checked first), filled from the drive (op=driveput) instead of Hugging
        // Face. Answers which files the server still needs, and how much of each it holds.
        require_admin($user);
        $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
        $id = $idFrom($body);
        if (!is_dir($root . '/models') && !mkdir($root . '/models', 0700, true) && !is_dir($root . '/models')) {
            api_fail(500, 'The server could not make its working folder for model saves.');
        }
        $lock = fopen($root . '/models/' . $id . '.lock', 'c');
        if ($lock === false || !flock($lock, LOCK_EX | LOCK_NB)) {
            api_fail(409, 'This model is already being saved (in another window?). Wait for that to finish.');
        }
        try {
            $kept = array_values(array_filter(models_index_read($dir)['models'], static fn ($m) => ($m['id'] ?? '') === $id))[0] ?? null;
            if ($kept !== null && $wholeOnDisk($id, $kept)) {
                api_json(['saved' => true]);
            }
            if ($kept !== null) {
                models_index_change($dir, static function (array $index) use ($id): array {
                    $index['models'] = array_values(array_filter($index['models'], static fn ($m) => ($m['id'] ?? '') !== $id));

                    return $index;
                });
            }
            $plan = $planOf($id);
            if ($plan === null) {
                // No day's wait here (it keeps gigabytes from being pulled from Hugging Face again and again; a drive
                // pulls nothing). The owner's own password (and code) first, as for Save.
                $proof = confirm_identity($root, $user, $body, false);
                $plan = models_make_plan($id);
                $need = array_sum(array_map(static fn ($f) => (int) ($f['size'] ?? 0), $plan['files']));
                $free = @disk_free_space(is_dir($dir) ? $dir : dirname($dir));
                if ($free !== false && $free < $need + 50 * 1024 * 1024) {
                    api_fail(507, sprintf('This server has %s free, and this model needs %s (and a little room to spare). Free some space first.', round($free / 1048576) . ' MB', round($need / 1048576) . ' MB'));
                }
                auth_proof_use_or_fail($root, $user, $proof);
                $plan['drive'] = true;
                models_write_atomic(models_plan_path($root, $id), json_encode($plan));
                auth_history_add($root, (string) $user['id'], 'Started copying the AI model ' . MODEL_CATALOG[$id]['name'] . ' onto this TOMLIN OS from a drive');
            }
            api_json(['saved' => false, 'files' => array_map(static fn ($f) => [
                'kind' => $f['kind'], 'path' => $f['path'], 'size' => (int) $f['size'],
                'have' => models_finished($dir, $id, $f, $plan) ? (int) $f['size'] : min(models_have(models_target($dir, $id, $f)), (int) $f['size']),
            ], $plan['files'])]);
        } catch (RuntimeException $e) {
            api_fail(502, $e->getMessage());
        } finally {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }

    case 'POST driveput': {
        // One piece (4 MB at most) of one planned file, from the drive. Which file and where it goes are the plan's
        // (the pins), never a path from the request: kind and path only pick a line of the plan. Each finished file is
        // checked against its pin before it is kept.
        require_admin($user);
        $id = query_str('id');
        if (!isset(MODEL_CATALOG[$id])) {
            api_fail(400, 'That is not one of the built-in models.');
        }
        $kind = query_str('kind');
        $path = query_str('path');
        $atText = query_str('at');
        if (!preg_match('/^\d{1,12}$/D', $atText)) {
            api_fail(400, 'The desktop sent a request the server could not read. Reload the page and try again.');
        }
        $length = (int) ($_SERVER['CONTENT_LENGTH'] ?? -1);
        if ($length < 0 || $length > MODEL_DRIVE_PIECE_BYTES) {
            api_fail(413, 'That piece is bigger than the server takes (4 MB). Nothing was changed.');
        }
        if (!is_dir($root . '/models')) {
            api_fail(409, 'There is no copy of this model under way. Start it again from Load model from a drive...');
        }
        $lock = fopen($root . '/models/' . $id . '.lock', 'c');
        if ($lock === false || !flock($lock, LOCK_EX | LOCK_NB)) {
            api_fail(409, 'This model is being saved in another window. Wait for that to finish.');
        }
        try {
            $plan = $planOf($id);
            if ($plan === null) {
                api_fail(409, 'There is no copy of this model under way. Start it again from Load model from a drive...');
            }
            $index = null;
            foreach ($plan['files'] as $i => $f) {
                if (($f['kind'] ?? '') === $kind && ($f['path'] ?? '') === $path) {
                    $index = $i;
                }
            }
            if ($index === null) {
                api_fail(400, 'That is not one of this model\'s pinned files.');
            }
            $f = $plan['files'][$index];
            if (!models_finished($dir, $id, $f, $plan)) {
                $bytes = read_request_body(MODEL_DRIVE_PIECE_BYTES + 1);
                if (strlen($bytes) > MODEL_DRIVE_PIECE_BYTES) {
                    api_fail(413, 'That piece is bigger than the server takes (4 MB). Nothing was changed.');
                }
                try {
                    $r = models_put_piece($dir, $id, $f, (int) $atText, $bytes);
                } catch (ModelSourceGone $e) {
                    api_fail(409, 'That piece is not where the server\'s copy of the file ends.', ['have' => (int) $e->getMessage()]);
                }
                unset($bytes);
                if (!$r['done']) {
                    api_json(['saved' => false, 'have' => $r['have']]);
                }
                $plan['files'][$index]['checked'] = models_file_stamp(models_target($dir, $id, $f));
                models_write_atomic(models_plan_path($root, $id), json_encode($plan));
            }
            if (array_filter($plan['files'], static fn ($g) => !models_finished($dir, $id, $g, $plan))) {
                api_json(['saved' => false, 'have' => (int) $f['size']]);
            }
            models_ensure_htaccess($dir);
            models_index_add($dir, $id, $plan);
            @unlink(models_plan_path($root, $id));
            auth_history_add($root, (string) $user['id'], 'Copied the AI model ' . MODEL_CATALOG[$id]['name'] . ' onto this TOMLIN OS from a drive');
            api_json(['saved' => true, 'have' => (int) $f['size']]);
        } catch (RuntimeException $e) {
            api_fail(422, $e->getMessage());
        } finally {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }

    default:
        api_fail(400, 'Unknown request.');
}
