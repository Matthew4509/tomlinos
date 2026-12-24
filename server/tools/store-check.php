<?php
// Checks every person's files on the server against themselves, read-only. Run it on the server itself, from a terminal
// (cPanel Terminal or SSH), never through the web:
//   php tomlinos/tools/store-check.php            report only; nothing is changed
//   php tomlinos/tools/store-check.php --repair   also finish a save cut off part-way, write the totals again, and
//                                                 remove temporary files over an hour old (files are never deleted)
// (In the source tree it is server/tools/store-check.php; the zip puts server/tools in tomlinos/tools.) A damaged record
// of a cut-off save is set aside and mended as far as the disk proves (store_recover_journal in lib/store.php).
// Before restoring a backup of the data folder, and after one, this says whether the files hang together.
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}
require __DIR__ . '/../lib/http.php';
require __DIR__ . '/../lib/auth.php';
require __DIR__ . '/../lib/store.php';

$repair = in_array('--repair', $argv, true);
$dataDir = rtrim((string) api_config()['data_dir'], '/\\');
$users = auth_users($dataDir);
$faults = 0;
$failed = false;
foreach ($users as $id => $u) {
    $store = auth_user_store($dataDir, (string) $id);
    if (!is_dir($store)) {
        continue;
    }
    try {
        $r = store_check($store, $repair);
    } catch (RuntimeException $e) {
        // A file held by another program for a moment, a disk that refuses a write: said plainly, and the others still checked.
        echo (string) ($u['name'] ?? $id) . ":\n  could not be checked just now (" . $e->getMessage() . "). Run this again.\n";
        $failed = true;
        continue;
    }
    $lines = [];
    if ($r['journal'] && $r['journal_damaged']) {
        // What the next save or read does about it, or what --repair just did (store_recover_journal).
        $done = $r['recovered'];
        $lines[] = $done === null
            ? 'the record of a save cut off part-way is damaged, so that save may be only partly in place; the next save or read'
                . ' (or --repair) sets the record aside, finishes the moves it still names whole, keeps every file and counts the totals again'
            : 'the record of a save cut off part-way was damaged, so that save may be only partly in place: the record was set aside as '
                . $done['aside'] . ', ' . $done['moved'] . ' move(s) it still named whole were finished'
                . ($done['kept'] ? ', ' . $done['kept'] . ' file(s) it was to delete were kept' : '')
                . ($done['temps'] ? ', ' . $done['temps'] . ' temporary file(s) not proved part of it were kept' : '')
                . ' and the totals were counted again';
    } elseif ($r['journal']) {
        $lines[] = $repair ? 'a save cut off part-way was finished' : 'a save cut off part-way is waiting to be finished (the next save or read finishes it, or run with --repair)';
    }
    foreach (['usage' => 'space used', 'count' => 'number of files'] as $k => $what) {
        // No total kept yet is not a fault: the store works it out from the files when it next needs it.
        [$kept, $actual] = $r[$k];
        if ($kept === -2) {
            $lines[] = sprintf('the %s on record is not a usable number%s', $what, $repair ? '; written again from the files' : ' (the store counts it again from the files)');
        } elseif ($kept >= 0 && $kept !== $actual) {
            $lines[] = sprintf('the %s on record (%s) differs from the files (%s)%s', $what, number_format($kept), number_format($actual), $repair ? '; written again' : '');
        }
    }
    if ($r['temps']) {
        $lines[] = "{$r['temps']} temporary file(s) from saves cut off part-way" . ($repair && $r['recovered'] === null ? ' (those over an hour old removed)' : ($repair ? ' (kept this time; see above)' : ''));
    }
    if ($r['damaged']) {
        $lines[] = count($r['damaged']) . ' damaged record(s): ' . implode(', ', array_slice($r['damaged'], 0, 5));
    }
    if ($r['missing']) {
        $lines[] = count($r['missing']) . ' folder entr(ies) whose file is missing: ' . implode(', ', array_slice($r['missing'], 0, 5));
    }
    if ($r['unreached']) {
        $lines[] = count($r['unreached']) . ' record(s) no folder reaches (kept; nothing is deleted)';
    }
    $faults += count($lines);
    $name = (string) ($u['name'] ?? $id);
    echo $name . ':' . ($lines ? implode("\n  ", array_merge([''], $lines)) : ' all in order') . ($r['encrypted'] ? "\n  (files encrypted: their folders can only be checked in the browser)" : '') . "\n";
}
exit($failed || ($faults && !$repair) ? 1 : 0);
