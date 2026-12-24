<?php
// "Your own Claude key" (Settings > AI, used in Chat > Agents). Claude only, through Anthropic's official PHP library: no custom or
// community code between a person's key and the AI.
//
// - Each person's key is kept on this server, sealed (AES-256-GCM with a key of its own in the accounts folder, bound
//   to the person's id), and never sent back to a browser: only its last four characters are shown.
// - Spending: a monthly cap each person sets. Before a request, the MOST it could cost is set aside against the cap;
//   when it ends, what it did cost is booked instead. Two requests at once cannot both slip under the cap.
// - The cost log keeps the time, model, tokens and cost of each request; never what was said.
declare(strict_types=1);

require_once __DIR__ . '/../vendor/autoload.php';

/**
 * The most tokens a text can have run to, for when no final count comes: a token for every 2 bytes, or one for every
 * Chinese, Japanese or Korean letter, whichever is more (the same measure as the cost reserve, never an undercount).
 */
function ai_tokens_at_most(string $t): int
{
    $cjk = @preg_match_all('/[\x{1100}-\x{11FF}\x{2E80}-\x{A4CF}\x{AC00}-\x{D7AF}\x{F900}-\x{FAFF}\x{FE30}-\x{FE4F}\x{FF00}-\x{FFEF}\x{20000}-\x{3FFFF}]/u', $t);

    return max(intdiv(strlen($t) + 1, 2), is_int($cjk) ? $cjk : 0);
}

/**
 * The models offered, with Anthropic's list prices in US dollars per million tokens (checked September 2026 on
 * platform.claude.com/docs/en/about-claude/pricing). Cache reads cost 0.1x input and 5-minute cache writes 1.25x.
 */
const AI_MODELS = [
    'claude-opus-5' => ['name' => 'Claude Opus 5', 'in' => 5.0, 'out' => 25.0, 'note' => 'the most capable'],
    'claude-sonnet-5' => ['name' => 'Claude Sonnet 5', 'in' => 2.0, 'out' => 10.0, 'note' => 'fast and capable, lower cost'],
    'claude-haiku-4-5' => ['name' => 'Claude Haiku 4.5', 'in' => 1.0, 'out' => 5.0, 'note' => 'quickest and cheapest, for simple jobs'],
];
const AI_DEFAULT_MODEL = 'claude-opus-5';
/** The longest answer asked for (tokens). Also what the cap check assumes an answer could use. */
const AI_MAX_OUTPUT = 8000;
/** The most text one request may carry (letters, all messages together): about 100,000 tokens. */
const AI_MAX_INPUT_CHARS = 400000;
const AI_DEFAULT_CAP_CENTS = 500;
const AI_MAX_CAP_CENTS = 100000;
/**
 * A set-aside older than this belongs to a request that died without booking (the host killed the script mid-answer,
 * after the AI had charged for it). It is NOT released: it stays counted against the cap as "unbooked", at the most the
 * request could have cost, since nobody knows what it did cost. Released, a host that kills long answers would let the
 * cap be passed again and again.
 */
const AI_RESERVE_TTL = 900;

/**
 * Whether a set-aside belongs to a request that died without booking: made AI_RESERVE_TTL or more ago, or dated that far
 * ahead of now, where no running request can be (the clock ran fast when it was made, then was put right). Either way
 * it stays counted at the most its request could have cost, and is shown in the month's spending as unbooked: dated
 * ahead and never counted as died, it blocked questions for days while the spending shown was $0 (AI4-P1-8).
 */
function ai_reserve_died(array $r, int $now): bool
{
    $at = (int) ($r['at'] ?? 0);

    return $now - $at >= AI_RESERVE_TTL || $at - $now >= AI_RESERVE_TTL;
}
/**
 * The most any cost figure is taken as, in millionths of a dollar (about 4.6 million million dollars): far past any cap,
 * and two of them still add up without passing the largest whole number. A cost worked out past it is held at it, so
 * it can never wrap round below zero and so read as nothing.
 */
const AI_COST_CEILING = PHP_INT_MAX >> 1;
/** The most tokens one reported count is taken as. A count past it is nonsense from a provider fault, and is held at it. */
const AI_TOKENS_MAX = 1_000_000_000_000;

/** A cost worked out in floating point, as whole millionths: rounded up and held at AI_COST_CEILING. A figure that is not a number, or below nothing, counts as the ceiling: never as nothing. */
function ai_micro_ceil(float $v): int
{
    if (is_nan($v) || $v < 0 || $v >= AI_COST_CEILING) {
        return AI_COST_CEILING;
    }

    return min(AI_COST_CEILING, (int) ceil($v));
}

/** A cost figure read back from a book or its day log: a whole number from 0 up, held at the ceiling. Anything else (damage) counts as the ceiling. */
function ai_micro_of(mixed $v): int
{
    if (is_int($v)) {
        return $v < 0 ? AI_COST_CEILING : min($v, AI_COST_CEILING);
    }

    return is_float($v) ? ai_micro_ceil($v) : AI_COST_CEILING;
}

/** Two costs added, held at the ceiling (never wrapping round). */
function ai_micro_add(int $a, int $b): int
{
    return (int) min(AI_COST_CEILING, max(0, $a) + max(0, $b));
}

/**
 * A token count as a provider reported it: a whole number from 0 up, held at AI_TOKENS_MAX. Null when it is below
 * nothing or not a number: the caller passes -1 on, so that the cost cannot be worked out and is booked at the most the
 * request could cost (see ai_book), never as nothing.
 */
function ai_tokens(mixed $v): ?int
{
    if (is_int($v)) {
        return $v < 0 ? null : min($v, AI_TOKENS_MAX);
    }
    if (is_float($v) || (is_string($v) && is_numeric($v))) {
        $f = (float) $v;

        return is_finite($f) && $f >= 0 ? (int) min(ceil($f), (float) AI_TOKENS_MAX) : null;
    }

    return null;
}

/** A cost book that is there but damaged: the message is plain words for the person, with the way out. */
final class AiBookDamaged extends RuntimeException
{
}

/**
 * For the AI request scripts: a damaged cost book is answered in words (409) rather than an empty 500. Anything else
 * goes on as an uncaught error would: logged, and a 500.
 */
function ai_answer_damaged_books(): void
{
    set_exception_handler(static function (Throwable $e): void {
        if ($e instanceof AiBookDamaged) {
            if (headers_sent()) {
                echo json_encode(['error' => $e->getMessage()]), "\n";
                exit;
            }
            api_fail(409, $e->getMessage());
        }
        error_log('PHP Fatal error:  Uncaught ' . $e);
        if (!headers_sent()) {
            http_response_code(500);
        } else {
            // Part-way through a streamed answer: it still ends in words, never by simply stopping (AI4-P1-9).
            echo json_encode(['error' => 'Something went wrong on the server before the answer was finished. The part that came is shown; try again in a minute.']), "\n";
        }
    });
}

/** How long a cost book held by another program is waited for at the end of an answer, in seconds. */
const AI_BOOK_WAIT = 8.0;

/** Said at the end of an answer whose cost could not be written in the cost book, however long it was waited for. */
const AI_BOOK_HELD_WORDS = 'The answer came, but its cost could not be written in your cost book just now (another program on the server is holding the file). Until it can be, this question counts against your monthly limit at the most it could have cost.';

/**
 * ai_book at the end of an answer that was sent. A cost book held for a moment by another program (a backup, a virus
 * check) is tried again for up to AI_BOOK_WAIT seconds, rather than ending the answer with no word (AI4-P1-9). Null when
 * it still cannot be read: nothing is booked, so the set-aside stays, counted at the most the question could have cost,
 * and the figure is written to the server's log (numbers only).
 */
function ai_book_after(string $dataDir, string $userId, string $reserveId, array $entry, string $book = 'cost'): ?int
{
    $until = microtime(true) + AI_BOOK_WAIT;
    for (;;) {
        try {
            return ai_book($dataDir, $userId, $reserveId, $entry, null, $book);
        } catch (JsonFileUnreadable) {
            if (microtime(true) >= $until) {
                error_log(sprintf('TOMLIN OS: a cost could not be booked, its %s book held by another program: %s millionths of a dollar, %s in, %s out; the set-aside %s stays counted', $book, var_export($entry['cost'] ?? null, true), var_export($entry['in'] ?? null, true), var_export($entry['out'] ?? null, true), $reserveId));

                return null;
            }
            usleep(250000);
        }
    }
}

/** The month's spending in a book for the closing line of an answer, or null when the book cannot be read just now. */
function ai_spent_now(string $dataDir, string $userId, string $book = 'cost'): ?int
{
    try {
        return ai_ledger_total(ai_ledger_read($dataDir, $userId, ai_month(), $book));
    } catch (JsonFileUnreadable) {
        return null;
    }
}

/** The folder for the people's AI settings and cost logs. */
function ai_dir(string $dataDir): string
{
    $dir = auth_dir($dataDir) . '/ai';
    if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) {
        throw new RuntimeException('the AI settings folder cannot be created');
    }

    return $dir;
}

function ai_user_file(string $dataDir, string $userId, string $what): string
{
    if (!preg_match('/^[A-Za-z0-9_-]{1,64}$/', $userId)) {
        throw new RuntimeException('a person id is not in the expected form');
    }

    return ai_dir($dataDir) . '/' . $userId . '-' . $what . '.json';
}

/** The AI sealing key is there but cannot be read just now: "try again", never "make a new one". */
final class AiSealKeyUnreadable extends JsonFileUnreadable
{
}

/** The AI sealing key is damaged: refused, never replaced (a backup puts it back). */
final class AiSealKeyDamaged extends RuntimeException
{
}

/** The status and words for a sealing key that could not be used (ai_seal_key's two refusals). */
function ai_seal_key_answer(AiSealKeyUnreadable|AiSealKeyDamaged $e): array
{
    return $e instanceof AiSealKeyUnreadable
        ? [503, 'This server could not read one of its own files just now. Try again in a minute.']
        : [500, 'This server\'s key for saved AI keys is damaged, so no saved key can be opened. The owner puts back data/accounts/ai-seal.key from a backup; making a new one would lock every saved key for good.'];
}

/**
 * The server's own sealing key for API keys, made once and never replaced, like the accounts pepper (auth_pepper): every
 * person's saved Anthropic and OpenRouter key opens only with it. One that is there but cannot be read just now (held by
 * a scanner or a backup) is "try again"; a damaged one is refused with words. Before, both were taken as "none yet" and a
 * new key was written over it, so every saved key stopped opening.
 */
function ai_seal_key(string $dataDir): string
{
    $path = auth_dir($dataDir) . '/ai-seal.key';
    // The key as kept, or null when there is none yet.
    $read = static function () use ($path): ?string {
        clearstatcache(true, $path);
        if (!file_exists($path)) {
            return null;
        }
        $raw = @file_get_contents($path);
        if ($raw === false) {
            throw new AiSealKeyUnreadable('the AI sealing key (data/accounts/ai-seal.key) cannot be read just now: try again. It must never be replaced: every saved AI key depends on it');
        }
        // A line ending added by an editor is allowed.
        $hex = trim($raw);
        if (!preg_match('/^[0-9a-fA-F]{64}$/D', $hex)) {
            throw new AiSealKeyDamaged('the AI sealing key (data/accounts/ai-seal.key) is damaged: put back the copy from a backup. It must never be replaced: every saved AI key depends on it');
        }

        return (string) hex2bin($hex);
    };
    $key = $read();
    if ($key !== null) {
        return $key;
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
            throw new RuntimeException('the AI sealing key cannot be written');
        }
        $ok = fwrite($fh, bin2hex($fresh)) === 64 && fflush($fh);
        fclose($fh);
        if (!$ok) {
            @unlink($path);
            throw new RuntimeException('the AI sealing key cannot be written');
        }
        @chmod($path, 0600);

        return $fresh;
    });
}

function ai_seal(string $dataDir, string $userId, string $plain): string
{
    $iv = random_bytes(12);
    $tag = '';
    $sealed = openssl_encrypt($plain, 'aes-256-gcm', ai_seal_key($dataDir), OPENSSL_RAW_DATA, $iv, $tag, 'tomlinos-ai:' . $userId, 16);
    if ($sealed === false) {
        throw new RuntimeException('the key could not be sealed');
    }

    return base64_encode($iv . $tag . $sealed);
}

/** The key, or null when the sealed text is damaged, belongs to someone else, or the sealing key changed. */
function ai_open(string $dataDir, string $userId, string $sealed): ?string
{
    $raw = base64_decode($sealed, true);
    if ($raw === false || strlen($raw) < 29) {
        return null;
    }
    $plain = openssl_decrypt(substr($raw, 28), 'aes-256-gcm', ai_seal_key($dataDir), OPENSSL_RAW_DATA, substr($raw, 0, 12), substr($raw, 12, 16), 'tomlinos-ai:' . $userId);

    return $plain === false ? null : $plain;
}

/** What an Anthropic API key looks like. Checked before it is ever sent anywhere. */
function ai_key_shape_ok(string $key): bool
{
    return (bool) preg_match('/^sk-ant-[A-Za-z0-9_-]{20,300}$/', $key);
}

/** @return array{key: ?string, hint: string, model: string, cap: int, saved: int} (cap in cents; key still sealed) */
function ai_settings(string $dataDir, string $userId): array
{
    $s = auth_read_json(ai_user_file($dataDir, $userId, 'settings'), []);
    $model = (string) ($s['model'] ?? '');

    return [
        'key' => is_string($s['key'] ?? null) ? $s['key'] : null,
        'hint' => (string) ($s['hint'] ?? ''),
        'model' => isset(AI_MODELS[$model]) ? $model : AI_DEFAULT_MODEL,
        'cap' => max(0, min(AI_MAX_CAP_CENTS, (int) ($s['cap'] ?? AI_DEFAULT_CAP_CENTS))),
        'saved' => (int) ($s['saved'] ?? 0),
    ];
}

function ai_save_settings(string $dataDir, string $userId, array $s): void
{
    auth_write_json(ai_user_file($dataDir, $userId, 'settings'), $s);
    @chmod(ai_user_file($dataDir, $userId, 'settings'), 0600);
}

/**
 * Cost in millionths of a dollar (whole numbers: no rounding drift in the totals), worked out in floating point and held
 * at AI_COST_CEILING. -1 when a count is below nothing (one that could not be read): ai_book books that at the most the
 * request could cost.
 */
function ai_cost_micro(string $model, int $in, int $out, int $cacheWrite = 0, int $cacheRead = 0): int
{
    if ($in < 0 || $out < 0 || $cacheWrite < 0 || $cacheRead < 0) {
        return -1;
    }
    $p = AI_MODELS[$model] ?? AI_MODELS[AI_DEFAULT_MODEL];

    return ai_micro_ceil((float) $in * $p['in'] + (float) $out * $p['out'] + (float) $cacheWrite * $p['in'] * 1.25 + (float) $cacheRead * $p['in'] * 0.1);
}

/**
 * The most a request could cost: input counted generously, a token for every 2 bytes (English runs about 4 letters a
 * token; Chinese, Japanese and Korean about one letter, 3 bytes, a token), plus a full answer.
 */
function ai_worst_micro(string $model, int $inputBytes): int
{
    return ai_cost_micro($model, intdiv($inputBytes, 2) + 200, AI_MAX_OUTPUT);
}

function ai_month(?int $now = null): string
{
    return gmdate('Y-m', $now ?? time());
}

/**
 * A cost book's day log: the same name ending in .log, one line added per set-aside ("r"), per booking ("b") and per
 * set-aside taken out to be booked in the next month ("x"), never rewritten. Adding a line cannot damage the lines
 * before it, so a damaged book can be rebuilt from it (ai_ledger_rebuild).
 */
function ai_ledger_log_path(string $bookPath): string
{
    return preg_replace('/\.json$/', '', $bookPath) . '.log';
}

/** Adds one line to a book's day log. A line that cannot be added is logged and passed over: the book still holds it. */
function ai_ledger_log(string $bookPath, array $line): void
{
    $text = json_encode($line, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    if ($text === false || @file_put_contents(ai_ledger_log_path($bookPath), $text . "\n", FILE_APPEND | LOCK_EX) === false) {
        error_log('TOMLIN OS: a line could not be added to a cost day log (' . basename($bookPath) . ')');
    }
}

/**
 * A book rebuilt from its day log, or null when there is no log. Spent is the sum of every booking; a set-aside with no
 * booking stays set aside (and counts against the cap as one that died, once past its time). A line that does not read
 * whole (the last one, cut short by a power cut) is passed over. A figure in a line that is not a whole number from 0
 * up counts as the most any cost can be. Null too when the log holds lines but not one of them reads: it proves nothing.
 */
function ai_ledger_rebuild(string $bookPath, ?int $now = null): ?array
{
    $now ??= time();
    $log = ai_ledger_log_path($bookPath);
    if (!is_file($log)) {
        return null;
    }
    $lines = @file($log, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);
    if ($lines === false) {
        return null;
    }
    $l = ['spent' => 0, 'reserved' => [], 'log' => []];
    $read = 0;
    foreach ($lines as $line) {
        $x = json_decode($line, true);
        if (!is_array($x)) {
            continue;
        }
        if (isset($x['r']) && is_string($x['r'])) {
            $l['reserved'][$x['r']] = ['m' => ai_micro_of($x['m'] ?? null), 'at' => (int) ($x['at'] ?? 0)];
            $read++;
        } elseif (isset($x['x']) && is_string($x['x'])) {
            // A set-aside taken out here and booked in the next month (a request that ran over midnight on the last day).
            unset($l['reserved'][$x['x']]);
            $read++;
        } elseif (isset($x['b']) && is_string($x['b'])) {
            unset($l['reserved'][$x['b']]);
            $entry = $x;
            unset($entry['b']);
            $entry['cost'] = ai_micro_of($entry['cost'] ?? null);
            $l['spent'] = ai_micro_add($l['spent'], $entry['cost']);
            $l['log'][] = $entry;
            $read++;
        }
    }
    if ($read === 0 && $lines !== []) {
        return null;
    }
    foreach ($l['reserved'] as $id => $r) {
        if (ai_reserve_died($r, $now)) {
            $l['reserved'][$id]['unbooked'] = true;
        }
    }
    $l['log'] = array_slice($l['log'], -3000);

    return $l;
}

/**
 * One service's cost book for a month (`$book`: "cost" for Claude, "or-cost" for OpenRouter; each has its own cap).
 * 'unbooked' is the sum of the set-asides whose requests died without booking: counted against the cap with 'spent'.
 * @return array{spent: int, unbooked: int, reserved: array<string, array{m: int, at: int, unbooked?: bool}>, log: list<array>}
 */
function ai_ledger_read(string $dataDir, string $userId, string $month, string $book = 'cost', ?int $now = null): array
{
    $now ??= time();
    $path = ai_user_file($dataDir, $userId, $book . '-' . $month);
    $l = null;
    try {
        $l = json_read_strict($path, null);
        if ($l !== null && !ai_ledger_shape_ok($l)) {
            // Valid JSON of the wrong shape ([], a figure that is not a whole number, a total below nothing) is damage
            // too: read as it stands it would be $0 spent.
            throw new JsonFileDamaged('a cost book is damaged (' . basename($path) . ')');
        }
    } catch (JsonFileUnreadable) {
        throw new AuthFileUnreadable('an accounts file cannot be read just now (' . basename($path) . ')');
    } catch (JsonFileDamaged) {
        // Never read as empty: that would set the month's spending back to $0 and lift the cap. A copy is kept for the
        // owner and the book is rebuilt from its day log (see ai_ledger_log); the next booking writes the rebuilt book
        // over the damaged one. With no log that reads, nothing is sent until the book is mended.
        ai_ledger_keep_copy($path);
        $l = ai_ledger_rebuild($path, $now);
        if ($l === null) {
            throw new AiBookDamaged(sprintf('This month\'s %s cost book on the server is damaged, and its day log cannot rebuild it, so your monthly limit cannot be checked and nothing is sent. The server\'s owner can mend the file accounts/ai/%s in the data folder, or move it and %s aside together (this month\'s spending then starts again from $0).', $book === 'cost' ? 'Claude' : 'OpenRouter', basename($path), basename(ai_ledger_log_path($path))));
        }
        error_log('TOMLIN OS: a damaged cost book (' . basename($path) . ') was rebuilt from its day log');
    }
    if ($l === null) {
        // No book: a new month, or one deleted or moved aside. Its day log, when there is one, still proves what was
        // spent, so a book that went missing never reads as $0.
        $l = is_file(ai_ledger_log_path($path)) ? ai_ledger_rebuild($path, $now) : ['spent' => 0];
        if ($l === null) {
            throw new AiBookDamaged(sprintf('This month\'s %s cost book on the server is missing and its day log %s cannot be read, so your monthly limit cannot be checked and nothing is sent. The server\'s owner can mend or move aside the day log in accounts/ai in the data folder (this month\'s spending then starts again from $0).', $book === 'cost' ? 'Claude' : 'OpenRouter', basename(ai_ledger_log_path($path))));
        }
    }
    $reserved = is_array($l['reserved'] ?? null) ? $l['reserved'] : [];
    // One that died is counted as unbooked from the moment it can be told, not only once a later question marks it.
    foreach ($reserved as $id => $r) {
        if (is_array($r) && empty($r['unbooked']) && ai_reserve_died($r, $now)) {
            $reserved[$id]['unbooked'] = true;
        }
    }
    $unbooked = ai_micro_of(array_sum(array_map(static fn (array $r): int => !empty($r['unbooked']) ? ai_micro_of($r['m']) : 0, $reserved)));

    $log = array_values(array_filter(is_array($l['log'] ?? null) ? $l['log'] : [], 'is_array'));

    return ['spent' => ai_micro_of($l['spent']), 'unbooked' => $unbooked, 'reserved' => $reserved, 'log' => $log, 'over' => ai_ledger_over($log)];
}

/**
 * The last reply this month whose reported cost was above the most it could cost (its set-aside), or null. Such a reply
 * is booked in full (the service bills what it reports), and the month then counts as at its cap: no more questions are
 * taken until next month. Worked out from the log on each reading, never stored on its own.
 * @return array{at: int, model: string, cost: int, most: int}|null
 */
function ai_ledger_over(array $log): ?array
{
    for ($i = count($log) - 1; $i >= 0; $i--) {
        $e = $log[$i];
        if (is_int($e['most'] ?? null) && is_int($e['cost'] ?? null) && $e['cost'] > $e['most']) {
            return ['at' => (int) ($e['at'] ?? 0), 'model' => (string) ($e['model'] ?? ''), 'cost' => $e['cost'], 'most' => $e['most']];
        }
    }

    return null;
}

/** The words for a month stopped by a reply reported above the most it could cost (see ai_ledger_over). */
function ai_over_words(array $over, string $modelName): string
{
    return sprintf('No more questions are sent this month: on %s a reply from %s was reported to cost $%.2f, more than the most it could cost ($%.2f). It was booked in full, as the service bills it, and the month counts as at its limit until next month.', gmdate('j M Y', $over['at']), $modelName, $over['cost'] / 1e6, $over['most'] / 1e6);
}

/**
 * Whether a cost book read from disk has the shape the server writes: "spent" a whole number from 0 up; "reserved",
 * when there, a set of set-asides each with a whole "m" from 0 up and a whole "at"; "log", when there, a list.
 */
function ai_ledger_shape_ok(mixed $l): bool
{
    if (!is_array($l) || !is_int($l['spent'] ?? null) || $l['spent'] < 0) {
        return false;
    }
    if (array_key_exists('reserved', $l)) {
        if (!is_array($l['reserved'])) {
            return false;
        }
        foreach ($l['reserved'] as $r) {
            if (!is_array($r) || !is_int($r['m'] ?? null) || $r['m'] < 0 || !is_int($r['at'] ?? null)) {
                return false;
            }
        }
    }

    return !array_key_exists('log', $l) || is_array($l['log']);
}

/**
 * Keeps a copy of a damaged cost book beside it for the owner, as <name>.damaged-<time and a random part>.json (the
 * housekeeping keeps the newest few). A copy, never a move: the book is read outside the lock too, and moving it away
 * there could take a good book written a moment before. The same damaged bytes are copied once.
 */
function ai_ledger_keep_copy(string $path): void
{
    $bytes = @file_get_contents($path);
    if ($bytes === false) {
        return;
    }
    $stem = preg_replace('/\.json$/', '', $path);
    foreach (glob(str_replace(['[', ']'], ['[[]', '[]]'], $stem) . '.damaged-*.json') ?: [] as $kept) {
        if (@filesize($kept) === strlen($bytes) && @file_get_contents($kept) === $bytes) {
            return;
        }
    }
    $aside = $stem . '.damaged-' . time() . sprintf('%06d', random_int(0, 999999)) . '.json';
    if (@copy($path, $aside)) {
        error_log('TOMLIN OS: a damaged cost book was kept as ' . basename($aside));
    }
}

/** What a month has cost so far, for the person to see: what was booked, and what died unbooked (counted at the most it could have cost). */
function ai_ledger_total(array $ledger): int
{
    return ai_micro_add((int) $ledger['spent'], (int) $ledger['unbooked']);
}

/** The month before the one $now falls in ("2026-10" for a moment in November 2026). */
function ai_month_before(int $now): string
{
    return gmdate('Y-m', gmmktime(0, 0, 0, (int) gmdate('n', $now), 0, (int) gmdate('Y', $now)));
}

/** Sets aside the most this request could cost. Returns the set-aside id, or null when that would pass the cap. */
function ai_reserve(string $dataDir, string $userId, int $capCents, int $worstMicro, ?int $now = null, string $book = 'cost'): ?string
{
    $now ??= time();
    // A cap of $0 "stops it altogether", even for a model priced at $0 today (its price could change mid-month).
    if ($capCents <= 0) {
        return null;
    }
    // A worst case below nothing could only come from a fault in working it out: it counts as the most any cost can be.
    $worstMicro = $worstMicro < 0 ? AI_COST_CEILING : min($worstMicro, AI_COST_CEILING);

    return auth_locked($dataDir, static function () use ($dataDir, $userId, $capCents, $worstMicro, $now, $book): ?string {
        $month = ai_month($now);
        $l = ai_ledger_read($dataDir, $userId, $month, $book, $now);
        // A set-aside past its time was never booked: its request died. It stays counted (see AI_RESERVE_TTL).
        foreach ($l['reserved'] as $id => $r) {
            if (ai_reserve_died($r, $now)) {
                $l['reserved'][$id]['unbooked'] = true;
            }
        }
        $held = array_sum(array_map(static fn (array $r): int => (int) ($r['m'] ?? 0), $l['reserved']));
        // A request set aside in the last minutes of last month is booked into THIS month when it ends: counted here
        // too, or two requests straddling midnight on the last day could both land in the new month over its cap.
        foreach (ai_ledger_read($dataDir, $userId, ai_month_before($now), $book, $now)['reserved'] as $r) {
            if (empty($r['unbooked']) && !ai_reserve_died($r, $now)) {
                $held += (int) ($r['m'] ?? 0);
            }
        }
        $over = $l['over'];
        unset($l['unbooked'], $l['over']); // worked out on reading, never stored
        if ($over !== null || $l['spent'] + $held + $worstMicro > $capCents * 10000) {
            auth_write_json(ai_user_file($dataDir, $userId, $book . '-' . $month), $l);

            return null;
        }
        $id = bin2hex(random_bytes(8));
        $l['reserved'][$id] = ['m' => $worstMicro, 'at' => $now];
        ai_ledger_log(ai_user_file($dataDir, $userId, $book . '-' . $month), ['r' => $id, 'm' => $worstMicro, 'at' => $now]);
        auth_write_json(ai_user_file($dataDir, $userId, $book . '-' . $month), $l);

        return $id;
    });
}

/**
 * Replaces a set-aside with what the request did cost, and logs it (no words, only numbers). The cost is booked into
 * the month the request ended in; the set-aside is taken out of whichever month it was made in (the month before, for a
 * request that ran over midnight on the last day). Returns the cost booked.
 */
function ai_book(string $dataDir, string $userId, string $reserveId, array $entry, ?int $now = null, string $book = 'cost'): int
{
    $now ??= time();

    return auth_locked($dataDir, static function () use ($dataDir, $userId, $reserveId, $entry, $now, $book): int {
        $month = ai_month($now);
        $l = ai_ledger_read($dataDir, $userId, $month, $book, $now);
        $setAside = null;
        if (isset($l['reserved'][$reserveId])) {
            $setAside = (int) $l['reserved'][$reserveId]['m'];
            unset($l['reserved'][$reserveId]);
        } else {
            $before = ai_month_before($now);
            $earlier = ai_ledger_read($dataDir, $userId, $before, $book, $now);
            if (isset($earlier['reserved'][$reserveId])) {
                $setAside = (int) $earlier['reserved'][$reserveId]['m'];
                unset($earlier['reserved'][$reserveId], $earlier['unbooked'], $earlier['over']);
                // Its day log says so too ("x": taken out, booked in another month), or a rebuild of that month would
                // count the set-aside as one that died.
                ai_ledger_log(ai_user_file($dataDir, $userId, $book . '-' . $before), ['x' => $reserveId, 'at' => $now, 'to' => $month]);
                auth_write_json(ai_user_file($dataDir, $userId, $book . '-' . $before), $earlier);
            }
        }
        unset($l['unbooked'], $l['over']); // worked out on reading, never stored
        // A cost that is not a whole number from 0 up (a token count or cost below nothing or past any number from a
        // provider) is never booked as nothing: it is booked at what was set aside, the most the request could cost (or
        // at its "worst", or the most any cost can be, with no set-aside to go by). So the month's spending never goes
        // down and the cap is never lifted. A cost past the ceiling is held at it.
        // With no set-aside to go by (the book lost it), the most the request could cost is the caller's "worst", the
        // same sum the set-aside uses (model price times its max tokens); only when even that is unknown, the ceiling.
        $worst = $entry['worst'] ?? null;
        unset($entry['worst']);
        $setAside ??= is_int($worst) && $worst >= 0 ? min($worst, AI_COST_CEILING) : null;
        $cost = $entry['cost'] ?? null;
        if (!is_int($cost) || $cost < 0) {
            $cost = $setAside ?? AI_COST_CEILING;
            $entry['note'] = trim(($entry['note'] ?? '') . ', the count sent could not be read: booked at the most it could cost', ', ');
        } elseif ($setAside !== null && $cost > $setAside) {
            // Reported above the most it could cost: booked in full, as the service bills it, with the most it could
            // cost beside it ("most"). The month then counts as at its cap (ai_ledger_over).
            $entry['most'] = $setAside;
            $entry['note'] = trim(($entry['note'] ?? '') . ', reported above the most it could cost: no more questions this month', ', ');
        }
        $entry['cost'] = min($cost, AI_COST_CEILING);
        $l['spent'] = ai_micro_add($l['spent'], $entry['cost']);
        $l['log'][] = ['at' => $now] + $entry;
        ai_ledger_log(ai_user_file($dataDir, $userId, $book . '-' . $month), ['b' => $reserveId, 'at' => $now] + $entry);
        if (count($l['log']) > 3000) {
            $l['log'] = array_slice($l['log'], -3000);
        }
        auth_write_json(ai_user_file($dataDir, $userId, $book . '-' . $month), $l);

        return $entry['cost'];
    });
}

/**
 * How often, in seconds, a quiet stretch of a streamed answer (a slow first word, a model thinking, pings or comments
 * that carry no words) asks whether the page is still there (AiStreamingBody's pulse). The read's time limit then.
 */
const AI_PULSE = 1;
/** The longest a streamed answer may send nothing at all before it counts as broken off (the read time limit before). */
const AI_QUIET_MAX = 120;

/**
 * An answer's body as it arrives, for a streamed answer (Claude's and OpenRouter's). PHP's reader of a chunked answer
 * waits until it has the whole length asked for (8 KB), so a streamed answer reached the page only at its end, and Stop
 * could not end the request to the AI part-way (AI4-P1-5). Here a read waits only for the first byte, then takes what
 * has already come.
 *
 * With a pulse (read with a time limit of AI_PULSE): at least once every AI_PULSE seconds, words or none, the pulse is
 * called; it writes something the page passes over and says whether the page has gone (Stop). Then the body reads as
 * ended ($stopped), so the request upstream ends there and not at the next words, which may be minutes away.
 */
final class AiStreamingBody implements Psr\Http\Message\StreamInterface
{
    use GuzzleHttp\Psr7\StreamDecoratorTrait;

    /** True once the pulse said the page has gone: nothing more is read. */
    public bool $stopped = false;
    private ?Closure $pulse;
    private float $pulsed;

    public function __construct(Psr\Http\Message\StreamInterface $stream, ?callable $pulse = null)
    {
        $this->stream = $stream;
        $this->pulse = $pulse === null ? null : Closure::fromCallable($pulse);
        $this->pulsed = microtime(true);
    }

    public function eof(): bool
    {
        return $this->stopped || $this->stream->eof();
    }

    public function read($length): string
    {
        $length = (int) $length;
        if ($length <= 0 || $this->stopped) {
            return '';
        }
        $quietSince = microtime(true);
        while (($first = $this->firstByte()) === null) {
            // AI_PULSE seconds with nothing at all.
            if (microtime(true) - $quietSince >= AI_QUIET_MAX) {
                throw new RuntimeException('the answer sent nothing for ' . AI_QUIET_MAX . ' seconds');
            }
            if ($this->beat()) {
                return '';
            }
        }
        // Something came, but maybe only pings or comments: asked as often all the same.
        if ($this->pulse !== null && microtime(true) - $this->pulsed >= AI_PULSE && $this->beat()) {
            return '';
        }
        if ($first === '' || $length === 1) {
            return $first;
        }
        $waiting = $this->stream->getMetadata('unread_bytes');

        return is_int($waiting) && $waiting > 0 ? $first . $this->stream->read(min($waiting, $length - 1)) : $first;
    }

    /** The next byte, '' at the end, or null when the read's time limit passed with nothing (only with a pulse). */
    private function firstByte(): ?string
    {
        try {
            $byte = $this->stream->read(1);
        } catch (RuntimeException $e) {
            if ($this->pulse !== null && $this->stream->getMetadata('timed_out') === true) {
                return null;
            }
            throw $e;
        }

        return $byte === '' && $this->pulse !== null && $this->stream->getMetadata('timed_out') === true ? null : $byte;
    }

    /** Calls the pulse; true (and stopped from then on) when it says the page has gone. */
    private function beat(): bool
    {
        $this->pulsed = microtime(true);
        if (($this->pulse)()) {
            $this->stopped = true;
        }

        return $this->stopped;
    }
}

/**
 * Sends a streamed request through the given Guzzle client, the answer's body read as it arrives (AiStreamingBody),
 * with the pulse given (and the read's time limit AI_PULSE) when there is one.
 */
final class AiStreamingTransporter implements Psr\Http\Client\ClientInterface
{
    public function __construct(private GuzzleHttp\Client $http, private ?Closure $pulse = null)
    {
    }

    public function sendRequest(Psr\Http\Message\RequestInterface $request): Psr\Http\Message\ResponseInterface
    {
        // The same options as the library's own streamed send: error answers and redirects come back as answers.
        $res = $this->http->send($request, ['stream' => true, 'http_errors' => false, 'allow_redirects' => false] + ($this->pulse !== null ? ['read_timeout' => AI_PULSE] : []));

        return $res->withBody(new AiStreamingBody($res->getBody(), $this->pulse));
    }
}

/**
 * The official client for one person's key. The address is fixed (never read from the environment), no other
 * credentials are picked up, and the HTTP client has firm time limits and HTTPS only.
 * $pulse: for a streamed answer, see AiStreamingBody.
 */
function ai_client(string $key, ?callable $pulse = null): Anthropic\Client
{
    // The browser tests point this at a stand-in on this computer (test/fake-anthropic.mjs). Only an environment
    // variable can do that (never a setting or a request), and only a 127.0.0.1 address is accepted.
    $test = (string) getenv('DESKTOP_AI_TEST_URL');
    $local = (bool) preg_match('#^http://127\.0\.0\.1:\d{2,5}$#', $test);
    // Set but not a stand-in address: stop, rather than quietly send test traffic and keys to the real service.
    if ($test !== '' && !$local) {
        throw new RuntimeException('DESKTOP_AI_TEST_URL is set but is not an address on this computer (http://127.0.0.1:<port>), so nothing is sent.');
    }
    $cafile = (string) ini_get('openssl.cafile');
    $http = new GuzzleHttp\Client([
        'connect_timeout' => 10,
        // An answer streams; this is the longest one request may take in all.
        'timeout' => 240,
        'read_timeout' => 120,
        'allow_redirects' => false,
        'verify' => $cafile !== '' && is_file($cafile) ? $cafile : true,
        'curl' => defined('CURLOPT_PROTOCOLS') ? [CURLOPT_PROTOCOLS => $local ? CURLPROTO_HTTP : CURLPROTO_HTTPS] : [],
    ]);

    return new Anthropic\Client(
        apiKey: $key,
        authToken: '',
        webhookKey: '',
        baseUrl: $local ? $test : 'https://api.anthropic.com',
        requestOptions: Anthropic\RequestOptions::with(maxRetries: 1, transporter: $http, streamingTransporter: new AiStreamingTransporter($http, $pulse === null ? null : Closure::fromCallable($pulse))),
    );
}

/** Plain words for what went wrong talking to Anthropic. Never includes the key or the raw reply. */
function ai_error_words(Throwable $e): array
{
    $status = $e instanceof Anthropic\Core\Exceptions\APIStatusException ? (int) $e->status : 0;

    return match (true) {
        $e instanceof Anthropic\Core\Exceptions\AuthenticationException, $status === 401 => [401, 'Anthropic refused the API key. It may have been deleted or mistyped: make a new one at console.anthropic.com and save it here again.'],
        $e instanceof Anthropic\Core\Exceptions\PermissionDeniedException, $status === 403 => [403, 'Anthropic says this key may not use that model. Choose another model, or check the key\'s workspace at console.anthropic.com.'],
        $status === 402 => [402, 'Anthropic says the account behind this key has no credit left. Add credit at console.anthropic.com.'],
        $e instanceof Anthropic\Core\Exceptions\RateLimitException, $status === 429 => [429, 'Anthropic is limiting how fast this key can be used. Wait a minute, then try again.'],
        $status === 529, $status === 503 => [503, 'Anthropic is very busy just now. Try again in a minute.'],
        $e instanceof Anthropic\Core\Exceptions\BadRequestException, $status === 400 => [400, 'Anthropic could not take that request (it may be too long). Try shorter text.'],
        $e instanceof Anthropic\Core\Exceptions\APITimeoutException => [504, 'Anthropic took too long to answer. Try again, or ask for a shorter answer.'],
        $e instanceof Anthropic\Core\Exceptions\APIConnectionException => [502, 'This server could not reach Anthropic. Check the server\'s internet connection, then try again.'],
        default => [502, 'Talking to Anthropic went wrong' . ($status ? " (answer $status)" : '') . '. Try again in a minute.'],
    };
}
