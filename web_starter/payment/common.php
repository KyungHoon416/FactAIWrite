<?php
declare(strict_types=1);

final class GatewayFailure extends RuntimeException {}
final class HttpFailure extends RuntimeException
{
    public function __construct(public int $status, string $detail, public array $extra = [])
    {
        parent::__construct($detail);
    }
}

function conflict(string $code, string $message, array $fields = []): never
{
    throw new HttpFailure(409, $message, ['code' => $code] + $fields);
}

function invalid(): never
{
    throw new HttpFailure(422, '요청 내용을 확인해 주세요.');
}

function validId(mixed $value): bool
{
    return is_string($value) && preg_match('/^[a-zA-Z0-9_-]{1,64}$/D', $value);
}

function validOrder(mixed $value): bool
{
    return is_string($value) && preg_match('/^[a-zA-Z0-9_]{1,40}$/D', $value);
}

function safeCode(mixed $value): string
{
    return is_string($value) && preg_match('/^[A-Za-z0-9_.:+-]{1,40}$/D', $value) ? $value : 'other';
}

function decodeForm(string $raw): array
{
    $fields = [];
    foreach (explode('&', $raw) as $pair) {
        [$name, $value] = array_pad(explode('=', $pair, 2), 2, '');
        $name = urldecode($name);
        if ($name !== '') {
            $fields[$name] ??= urldecode($value);
        }
    }
    return $fields;
}

function nowKst(): DateTimeImmutable
{
    return new DateTimeImmutable('now', new DateTimeZone('Asia/Seoul'));
}

function dayKst(DateTimeImmutable $date): DateTimeImmutable
{
    return $date->setTimezone(new DateTimeZone('Asia/Seoul'))->setTime(0, 0);
}

function dayString(?DateTimeImmutable $date, int $offset = 0): ?string
{
    return $date ? dayKst($date)->modify("$offset days")->format('Y-m-d') : null;
}

function nextPeriod(DateTimeImmutable $date, string $cycle, ?int $anchor = null): DateTimeImmutable
{
    $start = dayKst($date);
    $month = $start->modify('first day of this month')->modify($cycle === 'monthly' ? '+1 month' : '+1 year');
    $day = min($anchor ?? (int)$start->format('j'), (int)$month->format('t'));
    return $month->setDate((int)$month->format('Y'), (int)$month->format('n'), $day);
}

function milliseconds(): string
{
    return (string)(int)(microtime(true) * 1000);
}

// The manuals specify a different field order for each request.
function digest(array $fields): string
{
    $pairs = [];
    foreach ($fields as $key => $value) {
        $pairs[] = $key.'='.$value;
    }
    return hash('sha256', implode('&', $pairs));
}

function authSignature(string $mid, string $ts, string $oid, string $price): string
{
    $values = ['mid' => $mid, 'tstamp' => $ts, 'MOID' => $oid, 'TotPrice' => $price];
    $order = [
        'TotPrice tstamp MOID', 'MOID mid tstamp', 'MOID tstamp mid', 'mid MOID tstamp',
        'mid tstamp MOID', 'tstamp mid MOID', 'tstamp MOID mid', 'TotPrice mid tstamp',
        'TotPrice tstamp mid', 'TotPrice MOID tstamp',
    ];
    $fields = [];
    foreach (explode(' ', $order[(int)substr($ts, -1)]) as $name) {
        $fields[$name] = $values[$name];
    }
    return digest($fields);
}

final readonly class Config
{
    public string $mode;
    public string $mid;
    public string $billingMid;
    public string $version;
    public bool $recurring;
    public string $scheduler;
    private string $key;
    private string $billingKey;
    private string $encryption;

    public function __construct(array $env)
    {
        $mode = strtolower(trim($env['HWT_PAYMENTS'] ?? 'off'));
        if (!in_array($mode, ['off','test','live'], true)) {
            throw new InvalidArgumentException();
        }
        $mid = trim($env['WELCOME_MID'] ?? '');
        $key = trim($env['WELCOME_SIGN_KEY'] ?? '');
        $bmid = trim($env['WELCOME_BILLING_MID'] ?? '');
        $bkey = trim($env['WELCOME_BILLING_SIGN_KEY'] ?? '');
        $encryption = base64_decode($env['BILLKEY_ENCRYPTION_KEY'] ?? '', true) ?: '';
        if ($mode === 'test') {
            // Public manual samples for the test environment only.
            if (!$mid || !$key) {
                [$mid, $key] = ['welcometst', 'QjZXWDZDRmxYUXJPYnMvelEvSjJ5QT09'];
            }
            if (!$bmid || !$bkey) {
                [$bmid, $bkey] = ['wpaybill01', 'b3VGY2R5ZzI5M2xCZzhrT0paQ1oxQT09'];
            }
            if (strlen($encryption) !== 32) {
                $encryption = hash('sha256', 'factaiwrite-test-mode-billing-keys-only', true);
            }
        }
        $this->mode = $mode === 'live' && (!$mid || !$key) ? 'off' : $mode;
        $this->mid = $mid;
        $this->billingMid = $bmid;
        $this->key = $key;
        $this->billingKey = $bkey;
        $this->encryption = $encryption;
        $this->recurring = $this->mode !== 'off' && $bmid && $bkey && strlen($encryption) === 32;
        $this->version = trim($env['PAYMENT_NOTICE_VERSION'] ?? '') ?: '2026-12-11';
        $this->scheduler = trim($env['PAYMENTS_SCHEDULER_SA'] ?? '');
    }

    public function host(string $type): string
    {
        $host = ['std' => 'stdpay', 'mobile' => 'mobile', 'api' => 'payapi'][$type];
        return ($this->mode === 'test' ? 't' : '').$host.'.paywelcome.co.kr';
    }

    public function mkey(bool $billing = false): string
    {
        return hash('sha256', $billing ? $this->billingKey : $this->key);
    }

    // Match existing AESGCM records exactly: nonce || ciphertext || tag.
    public function seal(string $value): string
    {
        $nonce = random_bytes(12);
        $cipher = openssl_encrypt($value, 'aes-256-gcm', $this->encryption, OPENSSL_RAW_DATA,
            $nonce, $tag, 'factai-billkey');
        if (!$this->recurring || $cipher === false) {
            throw new RuntimeException();
        }
        return base64_encode($nonce.$cipher.$tag);
    }

    public function open(string $sealed): string
    {
        $raw = base64_decode($sealed, true);
        if (!$this->recurring || !$raw || strlen($raw) <= 28) {
            throw new RuntimeException();
        }
        $plain = openssl_decrypt(substr($raw, 12, -16), 'aes-256-gcm', $this->encryption, OPENSSL_RAW_DATA,
            substr($raw, 0, 12), substr($raw, -16), 'factai-billkey');
        if ($plain === false) {
            throw new RuntimeException();
        }
        return $plain;
    }
}
