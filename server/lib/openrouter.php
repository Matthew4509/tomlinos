<?php
// "Your own OpenRouter key": one key for hundreds of AI models from many makers (openrouter.ai), paid from the
// person's own OpenRouter credit. The same rules as the Claude key (the sealing and cost book both share, lib/aibook.php):
// the key is kept sealed on this server and never sent back; a monthly limit the person sets is checked before each
// answer (the most it could cost is set aside, then what it did cost is booked); the cost log keeps numbers, never what
// was said. OpenRouter reports each answer's cost itself, so that is what is booked.
declare(strict_types=1);

require_once __DIR__ . '/aibook.php';
require_once __DIR__ . '/aistream.php';

const OR_BASE = 'https://openrouter.ai/api/v1';
const OR_BOOK = 'or-cost';
/** The longest answer asked for (tokens), and what the limit check assumes an answer could use. */
const OR_MAX_OUTPUT = 8000;
const OR_MODELS_TTL = 86400;
const OR_MODELS_MAX_BYTES = 12 * 1024 * 1024;
/** The highest price per million tokens taken from the list (a million dollars a token): a price past it is held at it. */
const OR_PRICE_MAX = 1e12;

/** What an OpenRouter key looks like ("sk-or-v1-..."). Checked before it is ever sent anywhere. */
function or_key_shape_ok(string $key): bool
{
    return (bool) preg_match('/^sk-or-[A-Za-z0-9_-]{20,300}$/', $key);
}

/** A model id as OpenRouter writes them ("maker/model", sometimes with ":free" and the like). */
function or_model_id_ok(string $id): bool
{
    return (bool) preg_match('#^[a-z0-9][a-z0-9._-]{0,60}/[A-Za-z0-9._:-]{1,100}$#', $id);
}

/** @return array{key: ?string, hint: string, model: string, cap: int, saved: int} (cap in cents; key still sealed) */
function or_settings(string $dataDir, string $userId): array
{
    $s = auth_read_json(ai_user_file($dataDir, $userId, 'openrouter'), []);
    $model = (string) ($s['model'] ?? '');

    return [
        'key' => is_string($s['key'] ?? null) ? $s['key'] : null,
        'hint' => (string) ($s['hint'] ?? ''),
        'model' => or_model_id_ok($model) ? $model : '',
        'cap' => max(0, min(AI_MAX_CAP_CENTS, (int) ($s['cap'] ?? AI_DEFAULT_CAP_CENTS))),
        'saved' => (int) ($s['saved'] ?? 0),
    ];
}

function or_save_settings(string $dataDir, string $userId, array $s): void
{
    auth_write_json(ai_user_file($dataDir, $userId, 'openrouter'), $s);
    @chmod(ai_user_file($dataDir, $userId, 'openrouter'), 0600);
}

/**
 * The HTTP client: the address is fixed, HTTPS only, no redirects, firm time limits. The tests may point it at a
 * stand-in on this computer, through an environment variable only, and only at a 127.0.0.1 address.
 */
function or_http(): GuzzleHttp\Client
{
    $test = (string) getenv('DESKTOP_OR_TEST_URL');
    $local = (bool) preg_match('#^http://127\.0\.0\.1:\d{2,5}$#', $test);
    // Set but not a stand-in address: stop, rather than quietly send test traffic and keys to the real service.
    if ($test !== '' && !$local) {
        throw new RuntimeException('DESKTOP_OR_TEST_URL is set but is not an address on this computer (http://127.0.0.1:<port>), so nothing is sent.');
    }
    $cafile = (string) ini_get('openssl.cafile');

    return new GuzzleHttp\Client([
        'base_uri' => ($local ? $test . '/api/v1' : OR_BASE) . '/',
        'connect_timeout' => 10,
        'timeout' => 240,
        'read_timeout' => 120,
        'allow_redirects' => false,
        'http_errors' => false,
        'verify' => $cafile !== '' && is_file($cafile) ? $cafile : true,
        'curl' => defined('CURLOPT_PROTOCOLS') ? [CURLOPT_PROTOCOLS => $local ? CURLPROTO_HTTP : CURLPROTO_HTTPS] : [],
    ]);
}

/**
 * Price per million tokens, from OpenRouter's price per token (a string); null when it is not a fixed price (not a
 * number, below nothing, or too large to write down). A price past OR_PRICE_MAX is held at it: still far past any cap.
 */
function or_per_million(mixed $perToken): ?float
{
    if (!is_numeric($perToken)) {
        return null;
    }
    $v = (float) $perToken * 1e6;

    return !is_finite($v) || $v < 0 ? null : round(min($v, OR_PRICE_MAX), 4);
}

/** A price as kept in the model list: a finite figure from 0 up. Anything else (a damaged list) counts as infinite, so the cost is held at the ceiling, never read as $0. */
function or_price(mixed $v): float
{
    return (is_int($v) || is_float($v)) && is_finite((float) $v) && $v >= 0 ? (float) $v : INF;
}

/**
 * The models OpenRouter offers, with their prices (US dollars per million tokens), read from its public list at most
 * once a day and kept beside the settings. Models without a fixed price (the automatic router) are left out, as the
 * limit check needs to know the most an answer could cost.
 * @return list<array{id: string, name: string, in: float, out: float, context: int}>
 */
function or_models(string $dataDir, bool $fresh = false): array
{
    $cache = ai_dir($dataDir) . '/openrouter-models.json';
    // The kept list is only a copy of OpenRouter's public one: one that cannot be read just now (or is damaged) is
    // read again from OpenRouter, never a stop for every OpenRouter question.
    try {
        $kept = auth_read_json($cache, []);
    } catch (Throwable) {
        $kept = [];
    }
    // A list kept before the fees were read carries none, so it is read again rather than trusted.
    if (is_array($kept['models'] ?? null) && $kept['models'] && !array_key_exists('call', $kept['models'][0])) {
        $kept = [];
    }
    if (!$fresh && is_array($kept['models'] ?? null) && time() - (int) ($kept['at'] ?? 0) < OR_MODELS_TTL) {
        return $kept['models'];
    }
    try {
        $res = or_http()->get('models', ['headers' => ['Accept' => 'application/json']]);
        $body = (string) $res->getBody()->read(OR_MODELS_MAX_BYTES);
        $data = $res->getStatusCode() === 200 ? json_decode($body, true) : null;
    } catch (Throwable) {
        $data = null;
    }
    if (!is_array($data['data'] ?? null)) {
        if (is_array($kept['models'] ?? null)) {
            return $kept['models'];
        }
        throw new RuntimeException('OpenRouter\'s list of models could not be read just now. Try again in a minute.');
    }
    $models = [];
    foreach ($data['data'] as $m) {
        $id = is_array($m) ? (string) ($m['id'] ?? '') : '';
        $in = or_per_million($m['pricing']['prompt'] ?? null);
        $out = or_per_million($m['pricing']['completion'] ?? null);
        if (!or_model_id_ok($id) || $in === null || $out === null) {
            continue;
        }
        // Fees charged on top of the tokens: per request, per image or web search, and per "reasoning" token. A fee that
        // is there but cannot be read leaves the model out, as the limit check could not count it.
        $fees = or_fees(is_array($m['pricing'] ?? null) ? $m['pricing'] : []);
        if ($fees === null) {
            continue;
        }
        $name = trim(preg_replace('/\s+/', ' ', (string) ($m['name'] ?? $id)) ?? $id);
        $models[] = ['id' => $id, 'name' => (function_exists('mb_substr') ? mb_substr($name !== '' ? $name : $id, 0, 120) : substr($name !== '' ? $name : $id, 0, 120)), 'in' => $in, 'out' => $out, 'context' => max(0, (int) ($m['context_length'] ?? 0))] + $fees;
    }
    usort($models, static fn ($a, $b) => strcasecmp($a['name'], $b['name']));
    // A list that cannot be kept (a full disk, the file held by another program) is still used: it is read again from
    // OpenRouter next time.
    try {
        auth_write_json($cache, ['at' => time(), 'models' => $models]);
    } catch (Throwable $e) {
        error_log('TOMLIN OS: OpenRouter\'s model list could not be kept (' . $e->getMessage() . ')');
    }

    return $models;
}

/** One model's prices, or null when it is not in the list. */
function or_model(string $dataDir, string $id): ?array
{
    foreach (or_models($dataDir) as $m) {
        if ($m['id'] === $id) {
            return $m;
        }
    }

    return null;
}

/**
 * The fees beside the token prices, from OpenRouter's pricing: "call" is what one request costs on top of its tokens
 * (the per-request fee, and one image and one web search where those are priced), in millionths of a dollar;
 * "reason" is the price per million "reasoning" tokens. Null when a fee is there but is not a plain number.
 * @return array{call: int, reason: float}|null
 */
function or_fees(array $pricing): ?array
{
    $call = 0.0;
    foreach (['request', 'image', 'web_search'] as $field) {
        if (!isset($pricing[$field]) || $pricing[$field] === '' || $pricing[$field] === '0') {
            continue;
        }
        if (!is_numeric($pricing[$field]) || !is_finite((float) $pricing[$field]) || (float) $pricing[$field] < 0) {
            return null;
        }
        $call += (float) $pricing[$field] * 1e6;
    }
    if (!is_finite($call)) {
        return null;
    }
    $reason = 0.0;
    if (isset($pricing['internal_reasoning']) && $pricing['internal_reasoning'] !== '' && $pricing['internal_reasoning'] !== '0') {
        $reason = or_per_million($pricing['internal_reasoning']);
        if ($reason === null) {
            return null;
        }
    }

    return ['call' => ai_micro_ceil($call), 'reason' => $reason];
}

/**
 * Cost in millionths of a dollar from token counts and prices per million tokens, with the per-request fee: worked out
 * in floating point and held at AI_COST_CEILING, so it can never wrap round. -1 when a count is below nothing (one that
 * could not be read): ai_book books that at the most the request could cost.
 */
function or_cost_micro(array $model, int $in, int $out): int
{
    if ($in < 0 || $out < 0) {
        return -1;
    }

    return ai_micro_ceil((float) $in * or_price($model['in'] ?? null) + (float) $out * or_price($model['out'] ?? null) + or_price($model['call'] ?? 0));
}

/**
 * The most a request could cost: input counted generously, a token for every 2 bytes (Chinese, Japanese and Korean run
 * to about one letter, 3 bytes, a token), plus a full answer, the per-request fees, and a full answer's worth of
 * "reasoning" tokens where the model prices those apart.
 */
function or_worst_micro(array $model, int $inputBytes): int
{
    return ai_micro_ceil((float) or_cost_micro($model, intdiv(max(0, $inputBytes), 2) + 200, OR_MAX_OUTPUT) + OR_MAX_OUTPUT * or_price($model['reason'] ?? 0));
}

/** Plain words for an OpenRouter refusal. Never includes the key or the raw reply. */
function or_error_words(int $status, string $message = ''): array
{
    return match (true) {
        $status === 401 => [401, 'OpenRouter refused the key. It may have been deleted or mistyped: make a new one at openrouter.ai > Keys and save it here again.'],
        $status === 402 => [402, 'OpenRouter says the account behind this key has no credit left. Add credit at openrouter.ai > Credits.'],
        $status === 403 => [403, 'OpenRouter or the model\'s maker declined that request.'],
        $status === 404 => [404, 'OpenRouter does not have that model (any more). Choose another in Settings > AI.'],
        $status === 408, $status === 504 => [504, 'The model took too long to answer. Try again, or ask for a shorter answer.'],
        $status === 429 => [429, 'OpenRouter is limiting how fast this key can be used. Wait a minute, then try again.'],
        $status === 400 => [400, 'OpenRouter could not take that request (it may be too long for this model). Try shorter text.'],
        $status === 502, $status === 503 => [503, 'The model is not answering just now. Try again in a minute, or choose another model.'],
        $status === 0 => [502, 'This server could not reach OpenRouter. Check the server\'s internet connection, then try again.'],
        default => [502, 'Talking to OpenRouter went wrong (answer ' . $status . '). Try again in a minute.'],
    };
}

/**
 * Reads an OpenRouter stream (server-sent events), calling $onText for each piece of the answer. Returns what the
 * last message said: token counts, OpenRouter's own cost (US dollars), why it stopped, and any error it reported.
 * 'done' is true only when the closing "[DONE]" came: a stream that simply ends without it was cut off on the way.
 * $onCall (a tool run only): each piece of a tool call as it comes ({i, id?, name?, args?}), at most 32 calls and
 * 256 KB of arguments; the call's name and id are checked as the Local runner's are.
 * @return array{in: int, out: int, cost: ?float, stop: string, error: ?array{code: int, message: string}, aborted: bool, done: bool}
 */
function or_read_stream(Psr\Http\Message\StreamInterface $body, callable $onText, callable $shouldStop, ?callable $onCall = null): array
{
    $r = ['in' => 0, 'out' => 0, 'cost' => null, 'stop' => '', 'error' => null, 'aborted' => false, 'done' => false];
    $buffer = '';
    $callBytes = 0;
    while (!$body->eof()) {
        $buffer .= $body->read(8192);
        while (($nl = strpos($buffer, "\n")) !== false) {
            $line = rtrim(substr($buffer, 0, $nl), "\r");
            $buffer = substr($buffer, $nl + 1);
            // ": OPENROUTER PROCESSING" and other comments keep the connection open; they carry nothing.
            if (!str_starts_with($line, 'data:')) {
                continue;
            }
            $data = trim(substr($line, 5));
            if ($data === '[DONE]') {
                $r['done'] = true;

                return $r;
            }
            $j = json_decode($data, true);
            if (!is_array($j)) {
                continue;
            }
            if (is_array($j['error'] ?? null)) {
                $r['error'] = ['code' => (int) ($j['error']['code'] ?? 0), 'message' => (string) ($j['error']['message'] ?? '')];
            }
            $text = $j['choices'][0]['delta']['content'] ?? null;
            if (is_string($text) && $text !== '') {
                $onText($text);
                // Asked after each piece, as each is sent on as it comes: a closed tab (Stop) shows at the next one.
                if ($shouldStop()) {
                    $r['aborted'] = true;

                    return $r;
                }
            }
            $calls = $j['choices'][0]['delta']['tool_calls'] ?? null;
            foreach ($onCall !== null && is_array($calls) ? $calls : [] as $c) {
                $i = is_array($c) && is_int($c['index'] ?? null) ? $c['index'] : 0;
                if (!is_array($c) || $i < 0 || $i >= 32) {
                    continue;
                }
                $piece = ['i' => $i];
                if (is_string($c['id'] ?? null) && preg_match('/^[A-Za-z0-9_.:-]{1,80}$/D', $c['id'])) {
                    $piece['id'] = $c['id'];
                }
                $f = is_array($c['function'] ?? null) ? $c['function'] : [];
                if (is_string($f['name'] ?? null) && preg_match('/^[A-Za-z0-9_.-]{1,64}$/D', $f['name'])) {
                    $piece['name'] = $f['name'];
                }
                if (is_string($f['arguments'] ?? null) && $f['arguments'] !== '' && $callBytes + strlen($f['arguments']) <= 262144) {
                    $callBytes += strlen($f['arguments']);
                    $piece['args'] = $f['arguments'];
                }
                if (count($piece) > 1) {
                    $onCall($piece);
                    if ($shouldStop()) {
                        $r['aborted'] = true;

                        return $r;
                    }
                }
            }
            $stop = $j['choices'][0]['finish_reason'] ?? null;
            if (is_string($stop)) {
                $r['stop'] = $stop;
            }
            if (is_array($j['usage'] ?? null)) {
                // A count or cost below nothing or past any number (a refund, a fault at OpenRouter) must never lower
                // the month's spending and so lift the cap: it is passed on as -1, and ai_book books that at the most
                // the request could cost.
                $r['in'] = ai_tokens($j['usage']['prompt_tokens'] ?? 0) ?? -1;
                $r['out'] = ai_tokens($j['usage']['completion_tokens'] ?? 0) ?? -1;
                $cost = $j['usage']['cost'] ?? null;
                $r['cost'] = is_numeric($cost) ? (is_finite((float) $cost) && (float) $cost >= 0 ? (float) $cost : -1.0) : null;
            }
        }
    }

    return $r;
}
