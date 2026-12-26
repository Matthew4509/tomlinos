<?php
// The app store (lib/appstore.php has the why and the rules).
//   GET  op=here      the apps on this server (no outside request: the desktop asks this as it starts)
//   GET  op=list      the store's signed catalogue, what is on this server, and whether you may change that
//   POST op=download  the owner: {id} download (or update) that app onto this server
//   POST op=delete    the owner: {id} delete that app from this server
// Signed-in people may look; putting apps on the server and taking them off are the owner's.
declare(strict_types=1);

require __DIR__ . '/../lib/http.php';
require __DIR__ . '/../lib/auth.php';
require __DIR__ . '/../lib/outbound.php';
require __DIR__ . '/../lib/appstore.php';

api_headers();
api_answer_faults('The app store');
api_guard();

$config = api_config();
$root = rtrim((string) $config['data_dir'], '/\\');
[, , $user] = require_full($root);
$owner = !empty($user['admin']);
$op = query_str('op');
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
// The web root: public_html live, the built page (out/) on the dev server.
$webRoot = rtrim((string) ($_SERVER['DOCUMENT_ROOT'] ?? ''), '/\\');
if ($webRoot === '' || !is_dir($webRoot)) {
    api_fail(500, 'The server\'s web folder could not be found.');
}

if ($method === 'GET' && $op === 'here') {
    api_json(['apps' => array_values(appstore_here($root, $webRoot))]);
}
if ($method === 'GET' && $op === 'list') {
    $out = ['owner' => $owner, 'here' => array_values(appstore_here($root, $webRoot)), 'apps' => [], 'error' => null];
    try {
        $out['apps'] = array_map(fn ($a) => array_diff_key($a, ['zips' => 1, 'sha256' => 1]), appstore_catalogue($config));
    } catch (RuntimeException $e) {
        $out['error'] = $e->getMessage();
    }
    api_json($out);
}

if ($method !== 'POST' || !in_array($op, ['download', 'delete'], true)) {
    api_fail(404, 'Unknown request.');
}
$body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
if (!$owner) {
    api_fail(403, 'Only the owner of this TOMLIN OS can download apps to the server or delete them.');
}
// Putting code on this server or taking an app away from everyone reaches beyond the owner's own account: the owner's
// own password (and code) first, as adding a person does, so someone at the owner's unlocked, unattended desktop cannot.
// The two-step code is checked here but used up only at the point of no return (after the download is checked and
// unpacked, and once the folder there is moved aside), so a change refused before then keeps the code.
$proof = confirm_identity($root, $user, $body, false);
$spend = auth_proof_spender($root, $user, $proof);
$id = (string) ($body['id'] ?? '');
if (!appstore_valid_id($id)) {
    api_fail(400, 'That is not an app\'s name.');
}
@set_time_limit(300);
try {
    if ($op === 'delete') {
        appstore_delete($id, $root, $webRoot, $spend);
        api_json(['apps' => array_values(appstore_here($root, $webRoot))]);
    }
    $app = null;
    foreach (appstore_catalogue($config) as $a) {
        if ($a['id'] === $id) {
            $app = $a;
        }
    }
    if ($app === null) {
        api_fail(404, 'The app store has no app by that name (any more).');
    }
    appstore_download($app, $root, $webRoot, $spend);
    api_json(['apps' => array_values(appstore_here($root, $webRoot))]);
} catch (RuntimeException $e) {
    api_fail(in_array($e->getCode(), [403, 404], true) ? $e->getCode() : 502, $e->getMessage());
}
