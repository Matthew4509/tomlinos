<?php
// "Your own OpenRouter key" (see lib/openrouter.php for the rules).
//   GET  op=settings  whether a key is saved (its last four characters only), the model, the monthly cap, spent so far
//   GET  op=models    OpenRouter's models with their prices (read from OpenRouter at most once a day)
//   POST op=save      {key?, model, cap}  a new key is checked with OpenRouter before it is kept
//   POST op=forget    removes the key (the cost log stays)
//   GET  op=log       this month's cost log: time, model, tokens, cost (never what was said)
//   POST op=chat      {messages: [{role, content}]}  streams the answer back as lines of JSON:
//                     {"t": "text"} while it writes, then {"done": true, ...tokens and cost} or {"error": "..."}
//                     A step of a tool run also sends {tools, tool_choice?} and OpenAI-form turns (no pictures); each
//                     piece of a tool call comes back as {"tc": {...}}. The server only carries them: the page's own
//                     harness runs the tools, on the person's card.
// Signed-in people only; each person uses their OWN key and their own cap.
declare(strict_types=1);

require __DIR__ . '/../lib/http.php';
require __DIR__ . '/../lib/auth.php';
require __DIR__ . '/../lib/outbound.php';
require __DIR__ . '/../lib/openrouter.php';
require __DIR__ . '/../lib/aiturn.php';
// The checks of a tool run's turns and tools (OpenAI form, lr_turn), shared with the Local runner.
require __DIR__ . '/../lib/localrunner.php';

api_headers();
[$root, $uid] = ai_script_open();
$op = query_str('op');
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
// OpenRouter's book keeps the model's name itself.
$modelName = static fn (string $name): string => $name;

if (!extension_loaded('openssl') || !extension_loaded('curl')) {
    api_fail(501, 'This server\'s PHP is missing "openssl" or "curl", which OpenRouter needs. The owner ticks both in cPanel > Select PHP Version > Extensions.');
}

switch ("$method $op") {
    case 'GET settings': {
        $s = or_settings($root, $uid);
        $l = ai_ledger_read($root, $uid, ai_month(), OR_BOOK);
        $model = $s['model'] !== '' ? or_model($root, $s['model']) : null;
        api_json([
            'hasKey' => $s['key'] !== null, 'hint' => $s['hint'], 'model' => $s['model'], 'modelName' => $model['name'] ?? $s['model'],
            'cap' => $s['cap'] / 100, 'spent' => ai_dollars(ai_ledger_total($l)), 'month' => ai_month(), 'maxOutput' => OR_MAX_OUTPUT,
        ]);
    }

    case 'GET models': {
        try {
            api_json(['models' => or_models($root)]);
        } catch (RuntimeException $e) {
            api_fail(502, $e->getMessage());
        }
    }

    case 'POST save': {
        $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
        ai_brake($root, $uid, 'or-save', 10, 'That is 10 changes in an hour. Wait a while, then try again.');
        $s = or_settings($root, $uid);
        $model = body_str($body, 'model');
        if ($model !== '' && (!or_model_id_ok($model) || or_model($root, $model) === null)) {
            api_fail(400, 'Choose one of the models in the list.');
        }
        $cap = ai_cap_cents($body);
        $key = trim(body_str($body, 'key'));
        $sealed = $s['key'];
        $hint = $s['hint'];
        if ($key !== '') {
            if (!or_key_shape_ok($key)) {
                api_fail(400, 'That does not look like an OpenRouter key: they start with "sk-or-". Copy it again from openrouter.ai > Keys.');
            }
            // OpenRouter's key check proves the key works before it is kept.
            try {
                $status = or_http()->get('key', ['headers' => ['Authorization' => 'Bearer ' . $key, 'Accept' => 'application/json']])->getStatusCode();
            } catch (Throwable) {
                $status = 0;
            }
            if ($status !== 200) {
                [$code, $words] = or_error_words($status);
                api_fail($code === 401 ? 400 : $code, $words);
            }
            try {
                $sealed = ai_seal($root, $uid, $key);
            } catch (AiSealKeyUnreadable|AiSealKeyDamaged $e) {
                api_fail(...ai_seal_key_answer($e));
            }
            $hint = substr($key, -4);
            auth_history_add($root, $uid, 'Saved an OpenRouter key (ending ' . $hint . ')');
        }
        or_save_settings($root, $uid, ['key' => $sealed, 'hint' => $hint, 'model' => $model, 'cap' => $cap, 'saved' => time()]);
        api_json(['ok' => true, 'hasKey' => $sealed !== null, 'hint' => $hint]);
    }

    case 'POST forget': {
        $s = or_settings($root, $uid);
        if ($s['key'] !== null) {
            auth_history_add($root, $uid, 'Removed the OpenRouter key (ending ' . $s['hint'] . ')');
        }
        or_save_settings($root, $uid, ['key' => null, 'hint' => '', 'model' => $s['model'], 'cap' => $s['cap'], 'saved' => time()]);
        api_json(['ok' => true]);
    }

    case 'GET log':
        ai_log_answer(ai_ledger_read($root, $uid, ai_month(), OR_BOOK), or_settings($root, $uid)['cap'], $modelName);

    case 'POST chat':
        break;

    default:
        api_fail(400, 'Unknown request.');
}

// ---- A conversation turn, streamed ----
$body = api_body_limited(AI_MAX_INPUT_CHARS * 4 + 262144, 'That is more text than one request may carry (about 400,000 letters). Send a shorter part.');
$toolRun = isset($body['tools']);
$tools = null;
$toolChoice = null;
if ($toolRun) {
    // No pictures on this route: not every model reads them, and nothing says which.
    foreach (is_array($body['messages'] ?? null) ? $body['messages'] : [] as $m) {
        if (is_array($m) && is_array($m['content'] ?? null)) {
            api_fail(400, 'The conversation was not in the expected form. Start a new chat and try again.');
        }
    }
    [$messages, $tools, $toolChoice] = lr_turn($body);
    // Counted into the cost set aside: the turns and the definitions as they are sent.
    $bytes = strlen((string) json_encode($messages, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)) + strlen((string) json_encode($tools)) + 1200;
} else {
    [$messages, $bytes] = ai_turn_messages($body);
    $messages = array_merge([['role' => 'system', 'content' => 'You are the AI inside TOMLIN OS, a person\'s own web desktop. Answer plainly and helpfully. Keep answers short unless asked for more. When asked to summarise or rewrite, reply with only the result.']], $messages);
}
unset($body);

$s = or_settings($root, $uid);
try {
    $key = $s['key'] !== null ? ai_open($root, $uid, $s['key']) : null;
} catch (AiSealKeyUnreadable|AiSealKeyDamaged $e) {
    api_fail(...ai_seal_key_answer($e));
}
if ($key === null) {
    api_fail(409, $s['key'] === null ? 'No OpenRouter key is saved. Add yours in Settings > AI.' : 'The saved key can no longer be read on this server (it was moved or restored from elsewhere). Save your key again.', ['setup' => true]);
}
$model = $s['model'] !== '' ? or_model($root, $s['model']) : null;
if ($model === null) {
    api_fail(409, 'Choose an OpenRouter model in Settings > AI first.', ['setup' => true]);
}
ai_brake($root, $uid, 'or-chat', 120, 'That is 120 questions in an hour. Wait a few minutes, then carry on.');
$worst = or_worst_micro($model, $bytes);
$reserve = ai_reserve_or_refuse($root, $uid, $s['cap'], $worst, OR_BOOK, $modelName, static fn (int $spent): string => sprintf('This could pass your monthly OpenRouter limit of $%.2f (spent $%.2f so far this month; one answer from %s can cost up to $%.2f). Raise the limit in Settings > AI, choose a cheaper model, or wait until next month.', $s['cap'] / 100, $spent / 1e6, $model['name'], $worst / 1e6));

$lines = new AiAnswerLines();
$said = '';
$estimated = false;
// Every second of a quiet stretch (a wait for OpenRouter to begin, a model thinking, its "processing" comments): an
// empty line, so a closed tab (Stop) shows here too; AiStreamingBody then marks itself stopped, read below (or, before
// OpenRouter began, the request is cut off with AiPageGone).
$pulse = $lines->pulse(...);
$note = '';
$r = ['in' => 0, 'out' => 0, 'cost' => null, 'stop' => '', 'error' => null, 'aborted' => false, 'done' => false];
// True once OpenRouter took the request: from then on the model may have read the question and charged for it.
$taken = false;
try {
    $res = or_http()->post('chat/completions', [
        'headers' => ['Authorization' => 'Bearer ' . $key, 'Content-Type' => 'application/json', 'Accept' => 'text/event-stream'],
        'json' => [
            'model' => $model['id'],
            'max_tokens' => OR_MAX_OUTPUT,
            'stream' => true,
            // The tokens and OpenRouter's own cost in the last message, so what is booked is what was charged.
            'usage' => ['include' => true],
            'messages' => $messages,
        ] + ($tools !== null ? ['tools' => $tools] + ($toolChoice !== null ? ['tool_choice' => $toolChoice] : []) : []),
        'stream' => true,
        'read_timeout' => AI_PULSE,
    ] + ai_stream_options($pulse));
    unset($key);
    $status = $res->getStatusCode();
    if ($status !== 200) {
        // Refused before any work: nothing was charged.
        [$code, $words] = or_error_words($status);
        ai_book($root, $uid, $reserve, ['model' => $model['name'], 'in' => 0, 'out' => 0, 'cost' => 0, 'note' => 'refused (' . $status . ')'], null, OR_BOOK);
        // Many models take no tools, and OpenRouter then refuses the request: said, so the page can ask without them.
        $extra = [];
        if ($toolRun && ($status === 404 || $status === 400)) {
            $words = 'OpenRouter could not send this model the tools (many models take none). Untick Use tools, or choose another model.';
            $extra = ['noTools' => true];
        }
        if (!$lines->started) {
            api_fail($code, $words, $extra);
        }
        // Empty lines were sent while OpenRouter had not answered yet: the answer has begun, so the refusal is a line.
        $lines->emit(['error' => $words]);
        exit;
    }
    $taken = true;
    // Read as it arrives (AiStreamingBody), so the page sees each piece as it comes and Stop ends the request there.
    $body = new AiStreamingBody($res->getBody(), $pulse);
    $r = or_read_stream($body, static function (string $t) use ($lines, &$said): void {
        $lines->emit(['t' => $t]);
        $said .= $t;
    }, static fn (): bool => (bool) connection_aborted(), !$toolRun ? null : static function (array $piece) use ($lines, &$said): void {
        $lines->emit(['tc' => $piece]);
        $said .= ($piece['name'] ?? '') . ($piece['args'] ?? '');
    });
    // Stopped during a quiet stretch: the body then read as ended.
    $r['aborted'] = $r['aborted'] || $body->stopped;
    if ($r['aborted']) {
        $note = 'stopped';
        // Hung up on OpenRouter now, not at the end of the script: it stops writing (and charging for) the answer.
        $res->getBody()->close();
    }
    if ($r['error'] !== null) {
        $note = 'broke off';
        $lines->emit(['error' => or_error_words($r['error']['code'])[1]]);
    } elseif (!$r['aborted'] && !$r['done'] && $r['stop'] === '') {
        // No reason to stop, no count and no closing "[DONE]": the connection dropped part way, so what came is
        // marked as a part, never shown as a finished answer.
        $note = 'broke off';
        $lines->emit(['error' => 'The connection to OpenRouter broke off before the answer finished. The part that came is shown.']);
    }
} catch (AiPageGone) {
    // The page went while OpenRouter had not begun its answer: the request was cut off there, and is booked below as
    // any stop before a count came is (at the most it could have cost).
    unset($key);
    $note = 'stopped';
} catch (Throwable $e) {
    unset($key);
    error_log('TOMLIN OS OpenRouter: ' . get_class($e));
    if (!$lines->started || !$taken) {
        // Not reached: nothing was charged. Reached, then lost before any words: the question may have been read and
        // charged, so it is booked at the most it could have cost, never at nothing.
        ai_book($root, $uid, $reserve, ['model' => $model['name'], 'in' => 0, 'out' => 0, 'cost' => $taken ? $worst : 0, 'note' => $taken ? 'broke off before any words: booked at the most it could cost' : 'could not reach OpenRouter'], null, OR_BOOK);
        if (!$lines->started) {
            api_fail(...or_error_words(0));
        }
        // Not reached, after empty lines were sent while it was tried: said as a line.
        $lines->emit(['error' => or_error_words(0)[1]]);
        exit;
    }
    $note = 'broke off';
    $lines->emit(['error' => or_error_words(0)[1]]);
}
if ($r['out'] === 0 && $said !== '') {
    // The final count never came: the words received stand in for it, counted at the most they could be (never past a
    // full answer, what the reserve set aside), and the question as the reserve counted it.
    $r['out'] = min(OR_MAX_OUTPUT, ai_tokens_at_most($said) + 1);
    $r['in'] = $r['in'] ?: intdiv($bytes, 2) + 200;
    $note = trim($note . ', estimated', ', ');
    $estimated = true;
}
unset($said);
// OpenRouter's own figure when it sent one; otherwise worked out from the list prices.
// A cost or count that could not be read (-1) is booked by ai_book at the most the request could cost.
$cost = $r['cost'] !== null ? ($r['cost'] < 0 ? -1 : ai_micro_ceil(min(1e15, $r['cost'] * 1e6))) : or_cost_micro($model, $r['in'], $r['out']);
if ($r['cost'] === null && $r['in'] === 0 && $r['out'] === 0) {
    // No count came and no words either: a model that only "thought", or a stream that broke off or simply ended
    // after the model had read the question. Booked at the most it could have cost, never at nothing, so the monthly
    // cap still holds.
    $cost = $worst;
    $note = trim($note . ', no count sent: booked at the most it could cost', ', ');
}
$r['in'] = max(0, $r['in']);
$r['out'] = max(0, $r['out']);
$cost = ai_book_after($root, $uid, $reserve, ['model' => $model['name'], 'in' => $r['in'], 'out' => $r['out'], 'cost' => $cost, 'note' => $note ?: ($r['stop'] === 'length' ? 'cut at the length limit' : ''), 'worst' => $worst] + ($estimated ? ['est' => true] : []), OR_BOOK);
$lines->finish($cost, $root, $uid, OR_BOOK, $s['cap'], $model['name'], $r['in'], $r['out'], $r['stop'] === 'length' ? 'max_tokens' : $r['stop']);
