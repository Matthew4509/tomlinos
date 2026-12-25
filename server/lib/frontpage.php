<?php
// The front page setting: what the site shows anyone not signed in (accounts/site.json). Loaded by the sign-in door.
declare(strict_types=1);

/**
 * What the site shows anyone not signed in: "reader" (a book reader with Sherlock Holmes and a small Log in link, so
 * a visitor or a bot finds only old books), or "signin" (the TOMLIN OS sign-in). Chosen by the owner; the Reader is the
 * default.
 */
const AUTH_FRONTS = ['reader', 'signin'];

function auth_front(string $dataDir): string
{
    $s = auth_read_mendable(auth_dir($dataDir) . '/site.json', []);
    $front = is_array($s) ? (string) ($s['front'] ?? 'reader') : 'reader';

    return in_array($front, AUTH_FRONTS, true) ? $front : 'reader';
}

function auth_save_front(string $dataDir, string $front): void
{
    auth_write_json(auth_dir($dataDir) . '/site.json', ['front' => $front]);
}
