<?php
declare(strict_types=1);

// Private PHP application. The authenticated gateway supplies identity and route, never the browser.
if (PHP_SAPI !== 'cli' && !defined('FACTAI_STANDARD_RETURN')) {
    http_response_code(404);
    exit;
}
require_once __DIR__.'/common.php';
require_once __DIR__.'/firestore.php';
require_once __DIR__.'/gateway.php';
require_once __DIR__.'/orders.php';
require_once __DIR__.'/settlement.php';
require_once __DIR__.'/subscriptions.php';

final class Payments
{
    use Orders, Settlement, Subscriptions;

    public function __construct(
        private Config $cfg, private Firestore $db, private Gateway $pg, private DateTimeImmutable $now,
        private array $defaults
    ) {}

    public function dispatch(array $in): array
    {
        $op = $in['op'];
        $uid = $in['uid'] ?? '';
        $raw = $in['raw'] ?? '';
        if ($op === 'pc' || $op === 'mobile') {
            return $this->callback(decodeForm($raw), $op === 'mobile');
        }
        if (in_array($op, ['create','cancel','renew'], true)) {
            if (!str_starts_with(ltrim($raw), '{')) {
                invalid();
            }
            try {
                $data = json_decode($raw, true, 12, JSON_THROW_ON_ERROR);
            } catch (JsonException) {
                invalid();
            }
            if ($op !== 'create' && $data !== []) {
                invalid();
            }
        }
        if ($op === 'renew') {
            return ['body' => $this->renew(min(50, $in['limit'] ?? 50))];
        }
        if (!$uid) {
            throw new HttpFailure(401, '로그인이 필요합니다.');
        }
        if ($op === 'history') {
            return $this->history($uid, decodeForm($raw));
        }
        if ($op === 'release') {
            $this->release($uid);
            return ['body' => null];
        }
        return ['body' => match ($op) {
            'create' => $this->create($uid, $data, $in['origin']),
            'get' => orderView($in['oid'], $this->own($uid, $in['oid'])),
            'subscription' => $this->subscription($this->db->get('subscriptions', $uid)),
            'cancel' => $this->cancel($uid),
            default => throw new HttpFailure(404, '경로를 확인해 주세요.'),
        }];
    }
}

function worker(Closure $connect): void
{
    try {
        $in = json_decode(stream_get_contents(STDIN), true, 16, JSON_THROW_ON_ERROR);
        $cfg = new Config($in['env']);
        if ($in['op'] === 'info') {
            $response = ['body' => ['mode' => $cfg->mode, 'recurring' => $cfg->recurring]];
        } else {
            if ($cfg->mode === 'off') {
                throw new HttpFailure(404, '결제를 사용할 수 없습니다.');
            }
            if ($in['op'] === 'renew') {
                if (!$cfg->recurring || !$cfg->scheduler) {
                    throw new HttpFailure(404, '갱신 작업을 사용할 수 없습니다.');
                }
                if (($in['identity']['email'] ?? '') !== $cfg->scheduler ||
                    ($in['identity']['email_verified'] ?? false) !== true) {
                    throw new HttpFailure(403, '허용되지 않은 호출입니다.');
                }
            }
            $db = new Firestore($in['project'], $in['emulator']);
            $now = isset($in['now']) ? new DateTimeImmutable($in['now']) : nowKst();
            $payments = new Payments($cfg, $db, new Gateway($cfg, $connect), $now, $in['defaults']);
            $response = $payments->dispatch($in);
        }
    } catch (HttpFailure $e) {
        $response = ['status' => $e->status, 'body' => ['detail' => $e->getMessage()] + $e->extra];
    } catch (Throwable $e) {
        error_log('payment_failed stage=worker');
        $response = ['status' => 503, 'body' => ['detail' => '결제 상태를 확인할 수 없습니다. 잠시 후 다시 확인해 주세요.']];
    }
    echo json_encode($response, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE);
}

if (PHP_SAPI === 'cli' && realpath($_SERVER['SCRIPT_FILENAME'] ?? '') === __FILE__) {
    worker(welcomeClient(...));
}
