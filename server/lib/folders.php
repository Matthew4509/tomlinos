<?php
// Deleting a folder of the server's own and everything in it, never following a link out of it.
declare(strict_types=1);

/**
 * Deletes a folder of the server's own (an update's backup or unpacked files, an app's folder) and everything in it.
 * A link to a folder in it, or the folder itself when it is a link, is removed itself, never followed: is_dir() follows
 * it, and emptying it would empty the folder it points at, which may be people's data.
 */
function folder_remove(string $dir): void
{
    if (folder_is_link($dir)) {
        @unlink($dir) || @rmdir($dir);

        return;
    }
    if (!is_dir($dir)) {
        return;
    }
    foreach (scandir($dir) ?: [] as $n) {
        if ($n === '.' || $n === '..') {
            continue;
        }
        $p = $dir . '/' . $n;
        if (folder_is_link($p)) {
            // A link to a folder is taken away with rmdir on Windows, with unlink elsewhere.
            @unlink($p) || @rmdir($p);
        } else {
            is_dir($p) ? folder_remove($p) : @unlink($p);
        }
    }
    @rmdir($dir);
}

/**
 * A symlink, or on Windows also a junction, which is_link() does not report there: such a path resolves to somewhere
 * other than its own place in its folder.
 */
function folder_is_link(string $path): bool
{
    if (is_link($path)) {
        return true;
    }
    if (PHP_OS_FAMILY !== 'Windows') {
        return false;
    }
    $real = realpath($path);
    $parent = realpath(dirname($path));

    return $real !== false && $parent !== false && strcasecmp($real, rtrim($parent, '\\/') . '\\' . basename($path)) !== 0;
}
