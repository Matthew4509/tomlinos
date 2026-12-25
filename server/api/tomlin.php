<?php
// The mailbox between a person's browser and their home PC running TOMLIN ("Tomlin - connect to local LLM network").
// The home PC only dials out: it asks here for sealed requests and hands back sealed answers. This file keeps sealed
// boxes, the public halves of a linking, and the SHA-256 of each home PC's pass. It never holds a key, the linking
// code or the PIN, and cannot read a request or an answer.
// Always POST, ?op=<name>, JSON in and out. Every refusal is { "error": "<plain words>" } with 400 (the body does not
// fit), 401 (no such link), 403 (to the home PC: the account it belongs to is switched off; keep the keys and ask again
// later), 404 (no such pairId, or it has run out), 409 (the browser has not confirmed the link yet) or 429 (too many
// tries: wait the "next" seconds given).
//
// From the browser (signed in, screen unlocked; these never take a token):
//   op=open      { v:1, pairId, ask:{ v:1, pub, nonce, name, mac } }   one linking open per account; a new one replaces it
//   op=pairing   { pairId }                    { answer:null } while waiting, then the home PC's answer
//   op=confirm   { pairId, ok }                true makes the link live; false deletes it
//   op=links     {}                            this account's links (and "damaged": when the link file was last set aside)
//   op=remove    { tokenHash }                 the home PC's next poll gets 401
//   op=ask       { tokenHash, id, box }        queues one sealed request
//   op=answers   { tokenHash, id, after }      the answer parts numbered above "after" (those up to it are dropped
//                                              here: the browser has them); also "taken" (the home PC has collected
//                                              the request) and "gone" (it is no longer kept: never collected in two
//                                              minutes, or its answers ran out)
// From the home PC (not signed in):
//   op=pair-ask     { v:1, pairId }            the browser's ask
//   op=pair-answer  { v:1, pairId, answer }    the first answer for a pairId is the only one taken
//   op=poll         { v:1, token, name, version, wait }   the requests waiting (each handed out once) and "next";
//                                              with none waiting the call is held up to "wait" seconds (20 at most)
//                                              and answers the moment one arrives. "next" is 0 (ask again at
//                                              once) after a held call or one that handed out a request
//   op=answer       { v:1, token, id, n, box, done }
//   op=bye          { v:1, token }             the link is deleted
// pair-ask and pair-answer are the only doors a stranger can try: 10 tries per address per 10 minutes across both.
declare(strict_types=1);

require __DIR__ . '/../lib/http.php';
require __DIR__ . '/../lib/auth.php';
require __DIR__ . '/../lib/outbound.php';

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

api_headers();
$op = query_str('op');
$fromBrowser = in_array($op, TOMLIN_BROWSER_OPS, true);
// The home PC is not the desktop's page, so it does not send the page's header; everything else is checked alike.
api_guard(false, $fromBrowser || !in_array($op, TOMLIN_HOME_OPS, true));

$config = api_config();
// Switched off unless config.php's 'tomlin_link' is true, 1, '1', 'true', 'on' or 'yes' (any case, spaces around ignored);
// false, 0, '', 'false', 'off', 'no', no line at all or anything else leaves it off. While off the door answers nothing
// else and keeps nothing. 503, so neither end takes it for a removed link (401) or a code that ran out (404) and drops its keys.
if (!config_on($config, 'tomlin_link')) {
    api_fail(503, 'The link to a home PC is switched off on this server.', ['off' => true, 'next' => 3600]);
}
$root = rtrim((string) $config['data_dir'], '/\\');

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

try {
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
        api_fail(400, 'This door only takes POST.');
    }

    // ---- The browser ----
    if ($fromBrowser) {
        [, , $me] = require_full($root);
        $uid = (string) $me['id'];
        $body = tomlin_body($op === 'ask' ? TOMLIN_REQUEST_BOX + 4096 : 8192);
        if (array_key_exists('token', $body)) {
            api_fail(400, 'The browser\'s doors never take a token.');
        }

        if ($op === 'open') {
            $pairId = $body['pairId'] ?? null;
            $ask = is_array($body['ask'] ?? null) ? $body['ask'] : [];
            if (($body['v'] ?? null) !== 1 || !tomlin_b64url($pairId, 22, 22) || ($ask['v'] ?? null) !== 1 || !tomlin_b64url($ask['pub'] ?? null, 87, 87)
                || !tomlin_b64url($ask['nonce'] ?? null, 22, 22) || !tomlin_name($ask['name'] ?? null) || !tomlin_b64url($ask['mac'] ?? null, 43, 43)) {
                api_fail(400, 'That linking request does not fit.');
            }
            $expires = time() + TOMLIN_PAIR_SECONDS;
            tomlin_locked($root, static function (string $dir) use ($uid, $pairId, $ask, $expires): void {
                tomlin_sweep($dir);
                $pairings = tomlin_pairings($dir);
                if (isset($pairings[$pairId]) && (string) $pairings[$pairId]['uid'] !== $uid) {
                    api_fail(400, 'That code cannot be used. Make a new one.');
                }
                $mine = array_filter(tomlin_links($dir), static fn (array $l): bool => (string) $l['uid'] === $uid && !empty($l['live']));
                if (count($mine) >= TOMLIN_LINKS_EACH) {
                    api_fail(400, 'This account has ' . TOMLIN_LINKS_EACH . ' links already. Remove one first.');
                }
                foreach ($pairings as $id => $p) {
                    if ((string) $p['uid'] === $uid) {
                        tomlin_drop_pairing($dir, $pairings, (string) $id);
                    }
                }
                $pairings[$pairId] = ['uid' => $uid, 'expires' => $expires, 'answer' => null, 'tokenHash' => '',
                    'ask' => ['v' => 1, 'pub' => $ask['pub'], 'nonce' => $ask['nonce'], 'name' => $ask['name'], 'mac' => $ask['mac']]];
                auth_write_json("$dir/pairings.json", $pairings);
            });
            api_json(['ok' => true, 'expires' => tomlin_iso($expires)]);
        }

        if ($op === 'pairing' || $op === 'confirm') {
            $pairId = $body['pairId'] ?? null;
            if (!tomlin_b64url($pairId, 22, 22) || ($op === 'confirm' && !is_bool($body['ok'] ?? null))) {
                api_fail(400, 'That request does not fit.');
            }
            $ok = ($body['ok'] ?? null) === true;
            $out = tomlin_locked($root, static function (string $dir) use ($uid, $pairId, $op, $ok): array {
                tomlin_sweep($dir);
                $pairings = tomlin_pairings($dir);
                $p = $pairings[$pairId] ?? null;
                if ($p === null || (string) $p['uid'] !== $uid) {
                    api_fail(404, 'No such code is waiting: it has run out, or was used.');
                }
                // The home PC took its answer back ("bye") before the browser confirmed: that linking is over.
                if ($p['answer'] !== null && !isset(tomlin_links($dir)[(string) $p['tokenHash']])) {
                    unset($pairings[$pairId]);
                    auth_write_json("$dir/pairings.json", $pairings);
                    api_fail(404, 'No such code is waiting: it has run out, or was used.');
                }
                if ($op === 'pairing') {
                    return ['answer' => $p['answer']];
                }
                if (!$ok) {
                    tomlin_drop_pairing($dir, $pairings, $pairId);
                    auth_write_json("$dir/pairings.json", $pairings);

                    return ['ok' => true];
                }
                $links = tomlin_links($dir);
                $hash = (string) $p['tokenHash'];
                if ($hash === '' || !isset($links[$hash])) {
                    api_fail(400, 'The home PC has not answered yet, so there is nothing to confirm.');
                }
                $links[$hash]['live'] = true;
                unset($pairings[$pairId]);
                auth_write_json("$dir/links.json", $links);
                auth_write_json("$dir/pairings.json", $pairings);

                return ['ok' => true];
            });
            api_json($out);
        }

        if ($op === 'links') {
            $list = tomlin_locked($root, static function (string $dir) use ($uid): array {
                tomlin_sweep($dir);
                $out = [];
                foreach (tomlin_links($dir) as $hash => $l) {
                    if ((string) $l['uid'] !== $uid || empty($l['live'])) {
                        continue;
                    }
                    // The app is open: the home PC is told to look for requests more often. Only a nudge: a mailbox
                    // that cannot be read just now never stops the list from answering.
                    try {
                        $box = tomlin_box($dir, (string) $hash);
                        tomlin_web_seen($box);
                        if ($box['changed']) {
                            tomlin_box_write($dir, (string) $hash, $box);
                        }
                    } catch (RuntimeException) {
                        // Left for the next call.
                    }
                    $out[] = ['tokenHash' => (string) $hash, 'name' => $l['name'], 'id' => $l['id'], 'made' => tomlin_iso((int) $l['made']),
                        'lastSeen' => empty($l['lastSeen']) ? null : tomlin_iso((int) $l['lastSeen']), 'version' => (string) ($l['version'] ?? '')];
                }

                $damaged = tomlin_links_damaged($dir);

                return ['links' => $out] + ($damaged === null ? [] : ['damaged' => tomlin_iso($damaged)]);
            });
            api_json($list);
        }

        if ($op === 'remove') {
            $hash = $body['tokenHash'] ?? null;
            if (!tomlin_hash($hash)) {
                api_fail(400, 'That request does not name a link.');
            }
            tomlin_locked($root, static function (string $dir) use ($uid, $hash): void {
                $links = tomlin_links($dir);
                if (isset($links[$hash]) && (string) $links[$hash]['uid'] === $uid) {
                    unset($links[$hash]);
                    auth_write_json("$dir/links.json", $links);
                    @unlink(tomlin_box_path($dir, $hash));
                    @unlink(tomlin_mark_path($dir, $hash));
                }
            });
            api_json(['ok' => true]);
        }

        if ($op === 'ask') {
            $id = $body['id'] ?? null;
            $sealed = $body['box'] ?? null;
            // The smallest box is a nonce and a check around nothing (28 bytes, 38 characters).
            if (!tomlin_b64url($sealed, 38, TOMLIN_REQUEST_BOX) || !is_string($id) || $id !== substr($sealed, 0, 16)) {
                api_fail(400, 'That request does not fit: its box is too large, or its id is not the box\'s own.');
            }
            // Room for it first: a request refused for "too many waiting" must not use up the hour's count.
            tomlin_locked($root, static function (string $dir) use ($uid, $body): void {
                $box = tomlin_box($dir, tomlin_my_link($dir, $body, $uid));
                if (count(array_filter($box['requests'], static fn (array $r): bool => empty($r['taken']))) >= TOMLIN_WAITING) {
                    api_fail(429, 'Too many requests are waiting for the home PC. Is it switched on, with remote connections allowed?', ['next' => 10, 'wait' => 10]);
                }
            });
            $wait = rate_take($root, $uid, 'tomlin', TOMLIN_ASKS_AN_HOUR, 3600);
            if ($wait > 0) {
                api_fail(429, 'That is a lot of requests to the home PC in an hour. Wait a few minutes, then carry on.', ['next' => $wait, 'wait' => $wait]);
            }
            tomlin_locked($root, static function (string $dir) use ($uid, $body, $id, $sealed): void {
                $hash = tomlin_my_link($dir, $body, $uid);
                $box = tomlin_box($dir, $hash);
                if (isset($box['requests'][$id])) {
                    api_fail(400, 'That request was sent already.');
                }
                $waiting = count(array_filter($box['requests'], static fn (array $r): bool => empty($r['taken'])));
                if ($waiting >= TOMLIN_WAITING) {
                    api_fail(429, 'Too many requests are waiting for the home PC. Is it switched on, with remote connections allowed?', ['next' => 10, 'wait' => 10]);
                }
                $box['web'] = time();
                $box['requests'][$id] = ['at' => time(), 'box' => $sealed, 'taken' => 0, 'last' => 0, 'done' => false, 'parts' => []];
                tomlin_box_write($dir, $hash, $box);
                // Says nothing but that something was asked: the request's own id is random, so it differs each time.
                @file_put_contents(tomlin_mark_path($dir, $hash), $id);
            });
            api_json(['ok' => true]);
        }

        if ($op === 'answers') {
            $id = $body['id'] ?? null;
            $after = $body['after'] ?? null;
            if (!tomlin_b64url($id, 16, 16) || !is_int($after) || $after < -1) {
                api_fail(400, 'That request does not fit.');
            }
            $out = tomlin_locked($root, static function (string $dir) use ($uid, $body, $id, $after): array {
                $hash = tomlin_my_link($dir, $body, $uid);
                $box = tomlin_box($dir, $hash);
                tomlin_web_seen($box);
                $r = $box['requests'][$id] ?? null;
                $parts = [];
                if ($r !== null) {
                    // The parts up to "after" have reached the browser: they need not be kept.
                    $keep = array_values(array_filter((array) $r['parts'], static fn (array $p): bool => (int) $p['n'] > $after));
                    if (count($keep) !== count((array) $r['parts'])) {
                        $box['requests'][$id]['parts'] = $keep;
                        $box['changed'] = true;
                    }
                    usort($keep, static fn (array $a, array $b): int => (int) $a['n'] <=> (int) $b['n']);
                    $size = 0;
                    foreach ($keep as $p) {
                        // About a megabyte an answer: a long chat arrives over a few asks, not in one huge reply.
                        if ($parts && ($size += strlen((string) $p['box'])) > 1048576) {
                            break;
                        }
                        $parts[] = ['n' => (int) $p['n'], 'box' => (string) $p['box'], 'done' => !empty($p['done'])];
                    }
                }
                if ($box['changed']) {
                    tomlin_box_write($dir, $hash, $box);
                }

                return ['parts' => $parts, 'taken' => $r !== null && !empty($r['taken']), 'gone' => $r === null];
            });
            api_json($out);
        }
    }

    // ---- The home PC ----
    if ($op === 'pair-ask' || $op === 'pair-answer') {
        $body = tomlin_body(8192);
        $ip = auth_throttle_ip((string) ($_SERVER['REMOTE_ADDR'] ?? ''));
        $wait = rate_take_address($root, $ip, 'tomlinpair', TOMLIN_PAIR_TRIES, TOMLIN_PAIR_SECONDS);
        if ($wait > 0) {
            api_fail(429, 'Too many tries from this address. Wait, then make a new code in TOMLIN OS.', ['next' => $wait, 'wait' => $wait]);
        }
        $pairId = $body['pairId'] ?? null;
        if (($body['v'] ?? null) !== 1 || !tomlin_b64url($pairId, 22, 22)) {
            api_fail(400, 'That request does not fit: it needs v 1 and a pairId.');
        }
        if ($op === 'pair-ask') {
            $ask = tomlin_locked($root, static function (string $dir) use ($pairId): ?array {
                tomlin_sweep($dir);
                $p = tomlin_pairings($dir)[$pairId] ?? null;

                // A code that has had its one answer is dead.
                return $p === null || $p['answer'] !== null ? null : $p['ask'];
            });
            if ($ask === null) {
                api_fail(404, 'No such code is waiting: it has run out, or was used.');
            }
            api_json(['ask' => $ask]);
        }
        $a = is_array($body['answer'] ?? null) ? $body['answer'] : [];
        if (($a['v'] ?? null) !== 1 || !tomlin_b64url($a['pub'] ?? null, 87, 87) || !tomlin_b64url($a['id'] ?? null, 8, 40) || !tomlin_name($a['name'] ?? null)
            || !tomlin_hash($a['tokenHash'] ?? null) || !tomlin_b64url($a['mac'] ?? null, 43, 43)) {
            api_fail(400, 'That answer does not fit.');
        }
        $answer = ['v' => 1, 'pub' => $a['pub'], 'id' => $a['id'], 'name' => $a['name'], 'tokenHash' => $a['tokenHash'], 'mac' => $a['mac']];
        tomlin_locked($root, static function (string $dir) use ($pairId, $answer): void {
            tomlin_sweep($dir);
            $pairings = tomlin_pairings($dir);
            $p = $pairings[$pairId] ?? null;
            if ($p === null || $p['answer'] !== null) {
                api_fail(404, 'No such code is waiting: it has run out, or was used.');
            }
            $links = tomlin_links($dir);
            if (isset($links[$answer['tokenHash']])) {
                api_fail(400, 'That answer names a link that exists already.');
            }
            $pairings[$pairId]['answer'] = $answer;
            $pairings[$pairId]['tokenHash'] = $answer['tokenHash'];
            // Not live until the browser has checked the answer and confirmed: until then the home PC's polls get 409.
            $links[$answer['tokenHash']] = ['uid' => $p['uid'], 'name' => $answer['name'], 'id' => $answer['id'], 'made' => time(), 'lastSeen' => 0, 'version' => '', 'live' => false];
            auth_write_json("$dir/links.json", $links);
            auth_write_json("$dir/pairings.json", $pairings);
        });
        api_json(['ok' => true]);
    }

    if ($op === 'poll') {
        $body = tomlin_body(8192);
        $version = $body['version'] ?? null;
        $hold = tomlin_hold($body['wait'] ?? 0, $config['tomlin_hold'] ?? 0);
        $hash = '';
        $look = static function (string $dir) use ($body, $version, $hold, &$hash): array {
            tomlin_sweep($dir);
            [$hash, $link] = tomlin_link_of($dir, $body);
            if (!tomlin_name($body['name'] ?? null) || !is_string($version) || preg_match('/^[\x20-\x7e]{0,40}$/D', $version) !== 1) {
                api_fail(400, 'That request does not fit: it needs this PC\'s name and version.');
            }
            if (empty($link['live'])) {
                api_fail(409, 'The link is not confirmed in TOMLIN OS yet.', ['next' => 2]);
            }
            $now = time();
            if ($link['name'] !== $body['name'] || $link['version'] !== $version || $now - (int) $link['lastSeen'] >= 30) {
                $links = tomlin_links($dir);
                $links[$hash] = ['name' => $body['name'], 'version' => $version, 'lastSeen' => $now] + $link;
                auth_write_json("$dir/links.json", $links);
            }
            $box = tomlin_box($dir, $hash);
            $requests = [];
            foreach ($box['requests'] as $id => $r) {
                if (empty($r['taken'])) {
                    // Handed out once: the sealed request itself need not be kept, only that an answer is expected.
                    $requests[] = ['id' => (string) $id, 'box' => (string) $r['box']];
                    $box['requests'][$id] = ['box' => null, 'taken' => $now, 'last' => $now] + $r;
                    $box['changed'] = true;
                }
            }
            if ($box['changed']) {
                tomlin_box_write($dir, $hash, $box);
            }

            // "next": how many seconds the home PC waits before asking again. 0 (ask again at once) after a call
            // that is held, so one is always waiting and a request is heard of within a quarter of a second; and 0
            // after a call that handed out a request, since a chat's Stop, or the next request, may follow at once.
            // A call answered at once with nothing says 1 or more, or the home PC would ask in a tight loop: every
            // second on this computer's own test server (where it costs nothing), and on a host that cannot hold a
            // call, every second while the app is open in a browser and every five when it is not.
            if ($hold > 0 || $requests) {
                return ['requests' => $requests, 'next' => 0];
            }

            return ['requests' => [], 'next' => api_is_local() || $now - $box['web'] < TOMLIN_WEB_ACTIVE ? 1 : 5];
        };
        $out = tomlin_locked($root, $look);
        // Nothing waiting: the call is held (not on PHP's own one-at-a-time test server, where it would hold up the
        // browser's request too) until a request arrives or the home PC's "wait" is up. The lock is not held meanwhile.
        if ($hold > 0) {
            // Where waiting counts towards PHP's time limit (Windows), the wait must fit inside it.
            @set_time_limit($hold + 30);
        }
        $until = microtime(true) + $hold;
        $checked = microtime(true);
        $mark = tomlin_mark_path(tomlin_dir($root), $hash);
        $stamp = (string) @file_get_contents($mark);
        while (!$out['requests'] && microtime(true) < $until && !connection_aborted()) {
            usleep(200000);
            $now = (string) @file_get_contents($mark);
            // The link's mark changing is how a new request shows (a file's own time only counts whole seconds, and
            // two requests can come within one); every two seconds the link itself is looked at again too (removed
            // in the browser: 401 then, not when the wait is up).
            if ($now === $stamp && microtime(true) - $checked < 2) {
                continue;
            }
            $stamp = $now;
            $out = tomlin_locked($root, $look);
            $checked = microtime(true);
        }
        api_json($out);
    }

    if ($op === 'answer') {
        $body = tomlin_body(TOMLIN_ANSWER_BOX + 4096);
        $id = $body['id'] ?? null;
        $n = $body['n'] ?? null;
        $sealed = $body['box'] ?? null;
        tomlin_locked($root, static function (string $dir) use ($body, $id, $n, $sealed): void {
            [$hash, $link] = tomlin_link_of($dir, $body);
            // The part that ends an answer is taken even past the most parts, so the browser hears that it ended: the
            // home PC numbers it after the parts that were refused, so it may be a few places on.
            $most = ($body['done'] ?? null) === true ? TOMLIN_ANSWER_PARTS + TOMLIN_ENDING_PAST : TOMLIN_ANSWER_PARTS;
            if (!tomlin_b64url($id, 16, 16) || !is_int($n) || $n < 0 || $n >= $most || !tomlin_b64url($sealed, 38, TOMLIN_ANSWER_BOX) || !is_bool($body['done'] ?? null)) {
                api_fail(400, 'That answer does not fit: its box is too large, or a part is missing.');
            }
            $box = tomlin_box($dir, $hash);
            $r = $box['requests'][$id] ?? null;
            if (empty($link['live']) || $r === null || empty($r['taken'])) {
                api_fail(400, 'No request with that id is waiting for an answer.');
            }
            foreach ((array) $r['parts'] as $p) {
                if ((int) $p['n'] === $n) {
                    return; // sent again after an answer that did not get through: it is here already
                }
            }
            if (!empty($r['done'])) {
                api_fail(400, 'That answer has ended already.');
            }
            $kept = 0;
            foreach ($box['requests'] as $other) {
                foreach ((array) $other['parts'] as $p) {
                    $kept += strlen((string) $p['box']);
                }
            }
            if ($kept + strlen($sealed) > TOMLIN_ANSWER_BYTES) {
                api_fail(400, 'Too much is waiting for the browser to collect. That answer was not kept.');
            }
            $box['requests'][$id]['parts'][] = ['n' => $n, 'box' => $sealed, 'done' => $body['done']];
            $box['requests'][$id]['done'] = $body['done'];
            $box['requests'][$id]['last'] = time();
            tomlin_box_write($dir, $hash, $box);
        });
        api_json(['ok' => true]);
    }

    if ($op === 'bye') {
        $body = tomlin_body(8192);
        tomlin_locked($root, static function (string $dir) use ($body): void {
            [$hash] = tomlin_link_of($dir, $body);
            $links = tomlin_links($dir);
            unset($links[$hash]);
            auth_write_json("$dir/links.json", $links);
            @unlink(tomlin_box_path($dir, $hash));
            @unlink(tomlin_mark_path($dir, $hash));
        });
        api_json(['ok' => true]);
    }

    api_fail(400, 'This door does not know that request.');
} catch (AuthFileUnreadable $busy) {
    error_log('tomlin.php: ' . $busy->getMessage());
    header('Retry-After: 5');
    api_fail(503, 'The server could not read its files just now. Try again in a moment; nothing was changed.');
} catch (Throwable $error) {
    error_log('tomlin.php: ' . $error->getMessage());
    api_fail(500, 'The server could not finish (the reason is in its error log). Try again.');
}
