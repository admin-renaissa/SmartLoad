/**
 * RenVerse suite join for SmartLoad (appKey: smartload, entitlement: addon).
 * Organization + OrgMembership tenancy; hasAddon gates; ISSA tools; POD smoke alias.
 *
 * SMARTLOAD_TALLY_MODE=onprem (default) — Tally bridge stays on-prem.
 */
import { Readable } from 'node:stream';
import { appChat, appChatHubUrl, identityTokenFrom } from './issa-app-chat.js';
import type { FastifyPluginAsync } from 'fastify';
import fp from 'fastify-plugin';
import { emitPodConfirmed } from './emit-pod-confirmed.js';
import { emitLeadCaptured } from './emit-lead-captured.js';
import { handlePeerListRequest, handlePeerReadRequest, listSmartloadPeerProjections, loadSmartloadPeerProjection } from './peer-read.js';
import {
  createMemoryTenancyStore,
  createPrismaTenancyStore,
  ensureOrgAndMembership,
  assertSameOrg,
  provisionOrgForSuite,
  siteIdForOrg,
  type TenancyStore,
} from './tenancy.js';
import {
  requireSmartloadAddon,
  isSuiteMode,
  ADDON_NOT_ENABLED,
} from './addon-gate.js';
import {
  createSmartloadIssaHandlers,
  SMARTLOAD_ISSA_PERSONA,
} from './issa-tools.js';
import {
  authorizeSmartloadIssaTool,
  registerIssaHubOnBoot,
} from './issa-hub-boot.js';
import { ensureCutoverColumn } from './suite-cutover.js';
import {
  clearRenverseLinkCookie,
  linkRenverseIdentityToUser,
  readRenverseLinkUserId,
  setRenverseLinkCookie,
} from './suite-link.js';
import {
  applyConsumeEnvelope,
  consumePendingEvents,
  isConnectServiceAuthorized,
  startConsumeLoop,
  consumeOnDemand,
} from './connect-consume.js';
import {
  appDirectoryServiceToken,
  isAppDirectoryServiceAuthorized,
  listTenantUsers,
  listTenants,
  lookupOrgsByName,
  lookupTenantsByEmail,
} from './app-directory.js';
import { resolveConnectIdMap, resolveSmartloadSuiteOpen } from './suite-open.js';

type AccessTokenClaims = {
  sub: string;
  org_id: string;
  roles?: string[];
  apps?: string[];
  addons?: string[];
  email?: string;
  name?: string;
};

const memoryStore = createMemoryTenancyStore();

function readCookie(
  req: { headers: { cookie?: string }; cookies?: Record<string, string> },
  name: string,
): string | undefined {
  if (req.cookies?.[name]) return req.cookies[name];
  const raw = req.headers.cookie || '';
  const match = raw.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return match?.[1] ? decodeURIComponent(match[1]) : undefined;
}

function prismaTenancyStore(prisma: any): TenancyStore {
  return createPrismaTenancyStore(prisma);
}

async function resolveStore(fastify: any): Promise<TenancyStore> {
  try {
    if (fastify.prisma?.organization) {
      return prismaTenancyStore(fastify.prisma);
    }
  } catch {
    /* fall through */
  }
  return memoryStore;
}

const renverseRoutesPlugin: FastifyPluginAsync = async (fastify) => {
  process.env.RENVERSE_APP_KEY = process.env.RENVERSE_APP_KEY || 'smartload';
  const mode = process.env.RENVERSE_MODE || 'standalone';
  const tallyMode = () => process.env.SMARTLOAD_TALLY_MODE || 'onprem';

  try {
    if ((fastify as any).prisma) {
      await ensureCutoverColumn((fastify as any).prisma);
    }
  } catch {
    /* boot without DB */
  }

  let pkgs: {
    createSuiteOidcRouter: (opts: any) => any;
    runFirstEnable: (opts: any) => Promise<any>;
    isFlagEnabled: (n: string) => boolean;
    createIssaToolRouter?: (opts: any) => any;
    hasAddon?: (c: any, k: string) => boolean;
  } | null = null;

  try {
    const adapter = await import('@renverse/suite-oidc-adapter');
    const auth = await import('@renverse/auth-sdk');
    let createIssaToolRouter: ((opts: any) => any) | undefined;
    try {
      const ai = await import('@renverse/ai-sdk');
      createIssaToolRouter = ai.createIssaToolRouter;
    } catch {
      /* optional */
    }
    pkgs = {
      createSuiteOidcRouter: adapter.createSuiteOidcRouter,
      runFirstEnable: adapter.runFirstEnable,
      isFlagEnabled: auth.isFlagEnabled,
      createIssaToolRouter,
      hasAddon: auth.hasAddon as (c: any, k: string) => boolean,
    };
  } catch (e) {
    fastify.log.warn(
      { err: e },
      '[renverse] @renverse packages unavailable — status-only mode',
    );
  }

  fastify.get('/renverse/suite/open', {
    preHandler: (fastify as any).requireAuth,
  }, async (req, reply) => {
    const q = req.query as { type?: string; sid?: string; src?: string; orgId?: string };
    const user = (req as any).user as { userId?: string; organizationId?: string } | undefined;
    const organizationId = String((req as any).org?.organizationId || user?.organizationId || '');
    const prisma = (fastify as any).prisma;
    const out = await resolveSmartloadSuiteOpen(
      q,
      user?.userId ? { userId: user.userId, organizationId } : null,
      {
        findOrder: async (id, orgId) =>
          prisma?.purchaseOrder?.findFirst?.({
            where: { id, organizationId: orgId },
            select: { id: true },
          }) ?? null,
        orgRenverseId: async (orgId) => {
          const row = await prisma?.organization?.findFirst?.({
            where: { id: orgId },
            select: { renverseOrgId: true },
          });
          return row?.renverseOrgId ?? null;
        },
        resolveIdMap: (mapQ) => resolveConnectIdMap(mapQ),
      },
    );
    if (out.status === 200) return reply.send({ redirect: out.redirect });
    return reply.code(out.status).send({ error: out.error });
  });

  fastify.get('/renverse/status', async (req, reply) => {
    const orgId =
      typeof (req.query as { orgId?: string }).orgId === 'string'
        ? String((req.query as { orgId?: string }).orgId).trim()
        : '';
    let tenantCutover = false;
    if (orgId && (fastify as any).prisma) {
      try {
        tenantCutover = false;
      } catch {
        tenantCutover = false;
      }
    }
    let authPhase: string = mode === 'suite' ? 'dual' : 'standalone';
    try {
      const { resolveAuthPhase } = await import('@renverse/auth-sdk');
      authPhase = resolveAuthPhase({ mode, tenantCutover });
    } catch {
      try {
        const { resolveAuthPhase } = await import('./suite-auth-gate.js');
        authPhase = resolveAuthPhase({ mode, tenantCutover });
      } catch {
        /* keep default */
      }
    }
    const { isBillingMeteringConfigured } = await import('./billing-meters.js');
    return reply.send({
      ok: true,
      mode,
      appKey: 'smartload',
      suiteRole: 'addon',
      entitlement: 'addon',
      billing: { meteringConfigured: isBillingMeteringConfigured() },
      oidc: mode === 'suite' && Boolean(pkgs),
      authPhase,
      identityOnly: authPhase === 'cutover',
      tenantCutover,
      packagesLoaded: Boolean(pkgs),
      contractsVersion: process.env.RENVERSE_CONTRACTS_VERSION || '1.0.0',
      tallyMode: tallyMode(),
      tallyNote:
        'SMARTLOAD_TALLY_MODE=onprem — Tally bridge stays on-prem (not cloud)',
      issaPersona: SMARTLOAD_ISSA_PERSONA,
      connectEmit: pkgs
        ? pkgs.isFlagEnabled('renverse.connect.emit')
        : Boolean(process.env.RENVERSE_CONNECT_URL),
      connectConsume: pkgs
        ? pkgs.isFlagEnabled('renverse.connect.consume')
        : Boolean(process.env.RENVERSE_CONNECT_URL),
      timestamp: new Date().toISOString(),
    });
  });

  // Service-to-service only (bearer token gated) — used by RenVerse identity
  // for existing-app-user self-service onboarding. Unauthenticated by
  // SmartLoad's normal session middleware; the bearer check below is the
  // only gate and runs unconditionally before any DB access.
  fastify.get('/renverse/identity/lookup-by-email', async (req, reply) => {
    const auth = String(req.headers.authorization || '');
    const presented = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!appDirectoryServiceToken()) {
      return reply.code(503).send({ error: 'directory_service_token_not_configured' });
    }
    if (!isAppDirectoryServiceAuthorized(presented)) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
    const email =
      typeof (req.query as { email?: string }).email === 'string'
        ? String((req.query as { email?: string }).email).trim()
        : '';
    if (!email) {
      return reply.send({ matches: [] });
    }
    const prisma = (fastify as any).prisma;
    if (!prisma) {
      return reply.send({ matches: [] });
    }
    try {
      const matches = await lookupTenantsByEmail(prisma, email);
      return reply.send({ matches });
    } catch (e) {
      fastify.log.warn({ err: e }, '[renverse] identity lookup-by-email failed');
      return reply.code(502).send({ error: 'lookup_failed' });
    }
  });

  fastify.get('/renverse/identity/lookup-by-org', async (req, reply) => {
    const auth = String(req.headers.authorization || '');
    const presented = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!appDirectoryServiceToken()) {
      return reply.code(503).send({ error: 'directory_service_token_not_configured' });
    }
    if (!isAppDirectoryServiceAuthorized(presented)) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
    const name =
      typeof (req.query as { name?: string }).name === 'string'
        ? String((req.query as { name?: string }).name).trim()
        : '';
    const prisma = (fastify as any).prisma;
    if (!prisma || name.length < 3) {
      return reply.send({ matches: [] });
    }
    try {
      const matches = await lookupOrgsByName(prisma, name);
      return reply.send({ matches });
    } catch (e) {
      fastify.log.warn({ err: e }, '[renverse] identity lookup-by-org failed');
      return reply.code(502).send({ error: 'lookup_failed' });
    }
  });

  fastify.get('/renverse/identity/tenant-users', async (req, reply) => {
    const auth = String(req.headers.authorization || '');
    const presented = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!appDirectoryServiceToken()) {
      return reply.code(503).send({ error: 'directory_service_token_not_configured' });
    }
    if (!isAppDirectoryServiceAuthorized(presented)) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
    const externalTenantId =
      typeof (req.query as { externalTenantId?: string }).externalTenantId === 'string'
        ? String((req.query as { externalTenantId?: string }).externalTenantId).trim()
        : '';
    const prisma = (fastify as any).prisma;
    if (!prisma) return reply.code(503).send({ error: 'lookup_unavailable' });
    try {
      return reply.send({ users: await listTenantUsers(prisma, externalTenantId) });
    } catch (e) {
      fastify.log.warn({ err: e }, '[renverse] identity tenant-users failed');
      return reply.code(502).send({ error: 'lookup_failed' });
    }
  });

  fastify.get('/renverse/identity/tenants', async (req, reply) => {
    const auth = String(req.headers.authorization || '');
    const presented = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!appDirectoryServiceToken()) {
      return reply.code(503).send({ error: 'directory_service_token_not_configured' });
    }
    if (!isAppDirectoryServiceAuthorized(presented)) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
    const prisma = (fastify as any).prisma;
    if (!prisma) return reply.code(503).send({ error: 'lookup_unavailable' });
    const cursor =
      typeof (req.query as { cursor?: string }).cursor === 'string'
        ? String((req.query as { cursor?: string }).cursor)
        : '';
    try {
      return reply.send(await listTenants(prisma, cursor));
    } catch (e) {
      fastify.log.warn({ err: e }, '[renverse] identity tenants failed');
      return reply.code(502).send({ error: 'lookup_failed' });
    }
  });

  fastify.post('/renverse/identity/provision-org', async (req, reply) => {
    const auth = String(req.headers.authorization || '');
    const presented = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!appDirectoryServiceToken()) {
      return reply.code(503).send({ error: 'directory_service_token_not_configured' });
    }
    if (!isAppDirectoryServiceAuthorized(presented)) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
    const body = (req.body || {}) as { orgId?: string; organizationName?: string; email?: string };
    const orgId = String(body.orgId || '').trim();
    const organizationName = String(body.organizationName || '').trim();
    if (!orgId || !organizationName) {
      return reply.code(400).send({ error: 'invalid_body' });
    }
    try {
      const store = await resolveStore(fastify);
      const org = await provisionOrgForSuite(store, { orgId, organizationName });
      return reply.code(201).send({
        externalTenantId: org.siteId,
        organizationName: org.name,
        tenantName: org.name,
      });
    } catch (e) {
      fastify.log.warn({ err: e }, '[renverse] provision-org failed');
      return reply.code(502).send({ error: 'provision_failed' });
    }
  });

  function connectAuthOk(req: { headers: Record<string, unknown> }): boolean {
    const auth = String(req.headers.authorization || '');
    const presented = auth.startsWith('Bearer ') ? auth.slice(7) : String(req.headers['x-connect-token'] || '');
    return isConnectServiceAuthorized(presented);
  }

  fastify.post('/renverse/events/consume', async (req, reply) => {
    if (!connectAuthOk(req as any)) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
    const prisma = (fastify as any).prisma;
    if (!prisma) {
      return reply.code(503).send({ error: 'db_unavailable' });
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const envelope = {
      id: String(body.id || body.eventId || ''),
      type: String(body.type || ''),
      orgId: String(body.orgId || body.org_id || ''),
      payload: (body.payload || body.data || {}) as Record<string, unknown>,
    };
    if (!envelope.id || !envelope.type) {
      return reply.code(400).send({ error: 'id and type required' });
    }
    const result = await applyConsumeEnvelope(prisma, envelope as any);
    return reply.send({ ok: true, ...result });
  });

  fastify.post('/renverse/connect/consume', async (req, reply) => {
    if (!connectAuthOk(req as any)) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
    const prisma = (fastify as any).prisma;
    if (!prisma) {
      return reply.code(503).send({ error: 'db_unavailable' });
    }
    const result = await consumePendingEvents(prisma);
    return reply.send({ ok: true, ...result });
  });

  // In-app ISSA (RenVerse contracts/issa/in-app.md). Off unless RENVERSE_ISSA_IN_APP=true.
  fastify.route({
    method: ['GET', 'POST', 'DELETE'],
    url: '/renverse/issa-chat/*',
    preHandler: (fastify as any).requireAuth,
    handler: async (req, reply) => {
      if (req.method !== 'GET' && req.headers['x-issa-chat'] !== '1') {
        return reply.code(403).send({ code: 'csrf', message: 'missing x-issa-chat header' });
      }
      const local = await (fastify as any).prisma?.user.findUnique({ where: { id: (req as any).user?.userId }, select: { renverseSub: true } });
      const out = await appChat(
        { hubUrl: appChatHubUrl(), appKey: 'smartload', personaId: 'smartload.ops_assistant' },
        {
          method: req.method,
          path: `/${(req.params as { '*': string })['*']}`,
          query: req.url.split('?')[1] || '',
          body: req.body,
          token: identityTokenFrom({ headers: req.headers }),
          expectedSub: local?.renverseSub,
          accept: req.headers.accept,
        },
      );
      reply.code(out.status).header('content-type', out.headers.get('content-type') || 'application/json').header('cache-control', 'no-store');
      return reply.send(out.body ? Readable.fromWeb(out.body as never) : '');
    },
  });

  fastify.post('/renverse/link/start', {
    preHandler: (fastify as any).requireAuth,
  }, async (req, reply) => {
    if (!isSuiteMode(mode)) {
      return reply.code(400).send({
        error: 'standalone_mode',
        message: 'RenVerse account linking is only available when RENVERSE_MODE=suite.',
      });
    }
    const userId = String((req as any).user?.userId || '');
    if (!userId) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
    setRenverseLinkCookie(reply as any, userId);
    return reply.send({
      ok: true,
      redirectUrl: `/auth/login?returnPath=${encodeURIComponent('/')}`,
    });
  });

  const requireAddonOr403 = (claims: AccessTokenClaims | null | undefined, reply: any) => {
    if (!isSuiteMode(mode)) return true;
    const gate = requireSmartloadAddon(claims as any);
    if (!gate.ok) {
      reply.code(403).send({
        error: ADDON_NOT_ENABLED,
        code: ADDON_NOT_ENABLED,
        message: gate.message,
      });
      return false;
    }
    return true;
  };

  fastify.get('/renverse/site', async (req, reply) => {
    const orgId =
      (req.query as { orgId?: string }).orgId ||
      (req.headers['x-renverse-org-id'] as string | undefined) ||
      readCookie(req as any, 'smartload_org_id');
    if (!orgId) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
    if (isSuiteMode(mode)) {
      const cookieOk = Boolean(readCookie(req as any, 'smartload_org_id'));
      const addonsHeader = String(req.headers['x-renverse-addons'] || '');
      const addons = addonsHeader
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (!cookieOk) {
        if (!requireAddonOr403(
          { sub: 'probe', org_id: orgId, apps: [], addons } as AccessTokenClaims,
          reply,
        )) {
          return;
        }
      }
    }
    const store = await resolveStore(fastify);
    let org = await store.findOrgByRenverseId(orgId);
    if (!org) {
      org = await store.createOrg({
        name: `SmartLoad site ${orgId}`,
        renverseOrgId: orgId,
        siteId: siteIdForOrg(orgId),
      });
    }
    return reply.send({
      orgId,
      siteId: org.siteId,
      name: org.name,
      organizationId: org.id,
      tallyMode: tallyMode(),
    });
  });

  fastify.get<{ Params: { entityType: string }; Querystring: { page?: string; limit?: string; q?: string } }>(
    '/renverse/peer/v1/:entityType',
    async (req, reply) => {
      const result = await handlePeerListRequest({
        mode,
        authorization: String(req.headers.authorization || ''),
        entityType: req.params.entityType,
        page: req.query?.page,
        limit: req.query?.limit,
        q: req.query?.q,
        listProjections: async (opts) => {
          const store = await resolveStore(fastify);
          return listSmartloadPeerProjections({
            ...opts,
            prisma: (fastify as any).prisma,
            findOrgByRenverseId: (orgId) => store.findOrgByRenverseId(orgId),
          });
        },
      });
      return reply.code(result.status).send(result.body);
    },
  );
  fastify.route({
    method: ['POST', 'PUT', 'PATCH', 'DELETE'],
    url: '/renverse/peer/v1/:entityType',
    handler: async (_req, reply) =>
      reply.code(405).send({ error: 'method_not_allowed' }),
  });

  fastify.get<{ Params: { entityType: string; id: string } }>(
    '/renverse/peer/v1/:entityType/:id',
    async (req, reply) => {
      const result = await handlePeerReadRequest({
        mode,
        authorization: String(req.headers.authorization || ''),
        entityType: req.params.entityType,
        id: req.params.id,
        loadProjection: async (opts) => {
          const store = await resolveStore(fastify);
          return loadSmartloadPeerProjection({
            ...opts,
            prisma: (fastify as any).prisma,
            findOrgByRenverseId: (orgId) => store.findOrgByRenverseId(orgId),
          });
        },
      });
      return reply.code(result.status).send(result.body);
    },
  );
  fastify.route({
    method: ['POST', 'PUT', 'PATCH', 'DELETE'],
    url: '/renverse/peer/v1/:entityType/:id',
    handler: async (_req, reply) =>
      reply.code(405).send({ error: 'method_not_allowed' }),
  });

  fastify.post('/renverse/leads/capture', async (req, reply) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const orgId = String(body.orgId || req.headers['x-renverse-org-id'] || '').trim();
    const sourceId = String(body.sourceId || '').trim();
    const email = String(body.email || '').trim();
    if (!orgId || !sourceId || !email) {
      return reply.code(400).send({
        error: 'invalid_lead',
        message: 'orgId, sourceId, and email are required',
      });
    }
    if (isSuiteMode(mode) && orgId) {
      const addons = String(req.headers['x-renverse-addons'] || 'smartload')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (!requireAddonOr403({ sub: 'x', org_id: orgId, apps: [], addons } as any, reply)) {
        return;
      }
    }
    const writeOutbox = async (row: {
      eventId: string;
      type: string;
      orgId: string;
      payload: Record<string, unknown>;
    }) => {
      try {
        await (fastify as any).prisma?.$executeRawUnsafe?.(
          `INSERT INTO renverse_outbox (event_id, type, org_id, payload)
           VALUES ($1, $2, $3, $4::jsonb)
           ON CONFLICT (event_id) DO NOTHING`,
          row.eventId,
          row.type,
          row.orgId,
          JSON.stringify(row.payload),
        );
      } catch {
        /* table may not exist yet in unit env */
      }
    };
    const result = await emitLeadCaptured({
      orgId,
      sourceId,
      email,
      name: body.name !== undefined ? String(body.name) : undefined,
      company: body.company !== undefined ? String(body.company) : undefined,
      consent: typeof body.consent === 'boolean' ? body.consent : undefined,
      attrs:
        body.attrs && typeof body.attrs === 'object'
          ? (body.attrs as Record<string, unknown>)
          : undefined,
      idempotencyKey: body.idempotencyKey
        ? String(body.idempotencyKey)
        : undefined,
      writeOutbox,
    });
    return reply.send(result);
  });

  fastify.get<{ Params: { id: string } }>(
    '/renverse/shipments/:id',
    async (req, reply) => {
      const orgId =
        (req.query as { orgId?: string }).orgId ||
        (req.headers['x-renverse-org-id'] as string | undefined);
      if (!orgId) {
        return reply.code(401).send({ error: 'unauthorized' });
      }
      if (isSuiteMode(mode)) {
        const addons = String(req.headers['x-renverse-addons'] || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (!requireAddonOr403({ sub: 'x', org_id: orgId, apps: [], addons } as any, reply)) {
          return;
        }
      }
      try {
        const po = await (fastify as any).prisma?.purchaseOrder?.findUnique?.({
          where: { id: req.params.id },
        });
        if (!po) {
          return reply.code(404).send({ error: 'NOT_FOUND' });
        }
        const scope = assertSameOrg(po.organizationId, orgId);
        // organizationId on PO is local id — also accept renverse org via org lookup
        if (!scope.ok) {
          const store = await resolveStore(fastify);
          const org = await store.findOrgByRenverseId(orgId);
          const scope2 = assertSameOrg(po.organizationId, org?.id || '');
          if (!scope2.ok) {
            return reply.code(403).send({ error: 'ORG_SCOPE_MISMATCH' });
          }
        }
        return reply.send({
          shipmentId: po.id,
          poNumber: po.poNumber,
          status: po.status,
          organizationId: po.organizationId,
        });
      } catch {
        return reply.code(404).send({ error: 'NOT_FOUND' });
      }
    },
  );

  fastify.post<{ Params: { id: string } }>(
    '/renverse/shipments/:id/pod',
    async (req, reply) => {
      const body = (req.body || {}) as Record<string, unknown>;
      const orgId = String(body.orgId || req.headers['x-renverse-org-id'] || '');
      if (isSuiteMode(mode) && orgId) {
        const addons = String(req.headers['x-renverse-addons'] || 'smartload')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (!requireAddonOr403({ sub: 'x', org_id: orgId, apps: [], addons } as any, reply)) {
          return;
        }
      }
      const writeOutbox = async (row: {
        eventId: string;
        type: string;
        orgId: string;
        payload: Record<string, unknown>;
      }) => {
        try {
          await (fastify as any).prisma?.$executeRawUnsafe?.(
            `INSERT INTO renverse_outbox (event_id, type, org_id, payload)
             VALUES ($1, $2, $3, $4::jsonb)
             ON CONFLICT (event_id) DO NOTHING`,
            row.eventId,
            row.type,
            row.orgId,
            JSON.stringify(row.payload),
          );
        } catch {
          /* table may not exist yet in unit env */
        }
      };
      const result = await emitPodConfirmed({
        shipmentId: String(req.params.id),
        orgId: orgId || 'org_demo00000001',
        podId: body.podId ? String(body.podId) : undefined,
        skuLines: body.skuLines as Array<{ sku: string; qty: number }> | undefined,
        valuationHint:
          body.valuationHint !== undefined
            ? Number(body.valuationHint)
            : undefined,
        writeOutbox,
      });
      return reply.send(result);
    },
  );

  if (mode !== 'suite' || !pkgs) {
    return;
  }

  const middie = (await import('@fastify/middie')).default;
  await fastify.register(middie);
  fastify.use((req: any, res: any, next: () => void) => {
    if (typeof res.status !== 'function') {
      res.status = (code: number) => {
        res.statusCode = code;
        return res;
      };
    }
    if (typeof res.json !== 'function') {
      res.json = (body: unknown) => {
        if (!res.getHeader?.('content-type')) res.setHeader('content-type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(body));
      };
    }
    next();
  });

  const port = process.env.PORT || '9461';
  const oidcConfig = {
    issuer: process.env.RENVERSE_OIDC_ISSUER || 'http://localhost:9100',
    clientId: process.env.RENVERSE_OIDC_CLIENT_ID || 'app_smartload_web',
    redirectUri:
      process.env.RENVERSE_OIDC_REDIRECT_URI ||
      `http://localhost:${port}/auth/callback`,
    appKey: 'smartload' as const,
    entitlement: 'addon' as const,
  };

  const expressRouter = pkgs.createSuiteOidcRouter({
    config: oidcConfig,
    resolveTenantCutover: async (req: any) => {
      const orgId =
        typeof req.query.orgId === 'string' ? req.query.orgId.trim() : '';
      const probeOrg = orgId || readCookie(req as any, 'smartload_org_id') || '';
      if (probeOrg && (fastify as any).prisma) {
        try {
          return false;
        } catch {
          return false;
        }
      }
      return false;
    },
    async onJit(claims: AccessTokenClaims, req?: any) {
      const store = await resolveStore(fastify);
      const linkUserId = req ? readRenverseLinkUserId(req) : null;
      if (linkUserId && (fastify as any).prisma) {
        try {
          const linked = await linkRenverseIdentityToUser(
            (fastify as any).prisma,
            linkUserId,
            claims,
          );
          if (linked.ok) {
            const membership = await ensureOrgAndMembership(store, claims as any, {
              linkUserId: linked.userId,
            });
            return {
              localUserId: membership.localUserId,
              localTenantId: membership.localTenantId,
              suiteRole: claims.roles?.[0],
            };
          }
          fastify.log.warn({ reason: linked.reason }, '[renverse] account link skipped');
        } catch (e) {
          fastify.log.warn({ err: e }, '[renverse] account link failed');
        }
      }
      const membership = await ensureOrgAndMembership(store, claims as any, {
        linkUserId,
      });
      return {
        localUserId: membership.localUserId,
        localTenantId: membership.localTenantId,
        suiteRole: claims.roles?.[0],
      };
    },
    async onFirstEnable(claims: AccessTokenClaims, jit: any, session: any) {
      const result = await pkgs!.runFirstEnable({
        appKey: 'smartload',
        claims,
        session,
        jit,
      });
      const store = await resolveStore(fastify);
      const membership = await ensureOrgAndMembership(store, claims as any);
      const prisma = (fastify as any).prisma;
      if (prisma && jit?.localUserId) {
        try {
          await prisma.$executeRawUnsafe(
            `INSERT INTO renverse_id_map_local
              (org_id, entity_type, source_app, source_id, target_app, target_id)
             VALUES ($1,$2,$3,$4,$5,$6)
             ON CONFLICT (org_id, entity_type, source_app, source_id, target_app)
             DO UPDATE SET target_id = EXCLUDED.target_id`,
            claims.org_id,
            'user',
            'identity',
            claims.sub,
            'smartload',
            jit.localUserId,
          );
        } catch (e) {
          fastify.log.warn({ err: e }, '[renverse] first-enable idmap skip');
        }
      }
      return result;
    },
    async onSession(_req: any, res: any, session: any, jit: any) {
      res.cookie('smartload_suite_sub', session.claims.sub, {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
      });
      res.cookie('smartload_local_user', jit.localUserId, {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
      });
      res.cookie('smartload_local_tenant', jit.localTenantId, {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
      });
      res.cookie('smartload_org_id', session.claims.org_id, {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
      });
      clearRenverseLinkCookie(res);
    },
  });

  const cookieParser = (await import('cookie-parser')).default;
  (fastify as any).use(cookieParser());
  (fastify as any).use(expressRouter);

  if (pkgs.createIssaToolRouter) {
    const toolSecret = process.env.ISSA_TOOL_TOKEN_SECRET || process.env.RENVERSE_ISSA_TOOL_HMAC_SECRET || 'dev-issa-tool-secret';
    const issaUrl = process.env.RENVERSE_ISSA_URL || 'http://localhost:9120';
    const handlers = createSmartloadIssaHandlers({
      canRead: (ctx) => authorizeSmartloadIssaTool(ctx),
      async getShipment(id) {
        try {
          const po = await (fastify as any).prisma.purchaseOrder.findUnique({
            where: { id },
          });
          if (!po) return null;
          let renverseOrgId: string | null = null;
          if (po.organizationId) {
            const org = await (fastify as any).prisma.organization.findUnique({
              where: { id: po.organizationId },
            });
            renverseOrgId = org?.renverseOrgId ?? null;
          }
          return {
            id: po.id,
            organizationId: renverseOrgId,
            status: po.status,
            poNumber: po.poNumber,
          };
        } catch {
          return null;
        }
      },
      async getPod(id) {
        try {
          const pod = await (fastify as any).prisma.proofOfDelivery.findUnique({
            where: { id },
            include: { session: { include: { purchaseOrder: true } } },
          });
          if (!pod) return null;
          const orgLocalId = pod.session?.purchaseOrder?.organizationId;
          let renverseOrgId: string | null = null;
          if (orgLocalId) {
            const org = await (fastify as any).prisma.organization.findUnique({
              where: { id: orgLocalId },
            });
            renverseOrgId = org?.renverseOrgId ?? null;
          }
          return {
            id: pod.id,
            organizationId: renverseOrgId,
            status: pod.status,
            shipmentId: pod.session?.poId,
            acknowledgedAt: pod.acknowledgedAt?.toISOString?.() ?? null,
          };
        } catch {
          return null;
        }
      },
    });
    const issaRouter = pkgs.createIssaToolRouter({
      appKey: 'smartload',
      secret: toolSecret,
      issuer: issaUrl,
      handlers,
      authorize: authorizeSmartloadIssaTool,
    });
    (fastify as any).use(issaRouter);
  }

  void registerIssaHubOnBoot().catch((e) =>
    console.warn('[renverse] ISSA Hub registration skipped:', (e as Error).message),
  );

  fastify.log.info(
    `[renverse] SmartLoad suite OIDC + tenancy mounted (tally=${tallyMode()}, entitlement=addon)`,
  );

  fastify.post('/renverse/billing/ack', async (request, reply) => {
    try {
      const token = String((request.body as { token?: string } | undefined)?.token || '').trim();
      if (!token) return reply.code(400).send({ error: 'token_required' });
      const billingUrl = (process.env.RENVERSE_BILLING_URL || 'http://localhost:9300').replace(/\/$/, '');
      const svcToken = process.env.BILLING_SERVICE_TOKEN || process.env.RENVERSE_SERVICE_TOKEN || 'dev-billing-token';
      const vr = await fetch(`${billingUrl}/v1/checkout/ack/verify`, {
        method: 'POST',
        headers: { authorization: `Bearer ${svcToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      const vdata = (await vr.json().catch(() => ({}))) as { valid?: boolean; payload?: { orgId?: string } };
      if (!vr.ok || !vdata.valid || !vdata.payload?.orgId) {
        return reply.code(401).send({ error: 'invalid_billing_ack' });
      }
      const er = await fetch(`${billingUrl}/v1/orgs/${encodeURIComponent(vdata.payload.orgId)}/entitlements`, {
        headers: { authorization: `Bearer ${svcToken}` },
      });
      const entitlements = await er.json().catch(() => null);
      return reply.send({ ok: true, ack: vdata.payload, entitlements });
    } catch (e) {
      return reply.code(502).send({ error: 'billing_ack_failed', message: (e as Error).message });
    }
  });

  if ((fastify as any).prisma) {
    startConsumeLoop((fastify as any).prisma);
    // Staging Serverless: drain Connect only while handling real traffic (no 5s poll).
    fastify.addHook('onRequest', async () => {
      consumeOnDemand((fastify as any).prisma);
    });
  }
};

/** Break encapsulation so Express ISSA/OIDC middleware sees `/issa/tools` on the root host. */
export const renverseRoutes = fp(renverseRoutesPlugin, { name: 'smartload-renverse' });
