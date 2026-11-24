const LOCAL_ACCOUNTS = 'http://localhost:9101';
const PRODUCTION_ACCOUNTS = 'https://renverse.renaissa.ai';
const STAGING_ACCOUNTS = 'https://renverse-staging.up.railway.app';

export function isLoopbackOrigin(raw: string): boolean {
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return /localhost|127\.0\.0\.1/.test(raw);
  }
}

export function isHostedSuite(opts?: {
  issuer?: string;
  nodeEnv?: string;
}): boolean {
  const issuer =
    opts?.issuer ??
    process.env.RENVERSE_OIDC_ISSUER ??
    process.env.IDENTITY_ISSUER ??
    '';
  const nodeEnv = opts?.nodeEnv ?? process.env.NODE_ENV ?? '';
  return nodeEnv === 'production' || /railway\.app|renaissa\.ai/i.test(issuer);
}

export function hostedAccountsOrigin(opts?: { issuer?: string }): string {
  const issuer =
    opts?.issuer ??
    process.env.RENVERSE_OIDC_ISSUER ??
    process.env.IDENTITY_ISSUER ??
    '';
  if (
    /staging/i.test(issuer) ||
    (/railway\.app/i.test(issuer) && !/renaissa\.ai/i.test(issuer))
  ) {
    return STAGING_ACCOUNTS;
  }
  return PRODUCTION_ACCOUNTS;
}

export function resolveAccountsOrigin(opts?: {
  accountsOrigin?: string;
  issuer?: string;
  nodeEnv?: string;
  env?: NodeJS.ProcessEnv;
}): string {
  const env = opts?.env ?? process.env;
  const hosted = isHostedSuite({
    issuer: opts?.issuer,
    nodeEnv: opts?.nodeEnv,
  });
  const candidates = [
    opts?.accountsOrigin,
    env.ACCOUNTS_ORIGIN,
    env.RENVERSE_ACCOUNTS_URL,
  ];
  for (const raw of candidates) {
    const value = (raw || '').trim().replace(/\/$/, '');
    if (!value) continue;
    if (hosted && isLoopbackOrigin(value)) continue;
    return value;
  }
  return hosted ? hostedAccountsOrigin({ issuer: opts?.issuer }) : LOCAL_ACCOUNTS;
}
