<?php
// Chat for the Chat app: General (everyone with an account on this TOMLIN OS) and Direct (two people). The browser
// encrypts every message before sending it (src/apps/chat/crypto.ts); this file keeps scrambled text, each person's
// public key, and the General key wrapped separately for each person. It cannot read a message itself. But the browsers
// hand the General key to every account this file lists, unasked, so a server changed to list a made-up account would
// be handed General's key and could read General from then on; Direct conversations have safety codes for that.
//   GET  op=state                    people (name, public key, online, whether their files are encrypted), the General
//                                    key wrapped for me, and per conversation its newest message and my unread count
//   POST op=key                      my public key {pub}; replacing one needs {replace:true} (my old messages then
//                                    cannot be opened, and my General key is handed to me again by someone who has it)
//   POST op=wrap                     the General key for someone {user, epoch, fromPub, iv, ct}; {genesis:true} makes
//                                    the first one (only while nobody holds a General key)
//   GET  op=messages&conv=&after=    up to 200 messages after that number, and the numbers of messages deleted
//   POST op=send                     {conv, iv, ct, epoch, sid}: sid, the page's id for the message, so a try sent
//                                    again is answered with the message the first try kept, never kept twice
//   POST op=read                     {conv, id}: read up to there
//   POST op=delete                   {conv, id}: one of my messages, gone from the server for everyone; {conv, mine:true}
//                                    all of mine there; the owner may also delete anyone's in General, or {conv:'general',
//                                    all:true} every message in it
//   GET  op=settings                 how many days messages are kept (0: until deleted)
//   POST op=settings                 owner only: {vanishDays, password, code} 0, 3, 7 or 30; older messages are deleted
//                                    from the server
//   POST op=reset                    owner only: {password, code} a new General key; messages under the old one can no
//                                    longer be opened
// Nobody signed in: 401. Screen locked: 423.
declare(strict_types=1);

require __DIR__ . '/../lib/http.php';
require __DIR__ . '/../lib/auth.php';
require __DIR__ . '/../lib/outbound.php';
require __DIR__ . '/../lib/chat.php';

api_headers();
api_answer_faults('Chat', 'Nothing was lost; try again.', 'Try again in a moment; nothing was changed.');
api_guard();

$config = api_config();
$root = rtrim((string) $config['data_dir'], '/\\');
[, , $me] = require_full($root);
$uid = (string) $me['id'];
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$op = query_str('op');

$users = auth_users($root);
chat_dir($root); // made on the first visit, whatever the request (a refused one included)

if ($method === 'GET' && $op === 'state') {
    $out = chat_locked($root, static function (string $dir) use ($uid, $users): array {
        $days = chat_vanish_days($dir);
        chat_sweep_vanished($dir, false, $days);
        $now = time();
        // Who is online is a nicety: a cut-short presence file is set aside and started again, never a 500 for everyone.
        $presence = auth_read_mendable("$dir/presence.json", []);
        // A stamp dated ahead (a clock that once ran fast) is not believed: it would show someone online until that date.
        $seen = static function (string $id) use (&$presence, $now): int {
            $t = (int) ($presence[$id] ?? 0);
            return $t > $now + 60 ? 0 : $t;
        };
        if ($now - $seen($uid) >= 10) {
            $presence[$uid] = $now;
            auth_write_json("$dir/presence.json", $presence);
        }
        $keys = auth_read_json("$dir/keys.json", []);
        $general = auth_read_json("$dir/general.json", ['epoch' => 1, 'wraps' => []]);
        $reads = auth_read_json("$dir/reads.json", [])[$uid] ?? [];
        $people = [];
        foreach ($users as $id => $u) {
            $id = (string) $id; // a key of digits only comes back from PHP as a number
            $people[] = [
                'id' => $id, 'name' => $u['name'], 'display' => $u['display'], 'me' => $id === $uid,
                'pub' => $keys[$id]['pub'] ?? null,
                'online' => $now - $seen($id) < CHAT_ONLINE,
                'encrypted' => ($u['vault']['state'] ?? 'off') === 'on',
                'disabled' => !empty($u['disabled']),
                'hasGeneral' => isset($general['wraps'][$id]),
            ];
        }
        $convs = [];
        foreach (chat_convs_of($uid, $users) as $conv) {
            $c = chat_read_conv($dir, $conv, $days);
            if ($c['pruned']) {
                chat_write_conv($dir, $conv, $c);
            }
            $read = (int) ($reads[$conv] ?? 0);
            $last = end($c['messages']) ?: null;
            $unread = 0;
            foreach ($c['messages'] as $m) {
                if ($m['id'] > $read && $m['from'] !== $uid) {
                    $unread++;
                }
            }
            $convs[$conv] = ['last' => $last ? (int) $last['id'] : 0, 'lastAt' => $last ? (int) $last['at'] : 0, 'unread' => $unread, 'deletes' => $c['deletes']];
        }

        return [
            'me' => $uid, 'people' => $people, 'convs' => (object) $convs, 'vanishDays' => $days,
            'general' => ['epoch' => (int) $general['epoch'], 'wrap' => $general['wraps'][$uid] ?? null, 'started' => count((array) $general['wraps']) > 0],
        ];
    });
    api_json($out);
}

if ($method === 'GET' && $op === 'messages') {
    $conv = chat_conv(query_str('conv'), $uid, $users);
    $after = max(0, (int) ($_GET['after'] ?? 0));
    $out = chat_locked($root, static function (string $dir) use ($conv, $after): array {
        $c = chat_read_conv($dir, $conv);
        if ($c['pruned']) {
            chat_write_conv($dir, $conv, $c);
        }
        $newer = array_values(array_filter($c['messages'], static fn (array $m): bool => $m['id'] > $after));
        // A sender's send ids are their own: not handed to the others in the conversation.
        $newer = array_map(static function (array $m): array {
            unset($m['sid']);
            return $m;
        }, $newer);

        return ['messages' => array_slice($newer, 0, CHAT_PAGE), 'more' => count($newer) > CHAT_PAGE, 'gone' => $c['gone'], 'deletes' => $c['deletes']];
    });
    api_json($out);
}

if ($method === 'GET' && $op === 'settings') {
    api_json(['vanishDays' => chat_locked($root, static fn (string $dir): int => chat_vanish_days($dir)), 'owner' => !empty($me['admin'])]);
}

if ($method !== 'POST') {
    api_fail(405, 'Chat only reads with GET state, messages and settings.');
}
$body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);

if ($op === 'key') {
    $pub = body_str($body, 'pub');
    if (!chat_pub_ok($pub)) {
        api_fail(400, 'That is not a chat key.');
    }
    $replace = ($body['replace'] ?? false) === true;
    chat_locked($root, static function (string $dir) use ($uid, $pub, $replace): void {
        $keys = auth_read_json("$dir/keys.json", []);
        $old = $keys[$uid]['pub'] ?? null;
        if ($old === $pub) {
            return;
        }
        if ($old !== null && !$replace) {
            api_fail(409, 'You already have a chat key on another device or from before. Replacing it means your earlier messages can no longer be opened here.', ['exists' => true]);
        }
        $keys[$uid] = ['pub' => $pub, 'set' => time()];
        auth_write_json("$dir/keys.json", $keys);
        // A General key wrapped for the old key is no use to the new one; someone who holds it wraps it again.
        $general = auth_read_json("$dir/general.json", ['epoch' => 1, 'wraps' => []]);
        if (isset($general['wraps'][$uid])) {
            unset($general['wraps'][$uid]);
            auth_write_json("$dir/general.json", $general);
        }
    });
    api_json(['ok' => true]);
}

if ($op === 'wrap') {
    $for = body_str($body, 'user');
    $wrap = ['from' => $uid, 'fromPub' => body_str($body, 'fromPub'), 'toPub' => body_str($body, 'toPub'), 'iv' => body_str($body, 'iv'), 'ct' => body_str($body, 'ct')];
    if (!isset($users[$for]) || !chat_pub_ok($wrap['fromPub']) || !chat_pub_ok($wrap['toPub']) || !chat_b64($wrap['iv'], 12) || !chat_b64($wrap['ct'], 48)) {
        api_fail(400, 'That is not a General key for someone here.');
    }
    $epoch = (int) ($body['epoch'] ?? 0);
    $genesis = ($body['genesis'] ?? false) === true;
    chat_locked($root, static function (string $dir) use ($uid, $for, $wrap, $epoch, $genesis): void {
        $keys = auth_read_json("$dir/keys.json", []);
        $general = auth_read_json("$dir/general.json", ['epoch' => 1, 'wraps' => []]);
        if ($epoch !== (int) $general['epoch']) {
            api_fail(409, 'The General key was changed a moment ago. Chat will pick up the new one.', ['stale' => true]);
        }
        if (($keys[$uid]['pub'] ?? null) !== $wrap['fromPub']) {
            api_fail(409, 'Your chat key changed on another device. Close Chat and open it again.', ['stale' => true]);
        }
        if ($genesis) {
            if ($for !== $uid || count((array) $general['wraps']) > 0) {
                api_fail(409, 'Someone started the General key a moment ago. Chat will pick it up.', ['stale' => true]);
            }
        } else {
            // Only someone who holds the key can hand it on, only to a person with a chat key, and never over a
            // key they already have (that would let one person swap in a key of their own for somebody else).
            if (!isset($general['wraps'][$uid])) {
                api_fail(403, 'You do not hold the General key yet, so you cannot hand it on.');
            }
            if (!isset($keys[$for]) || isset($general['wraps'][$for])) {
                api_fail(409, 'That person does not need the General key from you.', ['stale' => true]);
            }
        }
        // The wrap names the key it was made for. Made for a key that person has since replaced, it can never be
        // opened, yet it would mark them as holding the General key, and nobody would wrap it for them again.
        if (($keys[$for]['pub'] ?? null) !== $wrap['toPub']) {
            api_fail(409, 'That person\'s chat key changed a moment ago. Chat will hand the General key to the new one.', ['stale' => true]);
        }
        $general['wraps'][$for] = $wrap;
        auth_write_json("$dir/general.json", $general);
    });
    api_json(['ok' => true]);
}

if ($op === 'send') {
    $conv = chat_conv(body_str($body, 'conv'), $uid, $users);
    $iv = body_str($body, 'iv');
    $ct = body_str($body, 'ct');
    if (!chat_b64($iv, 12) || !chat_b64($ct, 0, CHAT_MAX_CT)) {
        api_fail(400, 'That message is too long to send in one go. Split it into shorter messages.');
    }
    $wait = rate_take($root, $uid, 'chat', 1200, 3600);
    if ($wait > 0) {
        api_fail(429, 'That is a lot of messages in an hour. Wait a few minutes, then carry on.', ['wait' => $wait]);
    }
    $epoch = (int) ($body['epoch'] ?? 0);
    // The page's id for this message (W18-P1-1): a try sent again, its answer lost or an error after the message was
    // kept, is answered with the message the first try kept. It is kept on the message, written with it in one go.
    if (array_key_exists('sid', $body) && !(is_string($body['sid']) && preg_match('/^[A-Za-z0-9-]{8,64}$/D', $body['sid']))) {
        api_fail(400, 'The desktop sent a request the server could not read. Reload the page and try again.');
    }
    $sid = (string) ($body['sid'] ?? '');
    $message = chat_locked($root, static function (string $dir) use ($uid, $conv, $iv, $ct, $epoch, $sid): array {
        $c = chat_read_conv($dir, $conv);
        $markRead = static function (int $id) use ($dir, $uid, $conv): void {
            // Sending is reading: your own message never counts as unread, and nor does anything above it.
            $reads = auth_read_json("$dir/reads.json", []);
            $reads[$uid][$conv] = max($id, (int) ($reads[$uid][$conv] ?? 0));
            auth_write_json("$dir/reads.json", $reads);
        };
        if ($sid !== '') {
            foreach (array_reverse($c['messages']) as $kept) {
                if (($kept['sid'] ?? '') === $sid && (string) $kept['from'] === $uid) {
                    // Kept already: its read mark is written now in case that is what failed the first time.
                    $markRead((int) $kept['id']);
                    unset($kept['sid']);
                    return $kept;
                }
            }
        }
        $m = ['id' => 0, 'from' => $uid, 'at' => time(), 'iv' => $iv, 'ct' => $ct];
        if ($conv === 'general') {
            $general = auth_read_json("$dir/general.json", ['epoch' => 1, 'wraps' => []]);
            if ($epoch !== (int) $general['epoch'] || !isset($general['wraps'][$uid])) {
                api_fail(409, 'The General key changed. Chat will pick up the new one; then send again.', ['stale' => true]);
            }
            $m['epoch'] = $epoch;
        }
        $m['id'] = $c['next'];
        $c['next']++;
        $c['messages'][] = $sid !== '' ? $m + ['sid' => $sid] : $m;
        $c['messages'] = chat_trim_fair($c['messages']);
        chat_write_conv($dir, $conv, $c);
        $markRead($m['id']);

        return $m;
    });
    api_json(['message' => $message]);
}

if ($op === 'read') {
    $conv = chat_conv(body_str($body, 'conv'), $uid, $users);
    $id = $body['id'] ?? null;
    if (!is_int($id) || $id < 0) {
        api_fail(400, 'Which message? Nothing was marked as read.');
    }
    chat_locked($root, static function (string $dir) use ($uid, $conv, $id): void {
        // Never past the newest message there is: a mark beyond it would hide every later message from the unread count.
        $id = min($id, (int) (auth_read_json("$dir/conv-$conv.json", ['next' => 1])['next'] ?? 1) - 1);
        $reads = auth_read_json("$dir/reads.json", []);
        if ($id > (int) ($reads[$uid][$conv] ?? 0)) {
            $reads[$uid][$conv] = $id;
            auth_write_json("$dir/reads.json", $reads);
        }
    });
    api_json(['ok' => true]);
}

if ($op === 'delete') {
    $conv = chat_conv(body_str($body, 'conv'), $uid, $users);
    $id = (int) ($body['id'] ?? 0);
    $mine = ($body['mine'] ?? false) === true;
    $all = ($body['all'] ?? false) === true;
    $owner = !empty($me['admin']);
    if ($all && !($owner && $conv === 'general')) {
        api_fail(403, 'Only the owner can clear General, and nobody can clear a Direct conversation for the other person: delete your own messages there.');
    }
    if (!$all && !$mine && $id < 1) {
        api_fail(400, 'Which message? Nothing was deleted.');
    }
    $count = chat_locked($root, static function (string $dir) use ($conv, $id, $mine, $all, $uid, $owner): int {
        $c = chat_read_conv($dir, $conv);
        $drop = [];
        foreach ($c['messages'] as $m) {
            $hit = $all || ($mine ? $m['from'] === $uid : (int) $m['id'] === $id);
            if (!$hit) {
                continue;
            }
            // One message: the sender's own, or (in General) the owner's to remove.
            if (!$all && !$mine && $m['from'] !== $uid && !($owner && $conv === 'general')) {
                api_fail(403, 'You can delete only your own messages.');
            }
            $drop[] = (int) $m['id'];
        }
        if (!$drop) {
            if (!$all && !$mine) {
                api_fail(404, 'That message is no longer there (it was deleted, or it vanished with age).');
            }

            return 0;
        }
        $c['messages'] = array_values(array_filter($c['messages'], static fn (array $m): bool => !in_array((int) $m['id'], $drop, true)));
        // One delete is always remembered whole, however many messages it took (Clear General over a thousand): an
        // open screen told of only the last thousand would keep showing the rest until it reloaded.
        $c['gone'] = array_slice(array_merge($c['gone'], $drop), -max(CHAT_GONE_KEPT, count($drop)));
        $c['deletes'] += count($drop);
        chat_write_conv($dir, $conv, $c);

        return count($drop);
    });
    api_json(['ok' => true, 'deleted' => $count]);
}

if ($op === 'settings') {
    require_admin($me);
    $days = $body['vanishDays'] ?? null;
    if (!is_int($days) || !in_array($days, CHAT_VANISH_CHOICES, true)) {
        api_fail(400, 'Messages can vanish after 3, 7 or 30 days, or be kept until deleted (0).');
    }
    // Everyone's messages: the owner's own password (and code) first, so someone at the owner's unlocked, unattended
    // desktop cannot delete them.
    // The two-step code is used up only once the change goes ahead (under Chat's lock, just before the write).
    $proof = confirm_identity($root, $me, $body, false);
    chat_locked($root, static function (string $dir) use ($days, $root, $me, $proof): void {
        auth_proof_use_or_fail($root, $me, $proof);
        auth_write_json("$dir/settings.json", ['vanishDays' => $days]);
        // Older messages go from every conversation now, not only when each is next opened.
        chat_sweep_vanished($dir, true);
    });
    api_json(['ok' => true, 'vanishDays' => $days]);
}

if ($op === 'reset') {
    require_admin($me);
    // Everyone loses General's old messages: the owner's own password (and code) first, as above.
    $proof = confirm_identity($root, $me, $body, false);
    $epoch = chat_locked($root, static function (string $dir) use ($root, $me, $proof): int {
        auth_proof_use_or_fail($root, $me, $proof);
        $general = auth_read_json("$dir/general.json", ['epoch' => 1, 'wraps' => []]);
        $general = ['epoch' => (int) $general['epoch'] + 1, 'wraps' => []];
        auth_write_json("$dir/general.json", $general);

        return $general['epoch'];
    });
    api_json(['ok' => true, 'epoch' => $epoch]);
}

api_fail(400, 'Chat does not know that request.');
