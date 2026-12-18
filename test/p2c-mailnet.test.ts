// mail_allow_plain is an on/off setting read like tomlin_link and allow_remote: only true, 1, 'true', 'on' or 'yes'
// turn it on; the text 'false' (or 'off', 'no', '0') written in config.php leaves it off. Skipped without PHP.
// Run: node --test test/p2c-mailnet.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, hasPhp } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const root = join(import.meta.dirname, '..');
const read = (name: string) => readFileSync(join(root, name), 'utf8').replace(/\r\n/g, '\n');

/**
 * mail_resolve on a listed own-network host over a plain connection, with mail_allow_plain written in config.php as
 * the given PHP value. A stand-in api_config() hands over that config; config_on() is http.php's own, copied as is.
 */
function plainWith(value: string): string {
  const configOn = /function config_on\([\s\S]*?\n\}\n/.exec(read('server/lib/http.php'))?.[0];
  assert.ok(configOn, 'http.php has config_on()');
  const dir = tempDir('tomlinos-p2c-mailnet-');
  const file = join(dir, 't.php');
  writeFileSync(file, `<?php
function api_config(): array { return ['mail_allow_hosts' => ['127.0.0.1:3143'], 'mail_allow_plain' => ${value}]; }
${configOn}
require ${JSON.stringify(join(root, 'server/lib/mailnet.php'))};
try { mail_resolve('127.0.0.1', 3143, 'none'); echo json_encode('allowed'); } catch (MailError $e) { echo json_encode('refused'); }`);
  return JSON.parse(execFileSync(PHP, [file], { env: { ...process.env, DESKTOP_DATA_DIR: dir }, encoding: 'utf8', timeout: 30000 }));
}

test('mail_allow_plain: on only for a yes, off for the text false, off, no or 0', { skip: !hasPhp && 'no PHP' }, () => {
  for (const on of ['true', '1', "'1'", "'true'", "'on'", "'yes'", "' Yes '"]) assert.equal(plainWith(on), 'allowed', `${on} turns it on`);
  for (const off of ['false', '0', "''", "'false'", "'off'", "'no'", "'0'", "'maybe'", 'null']) assert.equal(plainWith(off), 'refused', `${off} leaves it off`);
});

test('every page that loads mailnet.php loads http.php (where config_on lives) first', () => {
  assert.match(read('server/api/mail.php'), /require __DIR__ \. '\/\.\.\/lib\/http\.php';[\s\S]*require __DIR__ \. '\/\.\.\/lib\/mailnet\.php';/);
  // The calendar's subscriptions reach mailnet.php through icalfetch.php.
  assert.match(read('server/lib/icalfetch.php'), /require_once __DIR__ \. '\/mailnet\.php';/);
  assert.match(read('server/api/calendar.php'), /require __DIR__ \. '\/\.\.\/lib\/http\.php';[\s\S]*require __DIR__ \. '\/\.\.\/lib\/icalfetch\.php';/);
});
