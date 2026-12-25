<?php
// Mail the server sends by itself (an unlock link), through PHP's own mail(). Loaded by the sign-in door.
declare(strict_types=1);

/**
 * Sends one plain-text email with PHP's own mail() (cPanel hosts deliver it). The tests point DESKTOP_MAIL_LOG at a file,
 * and then the message is written there instead (only an environment variable can do that).
 */
function auth_send_mail(string $to, string $subject, string $text): bool
{
    $clean = static fn (string $v): string => trim(str_replace(["\r", "\n"], ' ', $v));
    $to = $clean($to);
    $subject = $clean($subject);
    $log = (string) getenv('DESKTOP_MAIL_LOG');
    if ($log !== '') {
        return file_put_contents($log, json_encode(['to' => $to, 'subject' => $subject, 'text' => $text]) . "\n", FILE_APPEND | LOCK_EX) !== false;
    }
    if (!function_exists('mail')) {
        return false;
    }
    $from = $clean((string) (api_config()['mail_from'] ?? ''));
    $headers = ['Content-Type: text/plain; charset=utf-8'];
    if ($from !== '' && filter_var($from, FILTER_VALIDATE_EMAIL)) {
        $headers[] = 'From: ' . $from;
    }

    return @mail($to, $subject, $text, implode("\r\n", $headers));
}
