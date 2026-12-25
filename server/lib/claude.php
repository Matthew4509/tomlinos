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
require_once __DIR__ . '/aibook.php';
require_once __DIR__ . '/aistream.php';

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

/**
 * Cost in millionths of a dollar (whole numbers: no rounding drift in the totals), worked out in floating point and held
 * at AI_COST_CEILING. -1 when a count is below nothing (one that could not be read): ai_book books that at the most the
 * request could cost.
 */
function ai_cost_micro(string $model, int $in, int $out, int $cacheWrite = 0, int $cacheRead = 0): int
{
    if ($in < 0 || $out < 0 || $cacheWrite < 0 || $cacheRead < 0) {
        return -1;
    }
    $p = AI_MODELS[$model] ?? AI_MODELS[AI_DEFAULT_MODEL];

    return ai_micro_ceil((float) $in * $p['in'] + (float) $out * $p['out'] + (float) $cacheWrite * $p['in'] * 1.25 + (float) $cacheRead * $p['in'] * 0.1);
}

/**
 * The most a request could cost: input counted generously, a token for every 2 bytes (English runs about 4 letters a
 * token; Chinese, Japanese and Korean about one letter, 3 bytes, a token), plus a full answer.
 */
function ai_worst_micro(string $model, int $inputBytes): int
{
    return ai_cost_micro($model, intdiv($inputBytes, 2) + 200, AI_MAX_OUTPUT);
}

/**
 * Sends a streamed request through the given Guzzle client, the answer's body read as it arrives (AiStreamingBody),
 * with the pulse given (and the read's time limit AI_PULSE) when there is one: from the moment it is sent, so the wait
 * for Anthropic's headers is kept up too (ai_stream_options).
 */
final class AiStreamingTransporter implements Psr\Http\Client\ClientInterface
{
    public function __construct(private GuzzleHttp\Client $http, private ?Closure $pulse = null)
    {
    }

    public function sendRequest(Psr\Http\Message\RequestInterface $request): Psr\Http\Message\ResponseInterface
    {
        // The same options as the library's own streamed send: error answers and redirects come back as answers.
        $res = $this->http->send($request, ['stream' => true, 'http_errors' => false, 'allow_redirects' => false] + ($this->pulse !== null ? ['read_timeout' => AI_PULSE] + ai_stream_options($this->pulse) : []));

        return $res->withBody(new AiStreamingBody($res->getBody(), $this->pulse));
    }
}

/**
 * The official client for one person's key. The address is fixed (never read from the environment), no other
 * credentials are picked up, and the HTTP client has firm time limits and HTTPS only.
 * $pulse: for a streamed answer, see AiStreamingBody.
 */
function ai_client(string $key, ?callable $pulse = null): Anthropic\Client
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
        requestOptions: Anthropic\RequestOptions::with(maxRetries: 1, transporter: $http, streamingTransporter: new AiStreamingTransporter($http, $pulse === null ? null : Closure::fromCallable($pulse))),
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
