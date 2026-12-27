<?php
// The one rule for dates a server remembers to refuse replays (the store's app list, the System update's note): a date
// more than a day ahead of this server's clock cannot be honest (the signing machine's clock ran fast, or this server's
// runs slow). Such a date is refused and never remembered, and one remembered before this rule is not believed, so one
// slip can never block every real list or note until that date comes.
declare(strict_types=1);

/** A day: room for time zones and small clock errors on either side. */
const SEEN_AHEAD_ALLOWANCE = 86400;

/** True when $time (seconds since 1970) is more than a day ahead of this server's clock ($now, for the tests). */
function seen_too_far_ahead(int $time, ?int $now = null): bool
{
    return $time > ($now ?? time()) + SEEN_AHEAD_ALLOWANCE;
}

/** The same for a date written as text (2026-12-28, or a full time); a date that cannot be read is not ahead. */
function seen_date_too_far_ahead(string $date, ?int $now = null): bool
{
    $time = strtotime($date);

    return $time !== false && seen_too_far_ahead($time, $now);
}
