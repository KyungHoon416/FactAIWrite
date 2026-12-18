// node --test qa/r56-usage.test.mjs
// The production gateway supplies Firestore. These isolated tests exercise the
// accounting transitions with deterministic failures around the commit point.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { reserveUsage } from '../scripts/r56-usage.mjs';

const FieldValue = {
  increment: by => ({ by }),
  serverTimestamp: () => new Date()
};
const uuid = () => randomUUID().replaceAll('-', '');
const uid = 'member1';
const period = '2026-12';
const account = 'users/' + uid;
const monthly = account + '/usage/' + period;
const reservation = key => 'usageReservations/' + uid + '_' + key;

function fixture({ user = {}, limits = {}, enforce = true, testPayments = false } = {}) {
  const records = new Map([[account, { status: 'active', ...user }]]);
  const faults = [];
  const snapshot = path => ({ exists: records.has(path), data: () => structuredClone(records.get(path)) });
  const collection = (path, filters = []) => ({
    where(field, op, value) {
      assert.equal(op, '==');
      return collection(path, [...filters, [field,value]]);
    },
    limit(n) {
      const docs = [];
      for (const [key,row] of records) {
        if (!key.startsWith(path+'/') || !filters.every(([field,value]) => row[field] === value)) continue;
        const id = key.slice(path.length+1);
        docs.push({id, ref:collection(path).doc(id), data:()=>({
          ...row, createdAt:{ toMillis:()=>row.createdAt.getTime() }
        })});
        if (docs.length === n) break;
      }
      return {docs};
    },
    doc: id => ({
      path: path + '/' + id,
      collection: name => collection(path + '/' + id + '/' + name),
      async get() {
        if (faults[0] === 'read') {
          faults.shift();
          throw Error('private DB error');
        }
        return snapshot(path + '/' + id);
      }
    })
  });
  const db = {
    collection,
    async runTransaction(action) {
      const writes = [];
      const tx = {
        async get(ref) {
          assert.equal(writes.length, 0, 'read after write');
          if (ref.docs) return ref;
          return snapshot(ref.path);
        },
        set(ref, data, options) {
          writes.push(() => {
            const row = options?.merge ? records.get(ref.path) ?? {} : {};
            for (const [key, value] of Object.entries(data)) {
              row[key] = typeof value?.by === 'number' ? (row[key] ?? 0) + value.by : value;
            }
            records.set(ref.path, row);
          });
        },
        update(ref, data) {
          assert.ok(records.has(ref.path));
          tx.set(ref, data, { merge: true });
        }
      };
      await action(tx);
      const fault = faults.shift();
      if (fault === 'before') throw Error('private DB error');
      for (const write of writes) write();
      if (fault === 'after') throw Error('private DB error');
    }
  };
  const usage = {
    period, reset_at: '2027-01-01T00:00:00+09:00', limits_enforced: enforce,
    limits: { monthlyReviews: 3, monthlyChars: 10000, maxCharsPerReview: 1000, ...limits }
  };
  const reserve = (overrides = {}) => reserveUsage({
    db, FieldValue, uid, key: uuid(), usage, chars: 40, testPayments, ...overrides
  });
  return { records, faults, reserve, usage };
}

test('included usage has Korean monthly boundaries, length buckets and no content', async () => {
  const { records, reserve } = fixture();
  const key = uuid();
  const finish = await reserve({ key, chars: 1000 });
  const month = records.get(monthly), row = records.get(reservation(key));
  assert.equal(month.periodStart.toISOString(), '2026-11-30T15:00:00.000Z');
  assert.equal(month.periodEnd.toISOString(), '2026-12-31T15:00:00.000Z');
  assert.equal(row.lengthBucket, '1k-5k');
  assert.ok(Math.abs(row.expireAt - Date.now() - 35 * 86400000) < 5000);
  assert.deepEqual([month.reservedCount, month.reservedChars], [1, 1000]);
  await Promise.all([finish(true), finish(true)]);
  assert.deepEqual([month.reviewCount, month.chars, month.reservedCount, month.reservedChars], [1, 1000, 0, 0]);
  assert.equal(row.status, 'succeeded');
  await assert.rejects(reserve({ key }), { status: 409 });
  const second = uuid();
  await (await reserve({ key: second }))(false, 'private DB error');
  assert.equal(records.get(reservation(second)).lengthBucket, '<1k');
  assert.equal(records.get(reservation(second)).status, 'released');
  assert.doesNotMatch(JSON.stringify([...records]), /private DB error/);
  assert.deepEqual([month.reviewCount, month.reservedCount], [1, 0]);
});

test('reject missing, inactive, password-reset accounts and malformed reservations before billing', async () => {
  const { reserve, records, usage } = fixture();
  await assert.rejects(reserve({ chars: 1001 }), { status: 413 });
  await assert.rejects(reserve({ key: 'not-a-uuid' }), { status: 409 });
  await assert.rejects(reserve({ usage: { ...usage, reset_at: 'invalid' } }), { status: 503 });
  records.get(account).mustChangePassword = true;
  await assert.rejects(reserve(), { status: 403 });
  records.set(account, { status: 'suspended' });
  await assert.rejects(reserve(), { status: 403 });
  records.delete(account);
  await assert.rejects(reserve(), { status: 409 });
  assert.equal(records.size, 0);
});

test('a previous dashed UUID and concurrent submissions cannot double reserve', async () => {
  const { reserve, records } = fixture();
  const old = randomUUID();
  records.set(reservation(old), { status: 'succeeded' });
  await assert.rejects(reserve({ key: old.replaceAll('-', '') }), { status: 409 });
  const key = uuid();
  const [winner, duplicate] = await Promise.allSettled([reserve({ key }), reserve({ key })]);
  assert.equal(duplicate.reason.status, 409);
  await winner.value(true);
  assert.equal(records.get(monthly).reviewCount, 1);
});

test('two verified members can submit the same UUID without sharing quota or results', async () => {
  const { reserve, records } = fixture({ limits: { monthlyReviews: 1 } });
  const other = 'member2';
  records.set('users/' + other, { status: 'active' });
  const key = uuid();
  const [first, second] = await Promise.all([reserve({ key }), reserve({ key, uid: other })]);
  await Promise.all([first(false, 'disconnected'), second(true)]);
  assert.equal(records.get(reservation(key)).status, 'released');
  assert.equal(records.get(monthly).reservedCount, 0);
  assert.equal(records.get(monthly).reviewCount, undefined);
  assert.equal(records.get('users/' + other + '/usage/' + period).reviewCount, 1);
  await assert.rejects(reserve({ uid: other }), { status: 429 });
  await (await reserve())(true);
  assert.equal(records.get(monthly).reviewCount, 1);
});

test('an in-flight included review never forces another request onto paid credits', async () => {
  const { reserve, records } = fixture({ user: { reviewCredits: 1 }, limits: { monthlyReviews: 1 } });
  const finish = await reserve();
  await assert.rejects(reserve(), { status: 429 });
  await finish(false);
  await (await reserve())(true);
  assert.equal(records.get(account).reviewCredits, 1);
});

test('recover abandoned included usage only for an expired R56 attempt of this member', async () => {
  const { reserve, records } = fixture({ limits:{monthlyReviews:1}, user:{reviewCredits:1} });
  const key = uuid();
  const lateFinish = await reserve({key, chars:72});
  const previous = records.get(reservation(key));
  previous.createdAt = new Date(Date.now()-660000);
  const other = {...previous,uid:'member2'}, paid = {...previous,creditField:'reviewCredits'};
  records.set('usageReservations/member2_'+uuid(),other);
  records.set(reservation(uuid()),paid);
  const finish = await reserve({chars:21});
  assert.equal(previous.status,'released');
  assert.equal(previous.errorCategory,'hold_expired');
  assert.equal(other.status,'reserved');
  assert.equal(paid.status,'reserved');
  const month = records.get(monthly);
  assert.deepEqual([month.reservedCount,month.reservedChars],[1,21]);
  assert.equal(await lateFinish(true),false);
  assert.equal(await finish(true),true);
  assert.deepEqual([month.reviewCount,month.chars,month.reservedCount,month.reservedChars],[1,21,0,0]);
  assert.equal(records.get(account).reviewCredits,1);
});

test('leave an older server reservation alone and reject inconsistent abandoned counters', async () => {
  const { reserve, records } = fixture({limits:{monthlyChars:60}});
  const key = uuid();
  await reserve({key});
  const row = records.get(reservation(key));
  row.createdAt = new Date(Date.now()-660000);
  const {attemptId} = row;
  delete row.attemptId;
  await assert.rejects(reserve(),{status:429});
  row.attemptId=attemptId;
  records.get(monthly).reservedChars=39;
  await assert.rejects(reserve(),{status:503});
  assert.equal(row.status,'reserved');
});

test('last test credit has one winner and a failure releases it without touching live credits', async () => {
  const { records, reserve } = fixture({
    testPayments: true, user: { reviewCredits: 7, testReviewCredits: 1, testReviewCreditsHolds: { old: 1 } }
  });
  records.set(monthly, { reviewCount: 3 });
  const [winner, loser] = await Promise.allSettled([reserve(), reserve()]);
  assert.equal(loser.reason.status, 429);
  const user = records.get(account);
  assert.equal(Object.keys(user.testReviewCreditsHolds).length, 1);
  await winner.value(false, 'timeout');
  assert.deepEqual(user.testReviewCreditsHolds, {});
  assert.equal(user.testReviewCredits, 1);
  const finish = await reserve();
  await Promise.all([finish(true), finish(true)]);
  assert.deepEqual([user.testReviewCredits, user.reviewCredits], [0, 7]);
  assert.deepEqual([records.get(monthly).reviewCount, records.get(monthly).creditReviews], [4, 1]);
  await assert.rejects(reserve(), { status: 429 });
});

test('over-limit document uses one credit and preserves the remaining included characters', async () => {
  const { records, reserve } = fixture({ limits: { monthlyChars: 50 }, user: { reviewCredits: 1 } });
  for (const chars of [40, 15, 10]) await (await reserve({ chars }))(true);
  const month = records.get(monthly);
  assert.deepEqual([month.reviewCount, month.chars, month.creditChars, month.creditReviews], [3, 65, 15, 1]);
  assert.equal(records.get(account).reviewCredits, 0);
});

test('beta still records a review without consuming a credit', async () => {
  const { reserve, records } = fixture({ limits: { monthlyReviews: 0 }, user: { reviewCredits: 1 }, enforce: false });
  await (await reserve())(true);
  assert.equal(records.get(monthly).reviewCount, 1);
  assert.equal(records.get(account).reviewCredits, 1);
});

test('expired hold cannot charge a paid credit', async () => {
  const { reserve, records } = fixture({ limits: { monthlyReviews: 0 }, user: { reviewCredits: 1 } });
  const key = uuid();
  const finish = await reserve({ key });
  records.get(account).reviewCreditsHolds[key] = 1;
  assert.equal(await finish(true),false);
  assert.equal(records.get(account).reviewCredits, 1);
  assert.equal(records.get(reservation(key)).errorCategory, 'hold_expired');
});

for (const point of ['before', 'after']) {
  test('reserve and finish tolerate lost responses ' + point + ' commit', async () => {
    const { records, faults, reserve } = fixture({ limits: { monthlyReviews: 0 }, user: { reviewCredits: 2 } });
    for (const success of [true, false]) {
      faults.push(point);
      const key = uuid();
      const finish = await reserve({ key });
      await assert.rejects(reserve({ key }), { status: 409 });
      faults.push(point);
      await finish(success);
      assert.equal(records.get(reservation(key)).status, success ? 'succeeded' : 'released');
    }
    assert.deepEqual(records.get(account).reviewCreditsHolds, {});
    assert.equal(records.get(account).reviewCredits, 1);
    assert.equal(records.get(monthly).reviewCount, 1);
  });
}

test('persistent database failures produce a sanitized 503 and release the queue', async () => {
  const { faults, reserve } = fixture();
  faults.push('before', 'before', 'before');
  await assert.rejects(reserve(), error => error.status === 503 && !error.message.includes('private DB error'));
  await (await reserve())(true);
});

test('lost commit responses and unavailable verification reads do not duplicate monthly counters', async () => {
  const { records, faults, reserve } = fixture();
  const key = uuid();
  faults.push('after', 'read');
  const finish = await reserve({ key });
  const month = records.get(monthly);
  assert.deepEqual([month.reservedCount, month.reservedChars], [1, 40]);
  faults.push('after', 'read');
  await finish(true);
  await finish(false, 'timeout');
  assert.equal(records.get(reservation(key)).status, 'succeeded');
  assert.deepEqual([month.reviewCount, month.chars, month.reservedCount, month.reservedChars], [1, 40, 0, 0]);
  assert.deepEqual(faults, []);
});

test('after an outage a repeated finish can safely release the original reservation', async () => {
  const { records, faults, reserve } = fixture();
  const key = uuid();
  const finish = await reserve({ key });
  faults.push('before', 'before', 'before');
  await assert.rejects(finish(false), { status: 503 });
  assert.equal(records.get(monthly).reservedCount, 1);
  await finish(false, 'timeout');
  await finish(true);
  assert.equal(records.get(monthly).reservedCount, 0);
  assert.equal(records.get(monthly).reviewCount, undefined);
  assert.equal(records.get(reservation(key)).status, 'released');
});
