<?php
// Reading a streamed AI answer as it arrives (Claude's and OpenRouter's), through the HTTP library the server ships.
declare(strict_types=1);

require_once __DIR__ . '/../vendor/autoload.php';

/**
 * How often, in seconds, a quiet stretch of a streamed answer (a slow first word, a model thinking, pings or comments
 * that carry no words) asks whether the page is still there (AiStreamingBody's pulse). The read's time limit then.
 */
const AI_PULSE = 1;
/** The longest a streamed answer may send nothing at all before it counts as broken off (the read time limit before). */
const AI_QUIET_MAX = 120;

/**
 * An answer's body as it arrives, for a streamed answer (Claude's and OpenRouter's). PHP's reader of a chunked answer
 * waits until it has the whole length asked for (8 KB), so a streamed answer reached the page only at its end, and Stop
 * could not end the request to the AI part-way (AI4-P1-5). Here a read waits only for the first byte, then takes what
 * has already come.
 *
 * With a pulse (read with a time limit of AI_PULSE): at least once every AI_PULSE seconds, words or none, the pulse is
 * called; it writes something the page passes over and says whether the page has gone (Stop). Then the body reads as
 * ended ($stopped), so the request upstream ends there and not at the next words, which may be minutes away.
 */
final class AiStreamingBody implements Psr\Http\Message\StreamInterface
{
    use GuzzleHttp\Psr7\StreamDecoratorTrait;

    /** True once the pulse said the page has gone: nothing more is read. */
    public bool $stopped = false;
    private ?Closure $pulse;
    private float $pulsed;

    public function __construct(Psr\Http\Message\StreamInterface $stream, ?callable $pulse = null)
    {
        $this->stream = $stream;
        $this->pulse = $pulse === null ? null : Closure::fromCallable($pulse);
        $this->pulsed = microtime(true);
    }

    public function eof(): bool
    {
        return $this->stopped || $this->stream->eof();
    }

    public function read($length): string
    {
        $length = (int) $length;
        if ($length <= 0 || $this->stopped) {
            return '';
        }
        $quietSince = microtime(true);
        while (($first = $this->firstByte()) === null) {
            // AI_PULSE seconds with nothing at all.
            if (microtime(true) - $quietSince >= AI_QUIET_MAX) {
                throw new RuntimeException('the answer sent nothing for ' . AI_QUIET_MAX . ' seconds');
            }
            if ($this->beat()) {
                return '';
            }
        }
        // Something came, but maybe only pings or comments: asked as often all the same.
        if ($this->pulse !== null && microtime(true) - $this->pulsed >= AI_PULSE && $this->beat()) {
            return '';
        }
        if ($first === '' || $length === 1) {
            return $first;
        }
        $waiting = $this->stream->getMetadata('unread_bytes');

        return is_int($waiting) && $waiting > 0 ? $first . $this->stream->read(min($waiting, $length - 1)) : $first;
    }

    /** The next byte, '' at the end, or null when the read's time limit passed with nothing (only with a pulse). */
    private function firstByte(): ?string
    {
        try {
            $byte = $this->stream->read(1);
        } catch (RuntimeException $e) {
            if ($this->pulse !== null && $this->stream->getMetadata('timed_out') === true) {
                return null;
            }
            throw $e;
        }

        return $byte === '' && $this->pulse !== null && $this->stream->getMetadata('timed_out') === true ? null : $byte;
    }

    /** Calls the pulse; true (and stopped from then on) when it says the page has gone. */
    private function beat(): bool
    {
        $this->pulsed = microtime(true);
        if (($this->pulse)()) {
            $this->stopped = true;
        }

        return $this->stopped;
    }
}
