<?php
declare(strict_types=1);

// Only public/index.php is web-accessible. Never dispatch an operation supplied by a client.
const FACTAI_STANDARD_RETURN = true;
require_once dirname(__DIR__, 2).'/web_starter/payment/worker.php';

function stopRequest(int $code): never
{
    http_response_code($code);
    exit;
}

// Shared by the Apache children of one container. No identifiers or payment data.
function allowReturn(): bool
{
    $file = fopen(sys_get_temp_dir().'/factai-return-count', 'c+');
    if (!$file || !flock($file, LOCK_EX)) {
        return false;
    }
    try {
        $now = time();
        $recent = array_filter(json_decode(stream_get_contents($file), true) ?: [],
            static fn($t) => $t > $now - 60);
        if (count($recent) >= 60) {
            return false;
        }
        $recent[] = $now;
        rewind($file);
        return ftruncate($file, 0) && fwrite($file, json_encode(array_values($recent))) !== false;
    } finally {
        fclose($file);
    }
}

function standardReturn(Closure $connect, string $emulator = ''): never
{
    header('Cache-Control: private, no-store');
    header('Referrer-Policy: no-referrer');
    header('X-Content-Type-Options: nosniff');
    header("Content-Security-Policy: default-src 'none'; frame-ancestors 'none'");
    $path = explode('?', $_SERVER['REQUEST_URI'], 2)[0];
    $method = $_SERVER['REQUEST_METHOD'];
    $mobile = $path === '/api/payments/welcome/mobile-return';
    if (!$mobile && $path !== '/api/payments/welcome/return') {
        stopRequest(404);
    }
    if ($method !== 'POST' && !($mobile && $method === 'GET')) {
        stopRequest(405);
    }
    if ($method === 'POST') {
        $type = strtolower(trim(explode(';', $_SERVER['CONTENT_TYPE'] ?? '')[0]));
        if ($type !== 'application/x-www-form-urlencoded') {
            stopRequest(415);
        }
    }
    $raw = $method === 'GET' ? $_SERVER['QUERY_STRING'] : file_get_contents('php://input', false, null, 0, 262145);
    if ($raw === false || strlen($raw) > 262144) {
        stopRequest(413);
    }
    try {
        $test = $emulator !== '';
        if (!$test) {
            $host = strtolower($_SERVER['HTTP_HOST'] ?? '');
            if (!in_array($host, explode(',', (string)getenv('PG_HOSTS', true)), true) || !$host) {
                stopRequest(403);
            }
            if (!allowReturn()) {
                stopRequest(429);
            }
        }
        $cfg = new Config($test ? ['HWT_PAYMENTS'=>'test'] : [
            'HWT_PAYMENTS'=>getenv('HWT_PAYMENTS', true) ?: 'off',
            'WELCOME_MID'=>getenv('WELCOME_MID', true) ?: '',
            'WELCOME_SIGN_KEY'=>getenv('WELCOME_SIGN_KEY', true) ?: '',
        ]);
        if ($cfg->mode !== ($test ? 'test' : 'live')) {
            stopRequest(503);
        }
        $form = decodeForm($raw);
        $oid = $mobile ? (($form['P_NOTI'] ?? '') ?: ($form['P_OID'] ?? '')) : ($form['orderNumber'] ?? '');
        $location = '/pages/billing/#billing?result=failed';
        if (validOrder($oid)) {
            $db = new Firestore($test ? 'demo-hwt' : 'factaiwrite', $emulator);
            $payments = new Payments($cfg, $db, new Gateway($cfg, $connect), nowKst(), [
                'monthlyReviews'=>20, 'monthlyChars'=>100000, 'maxCharsPerReview'=>20000,
                'maxDocuments'=>20, 'generation'=>true,
            ]);
            $location = $payments->callback($form, $mobile, standardOnly: true)['redirect'];
        }
        header('Location: '.$location, true, 303);
        exit;
    } catch (Throwable) {
        error_log('payment_failed stage=apache_return');
        stopRequest(503);
    }
}
