/** Meters background worker time as `jobs.compute_sec` against the owning suite org (never blocks or fails a job). */
import { trackAppMeter } from './billing-meters.js';

type SessionOrgLookup = {
  dispatchSession: {
    findUnique: (args: unknown) => Promise<{ purchaseOrder?: { organization?: { renverseOrgId?: string | null } | null } | null } | null>;
  };
};

export async function meterSessionJob(prisma: unknown, sessionId: string, job: string, startedAtMs: number): Promise<void> {
  try {
    const seconds = Math.max(1, Math.round((Date.now() - startedAtMs) / 1000));
    const s = await (prisma as SessionOrgLookup).dispatchSession.findUnique({
      where: { id: sessionId },
      select: { purchaseOrder: { select: { organization: { select: { renverseOrgId: true } } } } },
    });
    const orgId = s?.purchaseOrder?.organization?.renverseOrgId;
    trackAppMeter({ orgId: orgId || 'unattributed', appKey: 'smartload', meter: 'jobs.compute_sec', quantity: seconds, meta: { job } });
  } catch {
    /* metering must never affect job outcome */
  }
}

/** Suite org of a dispatch session; null when unlinked or unavailable. */
export async function orgForSession(prisma: unknown, sessionId: string): Promise<string | null> {
  try {
    const s = await (prisma as SessionOrgLookup).dispatchSession.findUnique({
      where: { id: sessionId },
      select: { purchaseOrder: { select: { organization: { select: { renverseOrgId: true } } } } },
    });
    return s?.purchaseOrder?.organization?.renverseOrgId ?? null;
  } catch {
    return null;
  }
}

export function meterEmailSent(renverseOrgId: string | null | undefined): void {
  trackAppMeter({ orgId: renverseOrgId || 'unattributed', appKey: 'smartload', meter: 'emails.sent', quantity: 1 });
}
