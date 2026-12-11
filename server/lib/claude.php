<?php
// "Your own Claude key" (Settings > AI, used in Chat > Agents). Claude only, through Anthropic's official PHP library: no custom or
// community code between a person's key and the AI.
//
// - Each person's key is kept on this server, sealed (AES-256-GCM with a key of its own in the accounts folder, bound
//   to the person's id), and never sent back to a browser: only its last four characters are shown.
// - Spending: a monthly cap each person sets. Before a request, the MOST it could cost is set aside against the cap;
//   when it ends, what it did cost is booked instead. Two requests at once cannot both slip under the cap.
// - The cost log keeps the time, model, tokens and cost of each request; never what was said.
declare(strict_types=1);

require_once __DIR__ . '/../vendor/autoload.php';

/**
 * The most tokens a text can have run to, for when no final count comes: a token for every 2 bytes, or one for every
 * Chinese, Japanese or Korean letter, whichever is more (the same measure as the cost reserve, never an undercount).
 */
function ai_tokens_at_most(string $t): int
{
    $cjk = @preg_match_all('/[\x{1100}-\x{11FF}\x{2E80}-\x{A4CF}\x{AC00}-\x{D7AF}\x{F900}-\x{FAFF}\x{FE30}-\x{FE4F}\x{FF00}-\x{FFEF}\x{20000}-\x{3FFFF}]/u', $t);

    return max(intdiv(strlen($t) + 1, 2), is_int($cjk) ? $cjk : 0);
}

/**
 * The models offered, with Anthropic's list prices in US dollars per million tokens (checked September 2026 on
 * platform.claude.com/docs/en/about-claude/pricing). Cache reads cost 0.1x input and 5-minute cache writes 1.25x.
 */
const AI_MODELS = [
    'claude-opus-5' => ['name' => 'Claude Opus 5', 'in' => 5.0, 'out' => 25.0, 'note' => 'the most capable'],
    'claude-sonnet-5' => ['name' => 'Claude Sonnet 5', 'in' => 2.0, 'out' => 10.0, 'note' => 'fast and capable, lower cost'],
    'claude-haiku-4-5' => ['name' => 'Claude Haiku 4.5', 'in' => 1.0, 'out' => 5.0, 'note' => 'quickest and cheapest, for simple jobs'],
];
const AI_DEFAULT_MODEL = 'claude-opus-5';
/** The longest answer asked for (tokens). Also what the cap check assumes an answer could use. */
const AI_MAX_OUTPUT = 8000;
/** The most text one request may carry (letters, all messages together): about 100,000 tokens. */
const AI_MAX_INPUT_CHARS = 400000;
const AI_DEFAULT_CAP_CENTS = 500;
const AI_MAX_CAP_CENTS = 100000;
/**
 * A set-aside older than this belongs to a request that died without booking (the host killed the script mid-answer,
 * after the AI had charged for it). It is NOT released: it stays counted against the cap as "unbooked", at the most the
 * request could have cost, since nobody knows what it did cost. Released, a host that kills long answers would let the
 * cap be passed again and again.
 */
const AI_RESERVE_TTL = 900;

/** A cost book that is there but damaged: the message is plain words for the person, with the way out. */
final class AiBookDamaged extends RuntimeException
{
}

/**
 * For the AI request scripts: a damaged cost book is answered in words (409) rather than an empty 500. Anything else
 * goes on as an uncaught error would: logged, and a 500.
 */
function ai_answer_damaged_books(): void
{
    set_exception_handler(static function (Throwable $e): void {
        if ($e instanceof AiBookDamaged) {
            if (headers_sent()) {
                echo json_encode(['error' => $e->getMessage()]), "\n";
                exit;
            }
            api_fail(409, $e->getMessage());
        }
        error_log('PHP Fatal error:  Uncaught ' . $e);
        if (!headers_sent()) {
            http_response_code(500);
        }
    });
}

/** The folder for the people's AI settings and cost logs. */
function ai_dir(string $dataDir): string
{
    $dir = auth_dir($dataDir) . '/ai';
    if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) {
        throw new RuntimeException('the AI settings folder cannot be created');
    }

    return $dir;
}

function ai_user_file(string $dataDir, string $userId, string $what): string
{
    if (!preg_match('/^[A-Za-z0-9_-]{1,64}$/', $userId)) {
        throw new RuntimeException('a person id is not in the expected form');
    }

    return ai_dir($dataDir) . '/' . $userId . '-' . $what . '.json';
}

/** The server's own sealing key for API keys, made once (like the accounts pepper). */
function ai_seal_key(string $dataDir): string
{
    $path = auth_dir($dataDir) . '/ai-seal.key';
    $read = static function () use ($path): ?string {
        $hex = @file_get_contents($path);

        return $hex !== false && strlen($hex) === 64 && ctype_xdigit($hex) ? (string) hex2bin($hex) : null;
    };

    return $read() ?? auth_locked($dataDir, static function () use ($path, $read): string {
        $again = $read();
        if ($again !== null) {
            return $again;
        }
        $fresh = random_bytes(32);
        if (file_put_contents($path, bin2hex($fresh), LOCK_EX) !== 64) {
            throw new RuntimeException('the AI sealing key cannot be written');
        }
        @chmod($path, 0600);

        return $fresh;
    });
}

function ai_seal(string $dataDir, string $userId, string $plain): string
{
    $iv = random_bytes(12);
    $tag = '';
    $sealed = openssl_encrypt($plain, 'aes-256-gcm', ai_seal_key($dataDir), OPENSSL_RAW_DATA, $iv, $tag, 'tomlinos-ai:' . $userId, 16);
    if ($sealed === false) {
        throw new RuntimeException('the key could not be sealed');
    }

    return base64_encode($iv . $tag . $sealed);
}

/** The key, or null when the sealed text is damaged, belongs to someone else, or the sealing key changed. */
function ai_open(string $dataDir, string $userId, string $sealed): ?string
{
    $raw = base64_decode($sealed, true);
    if ($raw === false || strlen($raw) < 29) {
        return null;
    }
    $plain = openssl_decrypt(substr($raw, 28), 'aes-256-gcm', ai_seal_key($dataDir), OPENSSL_RAW_DATA, substr($raw, 0, 12), substr($raw, 12, 16), 'tomlinos-ai:' . $userId);

    return $plain === false ? null : $plain;
}

/** What an Anthropic API key looks like. Checked before it is ever sent anywhere. */
function ai_key_shape_ok(string $key): bool
{
    return (bool) preg_match('/^sk-ant-[A-Za-z0-9_-]{20,300}$/', $key);
}

/** @return array{key: ?string, hint: string, model: string, cap: int, saved: int} (cap in cents; key still sealed) */
function ai_settings(string $dataDir, string $userId): array
{
    $s = auth_read_json(ai_user_file($dataDir, $userId, 'settings'), []);
    $model = (string) ($s['model'] ?? '');

    return [
        'key' => is_string($s['key'] ?? null) ? $s['key'] : null,
        'hint' => (string) ($s['hint'] ?? ''),
        'model' => isset(AI_MODELS[$model]) ? $model : AI_DEFAULT_MODEL,
        'cap' => max(0, min(AI_MAX_CAP_CENTS, (int) ($s['cap'] ?? AI_DEFAULT_CAP_CENTS))),
        'saved' => (int) ($s['saved'] ?? 0),
    ];
}

function ai_save_settings(string $dataDir, string $userId, array $s): void
{
    auth_write_json(ai_user_file($dataDir, $userId, 'settings'), $s);
    @chmod(ai_user_file($dataDir, $userId, 'settings'), 0600);
}

/** Cost in millionths of a dollar (whole numbers: no rounding drift in the totals). */
function ai_cost_micro(string $model, int $in, int $out, int $cacheWrite = 0, int $cacheRead = 0): int
{
    $p = AI_MODELS[$model] ?? AI_MODELS[AI_DEFAULT_MODEL];

    return (int) ceil($in * $p['in'] + $out * $p['out'] + $cacheWrite * $p['in'] * 1.25 + $cacheRead * $p['in'] * 0.1);
}

/**
 * The most a request could cost: input counted generously, a token for every 2 bytes (English runs about 4 letters a
 * token; Chinese, Japanese and Korean about one letter, 3 bytes, a token), plus a full answer.
 */
function ai_worst_micro(string $model, int $inputBytes): int
{
    return ai_cost_micro($model, intdiv($inputBytes, 2) + 200, AI_MAX_OUTPUT);
}

function ai_month(?int $now = null): string
{
    return gmdate('Y-m', $now ?? time());
}

/**
 * A cost book's day log: the same name ending in .log, one line added per set-aside ("r") and per booking ("b"), never
 * rewritten. Adding a line cannot damage the lines before it, so a damaged book can be rebuilt from it (ai_ledger_rebuild).
 */
function ai_ledger_log_path(string $bookPath): string
{
    return preg_replace('/\.json$/', '', $bookPath) . '.log';
}

/** Adds one line to a book's day log. A line that cannot be added is logged and passed over: the book still holds it. */
function ai_ledger_log(string $bookPath, array $line): void
{
    $text = json_encode($line, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    if ($text === false || @file_put_contents(ai_ledger_log_path($bookPath), $text . "\n", FILE_APPEND | LOCK_EX) === false) {
        error_log('TOMLIN OS: a line could not be added to a cost day log (' . basename($bookPath) . ')');
    }
}

/**
 * A book rebuilt from its day log, or null when there is no log. Spent is the sum of every booking; a set-aside with no
 * booking stays set aside (and counts against the cap as one that died, once past its time). A line that does not read
 * whole (the last one, cut short by a power cut) is passed over.
 */
function ai_ledger_rebuild(string $bookPath): ?array
{
    $log = ai_ledger_log_path($bookPath);
    if (!is_file($log)) {
        return null;
    }
    $lines = @file($log, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);
    if ($lines === false) {
        return null;
    }
    $l = ['spent' => 0, 'reserved' => [], 'log' => []];
    foreach ($lines as $line) {
        $x = json_decode($line, true);
        if (!is_array($x)) {
            continue;
        }
        if (isset($x['r']) && is_string($x['r'])) {
            $l['reserved'][$x['r']] = ['m' => (int) ($x['m'] ?? 0), 'at' => (int) ($x['at'] ?? 0)];
        } elseif (isset($x['b']) && is_string($x['b'])) {
            unset($l['reserved'][$x['b']]);
            $entry = $x;
            unset($entry['b']);
            $l['spent'] += max(0, (int) ($entry['cost'] ?? 0));
            $l['log'][] = $entry;
        }
    }
    foreach ($l['reserved'] as $id => $r) {
        if (time() - $r['at'] >= AI_RESERVE_TTL) {
            $l['reserved'][$id]['unbooked'] = true;
        }
    }
    $l['log'] = array_slice($l['log'], -3000);

    return $l;
}

/**
 * One service's cost book for a month (`$book`: "cost" for Claude, "or-cost" for OpenRouter; each has its own cap).
 * 'unbooked' is the sum of the set-asides whose requests died without booking: counted against the cap with 'spent'.
 * @return array{spent: int, unbooked: int, reserved: array<string, array{m: int, at: int, unbooked?: bool}>, log: list<array>}
 */
function ai_ledger_read(string $dataDir, string $userId, string $month, string $book = 'cost'): array
{
    $path = ai_user_file($dataDir, $userId, $book . '-' . $month);
    try {
        $l = json_read_strict($path, []);
    } catch (JsonFileUnreadable) {
        throw new AuthFileUnreadable('an accounts file cannot be read just now (' . basename($path) . ')');
    } catch (JsonFileDamaged) {
        // Never read as empty: that would set the month's spending back to $0 and lift the cap. It is rebuilt from its
        // day log instead (see ai_ledger_log). With no log, nothing is spent until the book is mended; the words say
        // which file and what setting it aside would do.
        $l = ai_ledger_rebuild($path);
        if ($l !== null) {
            error_log('TOMLIN OS: a damaged cost book (' . basename($path) . ') was rebuilt from its day log');
        }
    }
    if (!isset($l)) {
        throw new AiBookDamaged(sprintf('This month\'s %s cost book on the server is damaged, so your monthly limit cannot be checked and nothing is sent. The server\'s owner can mend the file accounts/ai/%s in the data folder, or move it aside (this month\'s spending then starts again from $0).', $book === 'cost' ? 'Claude' : 'OpenRouter', basename($path)));
    }
    $reserved = is_array($l['reserved'] ?? null) ? array_filter($l['reserved'], 'is_array') : [];
    $unbooked = array_sum(array_map(static fn (array $r): int => !empty($r['unbooked']) ? (int) ($r['m'] ?? 0) : 0, $reserved));

    return ['spent' => (int) ($l['spent'] ?? 0), 'unbooked' => $unbooked, 'reserved' => $reserved, 'log' => is_array($l['log'] ?? null) ? $l['log'] : []];
}

/** What a month has cost so far, for the person to see: what was booked, and what died unbooked (counted at the most it could have cost). */
function ai_ledger_total(array $ledger): int
{
    return (int) $ledger['spent'] + (int) $ledger['unbooked'];
}

/** The month before the one $now falls in ("2026-10" for a moment in November 2026). */
function ai_month_before(int $now): string
{
    return gmdate('Y-m', gmmktime(0, 0, 0, (int) gmdate('n', $now), 0, (int) gmdate('Y', $now)));
}

/** Sets aside the most this request could cost. Returns the set-aside id, or null when that would pass the cap. */
function ai_reserve(string $dataDir, string $userId, int $capCents, int $worstMicro, ?int $now = null, string $book = 'cost'): ?string
{
    $now ??= time();
    // A cap of $0 "stops it altogether", even for a model priced at $0 today (its price could change mid-month).
    if ($capCents <= 0) {
        return null;
    }

    return auth_locked($dataDir, static function () use ($dataDir, $userId, $capCents, $worstMicro, $now, $book): ?string {
        $month = ai_month($now);
        $l = ai_ledger_read($dataDir, $userId, $month, $book);
        // A set-aside past its time was never booked: its request died. It stays counted (see AI_RESERVE_TTL).
        foreach ($l['reserved'] as $id => $r) {
            if ($now - (int) ($r['at'] ?? 0) >= AI_RESERVE_TTL) {
                $l['reserved'][$id]['unbooked'] = true;
            }
        }
        $held = array_sum(array_map(static fn (array $r): int => (int) ($r['m'] ?? 0), $l['reserved']));
        // A request set aside in the last minutes of last month is booked into THIS month when it ends: counted here
        // too, or two requests straddling midnight on the last day could both land in the new month over its cap.
        foreach (ai_ledger_read($dataDir, $userId, ai_month_before($now), $book)['reserved'] as $r) {
            if (empty($r['unbooked']) && $now - (int) ($r['at'] ?? 0) < AI_RESERVE_TTL) {
                $held += (int) ($r['m'] ?? 0);
            }
        }
        unset($l['unbooked']); // worked out on reading, never stored
        if ($l['spent'] + $held + $worstMicro > $capCents * 10000) {
            auth_write_json(ai_user_file($dataDir, $userId, $book . '-' . $month), $l);

            return null;
        }
        $id = bin2hex(random_bytes(8));
        $l['reserved'][$id] = ['m' => $worstMicro, 'at' => $now];
        ai_ledger_log(ai_user_file($dataDir, $userId, $book . '-' . $month), ['r' => $id, 'm' => $worstMicro, 'at' => $now]);
        auth_write_json(ai_user_file($dataDir, $userId, $book . '-' . $month), $l);

        return $id;
    });
}

/**
 * Replaces a set-aside with what the request did cost, and logs it (no words, only numbers). The cost is booked into
 * the month the request ended in; the set-aside is taken out of whichever month it was made in (the month before, for a
 * request that ran over midnight on the last day).
 */
function ai_book(string $dataDir, string $userId, string $reserveId, array $entry, ?int $now = null, string $book = 'cost'): void
{
    $now ??= time();
    auth_locked($dataDir, static function () use ($dataDir, $userId, $reserveId, $entry, $now, $book): void {
        $month = ai_month($now);
        $l = ai_ledger_read($dataDir, $userId, $month, $book);
        if (isset($l['reserved'][$reserveId])) {
            unset($l['reserved'][$reserveId]);
        } else {
            $before = ai_month_before($now);
            $earlier = ai_ledger_read($dataDir, $userId, $before, $book);
            if (isset($earlier['reserved'][$reserveId])) {
                unset($earlier['reserved'][$reserveId], $earlier['unbooked']);
                auth_write_json(ai_user_file($dataDir, $userId, $book . '-' . $before), $earlier);
            }
        }
        unset($l['unbooked']); // worked out on reading, never stored
        // A cost below nothing (a token count or price below nothing from a provider, or a number too big that wrapped
        // round) is booked as nothing: the month's spending never goes down, so the cap can never be lifted.
        $entry['cost'] = max(0, (int) $entry['cost']);
        $l['spent'] += $entry['cost'];
        $l['log'][] = ['at' => $now] + $entry;
        ai_ledger_log(ai_user_file($dataDir, $userId, $book . '-' . $month), ['b' => $reserveId, 'at' => $now] + $entry);
        if (count($l['log']) > 3000) {
            $l['log'] = array_slice($l['log'], -3000);
        }
        auth_write_json(ai_user_file($dataDir, $userId, $book . '-' . $month), $l);
    });
}

/**
 * The official client for one person's key. The address is fixed (never read from the environment), no other
 * credentials are picked up, and the HTTP client has firm time limits and HTTPS only.
 */
function ai_client(string $key): Anthropic\Client
{
    // The browser tests point this at a stand-in on this computer (test/fake-anthropic.mjs). Only an environment
    // variable can do that (never a setting or a request), and only a 127.0.0.1 address is accepted.
    $test = (string) getenv('DESKTOP_AI_TEST_URL');
    $local = (bool) preg_match('#^http://127\.0\.0\.1:\d{2,5}$#', $test);
    // Set but not a stand-in address: stop, rather than quietly send test traffic and keys to the real service.
    if ($test !== '' && !$local) {
        throw new RuntimeException('DESKTOP_AI_TEST_URL is set but is not an address on this computer (http://127.0.0.1:<port>), so nothing is sent.');
    }
    $cafile = (string) ini_get('openssl.cafile');
    $http = new GuzzleHttp\Client([
        'connect_timeout' => 10,
        // An answer streams; this is the longest one request may take in all.
        'timeout' => 240,
        'read_timeout' => 120,
        'allow_redirects' => false,
        'verify' => $cafile !== '' && is_file($cafile) ? $cafile : true,
        'curl' => defined('CURLOPT_PROTOCOLS') ? [CURLOPT_PROTOCOLS => $local ? CURLPROTO_HTTP : CURLPROTO_HTTPS] : [],
    ]);

    return new Anthropic\Client(
        apiKey: $key,
        authToken: '',
        webhookKey: '',
        baseUrl: $local ? $test : 'https://api.anthropic.com',
        requestOptions: Anthropic\RequestOptions::with(maxRetries: 1, transporter: $http),
    );
}

/** Plain words for what went wrong talking to Anthropic. Never includes the key or the raw reply. */
function ai_error_words(Throwable $e): array
{
    $status = $e instanceof Anthropic\Core\Exceptions\APIStatusException ? (int) $e->status : 0;

    return match (true) {
        $e instanceof Anthropic\Core\Exceptions\AuthenticationException, $status === 401 => [401, 'Anthropic refused the API key. It may have been deleted or mistyped: make a new one at console.anthropic.com and save it here again.'],
        $e instanceof Anthropic\Core\Exceptions\PermissionDeniedException, $status === 403 => [403, 'Anthropic says this key may not use that model. Choose another model, or check the key\'s workspace at console.anthropic.com.'],
        $status === 402 => [402, 'Anthropic says the account behind this key has no credit left. Add credit at console.anthropic.com.'],
        $e instanceof Anthropic\Core\Exceptions\RateLimitException, $status === 429 => [429, 'Anthropic is limiting how fast this key can be used. Wait a minute, then try again.'],
        $status === 529, $status === 503 => [503, 'Anthropic is very busy just now. Try again in a minute.'],
        $e instanceof Anthropic\Core\Exceptions\BadRequestException, $status === 400 => [400, 'Anthropic could not take that request (it may be too long). Try shorter text.'],
        $e instanceof Anthropic\Core\Exceptions\APITimeoutException => [504, 'Anthropic took too long to answer. Try again, or ask for a shorter answer.'],
        $e instanceof Anthropic\Core\Exceptions\APIConnectionException => [502, 'This server could not reach Anthropic. Check the server\'s internet connection, then try again.'],
        default => [502, 'Talking to Anthropic went wrong' . ($status ? " (answer $status)" : '') . '. Try again in a minute.'],
    };
}
