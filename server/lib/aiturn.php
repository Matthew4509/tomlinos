<?php
// The request scaffolding both AI key scripts share (api/ai.php for Claude, api/openrouter.php for OpenRouter): the
// signed-in front door, the monthly limit typed in Settings, the cost log answer, the conversation sent for a turn, the
// set-aside against the cap, and the streamed lines of an answer. What differs between the two (how each provider is
// asked, and what it reports back) stays in each script; the money itself is in lib/aibook.php.
declare(strict_types=1);

require_once __DIR__ . '/aipicture.php';

/**
 * The front door of an AI key script, after api_headers() (which every door calls itself): the guard, a damaged cost
 * book answered in words, and the signed-in person. @return array{0: string, 1: string} the data folder and the
 * person's id
 */
function ai_script_open(): array
{
    api_guard();
    ai_answer_damaged_books();
    $config = api_config();
    $root = rtrim((string) $config['data_dir'], '/\\');
    [, , $user] = require_full($root);

    return [$root, (string) $user['id']];
}

/** Millionths of a dollar as dollars, for an answer. */
function ai_dollars(int $micro): float
{
    return round($micro / 1e6, 4);
}

/** Letters where mbstring is on; bytes otherwise (never fewer, so limits and estimates stay on the safe side). */
function ai_letters(string $t): int
{
    return function_exists('mb_strlen') ? mb_strlen($t) : strlen($t);
}

/** A brake: refused in the words given (429, with the wait) once it is used up. */
function ai_brake(string $root, string $uid, string $bucket, int $max, string $words): void
{
    $wait = rate_take($root, $uid, $bucket, $max, 3600);
    if ($wait > 0) {
        api_fail(429, $words, ['wait' => $wait]);
    }
}

/** The monthly limit typed in Settings, in cents. An empty box is not a limit of $0: it is refused, so a key is never saved switched off by mistake. */
function ai_cap_cents(array $body): int
{
    $capText = trim(body_str($body, 'cap'));
    if ($capText === '' || !is_numeric($capText)) {
        api_fail(400, 'Type a monthly limit in dollars ($0 stops it).');
    }
    $cap = (float) $capText;
    if (!is_finite($cap) || $cap < 0 || $cap > AI_MAX_CAP_CENTS / 100) {
        api_fail(400, 'The monthly limit must be between $0 and $' . (AI_MAX_CAP_CENTS / 100) . '.');
    }

    return (int) round($cap * 100);
}

/**
 * This month's cost log as the Settings page shows it (newest first, the last 300). $modelName turns a model id kept in
 * the book into the name shown.
 */
function ai_log_answer(array $ledger, int $capCents, callable $modelName): never
{
    $rows = array_map(static fn ($r) => [
        'at' => (int) ($r['at'] ?? 0), 'model' => (string) $modelName((string) ($r['model'] ?? '')),
        'in' => (int) ($r['in'] ?? 0), 'out' => (int) ($r['out'] ?? 0), 'cost' => ai_dollars((int) ($r['cost'] ?? 0)),
        'note' => (string) ($r['note'] ?? ''), 'estimated' => !empty($r['est']),
    ], array_reverse(array_slice($ledger['log'], -300)));
    $o = $ledger['over'];
    $over = $o === null ? null : ['at' => $o['at'], 'model' => (string) $modelName((string) $o['model']), 'cost' => ai_dollars($o['cost']), 'most' => ai_dollars($o['most'])];
    api_json(['over' => $over, 'month' => ai_month(), 'spent' => ai_dollars(ai_ledger_total($ledger)), 'cap' => $capCents / 100, 'rows' => $rows]);
}

/**
 * The conversation of a turn, checked: turns alternate, starting and ending with the person, at most 80, none empty,
 * about 400,000 letters in all. @return array{0: list<array{role: string, content: string|list<array>}>, 1: int} the
 * messages and their size in bytes (for the cost reserve: Chinese, Japanese or Korean run to a token a letter or more,
 * 3 bytes each; a picture as the tokens Claude counts for it, 2 bytes a token as ai_worst_micro reads them).
 *
 * $pictures: a person's turn may also be a list of Claude-form blocks, words and pictures (ai_turn_blocks). Ready for
 * view_image on Claude, but no caller passes true yet: Claude and OpenRouter have no tools until the owner decides
 * (each step of a tool run is a paid request).
 */
function ai_turn_messages(array $body, bool $pictures = false): array
{
    if (!is_array($body['messages'] ?? null)) {
        api_fail(400, 'The desktop sent a request the server could not read. Reload the page and try again.');
    }
    $messages = [];
    $chars = 0;
    $bytes = 0;
    $shown = 0;
    foreach (array_values($body['messages']) as $i => $m) {
        $role = is_array($m) ? body_str($m, 'role') : '';
        if ($pictures && $role === 'user' && $i % 2 === 0 && is_array($m['content'] ?? null)) {
            [$blocks, $letters, $size, $seen] = ai_turn_blocks($m['content']);
            $chars += $letters;
            $bytes += $size;
            $shown += $seen;
            if ($shown > AI_PICTURES_PER_TURN) {
                api_fail(413, 'That is more pictures than one question may carry (' . AI_PICTURES_PER_TURN . ').');
            }
            $messages[] = ['role' => 'user', 'content' => $blocks];
            continue;
        }
        $content = is_array($m) ? body_str($m, 'content') : '';
        if ($role !== ($i % 2 === 0 ? 'user' : 'assistant') || $content === '') {
            api_fail(400, 'The conversation was not in the expected order. Start a new chat and try again.');
        }
        $chars += ai_letters($content);
        $bytes += strlen($content);
        $messages[] = ['role' => $role, 'content' => $content];
    }
    if (!$messages || count($messages) > 80 || count($messages) % 2 === 0) {
        api_fail(400, 'The conversation was not in the expected order. Start a new chat and try again.');
    }
    if ($chars > AI_MAX_INPUT_CHARS) {
        api_fail(413, 'That conversation is too long to send (about 400,000 letters). Start a new chat.');
    }

    return [$messages, $bytes];
}

/**
 * A person's turn as Claude-form blocks, rebuilt field by field: {type: text, text} and {type: image, source: {type:
 * base64, media_type, data}} (ai_picture; a url source is refused, so nothing is fetched). 1 to 8 blocks.
 * @return array{0: list<array>, 1: int, 2: int, 3: int} the blocks, their letters, their bytes, the pictures
 */
function ai_turn_blocks(array $blocks): array
{
    $bad = 'The conversation was not in the expected order. Start a new chat and try again.';
    if (!$blocks || !array_is_list($blocks) || count($blocks) > 8) {
        api_fail(400, $bad);
    }
    $out = [];
    $letters = 0;
    $bytes = 0;
    $pictures = 0;
    foreach ($blocks as $b) {
        $type = is_array($b) ? ($b['type'] ?? null) : null;
        if ($type === 'text' && is_string($b['text'] ?? null) && $b['text'] !== '') {
            $out[] = ['type' => 'text', 'text' => $b['text']];
            $letters += ai_letters($b['text']);
            $bytes += strlen($b['text']);
        } elseif ($type === 'image') {
            $src = is_array($b['source'] ?? null) ? $b['source'] : [];
            $pic = ($src['type'] ?? null) === 'base64' ? ai_picture($src['media_type'] ?? null, $src['data'] ?? null) : null;
            if ($pic === null) {
                api_fail(400, AI_PICTURE_REFUSED);
            }
            $out[] = ['type' => 'image', 'source' => ['type' => 'base64', 'media_type' => $pic['mime'], 'data' => $pic['base64']]];
            $bytes += 2 * ai_picture_tokens($pic);
            $pictures++;
        } else {
            api_fail(400, $bad);
        }
    }

    return [$out, $letters, $bytes, $pictures];
}

/**
 * Sets aside the most a turn could cost against the person's cap (ai_reserve), or refuses it (402): in the over-cap words
 * when the month already went over, otherwise in $wouldPass's words, given what was spent so far (millionths).
 * @return string the set-aside's id
 */
function ai_reserve_or_refuse(string $root, string $uid, int $capCents, int $worst, string $book, callable $modelName, callable $wouldPass): string
{
    $reserve = ai_reserve($root, $uid, $capCents, $worst, null, $book);
    if ($reserve !== null) {
        return $reserve;
    }
    $l = ai_ledger_read($root, $uid, ai_month(), $book);
    if ($l['over'] !== null) {
        api_fail(402, ai_over_words($l['over'], (string) $modelName((string) $l['over']['model'])), ['cap' => true]);
    }
    api_fail(402, (string) $wouldPass(ai_ledger_total($l)), ['cap' => true]);
}

/**
 * The lines of a streamed answer (JSON, one a line). From here the answer streams: no buffering anywhere, and a closed
 * tab stops the request (what it used is still booked).
 */
final class AiAnswerLines
{
    /** True once the first line (or pulse) went out: from then on a refusal can only be said as a line. */
    public bool $started = false;

    public function __construct()
    {
        ignore_user_abort(true);
        @ini_set('zlib.output_compression', '0');
        @set_time_limit(300);
    }

    private function begin(): void
    {
        if (!$this->started) {
            $this->started = true;
            while (ob_get_level() > 0) {
                ob_end_clean();
            }
            header('Content-Type: application/x-ndjson; charset=utf-8');
            header('X-Accel-Buffering: no');
        }
    }

    public function emit(array $line): void
    {
        $this->begin();
        echo json_encode($line, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "\n";
        flush();
    }

    /**
     * Every second of a quiet stretch: an empty line, which the page passes over, so a closed tab (Stop) shows here too,
     * not only at the next words (AiStreamingBody). True when the page has gone.
     */
    public function pulse(): bool
    {
        $this->begin();
        echo "\n";
        flush();

        return (bool) connection_aborted();
    }

    /**
     * The closing line of an answer once its cost is booked (ai_book_after), or the held-book words when it could not
     * be.
     */
    public function finish(?int $cost, string $root, string $uid, string $book, int $capCents, string $model, int $in, int $out, string $stop): never
    {
        if ($cost === null) {
            $this->emit(['error' => AI_BOOK_HELD_WORDS]);
            exit;
        }
        $spentNow = ai_spent_now($root, $uid, $book);
        $this->emit([
            'done' => true, 'model' => $model, 'in' => $in, 'out' => $out, 'cost' => ai_dollars($cost),
            'stop' => $stop, 'spent' => $spentNow === null ? null : ai_dollars($spentNow), 'cap' => $capCents / 100,
        ]);
        exit;
    }
}
