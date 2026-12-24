<?php
// The Reader's Gutenberg library (lib/gutenberg.php), for signed-in people only. The Reader anyone can see, on the
// front page and the lock screen, has Sherlock Holmes and nothing else; everything here needs a signed-in, unlocked
// session, so a person passing a locked screen cannot browse or open anything.
//   GET ?path=ping        204 when the library may be shown
//   GET ?path=index       the book list (61,000-odd English books), compressed
//   GET ?path=book/<id>   one book's text, fetched from Project Gutenberg the first time, then kept on this server
declare(strict_types=1);

require __DIR__ . '/../lib/http.php';
require __DIR__ . '/../lib/auth.php';
require __DIR__ . '/../lib/outbound.php';
require __DIR__ . '/../lib/gutenberg.php';

api_headers();
api_answer_faults('The Reader\'s library');
api_guard();

$config = api_config();
$root = rtrim((string) $config['data_dir'], '/\\');
[, , $user] = require_full($root);
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'GET') {
    api_fail(405, 'Only reading is possible here.');
}
$path = query_str('path');
// The hourly limit is on fetching from Project Gutenberg: a book this server keeps already costs Gutenberg nothing, so
// opening it again (or another person opening it) is not counted.
if (preg_match('#^book/[1-9][0-9]{0,6}$#', $path) && !gutenberg_kept($path, $root . '/books-cache')) {
    $wait = rate_take($root, (string) $user['id'], 'books', 60, 3600);
    if ($wait > 0) {
        api_fail(429, 'That is 60 books in an hour. Wait a while, then carry on.', ['wait' => $wait]);
    }
    if (!extension_loaded('openssl')) {
        api_fail(501, 'This server\'s PHP has no secure-connection support (the openssl extension is off), so it cannot fetch books. The owner can switch it on in the host\'s PHP settings.');
    }
}
if ($path === 'index') {
    books_drop_damaged_index(__DIR__ . '/../books/gutenberg.json', $root . '/books-cache/gutenberg.json.gz');
}
gutenberg_serve($path, __DIR__ . '/../books', $root . '/books-cache');

/**
 * The compressed copy of the book list is made once and then served as it is. A copy cut short (a write stopped
 * part-way, a full disk) would be served for ever, so it is checked first: a gzip file ends with the length of what it
 * holds, which must be the list's own length. A copy that fails the check is removed, and is made again from the list.
 */
function books_drop_damaged_index(string $list, string $gz): void
{
    if (!is_file($gz) || !is_file($list)) {
        return;
    }
    clearstatcache(true, $gz);
    $size = (int) filesize($gz);
    $ok = false;
    $h = $size >= 18 ? @fopen($gz, 'rb') : false;
    if ($h !== false) {
        $head = (string) fread($h, 2);
        $tail = fseek($h, -4, SEEK_END) === 0 ? (string) fread($h, 4) : '';
        fclose($h);
        if ($head === "\x1f\x8b" && strlen($tail) === 4) {
            $held = unpack('V', $tail)[1];
            $ok = $held === ((int) filesize($list) & 0xFFFFFFFF);
        }
    }
    if (!$ok) {
        @unlink($gz);
    }
}
