<?php
declare(strict_types=1);

// Private PG client. Never serve this file, print request data or follow redirects.
if (PHP_SAPI !== 'cli' && !defined('FACTAI_STANDARD_RETURN')) {
    http_response_code(404);
    exit;
}

function welcomeClient(string $url, bool $standard = false): CurlHandle|Closure
{
    if (!preg_match('~\Ahttps://(?:[a-z0-9-]+\.)*paywelcome\.co\.kr(?::443)?(?:[/?][^\x00-\x20\\\\#]*)?\z~iD', $url)) {
        throw new InvalidArgumentException();
    }
    if ($standard) {
        return static fn(string $data): string => welcomeSocketPost($url, $data, welcomeSocket(...));
    }
    $ch = curl_init($url);
    if (!$ch || !curl_setopt_array($ch, [
        CURLOPT_HTTP_VERSION => CURL_HTTP_VERSION_1_0,
        CURLOPT_CONNECTTIMEOUT => 5,
        CURLOPT_TIMEOUT => 20,
        CURLOPT_SSL_VERIFYPEER => true,
        CURLOPT_SSL_VERIFYHOST => 2,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_PROXY => '',
        CURLOPT_RETURNTRANSFER => true,
    ])) {
        throw new RuntimeException();
    }
    return $ch;
}

// Standard approvals and network cancellations only. Use PHP's
// verified TLS defaults. Never replay a POST after a partial write or read.
function welcomeSocket(string $host)
{
    $start = hrtime(true);
    $socket = @fsockopen('ssl://'.$host, 443, $errno, $message, 5);
    if (!$socket) {
        $timeout = in_array($errno, [60, 110, 10060], true) || hrtime(true) - $start >= 5_000_000_000;
        throw new RuntimeException('', $timeout ? 28 : ($errno === 0 ? 35 : 7));
    }
    return $socket;
}

function welcomeSocketPost(string $url, string $data, Closure $open): string
{
    $parts = parse_url($url);
    $host = $parts['host'];
    $path = ($parts['path'] ?? '/').(isset($parts['query']) ? '?'.$parts['query'] : '');
    $request = "POST $path HTTP/1.0\r\nConnection: close\r\nHost: $host\r\n"
        ."Content-Type: application/x-www-form-urlencoded\r\nContent-Length: ".strlen($data)
        ."\r\nAccept: */*\r\n\r\n".$data;
    $socket = $open($host);
    try {
        $deadline = hrtime(true) + 15_000_000_000;
        $limit = static function () use ($socket, $deadline): void {
            $us = intdiv($deadline - hrtime(true), 1000);
            if ($us <= 0 || stream_get_meta_data($socket)['timed_out']) {
                throw new RuntimeException('', 28);
            }
            stream_set_timeout($socket, intdiv($us, 1000000), $us % 1000000);
        };
        for ($pos = 0; $pos < strlen($request); $pos += $written) {
            $limit();
            $written = @fwrite($socket, substr($request, $pos));
            if (!$written) {
                $limit();
                throw new RuntimeException('', 55);
            }
        }
        $response = '';
        $length = null;
        $headers = true;
        while ($headers || $length === null || strlen($response) < $length) {
            $limit();
            $chunk = @fread($socket, 8192);
            if ($chunk === false || $chunk === '') {
                $limit();
                if ($chunk === '' && feof($socket) && !$headers && $length === null) {
                    break;
                }
                throw new RuntimeException('', 56);
            }
            $response .= $chunk;
            if ($headers) {
                $end = strpos($response, "\r\n\r\n");
                if (($end === false ? strlen($response) : $end) > 16384) {
                    throw new RuntimeException('', 23);
                }
                if ($end === false) {
                    continue;
                }
                $head = substr($response, 0, $end);
                $response = substr($response, $end + 4);
                $headers = false;
                if (!preg_match('~^HTTP/1\.[01] 2\d\d(?: |\\r|$)~', $head)
                    || preg_match('/^Transfer-Encoding:/im', $head)) {
                    throw new RuntimeException('', 22);
                }
                if (preg_match_all('/^Content-Length:([^\r\n]*)/im', $head, $matches)) {
                    if (count($matches[1]) !== 1 || !ctype_digit(trim($matches[1][0]))) {
                        throw new RuntimeException('', 56);
                    }
                    $length = (int)trim($matches[1][0]);
                }
            }
            if (strlen($response) > 65536 || $length > 65536) {
                throw new RuntimeException('', 23);
            }
        }
        if ($length !== null && strlen($response) !== $length) {
            throw new RuntimeException('', 56);
        }
        return $response;
    } finally {
        fclose($socket);
    }
}

function welcomePost(CurlHandle|Closure $ch, array $fields): string
{
    if (array_key_exists('authToken', $fields)) {
        // PC approval and its network cancellation use the same original token + timestamp.
        if (!is_string($fields['authToken']) || $fields['authToken'] === '' ||
            !preg_match('/^\d{13}$/D', $fields['timestamp'] ?? '')) {
            throw new InvalidArgumentException();
        }
        $fields['signature'] = hash('sha256', 'authToken='.$fields['authToken'].'&timestamp='.$fields['timestamp']);
    }
    $data = http_build_query($fields, '', '&', PHP_QUERY_RFC1738);
    if ($ch instanceof Closure) {
        return $ch($data);
    }
    $body = '';
    if (!curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_HTTPHEADER => ['Content-Type: application/x-www-form-urlencoded; charset=UTF-8', 'Expect:'],
        CURLOPT_POSTFIELDS => $data,
        CURLOPT_WRITEFUNCTION => static function ($handle, string $chunk) use (&$body): int {
            if (strlen($body) + strlen($chunk) > 65536) {
                return 0;
            }
            $body .= $chunk;
            return strlen($chunk);
        },
    ])) {
        throw new RuntimeException();
    }
    if (curl_exec($ch) === false) {
        // Only a numeric transport code crosses the error boundary.
        throw new RuntimeException('', curl_errno($ch));
    }
    $status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    if ($status < 200 || $status >= 300) {
        throw new RuntimeException('', 22);
    }
    return $body; // Binary safe: the mobile response can be EUC-KR.
}

final class Gateway
{
    public function __construct(private Config $config, private Closure $connect) {}

    public function accepts(mixed $url, string $kind): bool
    {
        if (!is_string($url)) {
            return false;
        }
        $host = preg_quote($this->config->host($kind), '~');
        return (bool)preg_match('~\Ahttps://'.$host.'(?::443)?/[^\x00-\x20\\\\#]*\z~iD', $url);
    }

    private function send(string $url, array $data, bool $mobile = false, bool $standard = false): array
    {
        try {
            $body = welcomePost(($this->connect)($url, $standard), $data);
            if ($mobile) {
                if (!preg_match('//u', $body)) {
                    $body = iconv('EUC-KR', 'UTF-8', $body);
                }
                $reply = decodeForm(trim($body));
            } else {
                $reply = json_decode($body, true, 16, JSON_THROW_ON_ERROR);
            }
            if (!is_array($reply) || !$reply || array_is_list($reply)) {
                throw new RuntimeException();
            }
            return $reply;
        } catch (Throwable $e) {
            $code = $e instanceof RuntimeException ? $e->getCode() : 0;
            error_log('payment_failed gateway='.match ($code) {
                6 => 'dns', 7 => 'connect', 22 => 'http', 23 => 'oversize', 28 => 'timeout',
                35, 60 => 'tls', 52, 55, 56 => 'io', default => 'invalid_reply',
            });
            throw new GatewayFailure();
        }
    }

    public function pc(string $url, array $fields): array
    {
        if (!$this->accepts($url, 'std')) {
            throw new GatewayFailure();
        }
        return $this->send($url, $fields, standard: true);
    }

    public function mobile(string $url, string $tid, string $mid): array
    {
        if (!$this->accepts($url, 'mobile')) {
            throw new GatewayFailure();
        }
        return $this->send($url, ['P_TID' => $tid, 'P_MID' => $mid], mobile: true, standard: true);
    }

    private function api(string $path, array $fields, bool $billing): array
    {
        $mid = $billing ? $this->config->billingMid : $this->config->mid;
        $ts = nowKst()->format('YmdHis');
        $signed = ['mid' => $mid, 'mkey' => $this->config->mkey($billing)];
        if ($path === 'billing/billpay') {
            $signed += ['oid' => $fields['oid'], 'price' => $fields['price']];
        }
        return $this->send('https://'.$this->config->host('api').'/'.$path, $fields + [
            'mid' => $mid, 'timestamp' => $ts, 'signature' => digest($signed + ['timestamp' => $ts]),
        ]);
    }

    public function cancel(string $tid, int $amount, bool $billing, bool $auth = false): bool
    {
        if (!validId($tid)) {
            return false;
        }
        $data = ['payType' => 'card', 'tid' => $tid, 'price' => (string)$amount, 'currency' => 'WON'];
        if ($auth) {
            $data['cancelType'] = 'C';
        }
        $reply = $this->api('cancel/cancel', $data, $billing);
        return ($reply['ResultCode'] ?? '') === '00';
    }

    public function revoke(string $key): void
    {
        try {
            $reply = $this->api('billing/billkey/delete', ['billkey' => $key], true);
            if (($reply['ResultCode'] ?? '') !== '00') {
                error_log('payment_failed stage=delete_billing_key');
            }
        } catch (GatewayFailure) {
            error_log('payment_failed stage=delete_billing_key');
        }
    }

    public function charge(string $oid, array $order, string $billkey): array
    {
        $amount = (string)$order['amount'];
        try {
            $r = $this->api('billing/billpay', [
                'oid' => $oid, 'goodsName' => 'FactAi '.($order['planName'] ?? $order['planCode']),
                'price' => $amount, 'buyerName' => 'FactAi 회원', 'billkey' => $billkey,
            ], true);
        } catch (GatewayFailure) {
            return ['unknown', ''];
        }
        if (!is_string($r['ResultCode'] ?? null) || $r['ResultCode'] === '') {
            return ['unknown', ''];
        }
        if ($r['ResultCode'] !== '00') {
            return ['failed', safeCode($r['ResultCode'])];
        }
        $tid = $r['tid'] ?? '';
        if (!validId($tid) || (string)($r['Price'] ?? '') !== $amount || ($r['oid'] ?? $oid) !== $oid) {
            return ['mismatch', validId($tid) ? $tid : ''];
        }
        return ['paid', $tid];
    }

    public function forms(string $oid, array $order, string $buyer, string $origin): array
    {
        $cfg = $this->config;
        $buyer = iconv_substr($buyer, 0, 15, 'UTF-8');
        $amount = (string)$order['amount'];
        $billing = $order['mode'] === 'recurring';
        $mid = $billing ? $cfg->billingMid : $cfg->mid;
        $mkey = $cfg->mkey($billing);
        $ts = milliseconds();
        $mobile = [
            'P_MID' => $mid, 'P_OID' => $oid, 'P_AMT' => $amount, 'P_UNAME' => $buyer,
            'P_GOODS' => $order['goodname'], 'P_NEXT_URL' => $origin.'/api/payments/welcome/mobile-return',
            'P_NOTI' => $oid, 'P_TIMESTAMP' => $ts, 'P_CHARSET' => 'utf8',
            'P_SIGNATURE' => digest(['mkey' => $mkey, 'P_AMT' => $amount, 'P_OID' => $oid, 'P_TIMESTAMP' => $ts]),
            'P_RESERVED' => ($billing ? 'card_bill=Y&' : '').'twotrs_isp=Y&',
        ];
        if ($billing) {
            $mobile['P_OFFER_PERIOD'] = $order['cycle'] === 'monthly' ? 'M2' : 'Y2';
        }
        $std = 'https://'.$cfg->host('std').'/stdjs/';
        return [
            'provider' => 'welcomepayments', 'env' => $cfg->mode,
            'mobile' => ['action' => 'https://'.$cfg->host('mobile').'/smart/wcard/',
                'accept_charset' => 'EUC-KR', 'form' => $mobile],
            'pc' => $billing ? null : [
                'script_url' => $std.'INIStdPay.js', 'close_script_url' => $std.'INIStdPay_close.js',
                'form' => [
                    'version' => '1.0', 'mid' => $mid, 'oid' => $oid, 'goodname' => $order['goodname'],
                    'price' => $amount, 'currency' => 'WON', 'buyername' => $buyer, 'buyertel' => '010-0000-0000',
                    'timestamp' => $ts, 'mKey' => $mkey,
                    'signature' => digest(['mKey' => $mkey, 'oid' => $oid, 'price' => $amount, 'timestamp' => $ts]),
                    'returnUrl' => $origin.'/api/payments/welcome/return', 'closeUrl' => $origin.'/payments/close.html',
                    'gopaymethod' => 'Card', 'acceptmethod' => '', 'payViewType' => 'overlay', 'charset' => 'UTF-8',
                ],
            ],
        ];
    }
}
