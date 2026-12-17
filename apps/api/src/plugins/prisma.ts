import fp from 'fastify-plugin';
import type { FastifyPluginAsync } from 'fastify';
import { PrismaClient } from '@smartload/prisma-client';
import { isServerlessIdlePreferred } from '../lib/serverless-idle.js';

declare module 'fastify' {
  interface FastifyInstance {
    prisma: PrismaClient;
  }
}

/** Drop idle sockets so keepalives stop; long enough to serve a request burst. */
const IDLE_DISCONNECT_MS = 45_000;

function databaseUrlForIdle(url: string | undefined): string | undefined {
  if (!url || !isServerlessIdlePreferred()) return url;
  try {
    const u = new URL(url);
    if (!u.searchParams.has('connection_limit')) u.searchParams.set('connection_limit', '1');
    if (!u.searchParams.has('pool_timeout')) u.searchParams.set('pool_timeout', '10');
    if (!u.searchParams.has('connect_timeout')) u.searchParams.set('connect_timeout', '15');
    if (!u.searchParams.has('max_idle_connection_lifetime')) {
      u.searchParams.set('max_idle_connection_lifetime', '20');
    }
    return u.toString();
  } catch {
    return url;
  }
}

const prismaPluginImpl: FastifyPluginAsync = async (fastify) => {
  const datasourceUrl = databaseUrlForIdle(process.env.DATABASE_URL);
  const prisma = new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['query', 'info', 'warn', 'error'] : ['error'],
    ...(datasourceUrl ? { datasources: { db: { url: datasourceUrl } } } : {}),
  });

  if (isServerlessIdlePreferred()) {
    fastify.log.warn('Serverless idle mode: Prisma connect is lazy; idle sockets are disconnected');
  } else {
    await prisma.$connect();
  }

  fastify.decorate('prisma', prisma);

  if (isServerlessIdlePreferred()) {
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleDisconnect = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        prisma.$disconnect().catch((err) => {
          fastify.log.warn({ err }, 'Prisma idle disconnect ignored');
        });
      }, IDLE_DISCONNECT_MS);
      idleTimer.unref?.();
    };

    fastify.addHook('onRequest', async () => {
      scheduleDisconnect();
    });
    scheduleDisconnect();
  }

  fastify.addHook('onClose', async (server) => {
    await server.prisma.$disconnect().catch(() => undefined);
  });
};

export const prismaPlugin = fp(prismaPluginImpl, {
  name: 'prisma',
});
