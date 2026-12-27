<?php
// The Local runner: an AI model running in Tomlin or llama-server on this PC or the home network (lib/localrunner.php
// for the address rules). The owner sets it; everyone signed in to this TOMLIN OS can then talk to it.
//   GET  op=settings  {set, owner, model, defaultUrl} and, for the owner only, {url, hasKey, hint}
//   GET  op=models    the runner's models, read now (the loaded one first); keeps the name for the picker; and
//                     pictures: true, false or null (not said), whether it reads pictures (lr_reads_pictures)
//   POST op=test      the owner: {url?, key?}  asks the runner for its models, without saving anything
//   POST op=save      the owner: {url, key?, clearKey?, password, code?}  a new address clears a saved key unless a
//                     new key is typed with it, so a key never goes to an address it was not saved for
//   POST op=forget    the owner: removes the address and key
//   POST op=chat      {messages, tools?, tool_choice?}  OpenAI-form messages and tools (a person's turn may carry up to
//                     AI_PICTURES_PER_TURN pictures as data: image_url parts, lib/aipicture.php), passed on to the runner; the
//                     answer streams back as lines of JSON: {"t": "text"} while it writes, {"tc": {i, id?, name?, args?}}
//                     for each piece of a tool call, then {"done": true, model, in, out, stop, calls} or {"error": "..."}
declare(strict_types=1);

require __DIR__ . '/../lib/http.php';
require __DIR__ . '/../lib/auth.php';
require __DIR__ . '/../lib/outbound.php';
require __DIR__ . '/../lib/localrunner.php';
require __DIR__ . '/../lib/aiturn.php';

api_headers();
api_guard();
ai_answer_damaged_books();
$root = rtrim((string) api_config()['data_dir'], '/\\');
[, , $user] = require_full($root);
$uid = (string) $user['id'];
$owner = !empty($user['admin']);
$op = query_str('op');
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

if (!extension_loaded('curl')) {
    api_fail(501, 'This server\'s PHP is missing "curl", which the Local runner needs. The owner ticks it in cPanel > Select PHP Version > Extensions.');
}

/** The saved address checked again now (names looked up again), or a refusal in words. */
$target = static function (array $s): array {
    if ($s['url'] === '') {
        api_fail(409, 'No Local runner is set up. The owner adds its address in Settings > AI.', ['setup' => true]);
    }
    try {
        return lr_target($s['url']);
    } catch (LrRefused $e) {
        api_fail(400, $e->getMessage());
    }
};
$openKey = static function (array $s) use ($root): ?string {
    try {
        $key = lr_key($root, $s);
    } catch (AiSealKeyUnreadable|AiSealKeyDamaged $e) {
        api_fail(...ai_seal_key_answer($e));
    }
    if ($s['key'] !== null && $key === null) {
        api_fail(409, 'The saved runner key can no longer be read on this server (it was moved or restored from elsewhere). The owner saves it again in Settings > AI.', ['setup' => true]);
    }

    return $key;
};
/** Keeps the model the runner named, for the picker ("Local runner: <model>"), when it changed. */
$keepModel = static function (array $s, string $model) use ($root): void {
    if ($model !== '' && $model !== $s['model'] && $s['url'] !== '') {
        try {
            lr_save_settings($root, ['url' => $s['url'], 'key' => $s['key'], 'hint' => $s['hint'], 'model' => $model, 'saved' => $s['saved']]);
        } catch (Throwable) {
            // Only the name shown in the picker; read again next time.
        }
    }
};
$ownerOnly = static function () use ($owner): void {
    if (!$owner) {
        api_fail(403, 'Only the owner of this desktop sets up the Local runner.');
    }
};

switch ("$method $op") {
    case 'GET settings': {
        $s = lr_settings($root);
        api_json(['set' => $s['url'] !== '', 'owner' => $owner, 'model' => $s['model'], 'defaultUrl' => LR_DEFAULT_URL]
            + ($owner ? ['url' => $s['url'], 'hasKey' => $s['key'] !== null, 'hint' => $s['hint']] : []));
    }

    case 'GET models': {
        ai_brake($root, $uid, 'lr-models', 600, 'That is 600 checks of the runner in an hour. Wait a few minutes.');
        $s = lr_settings($root);
        $t = $target($s);
        $key = $openKey($s);
        $raw = '';
        try {
            $models = lr_models($t, $key, $raw);
        } catch (LrRefused $e) {
            api_fail(502, $e->getMessage());
        }
        // Whether it reads pictures (view_image): as the runner says itself; null when it does not say.
        $pictures = lr_reads_pictures($t, $key, $raw);
        unset($key);
        $keepModel($s, $models[0] ?? '');
        api_json(['model' => $models[0] ?? '', 'models' => $models, 'pictures' => $pictures]);
    }

    case 'POST test': {
        $ownerOnly();
        $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
        ai_brake($root, $uid, 'lr-test', 60, 'That is 60 tests in an hour. Wait a while, then try again.');
        $s = lr_settings($root);
        $url = trim(body_str($body, 'url')) ?: $s['url'] ?: LR_DEFAULT_URL;
        $typed = trim(body_str($body, 'key'));
        if ($typed !== '' && !lr_key_shape_ok($typed)) {
            api_fail(400, 'A runner key is 1 to 256 letters, digits and signs, with no spaces.');
        }
        try {
            $t = lr_target($url);
        } catch (LrRefused $e) {
            api_fail(400, $e->getMessage());
        }
        $url = lr_parse_url($url)['base'];
        // The saved key goes only to the address it was saved for.
        $key = $typed !== '' ? $typed : ($url === $s['url'] ? $openKey($s) : null);
        try {
            $models = lr_models($t, $key);
        } catch (LrRefused $e) {
            api_fail(502, $e->getMessage());
        }
        unset($key, $typed);
        if ($url === $s['url']) {
            $keepModel($s, $models[0] ?? '');
        }
        api_json(['ok' => true, 'model' => $models[0] ?? '', 'models' => $models]);
    }

    case 'POST save': {
        $ownerOnly();
        $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
        $url = trim(body_str($body, 'url'));
        try {
            lr_target($url);
        } catch (LrRefused $e) {
            api_fail(400, $e->getMessage());
        }
        $u = lr_parse_url($url);
        $url = $u['base'];
        $key = trim(body_str($body, 'key'));
        if ($key !== '' && !lr_key_shape_ok($key)) {
            api_fail(400, 'A runner key is 1 to 256 letters, digits and signs, with no spaces.');
        }
        // Counted once the address and key are in the right form: a typing slip does not use up the hour's changes.
        ai_brake($root, $uid, 'lr-save', 10, 'That is 10 changes in an hour. Wait a while, then try again.');
        // Which machine this server talks to, for everyone on it: the owner's own password (and code) first.
        confirm_identity($root, $user, $body);
        $s = lr_settings($root);
        $sealed = $s['key'];
        $hint = $s['hint'];
        if (!empty($body['clearKey']) || $url !== $s['url']) {
            $sealed = null;
            $hint = '';
        }
        if ($key !== '') {
            try {
                $sealed = ai_seal($root, LR_SEAL_ID, $key);
            } catch (AiSealKeyUnreadable|AiSealKeyDamaged $e) {
                api_fail(...ai_seal_key_answer($e));
            }
            $hint = substr($key, -4);
        }
        unset($key);
        lr_save_settings($root, ['url' => $url, 'key' => $sealed, 'hint' => $hint, 'model' => $url === $s['url'] ? $s['model'] : '', 'saved' => time()]);
        auth_history_add($root, $uid, 'Set the Local runner to ' . $url . ($sealed !== null ? ' (with a key ending ' . $hint . ')' : ''));
        api_json(['ok' => true, 'url' => $url, 'hasKey' => $sealed !== null, 'hint' => $hint]);
    }

    case 'POST forget': {
        $ownerOnly();
        if (lr_settings($root)['url'] !== '') {
            lr_forget($root);
            auth_history_add($root, $uid, 'Removed the Local runner');
        }
        api_json(['ok' => true]);
    }

    case 'POST chat':
        break;

    default:
        api_fail(400, 'Unknown request.');
}

// ---- A conversation turn, streamed ----
$body = api_body_limited(AI_MAX_INPUT_CHARS * 4 + 262144 + AI_PICTURES_PER_TURN * (AI_PICTURE_MAX_BASE64 + 64), 'That is more text than one request may carry (about 400,000 letters). Send a shorter part.');
[$messages, $tools, $toolChoice] = lr_turn($body);
unset($body);
ai_brake($root, $uid, 'lr-chat', 600, 'That is 600 questions in an hour. Wait a few minutes, then carry on.');
$s = lr_settings($root);
$t = $target($s);
$key = $openKey($s);

$lines = new AiAnswerLines();
// Every second of a quiet stretch (the runner reading a long question, or thinking): an empty line, so a closed tab
// (Stop) shows here too and the request to the runner ends there.
$pulse = $lines->pulse(...);
$r = ['in' => 0, 'out' => 0, 'stop' => '', 'model' => '', 'calls' => [], 'error' => null, 'aborted' => false, 'done' => false];
$fail = static function (array $words) use ($lines): never {
    if (!$lines->started) {
        api_fail(...$words);
    }
    $lines->emit(['error' => $words[1]]);
    exit;
};
try {
    $res = lr_http($t, ai_stream_options($pulse), true)->post('v1/chat/completions', [
        'headers' => ['Content-Type' => 'application/json', 'Accept' => 'text/event-stream'] + ($key !== null ? ['Authorization' => 'Bearer ' . $key] : []),
        'json' => [
            // llama-server answers with the model it has loaded, whatever is named here.
            'model' => $s['model'] !== '' ? $s['model'] : 'local',
            'max_tokens' => LR_MAX_OUTPUT,
            'stream' => true,
            'stream_options' => ['include_usage' => true],
            'messages' => $messages,
        ] + ($tools !== null ? ['tools' => $tools] + ($toolChoice !== null ? ['tool_choice' => $toolChoice] : []) : []),
        'stream' => true,
        'read_timeout' => AI_PULSE,
    ]);
    unset($key);
    $status = $res->getStatusCode();
    if ($status !== 200) {
        $fail(lr_error_words($status));
    }
    // Passed on as it arrives: each piece goes to the page the moment it comes (AiStreamingBody), and Stop ends the
    // request to the runner there.
    $stream = new AiStreamingBody($res->getBody(), $pulse);
    $r = lr_read_stream($stream,
        static fn (string $text) => $lines->emit(['t' => $text]),
        static fn (array $piece) => $lines->emit(['tc' => $piece]),
        static fn (): bool => (bool) connection_aborted());
    $r['aborted'] = $r['aborted'] || $stream->stopped;
    if ($r['aborted']) {
        $res->getBody()->close();
        exit;
    }
} catch (AiPageGone) {
    exit;
} catch (Throwable $e) {
    unset($key);
    error_log('TOMLIN OS Local runner: ' . get_class($e));
    $fail(lr_error_words(0));
}
if ($r['error'] !== null) {
    $lines->emit(['error' => $r['error']]);
    exit;
}
if (!$r['done'] && $r['stop'] === '') {
    $lines->emit(['error' => 'The connection to the runner broke off before the answer finished. The part that came is shown.']);
    exit;
}
$keepModel($s, $r['model']);
$model = $r['model'] !== '' ? $r['model'] : $s['model'];
$lines->emit([
    'done' => true, 'model' => 'Local runner: ' . ($model !== '' ? $model : 'model'), 'in' => $r['in'], 'out' => $r['out'], 'cost' => 0,
    'stop' => $r['stop'] === 'length' ? 'max_tokens' : $r['stop'], 'spent' => null, 'cap' => 0, 'calls' => $r['calls'],
]);
