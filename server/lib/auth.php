<?php
// Accounts for the desktop: people, passwords, two-step codes (TOTP, RFC 6238), recovery codes, the 4-digit screen PIN,
// sessions, the lock, sign-in history, and the brakes on guessing. Everything lives in <data>/accounts/, OUTSIDE the
// web root, next to each person's own file store in <data>/users/<id>/.
//
// What is stored: password and PIN as slow hashes (Argon2id, else bcrypt), the PIN with a server-side pepper as well;
// recovery codes as SHA-256 of pepper + code; session cookies only as SHA-256 of the token (a copied accounts folder
// holds no live cookie). The two-step secret is stored as it is: the server has to compute the same codes.
declare(strict_types=1);

require_once __DIR__ . '/jsonfile.php';

const AUTH_NAME_RE = '/^[a-z0-9][a-z0-9._-]{1,31}$/';
const AUTH_PIN_RE = '/^[0-9]{4}$/D';
const AUTH_TOTP_STEP = 30;
const AUTH_TOTP_DIGITS = 6;
const AUTH_RECOVERY_COUNT = 10;
const AUTH_UNLOCK_TRIES = 5;
const AUTH_CODE_TRIES = 5;
const AUTH_HISTORY_KEEP = 50;

/** Passwords people pick first. Refused, with a way out (the generator); nothing else about a password is refused. */
const AUTH_COMMON = [
    'password', 'password1', 'password123', '12345678', '123456789', '1234567890', 'qwertyuiop', 'qwerty123', '11111111',
    'iloveyou', 'sunshine', 'princess', 'football', 'baseball', 'welcome1', 'letmein1', 'abc12345', 'admin123', 'passw0rd',
    'trustno1', 'superman', 'whatever', 'starwars', 'computer', 'michelle', 'jennifer', 'dragon12', 'monkey12', 'tomlinos123',
];

/** An accounts file that is there but could not be read for a moment. Never a sign that it is empty: answer "try again". */
final class AuthFileUnreadable extends JsonFileUnreadable
{
}

// ---- Storage ----------------------------------------------------------------------------------------------------------

function auth_dir(string $dataDir): string
{
    $dir = $dataDir . '/accounts';
    foreach ([$dir, $dir . '/sessions', $dir . '/history'] as $d) {
        if (!is_dir($d) && !@mkdir($d, 0700, true) && !is_dir($d)) {
            throw new RuntimeException('the accounts folder cannot be created');
        }
    }

    return $dir;
}

/**
 * Runs $fn holding the accounts lock, so two sign-ins never write the people file over each other. Safe to nest: a
 * call made while this request already holds the lock just runs (a second flock on a new handle would wait forever).
 */
function auth_locked(string $dataDir, callable $fn): mixed
{
    static $held = 0;
    if ($held > 0) {
        return $fn();
    }
    $lock = fopen(auth_dir($dataDir) . '/.lock', 'c');
    if ($lock === false || !flock($lock, LOCK_EX)) {
        throw new RuntimeException('the accounts lock cannot be taken');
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

function auth_read_json(string $path, mixed $default): mixed
{
    // Only a file that is not there is "nothing yet". One that is there but cannot be read just now (held open by
    // another program, wrong owner after a restore, out of file handles) must never read as empty: the caller would
    // then sign people out, report links removed, or write the file back holding only its own entry.
    try {
        return json_read_strict($path, $default);
    } catch (JsonFileUnreadable) {
        throw new AuthFileUnreadable('an accounts file cannot be read just now (' . basename($path) . ')');
    } catch (JsonFileDamaged) {
        throw new RuntimeException('an accounts file is damaged (' . basename($path) . ')');
    }
}

/**
 * For a file the server can do without (the sign-in brakes, the picture check, sign-in history, the sign-in screen's
 * look): a damaged one is set aside as <name>.damaged-<time>.json and read as $default, so one cut-short file cannot
 * stop everyone signing in. One that cannot be read just now still throws, as in auth_read_json.
 */
function auth_read_mendable(string $path, mixed $default): mixed
{
    try {
        return json_read_mendable($path, $default);
    } catch (JsonFileUnreadable) {
        throw new AuthFileUnreadable('an accounts file cannot be read just now (' . basename($path) . ')');
    }
}

function auth_write_json(string $path, mixed $value): void
{
    // A browser's name (User-Agent) is stored as sent: bytes that are not UTF-8 become U+FFFD instead of failing the write.
    json_write_atomic($path, $value);
}

/** The people file, and the copy of it kept on every good write, beside it in the accounts folder. */
const AUTH_USERS_FILE = 'users.json';
const AUTH_USERS_COPY = 'users.last-good.json';

/** A people file that is damaged and has no good copy to be put back from: refused, never read as "nobody yet". */
final class AuthUsersDamaged extends RuntimeException
{
}

/**
 * A people file that can be used: a map of at least one account, each with its id (the key), name and password hash.
 * An empty one is damage, never "no accounts yet": the first-owner set-up would open again over everyone's accounts.
 * Nothing that fails this is ever written either, so the server cannot write a file it would then refuse.
 */
function auth_users_valid(mixed $users): bool
{
    if (!is_array($users) || $users === []) {
        return false;
    }
    foreach ($users as $id => $u) {
        if (!is_array($u) || !is_string($u['id'] ?? null) || $u['id'] !== (string) $id || !is_string($u['name'] ?? null) || !is_string($u['hash'] ?? null)) {
            return false;
        }
    }

    return true;
}

/** The people in $path: null when it is not there, false when it is damaged. Throws AuthFileUnreadable when held. */
function auth_users_read(string $path): array|false|null
{
    try {
        $users = json_read_strict($path, null);
    } catch (JsonFileUnreadable) {
        throw new AuthFileUnreadable('an accounts file cannot be read just now (' . basename($path) . ')');
    } catch (JsonFileDamaged) {
        return false;
    }

    return $users === null ? null : (auth_users_valid($users) ? $users : false);
}

/**
 * @return array<string, array> people by id; [] only when there is no people file and no copy of one (nobody set up yet).
 * A people file that is damaged, emptied or gone while its last good copy is there is put back from that copy (the
 * damaged one kept aside as users.damaged-<time>.json for a look), so one cut-short file neither locks everyone out
 * nor reopens the first-owner set-up. With no good copy it is refused (AuthUsersDamaged) and left as it is.
 */
function auth_users(string $dataDir): array
{
    $dir = auth_dir($dataDir);
    $users = auth_users_read("$dir/" . AUTH_USERS_FILE);
    clearstatcache(true, "$dir/" . AUTH_USERS_COPY);
    $hasCopy = file_exists("$dir/" . AUTH_USERS_COPY);
    if (is_array($users)) {
        if (!$hasCopy) {
            // A people file from before copies were kept: its first copy is made now, under the lock, from what is
            // there then (a write meanwhile has already made its own).
            auth_locked($dataDir, static function () use ($dir): void {
                $now = auth_users_read("$dir/" . AUTH_USERS_FILE);
                clearstatcache(true, "$dir/" . AUTH_USERS_COPY);
                if (is_array($now) && !file_exists("$dir/" . AUTH_USERS_COPY)) {
                    auth_users_keep_copy($dir, $now);
                }
            });
        }

        return $users;
    }
    if ($users === null && !$hasCopy) {
        return [];
    }

    return auth_locked($dataDir, static fn (): array => auth_users_mend($dir));
}

/** Called holding the lock, for a people file that is damaged, or gone while a copy is there. */
function auth_users_mend(string $dir): array
{
    $path = "$dir/" . AUTH_USERS_FILE;
    $users = auth_users_read($path);
    if (is_array($users)) {
        return $users; // mended meanwhile by another request
    }
    $copy = auth_users_read("$dir/" . AUTH_USERS_COPY);
    if (!is_array($copy)) {
        error_log('TOMLIN OS: the people file ' . AUTH_USERS_FILE . ' is ' . ($users === null ? 'missing' : 'damaged') . ', and its copy ' . AUTH_USERS_COPY . ' is ' . ($copy === null ? 'missing' : 'damaged too'));
        throw new AuthUsersDamaged('the people file is damaged');
    }
    if ($users === false && json_set_aside($path) === null) {
        // Not moved (held by another program): answered "try again", and it is looked at again next time.
        throw new AuthFileUnreadable('a damaged accounts file cannot be set aside just now (' . AUTH_USERS_FILE . ')');
    }
    auth_write_json($path, $copy);
    error_log('TOMLIN OS: the people file ' . AUTH_USERS_FILE . ' was ' . ($users === null ? 'missing' : 'damaged') . ' and was put back from its last good copy');

    return $copy;
}

/**
 * The copy kept beside the people file. One that could not be written is removed: a copy older than the people file
 * must never be put back (it could hold an old password, or an account since switched off).
 */
function auth_users_keep_copy(string $dir, array $users): void
{
    $copy = "$dir/" . AUTH_USERS_COPY;
    try {
        auth_write_json($copy, $users);
    } catch (RuntimeException $e) {
        $gone = @unlink($copy) || !file_exists($copy);
        error_log('TOMLIN OS: the copy ' . AUTH_USERS_COPY . ' could not be written (' . $e->getMessage() . '); ' . ($gone ? 'the older copy was removed' : 'the older copy could not be removed either: delete it by hand'));
    }
}

function auth_save_users(string $dataDir, array $users): void
{
    if (!auth_users_valid($users)) {
        throw new RuntimeException('the people file was not written: what would have been written is not a list of accounts');
    }
    $dir = auth_dir($dataDir);
    auth_write_json("$dir/" . AUTH_USERS_FILE, $users);
    auth_users_keep_copy($dir, $users);
}

function auth_find_user(array $users, string $name): ?array
{
    foreach ($users as $user) {
        if ($user['name'] === strtolower(trim($name))) {
            return $user;
        }
    }

    return null;
}

/** 32 random bytes made once and kept beside the accounts. Never rotated: every PIN and recovery code depends on it. */
function auth_pepper(string $dataDir): string
{
    $path = auth_dir($dataDir) . '/pepper';
    // The file as kept, or null when there is none yet. One that is there but cannot be read, or is not 64 hex digits
    // (a line ending added by an editor is allowed), is an error: making a new one would make every PIN, recovery code
    // and recovery key stop working for good.
    $read = static function () use ($path): ?string {
        clearstatcache(true, $path);
        if (!file_exists($path)) {
            return null;
        }
        $raw = @file_get_contents($path);
        if ($raw === false) {
            throw new RuntimeException('the accounts pepper (data/accounts/pepper) cannot be read: check its permissions. It must never be replaced: every PIN and recovery code depends on it');
        }
        $hex = trim($raw);
        if (!preg_match('/^[0-9a-fA-F]{64}$/D', $hex)) {
            throw new RuntimeException('the accounts pepper (data/accounts/pepper) is damaged: put back the copy from a backup. It must never be replaced: every PIN and recovery code depends on it');
        }

        return (string) hex2bin($hex);
    };
    $pepper = $read();
    if ($pepper !== null) {
        return $pepper;
    }

    return auth_locked($dataDir, static function () use ($path, $read): string {
        $again = $read();
        if ($again !== null) {
            return $again;
        }
        // Made only where there is none ('x' never opens a file that exists), whole or not at all.
        $fresh = random_bytes(32);
        $fh = @fopen($path, 'x');
        if ($fh === false) {
            throw new RuntimeException('the accounts pepper cannot be written');
        }
        $ok = fwrite($fh, bin2hex($fresh)) === 64 && fflush($fh);
        if ($ok) {
            file_sync($fh);
        }
        fclose($fh);
        if (!$ok) {
            @unlink($path);
            throw new RuntimeException('the accounts pepper cannot be written');
        }

        return $fresh;
    });
}

// ---- Passwords and PINs -----------------------------------------------------------------------------------------------

// 19 MiB and 2 passes (OWASP's Argon2id setting), not PHP's 64 MiB: twenty sign-ins at once must not exhaust a shared
// host's memory. Older hashes carry their own settings and still verify.
const AUTH_ARGON2 = ['memory_cost' => 19456, 'time_cost' => 2, 'threads' => 1];

function auth_hash_password(string $password): string
{
    return defined('PASSWORD_ARGON2ID') ? password_hash($password, PASSWORD_ARGON2ID, AUTH_ARGON2) : password_hash($password, PASSWORD_DEFAULT);
}

/**
 * Whether a right password's hash should be made again at sign-in (an older kind or setting). Asked with the same
 * settings it is made with: asked with PHP's own, every sign-in wrote the people file again for nothing.
 */
function auth_password_needs_rehash(string $hash): bool
{
    return defined('PASSWORD_ARGON2ID') ? password_needs_rehash($hash, PASSWORD_ARGON2ID, AUTH_ARGON2) : password_needs_rehash($hash, PASSWORD_DEFAULT);
}

/** The only things a password is refused for. Returns the reason, or null. */
function auth_password_problem(string $password, string $name): ?string
{
    if (strlen($password) > 1024) {
        return 'That password is over 1,024 characters. Use a shorter one.';
    }
    if (auth_chars($password) < 8) {
        return 'Use at least 8 characters. A few ordinary words together are easy to remember and hard to guess; Suggest one makes a strong one for you.';
    }
    $plain = strtolower($password);
    if (in_array($plain, AUTH_COMMON, true)) {
        return 'That password is on every guessing list. Add a few words of your own, or press Suggest one.';
    }
    // The name itself, or the name with digits added or changed at its end ("sam1" for "sam", "sam1" for "sam1").
    $base = rtrim(strtolower($name), '0123456789');
    if ($name !== '' && ($plain === strtolower($name) || ($base !== '' && rtrim($plain, '0123456789') === $base))) {
        return 'That password is your user name. Choose something else, or press Suggest one.';
    }

    return null;
}

/** Characters (not bytes) in UTF-8 text, without needing the mbstring extension (not every host turns it on). */
function auth_chars(string $text): int
{
    return (int) preg_match_all('/./su', $text);
}

/** The first $n characters of UTF-8 text; invalid UTF-8 comes back empty. */
function auth_cut(string $text, int $n): string
{
    $chars = preg_split('//u', $text, -1, PREG_SPLIT_NO_EMPTY);

    return $chars === false ? '' : implode('', array_slice($chars, 0, $n));
}

function auth_name_problem(string $name): ?string
{
    if (!preg_match(AUTH_NAME_RE, $name)) {
        return 'A user name is 2 to 32 letters, numbers, dots, dashes or underscores, starting with a letter or number.';
    }

    return null;
}

function auth_hash_pin(string $dataDir, string $pin): string
{
    return password_hash(hash_hmac('sha256', $pin, auth_pepper($dataDir)), PASSWORD_DEFAULT);
}

function auth_check_pin(string $dataDir, string $pin, string $hash): bool
{
    return password_verify(hash_hmac('sha256', $pin, auth_pepper($dataDir)), $hash);
}

// ---- Two-step codes (TOTP, RFC 6238 with HMAC-SHA1) ---------------------------------------------------------------------

const AUTH_B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function auth_base32_encode(string $bytes): string
{
    $bits = '';
    foreach (str_split($bytes) as $c) {
        $bits .= str_pad(decbin(ord($c)), 8, '0', STR_PAD_LEFT);
    }
    $out = '';
    foreach (str_split($bits, 5) as $chunk) {
        $out .= AUTH_B32[bindec(str_pad($chunk, 5, '0'))];
    }

    return $out;
}

function auth_base32_decode(string $text): string
{
    $text = strtoupper(preg_replace('/[\s=-]/', '', $text) ?? '');
    $bits = '';
    foreach (str_split($text) as $c) {
        $v = strpos(AUTH_B32, $c);
        if ($v === false) {
            throw new InvalidArgumentException('not base32');
        }
        $bits .= str_pad(decbin($v), 5, '0', STR_PAD_LEFT);
    }
    $out = '';
    foreach (str_split($bits, 8) as $byte) {
        if (strlen($byte) === 8) {
            $out .= chr(bindec($byte));
        }
    }

    return $out;
}

/** The code for one 30-second step. $key is the raw secret. */
function auth_totp(string $key, int $step, int $digits = AUTH_TOTP_DIGITS): string
{
    $mac = hash_hmac('sha1', pack('J', $step), $key, true);
    $at = ord($mac[19]) & 0x0f;
    $bin = ((ord($mac[$at]) & 0x7f) << 24) | (ord($mac[$at + 1]) << 16) | (ord($mac[$at + 2]) << 8) | ord($mac[$at + 3]);

    return str_pad((string) ($bin % (10 ** $digits)), $digits, '0', STR_PAD_LEFT);
}

/**
 * Checks a code against the step before, now and after (a phone clock a little out). Returns the step it matched, or
 * null. A step at or before $lastStep is refused, so a code seen over someone's shoulder cannot be used twice.
 */
function auth_totp_check(string $secret, string $code, int $lastStep, ?int $now = null): ?int
{
    $code = preg_replace('/\s+/', '', $code) ?? '';
    if (!preg_match('/^[0-9]{6}$/', $code)) {
        return null;
    }
    $key = auth_base32_decode($secret);
    $step = intdiv($now ?? time(), AUTH_TOTP_STEP);
    $lastStep = auth_totp_last($lastStep, $now);
    foreach ([$step - 1, $step, $step + 1] as $s) {
        if ($s > $lastStep && hash_equals(auth_totp($key, $s), $code)) {
            return $s;
        }
    }

    return null;
}

/**
 * The last step used, as far as it can be believed. One more than five minutes ahead of this clock was not used at
 * this clock's time (a clock that once ran fast, or an imported users.json): believed, it would refuse every right code
 * until that day. No code of the steps around now was used then, so none can be used twice by passing it over.
 */
function auth_totp_last(int $lastStep, ?int $now = null): int
{
    return $lastStep > intdiv(($now ?? time()) + AUTH_CLOCK_AHEAD, AUTH_TOTP_STEP) ? 0 : $lastStep;
}

function auth_totp_uri(string $secret, string $name, string $issuer): string
{
    return 'otpauth://totp/' . rawurlencode($issuer) . ':' . rawurlencode($name) . '?secret=' . $secret . '&issuer=' . rawurlencode($issuer) . '&algorithm=SHA1&digits=6&period=30';
}

/**
 * A new person's id: 16 hex digits, never all of them numbers (about 1 in 2,000 would be). An id of digits only turns
 * into a number when PHP reads users.json, and then no longer equals itself as text.
 */
function auth_new_user_id(): string
{
    do {
        $id = bin2hex(random_bytes(8));
    } while (ctype_digit($id));

    return $id;
}

/** A recovery code as typed ("K7M2 9XQ4 BD", "k7m29xq4bd") in the form it was made and stored in ("k7m2-9xq4-bd"). */
function auth_recovery_form(string $typed): string
{
    $bare = strtolower((string) preg_replace('/[^A-Za-z0-9]/', '', $typed));

    return strlen($bare) === 10 ? substr($bare, 0, 4) . '-' . substr($bare, 4, 4) . '-' . substr($bare, 8, 2) : strtolower(trim($typed));
}

/** Ten one-time codes like "k7m2-9xq4-bd". Returns [shown once, stored]. */
function auth_recovery_codes(string $dataDir): array
{
    $alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
    $plain = [];
    $stored = [];
    for ($i = 0; $i < AUTH_RECOVERY_COUNT; $i++) {
        $c = '';
        for ($j = 0; $j < 10; $j++) {
            $c .= $alphabet[random_int(0, strlen($alphabet) - 1)];
        }
        $code = substr($c, 0, 4) . '-' . substr($c, 4, 4) . '-' . substr($c, 8, 2);
        $plain[] = $code;
        $stored[] = hash_hmac('sha256', $code, auth_pepper($dataDir));
    }

    return [$plain, $stored];
}

// ---- Sessions ---------------------------------------------------------------------------------------------------------

function auth_session_path(string $dataDir, string $token): string
{
    return auth_dir($dataDir) . '/sessions/' . hash('sha256', $token) . '.json';
}

/** Makes a session and returns the cookie token. $stage is 'full' or '2fa' (password right, code still to come). */
function auth_session_create(string $dataDir, string $userId, string $stage): string
{
    $token = bin2hex(random_bytes(32));
    $now = time();
    auth_write_json(auth_session_path($dataDir, $token), [
        'user' => $userId, 'stage' => $stage, 'created' => $now, 'seen' => $now, 'locked' => false, 'fails' => 0,
        'ip' => (string) ($_SERVER['REMOTE_ADDR'] ?? ''), 'agent' => substr((string) ($_SERVER['HTTP_USER_AGENT'] ?? ''), 0, 200),
    ]);

    return $token;
}

/** The session for a token, or null when there is none or it has run out (and then its file is removed). */
function auth_session_load(string $dataDir, string $token): ?array
{
    if (!preg_match('/^[0-9a-f]{64}$/', $token)) {
        return null;
    }
    $path = auth_session_path($dataDir, $token);
    try {
        $session = auth_read_json($path, null);
    } catch (AuthFileUnreadable $busy) {
        throw $busy; // held for a moment, not damaged: keep the session
    } catch (RuntimeException) {
        // Empty or cut short. A file another request holds for a moment can read like that, so it is deleted only
        // once it is too old to be a live session. Read again: only a file that is still damaged (not empty, not
        // JSON) is not signed in, and then for this request only. Anything else asks for a retry.
        if (auth_session_file_stale($path)) {
            @unlink($path);

            return null;
        }
        $again = @file_get_contents($path);
        if (is_string($again) && trim($again) !== '' && !is_array(json_decode($again, true))) {
            return null;
        }
        // Still empty a minute after it was last written: not a write on its way (files are written whole, then moved
        // into place), so not signed in for this request rather than "try again" until the file is old enough to clear.
        clearstatcache(true, $path);
        $written = @filemtime($path);
        if (is_string($again) && trim($again) === '' && $written !== false && time() - $written > 60) {
            return null;
        }
        throw new AuthFileUnreadable('an accounts file cannot be read just now (' . basename($path) . ')');
    }
    if (!is_array($session)) {
        return null;
    }
    $config = api_config();
    if (auth_session_expired($session)) {
        @unlink($path);

        return null;
    }

    return $session;
}

/** Past its idle limit (12 hours signed in; 10 minutes half-way through signing in) or its whole life (30 days). */
function auth_session_expired(array $session): bool
{
    $config = api_config();
    $idle = (int) ($config['session_idle_hours'] ?? 12) * 3600;
    $life = (int) ($config['session_days'] ?? 30) * 86400;
    $limit = ($session['stage'] ?? '') === 'full' ? $idle : 600;
    // Made or last seen while the clock ran fast: its idle and whole-life limits would not start until the clock caught
    // up, so it is over now. A few minutes ahead (two servers whose clocks differ a little) is still taken.
    if ((int) ($session['seen'] ?? 0) - time() > AUTH_CLOCK_AHEAD || (int) ($session['created'] ?? 0) - time() > AUTH_CLOCK_AHEAD) {
        return true;
    }

    return time() - (int) ($session['seen'] ?? 0) > $limit || time() - (int) ($session['created'] ?? 0) > $life;
}

/** How far ahead of now a time written by this server may be and still be taken (a clock set back a little). */
const AUTH_CLOCK_AHEAD = 300;

/** An "until" time that is live now: not passed, and no further ahead than its whole lifetime (made while the clock ran fast). */
function auth_until_live(mixed $until, int $lifetime): bool
{
    $until = is_int($until) ? $until : 0;

    return $until > time() && $until - time() <= $lifetime + AUTH_CLOCK_AHEAD;
}

/**
 * True when a session file not written for longer than the idle limit: whatever it held has run out, since every
 * session is written again when it is used and dies once unused for that long. Never true for a file that is not there.
 */
function auth_session_file_stale(string $file): bool
{
    $idle = max(600, (int) (api_config()['session_idle_hours'] ?? 12) * 3600);
    clearstatcache(true, $file);
    $written = @filemtime($file);

    return $written !== false && time() - $written > $idle;
}

function auth_session_save(string $dataDir, string $token, array $session): void
{
    auth_write_json(auth_session_path($dataDir, $token), $session);
}

/**
 * Changes one session under the lock, from a fresh read, so two requests never write back each other's old copy (a
 * "last seen" refresh landing with a lock must not undo the lock). $fn returns the new session, or null to end it.
 * Returns what was saved, or null when the session is gone or was ended.
 */
function auth_session_update(string $dataDir, string $token, callable $fn): ?array
{
    return auth_locked($dataDir, static function () use ($dataDir, $token, $fn): ?array {
        $session = auth_session_load($dataDir, $token);
        if ($session === null) {
            return null;
        }
        $next = $fn($session);
        if ($next === null) {
            auth_session_end($dataDir, $token);

            return null;
        }
        auth_session_save($dataDir, $token, $next);

        return $next;
    });
}

/**
 * Uses up one guess (PIN, password or code) from this session BEFORE the guess is checked, under the lock. Guesses
 * sent in parallel therefore each take one, and no burst of requests can get more than the limit between them.
 * Returns the number of guesses used including this one, or null when the session is gone.
 */
function auth_session_take_try(string $dataDir, string $token): ?int
{
    $s = auth_session_update($dataDir, $token, static fn (array $s): array => ['fails' => (int) ($s['fails'] ?? 0) + 1] + $s);

    return $s === null ? null : (int) $s['fails'];
}

/** Marks a two-step step as used, under the lock; false if it (or a later one) was used already (a replay). */
function auth_totp_use(string $dataDir, string $userId, int $step): bool
{
    return auth_locked($dataDir, static function () use ($dataDir, $userId, $step): bool {
        $users = auth_users($dataDir);
        if (!isset($users[$userId]) || $step <= auth_totp_last((int) ($users[$userId]['totp']['last'] ?? 0))) {
            return false;
        }
        $users[$userId]['totp']['last'] = $step;
        auth_save_users($dataDir, $users);

        return true;
    });
}

/** Requests from this computer itself (the owner at the server, or the dev server) need no set-up code. */
function auth_is_local(): bool
{
    return api_is_local();
}

/**
 * The one-time code a fresh install asks for before anyone can become its owner, so a stranger who finds the new site
 * first cannot. Made on first need and kept in the data folder, where only the person with the hosting account can
 * read it (cPanel File Manager: tomlinos/data/accounts/SETUP-CODE.txt). Deleted once the owner is set up.
 */
function auth_setup_code(string $dataDir): string
{
    $path = auth_dir($dataDir) . '/SETUP-CODE.txt';

    return auth_locked($dataDir, static function () use ($path): string {
        $code = trim((string) @file_get_contents($path));
        if (!preg_match('/^[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}$/', $code)) {
            $raw = strtolower(auth_base32_encode(random_bytes(8)));
            $code = substr($raw, 0, 4) . '-' . substr($raw, 4, 4) . '-' . substr($raw, 8, 4);
            if (@file_put_contents($path, $code . "\n", LOCK_EX) === false) {
                throw new RuntimeException('the set-up code file could not be written');
            }
            @chmod($path, 0600);
        }

        return $code;
    });
}

function auth_session_end(string $dataDir, string $token): void
{
    @unlink(auth_session_path($dataDir, $token));
}

/**
 * Every live session of one person: [file id => session]. The id is the first 12 characters of the file name.
 * Expired session files met on the way are deleted, so the folder cannot grow for ever. A file that is there but cannot
 * be read just now, or reads empty or cut short (another request holds it for a moment), is left alone until it is too
 * old to be live (auth_session_file_stale), since it may be anyone's live
 * session and its name does not say whose; $unreadable counts them, so signing out everywhere can say it may have
 * missed one.
 */
function auth_sessions_of(string $dataDir, string $userId, ?int &$unreadable = null): array
{
    $out = [];
    $unreadable = 0;
    foreach (glob(auth_dir($dataDir) . '/sessions/*.json') ?: [] as $file) {
        $raw = @file_get_contents($file);
        if ($raw === false) {
            $unreadable++;
            continue;
        }
        $s = json_decode($raw, true);
        if (!is_array($s)) {
            // Empty or cut short: may be a live session another request holds for a moment, so the same as unreadable
            // unless too old to be live.
            if (auth_session_file_stale($file)) {
                @unlink($file);
            } else {
                $unreadable++;
            }
            continue;
        }
        if (auth_session_expired($s)) {
            @unlink($file);
            continue;
        }
        if (($s['user'] ?? '') === $userId) {
            $out[basename($file, '.json')] = $s;
        }
    }

    return $out;
}

/**
 * Signs a person out everywhere except the session whose file id is $keep. Returns how many ended; $failed is how many
 * could not be ended (a file that would not delete) or checked (a file that could not be read), and is written to the
 * error log too.
 * Under the accounts lock, the same one auth_session_update holds: a session in the middle of refreshing its "last
 * seen" time (read, then write back) would otherwise write its file back after it was deleted here, and a stolen
 * sign-in would outlive the password change or "sign out everywhere" meant to end it.
 */
function auth_sessions_end_all(string $dataDir, string $userId, ?string $keep = null, ?int &$failed = null): int
{
    [$n, $failed] = auth_locked($dataDir, static function () use ($dataDir, $userId, $keep): array {
        $n = 0;
        $failed = 0;
        $unreadable = 0;
        foreach (array_keys(auth_sessions_of($dataDir, $userId, $unreadable)) as $id) {
            if ($id === $keep) {
                continue;
            }
            $file = auth_dir($dataDir) . '/sessions/' . $id . '.json';
            if (@unlink($file)) {
                $n++;
            } elseif (file_exists($file)) {
                $failed++;
            }
        }

        return [$n, $failed + $unreadable];
    });
    if ($failed > 0) {
        error_log("auth: $failed sign-in(s) of user $userId could not be ended or checked");
    }

    return $n;
}

// ---- Brakes on guessing -------------------------------------------------------------------------------------------------

/**
 * How long this address must wait before another sign-in try for this name, in seconds (0 = go ahead).
 * After 5 wrong passwords for one name FROM ONE ADDRESS: 1 minute, then doubling to 1 hour. After 20 wrong from one
 * address in 15 minutes (any names): 15 minutes. A right password clears that name's counts.
 * The name's count is kept per address: counted for the name alone, anyone who knew a user name could keep its owner
 * out from everywhere by typing wrong passwords (account lock vs address lock).
 */
/** The brake's key for one name tried from one address. */
function auth_throttle_key(string $name, string $ip): string
{
    return strtolower($name) . '|' . $ip;
}

/**
 * An IPv6 visitor usually has a whole /64 to pick addresses from, so the brake counts the /64, not each address.
 * An IPv4 visitor seen through an IPv6 socket arrives as "::ffff:1.2.3.4": that is the IPv4 address 1.2.3.4, counted
 * as such (counted as the /64 "::/64", every IPv4 visitor would share one bucket, and five wrong tries by anyone would
 * hold the real person out).
 */
function auth_throttle_ip(string $ip): string
{
    $bin = @inet_pton($ip);
    if ($bin === false || strlen($bin) !== 16) {
        return $ip;
    }
    if (substr($bin, 0, 12) === str_repeat("\0", 10) . "\xff\xff") {
        return (string) inet_ntop(substr($bin, 12));
    }

    return inet_ntop(substr($bin, 0, 8) . str_repeat("\0", 8)) . '/64';
}

/**
 * The sign-in brakes file, in the shape the brakes need: each address a list of times, each name a count, a last try
 * and maybe a hold's end. Any entry of another shape (a hand edit, an old version, a sync tool) is left out rather than
 * read: one bad line must never stop every sign-in for everyone. A damaged file is set aside (auth_read_mendable).
 * A time dated ahead (booked while the server's clock ran fast) counts as now, and a hold never ends later than the
 * longest hold its count has reached, counted from the last try: such a hold lasts the hold, not until the clock
 * catches up. $ahead says whether anything was dated ahead (auth_throttle_wait then writes the file back corrected).
 */
function auth_read_throttle(string $path, ?bool &$ahead = null): array
{
    $t = auth_read_mendable($path, []);
    $now = time();
    $ahead = false;
    $clean = ['ip' => [], 'name' => []];
    foreach (is_array($t['ip'] ?? null) ? $t['ip'] : [] as $ip => $times) {
        if (!is_array($times)) {
            continue;
        }
        $times = array_values(array_filter($times, static fn ($at) => is_int($at)));
        foreach ($times as $i => $at) {
            if ($at > $now) {
                $times[$i] = $now;
                $ahead = true;
            }
        }
        if ($times) {
            $clean['ip'][(string) $ip] = $times;
        }
    }
    foreach (is_array($t['name'] ?? null) ? $t['name'] : [] as $key => $n) {
        if (!is_array($n) || !is_int($n['count'] ?? null) || !is_int($n['last'] ?? null)) {
            continue;
        }
        $entry = ['count' => $n['count'], 'last' => min($n['last'], $now)];
        if (is_int($n['until'] ?? null)) {
            $entry['until'] = min($n['until'], $entry['last'] + auth_brake_longest($n['count']));
        }
        if ($entry['last'] !== $n['last'] || ($entry['until'] ?? null) !== ($n['until'] ?? null)) {
            $ahead = true;
        }
        $clean['name'][(string) $key] = $entry;
    }

    return $clean;
}

function auth_throttle_wait(string $dataDir, string $ip, string $name): int
{
    if (auth_trusted_ip($ip)) {
        return 0;
    }
    $ip = auth_throttle_ip($ip);
    $path = auth_dir($dataDir) . '/throttle.json';
    $t = auth_read_throttle($path, $ahead);
    if ($ahead) {
        // Written back corrected, so a hold dated ahead runs out from now instead of starting again at every look.
        $t = auth_locked($dataDir, static function () use ($path): array {
            $t = auth_read_throttle($path, $ahead);
            if ($ahead) {
                auth_write_json($path, $t);
            }

            return $t;
        });
    }
    $now = time();
    $wait = 0;
    $ipFails = array_filter($t['ip'][$ip] ?? [], static fn ($at) => $now - $at < 900);
    if (count($ipFails) >= 20) {
        $wait = max($wait, 900 - ($now - min($ipFails)));
    }
    $n = $t['name'][auth_throttle_key($name, $ip)] ?? null;
    if ($n) {
        $wait = max($wait, auth_brake_hold((int) $n['count']) - ($now - (int) $n['last']), (int) ($n['until'] ?? 0) - $now);
    }

    return max(0, $wait);
}

/**
 * The sign-in brake, checked and charged in one step under the lock, so a burst of parallel tries cannot all pass
 * the check before any is counted. Returns the wait in seconds (nothing charged), or 0 after charging this try; a
 * right password then calls auth_throttle_clear for the name. With $address false (a prompt while signed in, D1) the
 * try is charged to the name only, not to the address's count that brings the picture check to everyone there.
 */
function auth_throttle_take(string $dataDir, string $ip, string $name, mixed &$before = null, bool $address = true): int
{
    return auth_locked($dataDir, static function () use ($dataDir, $ip, $name, &$before, $address): int {
        $wait = auth_throttle_wait($dataDir, $ip, $name);
        if ($wait === 0) {
            // The name's count as it was, for a right password to put back (auth_throttle_refund).
            $t = auth_read_throttle(auth_dir($dataDir) . '/throttle.json');
            $before = ['key' => auth_throttle_key($name, auth_throttle_ip($ip)), 'entry' => $t['name'][auth_throttle_key($name, auth_throttle_ip($ip))] ?? null];
            auth_throttle_fail($dataDir, $ip, $name, $address);
        }

        return $wait;
    });
}

/** Counts one wrong try for the name from this address, and (unless $address is false) for the address too. */
function auth_throttle_fail(string $dataDir, string $ip, string $name, bool $address = true): void
{
    // Only real-looking names get a bucket: anything typed could otherwise grow the file without end.
    if (auth_name_problem($name) !== null) {
        $name = '';
    }
    if (auth_trusted_ip($ip)) {
        return;
    }
    $ip = auth_throttle_ip($ip);
    auth_locked($dataDir, static function () use ($dataDir, $ip, $name, $address): void {
        $path = auth_dir($dataDir) . '/throttle.json';
        $t = auth_read_throttle($path);
        $now = time();
        if ($address) {
            $t['ip'][$ip] = array_values(array_filter([...($t['ip'][$ip] ?? []), $now], static fn ($at) => $now - $at < 900));
        }
        $key = $name === '' ? '' : auth_throttle_key($name, $ip);
        $prev = $t['name'][$key] ?? ['count' => 0, 'last' => 0];
        // A name left alone for a week starts again (the longest hold is 64 hours, so a hold never outlives its count).
        $count = ($now - $prev['last'] > AUTH_BRAKE_FORGET ? 0 : $prev['count']) + 1;
        $entry = ['count' => $count, 'last' => $now];
        // The hold is kept as a moment it ends, so a later wrong try (a two-step code, say) can never cut it short: a
        // hold worked out from the count alone vanished at the very next try, and the count moved past it.
        $hold = auth_brake_hold($count);
        $until = max((int) ($prev['until'] ?? 0), $hold > 0 ? $now + $hold : 0);
        if ($until > $now) {
            $entry['until'] = $until;
        }
        $t['name'][$key] = $entry;
        // Keep the file small: forget addresses and names with nothing recent.
        foreach ($t['ip'] as $k => $v) {
            $recent = array_values(array_filter($v, static fn ($at) => $now - $at < 900));
            if ($recent) {
                $t['ip'][$k] = $recent;
            } else {
                unset($t['ip'][$k]);
            }
        }
        foreach ($t['name'] as $k => $v) {
            if ($now - $v['last'] > AUTH_BRAKE_FORGET) {
                unset($t['name'][$k]);
            }
        }
        unset($t['name']['']);
        // A hard cap, newest kept, so no flood of addresses or names can make every sign-in slow.
        if (count($t['ip']) > 2000) {
            uasort($t['ip'], static fn ($a, $b) => max($b) <=> max($a));
            $t['ip'] = array_slice($t['ip'], 0, 2000, true);
        }
        if (count($t['name']) > 2000) {
            uasort($t['name'], static fn ($a, $b) => $b['last'] <=> $a['last']);
            $t['name'] = array_slice($t['name'], 0, 2000, true);
        }
        auth_write_json($path, $t);
    });
}

/** Gives back the try auth_throttle_take charged to this address, when it turned out right: people sharing one
    connection (a household, an office) must not use up each other's tries by signing in correctly. */
function auth_throttle_refund(string $dataDir, string $ip, ?array $before = null, bool $address = true): void
{
    // Tries are booked by auth_throttle_ip (an IPv6 address by its /64), so the refund looks there too.
    $ip = auth_throttle_ip($ip);
    auth_locked($dataDir, static function () use ($dataDir, $ip, $before, $address): void {
        $path = auth_dir($dataDir) . '/throttle.json';
        $t = auth_read_throttle($path);
        $changed = false;
        // A try charged to the name only (a prompt while signed in) took nothing from the address to give back.
        if ($address && !empty($t['ip'][$ip])) {
            array_pop($t['ip'][$ip]);
            if (!$t['ip'][$ip]) {
                unset($t['ip'][$ip]);
            }
            $changed = true;
        }
        // $before (from auth_throttle_take): the name's count goes back to what it was, so a right password neither adds
        // a try nor starts a hold, and (with two-step on) does not clear the wrong tries before it either. Only when
        // nothing else was counted since.
        if ($before !== null && isset($t['name'][$before['key']])) {
            $now = $t['name'][$before['key']];
            if ((int) $now['count'] === (int) ($before['entry']['count'] ?? 0) + 1) {
                if ($before['entry'] === null) {
                    unset($t['name'][$before['key']]);
                } else {
                    $t['name'][$before['key']] = $before['entry'];
                }
                $changed = true;
            }
        }
        if ($changed) {
            auth_write_json($path, $t);
        }
    });
}

function auth_throttle_clear(string $dataDir, string $name): void
{
    auth_locked($dataDir, static function () use ($dataDir, $name): void {
        $path = auth_dir($dataDir) . '/throttle.json';
        $t = auth_read_throttle($path);
        // Every address's count for this name: the right password proves the person, wherever the wrong tries came from.
        $before = count($t['name'] ?? []);
        foreach (array_keys($t['name'] ?? []) as $k) {
            if (str_starts_with((string) $k, strtolower($name) . '|')) {
                unset($t['name'][$k]);
            }
        }
        if (count($t['name'] ?? []) !== $before) {
            auth_write_json($path, $t);
        }
    });
}

// ---- Sign-in history ----------------------------------------------------------------------------------------------------

function auth_history_add(string $dataDir, string $userId, string $event): void
{
    auth_history_write($dataDir, auth_dir($dataDir) . '/history/' . $userId . '.json', $event);
}

/**
 * A refusal for a name that does not exist does the same file work as one for a name that does (the same lock, a
 * history file read and written again), so the time taken does not tell which names exist. The file is never shown to
 * anyone, is kept to the same short length as a person's history, and its name cannot be a person's id (16 hex digits).
 */
function auth_history_unknown(string $dataDir, string $event): void
{
    auth_history_write($dataDir, auth_dir($dataDir) . '/history/unknown-names.json', $event);
}

/**
 * Adds one line to a history file. Called after the change it records has been made, so it never throws: a history
 * file held by another program for a moment (or a disk that refuses the write) must not turn a password change, a new
 * recovery key or a sign-in that went through into "nothing was changed". It is tried a few times; then the line
 * waits beside the file (<name>.pending.jsonl), is shown with the history, and is taken into the file at its next
 * write. Only if that cannot be written either is the line given to the server error log as missed.
 */
function auth_history_write(string $dataDir, string $path, string $event): void
{
    $row = ['at' => time(), 'event' => $event, 'ip' => (string) ($_SERVER['REMOTE_ADDR'] ?? ''), 'agent' => substr((string) ($_SERVER['HTTP_USER_AGENT'] ?? ''), 0, 200)];
    $pending = auth_history_pending_path($path);
    for ($try = 0; $try < 3; $try++) {
        if ($try > 0) {
            usleep(100000);
        }
        try {
            // Under the lock: two sign-ins at the same moment must not each drop the other's line.
            auth_locked($dataDir, static function () use ($path, $pending, $row): void {
                $list = auth_read_mendable($path, []);
                $waiting = auth_history_pending($pending);
                foreach ([...$waiting, $row] as $r) {
                    auth_history_put($list, $r);
                }
                auth_write_json($path, array_slice($list, 0, AUTH_HISTORY_KEEP));
                if ($waiting && !@unlink($pending) && file_exists($pending)) {
                    error_log('TOMLIN OS: ' . basename($pending) . ' was taken into its history file but could not be removed');
                }
            });

            return;
        } catch (RuntimeException $e) {
            $why = $e->getMessage();
        }
    }
    $line = json_encode($row, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE) . "\n";
    $keep = static function () use ($pending, $line): bool {
        clearstatcache(true, $pending);
        // Kept short: a history file that can never be written again must not grow a pending file without end.
        return (!file_exists($pending) || (int) @filesize($pending) < 65536) && @file_put_contents($pending, $line, FILE_APPEND | LOCK_EX) === strlen($line);
    };
    try {
        $kept = auth_locked($dataDir, $keep);
    } catch (RuntimeException) {
        $kept = $keep();
    }
    error_log('TOMLIN OS: a sign-in history line for ' . basename($path) . ' could not be written (' . ($why ?? '') . '); '
        . ($kept ? 'it waits in ' . basename($pending) : 'it was missed: ' . trim($line)));
}

function auth_history_pending_path(string $path): string
{
    return preg_replace('/\.json$/', '', $path) . '.pending.jsonl';
}

/** The lines waiting beside a history file, oldest first. A line cut short is passed over. */
function auth_history_pending(string $pending): array
{
    $raw = @file_get_contents($pending);
    if ($raw === false) {
        return [];
    }
    $rows = [];
    foreach (explode("\n", $raw) as $line) {
        $r = json_decode($line, true);
        if (is_array($r) && is_int($r['at'] ?? null) && is_string($r['event'] ?? null)) {
            $rows[] = $r;
        }
    }

    return $rows;
}

/** Puts one line on top of a history list (newest first). */
function auth_history_put(array &$list, array $row): void
{
    $last = $list[0] ?? null;
    // The same thing again from the same device within the hour is one line with a count, so a flood of wrong
    // tries cannot push the older lines out of the list.
    if (is_array($last) && ($last['event'] ?? '') === $row['event'] && ($last['ip'] ?? '') === ($row['ip'] ?? '') && ($last['agent'] ?? '') === ($row['agent'] ?? '') && $row['at'] - (int) ($last['at'] ?? 0) < 3600) {
        $list[0] = $row + ['times' => (int) ($last['times'] ?? 1) + 1];
    } else {
        array_unshift($list, $row);
    }
}

function auth_history(string $dataDir, string $userId): array
{
    $path = auth_dir($dataDir) . '/history/' . $userId . '.json';
    $list = auth_read_mendable($path, []);
    // Lines that wait beside the file (it was held when they were made) are shown too, in their place on top.
    foreach (auth_history_pending(auth_history_pending_path($path)) as $r) {
        auth_history_put($list, $r);
    }

    return array_slice($list, 0, AUTH_HISTORY_KEEP);
}

// ---- Each person's own files --------------------------------------------------------------------------------------------

function auth_user_store(string $dataDir, string $userId): string
{
    if (!preg_match('/^[0-9a-f]{16}$/', $userId)) {
        throw new InvalidArgumentException('not a user id');
    }

    return $dataDir . '/users/' . $userId;
}

/**
 * The first person set up takes over the files already on the desktop (from before accounts existed): the old
 * shared store is MOVED into their folder, never copied or deleted.
 */
function auth_adopt_old_store(string $dataDir, string $userId): bool
{
    $old = $dataDir . '/objects';
    if (!is_dir($old)) {
        return false;
    }
    $mine = auth_user_store($dataDir, $userId);
    if (!is_dir($mine) && !@mkdir($mine, 0700, true) && !is_dir($mine)) {
        throw new RuntimeException('your file folder cannot be created');
    }
    if (is_dir($mine . '/objects')) {
        return false;
    }
    if (!@rename($old, $mine . '/objects')) {
        throw new RuntimeException('the files already on this desktop could not be moved into your folder');
    }
    foreach (['.journal'] as $f) {
        if (is_file($dataDir . '/' . $f)) {
            @rename($dataDir . '/' . $f, $mine . '/' . $f);
        }
    }

    return true;
}

/** What a person's page is told about them. Never a hash, a secret or a code. */
function auth_public_user(array $user): array
{
    return [
        'id' => $user['id'], 'name' => $user['name'], 'display' => $user['display'], 'admin' => (bool) $user['admin'],
        'totp' => !empty($user['totp']['enabled']), 'pin' => !empty($user['pin']), 'recoveryLeft' => count($user['recovery'] ?? []),
        'created' => $user['created'], 'disabled' => !empty($user['disabled']),
        'recoveryKey' => !empty($user['rkey']), 'recoveryKeyMade' => (int) ($user['rkeyMade'] ?? 0),
        'vault' => (string) ($user['vault']['state'] ?? 'off'),
        // Only masked: the list of people the owner sees must not hand out addresses.
        'unlockEmail' => auth_mask_email((string) ($user['unlockEmail'] ?? '')),
    ];
}

// ---- Recovery key and encryption (the vault) --------------------------------------------------------------------------
// The browser makes both. The recovery key never reaches the server: the browser derives two values from it, sends one
// ("auth", kept here only as a keyed hash, to prove the key at "Forgot your password?") and keeps the other for itself
// (it unwraps the file key). Likewise the file key is only ever here wrapped: once by the password, once by the recovery
// key. The server cannot open either wrap; it stores them and hands them back to the signed-in person.

const AUTH_VAULT_STATES = ['off', 'migrating-on', 'on', 'migrating-off'];

function auth_rkey_hash(string $dataDir, string $authHex): string
{
    if (!preg_match('/^[0-9a-f]{64}$/', $authHex)) {
        throw new InvalidArgumentException('a recovery proof is 64 hex characters');
    }

    return hash_hmac('sha256', 'rkey:' . $authHex, auth_pepper($dataDir));
}

/** The wrapped file key and how to unwrap it, checked for shape (the server cannot check more). */
function auth_vault_keys(array $body): array
{
    $b64 = static function (mixed $v, int $bytes, string $what): string {
        $raw = is_string($v) ? base64_decode($v, true) : false;
        if ($raw === false || strlen($raw) !== $bytes) {
            throw new InvalidArgumentException("$what is not the right shape");
        }

        return $v;
    };
    $iter = $body['iter'] ?? null;
    if (!is_int($iter) || $iter < 100000 || $iter > 10000000) {
        throw new InvalidArgumentException('the key-stretching count is out of range');
    }

    return [
        'salt' => $b64($body['salt'] ?? null, 16, 'the salt'),
        'iter' => $iter,
        'wrapPw' => $b64($body['wrapPw'] ?? null, 40, 'the password-wrapped key'),
    ];
}

function auth_wrap_rk(array $body): string
{
    $v = $body['wrapRk'] ?? null;
    $raw = is_string($v) ? base64_decode($v, true) : false;
    if ($raw === false || strlen($raw) !== 40) {
        throw new InvalidArgumentException('the recovery-wrapped key is not the right shape');
    }

    return $v;
}

/** Said when a save or a wrap was made from a file key that is no longer the account's (see auth_key_current). */
const AUTH_KEY_STALE = 'Encryption of your files was turned off and on again in another window or on another device, so this page still has the old file key, and nothing was saved or changed. Reload the page (sign in again if asked), then try again.';

/**
 * The public id of the file key a page made a wrap or a seal with (src/auth/vault.ts keyId), or null when none was sent.
 * It names the key without giving anything of it away, so it is kept in the clear beside the wraps.
 */
function auth_key_id(mixed $v): ?string
{
    if ($v === null) {
        return null;
    }
    if (!is_string($v) || !preg_match('/^[0-9a-f]{32}$/D', $v)) {
        throw new InvalidArgumentException('the file key id is not the right shape');
    }

    return $v;
}

/**
 * Whether a wrap or a sealed save made from the key named $claimed may be taken for this person: only one made from the
 * current file key, whose id was kept when encryption was turned on. A tab or device left open while encryption was
 * turned off and on again elsewhere still has the old key, and anything it sealed or wrapped would open nowhere else.
 * A key turned on before ids were kept (or by an older page) has none: then anything is taken, as before, and the id is
 * kept from the next password change, recovery key or re-wrap that names one, or the next turn-on.
 */
function auth_key_current(array $user, ?string $claimed): bool
{
    $have = $user['vault']['keyId'] ?? null;
    if (!is_string($have) || $have === '') {
        return true;
    }

    return is_string($claimed) && hash_equals($have, $claimed);
}

/** What the signed-in person's own page needs to open their files. Never sent for anyone else. */
function auth_vault_for_owner(array $user): ?array
{
    $v = $user['vault'] ?? null;
    if (!$v || ($v['state'] ?? 'off') === 'off') {
        return null;
    }

    return ['state' => $v['state'], 'salt' => $v['salt'], 'iter' => $v['iter'], 'wrapPw' => $v['wrapPw'], 'wrapRk' => $v['wrapRk'], 'stale' => !empty($v['stale']), 'keyId' => is_string($v['keyId'] ?? null) ? $v['keyId'] : null];
}

// ---- The current request's session (used by both the accounts API and the file store) ------------------------------

function cookie_name(): string
{
    // "__Host-" makes the browser refuse the cookie unless it is Secure, for this host only, on every path.
    return api_https() ? '__Host-tomlinos' : 'tomlinos';
}

function set_session_cookie(string $token, int $days): void
{
    setcookie(cookie_name(), $token, [
        'expires' => $token === '' ? time() - 3600 : time() + $days * 86400,
        'path' => '/', 'secure' => api_https(), 'httponly' => true, 'samesite' => 'Strict',
    ]);
}

/** Said, and refused, when the desktop's page was opened for someone other than the session's person. */
const AUTH_OTHER_PERSON = "You signed in as someone else in another tab. This window was closed to keep your files apart. Unsaved work in it was not saved to the other person's files.";

/**
 * The desktop's page names the person it was opened for (X-Desktop-User) on every request once someone is signed in.
 * The session cookie is shared by every tab of the browser, so after another tab signs in as someone else it names that
 * person: a page still open for the first one is refused here, before anything is read or written. A request that
 * names no one (before sign-in, the home PC's door, the AI library's model files) is answered as before.
 */
function auth_refuse_other_person(array $user): void
{
    $page = (string) ($_SERVER['HTTP_X_DESKTOP_USER'] ?? '');
    if ($page !== '' && !hash_equals((string) $user['id'], $page)) {
        header('X-Desktop-Refused: other-person');
        api_fail(401, AUTH_OTHER_PERSON, ['auth' => 'signin', 'reason' => 'other-person']);
    }
}

/**
 * @return array{0: string, 1: array, 2: array}|null [token, session, user]
 * $samePerson: refuse a page opened for someone else (auth_refuse_other_person), before "last seen" is touched.
 */
function current_session(string $dataDir, bool $samePerson = false): ?array
{
    $token = (string) ($_COOKIE[cookie_name()] ?? '');
    $session = $token === '' ? null : auth_session_load($dataDir, $token);
    if ($session === null) {
        return null;
    }
    $user = auth_users($dataDir)[$session['user']] ?? null;
    if ($user === null || !empty($user['disabled'])) {
        auth_session_end($dataDir, $token);

        return null;
    }
    if ($samePerson) {
        auth_refuse_other_person($user);
    }
    // A locked screen is not someone at work: the requests its page keeps sending (and being refused for) do not count
    // as activity, or a desktop left locked would never idle out. Unlocking is the activity that counts again.
    if (empty($session['locked']) && time() - (int) $session['seen'] >= 60) {
        // Only "seen" changes, on a fresh read under the lock: a copy read before a lock must never be written back.
        $session = auth_session_update($dataDir, $token, static fn (array $s): array => ['seen' => time()] + $s);
        if ($session === null) {
            return null;
        }
    }

    return [$token, $session, $user];
}

/** A signed-in, unlocked session, or a refusal the page understands (auth: signin / locked). */
function require_full(string $dataDir): array
{
    try {
        $current = current_session($dataDir, true);
    } catch (RuntimeException $e) {
        // The accounts could not be read or written just now (a busy disk, a file held open on Windows): said in words,
        // not as a bare error page.
        error_log('require_full: ' . $e->getMessage());
        header('Retry-After: 5');
        api_fail(503, 'The desktop could not check your sign-in just now. Try again in a moment; nothing was lost.');
    }
    if ($current === null || $current[1]['stage'] !== 'full') {
        api_fail(401, 'You are signed out. Sign in again to carry on.', ['auth' => 'signin']);
    }
    if (!empty($current[1]['locked'])) {
        api_fail(423, 'The screen is locked. Unlock it to carry on.', ['auth' => 'locked']);
    }

    return $current;
}

function require_admin(array $user): void
{
    if (empty($user['admin'])) {
        api_fail(403, 'Only the owner of this desktop can manage other people.');
    }
}

/**
 * Checks the password (and the two-step code, when it is on) before a change to the account, or before one of the
 * owner's actions that reach beyond their own account (adding a person, deleting a store app, installing an update):
 * someone at an unlocked, unattended desktop cannot do those without the password.
 * With two-step on, an unused recovery code is taken in place of the authenticator's code (and used up), so someone
 * whose phone is lost can still turn two-step off, make new codes or change their password.
 *
 * With $spend false the code is checked but not used up: the answer is the proof (the step or the recovery code), for
 * the caller to use up with auth_proof_spend in the same write, under the same lock, as the change itself. A change
 * refused after this check (a weak new password, a duplicate name) then keeps the code, and two requests sent with
 * one code cannot both make their change.
 */
/** "12 seconds", "5 minutes", "3 hours": how long a brake has left. */
function wait_words(int $wait): string
{
    return $wait >= 5400 ? ceil($wait / 3600) . ' hours' : ($wait >= 90 ? ceil($wait / 60) . ' minutes' : $wait . ' seconds');
}

const AUTH_CODE_USED = 'That two-step code is not right (or was already used), so nothing was changed. Type the code your authenticator shows now, or one of your recovery codes.';

function confirm_identity(string $dataDir, array $user, array $body, bool $spend = true): array
{
    // The same brake as signing in: someone at an unlocked, unattended desktop cannot try passwords at full speed.
    // Charged to the name only (D1): a signed-in person mistyping must not bring the picture check to everyone else at
    // the same address; the name's hold is what stops guessing here.
    $ip = (string) ($_SERVER['REMOTE_ADDR'] ?? '');
    // Not a guess, so not charged: no password, or one that is not text.
    $typed = $body['password'] ?? null;
    if (!is_string($typed) || $typed === '') {
        api_fail(403, 'Type your current password first, so nothing was changed.');
    }
    $wait = auth_throttle_take($dataDir, $ip, $user['name'], $charged, false);
    if ($wait > 0) {
        api_fail(429, sprintf('Too many wrong tries. Wait %s, then try again.', wait_words($wait)), ['wait' => $wait]);
    }
    // A wrong password or a wrong code here goes into the sign-in history, as a wrong sign-in does: guessing at an
    // unlocked desktop left alone then leaves a trace. Repeats fold into one line with a count; nothing typed is kept.
    if (!password_verify(body_str($body, 'password'), $user['hash'])) {
        auth_history_add($dataDir, $user['id'], 'Wrong password while signed in (asked before a change)');
        api_fail(403, 'That password is not right, so nothing was changed. Type your current password.');
    }
    $proof = [];
    if (!empty($user['totp']['enabled'])) {
        $proof = auth_code_proof($dataDir, $user, body_str($body, 'code'));
        if ($proof === null || ($spend && !auth_proof_use($dataDir, $user, $proof))) {
            // An empty box is a code not typed, not a guess: the right password with it is not charged (D1).
            if (trim(body_str($body, 'code')) === '') {
                auth_throttle_refund($dataDir, $ip, $charged, false);
            } elseif ($proof === null) {
                auth_history_add($dataDir, $user['id'], 'Wrong two-step code while signed in (asked before a change)');
            }
            api_fail(403, AUTH_CODE_USED);
        }
    }
    auth_throttle_clear($dataDir, $user['name']);

    return $proof;
}

/**
 * A typed two-step code checked against the person's record without using it up: ['step' => n] for the
 * authenticator's code, ['recovery' => hash] for one of their unused recovery codes, null when it is neither.
 */
function auth_code_proof(string $dataDir, array $user, string $typed): ?array
{
    $code = strtolower(trim($typed));
    $step = auth_totp_check((string) ($user['totp']['secret'] ?? ''), $code, (int) ($user['totp']['last'] ?? 0));
    if ($step !== null) {
        return ['step' => $step];
    }
    $hashed = hash_hmac('sha256', auth_recovery_form($code), auth_pepper($dataDir));

    return in_array($hashed, $user['recovery'] ?? [], true) ? ['recovery' => $hashed] : null;
}

/**
 * Uses up a proof from auth_code_proof on a person's record read under the accounts lock, and gives the record back
 * changed; null when it was used meanwhile (a later step, or the recovery code gone). An empty proof (two-step off)
 * changes nothing.
 */
function auth_proof_spend(array $u, array $proof): ?array
{
    if (isset($proof['step'])) {
        if (empty($u['totp']['enabled']) || (int) $proof['step'] <= (int) ($u['totp']['last'] ?? 0)) {
            return null;
        }
        $u['totp']['last'] = (int) $proof['step'];
    }
    if (isset($proof['recovery'])) {
        $at = array_search($proof['recovery'], $u['recovery'] ?? [], true);
        if ($at === false) {
            return null;
        }
        array_splice($u['recovery'], (int) $at, 1);
    }

    return $u;
}

/**
 * Uses up a proof from confirm_identity($spend = false) on its own, under the accounts lock, for a change that is not a
 * write to the accounts (a store app, a system update, an AI model, Chat's settings). Called after every check that can
 * refuse the change and just before the change itself, so a refused change keeps the code. False when the code was
 * used meanwhile (by another request). An empty proof (two-step off) changes nothing and is true.
 */
function auth_proof_use(string $dataDir, array $user, array $proof): bool
{
    if (!$proof) {
        return true;
    }

    return auth_locked($dataDir, static function () use ($dataDir, $user, $proof): bool {
        $users = auth_users($dataDir);
        $spent = isset($users[$user['id']]) ? auth_proof_spend($users[$user['id']], $proof) : null;
        if ($spent === null) {
            return false;
        }
        $users[$user['id']] = $spent;
        auth_save_users($dataDir, $users);

        return true;
    });
}

/** As auth_proof_use, but refuses the request (403) when the code was used meanwhile. */
function auth_proof_use_or_fail(string $dataDir, array $user, array $proof): void
{
    if (!auth_proof_use($dataDir, $user, $proof)) {
        api_fail(403, AUTH_CODE_USED);
    }
}

/**
 * For a library step that spends the proof at its point of no return (lib/appstore.php, lib/updater.php): a callable
 * that uses the proof up, or throws a RuntimeException with code 403 when it was used meanwhile, so the step undoes what
 * it staged and the endpoint answers 403.
 */
function auth_proof_spender(string $dataDir, array $user, array $proof): callable
{
    return static function () use ($dataDir, $user, $proof): void {
        if (!auth_proof_use($dataDir, $user, $proof)) {
            throw new RuntimeException(AUTH_CODE_USED, 403);
        }
    };
}

/** Uses up one of a person's recovery codes, under the lock. False when it is not one of their unused codes. */
function auth_recovery_use(string $dataDir, string $userId, string $typed): bool
{
    $hashed = hash_hmac('sha256', auth_recovery_form($typed), auth_pepper($dataDir));

    return auth_locked($dataDir, static function () use ($dataDir, $userId, $hashed): bool {
        $users = auth_users($dataDir);
        $at = isset($users[$userId]) ? array_search($hashed, $users[$userId]['recovery'] ?? [], true) : false;
        if ($at === false) {
            return false;
        }
        array_splice($users[$userId]['recovery'], (int) $at, 1);
        auth_save_users($dataDir, $users);

        return true;
    });
}

// ---- Brakes: the schedule, trusted addresses, the picture check, unlock links ----------------------------------------
// Wrong passwords for one name from one address: after 5, that address waits 1 hour; then it has 3 more tries before
// the next hold, each twice as long (2, 4, 8, 16, 32, then 64 hours at most). Only that name from that address is held:
// someone guessing elsewhere cannot lock the real person out. From the second wrong try on, the picture check is
// asked for as well. The owner can list trusted addresses (config.php) that are never held or asked.

const AUTH_BRAKE_FIRST = 5;
const AUTH_BRAKE_BETWEEN = 3;
const AUTH_BRAKE_MAX_HOURS = 64;
const AUTH_BRAKE_FORGET = 7 * 86400;
const AUTH_LINK_TTL = 3600;
const AUTH_LINK_TRIES = 3;

/** How long (seconds) a name is held after its count-th wrong try: 0 between holds. */
function auth_brake_hold(int $count): int
{
    if ($count < AUTH_BRAKE_FIRST || ($count - AUTH_BRAKE_FIRST) % AUTH_BRAKE_BETWEEN !== 0) {
        return 0;
    }

    return 3600 * min(AUTH_BRAKE_MAX_HOURS, 2 ** intdiv($count - AUTH_BRAKE_FIRST, AUTH_BRAKE_BETWEEN));
}

/** The longest hold a name's count has reached so far (0 before the first hold): no hold of it can run longer. */
function auth_brake_longest(int $count): int
{
    if ($count < AUTH_BRAKE_FIRST) {
        return 0;
    }

    return 3600 * min(AUTH_BRAKE_MAX_HOURS, 2 ** min(30, intdiv($count - AUTH_BRAKE_FIRST, AUTH_BRAKE_BETWEEN)));
}

/** An address the owner listed in config.php (trusted_ips): never held, never asked for the picture. */
function auth_trusted_ip(string $ip): bool
{
    $list = api_config()['trusted_ips'] ?? [];
    if (!is_array($list) || $ip === '') {
        return false;
    }
    $mine = auth_throttle_ip($ip);
    foreach ($list as $trusted) {
        if (is_string($trusted) && $trusted !== '' && auth_throttle_ip(trim($trusted)) === $mine) {
            return true;
        }
    }

    return false;
}

/** Whether a password try for this name from this address must come with the picture check. */
function auth_captcha_needed(string $dataDir, string $ip, string $name): bool
{
    if (auth_trusted_ip($ip)) {
        return false;
    }
    $key = auth_throttle_ip($ip);
    $t = auth_read_throttle(auth_dir($dataDir) . '/throttle.json');
    $now = time();
    $n = $t['name'][auth_throttle_key($name, $key)] ?? null;
    $recentFromHere = count(array_filter($t['ip'][$key] ?? [], static fn ($at) => $now - $at < 900));

    // After a wrong try for this name, or three wrong tries for any names from this address (someone trying names).
    return ($n && (int) $n['count'] >= 1 && $now - (int) $n['last'] < AUTH_BRAKE_FORGET) || $recentFromHere >= 3;
}

/** "a***@example.com": enough for the person to recognise, not enough to be of use to anyone else. */
function auth_mask_email(string $email): string
{
    $at = strrpos($email, '@');
    if ($at === false || $at < 1) {
        return '';
    }

    return substr($email, 0, 1) . str_repeat('*', max(3, min(8, $at - 1))) . substr($email, $at);
}
