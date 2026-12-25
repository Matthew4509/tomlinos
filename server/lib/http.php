<?php
// What every desktop API answer shares: the headers, the refusal format, and the check that a request came from the
// desktop's own page (a custom header another site cannot send without asking, and a matching Origin).
declare(strict_types=1);

// A warning printed into an answer would show server paths and break the JSON. Faults go to the error log instead.
ini_set('display_errors', '0');
ini_set('log_errors', '1');

require_once __DIR__ . '/housekeeping.php';

function api_config(): array
{
    static $config = null;
    if ($config === null) {
        // Anything the file prints is held back: a config.php saved with a byte-order mark (Notepad, some editors)
        // would otherwise put that mark in front of every answer, before its headers.
        ob_start();
        try {
            $config = require (is_file(__DIR__ . '/../config.php') ? __DIR__ . '/../config.php' : __DIR__ . '/../config.example.php');
        } finally {
            $printed = (string) ob_get_clean();
        }
        if (trim(str_replace("\u{FEFF}", '', $printed)) !== '') {
            error_log('TOMLIN OS: config.php printed text when it was read; it was left out of the answer');
        }
    }

    return $config;
}

/**
 * An on/off setting of config.php read the way people write it: on only for true, 1, '1', 'true', 'on' or 'yes' (any
 * case, spaces around ignored). Everything else is off, 'false', 'off' and 'no' included: read as PHP reads any text,
 * those would count as on.
 */
function config_on(array $config, string $key): bool
{
    return filter_var($config[$key] ?? false, FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE) === true;
}

function api_headers(): void
{
    // Errors to today's log in the data folder, and the once-a-day clearing of old server files (lib/housekeeping.php).
    housekeeping_request(api_config());
    // PHP announces its version unless the host turns expose_php off (a .user.ini cannot); the app removes it itself.
    header_remove('X-Powered-By');
    header('X-Content-Type-Options: nosniff');
    header('Cache-Control: no-store');
    header('Referrer-Policy: no-referrer');
    header("Content-Security-Policy: default-src 'none'; frame-ancestors 'none'");
    header('X-Frame-Options: DENY');
}

function api_fail(int $status, string $message, array $extra = []): never
{
    http_response_code($status);
    // A "wait" refusal says how long in the header too, for anything that is not the desktop's own page.
    if ($status === 429 && isset($extra['wait'])) {
        header('Retry-After: ' . max(1, (int) $extra['wait']));
    }
    header('Content-Type: application/json');
    echo json_encode(['error' => $message] + $extra, JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

/**
 * The front door's catch-all, for every request script: whatever the script leaves unanswered is said in words, never
 * as an empty 500 (PHP shows no errors to the page). A file held just now (a virus scanner, a backup) is a 503 "try
 * again" with a Retry-After; anything else a 500 naming $what. $tryAgain and $wait end the 500's and the 503's words,
 * for a script that promises more there (Chat: nothing was lost). Call it right after api_headers(). The script's own
 * answers and refusals are untouched.
 */
function api_answer_faults(string $what, string $tryAgain = 'Try again.', string $wait = 'Try again in a moment.'): void
{
    set_exception_handler(static function (Throwable $error) use ($what, $tryAgain, $wait): void {
        error_log(basename((string) ($_SERVER['SCRIPT_NAME'] ?? 'api')) . ': ' . $error::class . ': ' . $error->getMessage());
        if (headers_sent()) {
            return;
        }
        if ($error instanceof JsonFileUnreadable) {
            header('Retry-After: 5');
            api_fail(503, "The server could not read its files just now. $wait");
        }
        api_fail(500, "$what could not finish (the reason is in the server error log). $tryAgain");
    });
}

/**
 * A query parameter as text, or '' when it is missing or is not text (?op[]=x makes it a list, which turned into the
 * word "Array" with a warning in the error log).
 */
function query_str(string $name): string
{
    $value = $_GET[$name] ?? '';
    return is_string($value) ? $value : '';
}

// A string that is not valid UTF-8 (one old-style Latin-1 byte in a mail header, say) used to make json_encode give up
// on the whole answer, so the page received nothing. Such a byte becomes U+FFFD (the "unknown character" mark) instead.
function api_json(array $body): never
{
    header('Content-Type: application/json');
    echo json_encode($body, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

/**
 * A request from this computer itself. Only PHP's own development server is believed: on a real web server a loopback
 * address usually means a proxy in front that did not pass on the visitor's address, and every stranger would look local.
 */
function api_is_local(): bool
{
    return PHP_SAPI === 'cli-server' && in_array((string) ($_SERVER['REMOTE_ADDR'] ?? ''), ['127.0.0.1', '::1'], true);
}

/**
 * Refuses anything that is not the desktop's own page asking. $page false is for the one door another program is
 * meant to use (api/tomlin.php, a person's home PC): it cannot send the page's header, and is checked in every other way.
 */
function api_guard(bool $updating = false, bool $page = true): void
{
    $config = api_config();
    // While System update replaces the site's files (update/operation.json, with its lock held), every other request waits:
    // answered now, it could run half old and half new code. update.php itself passes $updating to keep answering.
    $op = dirname(__DIR__) . '/update/operation.json';
    if (!$updating && is_file($op) && ($lock = @fopen(dirname($op) . '/.lock', 'c'))) {
        // Nobody holds the lock but the operation file is there: an install or Go back was cut off (a time limit, a
        // restart) and the site may be half one version, half the other. The first request to see it puts the earlier
        // version back whole before anything else runs; the rest wait for it.
        if (flock($lock, LOCK_EX | LOCK_NB)) {
            try {
                require_once __DIR__ . '/updater.php';
                if (is_file($op)) {
                    @set_time_limit(300);
                    update_recover(dirname($op));
                }
            } catch (Throwable $e) {
                error_log('api_guard: finishing a cut-off update failed: ' . $e->getMessage());
            } finally {
                flock($lock, LOCK_UN);
                fclose($lock);
            }
            if (is_file($op)) {
                header('Retry-After: 30');
                api_fail(503, 'An update was cut off part-way and could not be put right. The owner can run  php tomlinos/tools/rollback-update.php  from the host\'s Terminal.');
            }
        } else {
            fclose($lock);
            header('Retry-After: 30');
            api_fail(503, 'TOMLIN OS is installing an update. Try again in a minute; nothing you had open was lost.');
        }
    }
    if (!api_is_local() && !config_on($config, 'allow_remote')) {
        api_fail(403, 'This desktop only answers the computer it runs on. To reach it from elsewhere, the owner turns on allow_remote in tomlinos/config.php.');
    }
    // On this computer, only this computer's own names: another site whose name was pointed at 127.0.0.1 (DNS
    // rebinding) sends its own name as Host and Origin, and would otherwise pass every check below.
    if (api_is_local()) {
        $name = strtolower((string) preg_replace('/:\d+$/', '', (string) ($_SERVER['HTTP_HOST'] ?? '')));
        if (!in_array($name, ['127.0.0.1', 'localhost', '[::1]'], true) && !str_ends_with($name, '.localhost')) {
            api_fail(403, 'On this computer the desktop only answers its own address (127.0.0.1 or localhost).');
        }
    }
    // Reached from elsewhere, only over HTTPS: the sign-in cookie must never travel in the clear.
    if (!api_is_local() && !api_https()) {
        api_fail(403, 'This desktop only answers over a secure connection. Open it with https:// at the start of the address.');
    }
    if ($page && ($_SERVER['HTTP_X_DESKTOP_STORE'] ?? '') !== '1') {
        api_fail(400, 'This address is for the desktop itself, not for opening in a browser.');
    }
    $origin = $_SERVER['HTTP_ORIGIN'] ?? '';
    if ($origin !== '') {
        $host = parse_url($origin, PHP_URL_HOST) . (parse_url($origin, PHP_URL_PORT) ? ':' . parse_url($origin, PHP_URL_PORT) : '');
        if ($host !== ($_SERVER['HTTP_HOST'] ?? '')) {
            api_fail(403, 'Requests from other sites are refused.');
        }
    }
}

/** A text field of a JSON body. Anything that is not text or a number reads as empty: an array must never reach code
    that expects a string (it would raise a warning, and a warning can show server paths). */
function body_str(array $body, string $key): string
{
    $v = $body[$key] ?? '';

    return is_string($v) ? $v : (is_int($v) || is_float($v) ? (string) $v : '');
}

/**
 * The request body, up to $limit bytes, read in chunks. file_get_contents() with a length reserves the whole length
 * first on PHP 8.2, so a 256 MB limit under a 128 MB memory_limit died on every save however small the body was (and
 * mail's 26 MB limit took 26 MB on every send).
 */
function read_request_body(int $limit): string
{
    $in = fopen('php://input', 'rb');
    if ($in === false) {
        return '';
    }
    $out = '';
    while (strlen($out) < $limit && !feof($in)) {
        $chunk = fread($in, min(1048576, $limit - strlen($out)));
        if ($chunk === false || $chunk === '') {
            break;
        }
        $out .= $chunk;
    }
    fclose($in);
    return $out;
}

/** The JSON object a POST carried, at most $limit bytes: more is refused (413, $tooBig), as is one that is not JSON. */
function api_body_limited(int $limit, string $tooBig): array
{
    $raw = read_request_body($limit + 1);
    if (strlen($raw) > $limit) {
        api_fail(413, $tooBig);
    }
    $body = json_decode($raw, true);
    unset($raw);
    if (!is_array($body)) {
        api_fail(400, 'The desktop sent a request the server could not read. Reload the page and try again.');
    }

    return $body;
}

/**
 * The limit for a request of short fields (a name, a password, a code, an id, a link, a chat message of at most 16,384
 * characters, an API key): far more than any of them carries, and what every such request was cut at before. A request
 * that carries more says so with its own limit.
 */
const API_SMALL_BODY = 65536;
const API_SMALL_TOO_BIG = 'That request is bigger than the server takes (64 KB). Nothing was changed.';

function api_https(): bool
{
    return (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || (int) ($_SERVER['SERVER_PORT'] ?? 0) === 443;
}
