/**
 * Non-blocking RenBilling meter batcher for product apps.
 * Reports non-LLM usage (storage.gb_day, ocr.pages, emails.sent, seats.active)
 * and standalone/direct LLM fallback tokens (ai.direct) to POST /v1/meters.
 */

export type AppMeterEvent = {
  orgId: string;
  appKey: string;
  meter: string;
  quantity: number;
  userId?: string;
  bucket?: string;
  /** Absolute reading for the bucket (e.g. a daily storage snapshot): the key is not stamped, so a re-send is idempotent. */
  once?: boolean;
  meta?: Record<string, unknown>;
};

const buffer = new Map<string, AppMeterEvent>();
/** Events whose first send failed keep their send key so a retry is idempotent; new usage gets a fresh key. */
const retry = new Map<string, AppMeterEvent>();
let flushSeq = 0;
let timer: ReturnType<typeof setInterval> | null = null;

export function isBillingMeteringConfigured(): boolean {
  return Boolean(
    (process.env.RENVERSE_BILLING_URL || process.env.BILLING_URL) &&
      (process.env.BILLING_USAGE_TOKEN || process.env.BILLING_SERVICE_TOKEN),
  );
}

export function trackAppMeter(event: AppMeterEvent): void {
  if (!event.orgId || !event.appKey || !event.meter || !Number.isFinite(event.quantity) || event.quantity <= 0) {
    return;
  }
  if (!isBillingMeteringConfigured()) return;

  const bucket = event.bucket || new Date().toISOString().slice(0, 13);
  const key = `${event.appKey}:${event.orgId}:${event.userId || ''}:${event.meter}:${bucket}`;
  const cur = buffer.get(key);
  if (cur) {
    cur.quantity = event.once ? event.quantity : cur.quantity + event.quantity;
  } else {
    buffer.set(key, { ...event, bucket });
  }

  if (!timer) {
    timer = setInterval(() => {
      void flushAppMeters();
    }, 60_000);
    timer.unref();
  }
}

const seenDailySeats = new Set<string>();

/** Records 1 active seat per (appKey, orgId, userId) per UTC day without repeat HTTP calls. */
export function trackDailySeat(orgId: string, appKey: string, userId?: string | null): void {
  if (!orgId || !userId || !isBillingMeteringConfigured()) return;
  const day = new Date().toISOString().slice(0, 10);
  const k = `${appKey}:${orgId}:${userId}:${day}`;
  if (seenDailySeats.has(k)) return;
  if (seenDailySeats.size > 20_000) seenDailySeats.clear();
  seenDailySeats.add(k);
  trackAppMeter({ orgId, appKey, meter: 'seats.active', quantity: 1, userId, bucket: day });
}

export async function flushAppMeters(send: typeof fetch = fetch): Promise<{ sent: number; failed: number }> {
  if (buffer.size === 0 && retry.size === 0) return { sent: 0, failed: 0 };
  const baseUrl = (process.env.RENVERSE_BILLING_URL || process.env.BILLING_URL || '').replace(/\/$/, '');
  const token = process.env.BILLING_USAGE_TOKEN || process.env.BILLING_SERVICE_TOKEN || '';
  if (!baseUrl || !token) return { sent: 0, failed: 0 };

  // Each flush of an aggregation key is a distinct delta, so it needs its own idempotency key;
  // a failed delta is retried under the same key it was first sent with.
  const batch = new Map<string, AppMeterEvent>(retry);
  retry.clear();
  const stamp = `${Date.now().toString(36)}${(flushSeq++).toString(36)}`;
  for (const [key, e] of buffer) batch.set(e.once ? key : `${key}:${stamp}`, e);
  buffer.clear();
  let sent = 0;
  let failed = 0;

  for (const [idempotencyKey, e] of batch) {
    try {
      const res = await send(`${baseUrl}/v1/meters`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          orgId: e.orgId,
          meter: e.meter,
          quantity: e.quantity,
          idempotencyKey,
          meta: {
            ...(e.meta || {}),
            appKey: e.appKey,
            ...(e.userId ? { userId: e.userId } : {}),
          },
        }),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok && res.status !== 202) throw new Error(`billing_${res.status}`);
      sent += 1;
    } catch {
      failed += 1;
      if (retry.size < 500) retry.set(idempotencyKey, e);
    }
  }
  return { sent, failed };
}
