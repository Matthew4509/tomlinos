<?php
// The link to TOMLIN on a home PC: its limits, files and mailboxes (api/tomlin.php is the door that answers the
// requests). Each link's requests and answers wait in its box under the link's lock; see the door for the operations.
declare(strict_types=1);

const TOMLIN_PAIR_SECONDS = 600;     // a linking code lasts this long
const TOMLIN_PAIR_TRIES = 10;        // pair-ask and pair-answer together, per address, per TOMLIN_PAIR_SECONDS
const TOMLIN_REQUEST_BOX = 262144;   // the most characters a request's box may have
const TOMLIN_ANSWER_BOX = 87400;     // and one part of an answer
const TOMLIN_WAITING = 20;           // requests waiting for the home PC, per link
const TOMLIN_UNCOLLECTED = 120;      // a request the home PC has not collected in this many seconds is dropped
const TOMLIN_ANSWERS_KEPT = 600;     // seconds an answer is kept after its last part arrived
const TOMLIN_ANSWER_PARTS = 5000;    // parts of one answer
const TOMLIN_ENDING_PAST = 16;       // past those, the part that ends the answer is still taken, numbered up to this far past
const TOMLIN_ANSWER_BYTES = 16777216; // characters of answers kept per link at once
const TOMLIN_LINKS_EACH = 5;         // links per account
const TOMLIN_ASKS_AN_HOUR = 1200;    // requests one account may queue in an hour
const TOMLIN_WEB_ACTIVE = 120;       // seconds since the browser last asked that the home PC is told to look every second
const TOMLIN_BROWSER_OPS = ['open', 'pairing', 'confirm', 'links', 'remove', 'ask', 'answers'];
const TOMLIN_HOME_OPS = ['pair-ask', 'pair-answer', 'poll', 'answer', 'bye'];

function tomlin_dir(string $root): string
{
    $dir = $root . '/tomlin';
    if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) {
        throw new RuntimeException('the tomlin folder cannot be created');
    }

    return $dir;
}

/** Runs $fn holding the mailbox lock: the browser and the home PC must not write a mailbox over each other. */
function tomlin_locked(string $root, callable $fn): mixed
{
    $lock = fopen(tomlin_dir($root) . '/.lock', 'c');
    if ($lock === false || !flock($lock, LOCK_EX)) {
        throw new RuntimeException('the tomlin lock cannot be taken');
    }
    try {
        return $fn(tomlin_dir($root));
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

/** The JSON object a POST carried, read up to $limit bytes (a request's box is larger than API_SMALL_BODY). */
function tomlin_body(int $limit): array
{
    $raw = read_request_body($limit + 1);
    $body = strlen($raw) > $limit ? null : json_decode($raw, true);
    if (!is_array($body)) {
        api_fail(400, 'That request could not be read, or is too large.');
    }

    return $body;
}

/** Base64 with - and _ and no padding, $min to $max characters. */
function tomlin_b64url(mixed $v, int $min, int $max): bool
{
    return is_string($v) && strlen($v) >= $min && strlen($v) <= $max && preg_match('/^[A-Za-z0-9_-]+$/D', $v) === 1;
}

/** A name as either end may show it: 1 to 60 characters, no bar, no control characters, no space at either end. */
function tomlin_name(mixed $v): bool
{
    return is_string($v) && preg_match('/^[^|\x00-\x1f\x7f]{1,60}$/Du', $v) === 1 && trim($v) === $v && !str_contains($v, '  ');
}

function tomlin_hash(mixed $v): bool
{
    return is_string($v) && preg_match('/^[0-9a-f]{64}$/D', $v) === 1;
}

function tomlin_iso(int $time): string
{
    return gmdate('Y-m-d\TH:i:s\Z', $time);
}

function tomlin_box_path(string $dir, string $hash): string
{
    return "$dir/box-$hash.json";
}

/** A link's mark: a few bytes rewritten each time a request is queued, which a held poll watches without the lock. */
function tomlin_mark_path(string $dir, string $hash): string
{
    return "$dir/mark-$hash.txt";
}

/**
 * A link's mailbox with what has run out dropped: requests the home PC never collected, and answers kept too long.
 * 'changed' says something was dropped just now, so the caller writes it back.
 */
function tomlin_box(string $dir, string $hash): array
{
    $path = tomlin_box_path($dir, $hash);
    try {
        $box = auth_read_json($path, ['web' => 0, 'requests' => []]);
    } catch (AuthFileUnreadable $e) {
        // There but not readable just now: not damaged, so it is not set aside. The caller answers 503 "try again".
        throw $e;
    } catch (RuntimeException) {
        // Damaged (half written, a disk fault): set aside for a look, and the mailbox starts empty. Only requests and
        // answers in flight are lost; the link itself is in links.json.
        json_set_aside($path);
        $box = ['web' => 0, 'requests' => []];
    }
    $now = time();
    $kept = [];
    foreach ((array) ($box['requests'] ?? []) as $id => $r) {
        $taken = (int) ($r['taken'] ?? 0);
        $when = $taken > 0 ? (int) ($r['last'] ?? $taken) : (int) ($r['at'] ?? 0);
        $life = $taken > 0 ? TOMLIN_ANSWERS_KEPT : TOMLIN_UNCOLLECTED;
        // Dated further ahead than it could live (the server's clock ran fast, then was put right): run out, or it
        // would be kept until the clock caught up.
        $old = $now - $when > $life || $when - $now > $life;
        if (!$old) {
            $kept[(string) $id] = $r;
        }
    }

    return ['web' => (int) ($box['web'] ?? 0), 'requests' => $kept, 'changed' => count($kept) !== count((array) ($box['requests'] ?? []))];
}

function tomlin_box_write(string $dir, string $hash, array $box): void
{
    unset($box['changed']);
    auth_write_json(tomlin_box_path($dir, $hash), $box);
}

/** Notes that the browser asked just now, so the home PC is told to look more often for a while. */
function tomlin_web_seen(array &$box): void
{
    if (time() - $box['web'] >= 20) {
        $box['web'] = time();
        $box['changed'] = true;
    }
}

/**
 * The linkings under way. They live for minutes only, so a damaged file (cut short) is set aside and read as none,
 * and an entry of another shape is left out: one bad file must not stop every link, every account and every home PC.
 * A file that cannot be read just now still throws (answered "try again").
 */
function tomlin_pairings(string $dir): array
{
    $all = auth_read_mendable("$dir/pairings.json", []);

    return array_filter($all, static fn ($p): bool => is_array($p) && is_int($p['expires'] ?? null) && is_string($p['uid'] ?? null));
}

/**
 * The links, by tokenHash. A damaged file (cut short, not a JSON object, or holding an entry of another shape) is set
 * aside for a look, touched so its time says when, and what can still be proved is written back. A link that cannot be
 * proved is no link: its home PC is answered 401 like a removed one (it deletes its keys) and must be paired again.
 * One bad file must not stop every link, every account and every home PC. A file that cannot be read just now still
 * throws (answered "try again"), and is never taken for damage. Called holding the lock.
 */
function tomlin_links(string $dir): array
{
    $path = "$dir/links.json";
    try {
        $all = json_read_strict($path, []);
    } catch (JsonFileUnreadable) {
        throw new AuthFileUnreadable('a link file cannot be read just now (links.json)');
    } catch (JsonFileDamaged) {
        $all = null;
    }
    $good = [];
    foreach ($all ?? [] as $hash => $l) {
        if (tomlin_hash((string) $hash) && is_array($l) && is_string($l['uid'] ?? null) && is_string($l['name'] ?? null) && is_string($l['id'] ?? null)
            && is_int($l['made'] ?? null) && is_int($l['lastSeen'] ?? null) && is_string($l['version'] ?? null) && is_bool($l['live'] ?? null)) {
            $good[(string) $hash] = $l;
        }
    }
    if ($all === null || count($good) !== count($all)) {
        $aside = json_set_aside($path);
        if ($aside === null) {
            // Not moved (held by another program): answered "try again", and it is looked at again next time.
            throw new AuthFileUnreadable('a damaged link file cannot be set aside just now (links.json)');
        }
        @touch($aside);
        if ($good) {
            auth_write_json($path, $good);
        }
    }

    return $good;
}

/** When the link file was last found damaged and set aside, if that was in the last 30 days (for the browser to say why). */
function tomlin_links_damaged(string $dir): ?int
{
    $last = 0;
    foreach (glob("$dir/links.damaged-*.json") ?: [] as $copy) {
        $last = max($last, (int) @filemtime($copy));
    }

    return $last > 0 && time() - $last < 30 * 86400 ? $last : null;
}

/** A linking has run out: its time is up, or it is dated further ahead than a code lasts (the clock was put back). */
function tomlin_pairing_over(array $p): bool
{
    return (int) $p['expires'] < time() || (int) $p['expires'] > time() + TOMLIN_PAIR_SECONDS;
}

/** Linkings that have run out go, and with each the link it made if the browser never confirmed it. */
function tomlin_sweep(string $dir): void
{
    $pairings = tomlin_pairings($dir);
    $gone = array_filter($pairings, 'tomlin_pairing_over');
    if (!$gone) {
        return;
    }
    $links = tomlin_links($dir);
    $before = count($links);
    foreach ($gone as $pairId => $p) {
        unset($pairings[$pairId]);
        $hash = (string) ($p['tokenHash'] ?? '');
        if ($hash !== '' && isset($links[$hash]) && empty($links[$hash]['live'])) {
            unset($links[$hash]);
        }
    }
    auth_write_json("$dir/pairings.json", $pairings);
    if (count($links) !== $before) {
        auth_write_json("$dir/links.json", $links);
    }
}

/** Deletes a linking and the link it made, if that link is not live yet. */
function tomlin_drop_pairing(string $dir, array &$pairings, string $pairId): void
{
    $hash = (string) ($pairings[$pairId]['tokenHash'] ?? '');
    unset($pairings[$pairId]);
    if ($hash !== '') {
        $links = tomlin_links($dir);
        if (isset($links[$hash]) && empty($links[$hash]['live'])) {
            unset($links[$hash]);
            auth_write_json("$dir/links.json", $links);
        }
    }
}

/**
 * How many seconds a poll with nothing to hand out is held, waiting for a request: the home PC's "wait", but no more
 * than config.php's 'tomlin_hold' (0, no hold, when it is not set: holding keeps a PHP process busy per home PC). None
 * on PHP's own test server, which answers one call at a time (the browser's request would wait behind the held call).
 * DESKTOP_TOMLIN_HOLD sets the most outright, for the tests.
 */
function tomlin_hold(mixed $wait, mixed $configured): int
{
    $asked = is_int($wait) ? max(0, min(20, $wait)) : 0;
    $set = getenv('DESKTOP_TOMLIN_HOLD');
    if ($set !== false && $set !== '') {
        return min($asked, max(0, (int) $set));
    }
    if (PHP_SAPI === 'cli-server') {
        return 0;
    }

    return min($asked, is_int($configured) ? max(0, min(20, $configured)) : 0);
}

/** The link a home PC's token names, or 401: it was removed (or never was). */
function tomlin_link_of(string $dir, array $body): array
{
    if (($body['v'] ?? null) !== 1 || !tomlin_b64url($body['token'] ?? null, 43, 43)) {
        api_fail(400, 'That request does not fit: it needs v 1 and the link\'s token.');
    }
    $hash = hash('sha256', (string) $body['token']);
    $link = tomlin_links($dir)[$hash] ?? null;
    if ($link === null) {
        api_fail(401, 'No such link: it was removed in TOMLIN OS.');
    }
    $users = auth_users(dirname($dir));
    $user = $users[(string) $link['uid']] ?? null;
    if ($user === null) {
        // No accounts at all is a missing or emptied accounts list, not a removal: nobody's keys are dropped for it.
        if (!$users) {
            throw new AuthFileUnreadable('the accounts list is empty');
        }
        // The account was removed: its links went with it.
        $links = tomlin_links($dir);
        unset($links[$hash]);
        auth_write_json("$dir/links.json", $links);
        @unlink(tomlin_box_path($dir, $hash));
        @unlink(tomlin_mark_path($dir, $hash));
        api_fail(401, 'No such link: the TOMLIN OS account it belonged to was removed.');
    }
    // A switched-off account's home PC keeps its keys (403, not 401) and is let in again once the account is on.
    if (!empty($user['disabled'])) {
        api_fail(403, 'The TOMLIN OS account this link belongs to is switched off. Ask the owner of that TOMLIN OS to switch it on.', ['next' => 300]);
    }

    return [$hash, $link];
}

/** One of this account's live links, by its tokenHash, or a refusal. */
function tomlin_my_link(string $dir, array $body, string $uid): string
{
    $hash = $body['tokenHash'] ?? null;
    if (!tomlin_hash($hash)) {
        api_fail(400, 'That request does not name a link.');
    }
    $link = tomlin_links($dir)[$hash] ?? null;
    if ($link === null || (string) $link['uid'] !== $uid || empty($link['live'])) {
        // The mark tells this answer apart from a 401 put in front of the door (a host or proxy asking for a login).
        api_fail(401, 'No such link: it was removed, here or at the home PC.', ['link' => 'gone']);
    }

    return $hash;
}
