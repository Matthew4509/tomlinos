<?php
// The desktop's accounts API. One address, the operation in ?op=. Reads are GET, changes are POST with a JSON body.
//   status                        who is signed in (or that nobody is set up yet)
//   setup  login  code  logout    the first owner; password; two-step code or recovery code; signing out
//   lock  unlock                  the screen lock, held here so a reload cannot skip it
//   password  pin  totp-begin  totp-enable  totp-disable  recovery-new    the account manager
//   sessions  revoke  history     signed-in devices and sign-in history
//   users  user-create  user-password  user-disable  user-2fa-off  user-delete   the owner's list of people
//   recovery-key  vault  vault-rewrap  vault-abandon  recover-start  recover-finish   recovery key, encryption, forgotten password
//   captcha  unlock-mail  unlock-link  unlock-email   the picture check; the emailed unlock link, and its address
declare(strict_types=1);

require __DIR__ . '/../lib/http.php';
require __DIR__ . '/../lib/auth.php';
require __DIR__ . '/../lib/captcha.php';
require __DIR__ . '/../lib/frontpage.php';
require __DIR__ . '/../lib/outbound.php';
require __DIR__ . '/../lib/sitemail.php';
require __DIR__ . '/../lib/store.php';

api_headers();
api_guard();

$config = api_config();
$dataDir = rtrim((string) $config['data_dir'], '/\\');
$op = query_str('op');
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$reads = ['status', 'sessions', 'history', 'users', 'captcha'];
if (in_array($op, $reads, true) ? $method !== 'GET' : $method !== 'POST') {
    api_fail(405, 'That is not how this address is used.');
}

/** Uses one try of this name's unlock link (the token from the emailed link). False when it is not a live link for it. */
function auth_link_use(string $dataDir, string $name, string $token): bool
{
    if (!preg_match('/^[A-Za-z0-9_-]{43}$/D', $token)) {
        return false;
    }
    $user = auth_find_user(auth_users($dataDir), $name);
    $link = $user['unlock'] ?? null;
    if (!$user || !is_array($link) || !auth_until_live($link['until'] ?? 0, AUTH_LINK_TTL) || ($link['tries'] ?? 0) < 1 || !hash_equals((string) $link['hash'], hash('sha256', $token))) {
        return false;
    }
    // Checked again and used under the lock, so sign-ins sent at the same moment cannot share the last try.
    $taken = false;
    update_user($dataDir, $user['id'], static function (array $u) use ($token, &$taken): array {
        $link = $u['unlock'] ?? null;
        if (is_array($link) && auth_until_live($link['until'] ?? 0, AUTH_LINK_TTL) && ($link['tries'] ?? 0) >= 1 && hash_equals((string) ($link['hash'] ?? ''), hash('sha256', $token))) {
            $u['unlock']['tries'] = (int) $link['tries'] - 1;
            $taken = true;
        }

        return $u;
    });

    return $taken;
}

/** After a sign-in that got all the way in: the unlock email may be sent again, and an old link stops working. */
function auth_link_reset(string $dataDir, array $user): void
{
    if (!empty($user['unlockSent']) || !empty($user['unlock'])) {
        update_user($dataDir, $user['id'], static function (array $u): array {
            unset($u['unlockSent'], $u['unlock']);

            return $u;
        });
    }
}

// confirm_identity (the password, and the two-step or a recovery code, before a change) lives in lib/auth.php: the app
// store and System update ask for the owner's password with the same code.

/**
 * After the owner (or the server tool) reset this person's password, the wrapped file key still answers to the OLD
 * password. Until the person has re-opened their files with the recovery key (vault-rewrap), nothing that holds only
 * the new password may touch the encryption: not decrypt the files, not swap the wrapped key, not replace the
 * recovery key. Otherwise the owner, signing in as the person with the password they set, could have the files
 * decrypted, which is the one thing encryption promises they cannot do.
 */
function refuse_while_stale(array $user): void
{
    if (!empty($user['vault']['stale']) && ($user['vault']['state'] ?? 'off') !== 'off') {
        api_fail(409, 'Your password was reset, so your files are waiting for your recovery key. Open them with it first (My account > Encryption); then your new password works for this too.', ['stale' => true]);
    }
}

/**
 * Inside update_user, before a new wrap of the file key is kept: refused unless it was made from the account's current
 * key (auth_key_current), so a tab or device left open with an older key cannot replace the wraps that open the files.
 * Gives the key's id to keep with the wrap (an account with none yet gets it here).
 */
function vault_key_checked(array $u, ?string $keyId): array
{
    if (!auth_key_current($u, $keyId)) {
        api_fail(409, AUTH_KEY_STALE, ['vault' => true]);
    }

    return $keyId !== null ? ['keyId' => $keyId] : [];
}

/**
 * The public id of the file key a new wrap was made from (turning encryption on, a password change or reset, a recovery
 * key, a re-wrap), which every page since the key ids came sends. A page cached from before then sends none: it is
 * refused, so no key is ever kept without its id (and the stale-key guard always has one to check against).
 */
function vault_key_id_required(array $body): string
{
    $keyId = auth_key_id($body['keyId'] ?? null);
    if ($keyId === null) {
        api_fail(400, 'Reload this page, then try again.');
    }

    return $keyId;
}

/**
 * Changes one person's record under the lock. $fn gets the record and returns it changed. With a $proof (from
 * confirm_identity without spending), the two-step or recovery code is used up in the same write, on $proofUser's record
 * (the person's own unless named): a change that is refused keeps the code, and a code used meanwhile refuses the change.
 */
function update_user(string $dataDir, string $id, callable $fn, ?array $proof = null, ?string $proofUser = null): array
{
    return auth_locked($dataDir, static function () use ($dataDir, $id, $fn, $proof, $proofUser): array {
        $users = auth_users($dataDir);
        if (!isset($users[$id])) {
            api_fail(404, 'That person is not on this desktop any more.');
        }
        if ($proof) {
            $who = $proofUser ?? $id;
            $spent = isset($users[$who]) ? auth_proof_spend($users[$who], $proof) : null;
            if ($spent === null) {
                api_fail(403, AUTH_CODE_USED);
            }
            $users[$who] = $spent;
        }
        $users[$id] = $fn($users[$id]);
        auth_save_users($dataDir, $users);

        return $users[$id];
    });
}

function signed_in_answer(string $dataDir, array $user, array $session): array
{
    // A locked screen tells only whether the files are encrypted, never the wrapped file key: with it, whoever stands at
    // the locked desktop could guess the password offline, past the unlock tries. Unlocking answers with the key again.
    $keys = auth_vault_for_owner($user);
    if ($keys !== null && !empty($session['locked'])) {
        $keys = ['state' => $keys['state'], 'stale' => $keys['stale']];
    }

    $answer = ['signedIn' => true, 'locked' => !empty($session['locked']), 'user' => auth_public_user($user), 'vaultKeys' => $keys, 'front' => auth_front($dataDir)];

    // While locked, how the lock screen looks (see lock_look), so a reloaded page draws it the same way.
    return empty($session['locked']) ? $answer : $answer + (is_array($session['lockLook'] ?? null) ? $session['lockLook'] : ['look' => 'default']);
}

/**
 * The lock screen's look as the page sends it when it locks (lock.look and lock.words in the person's settings,
 * src/shell/session.ts). Kept with the lock: a locked page cannot read the person's files, so without it a reload showed
 * TOMLIN OS and the person's name on a lock screen they had chosen to disguise. Only the known looks are taken, and for
 * the custom one only its three words, as short plain text.
 */
function lock_look(array $body): array
{
    $look = $body['look'] ?? '';
    if ($look === 'plain') {
        return ['look' => 'plain'];
    }
    if ($look !== 'custom') {
        return ['look' => 'default'];
    }
    $words = is_array($body['words'] ?? null) ? $body['words'] : [];
    $kept = [];
    foreach (['title' => 'Sign in', 'pass' => 'Password', 'button' => 'Continue'] as $key => $usual) {
        $text = is_string($words[$key] ?? null) ? auth_cut(trim((string) preg_replace('/\s+/u', ' ', $words[$key])), 40) : '';
        $kept[$key] = $text !== '' ? $text : $usual;
    }

    return ['look' => 'custom', 'lockWords' => $kept];
}

// ---- The operations: one function each, given only what it uses. Each ends in an answer (never), so a body that
// forgot its answer is an error, not a run into the next operation. ----

/** op=status */
function auth_op_status(string $dataDir): never
{
    if (!auth_users($dataDir)) {
        if (!auth_is_local()) {
            auth_setup_code($dataDir); // made now, so it is there to be read before the form is sent
        }
        api_json(['setup' => true, 'setupCode' => !auth_is_local(), 'signedIn' => false]);
    }
    // A set-up cut off after the owner was saved left its code file behind: no use now that there is an owner.
    if (is_file(auth_dir($dataDir) . '/SETUP-CODE.txt')) {
        @unlink(auth_dir($dataDir) . '/SETUP-CODE.txt');
    }
    $current = current_session($dataDir);
    if ($current === null) {
        api_json(['signedIn' => false, 'front' => auth_front($dataDir)]);
    }
    [, $session, $user] = $current;
    if ($session['stage'] !== 'full') {
        api_json($session['stage'] === '2fa' ? ['signedIn' => false, 'stage' => '2fa', 'front' => auth_front($dataDir)] : ['signedIn' => false, 'front' => auth_front($dataDir)]);
    }
    api_json(signed_in_answer($dataDir, $user, $session));
}

/** op=setup */
function auth_op_setup(string $dataDir, string $ip, int $days): never
{
    $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
    $name = strtolower(trim(body_str($body, 'name')));
    $display = trim(body_str($body, 'display'));
    $password = body_str($body, 'password');
    // A desktop that has its owner is refused at once: no try counted against the set-up code, and no slow password
    // hash worked out for a stranger. The check is made again inside the lock below, for two set-ups at one moment.
    if (auth_users($dataDir)) {
        api_fail(409, 'This desktop already has an owner. Sign in instead.');
    }
    if ($problem = auth_name_problem($name)) {
        api_fail(400, $problem);
    }
    if ($problem = auth_password_problem($password, $name)) {
        api_fail(400, $problem);
    }
    if (!auth_is_local()) {
        $wait = auth_throttle_take($dataDir, $ip, 'setup');
        if ($wait > 0) {
            api_fail(429, sprintf('Too many wrong set-up codes. Wait %s, then try again.', wait_words($wait)), ['wait' => $wait]);
        }
        if (!auth_users($dataDir) && !hash_equals(auth_setup_code($dataDir), strtolower(trim(body_str($body, 'setupCode'))))) {
            api_fail(403, 'That set-up code is not right. It is in the file tomlinos/data/accounts/SETUP-CODE.txt on your server (open it with cPanel File Manager), and looks like abcd-efgh-ijkl.');
        }
    }
    // Hashed before the accounts lock is taken (it is slow on purpose), as for a password change: every sign-in
    // waits on that lock.
    $hash = auth_hash_password($password);
    $user = auth_locked($dataDir, static function () use ($dataDir, $name, $display, $hash): array {
        $users = auth_users($dataDir);
        if ($users) {
            api_fail(409, 'This desktop already has an owner. Sign in instead.');
        }
        $id = auth_new_user_id();
        $user = ['id' => $id, 'name' => $name, 'display' => auth_cut($display !== '' ? $display : $name, 60), 'hash' => $hash, 'admin' => true, 'created' => time(), 'totp' => null, 'recovery' => [], 'pin' => null];
        $users[$id] = $user;
        auth_save_users($dataDir, $users);

        return $user;
    });
    @unlink(auth_dir($dataDir) . '/SETUP-CODE.txt');
    auth_throttle_clear($dataDir, 'setup');
    auth_throttle_refund($dataDir, $ip);
    $moved = auth_adopt_old_store($dataDir, $user['id']);
    $token = auth_session_create($dataDir, $user['id'], 'full');
    set_session_cookie($token, $days);
    auth_history_add($dataDir, $user['id'], 'Account created (owner)');
    api_json(['signedIn' => true, 'locked' => false, 'user' => auth_public_user($user), 'adopted' => $moved]);
}

/** op=login */
function auth_op_login(string $dataDir, string $ip, int $days): never
{
    $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
    $name = strtolower(trim(body_str($body, 'name')));
    $password = body_str($body, 'password');
    // A try from an emailed unlock link skips the hold and the picture (the link proves the account's email).
    $linked = auth_link_use($dataDir, $name, body_str($body, 'unlock'));
    if (!$linked) {
        $held = auth_throttle_wait($dataDir, $ip, $name);
        if ($held > 0) {
            api_fail(429, sprintf('Too many wrong tries. Wait %s, then try again, or use "Email me an unlock link".', wait_words($held)), ['wait' => $held, 'held' => true]);
        }
        // After a wrong try, the picture check comes first (it is used up either way).
        if (auth_captcha_needed($dataDir, $ip, $name)) {
            $given = body_str($body, 'captchaId');
            if ($given === '' || !captcha_check($dataDir, $given, body_str($body, 'captcha'))) {
                api_fail(428, $given === '' ? 'Type the numbers in the picture too, then try again.' : 'Those are not the numbers in the picture. Here is a new one.', ['captcha' => true]);
            }
        }
        // Checked and charged in one step (a right password gives the try back), so parallel guesses cannot slip past.
        $wait = auth_throttle_take($dataDir, $ip, $name, $charged);
        if ($wait > 0) {
            api_fail(429, sprintf('Too many wrong tries. Wait %s, then try again, or use "Email me an unlock link".', wait_words($wait)), ['wait' => $wait, 'held' => true]);
        }
    }
    try {
        $users = auth_users($dataDir);
    } catch (AuthFileUnreadable $busy) {
        // The server could not read its own people file, so no password was checked: the try charged above is
        // given back (the answer is still "could not read its files") rather than counted as a wrong one.
        if (!$linked) {
            auth_throttle_refund($dataDir, $ip, $charged);
        }
        throw $busy;
    }
    $user = auth_find_user($users, $name);
    // The same slow check runs for a name that does not exist, so the time taken does not tell which half was wrong.
    $ok = $user ? password_verify($password, $user['hash']) : (auth_hash_password($password) === '');
    // A switched-off account answers exactly like a name that does not exist (after the same slow check), whether
    // the password was right or not: the refusal tells neither that the name exists nor that a guess was right.
    // The try stays charged either way; the owner sees the refusal in the account's history.
    if ($user && !empty($user['disabled'])) {
        if ($linked) {
            auth_throttle_fail($dataDir, $ip, $name);
        }
        auth_history_add($dataDir, $user['id'], 'Sign-in refused (account switched off)');
        api_fail(401, 'That user name and password do not match. Check both and try again.');
    }
    if (!$user || !$ok) {
        if ($linked) {
            // Not charged above: counted now.
            auth_throttle_fail($dataDir, $ip, $name);
        }
        $event = $linked ? 'Wrong password (unlock link)' : 'Wrong password';
        if ($user) {
            auth_history_add($dataDir, $user['id'], $event);
        } else {
            // The same file work for a name that does not exist, so the time taken does not tell which names do.
            auth_history_unknown($dataDir, $event);
        }
        api_fail(401, 'That user name and password do not match. Check both and try again.');
    }
    $two = !empty($user['totp']['enabled']);
    // Only a try that was charged is given back: a sign-in by unlock link was never charged, and refunding it
    // would take a real wrong try off this address's count.
    if (!$linked) {
        auth_throttle_refund($dataDir, $ip, $charged);
    }
    // With two-step on, the name's count is only cleared once the code is right too: a known password must not
    // reset the brake on guessing codes. An unlock link proves the account's email as well, so its hold ends
    // (or the two-step code that follows would be refused by the very hold the link was sent to lift).
    if (!$two || $linked) {
        auth_throttle_clear($dataDir, $name);
    }
    if (auth_password_needs_rehash($user['hash'])) {
        $hash = auth_hash_password($password);
        update_user($dataDir, $user['id'], static fn (array $u): array => ['hash' => $hash] + $u);
    }
    $token = auth_session_create($dataDir, $user['id'], $two ? '2fa' : 'full');
    set_session_cookie($token, $days);
    auth_sessions_of($dataDir, ''); // sweeps expired session files, so the folder stays small
    if ($two) {
        // Written now, not only once the code is right: someone who has the password and gets no further must
        // still show in the person's sign-in history.
        auth_history_add($dataDir, $user['id'], $linked ? 'Password right, waiting for the two-step code (unlock link)' : 'Password right, waiting for the two-step code');
        api_json(['signedIn' => false, 'stage' => '2fa']);
    }
    auth_history_add($dataDir, $user['id'], $linked ? 'Signed in (unlock link)' : 'Signed in');
    auth_link_reset($dataDir, $user);
    api_json(signed_in_answer($dataDir, $user, ['locked' => false]));
}

/** op=code */
function auth_op_code(string $dataDir, string $ip, int $days): never
{
    $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
    $current = current_session($dataDir);
    if ($current === null || $current[1]['stage'] !== '2fa') {
        api_fail(401, 'The sign-in ran out before the code arrived. Sign in again.', ['auth' => 'signin']);
    }
    [$token, $session, $user] = $current;
    // Two-step was turned off (on another device) while this sign-in waited for its code: start again.
    if (empty($user['totp']['enabled']) || !isset($user['totp']['secret'])) {
        auth_session_end($dataDir, $token);
        set_session_cookie('', $days);
        api_fail(401, 'Two-step sign-in was turned off for this account while you were signing in. Sign in again with your password.', ['auth' => 'signin']);
    }
    // The name held by the brakes (wrong codes count as wrong tries): no code is even looked at until the hold ends.
    $held = auth_throttle_wait($dataDir, $ip, (string) $user['name']);
    if ($held > 0) {
        api_fail(429, sprintf('Too many wrong tries. Wait %s, then try again, or use "Email me an unlock link".', wait_words($held)), ['wait' => $held, 'held' => true]);
    }
    // One try is used up BEFORE the code is checked, under the lock, so parallel guesses each take one.
    $used = auth_session_take_try($dataDir, $token);
    if ($used === null || $used > AUTH_CODE_TRIES) {
        auth_session_end($dataDir, $token);
        set_session_cookie('', $days);
        api_fail(401, 'Too many codes were tried, so the sign-in was stopped. Sign in again with your password.', ['auth' => 'signin']);
    }
    $session['fails'] = $used;
    $code = strtolower(trim(body_str($body, 'code')));
    $step = auth_totp_check($user['totp']['secret'], $code, (int) ($user['totp']['last'] ?? 0));
    $how = 'Signed in (two-step code)';
    if ($step !== null && auth_totp_use($dataDir, $user['id'], $step)) {
        // Right, and not used before.
    } else {
        $hashed = hash_hmac('sha256', auth_recovery_form($code), auth_pepper($dataDir));
        $left = null;
        update_user($dataDir, $user['id'], static function (array $u) use ($hashed, &$left): array {
            $at = array_search($hashed, $u['recovery'] ?? [], true);
            if ($at !== false) {
                array_splice($u['recovery'], (int) $at, 1);
                $left = count($u['recovery']);
            }

            return $u;
        });
        if ($left === null) {
            auth_throttle_fail($dataDir, $ip, $user['name']);
            if ($session['fails'] >= AUTH_CODE_TRIES) {
                auth_session_end($dataDir, $token);
                set_session_cookie('', $days);
                auth_history_add($dataDir, $user['id'], 'Sign-in stopped after ' . AUTH_CODE_TRIES . ' wrong codes');
                api_fail(401, 'That was the ' . AUTH_CODE_TRIES . 'th wrong code, so the sign-in was stopped. Sign in again with your password.', ['auth' => 'signin']);
            }
            api_fail(401, sprintf('That code is not right. Type the 6 numbers your authenticator shows now, or one of your recovery codes. %d tries left.', AUTH_CODE_TRIES - $session['fails']), ['triesLeft' => AUTH_CODE_TRIES - $session['fails']]);
        }
        $how = "Signed in (recovery code; $left left)";
    }
    $session = auth_session_update($dataDir, $token, static fn (array $s): array => ['stage' => 'full', 'fails' => 0] + $s) ?? $session;
    auth_throttle_clear($dataDir, $user['name']);
    auth_link_reset($dataDir, $user);
    auth_history_add($dataDir, $user['id'], $how);
    api_json(signed_in_answer($dataDir, auth_users($dataDir)[$user['id']], $session));
}

/** op=logout */
function auth_op_logout(string $dataDir, int $days): never
{
    $token = (string) ($_COOKIE[cookie_name()] ?? '');
    $current = current_session($dataDir);
    if ($current) {
        auth_history_add($dataDir, $current[2]['id'], 'Signed out');
    }
    if ($token !== '') {
        // Under the accounts lock, as in auth_sessions_end_all: a "last seen" refresh part-way must not write
        // the ended session back.
        auth_locked($dataDir, static fn () => auth_session_end($dataDir, $token));
    }
    set_session_cookie('', $days);
    api_json(['signedIn' => false]);
}

/** op=lock */
function auth_op_lock(string $dataDir): never
{
    $current = current_session($dataDir, true);
    if ($current === null || $current[1]['stage'] !== 'full') {
        api_fail(401, 'You are signed out. Sign in again to carry on.', ['auth' => 'signin']);
    }
    [$token, $session, $user] = $current;
    $look = lock_look(api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG));
    // Locking an already locked screen keeps its count of wrong tries, or re-locking would allow endless PIN guesses.
    $session = auth_session_update($dataDir, $token, static function (array $s) use ($look): array {
        $s = empty($s['locked']) ? ['locked' => true, 'fails' => 0] + $s : $s;
        $s['lockLook'] = $look;

        return $s;
    }) ?? ['locked' => true, 'lockLook' => $look] + $session;
    api_json(signed_in_answer($dataDir, $user, $session));
}

/** op=unlock */
function auth_op_unlock(string $dataDir, int $days): never
{
    $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
    $current = current_session($dataDir, true);
    if ($current === null || $current[1]['stage'] !== 'full') {
        api_fail(401, 'You are signed out. Sign in again to carry on.', ['auth' => 'signin']);
    }
    [$token, $session, $user] = $current;
    if (empty($session['locked'])) {
        api_json(signed_in_answer($dataDir, $user, $session));
    }
    // One guess is used up BEFORE it is checked, under the lock: a burst of parallel PIN guesses (4 numbers is only
    // 10,000) each takes one, so the sign-out after AUTH_UNLOCK_TRIES cannot be raced past.
    $used = auth_session_take_try($dataDir, $token);
    if ($used === null || $used > AUTH_UNLOCK_TRIES) {
        auth_session_end($dataDir, $token);
        set_session_cookie('', $days);
        api_fail(401, 'Too many unlock tries, so you have been signed out to keep the desktop safe. Sign in with your password.', ['auth' => 'signin', 'signedOut' => true]);
    }
    $pin = body_str($body, 'pin');
    $how = null;
    if ($pin !== '') {
        $ok = !empty($user['pin']) && preg_match(AUTH_PIN_RE, $pin) && auth_check_pin($dataDir, $pin, $user['pin']);
    } else {
        $ok = password_verify(body_str($body, 'password'), $user['hash']);
        if ($ok && !empty($user['totp']['enabled'])) {
            // As at sign-in, an unused recovery code is taken in place of the authenticator's code (and used up),
            // so a lost phone does not mean signing out.
            $code = body_str($body, 'code');
            $step = auth_totp_check($user['totp']['secret'], $code, (int) ($user['totp']['last'] ?? 0));
            $ok = $step !== null && auth_totp_use($dataDir, $user['id'], $step);
            if (!$ok && auth_recovery_use($dataDir, $user['id'], $code)) {
                $ok = true;
                $how = 'Unlocked with a recovery code (' . count(auth_users($dataDir)[$user['id']]['recovery'] ?? []) . ' left)';
            }
        }
    }
    if (!$ok) {
        $session['fails'] = $used;
        if ($session['fails'] >= AUTH_UNLOCK_TRIES) {
            auth_session_end($dataDir, $token);
            set_session_cookie('', $days);
            auth_history_add($dataDir, $user['id'], 'Signed out after ' . AUTH_UNLOCK_TRIES . ' wrong unlock tries');
            api_fail(401, 'That was the ' . AUTH_UNLOCK_TRIES . 'th wrong try, so you have been signed out to keep the desktop safe. Sign in with your password' . (!empty($user['totp']['enabled']) ? ' and two-step code.' : '.'), ['auth' => 'signin', 'signedOut' => true]);
        }
        $left = AUTH_UNLOCK_TRIES - $session['fails'];
        api_fail(403, ($pin !== '' ? 'That PIN is not right.' : 'That password' . (!empty($user['totp']['enabled']) ? ' or code' : '') . ' is not right.') . " $left " . ($left === 1 ? 'try' : 'tries') . ' left before you are signed out.', ['triesLeft' => $left]);
    }
    $session = auth_session_update($dataDir, $token, static function (array $s): array {
        $s = ['locked' => false, 'fails' => 0] + $s;
        unset($s['lockLook']);

        return $s;
    });
    if ($session === null) {
        api_fail(401, 'You are signed out. Sign in again to carry on.', ['auth' => 'signin']);
    }
    if ($how !== null) {
        auth_history_add($dataDir, $user['id'], $how);
        $user = auth_users($dataDir)[$user['id']] ?? $user;
    }
    api_json(signed_in_answer($dataDir, $user, $session));
}

/** op=password */
function auth_op_password(string $dataDir): never
{
    $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
    [$token, , $user] = require_full($dataDir);
    refuse_while_stale($user);
    // Each change below checks the code without using it up, and uses it up only in the write that makes the
    // change: a change refused after the check keeps the code for the next try.
    $proof = confirm_identity($dataDir, $user, $body, false);
    $next = body_str($body, 'next');
    if ($problem = auth_password_problem($next, $user['name'])) {
        api_fail(400, $problem);
    }
    $keys = auth_vault_for_owner($user) ? auth_vault_keys($body) : null;
    $keyId = $keys ? vault_key_id_required($body) : null;
    $hash = auth_hash_password($next);
    update_user($dataDir, $user['id'], static function (array $u) use ($hash, $keys, $keyId): array {
        $u['hash'] = $hash;
        if ($keys) {
            $u['vault'] = array_merge($u['vault'], $keys, ['stale' => false], vault_key_checked($u, $keyId));
        }

        return $u;
    }, $proof);
    $ended = auth_sessions_end_all($dataDir, $user['id'], hash('sha256', $token));
    auth_history_add($dataDir, $user['id'], 'Password changed' . ($ended ? " (signed out of $ended other " . ($ended === 1 ? 'device)' : 'devices)') : ''));
    api_json(['ok' => true, 'endedOthers' => $ended]);
}

/** op=pin */
function auth_op_pin(string $dataDir): never
{
    $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
    [, , $user] = require_full($dataDir);
    $proof = confirm_identity($dataDir, $user, $body, false);
    $pin = $body['pin'] ?? null;
    if ($pin !== null && (!is_string($pin) || !preg_match(AUTH_PIN_RE, $pin))) {
        api_fail(400, 'A PIN is exactly 4 numbers.');
    }
    $hash = $pin === null ? null : auth_hash_pin($dataDir, (string) $pin);
    $user = update_user($dataDir, $user['id'], static function (array $u) use ($hash): array {
        $u['pin'] = $hash;

        return $u;
    }, $proof);
    auth_history_add($dataDir, $user['id'], $hash ? 'Screen PIN set' : 'Screen PIN removed');
    api_json(['ok' => true, 'user' => auth_public_user($user)]);
}

/** op=totp-begin */
function auth_op_totp_begin(string $dataDir, array $config): never
{
    $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
    [, , $user] = require_full($dataDir);
    if (!empty($user['totp']['enabled'])) {
        api_fail(409, 'Two-step sign-in is already on. Turn it off first to move it to another authenticator.');
    }
    confirm_identity($dataDir, $user, $body);
    $secret = auth_base32_encode(random_bytes(20));
    update_user($dataDir, $user['id'], static function (array $u) use ($secret): array {
        $u['totp'] = ['enabled' => false, 'secret' => $secret, 'last' => 0];

        return $u;
    });
    api_json(['secret' => $secret, 'uri' => auth_totp_uri($secret, $user['name'], (string) ($config['site_name'] ?? 'TOMLIN OS'))]);
}

/** op=totp-enable */
function auth_op_totp_enable(string $dataDir, array $config): never
{
    $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
    [$token, , $user] = require_full($dataDir);
    if (empty($user['totp']['secret']) || !empty($user['totp']['enabled'])) {
        api_fail(409, 'Start again from "Turn on two-step sign-in"; the setup was not waiting for a code.');
    }
    $step = auth_totp_check($user['totp']['secret'], body_str($body, 'code'), 0);
    if ($step === null) {
        api_fail(403, 'That code does not match. Check the authenticator is showing "' . ($config['site_name'] ?? 'TOMLIN OS') . '", then type the 6 numbers it shows now (they change every 30 seconds).');
    }
    [$plain, $stored] = auth_recovery_codes($dataDir);
    $user = update_user($dataDir, $user['id'], static function (array $u) use ($step, $stored): array {
        $u['totp']['enabled'] = true;
        $u['totp']['last'] = $step;
        $u['recovery'] = $stored;

        return $u;
    });
    // Two-step is turned on because the password alone is no longer trusted: every other device, signed in with
    // the password alone, is signed out and asked for the code too. This device stays.
    $ended = auth_sessions_end_all($dataDir, $user['id'], hash('sha256', $token));
    auth_history_add($dataDir, $user['id'], 'Two-step sign-in turned on' . ($ended ? " (signed out of $ended other " . ($ended === 1 ? 'device)' : 'devices)') : ''));
    api_json(['ok' => true, 'recovery' => $plain, 'user' => auth_public_user($user), 'endedOthers' => $ended]);
}

/** op=totp-disable */
function auth_op_totp_disable(string $dataDir): never
{
    $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
    [, , $user] = require_full($dataDir);
    if (empty($user['totp']['enabled'])) {
        api_fail(409, 'Two-step sign-in is already off.');
    }
    confirm_identity($dataDir, $user, $body);
    $user = update_user($dataDir, $user['id'], static function (array $u): array {
        $u['totp'] = null;
        $u['recovery'] = [];

        return $u;
    });
    auth_history_add($dataDir, $user['id'], 'Two-step sign-in turned off');
    api_json(['ok' => true, 'user' => auth_public_user($user)]);
}

/** op=recovery-new */
function auth_op_recovery_new(string $dataDir): never
{
    $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
    [, , $user] = require_full($dataDir);
    if (empty($user['totp']['enabled'])) {
        api_fail(409, 'Recovery codes come with two-step sign-in. Turn that on first.');
    }
    confirm_identity($dataDir, $user, $body);
    [$plain, $stored] = auth_recovery_codes($dataDir);
    $user = update_user($dataDir, $user['id'], static function (array $u) use ($stored): array {
        $u['recovery'] = $stored;

        return $u;
    });
    auth_history_add($dataDir, $user['id'], 'New recovery codes made (the old ones stopped working)');
    api_json(['ok' => true, 'recovery' => $plain, 'user' => auth_public_user($user)]);
}

/** op=recovery-key */
function auth_op_recovery_key(string $dataDir): never
{
    // A new recovery key (the old one stops working). With encryption on, the browser also re-wraps the file key with it.
    $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
    [, , $user] = require_full($dataDir);
    refuse_while_stale($user);
    $proof = confirm_identity($dataDir, $user, $body, false);
    $hash = auth_rkey_hash($dataDir, body_str($body, 'rkAuth'));
    $wrapRk = auth_vault_for_owner($user) ? auth_wrap_rk($body) : null;
    $keyId = $wrapRk !== null ? vault_key_id_required($body) : null;
    $user = update_user($dataDir, $user['id'], static function (array $u) use ($hash, $wrapRk, $keyId): array {
        $u['rkey'] = $hash;
        $u['rkeyMade'] = time();
        if ($wrapRk !== null) {
            $u['vault'] = array_merge($u['vault'], ['wrapRk' => $wrapRk], vault_key_checked($u, $keyId));
        }

        return $u;
    }, $proof);
    auth_history_add($dataDir, $user['id'], 'New recovery key made (the old one stopped working)');
    api_json(['ok' => true, 'user' => auth_public_user($user)]);
}

/** op=vault */
function auth_op_vault(string $dataDir): never
{
    // Encryption on or off. Either way starts a move ("migrating-..."): the browser rewrites every record, then says
    // it has finished. Starting a move asks for the password (and code); finishing one does not.
    // Turning encryption off carries a line for each file that only looks sealed (a key and a SHA-256, about 105
    // bytes): 6 MB holds the default 50,000 files, under PHP's usual 8 MB limit on a request.
    $body = api_body_limited(6 * 1048576, 'That is more files to check than one request can carry. Nothing was changed.');
    [, , $user] = require_full($dataDir);
    $from = (string) ($user['vault']['state'] ?? 'off');
    $to = body_str($body, 'state');
    if (!in_array($to, AUTH_VAULT_STATES, true)) {
        api_fail(400, 'That is not an encryption state.');
    }
    $allowed = ['off' => ['migrating-on'], 'migrating-on' => ['on', 'migrating-off'], 'on' => ['migrating-off'], 'migrating-off' => ['off', 'migrating-on']];
    if (!in_array($to, $allowed[$from], true)) {
        api_fail(409, "Encryption is \"$from\" here, so it cannot go to \"$to\". Reload My account and try again.");
    }
    // A new file key (wrapped for the password and a recovery key) only comes with turning encryption on from
    // "off". Sent from any other state it is a page that still showed "off" (another tab or device) pressing
    // Encrypt during a turn-off: that page has already switched to its new key and would seal files with a key
    // this server never stored, so it is refused, and the page takes the server's word instead.
    if ($from !== 'off' && (isset($body['wrapPw']) || isset($body['wrapRk']) || isset($body['rkAuth']) || isset($body['salt']) || isset($body['iter']))) {
        api_fail(409, "Encryption is \"$from\" here, not off, so a new key cannot be taken. Reload My account and try again.");
    }
    refuse_while_stale($user);
    $proof = null;
    if ($to === 'migrating-on' || $to === 'migrating-off') {
        $proof = confirm_identity($dataDir, $user, $body, false);
    }
    $vault = $user['vault'] ?? null;
    $rkey = null;
    // Turning on, the new key's public id is required and kept with its wraps (vault_key_id_required).
    $keyId = $from === 'off' ? vault_key_id_required($body) : auth_key_id($body['keyId'] ?? null);
    if ($from === 'off') {
        $vault = auth_vault_keys($body) + ['wrapRk' => auth_wrap_rk($body), 'stale' => false, 'keyId' => $keyId];
        $rkey = auth_rkey_hash($dataDir, body_str($body, 'rkAuth'));
    }
    // Under the store's lock: no save is part-way through while the state changes, so every later save is checked
    // against the new state (store.php). Finishing is refused while any file is still the old kind (one saved by
    // another page during the change), and the key is kept until then.
    $id = $user['id'];
    // Files the person's page found are plain though they start with the seal marker (store_count_unconverted).
    $plain = $to === 'off' && is_array($body['plainLookalikes'] ?? null) ? array_filter($body['plainLookalikes'], 'is_string') : [];
    [$wrong, $user] = store_locked(auth_user_store($dataDir, $id), static function () use ($dataDir, $id, $to, $vault, $rkey, $plain, $proof, $keyId): array {
        if ($to === 'on' || $to === 'off') {
            $wrong = store_count_unconverted(auth_user_store($dataDir, $id), $to === 'on', $plain);
            if ($wrong > 0) {
                return [$wrong, null];
            }
        }

        return [0, update_user($dataDir, $id, static function (array $u) use ($to, $vault, $rkey, $keyId): array {
            // Starting to decrypt, or going back to encrypting part-way through, only from the current key: a page
            // with an older one could not open the files it would be decrypting. (Read again here, under the lock:
            // a turn-on from another page that got in first is not written over either.)
            if (($to === 'migrating-off' || $to === 'migrating-on') && !auth_key_current($u, $keyId)) {
                api_fail(409, AUTH_KEY_STALE, ['vault' => true]);
            }
            $u['vault'] = $to === 'off' ? null : ['state' => $to] + $vault;
            if ($rkey !== null) {
                $u['rkey'] = $rkey;
                $u['rkeyMade'] = time();
            }

            return $u;
        }, $proof)];
    });
    if ($user === null) {
        api_fail(409, sprintf('%s still %s (saved in another window or on another device while this ran). They are being converted again.', $wrong === 1 ? 'One file is' : "$wrong files are", $to === 'on' ? 'not encrypted' : 'encrypted'), ['redo' => $wrong]);
    }
    $words = ['migrating-on' => 'Encrypting files started', 'on' => 'Files encrypted', 'migrating-off' => 'Decrypting files started', 'off' => 'Files decrypted (encryption off)'];
    auth_history_add($dataDir, $user['id'], $words[$to]);
    api_json(['ok' => true, 'user' => auth_public_user($user), 'vaultKeys' => auth_vault_for_owner($user)]);
}

/** op=vault-rewrap */
function auth_op_vault_rewrap(string $dataDir, string $ip): never
{
    // After the owner (or the server tool) set a new password, the old wrap no longer opens: the person proves the
    // recovery key and sends the file key wrapped with the password they now have.
    $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
    [, , $user] = require_full($dataDir);
    if (!auth_vault_for_owner($user)) {
        api_fail(409, 'Your files are not encrypted, so there is nothing to re-open.');
    }
    // The same brake as signing in, taken first: guesses from a signed-in session cannot run at full speed.
    $wait = auth_throttle_take($dataDir, $ip, $user['name']);
    if ($wait > 0) {
        api_fail(429, sprintf('Too many wrong tries. Wait %s, then try again.', wait_words($wait)), ['wait' => $wait]);
    }
    $proof = body_str($body, 'rkAuth');
    if (empty($user['rkey']) || !preg_match('/^[0-9a-f]{64}$/', $proof) || !hash_equals($user['rkey'], auth_rkey_hash($dataDir, $proof))) {
        // Already charged by auth_throttle_take above: counting it again would double every wrong key.
        api_fail(403, 'That recovery key does not match. Check it letter by letter (dashes and capitals do not matter).');
    }
    // The right key proves the person, as a right password does: the try is given back and the name's count cleared,
    // so their next sign-in is not asked for the picture.
    auth_throttle_refund($dataDir, $ip);
    auth_throttle_clear($dataDir, $user['name']);
    $keys = auth_vault_keys($body);
    $keyId = vault_key_id_required($body);
    $user = update_user($dataDir, $user['id'], static function (array $u) use ($keys, $keyId): array {
        $u['vault'] = array_merge($u['vault'], $keys, ['stale' => false], vault_key_checked($u, $keyId));

        return $u;
    });
    auth_history_add($dataDir, $user['id'], 'Encrypted files re-opened with the recovery key');
    api_json(['ok' => true, 'user' => auth_public_user($user), 'vaultKeys' => auth_vault_for_owner($user)]);
}

/** op=vault-abandon */
function auth_op_vault_abandon(string $dataDir): never
{
    // No password and no recovery key: the encrypted files cannot be opened. They are MOVED aside (never deleted), and
    // the person starts again with empty files and encryption off.
    $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
    [, , $user] = require_full($dataDir);
    if (!auth_vault_for_owner($user)) {
        api_fail(409, 'Your files are not encrypted.');
    }
    if (($body['confirm'] ?? '') !== 'start again') {
        api_fail(400, 'Type "start again" to confirm.');
    }
    $proof = confirm_identity($dataDir, $user, $body, false);
    // Files set aside earlier are kept (never deleted), so a cap stops this being a way round the space allowed.
    if (count(glob(auth_user_store($dataDir, $user['id']) . '/locked-*', GLOB_ONLYDIR) ?: []) >= 3) {
        api_fail(409, 'Three sets of locked files are already kept aside. Ask the owner to clear old ones from the server first.');
    }
    // The page names the key whose files it was shown as locked (its public id): a tab or device left open while
    // encryption was turned off and on again elsewhere must not set aside the files of the new key.
    $keyId = auth_key_id($body['keyId'] ?? null);
    $store = auth_user_store($dataDir, $user['id']);
    $aside = $store . '/locked-' . date('Ymd-His');
    $id = $user['id'];
    // Under the store's lock, so a save part-way through finishes before (and never lands half in) the files set
    // aside. The code is used up inside it, before the files move, so one code cannot set them aside twice, and a
    // lock held by another program for a moment (the 503 below) leaves the code unused.
    if (!store_locked($store, static function () use ($dataDir, $id, $keyId, $proof, $store, $aside): bool {
        update_user($dataDir, $id, static function (array $u) use ($keyId): array {
            if (!auth_key_current($u, $keyId)) {
                api_fail(409, 'Encryption of your files was turned off and on again in another window or on another device since this page last heard, so nothing was set aside. Reload the page, then see whether your files open.', ['vault' => true]);
            }

            return $u;
        }, $proof);

        return !is_dir($store . '/objects') || @rename($store . '/objects', $aside);
    })) {
        api_fail(500, 'The encrypted files could not be moved aside, so nothing was changed. Try again.');
    }
    // Both totals describe the files just set aside: the empty store starts from nothing (worked out again).
    @unlink($store . '/.usage');
    @unlink($store . '/.count');
    $user = update_user($dataDir, $user['id'], static function (array $u): array {
        $u['vault'] = null;

        return $u;
    });
    auth_history_add($dataDir, $user['id'], 'Started again with empty files; the encrypted ones were kept aside on the server (' . basename($aside) . ')');
    api_json(['ok' => true, 'user' => auth_public_user($user), 'vaultKeys' => null]);
}

/** op=recover-start */
function auth_op_recover_start(string $dataDir, string $ip, int $days): never
{
    // "Forgot your password?": user name + recovery key (+ two-step code when on). Braked like signing in, and the
    // same answer whichever part was wrong.
    $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
    $name = strtolower(trim(body_str($body, 'name')));
    $wait = auth_throttle_take($dataDir, $ip, $name);
    if ($wait > 0) {
        api_fail(429, sprintf('Too many wrong tries. Wait %s, then try again.', wait_words($wait)), ['wait' => $wait]);
    }
    $user = auth_find_user(auth_users($dataDir), $name);
    $proof = body_str($body, 'rkAuth');
    // The key is hashed whether the name exists or not, so the time taken does not tell which.
    $proofHash = preg_match('/^[0-9a-f]{64}$/', $proof) ? auth_rkey_hash($dataDir, $proof) : '';
    $ok = $user && !empty($user['rkey']) && $proofHash !== '' && hash_equals($user['rkey'], $proofHash);
    // The code is checked here but used up only when the new password is set (recover-finish), so a new
    // password refused there can be tried again with the same key and code.
    $codeProof = [];
    if ($ok && !empty($user['totp']['enabled'])) {
        $codeProof = auth_code_proof($dataDir, $user, body_str($body, 'code'));
        $ok = $codeProof !== null;
    }
    // As at sign-in: a switched-off account answers exactly like a name that does not exist, key right or not.
    $off = $user && !empty($user['disabled']);
    if (!$ok || $off) {
        $event = $off ? '"Forgot your password?" refused (account switched off)' : 'Wrong recovery key or code at "Forgot your password?"';
        if ($user) {
            auth_history_add($dataDir, $user['id'], $event);
        } else {
            auth_history_unknown($dataDir, $event);
        }
        api_fail(401, 'Those do not match. Check the user name and the recovery key (and, if you use two-step sign-in, the code). If you have lost the recovery key, ask the owner of this desktop to set you a new password.');
    }
    // The right key proves the person, as a right password does: the try charged to this address is given back.
    auth_throttle_refund($dataDir, $ip);
    auth_throttle_clear($dataDir, $name);
    $token = auth_session_create($dataDir, $user['id'], 'reset');
    if ($codeProof) {
        auth_session_update($dataDir, $token, static fn (array $s): array => ['proof' => $codeProof] + $s);
    }
    set_session_cookie($token, $days);
    api_json(['ok' => true, 'vaultKeys' => auth_vault_for_owner($user)]);
}

/** op=recover-finish */
function auth_op_recover_finish(string $dataDir): never
{
    $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
    $token = (string) ($_COOKIE[cookie_name()] ?? '');
    $session = $token === '' ? null : auth_session_load($dataDir, $token);
    if ($session === null || $session['stage'] !== 'reset') {
        api_fail(401, 'The reset ran out (it lasts 10 minutes). Start "Forgot your password?" again.', ['auth' => 'signin']);
    }
    $user = auth_users($dataDir)[$session['user']] ?? null;
    if ($user === null) {
        api_fail(401, 'That account is not here any more.', ['auth' => 'signin']);
    }
    $next = body_str($body, 'password');
    if ($problem = auth_password_problem($next, $user['name'])) {
        api_fail(400, $problem);
    }
    $keys = auth_vault_for_owner($user) ? auth_vault_keys($body) : null;
    $keyId = $keys ? vault_key_id_required($body) : null;
    $hash = auth_hash_password($next);
    $codeProof = is_array($session['proof'] ?? null) ? $session['proof'] : [];
    $user = update_user($dataDir, $user['id'], static function (array $u) use ($hash, $keys, $keyId, $codeProof, $dataDir, $token): array {
        // The two-step or recovery code from recover-start is used up in this same write: a code that opened
        // two resets changes the password once.
        $spent = auth_proof_spend($u, $codeProof);
        if ($spent === null) {
            auth_session_end($dataDir, $token);
            api_fail(401, 'That two-step or recovery code was used meanwhile, so the password was not changed. Start "Forgot your password?" again.', ['auth' => 'signin']);
        }
        $u = $spent;
        $u['hash'] = $hash;
        if ($keys) {
            $u['vault'] = array_merge($u['vault'], $keys, ['stale' => false], vault_key_checked($u, $keyId));
        }

        return $u;
    });
    $ended = auth_sessions_end_all($dataDir, $user['id'], hash('sha256', $token));
    $session['stage'] = 'full';
    $session['fails'] = 0;
    unset($session['proof']);
    auth_session_save($dataDir, $token, $session);
    auth_history_add($dataDir, $user['id'], 'Password reset with the recovery key' . ($ended ? " (signed out of $ended other " . ($ended === 1 ? 'device)' : 'devices)') : ''));
    api_json(signed_in_answer($dataDir, $user, $session));
}

/** op=sessions */
function auth_op_sessions(string $dataDir): never
{
    [$token, , $user] = require_full($dataDir);
    $mine = hash('sha256', $token);
    $list = [];
    foreach (auth_sessions_of($dataDir, $user['id']) as $id => $s) {
        if (($s['stage'] ?? '') !== 'full') {
            continue;
        }
        $list[] = ['id' => substr($id, 0, 12), 'current' => $id === $mine, 'created' => $s['created'], 'seen' => $s['seen'], 'ip' => $s['ip'], 'agent' => $s['agent'], 'locked' => !empty($s['locked'])];
    }
    usort($list, static fn ($a, $b) => $b['seen'] <=> $a['seen']);
    api_json(['sessions' => $list]);
}

/** op=revoke */
function auth_op_revoke(string $dataDir): never
{
    $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
    [$token, , $user] = require_full($dataDir);
    $mine = hash('sha256', $token);
    $which = body_str($body, 'id');
    $failed = 0;
    if ($which === 'others') {
        $n = auth_sessions_end_all($dataDir, $user['id'], $mine, $failed);
    } else {
        // Under the accounts lock, as in auth_sessions_end_all.
        $n = auth_locked($dataDir, static function () use ($dataDir, $user, $which, $mine): int {
            $n = 0;
            foreach (array_keys(auth_sessions_of($dataDir, $user['id'])) as $id) {
                if (strlen($which) === 12 && str_starts_with($id, $which) && $id !== $mine && @unlink(auth_dir($dataDir) . '/sessions/' . $id . '.json')) {
                    $n++;
                }
            }

            return $n;
        });
    }
    auth_history_add($dataDir, $user['id'], $n === 1 ? 'Signed out 1 other device' : "Signed out $n other devices");
    if ($failed > 0) {
        header('Retry-After: 5');
        api_fail(503, "Signed out $n other device" . ($n === 1 ? '' : 's') . ", but $failed sign-in" . ($failed === 1 ? '' : 's') . ' could not be ended or checked just now. Try again in a moment.');
    }
    api_json(['ok' => true, 'ended' => $n]);
}

/** op=history */
function auth_op_history(string $dataDir): never
{
    [, , $user] = require_full($dataDir);
    api_json(['history' => auth_history($dataDir, $user['id'])]);
}

/** The pictures one address may ask for in an hour. */
const AUTH_CAPTCHA_PER_HOUR = 60;
/**
 * The pictures one address may ask for in an hour while signing in there needs one: a brake of their own, so a burst
 * of other picture requests from a shared connection (an office, a home) never stops the people there signing in,
 * yet still a brake, since one wrong try is all it takes to need a picture.
 */
const AUTH_CAPTCHA_SIGNIN_PER_HOUR = 600;

/** True when a sign-in from this address needs the picture now (auth_captcha_needed, for any name tried from it). */
function auth_captcha_needed_here(string $dataDir, string $ip): bool
{
    if (auth_trusted_ip($ip)) {
        return false;
    }
    $key = auth_throttle_ip($ip);
    $t = auth_read_throttle(auth_dir($dataDir) . '/throttle.json');
    $now = time();
    if (count(array_filter($t['ip'][$key] ?? [], static fn ($at) => $now - $at < 900)) >= 3) {
        return true;
    }
    $tail = '|' . $key;
    foreach ($t['name'] ?? [] as $k => $n) {
        if (str_ends_with((string) $k, $tail) && is_array($n) && (int) ($n['count'] ?? 0) >= 1 && $now - (int) ($n['last'] ?? 0) < AUTH_BRAKE_FORGET) {
            return true;
        }
    }

    return false;
}

/** op=captcha */
function auth_op_captcha(string $dataDir, string $ip): never
{
    // Anyone may ask for a picture, signed in or not, so each address has a brake of its own (a person who mistypes a
    // password now and then never comes near it). Pictures a sign-in from here needs count against a brake of their
    // own, so the first brake running out never locks the people at a shared address out of signing in.
    $address = auth_throttle_ip($ip);
    $wait = auth_captcha_needed_here($dataDir, $ip)
        ? rate_take_address($dataDir, $address, 'captcha-signin', AUTH_CAPTCHA_SIGNIN_PER_HOUR, 3600)
        : rate_take_address($dataDir, $address, 'captcha', AUTH_CAPTCHA_PER_HOUR, 3600);
    if ($wait > 0) {
        api_fail(429, sprintf('Too many pictures were asked for from this address. Wait %s, then try again.', wait_words($wait)), ['wait' => $wait]);
    }
    api_json(captcha_new($dataDir, $address));
}

/** op=unlock-mail */
function auth_op_unlock_mail(string $dataDir, string $ip): never
{
    // "Email me an unlock link": sent only when this name is held from this address, the account has an unlock
    // email, and none was sent since its last sign-in (so a thousand guessers cannot flood the inbox). The
    // answer is the same whatever happened, so it tells nobody whether the name or the email exists.
    $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
    $name = strtolower(trim(body_str($body, 'name')));
    $same = ['ok' => true, 'message' => 'If this account has an unlock email and is held, a link is on its way. One is sent until the next sign-in; it works for an hour and gives 3 tries.'];
    $user = auth_name_problem($name) === null ? auth_find_user(auth_users($dataDir), $name) : null;
    $to = (string) ($user['unlockEmail'] ?? '');
    if (!$user || $to === '' || !empty($user['unlockSent']) || !empty($user['disabled']) || auth_throttle_wait($dataDir, $ip, $name) === 0) {
        // Sent the same way as the answer below (same headers, same early end), so nothing in it tells the two apart.
        auth_answer_then($same, static function (): void {
        });
    }
    // The answer goes first, and the link is made and mailed after it: sending mail can take seconds, and an answer
    // that waited for it would tell the asker, by its time alone, that this name exists and has an unlock email.
    auth_answer_then($same, static function () use ($dataDir, $user, $to): void {
        $token = rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
        update_user($dataDir, $user['id'], static function (array $u) use ($token): array {
            $u['unlock'] = ['hash' => hash('sha256', $token), 'until' => time() + AUTH_LINK_TTL, 'tries' => AUTH_LINK_TRIES];
            $u['unlockSent'] = time();

            return $u;
        });
        // The address the person used when they set the email, never the Host of this request (anyone can send any Host).
        $link = ($user['unlockBase'] ?? '') . '/#unlock=' . $token;
        auth_send_mail($to, 'Your unlock link', "Someone (you, we hope) was held after wrong passwords for the account \"{$user['name']}\".\n\nThis link gives 3 more tries, for one hour. It does not change the password:\n\n$link\n\nNot you? Do nothing: the brakes stay on, and no other link is sent until you next sign in.\n");
        auth_history_add($dataDir, $user['id'], 'Unlock link emailed');
    });
}

/**
 * Sends $body as the whole answer, ends it where the server allows, then runs $after. PHP-FPM and LiteSpeed end the
 * answer at once; elsewhere it is flushed with its length given, which a browser takes as complete. A fault in $after
 * goes to the error log only: the answer has already gone.
 */
function auth_answer_then(array $body, callable $after): never
{
    ignore_user_abort(true);
    @ini_set('zlib.output_compression', '0');
    $text = (string) json_encode($body, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    header('Content-Type: application/json');
    header('Content-Length: ' . strlen($text));
    echo $text;
    if (function_exists('fastcgi_finish_request')) {
        @fastcgi_finish_request();
    } elseif (function_exists('litespeed_finish_request')) {
        @litespeed_finish_request();
    } else {
        while (ob_get_level() > 0 && @ob_end_flush()) {
        }
        flush();
    }
    try {
        $after();
    } catch (Throwable $error) {
        error_log('auth.php: after the answer: ' . $error->getMessage());
    }
    exit;
}

/** op=unlock-link */
function auth_op_unlock_link(string $dataDir): never
{
    $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
    $token = body_str($body, 'token');
    if (preg_match('/^[A-Za-z0-9_-]{43}$/D', $token)) {
        $hash = hash('sha256', $token);
        foreach (auth_users($dataDir) as $u) {
            $l = $u['unlock'] ?? null;
            if (is_array($l) && hash_equals((string) $l['hash'], $hash) && auth_until_live($l['until'] ?? 0, AUTH_LINK_TTL) && ($l['tries'] ?? 0) > 0) {
                api_json(['ok' => true, 'name' => $u['name'], 'tries' => (int) $l['tries']]);
            }
        }
    }
    api_fail(400, 'This unlock link has run out (it works for an hour, for 3 tries) or was already used.');
}

/** op=unlock-email */
function auth_op_unlock_email(string $dataDir): never
{
    $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
    [, , $user] = require_full($dataDir);
    $proof = confirm_identity($dataDir, $user, $body, false);
    $email = trim(body_str($body, 'email'));
    if ($email !== '' && (strlen($email) > 254 || preg_match('/[\r\n,;]/', $email) || !filter_var($email, FILTER_VALIDATE_EMAIL))) {
        api_fail(400, 'That does not look like an email address. Check it and try again.');
    }
    // Where the link in the email will point: this desktop's own address, as the signed-in person reached it.
    $base = (api_https() ? 'https://' : 'http://') . (string) ($_SERVER['HTTP_HOST'] ?? '');
    $user = update_user($dataDir, $user['id'], static function (array $u) use ($email, $base): array {
        if ($email === '') {
            unset($u['unlockEmail'], $u['unlockBase']);
        } else {
            $u['unlockEmail'] = $email;
            $u['unlockBase'] = $base;
        }

        return $u;
    }, $proof);
    auth_history_add($dataDir, $user['id'], $email === '' ? 'Unlock email removed' : 'Unlock email set');
    api_json(['ok' => true, 'user' => auth_public_user($user)]);
}

/** op=site-front */
function auth_op_site_front(string $dataDir): never
{
    $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
    [, , $user] = require_full($dataDir);
    if (empty($user['admin'])) {
        api_fail(403, 'Only the owner of this desktop can choose what the site shows before sign-in.');
    }
    $front = body_str($body, 'front');
    if (!in_array($front, AUTH_FRONTS, true)) {
        api_fail(400, 'Choose the Reader or the sign-in page.');
    }
    auth_save_front($dataDir, $front);
    auth_history_add($dataDir, $user['id'], $front === 'reader' ? 'Front page set to the Reader' : 'Front page set to the sign-in');
    api_json(['ok' => true, 'front' => $front]);
}

/** op=users */
function auth_op_users(string $dataDir): never
{
    [, , $user] = require_full($dataDir);
    require_admin($user);
    api_json(['users' => array_values(array_map('auth_public_user', auth_users($dataDir)))]);
}

/** op=user-create */
function auth_op_user_create(string $dataDir): never
{
    // {name, display, next}: the new person's first password is 'next'; 'password' (and 'code') are the owner's.
    $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
    [, , $me] = require_full($dataDir);
    require_admin($me);
    $name = strtolower(trim(body_str($body, 'name')));
    $password = body_str($body, 'next');
    if ($problem = auth_name_problem($name)) {
        api_fail(400, $problem);
    }
    if ($problem = auth_password_problem($password, $name)) {
        api_fail(400, $problem);
    }
    // Adding a person gives someone a way in: the owner's own password (and code) first, so someone at the
    // owner's unlocked, unattended desktop cannot do it.
    $proof = confirm_identity($dataDir, $me, $body, false);
    $display = trim(body_str($body, 'display'));
    $meId = $me['id'];
    $hash = auth_hash_password($password);
    $user = auth_locked($dataDir, static function () use ($dataDir, $name, $display, $hash, $proof, $meId): array {
        $users = auth_users($dataDir);
        if (auth_find_user($users, $name)) {
            api_fail(409, "There is already someone called \"$name\" here. Choose another user name.");
        }
        $max = (int) (api_config()['max_users'] ?? 10);
        if (count($users) >= $max) {
            api_fail(409, "This desktop holds up to $max people (max_users in server/config.php).");
        }
        $spent = isset($users[$meId]) ? auth_proof_spend($users[$meId], $proof) : null;
        if ($spent === null) {
            api_fail(403, AUTH_CODE_USED);
        }
        $users[$meId] = $spent;
        $id = auth_new_user_id();
        $users[$id] = ['id' => $id, 'name' => $name, 'display' => auth_cut($display !== '' ? $display : $name, 60), 'hash' => $hash, 'admin' => false, 'created' => time(), 'totp' => null, 'recovery' => [], 'pin' => null];
        auth_save_users($dataDir, $users);

        return $users[$id];
    });
    auth_history_add($dataDir, $user['id'], 'Account created by ' . $me['name']);
    api_json(['ok' => true, 'user' => auth_public_user($user)]);
}

/** op=user-delete */
function auth_op_user_delete(string $dataDir): never
{
    // {id, password, code}: takes a person off this desktop, which frees their place under max_users and their
    // user name. Their files and sign-in history are left on the server as they are (data/users/<id>); nothing
    // of theirs is deleted here. The owner's own password (and code) first, as for the other changes below.
    $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
    [, , $me] = require_full($dataDir);
    require_admin($me);
    $id = body_str($body, 'id');
    if ($id === $me['id']) {
        api_fail(400, 'You cannot remove your own account.');
    }
    $proof = confirm_identity($dataDir, $me, $body, false);
    $meId = $me['id'];
    $gone = auth_locked($dataDir, static function () use ($dataDir, $id, $proof, $meId): array {
        $users = auth_users($dataDir);
        if (!isset($users[$id])) {
            api_fail(404, 'That person is not on this desktop any more.');
        }
        if (!empty($users[$id]['admin'])) {
            api_fail(400, 'The owner of this desktop cannot be removed.');
        }
        $spent = isset($users[$meId]) ? auth_proof_spend($users[$meId], $proof) : null;
        if ($spent === null) {
            api_fail(403, AUTH_CODE_USED);
        }
        $users[$meId] = $spent;
        $gone = $users[$id];
        unset($users[$id]);
        auth_save_users($dataDir, $users);
        auth_sessions_end_all($dataDir, $id);

        return $gone;
    });
    auth_history_add($dataDir, $id, 'Account removed by ' . $me['name']);
    api_json(['ok' => true, 'removed' => auth_public_user($gone)]);
}

/** op=user-password op=user-disable op=user-2fa-off */
function auth_op_user_change(string $dataDir, string $op): never
{
    $body = api_body_limited(API_SMALL_BODY, API_SMALL_TOO_BIG);
    [, , $me] = require_full($dataDir);
    require_admin($me);
    $id = body_str($body, 'id');
    if ($id === $me['id']) {
        api_fail(400, 'Change your own account under My account, not here.');
    }
    // Setting someone's password or turning off their two-step opens their account, and switching an account off
    // or on decides who gets in: the owner's own password (and code) first, so someone at the owner's unlocked,
    // unattended desktop cannot do it.
    $proof = confirm_identity($dataDir, $me, $body, false);
    $meId = $me['id'];
    if ($op === 'user-password') {
        $target = auth_users($dataDir)[$id] ?? null;
        $password = body_str($body, 'next');
        if ($target && ($problem = auth_password_problem($password, $target['name']))) {
            api_fail(400, $problem);
        }
        $hash = auth_hash_password($password);
        $user = update_user($dataDir, $id, static function (array $u) use ($hash): array {
            $u['hash'] = $hash;
            if (($u['vault']['state'] ?? 'off') !== 'off') {
                $u['vault']['stale'] = true;
            }

            return $u;
        }, $proof, $meId);
        $event = 'Password set by '. $me['name'] . (($user['vault']['state'] ?? 'off') !== 'off' ? ' (the recovery key is needed to open the encrypted files)' : '');
    } elseif ($op === 'user-disable') {
        $off = !empty($body['disabled']);
        $user = update_user($dataDir, $id, static fn (array $u): array => ['disabled' => $off] + $u, $proof, $meId);
        $event = ($off ? 'Account switched off by ' : 'Account switched on by ') . $me['name'];
    } else {
        $user = update_user($dataDir, $id, static function (array $u): array {
            $u['totp'] = null;
            $u['recovery'] = [];

            return $u;
        }, $proof, $meId);
        $event = 'Two-step sign-in turned off by ' . $me['name'];
    }
    $ended = auth_sessions_end_all($dataDir, $id);
    auth_history_add($dataDir, $id, $event . ($ended ? " (signed out of $ended " . ($ended === 1 ? 'device)' : 'devices)') : ''));
    api_json(['ok' => true, 'user' => auth_public_user($user)]);
}

$ip = (string) ($_SERVER['REMOTE_ADDR'] ?? '');
$days = (int) ($config['session_days'] ?? 30);
$ops = [
    'status' => static fn () => auth_op_status($dataDir),
    'setup' => static fn () => auth_op_setup($dataDir, $ip, $days),
    'login' => static fn () => auth_op_login($dataDir, $ip, $days),
    'code' => static fn () => auth_op_code($dataDir, $ip, $days),
    'logout' => static fn () => auth_op_logout($dataDir, $days),
    'lock' => static fn () => auth_op_lock($dataDir),
    'unlock' => static fn () => auth_op_unlock($dataDir, $days),
    'password' => static fn () => auth_op_password($dataDir),
    'pin' => static fn () => auth_op_pin($dataDir),
    'totp-begin' => static fn () => auth_op_totp_begin($dataDir, $config),
    'totp-enable' => static fn () => auth_op_totp_enable($dataDir, $config),
    'totp-disable' => static fn () => auth_op_totp_disable($dataDir),
    'recovery-new' => static fn () => auth_op_recovery_new($dataDir),
    'recovery-key' => static fn () => auth_op_recovery_key($dataDir),
    'vault' => static fn () => auth_op_vault($dataDir),
    'vault-rewrap' => static fn () => auth_op_vault_rewrap($dataDir, $ip),
    'vault-abandon' => static fn () => auth_op_vault_abandon($dataDir),
    'recover-start' => static fn () => auth_op_recover_start($dataDir, $ip, $days),
    'recover-finish' => static fn () => auth_op_recover_finish($dataDir),
    'sessions' => static fn () => auth_op_sessions($dataDir),
    'revoke' => static fn () => auth_op_revoke($dataDir),
    'history' => static fn () => auth_op_history($dataDir),
    'captcha' => static fn () => auth_op_captcha($dataDir, $ip),
    'unlock-mail' => static fn () => auth_op_unlock_mail($dataDir, $ip),
    'unlock-link' => static fn () => auth_op_unlock_link($dataDir),
    'unlock-email' => static fn () => auth_op_unlock_email($dataDir),
    'site-front' => static fn () => auth_op_site_front($dataDir),
    'users' => static fn () => auth_op_users($dataDir),
    'user-create' => static fn () => auth_op_user_create($dataDir),
    'user-delete' => static fn () => auth_op_user_delete($dataDir),
    'user-password' => static fn () => auth_op_user_change($dataDir, $op),
    'user-disable' => static fn () => auth_op_user_change($dataDir, $op),
    'user-2fa-off' => static fn () => auth_op_user_change($dataDir, $op),
];

try {
    if (!isset($ops[$op])) {
        api_fail(404, 'The accounts service has no operation by that name.');
    }
    $ops[$op]();
} catch (InvalidArgumentException $bad) {
    api_fail(400, 'The desktop sent a request the server could not read: ' . $bad->getMessage() . '.');
} catch (AuthFileUnreadable $busy) {
    error_log('auth.php: ' . $busy->getMessage());
    header('Retry-After: 5');
    api_fail(503, 'The server could not read its files just now. Try again in a moment; nothing was changed.');
} catch (StoreUnreadable $busy) {
    // The person's store lock (encryption on or off, starting again with empty files) held open by another program for a
    // moment (a virus scanner, a backup): "try again", not a fault. Each of those takes the lock before it writes anything.
    error_log('auth.php: ' . $busy->getMessage());
    header('Retry-After: 5');
    api_fail(503, 'The server could not make this change just now (another program may have one of your files open). Try again in a moment; nothing was changed.');
} catch (AuthUsersDamaged) {
    // Never "nobody is set up yet": the first-owner set-up stays closed, and the file is left as it is to be mended.
    api_fail(500, 'The server\'s list of accounts (accounts/users.json in its data folder) is damaged, and there is no good copy of it to put back, so nobody can sign in. The owner of this server can put back users.json from a backup. Nothing was changed.', ['damaged' => true]);
} catch (Throwable $error) {
    error_log('auth.php: ' . $error->getMessage());
    api_fail(500, 'The accounts service could not finish (the reason is in the server error log). Nothing was changed; try again.');
}
