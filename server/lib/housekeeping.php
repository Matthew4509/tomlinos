<?php
// Keeps what the server writes for itself from piling up for ever. PHP's error log goes to one file a day in the data
// folder's logs/ (never beside the scripts in the web root), and once a day the old ones are cleared:
//   error logs   php-errors-YYYY-MM-DD.log: the last 7 days, and the newest file of each of the 4 weeks before them
//   AI costs     <person>-cost-YYYY-MM.log and -or-cost- (day logs): this month and last; the .json books: 13 months
//   set aside    <name>.damaged-<time>.json: the newest 3 of each name
// Only names of exactly those shapes, and only in the server's own folders: a person's files (data/users) are never
// looked at. Each function takes its folder and "now", so the tests can drive it with made-up files and times.
declare(strict_types=1);

const HOUSEKEEPING_LOG_DAYS = 7;
const HOUSEKEEPING_LOG_WEEKS = 4;
const HOUSEKEEPING_DAY_LOG_MONTHS = 2;
const HOUSEKEEPING_BOOK_MONTHS = 13;
const HOUSEKEEPING_DAMAGED_KEEP = 3;
// More days than this since the last clearing and the clock may have jumped ahead (see housekeeping_prune_costs).
const HOUSEKEEPING_JUMP_DAYS = 7;

/**
 * For a request: PHP's errors go to today's log in <data>/logs, and once a day the old files are cleared after the
 * answer has gone. Never fails the request. PHP's own development server (and the command line) is left alone: there
 * the errors show in the window, which is where a developer and the tests read them.
 */
function housekeeping_request(array $config): void
{
    if (PHP_SAPI === 'cli' || PHP_SAPI === 'cli-server') {
        return;
    }
    try {
        $entry = (string) (get_included_files()[0] ?? '');
        housekeeping_begin(rtrim((string) ($config['data_dir'] ?? ''), '/\\'), housekeeping_web_root($entry, dirname(__DIR__) . '/api'), time());
    } catch (Throwable $e) {
        error_log('TOMLIN OS: housekeeping could not start: ' . $e->getMessage());
    }
}

/**
 * Points the error log at today's file and, if today's clearing has not run yet, claims it (the marker file) and runs
 * it at the end of this request. $webRoot, when known, is where cPanel's own error_log files are cleared too.
 */
function housekeeping_begin(string $dataDir, ?string $webRoot, int $now): void
{
    if ($dataDir === '' || housekeeping_error_log($dataDir, $now) === null) {
        return;
    }
    $logs = $dataDir . '/logs';
    $today = gmdate('Y-m-d', $now);
    $before = @file_get_contents($logs . '/.pruned');
    if ($before === $today . "\n" || @file_put_contents($logs . '/.pruned', $today . "\n", LOCK_EX) === false) {
        return;
    }
    // The day the clearing last ran, by the clock of then (none on the first run).
    $lastRun = is_string($before) && preg_match('/^(\d{4})-(\d{2})-(\d{2})\n$/D', $before, $m) && checkdate((int) $m[2], (int) $m[3], (int) $m[1])
        ? gmmktime(0, 0, 0, (int) $m[2], (int) $m[3], (int) $m[1]) : null;
    register_shutdown_function(static function () use ($dataDir, $webRoot, $now, $lastRun): void {
        // The answer is sent first where the server allows, so nobody waits on the clearing.
        if (function_exists('fastcgi_finish_request')) {
            @fastcgi_finish_request();
        }
        housekeeping_run($dataDir, $webRoot, $now, $lastRun);
    });
}

/** Sets PHP's error log to <data>/logs/php-errors-<today>.log. Returns the path, or null (PHP's setting kept) when the folder cannot be made. */
function housekeeping_error_log(string $dataDir, int $now): ?string
{
    $logs = $dataDir . '/logs';
    if (!is_dir($logs) && !@mkdir($logs, 0700, true) && !is_dir($logs)) {
        return null;
    }
    $path = $logs . '/php-errors-' . gmdate('Y-m-d', $now) . '.log';

    return ini_set('error_log', $path) === false ? null : $path;
}

/** The whole clearing ($lastRun: the day it last ran, or null). Anything that goes wrong is logged once and passed over. */
function housekeeping_run(string $dataDir, ?string $webRoot, int $now, ?int $lastRun = null): void
{
    try {
        housekeeping_prune_logs($dataDir . '/logs', $now);
        housekeeping_prune_costs($dataDir . '/accounts/ai', $now, $lastRun);
        // Every folder the server sets damaged files aside in (data/users, people's own files, is not one of them).
        foreach (['', '/accounts', '/accounts/history', '/accounts/mail', '/accounts/ai', '/tomlin', '/models'] as $sub) {
            housekeeping_prune_damaged($dataDir . $sub);
        }
        // The files cPanel's PHP wrote beside the scripts before the log moved to the data folder.
        if ($webRoot !== null) {
            foreach ([$webRoot . '/api/error_log', $webRoot . '/error_log'] as $old) {
                if (is_file($old)) {
                    @unlink($old);
                }
            }
        }
    } catch (Throwable $e) {
        error_log('TOMLIN OS: clearing old server files failed: ' . $e->getMessage());
    }
}

/**
 * The web root (public_html), known from the door that started this request: public_html/api/<name>.php, which hands
 * over to the real file in $apiDir. A request that did not come through such a door gives null.
 */
function housekeeping_web_root(string $entry, string $apiDir): ?string
{
    if ($entry === '') {
        return null;
    }
    $norm = static fn (string $p): string => rtrim(str_replace('\\', '/', $p), '/');
    $door = $norm(dirname($entry));
    if (basename($door) !== 'api' || strcasecmp($door, $norm($apiDir)) === 0) {
        return null;
    }
    $real = realpath($door);
    $realApi = realpath($apiDir);
    if ($real !== false && $realApi !== false && strcasecmp($norm($real), $norm($realApi)) === 0) {
        return null;
    }

    return dirname($door);
}

/** File names in $dir, or none when it is not there. */
function housekeeping_names(string $dir): array
{
    $names = is_dir($dir) ? @scandir($dir) : false;

    return $names === false ? [] : array_values(array_filter($names, static fn (string $n): bool => is_file($dir . '/' . $n)));
}

/** The dated error logs to delete from $names: all but the last 7 days and the newest file of each of the 4 weeks before. */
function housekeeping_logs_to_delete(array $names, int $now): array
{
    $firstKept = gmmktime(0, 0, 0, (int) gmdate('n', $now), (int) gmdate('j', $now) - (HOUSEKEEPING_LOG_DAYS - 1), (int) gmdate('Y', $now));
    // The 4 weeks (ISO, Monday to Sunday) holding the days just before the 7: each keeps its newest file.
    $weeks = [];
    for ($i = 0; $i < HOUSEKEEPING_LOG_WEEKS; $i++) {
        $weeks[gmdate('o-W', $firstKept - 86400 - $i * 7 * 86400)] = null;
    }
    $older = [];
    foreach ($names as $name) {
        if (!preg_match('/^php-errors-(\d{4})-(\d{2})-(\d{2})\.log$/', $name, $m) || !checkdate((int) $m[2], (int) $m[3], (int) $m[1])) {
            continue;
        }
        $at = gmmktime(0, 0, 0, (int) $m[2], (int) $m[3], (int) $m[1]);
        if ($at >= $firstKept) {
            continue;
        }
        $older[$name] = $at;
        $week = gmdate('o-W', $at);
        if (array_key_exists($week, $weeks) && ($weeks[$week] === null || $at > $older[$weeks[$week]])) {
            $weeks[$week] = $name;
        }
    }

    return array_values(array_diff(array_keys($older), array_filter($weeks)));
}

function housekeeping_prune_logs(string $dir, int $now): int
{
    return housekeeping_delete($dir, housekeeping_logs_to_delete(housekeeping_names($dir), $now));
}

/**
 * AI cost files past their keeping time, judged by the month in the name against this month (see below), not by the
 * file's date. $lastRun: the day the clearing last ran (null when unknown). More than HOUSEKEEPING_JUMP_DAYS after it,
 * nothing is deleted this time: the clock may have jumped ahead, and a question asked earlier that day (booked in the
 * month the fast clock says) would make "this month" the fast one. A clock that was right is told by the next day's run,
 * which then clears what is due, so files really that old wait one day at most.
 */
function housekeeping_prune_costs(string $dir, int $now, ?int $lastRun = null): int
{
    if ($lastRun !== null && gmmktime(0, 0, 0, (int) gmdate('n', $now), (int) gmdate('j', $now), (int) gmdate('Y', $now)) - $lastRun > HOUSEKEEPING_JUMP_DAYS * 86400) {
        return 0;
    }
    $files = [];
    $newest = 0;
    foreach (housekeeping_names($dir) as $name) {
        if (preg_match('/^[A-Za-z0-9_-]+-cost-(\d{4})-(0[1-9]|1[0-2])\.(json|log)$/', $name, $m)) {
            $files[$name] = $m;
            $newest = max($newest, (int) @filemtime($dir . '/' . $name));
        }
    }
    // "This month" is never later than the newest write to these files: on a day the server's clock runs months fast,
    // this month's day logs (all that can rebuild a damaged book) and books are not taken for old ones.
    $at = $newest > 0 ? min($now, $newest) : $now;
    $thisMonth = (int) gmdate('Y', $at) * 12 + (int) gmdate('n', $at) - 1;
    $gone = [];
    foreach ($files as $name => $m) {
        $age = $thisMonth - ((int) $m[1] * 12 + (int) $m[2] - 1);
        if ($age >= ($m[3] === 'log' ? HOUSEKEEPING_DAY_LOG_MONTHS : HOUSEKEEPING_BOOK_MONTHS)) {
            $gone[] = $name;
        }
    }

    return housekeeping_delete($dir, $gone);
}

/** Set-aside damaged copies beyond the newest 3 of each name (newest by the time in the name). */
function housekeeping_prune_damaged(string $dir): int
{
    $byName = [];
    foreach (housekeeping_names($dir) as $name) {
        if (preg_match('/^(.+)\.damaged-(\d+)\.json$/', $name, $m)) {
            $byName[$m[1]][$name] = (int) $m[2];
        }
    }
    $gone = [];
    foreach ($byName as $copies) {
        arsort($copies);
        $gone = array_merge($gone, array_slice(array_keys($copies), HOUSEKEEPING_DAMAGED_KEEP));
    }

    return housekeeping_delete($dir, $gone);
}

function housekeeping_delete(string $dir, array $names): int
{
    $n = 0;
    foreach ($names as $name) {
        if (@unlink($dir . '/' . $name)) {
            $n++;
        }
    }

    return $n;
}
