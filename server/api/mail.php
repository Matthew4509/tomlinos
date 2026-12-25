<?php
// Mail for the Mail app: reads a mailbox over IMAP and sends over SMTP, for the signed-in person. Every request is a
// POST carrying the mailbox settings and password (kept in the person's own files, sealed with their key when file
// encryption is on); the server uses the password for this one request and keeps nothing.
//   op=test      sign in to both servers and say what worked
//   op=folders   every folder, its special use and its unread count
//   op=list      a page of message headers in a folder (newest first), or those matching search words
//   op=message   one whole message (base64), marked read
//   op=flag      read/unread, flagged
//   op=move      to another folder; op=delete: to the bin folder, or for good when already there
//   op=send      send (and put a copy in Sent, except where the provider does that itself)
//   op=draft     keep the message being written in Drafts, in place of its last saved copy
// Each person has 900 requests an hour and 100 sent messages a day.
declare(strict_types=1);

require __DIR__ . '/../lib/http.php';
require __DIR__ . '/../lib/auth.php';
require __DIR__ . '/../lib/outbound.php';
require __DIR__ . '/../lib/mailnet.php';

/** Seconds a send in progress holds its id (longer than the 10-minute wait for the sending server's answer). Defined
 *  here, before the requests below run: a top-level const further down is not defined yet when they reach it. */
const MAIL_SEND_PENDING = 1200;

api_headers();
api_answer_faults('Mail');
api_guard();

$config = api_config();
$root = rtrim((string) $config['data_dir'], '/\\');
[, , $user] = require_full($root);
$uid = (string) $user['id'];

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    api_fail(405, 'Mail requests are sent as POST.');
}
$op = query_str('op');
// 18 MB of attachments is about 24 MB once base64-encoded in the request; more would not fit a 25 MB mail limit
// and would risk the host's 128 MB PHP memory limit while the message is built.
$max = $op === 'send' || $op === 'draft' ? 26 * 1048576 : 65536;
$body = api_body_limited($max, $op === 'send' ? 'That message with its attachments is over 18 MB of files. Mail servers such as Gmail refuse bigger messages; send the files in several messages.' : 'The request is too big.');
$wait = rate_take($root, $uid, 'mail', 900, 3600);
if ($wait > 0) {
    api_fail(429, 'That is a lot of mail requests in an hour. Wait a few minutes, then try again.', ['wait' => $wait]);
}

/** The mailbox settings from the request, checked. */
function mail_account(array $body): array
{
    $a = is_array($body['account'] ?? null) ? $body['account'] : [];
    $server = static function ($s, string $what): array {
        $s = is_array($s) ? $s : [];
        $host = strtolower(trim(body_str($s, 'host')));
        $port = mail_int($s['port'] ?? 0);
        $security = body_str($s, 'security');
        if ($host === '' || $port < 1 || $port > 65535 || !in_array($security, ['ssl', 'starttls', 'none'], true)) {
            api_fail(400, "The $what server settings are not complete.");
        }

        return [$host, $port, $security];
    };
    $userName = body_str($a, 'user');
    $password = body_str($a, 'password');
    if ($userName === '' || $password === '' || strlen($userName) > 320 || strlen($password) > 1024) {
        api_fail(400, 'The mailbox name and password are needed.');
    }

    return ['imap' => $server($a['imap'] ?? null, 'incoming (IMAP)'), 'smtp' => $server($a['smtp'] ?? null, 'sending (SMTP)'), 'user' => $userName, 'password' => $password];
}

/**
 * A whole number sent in the request (a message's number, a port): 0 for anything else, a fraction, text, or a number
 * past any a mail server gives (1e30 read as a whole number is a PHP warning in the log, and another number).
 */
function mail_int(mixed $v): int
{
    if (is_int($v)) {
        return $v;
    }
    if (is_float($v)) {
        return is_finite($v) && floor($v) === $v && abs($v) <= 9007199254740992 ? (int) $v : 0;
    }

    return is_string($v) && preg_match('/^\s*-?\d{1,18}\s*$/D', $v) ? (int) trim($v) : 0;
}

function mail_uids(array $body): array
{
    $u = array_values(array_filter(array_map('mail_int', is_array($body['uids'] ?? null) ? $body['uids'] : []), static fn ($x) => $x > 0));
    if (!$u || count($u) > 500) {
        api_fail(400, 'Choose between 1 and 500 messages.');
    }

    return $u;
}

function mail_folder(array $body, string $key = 'folder'): string
{
    $f = body_str($body, $key);
    if ($f === '' || strlen($f) > 500 || preg_match('/[\r\n\0]/', $f)) {
        api_fail(400, 'That folder name cannot be used.');
    }

    return $f;
}

$acct = mail_account($body);
$imap = null;
$open = static function () use (&$imap, $acct): Imap {
    return $imap ??= new Imap($acct['imap'][0], $acct['imap'][1], $acct['imap'][2], $acct['user'], $acct['password']);
};

try {
    switch ($op) {
        case 'test':
            $result = ['imap' => null, 'smtp' => null];
            try {
                $result['imap'] = ['ok' => true, 'folders' => count($open()->folders())];
            } catch (MailError $e) {
                $result['imap'] = ['ok' => false, 'error' => $e->getMessage()];
            }
            try {
                $smtp = new Smtp($acct['smtp'][0], $acct['smtp'][1], $acct['smtp'][2], $acct['user'], $acct['password']);
                $smtp->quit();
                $result['smtp'] = ['ok' => true];
            } catch (MailError $e) {
                $result['smtp'] = ['ok' => false, 'error' => $e->getMessage()];
            }
            api_json($result);

        case 'folders':
            $folders = $open()->folders();
            foreach ($folders as $i => $f) {
                if ($i >= 60) {
                    break; // counts for the first 60 only; a huge folder tree is still listed
                }
                try {
                    foreach ($imap->cmd('STATUS ' . Imap::q($f['raw']) . ' (UNSEEN MESSAGES)') as $r) {
                        if (preg_match('/UNSEEN (\d+)/i', $r['text'], $m)) {
                            $folders[$i]['unread'] = (int) $m[1];
                        }
                        if (preg_match('/MESSAGES (\d+)/i', $r['text'], $m)) {
                            $folders[$i]['total'] = (int) $m[1];
                        }
                    }
                } catch (MailError) {
                    // A folder that cannot be counted is still listed.
                }
            }
            api_json(['folders' => $folders]);

        case 'list':
            $folder = mail_folder($body);
            [$exists, $validity] = $open()->select($folder, true);
            $words = trim(body_str($body, 'q'));
            if ($words !== '') {
                if (strlen($words) > 200 || preg_match('/[\r\n\0]/', $words)) {
                    api_fail(400, 'Search for up to 200 letters.');
                }
                $all = preg_match('/[^\x20-\x7e]/', $words) ? mail_search_literal($imap, $words) : $imap->uids('TEXT ' . Imap::q($words));
            } else {
                $all = $imap->uids();
            }
            $before = mail_int($body['before'] ?? 0);
            if ($before > 0) {
                $all = array_values(array_filter($all, static fn ($u) => $u < $before));
            }
            $page = array_slice($all, -50);
            api_json(['total' => $words === '' ? $exists : count($all), 'validity' => $validity, 'more' => count($all) > count($page), 'rows' => $imap->summaries($page)]);

        case 'message':
            $folder = mail_folder($body);
            $open()->select($folder);
            $msgUid = mail_int($body['uid'] ?? 0);
            if ($msgUid < 1) {
                api_fail(400, 'Which message?');
            }
            api_json(['raw' => base64_encode($imap->message($msgUid, !empty($body['peek'])))]);

        case 'flag':
            [, $validity] = $open()->select(mail_folder($body));
            mail_same_numbering($body, $validity);
            $flag = body_str($body, 'flag') === 'flagged' ? '\\Flagged' : '\\Seen';
            $imap->flag(mail_uids($body), $flag, !empty($body['on']));
            api_json(['ok' => true]);

        case 'move':
            [, $validity] = $open()->select(mail_folder($body));
            mail_same_numbering($body, $validity);
            $imap->move(mail_uids($body), mail_folder($body, 'to'));
            api_json(['ok' => true]);

        case 'delete':
            $folder = mail_folder($body);
            $trash = body_str($body, 'trash');
            [, $validity] = $open()->select($folder);
            mail_same_numbering($body, $validity);
            if ($trash === '' || $trash === $folder) {
                $imap->destroy(mail_uids($body));
                api_json(['ok' => true, 'forGood' => true]);
            }
            $imap->move(mail_uids($body), $trash);
            api_json(['ok' => true, 'forGood' => false]);

        case 'send':
            mail_send($root, $uid, $acct, $body, $open);

        case 'draft':
            mail_draft($body, $open);

        default:
            api_fail(400, 'Unknown mail request.');
    }
} catch (MailError $e) {
    api_fail(502, $e->getMessage());
}
// (No logout step: every branch above ends the request with exit, which closes the connection.)

/** Search with words outside plain ASCII: the words go as a literal, as IMAP requires. */
function mail_search_literal(Imap $imap, string $words): array
{
    $uids = [];
    foreach ($imap->cmd('UID SEARCH CHARSET UTF-8 UNDELETED TEXT {' . strlen($words) . '}', [$words]) as $r) {
        if (preg_match('/^SEARCH\s*(.*)$/i', $r['text'], $m)) {
            foreach (preg_split('/\s+/', trim($m[1])) as $u) {
                if (ctype_digit($u)) {
                    $uids[] = (int) $u;
                }
            }
        }
    }
    sort($uids);

    return $uids;
}

/**
 * The message the compose window describes, built: [message, every address it goes to, the Bcc lines' addresses for
 * your own Sent copy (mail_sent_copy; none for a draft)]. $draft: kept in Drafts, not
 * sent, so an address not finished yet is kept as typed (control characters taken out) instead of refused, nobody
 * is needed yet, and the Bcc line is written into it (a sent message never names its Bcc).
 * `names` maps an address to the name typed with it ("Dee Example <dee@example.org>"), shown in the To and Cc lines.
 */
function mail_compose(array $body, bool $draft): array
{
    $from = trim(body_str($body, 'from'));
    if (!mail_valid_address($from)) {
        api_fail(400, 'The “from” address is not a valid email address. Check it in the mail account settings.');
    }
    $names = is_array($body['names'] ?? null) ? $body['names'] : [];
    $list = static function (string $key) use ($body, $draft): array {
        $out = [];
        foreach (is_array($body[$key] ?? null) ? $body[$key] : [] as $a) {
            $a = trim(is_string($a) ? $a : '');
            if ($a === '') {
                continue;
            }
            if (!mail_valid_address($a)) {
                if (!$draft) {
                    api_fail(400, "“{$a}” is not a valid email address.");
                }
                $a = mail_cut((string) preg_replace('/[\x00-\x1f\x7f<>,;"]+/', ' ', $a), 254);
            }
            $out[] = $a;
        }

        return array_values(array_unique($out));
    };
    $shown = static function (array $list) use ($names): array {
        return array_map(static function (string $a) use ($names): string {
            $name = is_string($names[$a] ?? null) && mail_valid_address($a) ? mail_cut(trim($names[$a]), 100) : '';

            return mail_address($a, $name);
        }, $list);
    };
    $to = $list('to');
    $cc = $list('cc');
    $bcc = $list('bcc');
    $all = array_values(array_unique([...$to, ...$cc, ...$bcc]));
    if (!$all && !$draft) {
        api_fail(400, 'Add at least one address to send to.');
    }
    if (count($all) > 100) {
        api_fail(400, 'A message can go to at most 100 addresses.');
    }
    $attachments = [];
    foreach (is_array($body['attachments'] ?? null) ? $body['attachments'] : [] as $a) {
        $data = is_array($a) ? body_str($a, 'data') : '';
        if ($data === '' || !preg_match('#^[A-Za-z0-9+/]*={0,2}$#', $data)) {
            api_fail(400, 'An attachment could not be read.');
        }
        $type = body_str($a, 'type');
        $attachments[] = [
            'name' => mail_cut(body_str($a, 'name') ?: 'attachment', 150),
            'type' => preg_match('#^[a-z]+/[a-z0-9.+-]+$#iD', $type) ? $type : 'application/octet-stream',
            'data' => $data,
        ];
    }
    $refs = static fn (string $v) => preg_match('/^(<[^<>\s]{1,250}> ?){1,20}$/D', trim($v)) ? trim($v) : '';
    $message = mail_build([
        'from' => $from,
        'fromName' => mail_cut(body_str($body, 'fromName'), 100),
        'to' => $shown($to),
        'cc' => $shown($cc),
        'bcc' => $draft ? $shown($bcc) : [],
        'subject' => mail_cut(body_str($body, 'subject'), 500),
        'text' => body_str($body, 'text'),
        'inReplyTo' => $refs(body_str($body, 'inReplyTo')),
        'references' => $refs(body_str($body, 'references')),
        'attachments' => $attachments,
    ]);

    return [$message, $all, $draft ? [] : $shown($bcc)];
}

/**
 * The copy kept in your own Sent folder: the message as sent, with its Bcc line put back in, as Thunderbird and Outlook
 * keep it, so you can see later who had a blind copy. Only your own copy names them; the message sent never does.
 */
function mail_sent_copy(string $message, array $bcc): string
{
    $end = strpos($message, "\r\n\r\n");
    $at = strpos($message, "\r\nSubject: ");
    if (!$bcc || $end === false || $at === false || $at > $end) {
        return $message;
    }

    return substr($message, 0, $at) . "\r\nBcc: " . implode(",\r\n ", $bcc) . substr($message, $at);
}

/**
 * A folder renumbered on the mail server since the page listed it (a new UIDVALIDITY: after a move or a repair there)
 * gives every message number the page holds to another message, so a change by number is refused, with nothing
 * changed. `validity` is the numbering the page saw; an older page that does not send it is checked as before.
 */
function mail_same_numbering(array $body, int $validity): void
{
    $known = mail_int($body['validity'] ?? 0);
    if ($known > 0 && $known !== $validity) {
        api_fail(409, 'This folder was renumbered on the mail server since it was shown, so nothing was changed. Open the folder again and try once more.', ['renumbered' => true]);
    }
}

/**
 * Keeps the message being written in Drafts (marked as a draft), in place of the copy saved before it (`replace`, its
 * number in that folder, under the numbering `validity`), and answers with the new copy's number and the numbering.
 * The old copy is deleted only when the folder's numbering is still the one it was numbered under: a renumbered Drafts
 * would give its number to another draft, so then the old copy is kept (a duplicate, not a loss).
 */
function mail_draft(array $body, callable $open): never
{
    $folder = mail_folder($body);
    [$message] = mail_compose($body, true);
    $old = mail_int($body['replace'] ?? 0);
    $imap = $open();
    $given = $imap->append($folder, $message, '\\Seen \\Draft');
    [, $validity] = $imap->select($folder);
    $uids = $imap->uids();
    // The new copy's number: the one the server gave it (APPENDUID), or else the message here carrying its own
    // Message-ID. Never simply the highest number: another mail program may have added to Drafts meanwhile, and that
    // message would be deleted for good at the next save. A copy that cannot be found is answered as 0, and then the
    // old copy is kept (a duplicate, not a loss).
    $new = $given !== null && $given[0] === $validity && in_array($given[1], $uids, true) ? $given[1] : mail_find_own($imap, $message, $uids);
    // An older page sends no numbering: its old copy is replaced as before.
    $known = mail_int($body['validity'] ?? 0);
    $sameNumbering = $known === 0 || $known === $validity;
    if ($old > 0 && $new > 0 && $old !== $new && $sameNumbering && in_array($old, $uids, true)) {
        try {
            $imap->destroy([$old]);
        } catch (MailError) {
            // The new copy is saved; the old one stays, and is only a duplicate.
        }
    }
    api_json(['saved' => true, 'uid' => $new, 'validity' => $validity]);
}

/**
 * The number of $message in the folder open now, found by its own Message-ID (for servers that do not say what number
 * they gave it). The search narrows it down; the header itself is then read back, so a server that answers the search
 * loosely still cannot make another message count as this one. 0 when it cannot be proved.
 */
function mail_find_own(Imap $imap, string $message, array $uids): int
{
    $head = explode("\r\n\r\n", $message, 2)[0];
    if (!preg_match('/^Message-ID:[ \t]*(<[^<>\s]{1,250}>)\s*$/mi', $head, $m)) {
        return 0;
    }
    $id = $m[1];
    try {
        $hits = array_values(array_intersect($imap->uids('HEADER Message-ID ' . Imap::q($id)), $uids));
        $found = 0;
        foreach ($imap->summaries(array_slice($hits, -20)) as $row) {
            if (preg_match('/^Message-ID:[ \t]*(\S+)/mi', (string) $row['head'], $h) && $h[1] === $id) {
                $found = max($found, (int) $row['uid']);
            }
        }

        return $found;
    } catch (MailError) {
        return 0;
    }
}


/**
 * The send ids this person used in the last day, each with the answer its send got (null while it is being sent),
 * for $fn to read and change. Kept in accounts/mail/<person>-sent-ids.json; a damaged file is set aside.
 */
function mail_sent_ids(string $root, string $uid, callable $fn): mixed
{
    if (!preg_match('/^[A-Za-z0-9_-]{1,64}$/D', $uid)) {
        throw new RuntimeException('a person id is not in the expected form');
    }

    return auth_locked($root, static function () use ($root, $uid, $fn): mixed {
        $dir = auth_dir($root) . '/mail';
        if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) {
            throw new RuntimeException('the mail folder cannot be created');
        }
        $path = $dir . '/' . $uid . '-sent-ids.json';
        $all = auth_read_mendable($path, []);
        $all = is_array($all) ? $all : [];
        // Answers noted on their own because this file could not be written just then (see mail_send): taken in here,
        // and their files removed once this file holds them.
        $once = glob($dir . '/' . $uid . '-sent-once-*.json') ?: [];
        foreach ($once as $file) {
            $e = is_file($file) ? json_decode((string) @file_get_contents($file), true) : null;
            if (is_array($e) && is_int($e['t'] ?? null) && is_array($e['r'] ?? null)) {
                $all[substr(basename($file, '.json'), strlen($uid . '-sent-once-'))] = $e;
            }
        }
        $now = time();
        $ids = [];
        foreach (is_array($all) ? $all : [] as $id => $e) {
            $t = is_array($e) && is_int($e['t'] ?? null) ? min($e['t'], $now) : null;
            $done = is_array($e) && is_array($e['r'] ?? null);
            if ($t !== null && $now - $t < ($done ? 86400 : MAIL_SEND_PENDING)) {
                $ids[(string) $id] = ['t' => $t, 'r' => $done ? $e['r'] : null];
            }
        }
        $out = $fn($ids);
        auth_write_json($path, $ids ?: new stdClass());
        foreach ($once as $file) {
            @unlink($file);
        }

        return $out;
    });
}

/** Where one send's answer is noted on its own when the send-ids file cannot be written just then. */
function mail_sent_once_path(string $root, string $uid, string $sendId): string
{
    return auth_dir($root) . '/mail/' . $uid . '-sent-once-' . $sendId . '.json';
}

function mail_send(string $root, string $uid, array $acct, array $body, callable $open): never
{
    $from = trim(body_str($body, 'from'));
    [$message, $all, $bcc] = mail_compose($body, false);
    // The compose window's id for this message: a repeat (its answer was lost on the way back) is answered with what
    // the first one got, and never sent twice.
    // A send id that is not text (an array, say) would turn off the guard against sending twice: refused instead.
    if (array_key_exists('sendId', $body) && !is_string($body['sendId'])) {
        api_fail(400, 'The desktop sent a request the server could not read. Reload the page and try again.');
    }
    $sendId = body_str($body, 'sendId');
    if ($sendId !== '' && !preg_match('/^[A-Za-z0-9-]{8,64}$/D', $sendId)) {
        api_fail(400, 'The desktop sent a request the server could not read. Reload the page and try again.');
    }
    // Notes this send's answer under its id (null with $forget: takes the id back, so a new try may send). The file may
    // be held for a moment by another program (a virus scanner, a sync client), so it is tried for about two seconds.
    // True when noted.
    $mark = static function (?array $result, bool $forget = false) use ($root, $uid, $sendId): bool {
        if ($sendId === '') {
            return true;
        }
        for ($try = 1; ; $try++) {
            try {
                mail_sent_ids($root, $uid, static function (array &$ids) use ($sendId, $result, $forget): mixed {
                    if ($forget) {
                        unset($ids[$sendId]);
                    } else {
                        $ids[$sendId] = ['t' => time(), 'r' => $result];
                    }

                    return null;
                });

                return true;
            } catch (Throwable $e) {
                if ($try >= 6) {
                    error_log('mail.php: the send ids could not be noted: ' . $e->getMessage());

                    return false;
                }
                usleep(400000);
            }
        }
    };
    if ($sendId !== '') {
        try {
            $earlier = mail_sent_ids($root, $uid, static function (array &$ids) use ($sendId): mixed {
                if (isset($ids[$sendId])) {
                    return $ids[$sendId]['r'] ?? 'pending';
                }
                $ids[$sendId] = ['t' => time(), 'r' => null];

                return null;
            });
        } catch (AuthFileUnreadable $busy) {
            error_log('mail.php: ' . $busy->getMessage());
            header('Retry-After: 5');
            api_fail(503, 'The server could not read its files just now, so the message was not sent. Try again in a moment.');
        }
        if (is_array($earlier)) {
            api_json([...$earlier, 'again' => true]);
        }
        if ($earlier === 'pending') {
            api_fail(409, 'This message is still being sent, or may have been sent. Check Sent before sending it again.', ['maybeSent' => true]);
        }
    }
    $wait = rate_take($root, $uid, 'mail-send', 100, 86400);
    if ($wait > 0) {
        $mark(null, true); // when it cannot be taken back, Send again says "may have been sent" for a while
        api_fail(429, 'That is 100 messages sent today, the most each person can send from this desktop. Try again tomorrow.', ['wait' => $wait]);
    }
    $failed = null;
    try {
        $smtp = new Smtp($acct['smtp'][0], $acct['smtp'][1], $acct['smtp'][2], $acct['user'], $acct['password']);
        try {
            $smtp->deliver($from, $all, $message);
        } finally {
            $smtp->quit();
        }
    } catch (MailError $e) {
        $failed = $e;
    }
    if ($failed !== null) {
        // Not sent, or not known: either way a new try may send it (the person is told to check Sent first).
        $mark(null, true);
        api_fail(502, $failed->getMessage(), $failed->getCode() === MAIL_MAYBE_SENT ? ['maybeSent' => true] : []);
    }
    // Sent: from here on the answer says so, whatever the bookkeeping below does.
    $result = ['sent' => true, 'recipients' => count($all), 'copy' => 'skipped'];
    // The send-ids file still held: the answer is noted in a file of its own, which the next check reads.
    $once = static function (array $result) use ($root, $uid, $sendId): bool {
        try {
            json_write_atomic(mail_sent_once_path($root, $uid, $sendId), ['t' => time(), 'r' => $result]);

            return true;
        } catch (Throwable $e) {
            error_log('mail.php: the send could not be noted on its own either: ' . $e->getMessage());

            return false;
        }
    };
    $noted = $mark($result) ? 'ids' : ($once($result) ? 'once' : '');
    // Sent. Now the copy in Sent: a failure here is reported, but the message has gone.
    $sent = body_str($body, 'sentFolder');
    if ($sent !== '' && empty($body['providerSavesSent'])) {
        try {
            $open()->append($sent, mail_sent_copy($message, $bcc));
            $result['copy'] = 'saved';
        } catch (Throwable $e) {
            $result['copy'] = 'failed: ' . ($e instanceof MailError ? $e->getMessage() : 'the server could not finish it.');
        }
        if ($noted === 'ids') {
            $mark($result);
        } elseif ($noted === 'once') {
            $once($result);
        }
    }
    if ($noted === '') {
        // Send again within the next 20 minutes is still refused ("may have been sent"); after that it would go again.
        $result['note'] = 'The desktop could not note that it was sent, so do not send it again: look in Sent instead.';
    }
    api_json($result);
}
