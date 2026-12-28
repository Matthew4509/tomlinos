<?php
// The picture check asked for after a wrong password (lib/auth.php decides when). Drawn by this server as an SVG of
// hand-drawn strokes (no letters as text, no outside service: a captcha from another company is blocked in some
// countries and tells that company who signs in). Each picture is five digits, bent and turned, over a few stray lines.
// It answers once, for five minutes. It slows a guessing program; the brakes and a good password do the real work.
declare(strict_types=1);

const CAPTCHA_TTL = 300;
const CAPTCHA_LENGTH = 5;
const CAPTCHA_MAX_KEPT = 500;
const CAPTCHA_MAX_PER_ADDRESS = 20;

/** Each digit as strokes on a 10 x 16 grid. 0 and 1 are left out: they look too like O and I. */
const CAPTCHA_GLYPHS = [
    '2' => 'M1 4 C2 0 9 0 9 4 C9 8 1 12 1 16 L9 16',
    '3' => 'M1 2 L9 2 L4 8 C10 8 10 16 5 16 C3 16 1 15 1 14',
    '4' => 'M7 16 L7 1 L1 11 L10 11',
    '5' => 'M9 1 L2 1 L1 8 C5 6 10 8 9 12 C8 16 3 16 1 14',
    '6' => 'M8 1 C2 3 1 9 1 12 C1 16 9 16 9 12 C9 8 2 8 1 12',
    '7' => 'M1 1 L9 1 L4 16',
    '8' => 'M5 8 C1 8 1 1 5 1 C9 1 9 8 5 8 C0 8 0 16 5 16 C10 16 10 8 5 8',
    '9' => 'M9 5 C9 0 1 0 1 5 C1 9 9 9 9 5 L8 16',
];

function captcha_file(string $dataDir): string
{
    return auth_dir($dataDir) . '/captcha.json';
}

/**
 * Runs $fn holding the pictures' own lock (accounts/.captcha.lock), not the accounts lock every sign-in and session
 * waits on, so a flood of picture requests cannot hold up anyone's sign-in. Nothing in it takes the accounts lock, so
 * the two can never wait for each other.
 */
function captcha_locked(string $dataDir, callable $fn): mixed
{
    $lock = fopen(auth_dir($dataDir) . '/.captcha.lock', 'c');
    if ($lock === false || !flock($lock, LOCK_EX)) {
        throw new RuntimeException('the pictures lock cannot be taken');
    }
    try {
        return $fn();
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

/**
 * The picture for an answer, as SVG text. A program must look at the picture to read it, not at its text: each digit's
 * strokes are worked out here into points (bent, turned and placed, each point nudged a little), cut into two or three
 * pieces, and every piece is written in a random order among the stray lines, all of them alike. So no piece of text
 * is the same from one picture to the next, nothing says where a digit sits, and the order says nothing either.
 */
function captcha_svg(string $answer): string
{
    $parts = [];
    $x = 14;
    foreach (str_split($answer) as $digit) {
        $angle = deg2rad(random_int(-22, 22));
        $scale = random_int(170, 215) / 100;
        $y = random_int(12, 22);
        $skew = tan(deg2rad(random_int(-12, 12)));
        // As the transform translate(x y) rotate(angle 5 8) skewX(skew) scale(scale) would draw it.
        $place = static function (array $p) use ($x, $y, $angle, $scale, $skew): array {
            $px = $p[0] * $scale;
            $py = $p[1] * $scale;
            $px += $skew * $py;
            $dx = $px - 5;
            $dy = $py - 8;

            return [$x + 5 + $dx * cos($angle) - $dy * sin($angle), $y + 8 + $dx * sin($angle) + $dy * cos($angle)];
        };
        foreach (captcha_strokes(CAPTCHA_GLYPHS[$digit]) as $stroke) {
            foreach (captcha_cut(array_map($place, $stroke)) as $piece) {
                $parts[] = captcha_line($piece, captcha_ink(), random_int(8, 14) / 10);
            }
        }
        $x += random_int(30, 36);
    }
    // Stray lines across the digits, so the strokes cannot simply be read off one by one. They are drawn lighter than
    // the digits, so a person (poor eyesight too) still reads the digits: the real guard is the hold after five wrong
    // answers and the rate limit, not the picture.
    for ($i = 0; $i < 6; $i++) {
        $stray = captcha_points([random_int(0, 40), random_int(5, 65)], [random_int(40, 90), random_int(0, 70)], [random_int(100, 160), random_int(0, 70)], [random_int(160, 200), random_int(5, 65)], 12);
        $parts[] = captcha_line($stray, captcha_light_ink(), random_int(8, 14) / 10);
    }
    shuffle($parts);

    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 70" width="200" height="70"><rect width="200" height="70" fill="#f4f1e8"/>' . implode('', $parts) . '</svg>';
}

/**
 * One digit piece's colour: every piece of every digit gets its own from the same range of dark inks, so the pieces
 * cannot be sorted into digits by colour or width without looking at the picture.
 */
function captcha_ink(): string
{
    return sprintf('#%02x%02x%02x', random_int(20, 110), random_int(20, 110), random_int(40, 130));
}

/** One stray line's colour: a light grey, a little different for each line, well lighter than any digit's ink. */
function captcha_light_ink(): string
{
    return sprintf('#%02x%02x%02x', random_int(140, 160), random_int(145, 165), random_int(160, 180));
}

/**
 * A glyph's strokes (M, L and C commands on its grid) as lists of points, curves worked out into short straight steps.
 *
 * @return list<list<array{0: float, 1: float}>>
 */
function captcha_strokes(string $d): array
{
    preg_match_all('/([MLC])([^MLC]*)/', $d, $m, PREG_SET_ORDER);
    $strokes = [];
    $at = [0.0, 0.0];
    foreach ($m as [, $cmd, $args]) {
        $n = array_map('floatval', preg_split('/\s+/', trim($args)) ?: []);
        if ($cmd === 'M') {
            $at = [$n[0], $n[1]];
            $strokes[] = [$at];
        } elseif ($cmd === 'L') {
            $at = [$n[0], $n[1]];
            $strokes[count($strokes) - 1][] = $at;
        } else {
            $points = captcha_points($at, [$n[0], $n[1]], [$n[2], $n[3]], [$n[4], $n[5]], 6);
            array_shift($points);
            array_push($strokes[count($strokes) - 1], ...$points);
            $at = [$n[4], $n[5]];
        }
    }

    return $strokes;
}

/** A curve from $a to $d (control points $b, $c) as $steps + 1 points. */
function captcha_points(array $a, array $b, array $c, array $d, int $steps): array
{
    $out = [];
    for ($i = 0; $i <= $steps; $i++) {
        $t = $i / $steps;
        $u = 1 - $t;
        $out[] = [
            $u * $u * $u * $a[0] + 3 * $u * $u * $t * $b[0] + 3 * $u * $t * $t * $c[0] + $t * $t * $t * $d[0],
            $u * $u * $u * $a[1] + 3 * $u * $u * $t * $b[1] + 3 * $u * $t * $t * $c[1] + $t * $t * $t * $d[1],
        ];
    }

    return $out;
}

/** A stroke cut into one to three pieces that meet end to end, at random places. */
function captcha_cut(array $points): array
{
    $pieces = [];
    while (count($points) > 3 && random_int(0, 2) > 0) {
        $at = random_int(1, count($points) - 2);
        $pieces[] = array_slice($points, 0, $at + 1);
        $points = array_slice($points, $at);
        if (count($pieces) === 2) {
            break;
        }
    }
    $pieces[] = $points;

    return $pieces;
}

/** One piece as an SVG path of straight steps, each point nudged by up to half a unit. */
function captcha_line(array $points, string $colour, float $width): string
{
    $text = 'M' . implode(' L', array_map(static fn (array $p): string => sprintf('%.1f %.1f', $p[0] + random_int(-5, 5) / 10, $p[1] + random_int(-5, 5) / 10), $points));

    return sprintf('<path d="%s" fill="none" stroke="%s" stroke-width="%.1f" stroke-linecap="round" stroke-linejoin="round"/>', $text, $colour, $width);
}

/** A new picture for this address: its id and SVG. The answer is kept only as a hash. */
function captcha_new(string $dataDir, string $ip): array
{
    $answer = '';
    $digits = array_keys(CAPTCHA_GLYPHS);
    for ($i = 0; $i < CAPTCHA_LENGTH; $i++) {
        $answer .= (string) $digits[random_int(0, count($digits) - 1)];
    }
    $id = bin2hex(random_bytes(12));
    captcha_locked($dataDir, static function () use ($dataDir, $ip, $id, $answer): void {
        $now = time();
        $kept = array_filter(auth_read_mendable(captcha_file($dataDir), []), static fn ($c) => is_array($c) && auth_until_live($c['until'] ?? 0, CAPTCHA_TTL));
        // One address cannot pile up pictures; the oldest of its own go first.
        $mine = array_keys(array_filter($kept, static fn ($c) => ($c['ip'] ?? '') === $ip));
        foreach (array_slice($mine, 0, max(0, count($mine) - CAPTCHA_MAX_PER_ADDRESS + 1)) as $old) {
            unset($kept[$old]);
        }
        $kept[$id] = ['hash' => hash('sha256', $answer), 'until' => $now + CAPTCHA_TTL, 'ip' => $ip];
        // Full: the address holding the most pictures gives up its oldest, not whoever asked longest ago. Otherwise a few
        // dozen addresses asking for pictures non-stop push out a real visitor's picture before they can answer it.
        while (count($kept) > CAPTCHA_MAX_KEPT) {
            $per = array_count_values(array_map(static fn ($c) => (string) ($c['ip'] ?? ''), $kept));
            arsort($per);
            $most = (string) array_key_first($per);
            foreach ($kept as $k => $c) {
                if ((string) ($c['ip'] ?? '') === $most) {
                    unset($kept[$k]);
                    break;
                }
            }
        }
        auth_write_json(captcha_file($dataDir), $kept);
    });

    // The server tests set DESKTOP_TEST_CAPTCHA to read the answer (only an environment variable can; never on a live site).
    return ['id' => $id, 'svg' => captcha_svg($answer)] + (getenv('DESKTOP_TEST_CAPTCHA') === '1' ? ['answer' => $answer] : []);
}

/** Whether the answer matches its picture. Either way the picture is used up. */
function captcha_check(string $dataDir, string $id, string $answer): bool
{
    if (!preg_match('/^[0-9a-f]{24}$/D', $id)) {
        return false;
    }

    return captcha_locked($dataDir, static function () use ($dataDir, $id, $answer): bool {
        $kept = auth_read_mendable(captcha_file($dataDir), []);
        $c = $kept[$id] ?? null;
        unset($kept[$id]);
        auth_write_json(captcha_file($dataDir), $kept);

        return is_array($c) && auth_until_live($c['until'] ?? 0, CAPTCHA_TTL) && hash_equals((string) $c['hash'], hash('sha256', preg_replace('/\s+/', '', $answer) ?? ''));
    });
}
