// Keep the same account, usage and reservation documents as web_starter/members.py.
// Only a character count crosses this boundary. The gateway authenticates the user
// and obtains plan limits from the member server before calling reserveUsage.
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const locks = new Map();
const holdSeconds = 600;
const uuid4 = /^[a-f0-9]{12}4[a-f0-9]{3}[89ab][a-f0-9]{15}$/;
const failureCategories = new Set([
  'engine_error', 'timeout', 'engine_timeout', 'cancelled', 'disconnected', 'client_disconnect', 'capacity'
]);

class UsageError extends Error {
  constructor(status) {
    super('Member review usage unavailable');
    this.status = status;
  }
}

function count(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new UsageError(503);
  return value;
}

function holdsFor(user, field) {
  const holds = user[field + 'Holds'] ?? {};
  if (typeof holds !== 'object' || Array.isArray(holds)) throw new UsageError(503);
  const now = Date.now() / 1000;
  return Object.fromEntries(Object.entries(holds).filter(([, end]) => count(end) > now));
}

function lengthBucket(chars) {
  return chars < 1000 ? '<1k' : chars < 5000 ? '1k-5k' : chars < 10000 ? '5k-10k' : '10k+';
}

// A hard stop between reserve and finish can strand an included review.
// Read only when a pending reservation would block a new included review.
// Never release the old server's reservations, other users' work or paid holds.
async function abandonedIncluded(tx, reservations, uid, period) {
  const pending = reservations.where('uid','==',uid).where('period','==',period)
    .where('status','==','reserved').limit(32);
  const { docs } = await tx.get(pending);
  const cutoff = Date.now() - holdSeconds * 1000;
  return docs.filter(doc => {
    const row = doc.data();
    return !row.creditField && row.units === 1 && row.uid === uid && row.period === period &&
      row.status === 'reserved' && doc.id.startsWith(uid + '_') && uuid4.test(doc.id.slice(uid.length+1)) &&
      typeof row.attemptId === 'string' && uuid4.test(row.attemptId.replaceAll('-','')) &&
      Number.isSafeInteger(row.chars) && row.chars > 0 && row.chars <= 1000 &&
      row.createdAt?.toMillis?.() <= cutoff;
  });
}

// Serialize short writes for one member locally. Firestore transactions still
// protect against other processes. No lock is held while the engine runs.
async function transact(db, uid, action, confirmed) {
  const previous = locks.get(uid);
  let unlock;
  const gate = new Promise(resolve => { unlock = resolve; });
  locks.set(uid, gate);
  try {
    await previous;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await db.runTransaction(action);
        return;
      } catch (error) {
        if (error instanceof UsageError) throw error;
        // A lost acknowledgement is indistinguishable from a failed commit.
        // Only accept a write belonging to this invocation, never another tab.
        try { if (await confirmed()) return; } catch { /* retry the same operation */ }
        if (attempt < 2) await delay(50 * (attempt + 1));
      }
    }
    throw new UsageError(503);
  } finally {
    unlock();
    if (locks.get(uid) === gate) locks.delete(uid);
  }
}

export async function reserveUsage({ db, FieldValue, uid, key, chars, usage, testPayments = false }) {
  if (typeof uid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(uid)) throw new UsageError(403);
  if (typeof key !== 'string' || !uuid4.test(key))
    throw new UsageError(409);
  const { period, reset_at: resetAt, limits, limits_enforced: enforce } = usage ?? {};
  if (typeof period !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)
      || typeof enforce !== 'boolean' || typeof testPayments !== 'boolean' || !limits)
    throw new UsageError(503);
  const [year, month] = period.split('-').map(Number);
  const periodStart = new Date(Date.UTC(year, month - 1, 1, -9));
  const periodEnd = new Date(Date.UTC(year, month, 1, -9));
  if (Date.parse(resetAt) !== periodEnd.getTime()) throw new UsageError(503);
  const maxReviews = count(limits.monthlyReviews);
  const maxChars = count(limits.monthlyChars);
  if (!Number.isSafeInteger(chars) || chars < 1 || (enforce && chars > count(limits.maxCharsPerReview)))
    throw new UsageError(413);

  const field = testPayments ? 'testReviewCredits' : 'reviewCredits';
  const account = db.collection('users').doc(uid);
  const monthly = account.collection('usage').doc(period);
  const reservations = db.collection('usageReservations');
  const ref = reservations.doc(uid + '_' + key);
  // Previous clients could send the dashed representation of a UUID.
  const dashed = [key.slice(0,8), key.slice(8,12), key.slice(12,16), key.slice(16,20), key.slice(20)].join('-');
  const legacy = reservations.doc(uid + '_' + dashed);
  const attemptId = randomUUID();
  const owned = (row, status) => row?.attemptId === attemptId && row.status === status;
  const confirmed = async status => owned((await ref.get()).data(), status);
  const timestamp = () => FieldValue.serverTimestamp();
  const inc = n => FieldValue.increment(n);

  await transact(db, uid, async tx => {
    const existing = await tx.get(ref);
    if (owned(existing.data(), 'reserved')) return;
    if (existing.exists || (await tx.get(legacy)).exists) throw new UsageError(409);
    const user = (await tx.get(account)).data();
    if (!user) throw new UsageError(409);
    if (user.status !== 'active' || user.mustChangePassword) throw new UsageError(403);
    // Trust only transaction reads for counters. The GET response may be stale.
    const use = (await tx.get(monthly)).data() ?? {};
    const reviews = count(use.reviewCount ?? 0) - count(use.creditReviews ?? 0);
    const usedChars = count(use.chars ?? 0) - count(use.creditChars ?? 0);
    if (reviews < 0 || usedChars < 0) throw new UsageError(503);
    const pending = count(use.reservedCount ?? 0), pendingChars = count(use.reservedChars ?? 0);
    const included = reviews < maxReviews && usedChars + chars <= maxChars;
    const reservation = {
      uid, period, attemptId, status: 'reserved', units: 1, chars, lengthBucket: lengthBucket(chars),
      createdAt: timestamp(), expireAt: new Date(Date.now() + 35 * 86400000)
    };
    if (enforce && !included) {
      const holds = holdsFor(user, field);
      if (count(user[field] ?? 0) <= Object.keys(holds).length) throw new UsageError(429);
      holds[key] = Math.floor(Date.now() / 1000) + holdSeconds;
      tx.update(account, { [field + 'Holds']: holds });
      reservation.creditField = field;
    } else {
      let returned = 0, returnedChars = 0;
      if (enforce && (reviews + pending + 1 > maxReviews || usedChars + pendingChars + chars > maxChars)) {
        const expired = await abandonedIncluded(tx, reservations, uid, period);
        returned = expired.length;
        returnedChars = expired.reduce((sum, doc) => sum + doc.data().chars, 0);
        if (returned > pending || returnedChars > pendingChars) throw new UsageError(503);
        // A live included review might still fail. Never spend a credit for it.
        if (reviews + pending - returned + 1 > maxReviews ||
            usedChars + pendingChars - returnedChars + chars > maxChars) throw new UsageError(429);
        for (const doc of expired) tx.update(doc.ref, {status:'released', errorCategory:'hold_expired'});
      }
      tx.set(monthly, {
        reservedCount: inc(1-returned), reservedChars: inc(chars-returnedChars), periodStart, periodEnd, updatedAt: timestamp()
      }, { merge: true });
    }
    tx.set(ref, reservation);
  }, () => confirmed('reserved'));

  const started = performance.now();
  return async function finish(success, category = null) {
    const status = success === true ? 'succeeded' : 'released';
    const durationMs = Math.floor(performance.now() - started);
    const errorCategory = category == null || failureCategories.has(category) ? category : 'engine_error';
    let committed = false;
    await transact(db, uid, async tx => {
      const row = (await tx.get(ref)).data();
      committed = owned(row, status);
      if (!owned(row, 'reserved')) return;
      const changes = { updatedAt: timestamp() };
      if (row.creditField) {
        if (row.creditField !== field) throw new UsageError(503);
        const user = (await tx.get(account)).data() ?? {};
        const holds = holdsFor(user, field);
        if (!Object.hasOwn(holds, key)) {
          tx.update(ref, { status: 'released', errorCategory: 'hold_expired' });
          return;
        }
        delete holds[key];
        const update = { [field + 'Holds']: holds };
        if (success === true) {
          update[field] = inc(-1);
          changes.creditReviews = inc(1);
          changes.creditChars = inc(chars);
        }
        tx.update(account, update);
      } else {
        changes.reservedCount = inc(-1);
        changes.reservedChars = inc(-chars);
      }
      if (success === true) {
        changes.reviewCount = inc(1);
        changes.chars = inc(chars);
      }
      if (success === true || !row.creditField) tx.set(monthly, changes, { merge: true });
      tx.update(ref, { status, durationMs, errorCategory });
      committed = true;
    }, () => confirmed(status));
    return committed;
  };
}
