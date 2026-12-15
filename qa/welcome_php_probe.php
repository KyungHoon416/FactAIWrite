<?php
declare(strict_types=1);

// Explicit manual check. No merchant credentials, order data or transaction endpoints.
require __DIR__.'/../web_starter/payment/gateway.php';

date_default_timezone_set('Asia/Seoul');
echo 'factai-php PHP '.PHP_VERSION.' curl '.curl_version()['version'].PHP_EOL;
foreach ([
    'control' => 'https://factai.co.kr/favicon.svg',
    'pc' => 'https://stdpay.paywelcome.co.kr/stdjs/INIStdPay.js',
    'mobile' => 'https://mobile.paywelcome.co.kr/',
    'payapi' => 'https://payapi.paywelcome.co.kr/',
] as $name => $url) {
    $host = parse_url($url, PHP_URL_HOST);
    $started = hrtime(true);
    try {
        $socket = welcomeSocket($host);
        $result = 'TLS OK';
        if ($name === 'pc' || $name === 'control') {
            stream_set_timeout($socket, 5);
            $path = parse_url($url, PHP_URL_PATH);
            fwrite($socket, "GET $path HTTP/1.0\r\nHost: $host\r\nConnection: close\r\n\r\n");
            $result = preg_match('~^HTTP/1\.[01] ([0-9]{3}) ~', (string)fgets($socket, 128), $m)
                ? 'HTTP '.$m[1] : 'no response';
        }
        fclose($socket);
    } catch (RuntimeException $e) {
        $result = 'socket error '.$e->getCode();
    }
    printf("factai-socket %s %s total=%.3fs\n", $name, $result, (hrtime(true) - $started) / 1e9);
    $start = date('Y-m-d H:i:s');
    if ($name === 'control') {
        $ch = curl_init($url);
        curl_setopt_array($ch, [CURLOPT_CONNECTTIMEOUT => 5, CURLOPT_TIMEOUT => 20,
            CURLOPT_HTTP_VERSION => CURL_HTTP_VERSION_1_0, CURLOPT_PROXY => '',
            CURLOPT_RETURNTRANSFER => true, CURLOPT_FOLLOWLOCATION => false]);
    } else {
        $ch = welcomeClient($url);
    }
    $tlsOnly = in_array($name, ['mobile', 'payapi'], true);
    if ($tlsOnly && !curl_setopt($ch, CURLOPT_CONNECT_ONLY, true)) {
        throw new RuntimeException('CONNECT_ONLY unavailable');
    }
    $ok = curl_exec($ch) !== false;
    printf("factai-php %s KST %s %s ok=%d err=%d http=%d dns=%.3fs tcp=%.3fs tls=%.3fs total=%.3fs\n",
        $start, $name, $tlsOnly ? 'TLS' : 'GET', $ok, curl_errno($ch),
        curl_getinfo($ch, CURLINFO_RESPONSE_CODE), curl_getinfo($ch, CURLINFO_NAMELOOKUP_TIME),
        curl_getinfo($ch, CURLINFO_CONNECT_TIME), curl_getinfo($ch, CURLINFO_APPCONNECT_TIME_T) / 1000000,
        curl_getinfo($ch, CURLINFO_TOTAL_TIME));
    unset($ch);
}
