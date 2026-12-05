// GENERATED from RenVerse packages/ai-sdk/src/appChat.ts by scripts/sync-ai-sdk-gateway.mjs. Do not edit.
/**
 * ISSA inside a product app (contracts/issa/in-app.md): the app's server forwards its own chat
 * screen to the Hub with the signed-in user's RenIdentity token. The Hub keeps the loop, memory,
 * credits, approvals and audit; the app keeps its screen, persona, tools, data and permissions.
 *
 * Self-contained on purpose: product repos carry a vendored copy
 * (scripts/sync-ai-sdk-gateway.mjs). No imports.
 */

export type AppChatConfig = {
  /** Hub origin; empty means in-app ISSA is not configured. */
  hubUrl: string;
  appKey: string;
  personaId: string;
  /** RenVerse web origins for links out of the panel; default to RENVERSE_LAUNCHER_URL / RENVERSE_ACCOUNTS_URL. */
  launcherUrl?: string;
  accountsUrl?: string;
  fetchImpl?: typeof fetch;
};

const webOrigin = (value: string | undefined) => (/^https?:\/\//i.test(value || '') ? (value as string).replace(/\/+$/, '') : undefined);

export type AppChatInput = {
  method: string;
  /** Path under the mount point, e.g. `/chat`. */
  path: string;
  /** Raw query string, used by `GET /project`. */
  query?: string;
  body?: unknown;
  /** The user's RenIdentity access token; null when they have no suite sign-in. */
  token: string | null;
  /** The signed-in local user's linked RenIdentity subject, when the app knows it. */
  expectedSub?: string | null | undefined;
  accept?: string | undefined;
  signal?: AbortSignal | undefined;
};

/**
 * The Hub origin when in-app ISSA is switched on for this app (`RENVERSE_ISSA_IN_APP=true`),
 * else empty, so the app keeps showing its own assistant.
 */
export function appChatHubUrl(env: Record<string, string | undefined> = process.env): string {
  if (env.RENVERSE_ISSA_IN_APP !== 'true') return '';
  return (env.RENVERSE_ISSA_HUB_URL || env.RENVERSE_ISSA_URL || '').trim();
}

type Claims = { sub: string; orgId: string; exp?: number | undefined };

/** Reads claims only to fill in the org and to spot an unusable token; the Hub verifies it. */
export function identityClaims(token: string | null | undefined, now = Date.now()): Claims | null {
  const part = String(token || '').split('.');
  if (part.length !== 3) return null;
  try {
    const p = JSON.parse(Buffer.from(part[1], 'base64url').toString('utf8')) as { sub?: unknown; org_id?: unknown; exp?: unknown };
    if (typeof p.sub !== 'string' || typeof p.org_id !== 'string' || !p.org_id.startsWith('org_')) return null;
    if (typeof p.exp === 'number' && p.exp * 1000 <= now) return null;
    return { sub: p.sub, orgId: p.org_id, exp: typeof p.exp === 'number' ? p.exp : undefined };
  } catch {
    return null;
  }
}

type ReqLike = { headers: Record<string, string | string[] | undefined>; renverseSession?: { accessToken?: unknown } };

const header = (req: ReqLike, name: string) => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};

/**
 * The RenIdentity token on a request: the suite session, the `rv_app_session` cookie, or a bearer
 * that is itself a RenIdentity token. An app's own local JWT is never forwarded.
 */
export function identityTokenFrom(req: ReqLike): string | null {
  const candidates: unknown[] = [req.renverseSession?.accessToken];
  const cookie = /(?:^|;\s*)rv_app_session=([^;]+)/.exec(header(req, 'cookie') || '')?.[1];
  if (cookie) {
    try {
      candidates.push((JSON.parse(Buffer.from(decodeURIComponent(cookie), 'base64url').toString('utf8')) as { accessToken?: unknown }).accessToken);
    } catch {
      /* not a suite session cookie */
    }
  }
  const auth = header(req, 'authorization') || '';
  if (auth.startsWith('Bearer ')) candidates.push(auth.slice(7));
  for (const c of candidates) if (typeof c === 'string' && identityClaims(c)) return c;
  return null;
}

const ID = /^[A-Za-z0-9_.:-]{1,120}$/;
const CONVERSATION = /^[A-Za-z0-9_-]{4,80}$/;
const str = (v: unknown, max: number) => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/**
 * The turn the Hub receives. Org, persona and app scope come from the server, never the browser;
 * only user/assistant text is forwarded; a write runs only with the Hub's own approval token.
 */
export function chatTurn(cfg: AppChatConfig, claims: Claims, body: unknown): Record<string, unknown> | null {
  const b = obj(body);
  const messages = (Array.isArray(b.messages) ? b.messages : [])
    .map(obj)
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && str(m.content, 20_000))
    .map((m) => ({ role: m.role as string, content: m.content as string }))
    .slice(-30);
  if (!messages.length || messages[messages.length - 1].role !== 'user') return null;
  const page = obj(b.page);
  const route = str(page.route, 200);
  const confirmed = (Array.isArray(b.confirmedActions) ? b.confirmedActions : [])
    .map(obj)
    .filter((a) => str(a.toolId, 120)?.startsWith(`${cfg.appKey}.`) && str(a.token, 200))
    .slice(0, 4)
    .map((a) => ({ toolId: a.toolId, arguments: obj(a.arguments), token: a.token }));
  const conversationId = str(b.conversationId, 80);
  return {
    orgId: claims.orgId,
    personaId: cfg.personaId,
    appScope: [cfg.appKey],
    appContext: {
      appKey: cfg.appKey,
      ...(route?.startsWith('/') && !route.startsWith('//') ? { route } : {}),
      ...(str(page.entityType, 60) && ID.test(page.entityType as string) ? { entityType: page.entityType } : {}),
      ...(str(page.entityId, 120) && ID.test(page.entityId as string) ? { entityId: page.entityId } : {}),
      ...(/^sproj_[a-z0-9]{1,64}$/.test(str(page.suiteProjectId, 80) || '') ? { suiteProjectId: page.suiteProjectId } : {}),
    },
    messages,
    ...(conversationId && CONVERSATION.test(conversationId) ? { conversationId } : {}),
    ...(confirmed.length ? { confirmedActions: confirmed } : {}),
    saveHistory: true,
  };
}

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** One request from the app's ISSA screen. */
export async function appChat(cfg: AppChatConfig, input: AppChatInput): Promise<Response> {
  const claims = identityClaims(input.token);
  const mismatch = Boolean(claims && input.expectedSub && input.expectedSub !== claims.sub);
  const reason = !cfg.hubUrl ? 'not_configured' : !claims ? 'no_suite_session' : mismatch ? 'session_mismatch' : null;
  const method = input.method.toUpperCase();
  const path = input.path.replace(/\/+$/, '') || '/';
  if (method === 'GET' && path === '/status') {
    const launcherUrl = webOrigin(cfg.launcherUrl || process.env.RENVERSE_LAUNCHER_URL);
    const accountsUrl = webOrigin(cfg.accountsUrl || process.env.RENVERSE_ACCOUNTS_URL);
    return reply(200, {
      available: !reason, ...(reason ? { reason } : {}), appKey: cfg.appKey, personaId: cfg.personaId,
      ...(launcherUrl ? { launcherUrl } : {}),
      ...(accountsUrl ? { accountsUrl } : {}),
      ...(claims && !reason ? { orgId: claims.orgId } : {}),
    });
  }
  if (reason || !claims) {
    return reply(reason === 'not_configured' ? 503 : reason === 'session_mismatch' ? 403 : 401, { code: reason, message: 'Sign in with RenVerse to use ISSA here.' });
  }

  const call = (hubPath: string, init: { method?: string; body?: unknown; accept?: string } = {}) =>
    (cfg.fetchImpl || fetch)(`${cfg.hubUrl.replace(/\/+$/, '')}/v1${hubPath}`, {
      method: init.method || 'GET',
      headers: {
        authorization: `Bearer ${input.token}`,
        accept: init.accept || 'application/json',
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: input.signal ?? null,
    });

  const b = obj(input.body);
  const [, head, id, tail] = path.split('/');
  try {
    if (head === 'chat' && !id && method === 'POST') {
      const turn = chatTurn(cfg, claims, input.body);
      if (!turn) return reply(400, { code: 'validation_error', message: 'Send a message.' });
      return await call('/chat', { method: 'POST', body: turn, accept: input.accept?.includes('text/event-stream') ? 'text/event-stream' : 'application/json' });
    }
    if (head === 'chat' && id && tail === 'cancel' && method === 'POST' && ID.test(id)) return await call(`/chat/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
    if (head === 'conversations') {
      if (!id && method === 'GET') return await call(`/me/conversations?appKey=${encodeURIComponent(cfg.appKey)}`);
      if (id && CONVERSATION.test(id)) {
        if (tail === 'messages' && method === 'GET') return await call(`/me/conversations/${id}/messages`);
        if (!tail && method === 'DELETE') return await call(`/me/conversations/${id}`, { method: 'DELETE' });
      }
    }
    if (head === 'memory' && !tail) {
      if (!id && method === 'GET') return await call('/me/memory');
      if (!id && method === 'POST' && str(b.text, 500)) return await call('/me/memory', { method: 'POST', body: { text: b.text } });
      if (id && /^\d{1,18}$/.test(id) && method === 'DELETE') return await call(`/me/memory/${id}`, { method: 'DELETE' });
    }
    if (head === 'project' && !id && method === 'GET') {
      const asked = new URLSearchParams(input.query || '');
      const entityId = asked.get('entityId') || '';
      const entityType = asked.get('entityType') || '';
      if (!ID.test(entityId)) return reply(200, { project: null, items: [] });
      // The app key comes from the server, never the browser.
      const q = new URLSearchParams({ appKey: cfg.appKey, entityId, ...(/^[a-z_]{1,60}$/.test(entityType) ? { entityType } : {}) });
      return await call(`/projects/for-record?${q.toString()}`);
    }
    if (head === 'credits' && !id && method === 'GET') {
      // The org comes from the token, never the browser. Only what the warning banner shows is passed on.
      const res = await call(`/credits/${encodeURIComponent(claims.orgId)}`);
      if (!res.ok) return res;
      const data = obj(await res.json());
      const burn = obj(data.burn);
      const start = new Date(String(burn.periodStart));
      const resetsAt = Number.isNaN(start.getTime()) ? null : new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1)).toISOString();
      return reply(200, { pct: Number(burn.pct) || 0, balance: Number(data.balance) || 0, ...(resetsAt ? { resetsAt } : {}) });
    }
    if (head === 'feedback' && !id && method === 'POST' && str(b.traceId, 64) && (b.rating === 1 || b.rating === -1)) {
      return await call('/me/feedback', { method: 'POST', body: { traceId: b.traceId, rating: b.rating, ...(str(b.comment, 1000) ? { comment: b.comment } : {}) } });
    }
  } catch {
    return reply(502, { code: 'hub_unreachable', message: 'ISSA is not reachable right now.' });
  }
  return reply(404, { code: 'not_found' });
}

type NodeReq = ReqLike & { method?: string; url?: string; body?: unknown; on(event: string, fn: () => void): unknown; [Symbol.asyncIterator]?(): AsyncIterator<Uint8Array> };

const MAX_BODY = 1024 * 1024;

/** The parsed body, or the raw one when the handler is mounted ahead of the app's body parser. */
async function bodyOf(req: NodeReq): Promise<unknown> {
  if (req.body !== undefined) return req.body;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of req as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new RangeError('body too large');
    chunks.push(chunk);
  }
  if (!size) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return undefined;
  }
}
type NodeRes = {
  statusCode: number;
  headersSent: boolean;
  writableEnded: boolean;
  setHeader(name: string, value: string): unknown;
  write(chunk: Uint8Array): unknown;
  end(chunk?: string): unknown;
  on(event: string, fn: () => void): unknown;
};

export type AppChatHandlerOptions<R> = AppChatConfig & {
  /** The app's own sign-in check: the local user's linked RenIdentity subject, or null. */
  localSub?: (req: R) => string | null | undefined | Promise<string | null | undefined>;
};

/**
 * Express / Nest middleware. Mount it behind the app's own authentication:
 * `app.use('/renverse/issa-chat', requireAuth, createAppChatHandler(...))`.
 * State-changing calls need the `x-issa-chat` header, which a cross-site form cannot send.
 */
export function createAppChatHandler<R = unknown>(options: AppChatHandlerOptions<R>) {
  return async (req: NodeReq, res: NodeRes): Promise<void> => {
    const send = (status: number, body: unknown) => {
      res.statusCode = status;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(body));
    };
    const method = req.method || 'GET';
    if (method !== 'GET' && header(req, 'x-issa-chat') !== '1') {
      send(403, { code: 'csrf', message: 'missing x-issa-chat header' });
      return;
    }
    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abort.abort();
    });
    try {
      const out = await appChat(options, {
        method,
        path: (req.url || '/').split('?')[0],
        query: (req.url || '').split('?')[1] || '',
        body: method === 'GET' ? undefined : await bodyOf(req),
        token: identityTokenFrom(req),
        expectedSub: await options.localSub?.(req as unknown as R),
        accept: header(req, 'accept'),
        signal: abort.signal,
      });
      res.statusCode = out.status;
      res.setHeader('content-type', out.headers.get('content-type') || 'application/json');
      res.setHeader('cache-control', 'no-store');
      res.setHeader('x-accel-buffering', 'no');
      const retry = out.headers.get('retry-after');
      if (retry) res.setHeader('retry-after', retry);
      if (out.body) {
        const reader = out.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          res.write(value);
        }
      }
      res.end();
    } catch {
      if (!res.headersSent) send(502, { code: 'hub_unreachable', message: 'ISSA is not reachable right now.' });
      else res.end();
    }
  };
}
