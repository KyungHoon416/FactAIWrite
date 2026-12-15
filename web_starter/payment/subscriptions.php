<?php
declare(strict_types=1);

trait Subscriptions
{
    private function firstCharge(string $oid, array $order, string $key): string
    {
        $sealed = $this->cfg->seal($key);
        [$status, $tid] = $this->pg->charge($oid.'_1', $order, $key);
        if ($status === 'failed') {
            $this->mark($oid, 'failed', 'first_charge_failed', ['pgCode' => $tid]);
            $this->pg->revoke($key);
            return 'failed';
        }
        if ($status === 'unknown') {
            $this->mark($oid, 'confirming', 'unconfirmed', ['needsReconciliation' => true, 'chargeOid' => $oid.'_1']);
            return 'confirming';
        }
        $cancel = fn() => $this->pg->cancel($tid, $order['amount'], true);
        $result = $status === 'mismatch' ? $this->undo($oid, 'verification_failed', $cancel)
            : $this->approve($oid, $order, $tid, 'billing', $cancel, $sealed);
        if ($result === 'failed') {
            $this->pg->revoke($key);
        }
        return $result;
    }

    public function release(string $uid, ?string $subscriptionId = null): void
    {
        $key = $this->db->atomic(function () use ($uid, $subscriptionId) {
            $record = $this->db->get('billingKeys', $uid);
            if (!$record || $record['pgMode'] !== $this->cfg->mode ||
                ($subscriptionId && $record['subscriptionId'] !== $subscriptionId)) {
                return null;
            }
            $s = $this->db->get('subscriptions', $uid);
            if (!empty($s['autoRenew']) || !empty($s['renewalInFlight'])) {
                return null;
            }
            $key = $this->cfg->open($record['sealed']);
            $this->db->write('billingKeys', $uid, null);
            return $key;
        });
        if ($key !== null) {
            $this->pg->revoke($key);
        }
    }

    public function cancel(string $uid): array
    {
        $s = $this->db->atomic(function () use ($uid) {
            $s = $this->db->get('subscriptions', $uid);
            if (!$this->subscription($s) || $s['mode'] !== 'recurring') {
                throw new HttpFailure(409, '해지할 자동 갱신 구독이 없습니다.');
            }
            if ($s['autoRenew']) {
                $this->db->write('subscriptions', $uid, ['autoRenew' => false, 'cancelAtPeriodEnd' => true,
                    'nextChargeAt' => null, 'canceledAt' => $this->now, 'updatedAt' => $this->now], 'update');
            }
            return $s;
        });
        $busy = !empty($s['renewalInFlight']);
        if (!$busy) {
            $this->release($uid, $s['subscriptionId']);
        }
        return ['cancelled' => true, 'end' => dayString($s['currentPeriodEnd'], -1),
            'next' => null, 'next_amount' => null, 'renewal_in_progress' => $busy];
    }

    private function claimRenewal(string $uid): ?array
    {
        return $this->db->atomic(function () use ($uid) {
            $s = $this->db->get('subscriptions', $uid);
            if (!$s || $s['mode'] !== 'recurring' || !$s['autoRenew'] || $s['status'] !== 'active'
                || $s['pgMode'] !== $this->cfg->mode || !($s['nextChargeAt'] instanceof DateTimeImmutable)
                || $s['nextChargeAt'] > $this->now || !empty($s['renewalInFlight'])) {
                return null;
            }
            $user = $this->db->get('users', $uid);
            if (!$user || ($user['status'] ?? 'active') !== 'active') {
                $this->db->write('subscriptions', $uid, ['autoRenew' => false, 'nextChargeAt' => null,
                    'status' => 'closed', 'updatedAt' => $this->now], 'update');
                return null;
            }
            $index = ($s['periodIndex'] ?? 1) + 1;
            $oid = $s['subscriptionId'].'_'.$index;
            if ($this->db->get('paymentOrders', $oid)) {
                return null;
            }
            $key = $this->db->get('billingKeys', $uid);
            $order = [
                'uid' => $uid, 'kind' => 'renewal', 'planCode' => $s['planCode'], 'planName' => $s['planName'],
                'cycle' => $s['cycle'], 'mode' => 'recurring', 'amount' => $s['amount'], 'currency' => $s['currency'],
                'status' => 'confirming', 'pgMode' => $s['pgMode'], 'subscriptionId' => $s['subscriptionId'],
                'periodIndex' => $index, 'periodStart' => $s['currentPeriodEnd'],
                'periodEnd' => nextPeriod($s['currentPeriodEnd'], $s['cycle'], $s['anchorDay']),
                'createdAt' => $this->now, 'updatedAt' => $this->now,
            ];
            $this->db->write('paymentOrders', $oid, $order, 'create');
            $this->db->write('subscriptions', $uid, ['renewalInFlight' => $oid, 'updatedAt' => $this->now], 'update');
            return [$oid, $order, $key];
        });
    }

    private function renewal(string $uid): string
    {
        $claimed = $this->claimRenewal($uid);
        if (!$claimed) {
            return 'skipped';
        }
        [$oid, $order, $key] = $claimed;
        $result = 'failed';
        $reason = 'renewal_failed';
        if ($key && $key['subscriptionId'] === $order['subscriptionId'] && $key['pgMode'] === $this->cfg->mode) {
            [$result, $tid] = $this->pg->charge($oid, $order, $this->cfg->open($key['sealed']));
        }
        if ($result === 'paid') {
            try {
                $still = $this->grant($oid, $order, $tid, 'billing');
            } catch (CommitUncertain) {
                return 'unconfirmed';
            } catch (Throwable) {
                $reason = 'record_failed';
                try {
                    $result = $this->pg->cancel($tid, $order['amount'], true) ? 'failed' : 'unknown';
                } catch (GatewayFailure) {
                    $result = 'unknown';
                }
            }
            if ($result === 'paid') {
                if (!$still) {
                    $this->release($uid, $order['subscriptionId']);
                }
                return 'paid';
            }
        }
        if ($result !== 'failed') {
            $this->mark($oid, 'confirming', 'unconfirmed', ['needsReconciliation' => true]);
            return 'unconfirmed';
        }
        $this->db->atomic(function () use ($uid, $oid, $reason) {
            $sub = $this->db->get('subscriptions', $uid);
            $this->mark($oid, 'failed', $reason);
            if (($sub['renewalInFlight'] ?? '') === $oid) {
                $this->db->write('subscriptions', $uid, ['renewalInFlight' => null, 'autoRenew' => false,
                    'nextChargeAt' => null, 'renewalFailed' => true, 'updatedAt' => $this->now], 'update');
            }
        });
        return 'failed';
    }

    public function renew(int $limit): array
    {
        $totals = ['due' => 0, 'paid' => 0, 'failed' => 0, 'unconfirmed' => 0, 'skipped' => 0];
        $due = $this->db->query('subscriptions', [
            ['autoRenew','EQUAL',true], ['nextChargeAt','LESS_THAN_OR_EQUAL',$this->now],
        ], $limit);
        foreach (array_keys($due) as $uid) {
            $totals['due']++;
            try {
                $result = $this->renewal((string)$uid);
            } catch (Throwable) {
                error_log('payment_failed stage=renewal');
                $result = 'unconfirmed';
            }
            $totals[$result]++;
        }
        return $totals;
    }
}
