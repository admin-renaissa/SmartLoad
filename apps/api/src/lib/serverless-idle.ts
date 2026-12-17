/**
 * Staging / cost-control idle mode for Railway Serverless.
 *
 * When enabled, background outbound traffic that prevents sleep is suppressed:
 * Connect consume polling, ISSA boot registration, Redis without REDIS_URL,
 * and long-lived Prisma sockets.
 *
 * Production must leave SMARTLOAD_SERVERLESS_IDLE unset and not run as
 * RAILWAY_ENVIRONMENT_NAME=staging.
 */
export function isServerlessIdlePreferred(): boolean {
  if (process.env.SMARTLOAD_SERVERLESS_IDLE === 'true') return true;
  if (process.env.SMARTLOAD_SERVERLESS_IDLE === 'false') return false;
  return String(process.env.RAILWAY_ENVIRONMENT_NAME || '').toLowerCase() === 'staging';
}

function isBenignIdleCrash(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  const name = err instanceof Error ? err.name : '';
  return (
    name.includes('Prisma') ||
    msg.includes("res.json is not a function") ||
    msg.includes('terminating connection due to administrator command') ||
    msg.includes("Can't reach database server") ||
    msg.includes('P1001') ||
    msg.includes('P1017') ||
    msg.includes('57P01') ||
    msg.includes('ECONNREFUSED') ||
    msg.includes('ECONNRESET')
  );
}

let guardsInstalled = false;

/**
 * Prevent Prisma/DB disconnects and Express/Fastify adapter mismatches from
 * killing the API process. A dead+restarting API constantly reconnects to
 * Postgres and resets Railway's Serverless idle timer.
 */
export function installServerlessIdleProcessGuards(): void {
  if (guardsInstalled || !isServerlessIdlePreferred()) return;
  guardsInstalled = true;

  process.on('uncaughtException', (err) => {
    if (isBenignIdleCrash(err)) {
      console.error('[serverless-idle] swallowed uncaughtException (keep process alive for sleep)', err);
      return;
    }
    console.error('[serverless-idle] fatal uncaughtException', err);
    process.exit(1);
  });

  process.on('unhandledRejection', (reason) => {
    if (isBenignIdleCrash(reason)) {
      console.error('[serverless-idle] swallowed unhandledRejection (keep process alive for sleep)', reason);
      return;
    }
    console.error('[serverless-idle] fatal unhandledRejection', reason);
    process.exit(1);
  });
}
