<?php
// Requests the server makes to other sites (the Reader's library, app store, models, updates, AI keys), and a per-person rate limit.
// Only https, the certificate is always checked, answers are capped in size, and every fault becomes plain words.
declare(strict_types=1);

const OUTBOUND_MAX_BYTES = 2 * 1024 * 1024;

/** GETs a JSON answer from an https address. Throws RuntimeException with words for the person on any fault. */
function outbound_get_json(string $url, int $timeout = 10): array
{
    if (!str_starts_with($url, 'https://')) {
        throw new RuntimeException('Only secure (https) addresses are asked.');
    }
    if (!extension_loaded('openssl')) {
        throw new RuntimeException('This server\'s PHP has no secure-connection support (the openssl extension is off). The owner can switch it on in the host\'s PHP settings.');
    }
    $context = stream_context_create([
        'http' => ['method' => 'GET', 'timeout' => $timeout, 'ignore_errors' => true, 'follow_location' => 0, 'header' => "Accept: application/json\r\nUser-Agent: TomlinOS\r\n"],
        'ssl' => ['verify_peer' => true, 'verify_peer_name' => true],
    ]);
    $stream = @fopen($url, 'rb', false, $context);
    if ($stream === false) {
        throw new RuntimeException('The other site could not be reached. Try again in a minute; if it keeps happening, the server may not reach the internet.');
    }
    $meta = stream_get_meta_data($stream);
    $body = (string) stream_get_contents($stream, OUTBOUND_MAX_BYTES + 1);
    fclose($stream);
    if (strlen($body) > OUTBOUND_MAX_BYTES) {
        throw new RuntimeException('The other site sent back far more than expected, so it was not read.');
    }
    $status = 0;
    foreach ($meta['wrapper_data'] ?? [] as $line) {
        if (preg_match('#^HTTP/\S+\s+(\d{3})#', (string) $line, $m)) {
            $status = (int) $m[1];
        }
    }
    // A byte-order mark in front (a file saved by an editor that adds one) is not part of the JSON.
    $data = json_decode(preg_replace('/^\xEF\xBB\xBF/', '', $body), true);
    if (!is_array($data) && $status >= 400) {
        return ['_status' => $status];
    }
    if (!is_array($data)) {
        throw new RuntimeException('The other site\'s answer could not be read.');
    }
    if ($status >= 400) {
        $data['_status'] = $status;
    }

    return $data;
}

/**
 * Runs $fn holding the brakes' own lock (accounts/.rates.lock), so parallel requests are counted one at a time without
 * holding the accounts lock that every sign-in and session needs. Nothing in it takes the accounts lock, so the two
 * can never wait for each other (a brake counted while the accounts lock is held takes this one inside it).
 */
function rates_locked(string $dataDir, callable $fn): mixed
{
    static $held = 0;
    if ($held > 0) {
        return $fn();
    }
    $lock = fopen(auth_dir($dataDir) . '/.rates.lock', 'c');
    if ($lock === false || !flock($lock, LOCK_EX)) {
        throw new RuntimeException('the brakes lock cannot be taken');
    }
    $held++;
    try {
        return $fn();
    } finally {
        $held--;
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

/**
 * A per-person brake: at most $max uses of $bucket in $window seconds. Returns 0 and counts this use, or the seconds
 * to wait (nothing counted). Kept in the accounts folder under the brakes' own lock (rates_locked), so parallel requests
 * are counted.
 * When the tries file is held by another program for a moment, the request is answered 503 "try again" in words here,
 * since the pages that call this (Calendar, Books, Mail and others) have no catch of their own for it.
 */
function rate_take(string $dataDir, string $userId, string $bucket, int $max, int $window): int
{
    try {
        return rate_take_counted($dataDir, $userId, $bucket, $max, $window);
    } catch (AuthFileUnreadable $busy) {
        error_log('rate_take: ' . $busy->getMessage());
        header('Retry-After: 5');
        api_fail(503, 'The server could not read its files just now. Try again in a moment; nothing was changed.');
    }
}

function rate_take_counted(string $dataDir, string $userId, string $bucket, int $max, int $window): int
{
    return rates_locked($dataDir, static function () use ($dataDir, $userId, $bucket, $max, $window): int {
        $path = auth_dir($dataDir) . '/rates.json';
        // A damaged tries file is set aside and only forgets tries: it must not stop everyone's requests.
        $all = auth_read_mendable($path, []);
        $now = time();
        $key = $bucket . ':' . $userId;
        // A time dated ahead (a clock that ran fast once) counts as now, so it can never hold a person for a year. It is
        // written back as now even when this use is refused: kept as it was, it would count as now again at every
        // look, and hold the person an hour at a time until the clock caught up.
        $ahead = array_filter((array) ($all[$key] ?? []), static fn ($t) => is_int($t) && $t > $now) !== [];
        $uses = array_values(array_filter(array_map(static fn ($t) => is_int($t) ? min($t, $now) : $t, (array) ($all[$key] ?? [])), static fn ($t) => is_int($t) && $now - $t < $window));
        if (count($uses) >= $max) {
            if ($ahead) {
                $all[$key] = $uses;
                auth_write_json($path, $all);
            }

            return max(1, $window - ($now - min($uses)));
        }
        $uses[] = $now;
        $all[$key] = $uses;
        // Drop other people's old entries while the file is open, so it never grows without end.
        foreach ($all as $k => $list) {
            $all[$k] = array_values(array_filter((array) $list, static fn ($t) => is_int($t) && $now - $t < 86400));
            if (!$all[$k]) {
                unset($all[$k]);
            }
        }
        auth_write_json($path, $all);

        return 0;
    });
}

const RATE_ADDRESS_MAX_KEYS = 2000;

/**
 * The same brake keyed by a network address (a stranger who is not signed in), kept apart from rates.json so that
 * tries from very many addresses can never grow the file every signed-in limit shares. Each entry is dropped once
 * its own window has passed, a time dated ahead counts as now, and at RATE_ADDRESS_MAX_KEYS addresses the one heard from longest
 * ago is let go to make room, so the file never grows past it. Returns 0 and counts this use,
 * or the seconds to wait.
 */
function rate_take_address(string $dataDir, string $address, string $bucket, int $max, int $window): int
{
    return rates_locked($dataDir, static function () use ($dataDir, $address, $bucket, $max, $window): int {
        $path = auth_dir($dataDir) . '/rates-address.json';
        // A damaged tries file is set aside and only forgets tries: it must not stop the door.
        $all = auth_read_mendable($path, []);
        $now = time();
        $kept = [];
        foreach ($all as $k => $entry) {
            $w = is_array($entry) && is_int($entry['w'] ?? null) ? max(1, min(86400, $entry['w'])) : 0;
            $times = [];
            foreach ((array) ($entry['t'] ?? []) as $t) {
                if (is_int($t) && $now - min($t, $now) < $w) {
                    $times[] = min($t, $now);
                }
            }
            if ($times) {
                $kept[(string) $k] = ['w' => $w, 't' => $times];
            }
        }
        $key = $bucket . ':' . $address;
        $uses = $kept[$key]['t'] ?? [];
        if (count($uses) >= $max) {
            auth_write_json($path, $kept);

            return max(1, $window - ($now - min($uses)));
        }
        if (!isset($kept[$key]) && count($kept) >= RATE_ADDRESS_MAX_KEYS) {
            // Full: the address heard from longest ago is let go, so a flood of addresses never shuts out everyone
            // else. Whoever floods already has more addresses than the cap, so this gives them nothing new.
            $stalest = null;
            foreach ($kept as $k => $entry) {
                if ($stalest === null || max($entry['t']) < max($kept[$stalest]['t'])) {
                    $stalest = $k;
                }
            }
            unset($kept[$stalest]);
        }
        $uses[] = $now;
        $kept[$key] = ['w' => $window, 't' => $uses];
        auth_write_json($path, $kept);

        return 0;
    });
}
