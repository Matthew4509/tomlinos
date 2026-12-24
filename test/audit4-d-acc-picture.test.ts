// Decision on ACC4-P2-12 (sign-in picture check): the stray lines are drawn lighter than the digits again, so people can
// read the digits, while every piece of every digit keeps its own ink and width (so the digits cannot be sorted by look).
// Needs PHP: set PHP_BIN to its path, or have "php" on the PATH.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { PHP, hasPhp } from './php-bin.ts';

const noPhp = !hasPhp && 'no PHP';
const root = join(import.meta.dirname, '..');

function svgs(answer: string, n: number): string[] {
  const r = spawnSync(PHP, ['-d', 'display_errors=0', '-r', `require 'server/lib/http.php'; require 'server/lib/captcha.php'; $o = []; for ($i = 0; $i < ${n}; $i++) { $o[] = captcha_svg('${answer}'); } echo json_encode($o);`],
    { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return JSON.parse(r.stdout) as string[];
}
const strokes = (svg: string) => [...svg.matchAll(/<path [^>]*stroke="#([0-9a-f]{6})" stroke-width="([^"]+)"/g)].map(m => ({ ink: m[1], width: m[2] }));
const light = (hex: string) => {
  const [r, g, b] = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

test('the stray lines alone (no digits) are all light', { skip: noPhp }, () => {
  for (const svg of svgs('', 20)) {
    const lines = strokes(svg);
    assert.equal(lines.length, 6);
    for (const l of lines) assert.ok(light(l.ink) >= 135, `a stray line is dark: #${l.ink}`);
  }
});

test('with digits: six light stray lines, every digit piece dark and of its own look', { skip: noPhp }, () => {
  for (const svg of svgs('23456', 20)) {
    const all = strokes(svg);
    const strays = all.filter(l => light(l.ink) >= 135);
    const digits = all.filter(l => light(l.ink) < 135);
    assert.equal(strays.length, 6, 'six stray lines, all lighter than the digits');
    assert.ok(digits.length >= 5, `only ${digits.length} digit pieces`);
    for (const d of digits) assert.ok(light(d.ink) <= 115, `a digit piece is too light to read: #${d.ink}`);
    const counts = new Map<string, number>();
    for (const d of digits) counts.set(`${d.ink} ${d.width}`, (counts.get(`${d.ink} ${d.width}`) ?? 0) + 1);
    assert.ok(Math.max(...counts.values()) <= 2, 'digit pieces share one ink and width');
    assert.ok(new Set(strays.map(s => s.ink)).size >= 2 || strays.length < 2, 'every stray line one fixed ink');
  }
});
