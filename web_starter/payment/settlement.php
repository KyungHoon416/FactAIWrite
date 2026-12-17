<?php
declare(strict_types=1);

trait Settlement
{
    private function mark(string $oid, string $status, string $reason, array $extra = []): void
    {
        $this->db->write('paymentOrders', $oid, [
            'status' => $status, 'reason' => $reason, 'updatedAt' => nowKst(),
        ] + $extra, 'update');
    }

    // All writes that grant access share the payment transaction. No PG calls here.
    private function grant(string $oid, array $o, string $tid, string $method, ?string $sealed = null): bool
    {
        return $this->db->atomic(function () use ($oid, $o, $tid, $method, $sealed) {
            $uid = $o['uid'];
            $pack = $o['kind'] === 'review_pack';
            $s = $pack ? [] : ($this->db->get('subscriptions', $uid) ?? []);
            $user = $this->db->get('users', $uid);
            $plan = $this->db->get('plans', $o['planCode']);
            $current = $this->db->get('paymentOrders', $oid);
            if (!$user || !$plan || ($current['status'] ?? '') !== 'confirming' ||
                ($user['status'] ?? 'active') !== 'active' || $current['uid'] !== $uid || $current['amount'] !== $o['amount']) {
                throw new RuntimeException();
            }
            $this->db->write('payments', $tid, [
                'uid' => $uid, 'tid' => $tid, 'orderId' => $oid, 'amount' => $o['amount'], 'currency' => 'KRW',
                'status' => 'paid', 'planCode' => $o['planCode'], 'cycle' => $o['cycle'], 'mode' => $o['mode'],
                'kind' => $o['kind'], 'payMethod' => substr(safeCode($method), 0, 20), 'pg' => 'welcomepayments',
                'pgMode' => $o['pgMode'], 'paidAt' => $this->now, 'createdAt' => $this->now,
            ], 'create');
            $paid = ['status' => 'paid', 'tid' => $tid, 'paidAt' => $this->now, 'updatedAt' => $this->now];
            if ($pack) {
                // The order fixes the purchased quantity. Never replace a member's subscription.
                if ($o['planCode'] !== 'review20' || $o['mode'] !== 'one_time' || $o['cycle'] !== 'once'
                    || ($o['units'] ?? null) !== 20 || ($current['units'] ?? null) !== $o['units']) {
                    throw new RuntimeException();
                }
                $field = $o['pgMode'] === 'test' ? 'testReviewCredits' : 'reviewCredits';
                $this->db->write('users', $uid, [$field => ($user[$field] ?? 0) + $o['units']], 'update');
                $this->db->write('paymentOrders', $oid, $paid, 'update');
                return false;
            }
            $billing = $o['mode'] === 'recurring';
            $renewal = $o['kind'] === 'renewal';
            $auto = $billing;
            if ($renewal) {
                if (($s['renewalInFlight'] ?? null) !== $oid || $s['subscriptionId'] !== $o['subscriptionId']) {
                    throw new RuntimeException();
                }
                $auto = $s['autoRenew'];
                $start = $o['periodStart'];
                $end = $o['periodEnd'];
                $sub = ['periodIndex' => $o['periodIndex']];
            } else {
                $extend = ($s['status'] ?? '') === 'active' && $s['currentPeriodEnd'] > $this->now
                    && $s['pgMode'] === $o['pgMode'];
                if (!empty($s['renewalInFlight']) || ($extend && ($billing || $s['mode'] !== 'one_time' ||
                    $s['planCode'] !== $o['planCode']))) {
                    throw new RuntimeException();
                }
                $start = $extend ? $s['currentPeriodEnd'] : dayKst($this->now);
                $anchor = $extend ? $s['anchorDay'] : (int)dayKst($start)->format('j');
                $end = nextPeriod($start, $o['cycle'], $anchor);
                $sub = [
                    'uid' => $uid, 'status' => 'active', 'planCode' => $o['planCode'], 'planName' => $o['planName'],
                    'cycle' => $o['cycle'], 'mode' => $o['mode'], 'amount' => $o['amount'], 'currency' => 'KRW',
                    'anchorDay' => $anchor, 'pgMode' => $o['pgMode'], 'autoRenew' => $billing,
                    'currentPeriodStart' => $extend ? $s['currentPeriodStart'] : $start, 'cancelAtPeriodEnd' => false,
                    'periodIndex' => $billing ? 1 : ($s['periodIndex'] ?? 0), 'renewalFailed' => false,
                ];
                if ($billing) {
                    $sub += ['subscriptionId' => $o['subscriptionId'], 'consent' => $o['consent'], 'startedAt' => $this->now];
                }
            }
            $sub += ['currentPeriodEnd' => $end, 'nextChargeAt' => $auto ? $end : null,
                'lastPaymentId' => $tid, 'updatedAt' => $this->now, 'renewalInFlight' => null];
            $this->db->write('subscriptions', $uid, $sub, $renewal ? 'update' : 'set');
            if ($sealed !== null) {
                $this->db->write('billingKeys', $uid, ['uid' => $uid, 'sealed' => $sealed,
                    'pgMode' => $o['pgMode'], 'subscriptionId' => $o['subscriptionId'], 'createdAt' => $this->now]);
            }
            $this->db->write('paymentOrders', $oid, $paid + ['periodStart' => $start, 'periodEnd' => $end], 'update');
            $this->db->write('entitlements', $uid, ['planCode' => $o['planCode'], 'planVersion' => $plan['version'] ?? 0,
                'limits' => ($plan['limits'] ?? []) + $this->defaults, 'source' => 'subscription', 'updatedAt' => $this->now]);
            return $auto;
        });
    }

    private function undo(string $oid, string $reason, callable $cancel): string
    {
        try {
            $ok = $cancel();
        } catch (GatewayFailure) {
            $ok = false;
        }
        $this->mark($oid, $ok ? 'cancelled' : 'confirming', $reason, ['needsReconciliation' => !$ok]);
        return $ok ? 'failed' : 'confirming';
    }

    private function approve(string $oid, array $o, string $tid, string $method, callable $cancel,
                             ?string $sealed = null): string
    {
        try {
            $this->grant($oid, $o, $tid, $method, $sealed);
            return 'paid';
        } catch (CommitUncertain) {
            // Never cancel an already committed payment because its database reply was lost.
            return 'confirming';
        } catch (Throwable) {
            error_log('payment_failed stage=record');
            return $this->undo($oid, 'record_failed', $cancel);
        }
    }

    private function pc(string $oid, array $o, array $f): string
    {
        $ts = milliseconds();
        $fields = ['mid' => $this->cfg->mid, 'authToken' => $f['authToken'],
            'timestamp' => $ts, 'charset' => 'UTF-8', 'format' => 'JSON'];
        $cancel = fn() => ($this->pg->pc($f['netCancelUrl'], $fields)['resultCode'] ?? '') === '0000';
        try {
            $r = $this->pg->pc($f['authUrl'], $fields);
        } catch (GatewayFailure) {
            return $this->undo($oid, 'approval_unreachable', $cancel);
        }
        if (!is_string($r['resultCode'] ?? null) || $r['resultCode'] === '') {
            return $this->undo($oid, 'approval_unreachable', $cancel);
        }
        if ($r['resultCode'] !== '0000') {
            $this->mark($oid, 'failed', 'pg_declined', ['pgCode' => safeCode($r['resultCode'])]);
            return 'failed';
        }
        $expected = authSignature($this->cfg->mid, $ts, $oid, (string)$o['amount']);
        if (($r['MOID'] ?? null) !== $oid || (string)($r['TotPrice'] ?? '') !== (string)$o['amount']
            || !validId($r['tid'] ?? null) || !is_string($r['authSignature'] ?? null)
            || !hash_equals($expected, $r['authSignature']) || ($r['mid'] ?? $this->cfg->mid) !== $this->cfg->mid) {
            return $this->undo($oid, 'verification_failed', $cancel);
        }
        return $this->approve($oid, $o, $r['tid'], safeCode($r['payMethod'] ?? ''), $cancel);
    }

    private function mobile(string $oid, array $o, array $f): string
    {
        $billing = $o['mode'] === 'recurring';
        $mid = $billing ? $this->cfg->billingMid : $this->cfg->mid;
        $tid = $f['P_TID'];
        $cancelAuth = fn() => $this->pg->cancel($tid, $o['amount'], $billing, true);
        try {
            $r = $this->pg->mobile($f['P_REQ_URL'], $tid, $mid);
        } catch (GatewayFailure) {
            return $this->undo($oid, 'approval_unreachable', $cancelAuth);
        }
        if (!isset($r['P_STATUS']) || $r['P_STATUS'] === '') {
            return $this->undo($oid, 'approval_unreachable', $cancelAuth);
        }
        if ($r['P_STATUS'] !== '00') {
            $this->mark($oid, 'failed', $billing ? 'billing_key_failed' : 'pg_declined', ['pgCode' => safeCode($r['P_STATUS'])]);
            return 'failed';
        }
        $same = ($r['P_OID'] ?? '') === $oid && ($r['P_MID'] ?? '') === $mid && validId($r['P_TID'] ?? '');
        if ($billing) {
            $key = $r['P_CARD_BILLKEY'] ?? '';
            if (!$same || ($r['P_TYPE'] ?? '') !== 'BILL' || !preg_match('~^[a-zA-Z0-9+/=_-]{8,64}$~D', $key)) {
                $this->mark($oid, 'failed', 'billing_key_failed', ['needsReconciliation' => true]);
                return 'failed';
            }
            return $this->firstCharge($oid, $o, $key);
        }
        if (!$same) {
            return $this->undo($oid, 'verification_failed', $cancelAuth);
        }
        $cancel = fn() => $this->pg->cancel($r['P_TID'], $o['amount'], false);
        if (($r['P_AMT'] ?? '') !== (string)$o['amount']) {
            return $this->undo($oid, 'verification_failed', $cancel);
        }
        return $this->approve($oid, $o, $r['P_TID'], $r['P_TYPE'] ?? '', $cancel);
    }

    public function callback(array $form, bool $mobile, bool $standardOnly = false): array
    {
        $oid = $mobile ? (($form['P_NOTI'] ?? '') ?: ($form['P_OID'] ?? '')) : ($form['orderNumber'] ?? '');
        $page = '/pages/billing/#billing?';
        if (!validOrder($oid)) {
            return ['redirect' => $page.'result=failed'];
        }
        $redirect = $page.'payment='.$oid.'&result=';
        try {
            // Both successful and failed callbacks compete for the same pending order.
            $order = $this->db->atomic(function () use ($oid, $form, $mobile, $standardOnly) {
                $o = $this->db->get('paymentOrders', $oid);
                if (!$o || ($o['pgMode'] ?? '') !== $this->cfg->mode || $o['kind'] === 'renewal'
                    || ($standardOnly && ($o['mode'] !== 'one_time' || !in_array($o['kind'], ['pass', 'review_pack'], true)))) {
                    return 'failed';
                }
                if ($o['status'] !== 'pending') {
                    return $o['status'] === 'expired' ? 'failed' : $o['status'];
                }
                $billing = $o['mode'] === 'recurring';
                if ($billing && (!$mobile || !$this->cfg->recurring)) {
                    return 'failed';
                }
                $success = $mobile ? ($form['P_STATUS'] ?? '') === '00' : ($form['resultCode'] ?? '') === '0000';
                if (!$success) {
                    $this->mark($oid, 'failed', 'pg_declined');
                    return 'failed';
                }
                $mid = $billing ? $this->cfg->billingMid : $this->cfg->mid;
                $trusted = $mobile
                    ? (($form['P_MID'] ?? $mid) === $mid && validId($form['P_TID'] ?? null)
                        && $this->pg->accepts($form['P_REQ_URL'] ?? null, 'mobile'))
                    : (($form['mid'] ?? '') === $mid && ($form['authToken'] ?? '') !== ''
                        && $this->pg->accepts($form['authUrl'] ?? null, 'std')
                        && $this->pg->accepts($form['netCancelUrl'] ?? null, 'std')
                        && $form['authUrl'] !== $form['netCancelUrl']);
                if (!$trusted) {
                    return 'failed';
                }
                if ($o['createdAt'] < $this->now->modify('-30 minutes')) {
                    $this->mark($oid, 'expired', 'expired');
                    return 'failed';
                }
                $this->db->write('paymentOrders', $oid, ['status' => 'confirming', 'updatedAt' => $this->now], 'update');
                return $o;
            });
            $status = is_string($order) ? $order :
                ($mobile ? $this->mobile($oid, $order, $form) : $this->pc($oid, $order, $form));
        } catch (Throwable) {
            error_log('payment_failed stage=callback');
            $status = 'confirming';
        }
        return ['redirect' => $redirect.$status];
    }
}
