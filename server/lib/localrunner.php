<?php
// The "Local runner" link: an AI model running in Tomlin or a plain llama-server, on this PC or another PC at home,
// reached through its OpenAI-style door (/v1/models, /v1/chat/completions). The owner sets its address (and an optional
// key) once for this TOMLIN OS; the key is kept sealed like the other AI keys and never sent back.
//
// The address may only be this computer or the home network. The server makes the request, so a wrong address would let
// the page reach machines it should not (SSRF). The rules:
//   - http or https only; a bare address and port, nothing else (no name and password, path, query or #part);
//   - a typed IP address must be loopback (127.0.0.0/8, ::1) or private (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16);
//     link-local (169.254.0.0/16, cloud metadata), 0.0.0.0, multicast, public addresses and the rest are refused;
//   - a name (a PC's name on the home network, "localhost") is looked up, every address it gives must pass the same
//     check, and the connection is then pinned to the address checked (cURL's RESOLVE), so the name cannot point
//     somewhere else between the check and the request (DNS rebinding). Numbers written as a name ("2130706433",
//     "0x7f.1", "127.1") are refused, as cURL would read them as an address of its own;
//   - checked again before every request, not only when saved; no redirects followed, no proxy used (one from the
//     environment would carry the request off the home network), cURL only (the PHP reader cannot be pinned).
// Nothing is booked: the model runs at home and costs nothing per answer.
declare(strict_types=1);

require_once __DIR__ . '/aibook.php';
require_once __DIR__ . '/aistream.php';
require_once __DIR__ . '/aipicture.php';

const LR_DEFAULT_URL = 'http://127.0.0.1:8080';
/** The longest answer asked for (tokens). */
const LR_MAX_OUTPUT = 8000;
/** What the sealed key is bound to (ai_seal's person id): one key for the whole TOMLIN OS, set by the owner. */
const LR_SEAL_ID = 'localrunner';
const LR_MODELS_MAX_BYTES = 1024 * 1024;
/** Tool calls in one answer, and the letters of their arguments in all, past which the rest is dropped. */
const LR_MAX_CALLS = 32;
const LR_MAX_CALL_BYTES = 256 * 1024;
const LR_SYSTEM = 'You are the AI inside TOMLIN OS, a person\'s own web desktop. Answer plainly and helpfully. Keep answers short unless asked for more. When asked to summarise or rewrite, reply with only the result.';

/**
 * An address as the owner typed it, taken apart: null when it is not a bare http(s)://host[:port] address.
 * @return array{scheme: string, host: string, port: int, literal: bool, base: string}|null
 */
function lr_parse_url(string $url): ?array
{
    $url = trim($url);
    if (strlen($url) > 300 || !preg_match('#^(https?)://(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?/?$#Di', $url, $m)) {
        return null;
    }
    $scheme = strtolower($m[1]);
    $host = strtolower($m[2]);
    $port = isset($m[3]) && $m[3] !== '' ? (int) $m[3] : ($scheme === 'https' ? 443 : 80);
    if ($port < 1 || $port > 65535) {
        return null;
    }
    if ($host[0] === '[') {
        $ip = substr($host, 1, -1);
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) === false) {
            return null;
        }
        $host = '[' . inet_ntop((string) inet_pton($ip)) . ']';
        $literal = true;
    } elseif (filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) !== false) {
        $literal = true;
    } else {
        // A name: letters, digits and hyphens in dot-separated parts, the last one starting with a letter, so nothing
        // that cURL or the system would read as a number in another form (decimal, hex, octal, short forms) passes.
        if (strlen($host) > 253 || !preg_match('/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/D', $host)) {
            return null;
        }
        $literal = false;
    }
    $default = ($scheme === 'https' && $port === 443) || ($scheme === 'http' && $port === 80);

    return ['scheme' => $scheme, 'host' => $host, 'port' => $port, 'literal' => $literal, 'base' => $scheme . '://' . $host . ($default ? '' : ':' . $port)];
}

/**
 * The address to connect to when $ip is this computer or the home network: loopback (127.0.0.0/8, ::1) or private
 * (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16), an IPv4 address written in IPv6 form taken as the IPv4 one. Null for
 * anything else: link-local (169.254.0.0/16, where cloud servers answer with their secrets), 0.0.0.0, broadcast,
 * multicast, carrier-grade NAT, IPv6 link-local and unique-local, and every public address.
 */
function lr_ip_allowed(string $ip): ?string
{
    $ip = trim($ip, '[]');
    if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) !== false) {
        $bin = (string) inet_pton($ip);
        if ($bin === inet_pton('::1')) {
            return '::1';
        }
        if (substr($bin, 0, 12) !== str_repeat("\0", 10) . "\xff\xff") {
            return null;
        }
        $ip = (string) inet_ntop(substr($bin, 12));
    }
    if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) === false) {
        return null;
    }
    $n = ip2long($ip);
    if ($n === false) {
        return null;
    }
    foreach ([['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16]] as [$net, $bits]) {
        $mask = (-1 << (32 - $bits)) & 0xFFFFFFFF;
        if (($n & $mask) === (ip2long($net) & $mask)) {
            return $ip;
        }
    }

    return null;
}

/** Thrown with words for the person when an address may not be used or cannot be reached. */
final class LrRefused extends RuntimeException
{
}

/**
 * Checks an address and works out where to connect: the address itself, or every address a name gives (all of which
 * must pass). $lookup stands in for the system's name lookup in the tests.
 * @return array{base: string, host: string, port: int, ip: string, pin: list<string>}
 */
function lr_target(string $url, ?callable $lookup = null): array
{
    $u = lr_parse_url($url);
    if ($u === null) {
        throw new LrRefused('Type the runner\'s address as http://<address>:<port>, for example ' . LR_DEFAULT_URL . ' (nothing after the port).');
    }
    $far = 'Only this PC or a PC on your home network can be used: an address starting 127., 10., 172.16. to 172.31. or 192.168. (or a name that points to one).';
    if ($u['literal']) {
        $ip = lr_ip_allowed($u['host']);
        if ($ip === null) {
            throw new LrRefused($far);
        }
        // An IPv4 address written in IPv6 form is connected to as the IPv4 address it is. A typed address needs no pin.
        $host = $ip === '::1' ? '[::1]' : $ip;

        return ['base' => $u['scheme'] . '://' . $host . ':' . $u['port'], 'host' => $host, 'port' => $u['port'], 'ip' => $ip, 'pin' => []];
    }
    $found = $lookup !== null ? $lookup($u['host']) : lr_lookup($u['host']);
    if (!$found) {
        throw new LrRefused('The name ' . $u['host'] . ' could not be found on this network. Type the PC\'s address (such as 192.168.1.20) instead.');
    }
    $allowed = [];
    foreach ($found as $ip) {
        $ok = lr_ip_allowed((string) $ip);
        if ($ok === null) {
            throw new LrRefused($far . ' ' . $u['host'] . ' points outside it.');
        }
        $allowed[] = $ok;
    }
    $ip = $allowed[0];

    return ['base' => $u['base'], 'host' => $u['host'], 'port' => $u['port'], 'ip' => $ip, 'pin' => [$u['host'] . ':' . $u['port'] . ':' . ($ip === '::1' ? '[::1]' : $ip)]];
}

/** The IPv4 addresses a name gives on this system ("localhost" is this computer without asking). @return list<string> */
function lr_lookup(string $host): array
{
    if ($host === 'localhost') {
        return ['127.0.0.1'];
    }
    $v4 = @gethostbynamel($host);

    return is_array($v4) ? array_values(array_unique($v4)) : [];
}

/** @return array{url: string, key: ?string, hint: string, model: string, saved: int} (key still sealed; url '' when not set) */
function lr_settings(string $dataDir): array
{
    $s = auth_read_json(ai_dir($dataDir) . '/localrunner.json', []);
    $url = (string) ($s['url'] ?? '');

    return [
        'url' => lr_parse_url($url) !== null ? $url : '',
        'key' => is_string($s['key'] ?? null) ? $s['key'] : null,
        'hint' => (string) ($s['hint'] ?? ''),
        'model' => lr_model_name($s['model'] ?? ''),
        'saved' => (int) ($s['saved'] ?? 0),
    ];
}

function lr_save_settings(string $dataDir, array $s): void
{
    $path = ai_dir($dataDir) . '/localrunner.json';
    auth_write_json($path, $s);
    @chmod($path, 0600);
}

function lr_forget(string $dataDir): void
{
    @unlink(ai_dir($dataDir) . '/localrunner.json');
}

/** The model's name as the runner reports it, made safe to keep and show: printable, one line, 120 letters at most. */
function lr_model_name(mixed $v): string
{
    if (!is_string($v)) {
        return '';
    }
    $v = trim((string) preg_replace('/[\x00-\x1F\x7F]+/', ' ', $v));
    // A path the runner reports (llama-server names a model by its file) is shown by its file name.
    $v = (string) preg_replace('#^.*[\\\\/]#', '', $v);

    return function_exists('mb_substr') ? mb_substr($v, 0, 120) : substr($v, 0, 120);
}

/** A key as the runner would take it: printable, no spaces, 1 to 256 characters (it goes in a header). */
function lr_key_shape_ok(string $key): bool
{
    return (bool) preg_match('/^[\x21-\x7E]{1,256}$/D', $key);
}

/** The opened key, or null when none is saved or it can no longer be opened. */
function lr_key(string $dataDir, array $s): ?string
{
    return $s['key'] !== null ? ai_open($dataDir, LR_SEAL_ID, $s['key']) : null;
}

/**
 * The HTTP client for one checked target: cURL only, pinned to the address checked, no redirects, no proxy, http or
 * https only. $extra: only its 'handler' is taken, the streamed one (ai_stream_options: cURL with the pulse). Without
 * one, streamed or not, the plain cURL handler is used: left to Guzzle, a request marked 'stream' goes to PHP's own
 * stream reader, which knows nothing of CURLOPT_RESOLVE (the pin), CURLOPT_PROTOCOLS or the proxy switch. A PHP with
 * no cURL is refused (LrRefused), never sent another way.
 */
function lr_http(array $target, array $extra = [], bool $streamed = false): GuzzleHttp\Client
{
    if (!function_exists('curl_exec')) {
        throw new LrRefused('This server\'s PHP has no cURL, which the Local runner link needs. Ask the host to switch on PHP\'s curl extension.');
    }
    $handler = $extra['handler'] ?? null;
    if (!$handler instanceof GuzzleHttp\HandlerStack) {
        $handler = GuzzleHttp\HandlerStack::create(new GuzzleHttp\Handler\CurlHandler());
    }
    $curl = [
        CURLOPT_PROTOCOLS => CURLPROTO_HTTP | CURLPROTO_HTTPS,
        CURLOPT_REDIR_PROTOCOLS => 0,
        CURLOPT_FOLLOWLOCATION => false,
        // "" switches off every proxy, the environment's too: a proxy would carry the request off the home network.
        CURLOPT_PROXY => '',
        CURLOPT_NOPROXY => '*',
    ];
    if ($target['pin']) {
        $curl[CURLOPT_RESOLVE] = $target['pin'];
    }
    $cafile = (string) ini_get('openssl.cafile');

    return new GuzzleHttp\Client([
        'base_uri' => $target['base'] . '/',
        'connect_timeout' => 5,
        'timeout' => $streamed ? 240 : 15,
        'read_timeout' => 120,
        'allow_redirects' => false,
        'http_errors' => false,
        'proxy' => '',
        'verify' => $cafile !== '' && is_file($cafile) ? $cafile : true,
        'curl' => $curl,
        'handler' => $handler,
    ]);
}

/** Plain words for a refusal or fault at the runner. Never includes the key or the raw reply. */
function lr_error_words(int $status): array
{
    return match (true) {
        $status === 401, $status === 403 => [401, 'The runner refused the key. Check the key in Settings > AI > Local runner (or leave it empty if the runner has none).'],
        $status === 404 => [502, 'Something answers at that address, but not an AI runner (no /v1 door there). Check the address and port.'],
        $status === 400 => [400, 'The runner could not take that request. It may be longer than the context the runner was started with: start a new chat, or start the runner with a longer context.'],
        $status === 503 => [503, 'The runner is still loading its model, or is busy. Try again in a moment.'],
        $status >= 300 && $status < 400 => [502, 'The runner answered with a move to another address, which is not followed. Type the runner\'s own address.'],
        $status === 0 => [502, 'The runner could not be reached. Check it is running (in Tomlin, or llama-server) and that the address and port are right.'],
        default => [502, 'Talking to the runner went wrong (answer ' . $status . ').'],
    };
}

/**
 * The models the runner offers (GET /v1/models): their ids, the loaded one first ($raw: the answer as read, for
 * lr_reads_pictures). Throws LrRefused with words. @return list<string>
 */
function lr_models(array $target, ?string $key, ?string &$raw = null): array
{
    try {
        $res = lr_http($target)->get('v1/models', ['headers' => ['Accept' => 'application/json'] + ($key !== null ? ['Authorization' => 'Bearer ' . $key] : [])]);
        $status = $res->getStatusCode();
        $body = $status === 200 ? (string) $res->getBody()->read(LR_MODELS_MAX_BYTES) : '';
    } catch (Throwable) {
        throw new LrRefused(lr_error_words(0)[1]);
    }
    if ($status !== 200) {
        throw new LrRefused(lr_error_words($status)[1]);
    }
    $raw = $body;
    $data = json_decode($body, true);
    if (!is_array($data['data'] ?? null)) {
        throw new LrRefused('Something answers at that address, but not as an AI runner does. Check the address and port.');
    }
    $ids = [];
    foreach ($data['data'] as $m) {
        $id = lr_model_name(is_array($m) ? ($m['id'] ?? '') : '');
        if ($id !== '' && !in_array($id, $ids, true)) {
            $ids[] = $id;
        }
        if (count($ids) >= 50) {
            break;
        }
    }

    return $ids;
}

/** A tool's or call's name as OpenAI-form tools write them. */
function lr_name_ok(mixed $v): bool
{
    return is_string($v) && (bool) preg_match('/^[A-Za-z0-9_.-]{1,64}$/D', $v);
}

/** A tool call's id. */
function lr_call_id_ok(mixed $v): bool
{
    return is_string($v) && (bool) preg_match('/^[A-Za-z0-9_.:-]{1,80}$/D', $v);
}

/** Schema words whose value is an object of names, each a schema ("properties"). */
const LR_SCHEMA_MAPS = ['properties', 'patternProperties', 'definitions', '$defs', 'dependentSchemas'];
/** Schema words whose value is a schema. */
const LR_SCHEMA_ONE = ['items', 'additionalProperties', 'not', 'if', 'then', 'else', 'contains', 'propertyNames', 'unevaluatedProperties', 'unevaluatedItems'];
/** Schema words whose value is a list of schemas. */
const LR_SCHEMA_LIST = ['anyOf', 'allOf', 'oneOf', 'prefixItems'];

/**
 * A JSON schema from the page, made ready to send on. PHP reads "{}" and "[]" alike, so each empty one is put back as
 * the schema means it: a schema and a map of names ("properties": {}) as {}, a value ("required": [], "enum": []) as [].
 * $as: 'schema', 'map' (names to schemas), 'list' (a list of schemas) or 'value'.
 */
function lr_schema(mixed $v, int $depth = 0, string $as = 'schema'): mixed
{
    if ($depth > 32) {
        throw new LrRefused('A tool\'s description is nested too deeply.');
    }
    if (!is_array($v)) {
        return $v;
    }
    if ($v === []) {
        return $as === 'schema' || $as === 'map' ? new stdClass() : [];
    }
    if (array_is_list($v)) {
        return array_map(static fn ($x) => lr_schema($x, $depth + 1, $as === 'list' ? 'schema' : 'value'), $v);
    }
    $o = new stdClass();
    foreach ($v as $k => $x) {
        $k = (string) $k;
        $o->{$k} = lr_schema($x, $depth + 1, match (true) {
            $as === 'map' => 'schema',
            $as !== 'schema' => 'value',
            in_array($k, LR_SCHEMA_MAPS, true) => 'map',
            in_array($k, LR_SCHEMA_ONE, true) => 'schema',
            in_array($k, LR_SCHEMA_LIST, true) => 'list',
            default => 'value',
        });
    }

    return $o;
}

/**
 * A user turn's parts in OpenAI form, rebuilt field by field: {type: text, text} and {type: image_url, image_url: {url}}
 * with the url a data: picture only (ai_picture_url: a web address is refused, so the runner never fetches anything).
 * 1 to 8 parts. @return array{0: list<array>, 1: int, 2: int} the parts, their letters, the pictures among them
 */
function lr_parts(array $parts, string $bad): array
{
    if (!$parts || !array_is_list($parts) || count($parts) > 8) {
        api_fail(400, $bad);
    }
    $out = [];
    $letters = 0;
    $pictures = 0;
    foreach ($parts as $p) {
        $type = is_array($p) ? ($p['type'] ?? null) : null;
        if ($type === 'text' && is_string($p['text'] ?? null) && $p['text'] !== '') {
            $out[] = ['type' => 'text', 'text' => $p['text']];
            $letters += ai_letters($p['text']);
        } elseif ($type === 'image_url' && is_array($p['image_url'] ?? null)) {
            $pic = ai_picture_url($p['image_url']['url'] ?? null);
            if ($pic === null) {
                api_fail(400, AI_PICTURE_REFUSED);
            }
            $out[] = ['type' => 'image_url', 'image_url' => ['url' => 'data:' . $pic['mime'] . ';base64,' . $pic['base64']]];
            $pictures++;
        } else {
            api_fail(400, $bad);
        }
    }

    return [$out, $letters, $pictures];
}

/**
 * Whether the runner reads pictures, as it says itself: llama-server's GET /props has modalities.vision (true when it
 * was started with the model's picture file, --mmproj); a runner whose /v1/models lists "multimodal" or "vision" in a
 * model's capabilities says so there. Null when it says neither (another runner, or an older llama-server): view_image
 * is then not offered, since a runner that drops a picture quietly would leave the model making up what it saw.
 */
function lr_reads_pictures(array $target, ?string $key, string $modelsBody = ''): ?bool
{
    $data = json_decode($modelsBody, true);
    foreach (['data', 'models'] as $list) {
        foreach (is_array($data) && is_array($data[$list] ?? null) ? $data[$list] : [] as $m) {
            $caps = is_array($m) && is_array($m['capabilities'] ?? null) ? array_filter($m['capabilities'], 'is_string') : [];
            if (array_intersect(['multimodal', 'vision'], $caps)) {
                return true;
            }
        }
    }
    try {
        $res = lr_http($target)->get('props', ['headers' => ['Accept' => 'application/json'] + ($key !== null ? ['Authorization' => 'Bearer ' . $key] : [])]);
        if ($res->getStatusCode() !== 200) {
            return null;
        }
        $props = json_decode((string) $res->getBody()->read(LR_MODELS_MAX_BYTES), true);
    } catch (Throwable) {
        return null;
    }
    $vision = is_array($props) && is_array($props['modalities'] ?? null) ? ($props['modalities']['vision'] ?? null) : null;

    return is_bool($vision) ? $vision : null;
}

/**
 * The conversation and tools of a turn, checked and rebuilt field by field (nothing the page sent beyond these goes on).
 * Messages in OpenAI form: system, user (words, or words and a picture: lr_parts), assistant (text, or tool calls) and
 * tool (a call's result). The last is the person's or a tool's result. @return array{0: list<array>, 1: list<object>|null, 2: ?string}
 */
function lr_turn(array $body): array
{
    $bad = 'The conversation was not in the expected form. Start a new chat and try again.';
    if (!is_array($body['messages'] ?? null) || !array_is_list($body['messages'])) {
        api_fail(400, $bad);
    }
    $messages = [];
    $chars = 0;
    $pictures = 0;
    foreach ($body['messages'] as $m) {
        if (!is_array($m)) {
            api_fail(400, $bad);
        }
        $role = $m['role'] ?? null;
        $content = $m['content'] ?? null;
        if ($role === 'user' && is_array($content)) {
            // The person's turn with a picture (view_image): text and image_url parts, each rebuilt (lr_parts).
            [$parts, $letters, $seen] = lr_parts($content, $bad);
            $chars += $letters;
            $pictures += $seen;
            if ($pictures > AI_PICTURES_PER_TURN) {
                api_fail(413, 'That is more pictures than one question may carry (' . AI_PICTURES_PER_TURN . ').');
            }
            $messages[] = ['role' => 'user', 'content' => $parts];
            continue;
        }
        if (!in_array($role, ['system', 'user', 'assistant', 'tool'], true) || !(is_string($content) || ($content === null && $role === 'assistant'))) {
            api_fail(400, $bad);
        }
        $out = ['role' => $role, 'content' => $content];
        $chars += is_string($content) ? ai_letters($content) : 0;
        if ($role === 'assistant' && isset($m['tool_calls'])) {
            if (!is_array($m['tool_calls']) || !array_is_list($m['tool_calls']) || count($m['tool_calls']) > LR_MAX_CALLS) {
                api_fail(400, $bad);
            }
            $calls = [];
            foreach ($m['tool_calls'] as $c) {
                $f = is_array($c) ? ($c['function'] ?? null) : null;
                if (!is_array($f) || !lr_call_id_ok($c['id'] ?? null) || !lr_name_ok($f['name'] ?? null) || !is_string($f['arguments'] ?? null) || strlen($f['arguments']) > 65536) {
                    api_fail(400, $bad);
                }
                $chars += strlen($f['arguments']);
                $calls[] = ['id' => $c['id'], 'type' => 'function', 'function' => ['name' => $f['name'], 'arguments' => $f['arguments']]];
            }
            if ($calls) {
                $out['tool_calls'] = $calls;
            }
        }
        if ($role === 'assistant' && $content === null && !isset($out['tool_calls'])) {
            api_fail(400, $bad);
        }
        if ($role === 'tool') {
            if (!lr_call_id_ok($m['tool_call_id'] ?? null)) {
                api_fail(400, $bad);
            }
            $out['tool_call_id'] = $m['tool_call_id'];
        }
        if (($role === 'user' || $role === 'system') && $content === '') {
            api_fail(400, $bad);
        }
        $messages[] = $out;
    }
    if (!$messages || count($messages) > 200 || !in_array($messages[count($messages) - 1]['role'], ['user', 'tool'], true)) {
        api_fail(400, $bad);
    }
    if ($chars > AI_MAX_INPUT_CHARS) {
        api_fail(413, 'That conversation is too long to send (about 400,000 letters). Start a new chat.');
    }
    if ($messages[0]['role'] !== 'system') {
        array_unshift($messages, ['role' => 'system', 'content' => LR_SYSTEM]);
    }

    $tools = null;
    if (isset($body['tools'])) {
        if (!is_array($body['tools']) || !array_is_list($body['tools']) || count($body['tools']) > 64) {
            api_fail(400, 'The tools sent were not in the expected form.');
        }
        $tools = [];
        $size = 0;
        foreach ($body['tools'] as $t) {
            $f = is_array($t) ? ($t['function'] ?? null) : null;
            if (($t['type'] ?? null) !== 'function' || !is_array($f) || !lr_name_ok($f['name'] ?? null)
                || (isset($f['description']) && (!is_string($f['description']) || strlen($f['description']) > 4000))
                || (isset($f['parameters']) && !is_array($f['parameters']))) {
                api_fail(400, 'The tools sent were not in the expected form.');
            }
            try {
                $fn = ['name' => $f['name']] + (isset($f['description']) ? ['description' => $f['description']] : []) + ['parameters' => lr_schema($f['parameters'] ?? [])];
            } catch (LrRefused $e) {
                api_fail(400, $e->getMessage());
            }
            $size += strlen((string) json_encode($fn));
            $tools[] = (object) ['type' => 'function', 'function' => (object) $fn];
        }
        if ($size > 131072) {
            api_fail(413, 'The tools sent are too large (128 KB at most).');
        }
        if (!$tools) {
            $tools = null;
        }
    }
    $choice = $body['tool_choice'] ?? null;
    if ($choice !== null && !in_array($choice, ['auto', 'none', 'required'], true)) {
        api_fail(400, 'The tools sent were not in the expected form.');
    }

    return [$messages, $tools, $tools === null ? null : $choice];
}

/**
 * Reads the runner's stream (server-sent events, OpenAI form), calling $onText for each piece of the answer and $onCall
 * for each piece of a tool call ({i, id?, name?, args?}, as it comes). Returns the counts, why it stopped, the model the
 * runner named, the tool calls put together, and whether the closing "[DONE]" came.
 * @return array{in: int, out: int, stop: string, model: string, calls: list<array{id: string, name: string, arguments: string}>, error: ?string, aborted: bool, done: bool}
 */
function lr_read_stream(Psr\Http\Message\StreamInterface $body, callable $onText, callable $onCall, callable $shouldStop): array
{
    $r = ['in' => 0, 'out' => 0, 'stop' => '', 'model' => '', 'calls' => [], 'error' => null, 'aborted' => false, 'done' => false];
    $calls = [];
    $callBytes = 0;
    $buffer = '';
    $finish = static function () use (&$r, &$calls): array {
        ksort($calls);
        $r['calls'] = array_values($calls);

        return $r;
    };
    while (!$body->eof()) {
        $buffer .= $body->read(8192);
        while (($nl = strpos($buffer, "\n")) !== false) {
            $line = rtrim(substr($buffer, 0, $nl), "\r");
            $buffer = substr($buffer, $nl + 1);
            if (!str_starts_with($line, 'data:')) {
                continue;
            }
            $data = trim(substr($line, 5));
            if ($data === '[DONE]') {
                $r['done'] = true;

                return $finish();
            }
            $j = json_decode($data, true);
            if (!is_array($j)) {
                continue;
            }
            if (isset($j['error'])) {
                // Its own words are not passed on (they may hold paths or the prompt); a fault is said plainly.
                $r['error'] = 'The runner stopped with a fault part-way through the answer.';
            }
            if ($r['model'] === '' && is_string($j['model'] ?? null)) {
                $r['model'] = lr_model_name($j['model']);
            }
            $choice = is_array($j['choices'][0] ?? null) ? $j['choices'][0] : [];
            $delta = is_array($choice['delta'] ?? null) ? $choice['delta'] : [];
            $sent = false;
            $text = $delta['content'] ?? null;
            if (is_string($text) && $text !== '') {
                $onText($text);
                $sent = true;
            }
            foreach (is_array($delta['tool_calls'] ?? null) ? $delta['tool_calls'] : [] as $c) {
                if (!is_array($c)) {
                    continue;
                }
                $i = is_int($c['index'] ?? null) ? $c['index'] : 0;
                if ($i < 0 || $i >= LR_MAX_CALLS) {
                    continue;
                }
                $piece = ['i' => $i];
                $calls[$i] ??= ['id' => '', 'name' => '', 'arguments' => ''];
                if (lr_call_id_ok($c['id'] ?? null) && $calls[$i]['id'] === '') {
                    $calls[$i]['id'] = $piece['id'] = $c['id'];
                }
                $f = is_array($c['function'] ?? null) ? $c['function'] : [];
                if (lr_name_ok($f['name'] ?? null) && $calls[$i]['name'] === '') {
                    $calls[$i]['name'] = $piece['name'] = $f['name'];
                }
                if (is_string($f['arguments'] ?? null) && $f['arguments'] !== '' && $callBytes + strlen($f['arguments']) <= LR_MAX_CALL_BYTES) {
                    $callBytes += strlen($f['arguments']);
                    $calls[$i]['arguments'] .= $piece['args'] = $f['arguments'];
                }
                if (count($piece) > 1) {
                    $onCall($piece);
                    $sent = true;
                }
            }
            // Asked after each piece, as each is sent on as it comes: a closed tab (Stop) shows at the next one.
            if ($sent && $shouldStop()) {
                $r['aborted'] = true;

                return $finish();
            }
            if (is_string($choice['finish_reason'] ?? null)) {
                $r['stop'] = $choice['finish_reason'];
            }
            if (is_array($j['usage'] ?? null)) {
                $r['in'] = max(0, ai_tokens($j['usage']['prompt_tokens'] ?? 0) ?? 0);
                $r['out'] = max(0, ai_tokens($j['usage']['completion_tokens'] ?? 0) ?? 0);
            }
        }
    }

    return $finish();
}
