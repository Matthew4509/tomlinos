<?php
// A picture sent to an AI model with a turn (the view_image tool: the picture open in Photo Editor or Pictures), checked
// before anything goes on. The rules, the same for the Local runner (OpenAI form, an image_url part) and Claude (an
// image block; Claude has no tools yet, so nothing sends one there now):
//   - PNG or JPEG only. WebP is refused: llama.cpp reads pictures with stb_image, which has no WebP, and the page sends
//     PNG or JPEG anyway;
//   - the picture itself, as base64, never an address: a web address (http, https, file or any other) would have the
//     runner or the server fetch it, a path for SSRF or for carrying data off;
//   - base64 strictly (decoded with strict on, then written out again, so what goes on is exactly what was checked);
//   - the bytes must start as the type says and be a picture PHP can read the size of: at most 1 MB and 2048 pixels a
//     side (the page sends 1024 at most), so the runner never unpacks a giant;
//   - at most AI_PICTURES_PER_TURN in one turn.
declare(strict_types=1);

const AI_PICTURE_TYPES = ['image/png', 'image/jpeg'];
/** The most bytes of one picture (decoded). */
const AI_PICTURE_MAX_BYTES = 1_000_000;
/** The longest side a picture may have. */
const AI_PICTURE_MAX_SIDE = 2048;
/** Pictures in one turn (the page sends at most 2 in one answer). */
const AI_PICTURES_PER_TURN = 2;
/** The most base64 letters of one picture. */
const AI_PICTURE_MAX_BASE64 = ((AI_PICTURE_MAX_BYTES + 2) / 3) * 4 + 4;
const AI_PICTURE_REFUSED = 'A picture sent with the question could not be taken: only a PNG or JPEG picture itself (at most 1 MB and 2048 pixels a side) is sent, never a web address.';

/**
 * A picture checked: its type, its base64 written out again from the bytes, and its size in pixels. Null when it breaks
 * any rule above. @return array{mime: string, base64: string, width: int, height: int}|null
 */
function ai_picture(mixed $mime, mixed $base64): ?array
{
    if (!is_string($mime) || !in_array($mime, AI_PICTURE_TYPES, true) || !is_string($base64)) {
        return null;
    }
    $n = strlen($base64);
    if ($n < 8 || $n > AI_PICTURE_MAX_BASE64 || $n % 4 !== 0 || !preg_match('#^[A-Za-z0-9+/]+={0,2}$#D', $base64)) {
        return null;
    }
    $raw = base64_decode($base64, true);
    if ($raw === false || $raw === '' || strlen($raw) > AI_PICTURE_MAX_BYTES || base64_encode($raw) !== $base64) {
        return null;
    }
    $magic = $mime === 'image/png' ? "\x89PNG\r\n\x1a\n" : "\xFF\xD8\xFF";
    if (!str_starts_with($raw, $magic)) {
        return null;
    }
    $size = @getimagesizefromstring($raw);
    if (!is_array($size) || ($size['mime'] ?? '') !== $mime) {
        return null;
    }
    [$w, $h] = [(int) $size[0], (int) $size[1]];
    if ($w < 1 || $h < 1 || $w > AI_PICTURE_MAX_SIDE || $h > AI_PICTURE_MAX_SIDE) {
        return null;
    }

    return ['mime' => $mime, 'base64' => $base64, 'width' => $w, 'height' => $h];
}

/** A picture in an OpenAI-form image_url: only "data:image/png;base64,..." or "data:image/jpeg;base64,...". */
function ai_picture_url(mixed $url): ?array
{
    if (!is_string($url) || strlen($url) > AI_PICTURE_MAX_BASE64 + 40 || !preg_match('#^data:(image/(?:png|jpeg));base64,([A-Za-z0-9+/]+={0,2})$#D', $url, $m)) {
        return null;
    }

    return ai_picture($m[1], $m[2]);
}

/** The tokens Claude counts for a picture (about width x height / 750, and Claude makes a bigger one smaller first). */
function ai_picture_tokens(array $p): int
{
    return min(1600, (int) ceil($p['width'] * $p['height'] / 750));
}
