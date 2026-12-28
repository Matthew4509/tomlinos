<?php
// "Your own Claude key", set in Settings > AI and used in Chat > Agents (see lib/claude.php for the rules).
//   GET  op=settings  whether a key is saved (its last four characters only), the model, the monthly cap, spent so far
//   POST op=save      {key?, model, cap}  a new key is tried with Anthropic (a free call) before it is kept
//   POST op=forget    removes the key (the cost log stays)
//   GET  op=log       this month's cost log: time, model, tokens, cost (never what was said)
//   POST op=chat      {messages: [{role, content}]}  streams the answer back as lines of JSON:
//                     {"t": "text"} while it writes, then {"done": true, ...tokens and cost} or {"error": "..."}
//                     A step of a tool run also sends {tools, system, tool_choice?} and Claude-form turns; each block
//                     Claude finishes then comes back as {"block": {...}} (its tool calls among them). The server only
//                     carries them: the page's own harness runs the tools, on the person's card.
// Signed-in people only; each person uses their OWN key and their own cap.
declare(strict_types=1);

require __DIR__ . '/../lib/http.php';
require __DIR__ . '/../lib/auth.php';
require __DIR__ . '/../lib/outbound.php';
require __DIR__ . '/../lib/claude.php';
require __DIR__ . '/../lib/aiturn.php';
// The checks of a tool's name, a call's id and a tool's schema, shared with the Local runner.
require __DIR__ . '/../lib/localrunner.php';

/** The most letters of the harness's own instructions sent with a tool run. */
const AI_MAX_SYSTEM = 20_000;
const AI_SYSTEM = 'You are the AI inside TOMLIN OS, a person\'s own web desktop. Answer plainly and helpfully. Keep answers short unless asked for more. When asked to summarise or rewrite, reply with only the result.';

api_headers();
[$root, $uid] = ai_script_open();
$op = query_str('op');
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$modelName = static fn (string $id): string => AI_MODELS[$id]['name'] ?? $id;

if (!extension_loaded('openssl')) {
    api_fail(501, 'This server has no secure-connection support (the PHP extension "openssl"), so it cannot keep a key or reach Anthropic. The owner ticks "openssl" in cPanel > Select PHP Version > Extensions.');
}

switch ("$method $op") {
    case 'GET settings': {
        $s = ai_settings($root, $uid);
        $l = ai_ledger_read($root, $uid, ai_month());
        $models = [];
        foreach (AI_MODELS as $id => $m) {
            $models[] = ['id' => $id, 'name' => $m['name'], 'in' => $m['in'], 'out' => $m['out'], 'note' => $m['note']];
        }
        api_json([
            'hasKey' => $s['key'] !== null, 'hint' => $s['hint'], 'model' => $s['model'], 'models' => $models,
            'cap' => $s['cap'] / 100, 'spent' => ai_dollars(ai_ledger_total($l)), 'month' => ai_month(), 'maxOutput' => AI_MAX_OUTPUT,
        ]);
    }

    case 'POST save': {
        $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
        ai_brake($root, $uid, 'ai-save', 10, 'That is 10 changes in an hour. Wait a while, then try again.');
        $s = ai_settings($root, $uid);
        $model = body_str($body, 'model');
        if (!isset(AI_MODELS[$model])) {
            api_fail(400, 'Choose one of the models in the list.');
        }
        $cap = ai_cap_cents($body);
        $key = trim(body_str($body, 'key'));
        $sealed = $s['key'];
        $hint = $s['hint'];
        if ($key !== '') {
            if (!ai_key_shape_ok($key)) {
                api_fail(400, 'That does not look like an Anthropic API key: they start with "sk-ant-". Copy it again from console.anthropic.com > API keys.');
            }
            // A free call proves the key works before it is kept (listing models costs nothing).
            try {
                ai_client($key)->models->list(limit: 1);
            } catch (Throwable $e) {
                [$status, $words] = ai_error_words($e);
                api_fail($status === 401 ? 400 : $status, $words);
            }
            try {
                $sealed = ai_seal($root, $uid, $key);
            } catch (AiSealKeyUnreadable|AiSealKeyDamaged $e) {
                api_fail(...ai_seal_key_answer($e));
            }
            $hint = substr($key, -4);
            auth_history_add($root, $uid, 'Saved a Claude API key (ending ' . $hint . ')');
        }
        ai_save_settings($root, $uid, ['key' => $sealed, 'hint' => $hint, 'model' => $model, 'cap' => $cap, 'saved' => time()]);
        api_json(['ok' => true, 'hasKey' => $sealed !== null, 'hint' => $hint]);
    }

    case 'POST forget': {
        $s = ai_settings($root, $uid);
        if ($s['key'] !== null) {
            auth_history_add($root, $uid, 'Removed the Claude API key (ending ' . $s['hint'] . ')');
        }
        ai_save_settings($root, $uid, ['key' => null, 'hint' => '', 'model' => $s['model'], 'cap' => $s['cap'], 'saved' => time()]);
        api_json(['ok' => true]);
    }

    case 'GET log':
        ai_log_answer(ai_ledger_read($root, $uid, ai_month()), ai_settings($root, $uid)['cap'], $modelName);

    case 'POST chat':
        break;

    default:
        api_fail(400, 'Unknown request.');
}

// ---- A conversation turn, streamed ----
$body = api_body_limited(AI_MAX_INPUT_CHARS * 4 + 262144 + AI_PICTURES_PER_TURN * (AI_PICTURE_MAX_BASE64 + 64), 'That is more text than one request may carry (about 400,000 letters). Send a shorter part.');
$toolRun = isset($body['tools']);
$system = AI_SYSTEM;
$toolParams = [];
if ($toolRun) {
    // A tool run's step: its turns may hold pictures (view_image), checked as ever by aipicture.php.
    [$messages, $bytes] = ai_turn_messages($body, true, true);
    [$tools, $toolBytes] = ai_claude_tools($body['tools']);
    $rules = body_str($body, 'system');
    if (strlen($rules) > AI_MAX_SYSTEM) {
        api_fail(413, 'The instructions sent are too long.');
    }
    $system .= $rules !== '' ? "\n\n" . $rules : '';
    $choice = $body['tool_choice'] ?? 'auto';
    if ($choice !== 'auto' && $choice !== 'none') {
        api_fail(400, 'The tools sent were not in the expected form.');
    }
    $toolParams = ['tools' => $tools, 'toolChoice' => ['type' => $choice]];
    // Counted into the cost set aside: the definitions, the instructions, and about 600 tokens Claude adds for tool use.
    $bytes += $toolBytes + strlen($system) + 1200;
} else {
    [$messages, $bytes] = ai_turn_messages($body);
}
unset($body);

$s = ai_settings($root, $uid);
try {
    $key = $s['key'] !== null ? ai_open($root, $uid, $s['key']) : null;
} catch (AiSealKeyUnreadable|AiSealKeyDamaged $e) {
    api_fail(...ai_seal_key_answer($e));
}
if ($key === null) {
    api_fail(409, $s['key'] === null ? 'No Claude API key is saved. Add yours in Settings > AI.' : 'The saved key can no longer be read on this server (it was moved or restored from elsewhere). Save your key again.', ['setup' => true]);
}
ai_brake($root, $uid, 'ai-chat', 120, 'That is 120 questions in an hour. Wait a few minutes, then carry on.');
$model = $s['model'];
$worst = ai_worst_micro($model, $bytes);
$reserve = ai_reserve_or_refuse($root, $uid, $s['cap'], $worst, 'cost', $modelName, static fn (int $spent): string => sprintf('This could pass your monthly limit of $%.2f (spent $%.2f so far this month; one answer from %s can cost up to $%.2f). Raise the limit in the Claude settings, choose a cheaper model, or wait until next month.', $s['cap'] / 100, $spent / 1e6, AI_MODELS[$model]['name'], $worst / 1e6));

$lines = new AiAnswerLines();
$in = 0;
$out = 0;
$cacheWrite = 0;
$cacheRead = 0;
$stop = '';
$said = '';
$counted = false;
$estimated = false;
$note = '';
/** A tool run's block being written (null between blocks). */
$block = null;
// Every second of a quiet stretch (a wait for Anthropic to begin, a slow first word, its pings): an empty line, so a
// closed tab (Stop) shows here too, not only at the next words; the request to Anthropic then ends (AiStreamingBody, or
// AiPageGone before Anthropic began). The SDK has no body to mark, so the stop is noted here.
$pulse = static function () use ($lines, &$note): bool {
    if ($lines->pulse()) {
        $note = 'stopped';

        return true;
    }

    return false;
};
try {
    $stream = ai_client($key, $pulse)->messages->createStream(
        ...([
            'model' => $model,
            'maxTokens' => AI_MAX_OUTPUT,
            'system' => $system,
            'messages' => $messages,
        ] + $toolParams),
    );
    unset($key);
    foreach ($stream as $event) {
        if ($event instanceof Anthropic\Messages\RawMessageStartEvent) {
            // A count below nothing or past any number (a provider fault) is passed on as -1: the cost then cannot be
            // worked out, and ai_book books it at the most the request could cost, never at nothing.
            $u = $event->message->usage;
            $in = ai_tokens($u->inputTokens) ?? -1;
            $cacheWrite = ai_tokens($u->cacheCreationInputTokens ?? 0) ?? -1;
            $cacheRead = ai_tokens($u->cacheReadInputTokens ?? 0) ?? -1;
        } elseif ($toolRun && $event instanceof Anthropic\Messages\RawContentBlockStartEvent) {
            // A tool run sends each block back whole once it ends: Claude asks for its blocks again, unchanged.
            $b = $event->contentBlock;
            $block = match (true) {
                $b instanceof Anthropic\Messages\ToolUseBlock => ['type' => 'tool_use', 'id' => $b->id, 'name' => $b->name, 'json' => ''],
                $b instanceof Anthropic\Messages\ThinkingBlock => ['type' => 'thinking', 'thinking' => $b->thinking, 'signature' => $b->signature],
                $b instanceof Anthropic\Messages\RedactedThinkingBlock => ['type' => 'redacted_thinking', 'data' => $b->data],
                $b instanceof Anthropic\Messages\TextBlock => ['type' => 'text', 'text' => $b->text],
                default => null,
            };
        } elseif ($toolRun && $event instanceof Anthropic\Messages\RawContentBlockStopEvent) {
            if ($block !== null) {
                $lines->emit(['block' => $block]);
                $block = null;
            }
        } elseif ($toolRun && $block !== null && $event instanceof Anthropic\Messages\RawContentBlockDeltaEvent && !($event->delta instanceof Anthropic\Messages\TextDelta)) {
            $d = $event->delta;
            if ($d instanceof Anthropic\Messages\InputJSONDelta && $block['type'] === 'tool_use' && strlen($block['json']) <= 65536) {
                $block['json'] .= $d->partialJSON;
            } elseif ($d instanceof Anthropic\Messages\ThinkingDelta && $block['type'] === 'thinking') {
                $block['thinking'] .= $d->thinking;
            } elseif ($d instanceof Anthropic\Messages\SignatureDelta && $block['type'] === 'thinking') {
                $block['signature'] .= $d->signature;
            }
            if (connection_aborted()) {
                $note = 'stopped';
                break;
            }
        } elseif ($event instanceof Anthropic\Messages\RawContentBlockDeltaEvent && $event->delta instanceof Anthropic\Messages\TextDelta) {
            $lines->emit(['t' => $event->delta->text]);
            $said .= $event->delta->text;
            if (($block['type'] ?? '') === 'text') {
                $block['text'] .= $event->delta->text;
            }
            // Each piece is sent as it comes, so a closed tab (Stop) shows at the next one: the request to Anthropic
            // then ends there, and only what came is paid for.
            if (connection_aborted()) {
                $note = 'stopped';
                break;
            }
        } elseif ($event instanceof Anthropic\Messages\RawMessageDeltaEvent) {
            $out = ai_tokens($event->usage->outputTokens) ?? -1;
            $counted = true;
            $in = ($event->usage->inputTokens ?? null) === null ? $in : (ai_tokens($event->usage->inputTokens) ?? -1);
            $stop = (string) ($event->delta->stopReason ?? '');
        }
    }
    if ($note === 'stopped') {
        // Hung up on Anthropic now, not at the end of the script: it stops writing (and charging for) the answer.
        $stream->close();
    }
} catch (AiPageGone) {
    // The page went while Anthropic had not begun its answer (its headers had not come): the request was cut off
    // there, the pulse noted the stop, and it is booked below as any stop before the first words is.
    unset($key);
} catch (Throwable $e) {
    unset($key);
    [$status, $words] = ai_error_words($e);
    error_log('TOMLIN OS AI: ' . get_class($e) . ' status ' . $status);
    if ($in === 0 && $said === '') {
        // Refused before any work: Anthropic charges nothing for that. Said as an answer line once empty lines were sent
        // during a quiet stretch (the answer has begun, so it can no longer be a refusal).
        ai_book($root, $uid, $reserve, ['model' => $model, 'in' => 0, 'out' => 0, 'cost' => 0, 'note' => 'refused (' . $status . ')']);
        if (!$lines->started) {
            api_fail($status, $words);
        }
        $lines->emit(['error' => $words]);
        exit;
    }
    $note = 'broke off';
    $lines->emit(['error' => $words]);
}
if (!$counted && ($lines->started || $in > 0)) {
    // The final count never came (stopped, broke off, or the stream simply ended): the words received stand in for it,
    // counted at the most they could be, and never past a full answer (what the reserve set aside).
    if ($note === '') {
        $note = 'broke off';
        $lines->emit(['error' => 'The connection to Anthropic broke off before the answer finished. The part that came is shown.']);
    }
    // A tool run's calls and thinking are not in the words: it is counted as a full answer.
    $out = $toolRun ? AI_MAX_OUTPUT : min(AI_MAX_OUTPUT, ai_tokens_at_most($said) + 1);
    $in = $in ?: intdiv($bytes, 2) + 200;
    $note .= ', output estimated';
    $estimated = true;
}
unset($said);
$cost = ai_cost_micro($model, $in, $out, $cacheWrite, $cacheRead);
$inAll = max(0, $in) + max(0, $cacheWrite) + max(0, $cacheRead);
$out = max(0, $out);
$cost = ai_book_after($root, $uid, $reserve, ['model' => $model, 'in' => $inAll, 'out' => $out, 'cost' => $cost, 'note' => $note ?: ($stop === 'max_tokens' ? 'cut at the length limit' : ($stop === 'refusal' ? 'declined' : '')), 'worst' => $worst] + ($estimated ? ['est' => true] : []));
$lines->finish($cost, $root, $uid, 'cost', $s['cap'], AI_MODELS[$model]['name'], $inAll, $out, $stop);
