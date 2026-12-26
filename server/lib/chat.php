<?php
// Chat's rules and files (api/chat.php is the door that answers the requests): the limits, who is in which
// conversation, the public-key check, the fair trimming of a conversation and the sweep of vanished messages.
declare(strict_types=1);

const CHAT_KEEP = 5000;         // messages kept per conversation (the oldest go first)
const CHAT_KEEP_BYTES = 2097152; // and at most 2 MB of scrambled text per conversation: every look for new messages
                                 // reads each conversation's file, so one person sending huge messages must not make
                                 // that slow for everyone (2 MB is about 250,000 words)
const CHAT_PAGE = 200;          // messages per answer
const CHAT_ONLINE = 30;         // seconds since the last look that still counts as online
const CHAT_MAX_CT = 16384;      // base64 characters of one scrambled message (about 4,000 words)
const CHAT_VANISH_CHOICES = [0, 3, 7, 30]; // days messages are kept (Settings, the owner's choice); 0 = until deleted
const CHAT_GONE_KEPT = 1000;    // numbers of deleted messages remembered per conversation, so open screens drop them
                                 // (one delete is always remembered whole, even over that)
const CHAT_SWEEP = 60;          // seconds between sweeps of every conversation for messages past "vanish after"

function chat_dir(string $root): string
{
    $dir = $root . '/chat';
    if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) {
        throw new RuntimeException('the chat folder cannot be created');
    }

    return $dir;
}

/**
 * Everyone's "read up to here" marks (reads.json), person by person. A damaged file is set aside (kept, as
 * reads.damaged-<time>.json) and Chat starts again with no marks, never a 500 on every look for everyone. Older
 * messages then count as unread once, which opening the conversation clears: the safer way to be wrong, as no message
 * is hidden. One held by another program for a moment still says "try again", and is not set aside.
 */
function chat_reads(string $dir): array
{
    $valid = static function (array $reads): bool {
        foreach ($reads as $marks) {
            if (!is_array($marks)) {
                return false;
            }
        }

        return true;
    };
    try {
        return json_read_mendable("$dir/reads.json", [], $valid);
    } catch (JsonFileUnreadable) {
        throw new AuthFileUnreadable('a chat file cannot be read just now (reads.json)');
    }
}

/** Runs $fn holding the chat lock: two people sending at once must not write a conversation over each other. */
function chat_locked(string $root, callable $fn): mixed
{
    $lock = fopen(chat_dir($root) . '/.lock', 'c');
    if ($lock === false || !flock($lock, LOCK_EX)) {
        throw new RuntimeException('the chat lock cannot be taken');
    }
    try {
        return $fn(chat_dir($root));
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

/** Base64 of exactly $bytes bytes (or, with $max, of 1..$max characters). */
function chat_b64(string $value, int $bytes = 0, int $max = 0): bool
{
    if ($value === '' || !preg_match('#^[A-Za-z0-9+/]+={0,2}$#', $value)) {
        return false;
    }
    if ($max > 0) {
        return strlen($value) <= $max;
    }
    $raw = base64_decode($value, true);

    return $raw !== false && strlen($raw) === $bytes;
}

/**
 * A P-256 public key as the browser exports it ("raw": 65 bytes, starting 0x04), and a real point on the curve. A key
 * that is not (all zeros, say) is refused here: every browser handing out the General key would otherwise fail on it,
 * and from then on deletes would stop applying and new people would never get the key.
 */
function chat_pub_ok(string $pub): bool
{
    if (!chat_b64($pub, 65)) {
        return false;
    }
    $raw = base64_decode($pub, true);

    return $raw[0] === "\x04" && chat_on_curve(substr($raw, 1, 32), substr($raw, 33, 32));
}

/**
 * Is (x, y) on P-256: y² = x³ − 3x + b (mod p)? Worked out with whichever big-number support this PHP has (gmp, else
 * bcmath, else openssl's own check); with none of them the shape check above is all the server can do.
 */
function chat_on_curve(string $x, string $y): bool
{
    $p = '115792089210356248762697446949407573530086143415290314195533631308867097853951';
    $b = '41058363725152142129326129780047268409114441015993725554835256314039467401291';
    if (function_exists('gmp_init')) {
        $gx = gmp_import($x);
        $gy = gmp_import($y);
        $gp = gmp_init($p);
        if (gmp_cmp($gx, $gp) >= 0 || gmp_cmp($gy, $gp) >= 0) {
            return false;
        }
        $right = gmp_mod(gmp_add(gmp_sub(gmp_powm($gx, 3, $gp), gmp_mul($gx, 3)), gmp_init($b)), $gp);

        return gmp_cmp(gmp_powm($gy, 2, $gp), $right) === 0;
    }
    if (function_exists('bcpowmod')) {
        $dec = static function (string $bytes): string {
            $n = '0';
            foreach (str_split($bytes) as $c) {
                $n = bcadd(bcmul($n, '256', 0), (string) ord($c), 0);
            }

            return $n;
        };
        $dx = $dec($x);
        $dy = $dec($y);
        if (bccomp($dx, $p, 0) >= 0 || bccomp($dy, $p, 0) >= 0) {
            return false;
        }
        $right = bcmod(bcadd(bcsub(bcpowmod($dx, '3', $p, 0), bcmul($dx, '3', 0), 0), $b, 0), $p, 0);
        // bcmod of a negative number keeps the sign: brought back into 0..p-1.
        if (bccomp($right, '0', 0) < 0) {
            $right = bcadd($right, $p, 0);
        }

        return bccomp(bcpowmod($dy, '2', $p, 0), $right, 0) === 0;
    }
    if (function_exists('openssl_pkey_get_public')) {
        // OpenSSL refuses to load a public key whose point is not on its curve.
        $der = hex2bin('3059301306072a8648ce3d020106082a8648ce3d030107034200') . "\x04" . $x . $y;

        return openssl_pkey_get_public("-----BEGIN PUBLIC KEY-----\n" . chunk_split(base64_encode($der), 64, "\n") . "-----END PUBLIC KEY-----\n") !== false;
    }

    return true;
}

/** The conversations one person belongs to: General, and one Direct conversation with each other person. */
function chat_convs_of(string $uid, array $users): array
{
    $convs = ['general'];
    foreach ($users as $id => $_) {
        // A key of digits only comes back from PHP as a number: compared as text, as the ids are.
        if ((string) $id !== $uid) {
            $convs[] = chat_dm($uid, (string) $id);
        }
    }

    return $convs;
}

function chat_dm(string $a, string $b): string
{
    return strcmp($a, $b) < 0 ? "dm-$a-$b" : "dm-$b-$a";
}

/** The conversation named in a request, if this person is in it. */
function chat_conv(string $conv, string $uid, array $users): string
{
    if ($conv === 'general') {
        return $conv;
    }
    if (!preg_match('/^dm-([0-9a-f]{16})-([0-9a-f]{16})$/D', $conv, $m) || strcmp($m[1], $m[2]) >= 0) {
        api_fail(400, 'That is not a conversation.');
    }
    if (($m[1] !== $uid && $m[2] !== $uid) || !isset($users[$m[1]], $users[$m[2]])) {
        api_fail(403, 'That conversation is between other people.');
    }

    return $conv;
}

/** How many days messages are kept (0: until someone deletes them). */
function chat_vanish_days(string $dir): int
{
    $days = (int) (auth_read_json("$dir/settings.json", [])['vanishDays'] ?? 0);

    return in_array($days, CHAT_VANISH_CHOICES, true) ? $days : 0;
}

/**
 * Keeps a conversation within CHAT_KEEP messages and CHAT_KEEP_BYTES. Over a limit, the sender holding the most (bytes
 * for the size limit, messages for the count) loses their own oldest message first, so one person sending a great deal
 * pushes off only their own older messages, never everyone else's.
 * @param list<array{from: string, ct: string}> $messages oldest first
 * @return list<array> oldest first
 */
function chat_trim_fair(array $messages): array
{
    $bytes = [];
    $count = [];
    $allBytes = 0;
    foreach ($messages as $x) {
        $from = (string) ($x['from'] ?? '');
        $bytes[$from] = ($bytes[$from] ?? 0) + strlen((string) $x['ct']);
        $count[$from] = ($count[$from] ?? 0) + 1;
        $allBytes += strlen((string) $x['ct']);
    }
    $left = count($messages);
    while ($left > 1 && ($left > CHAT_KEEP || $allBytes > CHAT_KEEP_BYTES)) {
        $weigh = $left > CHAT_KEEP ? $count : $bytes;
        arsort($weigh);
        $who = (string) array_key_first($weigh);
        foreach ($messages as $i => $x) {
            if ((string) ($x['from'] ?? '') === $who) {
                $size = strlen((string) $x['ct']);
                $bytes[$who] -= $size;
                $count[$who]--;
                $allBytes -= $size;
                $left--;
                unset($messages[$i]);
                break;
            }
        }
    }

    return array_values($messages);
}

/**
 * A conversation, without the messages older than the owner's "vanish after" setting. 'pruned' says some were dropped
 * just now: a caller holding the lock writes the conversation back, so they leave the server's disk too. A caller reading
 * many conversations passes $days (chat_vanish_days) so settings.json is read once, not once a conversation.
 */
function chat_read_conv(string $dir, string $conv, ?int $days = null): array
{
    $c = auth_read_json("$dir/conv-$conv.json", ['next' => 1, 'messages' => []]);
    $messages = array_values((array) ($c['messages'] ?? []));
    $days ??= chat_vanish_days($dir);
    $kept = $days > 0 ? array_values(array_filter($messages, static fn (array $m): bool => (int) $m['at'] >= time() - $days * 86400)) : $messages;

    return ['next' => (int) ($c['next'] ?? 1), 'messages' => $kept, 'gone' => array_values(array_map('intval', (array) ($c['gone'] ?? []))),
        'deletes' => (int) ($c['deletes'] ?? 0), 'pruned' => count($kept) !== count($messages)];
}

function chat_write_conv(string $dir, string $conv, array $c): void
{
    unset($c['pruned']);
    auth_write_json("$dir/conv-$conv.json", $c);
}

/**
 * Drops the messages older than the owner's "vanish after" setting from EVERY conversation (run holding the lock), not
 * only the ones someone is looking at: a Direct conversation between two people who never open Chat again would
 * otherwise keep its messages on the server for ever. Every visit to Chat calls this, so it runs at most once a minute
 * (the marker file's time) to keep from reading every conversation on every poll.
 */
function chat_sweep_vanished(string $dir, bool $always = false, ?int $days = null): void
{
    $days ??= chat_vanish_days($dir);
    if ($days === 0) {
        return;
    }
    $marker = "$dir/.swept";
    clearstatcache(true, $marker);
    if (!$always && is_file($marker) && time() - (int) filemtime($marker) < CHAT_SWEEP) {
        return;
    }
    foreach (glob("$dir/conv-*.json") ?: [] as $file) {
        $conv = substr(basename($file, '.json'), 5);
        // One damaged or unreadable conversation (perhaps between two other people) is left as it is and skipped:
        // it must not stop Chat, or the owner's setting, for everyone.
        try {
            $c = chat_read_conv($dir, $conv, $days);
        } catch (RuntimeException) {
            continue;
        }
        if ($c['pruned']) {
            chat_write_conv($dir, $conv, $c);
        }
    }
    // A sweep forced by a settings change leaves the marker alone: the polls keep their own once-a-minute rhythm.
    if (!$always) {
        @touch($marker);
    }
}
