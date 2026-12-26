<?php
// The Reader's Gutenberg service, read-only.
//   ping                 204: the Reader may show the Gutenberg library (TOMLIN OS answers only signed-in people)
//   index                the book list (gutenberg.json), compressed when the browser accepts it
//   book/<id>            one book's plain text, fetched from Gutenberg (its mirror first) the first time anyone asks for it, then
//                        kept in the cache folder (gutenberg.org sends no CORS header, so a browser cannot fetch it)
// Only numbered books at Gutenberg's own address are fetched, one per request: it cannot be used to fetch anything else.
// Used by server/api/books.php (signed-in people only).
declare(strict_types=1);

require_once __DIR__ . '/download.php';
require_once __DIR__ . '/jsonfile.php';

const GUTENBERG_MAX_BYTES = 25_000_000;
/** The most the kept books may take on the server; past it, the books read longest ago go first. */
const GUTENBERG_CACHE_BYTES = 500_000_000;

function gutenberg_trim(string $cacheDir, int $max): void
{
    $books = glob($cacheDir . '/pg*.txt') ?: [];
    $total = array_sum(array_map('filesize', $books));
    if ($total <= $max) {
        return;
    }
    usort($books, static fn ($a, $b) => filemtime($a) <=> filemtime($b));
    foreach ($books as $book) {
        if ($total <= $max) {
            break;
        }
        $total -= (int) filesize($book);
        @unlink($book);
    }
}

/** The whole of $path, or null when it cannot be read just now or not all of it came. */
function gutenberg_read_whole(string $path): ?string
{
    clearstatcache(true, $path);
    $size = @filesize($path);
    $bytes = @file_get_contents($path);
    return $bytes === false || $size === false || strlen($bytes) !== $size ? null : $bytes;
}

function gutenberg_fail(int $code, string $message): void
{
    http_response_code($code);
    header('Content-Type: text/plain; charset=utf-8');
    echo $message;
}

/**
 * $rest: ping, index or book/<id>. $booksDir holds gutenberg.json (tools/build-gutenberg.mjs);
 * $cacheDir keeps the fetched books and the compressed list. Returns true once it has answered.
 */
function gutenberg_serve(string $rest, string $booksDir, string $cacheDir): bool
{
    header('X-Content-Type-Options: nosniff');
    if ($rest === 'ping') {
        http_response_code(204);
        return true;
    }
    if ($rest === 'index') {
        $file = $booksDir . '/gutenberg.json';
        if (!is_file($file)) {
            gutenberg_fail(404, 'The book list has not been built yet. Run: node tools/build-gutenberg.mjs');
            return true;
        }
        if (!is_dir($cacheDir)) {
            mkdir($cacheDir, 0775, true);
        }
        $gz = $cacheDir . '/gutenberg.json.gz';
        $zipped = true;
        if (!is_file($gz) || filemtime($gz) < filemtime($file)) {
            // Whole or not at all, as for a book: another request reading it at that moment, or a write cut off, must
            // never find half a list (books.php mends a copy damaged before this was so). Not written: sent plain.
            try {
                file_write_atomic($gz, (string) gzencode((string) file_get_contents($file), 6));
            } catch (RuntimeException) {
                $zipped = false;
            }
        }
        // Read whole before anything is sent, as a book is: a file another program holds just now (a backup, a virus
        // scan) would otherwise go out as headers and no list. The plain list stands in for a compressed one that cannot
        // be read; when neither can, the Reader is told to try again.
        $body = null;
        $packed = false;
        if ($zipped && str_contains($_SERVER['HTTP_ACCEPT_ENCODING'] ?? '', 'gzip')) {
            $body = gutenberg_read_whole($gz);
            $packed = $body !== null;
        }
        $body ??= gutenberg_read_whole($file);
        if ($body === null) {
            header('Retry-After: 5');
            gutenberg_fail(503, 'The book list is on this server, but it cannot be read just now (another program may be holding it). Try again in a minute.');
            return true;
        }
        header('Content-Type: application/json');
        header('Cache-Control: no-cache');
        if ($packed) {
            header('Content-Encoding: gzip');
        }
        header('Content-Length: ' . strlen($body));
        echo $body;
        return true;
    }
    if (!preg_match('#^book/([1-9][0-9]{0,6})$#', $rest, $m)) {
        gutenberg_fail(404, 'Not found');
        return true;
    }
    $id = (int) $m[1];
    if (!is_dir($cacheDir)) {
        mkdir($cacheDir, 0775, true);
    }
    $cached = "$cacheDir/pg$id.txt";
    if (!is_file($cached)) {
        // Gutenberg's own mirror first (it asks programs to use mirrors), then the main site.
        $text = gutenberg_fetch("https://gutenberg.pglaf.org/cache/epub/$id/pg$id.txt")
            ?? gutenberg_fetch("https://www.gutenberg.org/cache/epub/$id/pg$id.txt");
        if ($text === null) {
            gutenberg_fail(502, "Project Gutenberg did not send book $id. It may be busy; try again in a minute.");
            return true;
        }
        // Whole or not at all: a reader opening the same book at that moment (or a write cut off) must never find, and
        // the cache keep for good, half a book.
        try {
            file_write_atomic($cached, $text);
            gutenberg_trim($cacheDir, GUTENBERG_CACHE_BYTES);
        } catch (RuntimeException) {
            header('Content-Type: text/plain; charset=utf-8');
            header('Cache-Control: private, max-age=86400');
            header('Content-Length: ' . strlen($text));
            echo $text;
            return true;
        }
    }
    // Read whole before anything is sent: a book file another program holds just now (a backup, a virus scan) would
    // otherwise go out as a length and then no words, which the browser can only call a failed fetch.
    clearstatcache(true, $cached);
    $size = @filesize($cached);
    $text = @file_get_contents($cached);
    if ($text === false || $size === false || strlen($text) !== $size) {
        header('Retry-After: 5');
        gutenberg_fail(503, "Book $id is kept on this server, but its file cannot be read just now (another program may be holding it). Try again in a minute.");
        return true;
    }
    // Read again: it counts as recent, so the cache lets the least-read books go first.
    @touch($cached);
    header('Content-Type: text/plain; charset=utf-8');
    header('Cache-Control: private, max-age=86400');
    header('Content-Length: ' . strlen($text));
    echo $text;
    return true;
}

/** Whether $rest is book/<id> for a book this server keeps already (opening it fetches nothing from Gutenberg). */
function gutenberg_kept(string $rest, string $cacheDir): bool
{
    return preg_match('#^book/([1-9][0-9]{0,6})$#', $rest, $m) === 1 && is_file("$cacheDir/pg{$m[1]}.txt");
}

function gutenberg_fetch(string $url): ?string
{
    // Redirects followed on https only; a book larger than the limit is refused, not cut short (and kept so for good).
    try {
        $in = download_open($url, 40, 'TomlinOS Reader (one book, opened by a reader)');
    } catch (RuntimeException) {
        return null;
    }
    if ($in === false) {
        return null;
    }
    $body = stream_get_contents($in, GUTENBERG_MAX_BYTES + 1);
    fclose($in);
    if ($body === false || $body === '' || strlen($body) > GUTENBERG_MAX_BYTES) {
        return null;
    }
    // A book, not an error page: Gutenberg's texts all carry its start marker.
    return str_contains($body, '*** START OF') ? $body : null;
}
