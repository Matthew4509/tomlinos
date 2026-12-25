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

/**
 * Thrown while waiting for the AI to begin its answer (before its headers came) when the pulse says the page has gone:
 * the request to the AI was cut off there. Not a network fault, so the AI library never sends the request again.
 */
final class AiPageGone extends RuntimeException
{
}

/**
 * The extra request options for a streamed answer with a pulse: it is sent through cURL, waited for here a short step at
 * a time, so the pulse is called every AI_PULSE seconds from the moment it is sent, not only once the AI's headers came
 * (PHP's own reader waits for those without a word, so a Stop or a closed tab went unnoticed meanwhile). None without
 * a pulse or without the cURL extension: then it goes as before.
 */
function ai_stream_options(?Closure $pulse): array
{
    if ($pulse === null || !function_exists('curl_multi_exec')) {
        return [];
    }

    return ['handler' => GuzzleHttp\HandlerStack::create(new AiPulsedCurl($pulse))];
}

/**
 * Sends a streamed request through cURL and waits for the answer's headers a short step at a time, calling the pulse
 * every AI_PULSE seconds; when it says the page has gone, the request is cut off (AiPageGone). The answer's body then
 * arrives as it comes (AiCurlBody).
 */
final class AiPulsedCurl
{
    public function __construct(private Closure $pulse)
    {
    }

    public function __invoke(Psr\Http\Message\RequestInterface $request, array $options): GuzzleHttp\Promise\PromiseInterface
    {
        // PHP's reader is not used here: its options mean nothing to cURL. A quiet answer is timed by AiStreamingBody.
        // The time limit is kept as PHP's reader kept it: for the wait until the answer begins, not for the whole
        // answer (cURL's own would cut a long answer off part-way).
        $limit = (float) ($options['timeout'] ?? 0);
        unset($options['stream'], $options['read_timeout'], $options['timeout']);
        $multi = new GuzzleHttp\Handler\CurlMultiHandler(['select_timeout' => 0.25]);
        $body = new AiCurlBody($multi);
        $headers = null;
        $options['sink'] = $body;
        $options['on_headers'] = static function (Psr\Http\Message\ResponseInterface $r) use (&$headers): void {
            // "100 Continue" and the like are not the answer.
            if ($r->getStatusCode() >= 200) {
                $headers = $r;
            }
        };
        $sent = $multi($request, $options);
        $body->transfer = $sent;
        $began = $pulsed = microtime(true);
        while ($headers === null && GuzzleHttp\Promise\Is::pending($sent)) {
            $multi->tick();
            if ($limit > 0 && microtime(true) - $began >= $limit) {
                $sent->cancel();
                throw new GuzzleHttp\Exception\ConnectException('the answer did not begin within ' . $limit . ' seconds', $request);
            }
            if (microtime(true) - $pulsed >= AI_PULSE) {
                $pulsed = microtime(true);
                if (($this->pulse)()) {
                    $sent->cancel();
                    throw new AiPageGone('the page went away before the answer began');
                }
            }
        }

        // No headers: it failed (the promise says how) or ended at once.
        return $headers === null ? $sent : GuzzleHttp\Promise\Create::promiseFor($headers);
    }
}

/**
 * The body of a streamed answer sent through cURL (AiPulsedCurl): cURL writes into it as the answer arrives, and a read
 * runs the transfer on until something has come, it ended, or AI_PULSE seconds passed. Then it answers '' with
 * 'timed_out' set, as PHP's reader does after its read time limit, so AiStreamingBody calls the pulse.
 */
final class AiCurlBody implements Psr\Http\Message\StreamInterface
{
    /** The transfer, once it began. */
    public ?GuzzleHttp\Promise\PromiseInterface $transfer = null;
    private string $buffer = '';
    private bool $timedOut = false;
    private bool $closed = false;
    /** True once a failed transfer was said (thrown) by a read. */
    private bool $failureSaid = false;

    public function __construct(private GuzzleHttp\Handler\CurlMultiHandler $multi)
    {
    }

    public function write($string): int
    {
        $this->buffer .= (string) $string;

        return strlen((string) $string);
    }

    public function read($length): string
    {
        $length = (int) $length;
        $this->timedOut = false;
        if ($this->closed || $length <= 0) {
            return '';
        }
        $until = microtime(true) + AI_PULSE;
        while ($this->buffer === '' && $this->running() && microtime(true) < $until) {
            $this->multi->tick();
        }
        if ($this->buffer === '') {
            if ($this->running()) {
                $this->timedOut = true;
            } elseif (!$this->failureSaid && $this->transfer !== null && GuzzleHttp\Promise\Is::rejected($this->transfer)) {
                // Cut off part-way (the connection dropped, the time limit passed): said as PHP's reader says it.
                $this->failureSaid = true;
                try {
                    $this->transfer->wait();
                } catch (Throwable $e) {
                    throw new RuntimeException('the answer broke off: ' . $e->getMessage(), 0, $e);
                }
            }

            return '';
        }
        $part = substr($this->buffer, 0, $length);
        $this->buffer = (string) substr($this->buffer, strlen($part));

        return $part;
    }

    private function running(): bool
    {
        return $this->transfer !== null && GuzzleHttp\Promise\Is::pending($this->transfer);
    }

    public function eof(): bool
    {
        if ($this->closed) {
            return true;
        }

        return $this->buffer === '' && !$this->running() && ($this->failureSaid || $this->transfer === null || !GuzzleHttp\Promise\Is::rejected($this->transfer));
    }

    /** Hangs up on the AI: the transfer ends here, and with it what the AI writes (and charges for). */
    public function close(): void
    {
        $this->closed = true;
        $this->buffer = '';
        if ($this->running()) {
            $this->transfer->cancel();
        }
    }

    public function getContents(): string
    {
        $all = '';
        while (!$this->eof()) {
            $all .= $this->read(65536);
        }

        return $all;
    }

    public function __toString(): string
    {
        try {
            return $this->getContents();
        } catch (Throwable) {
            return '';
        }
    }

    public function getMetadata($key = null)
    {
        $meta = ['timed_out' => $this->timedOut, 'unread_bytes' => strlen($this->buffer), 'eof' => $this->eof(), 'seekable' => false];

        return $key === null ? $meta : ($meta[$key] ?? null);
    }

    public function detach()
    {
        $this->close();

        return null;
    }

    public function getSize(): ?int
    {
        return null;
    }

    public function tell(): int
    {
        throw new RuntimeException('a streamed answer has no position');
    }

    public function isSeekable(): bool
    {
        return false;
    }

    public function seek($offset, $whence = SEEK_SET): void
    {
        throw new RuntimeException('a streamed answer cannot be wound back');
    }

    public function rewind(): void
    {
        $this->seek(0);
    }

    public function isWritable(): bool
    {
        return !$this->closed;
    }

    public function isReadable(): bool
    {
        return true;
    }
}
