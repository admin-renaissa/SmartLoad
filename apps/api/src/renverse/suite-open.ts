/**
 * SmartLoad suite-open resolver (contracts/deeplink).
 * shipment sid → org-scoped purchase order → /app/orders/:id
 */
export type SuiteOpenResult =
  | { status: 200; redirect: string }
  | { status: 400 | 401 | 403 | 404; error: string };

export type SuiteOpenDeps = {
  findOrder: (id: string, organizationId: string) => Promise<{ id: string } | null>;
  resolveIdMap: (q: {
    orgId: string;
    entityType: string;
    sourceApp: string;
    sourceId: string;
  }) => Promise<string | null>;
  orgRenverseId: (organizationId: string) => Promise<string | null>;
};

export async function resolveSmartloadSuiteOpen(
  query: { type?: string; sid?: string; src?: string; orgId?: string },
  user: { userId?: string; organizationId?: string | null } | null,
  deps: SuiteOpenDeps,
  env: Record<string, string | undefined> = process.env,
): Promise<SuiteOpenResult> {
  const type = String(query.type || '').trim().toLowerCase();
  const sid = String(query.sid || '').trim();
  const src = String(query.src || '').trim().toLowerCase();
  if (!type || !sid) return { status: 400, error: 'type and sid required' };
  if (type !== 'shipment') return { status: 404, error: 'unknown_type' };
  if (!user?.userId) return { status: 401, error: 'authentication_required' };
  const organizationId = String(user.organizationId || '').trim();
  if (!organizationId) return { status: 403, error: 'forbidden' };

  const suite = String(env.RENVERSE_MODE || '').toLowerCase() === 'suite';
  const linkedOrg = await deps.orgRenverseId(organizationId);
  if (suite && !linkedOrg) return { status: 403, error: 'not_entitled' };
  if (query.orgId && linkedOrg && query.orgId !== linkedOrg) return { status: 404, error: 'not_found' };

  let localId = sid;
  if (src && src !== 'smartload') {
    if (!linkedOrg) return { status: 404, error: 'unmapped' };
    const mapped = await deps.resolveIdMap({
      orgId: linkedOrg,
      entityType: 'shipment',
      sourceApp: src,
      sourceId: sid,
    });
    if (!mapped) return { status: 404, error: 'unmapped' };
    localId = mapped;
  }

  const order = await deps.findOrder(localId, organizationId);
  if (!order) return { status: 404, error: 'not_found' };
  return { status: 200, redirect: `/app/orders/${encodeURIComponent(order.id)}` };
}

export async function resolveConnectIdMap(
  q: { orgId: string; entityType: string; sourceApp: string; sourceId: string },
  env: Record<string, string | undefined> = process.env,
): Promise<string | null> {
  const base = (env.RENVERSE_CONNECT_URL || '').trim().replace(/\/+$/, '');
  const token = (
    env.RENVERSE_CONNECT_SERVICE_TOKEN ||
    env.CONNECT_SERVICE_TOKEN ||
    env.RENVERSE_CONNECT_TOKEN ||
    ''
  ).trim();
  if (!base || !token) return null;
  const url = new URL(`${base}/v1/idmap`);
  url.searchParams.set('orgId', q.orgId);
  url.searchParams.set('entityType', q.entityType);
  url.searchParams.set('sourceApp', q.sourceApp);
  url.searchParams.set('sourceId', q.sourceId);
  url.searchParams.set('targetApp', 'smartload');
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) return null;
  const data = (await res.json()) as { targetId?: string };
  return typeof data.targetId === 'string' && data.targetId ? data.targetId : null;
}
