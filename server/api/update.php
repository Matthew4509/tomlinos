<?php
// System update (lib/updater.php has the why and the rules).
//   GET  op=check     the version running, the newest signed release and its notes, whether a Go back is kept
//   POST op=install   the owner: download, check and install the newest release
//   POST op=rollback  the owner: put the version before the last update back
// Signed-in people may look; installing and going back are the owner's.
declare(strict_types=1);

require __DIR__ . '/../lib/http.php';
require __DIR__ . '/../lib/auth.php';
require __DIR__ . '/../lib/outbound.php';
require __DIR__ . '/../lib/updater.php';

api_headers();
api_answer_faults('System update');
api_guard(true);

$config = api_config();
$root = rtrim((string) $config['data_dir'], '/\\');
[, , $user] = require_full($root);
$owner = !empty($user['admin']);
$op = query_str('op');
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
// The web root: the site's document root (public_html on the host, out/ on the local test server, whose script is the
// router in server/, so the folder above the script would be the source folder itself).
$webRoot = rtrim((string) ($_SERVER['DOCUMENT_ROOT'] ?? ''), '/\\');
if ($webRoot === '' || !is_dir($webRoot)) {
    $webRoot = dirname((string) ($_SERVER['SCRIPT_FILENAME'] ?? ''), 2);
}

if ($op === 'check' && $method === 'GET') {
    // An install or Go back cut off part-way is put right before the versions are read (otherwise "Up to date" could be
    // said over a half-installed site). One running now holds the lock: then nothing is touched.
    try {
        $cutOff = update_operation(update_dir()) !== null;
    } catch (RuntimeException) {
        $cutOff = false; // the update folder could not be read just now: left alone, as when one is running
    }
    if ($cutOff) {
        try {
            update_locked(static fn (string $dir) => update_recover($dir, null, $webRoot));
        } catch (RuntimeException) {
            // Running now, or could not be put right: the install and Go back buttons say which.
        }
    }
    try {
        $back = update_backup_version();
    } catch (RuntimeException) {
        $back = null; // nothing is offered to go back to until the update folder can be read
    }
    $current = update_current_version();
    $out = ['current' => $current === '' ? '?' : $current, 'owner' => $owner, 'back' => $back, 'latest' => null, 'newer' => false, 'error' => null];
    // A VERSION that is not a version is said so, and the newest signed release can still be installed (W23-P1-6).
    $unread = update_version_words($current);
    if ($unread !== null) {
        $out['unread'] = $unread;
    }
    try {
        $r = update_fetch_release($config);
        // A note's date is the full time it was signed (tools/release.mjs); the owner is shown the day.
        $out['latest'] = ['version' => $r['version'], 'date' => substr($r['date'], 0, 10), 'notes' => $r['notes'], 'bytes' => $r['bytes']];
        $out['newer'] = update_can_install($current, $r['version']);
    } catch (RuntimeException $e) {
        $out['error'] = $e->getMessage();
    }
    if ($owner) {
        $out['missing'] = update_missing($webRoot);
    }
    api_json($out);
}

if ($method !== 'POST' || !in_array($op, ['install', 'rollback'], true)) {
    api_fail(404, 'Unknown request.');
}
$body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
if (!$owner) {
    api_fail(403, 'Only the owner of this TOMLIN OS installs updates or goes back to an earlier version.');
}
// Replacing the site's own code, or putting an earlier version back, is as far-reaching as it gets: the owner's own
// password (and code) first, as adding a person does, so someone at the owner's unlocked, unattended desktop cannot.
// The two-step code is checked here but used up only once the change will go ahead (the release is downloaded and its
// fingerprint checked; a Go back has a version to put back), so a refused change keeps the code.
$proof = confirm_identity($root, $user, $body, false);
$spend = auth_proof_spender($root, $user, $proof);
@set_time_limit(300);
try {
    if ($op === 'install') {
        $r = update_fetch_release($config);
        if (!update_can_install(update_current_version(), $r['version'])) {
            api_fail(409, 'This TOMLIN OS is already up to date.');
        }
        update_check_offered($r, body_str($body, 'version'));
        api_json(['version' => update_install($r, $webRoot, $spend)]);
    }
    $v = update_rollback(null, $spend, $webRoot);
    if ($v === null) {
        api_fail(409, 'There is no earlier version kept to go back to.');
    }
    api_json(['version' => $v]);
} catch (RuntimeException $e) {
    api_fail(in_array($e->getCode(), [403, 409], true) ? $e->getCode() : 502, $e->getMessage());
}
