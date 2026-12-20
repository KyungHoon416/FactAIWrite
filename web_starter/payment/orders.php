<?php
declare(strict_types=1);

function orderView(string $oid, array $order): array
{
    $status = $order['status'] === 'expired' ? 'failed' : $order['status'];
    $end = $order['periodEnd'] ?? null;
    $reason = null;
    if ($status === 'confirming') {
        $reason = !empty($order['needsReconciliation'])
            ? '결제대행사의 승인·취소 결과가 확인되지 않았습니다. 결제 내역을 확인한 뒤 고객지원에 문의해 주세요.'
            : '결제 결과를 확인하고 있습니다. 잠시 후 다시 확인해 주세요.';
    } elseif (in_array($status, ['failed', 'cancelled'], true)) {
        $reason = match ($order['reason'] ?? '') {
            'pg_declined' => '카드사 또는 결제대행사에서 승인이 거절되었습니다.',
            'user_cancelled' => '결제를 취소했습니다.',
            'expired' => '결제 가능 시간이 지났습니다. 다시 시도해 주세요.',
            'verification_failed', 'approval_unreachable' => '결제 결과를 확인하지 못해 결제를 취소했습니다.',
            'record_failed' => '결제 처리 중 오류가 발생해 결제를 취소했습니다.',
            'first_charge_failed' => '카드 등록은 되었지만 첫 결제가 승인되지 않았습니다.',
            'billing_key_failed' => '자동 결제용 카드 등록에 실패했습니다.',
            'renewal_failed' => '자동 갱신 결제가 승인되지 않았습니다. 남은 기간까지 이용할 수 있습니다.',
            default => null,
        };
    }
    return (isset($order['units']) ? ['units' => $order['units']] : []) + [
        'order_id' => $oid, 'status' => $status, 'plan_code' => $order['planCode'],
        'name' => $order['planName'] ?? null, 'cycle' => $order['cycle'], 'mode' => $order['mode'],
        'kind' => $order['kind'] ?? 'pass', 'amount' => $order['amount'], 'currency' => $order['currency'] ?? 'KRW',
        'paid_at' => ($order['paidAt'] ?? null)?->format('Y-m-d\TH:i:s.uP'),
        'start' => dayString($order['periodStart'] ?? null), 'end' => dayString($end, -1),
        'next' => $order['mode'] === 'recurring' ? dayString($end) : null, 'reason' => $reason,
    ];
}

trait Orders
{
    public function subscription(?array $s): ?array
    {
        if (!$s || $s['pgMode'] !== $this->cfg->mode || !in_array($s['status'], ['active', 'past_due'], true)
            || ($s['currentPeriodEnd'] ?? null) <= $this->now) {
            return null;
        }
        $recurring = $s['mode'] === 'recurring';
        $cancelled = $recurring && !$s['autoRenew'];
        return [
            'plan_code' => $s['planCode'], 'name' => $s['planName'] ?? null, 'mode' => $s['mode'],
            'cycle' => $s['cycle'], 'status' => $cancelled ? 'cancel_scheduled' : 'active',
            'start' => dayString($s['currentPeriodStart']), 'end' => dayString($s['currentPeriodEnd'], -1),
            'next' => $recurring && !$cancelled ? dayString($s['nextChargeAt'] ?? null) : null,
            'amount' => $s['amount'], 'currency' => $s['currency'] ?? 'KRW', 'cancelled' => $cancelled,
            'renewal_failed' => (bool)($s['renewalFailed'] ?? false), 'test' => $s['pgMode'] === 'test',
        ];
    }

    public function create(string $uid, array $req, string $origin): array
    {
        $code = $req['plan_code'] ?? null;
        $cycle = $req['cycle'] ?? null;
        $mode = $req['mode'] ?? null;
        $key = $req['idempotency_key'] ?? null;
        $pack = $code === 'review20';
        if (array_diff(array_keys($req), ['plan_code','cycle','mode','expected_amount','idempotency_key','auto_renew_consent'])
            || ($pack
                ? ($cycle !== 'once' || $mode !== 'one_time' || array_key_exists('auto_renew_consent', $req))
                : (!in_array($code, ['plus','team'], true) || !in_array($cycle, ['monthly','yearly'], true)))
            || !in_array($mode, ['one_time','recurring'], true) || !is_int($req['expected_amount'] ?? null)
            || !is_string($key) || !preg_match('/^[a-zA-Z0-9_-]{8,64}$/D', $key)) {
            invalid();
        }
        $billing = $mode === 'recurring';
        if ($billing && !$this->cfg->recurring) {
            throw new HttpFailure(501, '정기결제는 아직 사용할 수 없습니다.');
        }
        $c = $req['auto_renew_consent'] ?? null;
        if ($c !== null && (!is_array($c) || array_diff(array_keys($c), ['agreed','amount','cycle','notice_version'])
            || ($c['agreed'] ?? null) !== true || !is_int($c['amount'] ?? null)
            || !in_array($c['cycle'] ?? null, ['monthly','yearly'], true)
            || !is_string($c['notice_version'] ?? null) || strlen($c['notice_version']) > 40)) {
            invalid();
        }
        if ($billing && !$c) {
            throw new HttpFailure(422, '자동 결제 동의가 필요합니다.');
        }
        $plan = $this->db->get('plans', $code);
        $amount = $plan['prices'][$cycle] ?? null;
        if (empty($plan['active']) || !is_int($amount) || $amount <= 0 ||
            ($pack && (($plan['kind'] ?? '') !== 'review_pack' || ($plan['units'] ?? null) !== 20 ||
                ($plan['currency'] ?? '') !== 'KRW' || ($plan['taxType'] ?? '') !== 'vat_included'))) {
            throw new HttpFailure(409, '선택한 요금제를 결제할 수 없습니다.');
        }
        if ($this->cfg->mode === 'live' && (!empty($plan['example']) || empty($plan['taxType']))) {
            conflict('price_not_final', '요금제 가격이 아직 확정되지 않아 결제할 수 없습니다.');
        }
        // New orders only. Renewal charges use the subscription's agreed amount.
        $personal = $this->db->get('memberPrices', $uid);
        $amount = $personal['prices'][$code.'_'.$cycle] ?? $amount;
        if (!is_int($amount) || $amount <= 0) {
            throw new HttpFailure(409, '회원 적용 금액을 확인해 주세요.');
        }
        if ($req['expected_amount'] !== $amount) {
            conflict('price_changed', '가격이 변경되었습니다. 새 금액을 확인한 뒤 다시 결제해 주세요.', ['amount' => $amount]);
        }
        $version = $this->cfg->version;
        if ($billing && ($c['amount'] !== $amount || $c['cycle'] !== $cycle || $c['notice_version'] !== $version)) {
            conflict('consent_mismatch', '동의한 결제 조건이 현재 조건과 다릅니다. 다시 확인해 주세요.',
                ['amount' => $amount, 'notice_version' => $version]);
        }
        $user = $this->db->get('users', $uid);
        if (!$user || ($user['status'] ?? 'active') !== 'active') {
            throw new HttpFailure(403, '회원 정보를 확인해 주세요.');
        }
        $name = $plan['name'] ?? $code;
        $product = $pack ? 'FactAI '.$name : 'FactAi '.$name.($cycle === 'monthly' ? ' 1개월' : ' 1년').($billing ? ' 자동결제' : ' 이용권');
        $data = [
            'uid' => $uid, 'kind' => $billing ? 'billing_setup' : 'pass', 'planCode' => $code,
            'planName' => $name, 'cycle' => $cycle, 'mode' => $mode, 'amount' => $amount, 'currency' => 'KRW',
            'taxType' => $plan['taxType'] ?? null, 'priceVersion' => $plan['version'] ?? 0,
            'noticeVersion' => $version, 'status' => 'pending', 'pgMode' => $this->cfg->mode,
            'goodname' => $product, 'idempotencyKey' => $key, 'createdAt' => $this->now, 'updatedAt' => $this->now,
            'consent' => $billing ? ['agreed' => true, 'amount' => $amount, 'cycle' => $cycle,
                'noticeVersion' => $version, 'recordedAt' => $this->now] : null,
        ];
        if ($pack) {
            $data['kind'] = 'review_pack';
            $data['units'] = $plan['units'];
        } elseif ($billing) {
            $data['subscriptionId'] = 'sub'.bin2hex(random_bytes(10));
        }
        [$oid, $order] = $this->db->atomic(function () use ($uid, $key, $data, $billing, $pack) {
            $id = $uid.'_'.$key;
            $prior = $this->db->get('paymentOrderKeys', $id);
            if ($prior) {
                $existing = $this->db->get('paymentOrders', $prior['orderId']);
                foreach (['uid','planCode','cycle','mode','amount','pgMode','noticeVersion'] as $field) {
                    if (($existing[$field] ?? null) !== $data[$field]) {
                        conflict('idempotency_conflict', '같은 결제 요청 키로 다른 주문이 이미 있습니다.');
                    }
                }
                return [$prior['orderId'], $existing];
            }
            $active = $pack ? null : $this->subscription($this->db->get('subscriptions', $uid));
            if ($active && $active['mode'] === 'recurring' && !$active['cancelled']) {
                conflict('already_subscribed', '이미 자동 갱신 구독 중입니다. 플랜 변경은 해지 후 남은 기간이 끝난 뒤 가능합니다.');
            }
            if ($active && ($active['plan_code'] !== $data['planCode'] || $billing || $active['mode'] === 'recurring')) {
                conflict('plan_active', $active['end'].'까지 이용 중인 플랜이 있습니다. 같은 플랜 이용권만 연장할 수 있습니다.',
                    ['end' => $active['end']]);
            }
            $oid = ($billing ? $this->cfg->billingMid : $this->cfg->mid).'_'.milliseconds().bin2hex(random_bytes(3));
            if (!validOrder($oid)) {
                throw new RuntimeException();
            }
            $this->db->write('paymentOrders', $oid, $data, 'create');
            $this->db->write('paymentOrderKeys', $id, ['uid' => $uid, 'orderId' => $oid, 'createdAt' => $this->now], 'create');
            return [$oid, $data];
        });
        $next = $pack ? null : nextPeriod($this->now, $cycle);
        return ($pack ? ['kind' => $order['kind'], 'units' => $order['units']] : []) + [
            'order_id' => $oid, 'status' => $order['status'] === 'expired' ? 'failed' : $order['status'],
            'amount' => $amount, 'currency' => 'KRW', 'mode' => $mode, 'plan_code' => $code, 'name' => $name,
            'cycle' => $cycle, 'start' => $pack ? null : dayString($this->now), 'end' => dayString($next, -1),
            'next' => $billing ? dayString($next) : null, 'notice_version' => $version, 'test' => $this->cfg->mode === 'test',
            'pg' => $order['status'] === 'pending'
                ? $this->pg->forms($oid, $order, ($user['displayName'] ?? '') ?: 'FactAi 회원', $origin) : null,
        ];
    }

    public function own(string $uid, string $oid): array
    {
        if (!validOrder($oid)) {
            invalid();
        }
        $row = $this->db->get('paymentOrders', $oid);
        if (!$row || $row['uid'] !== $uid) {
            throw new HttpFailure(404, '주문을 찾을 수 없습니다.');
        }
        return $row;
    }

    public function history(string $uid, array $query): array
    {
        $limit = filter_var($query['limit'] ?? 20, FILTER_VALIDATE_INT);
        if ($limit < 1 || $limit > 50) {
            invalid();
        }
        $cursor = isset($query['cursor']) ? [$query['cursor'], $this->own($uid, $query['cursor'])['createdAt']] : null;
        $rows = [];
        do {
            $page = $this->db->query('paymentOrders', [['uid', 'EQUAL', $uid]], 3 * $limit + 1, $cursor);
            foreach ($page as $id => $d) {
                $cursor = [(string)$id, $d['createdAt']];
                if (in_array($d['status'], ['pending','expired'], true)) {
                    continue;
                }
                if (count($rows) === $limit) {
                    return ['body' => $rows, 'cursor' => $rows[$limit-1]['order_id']];
                }
                $v = orderView((string)$id, $d);
                $v['date'] = dayString($d['paidAt'] ?? $d['createdAt']);
                if ($v['kind'] !== 'review_pack') {
                    $v['start'] ??= dayString($d['createdAt']);
                }
                $v['kind'] = $v['kind'] === 'billing_setup' ? 'first' : $v['kind'];
                $rows[] = $v;
            }
        } while (count($page) === 3 * $limit + 1);
        return ['body' => $rows];
    }
}
