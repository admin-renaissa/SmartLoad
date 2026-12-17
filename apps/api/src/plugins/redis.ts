import fp from 'fastify-plugin';
import Redis from 'ioredis';
import type { FastifyPluginAsync } from 'fastify';

declare module 'fastify' {
  interface FastifyInstance {
    redis: Redis;
  }
}

type MemoryRedis = Redis & { __memory?: Map<string, string> };

/** In-process stub when REDIS_URL is unset — avoids reconnect spam that burns CPU/logs. */
function createMemoryRedis(): MemoryRedis {
  const store = new Map<string, string>();
  const stub = {
    __memory: store,
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: string) => {
      store.set(key, value);
      return 'OK' as const;
    },
    setex: async (key: string, _ttl: number, value: string) => {
      store.set(key, value);
      return 'OK' as const;
    },
    del: async (...keys: string[]) => {
      let n = 0;
      for (const key of keys) {
        if (store.delete(key)) n += 1;
      }
      return n;
    },
    incr: async (key: string) => {
      const next = Number(store.get(key) || '0') + 1;
      store.set(key, String(next));
      return next;
    },
    expire: async () => 1,
    ping: async () => 'PONG',
    quit: async () => 'OK' as const,
    disconnect: () => undefined,
    on: () => stub,
    status: 'ready',
  };
  return stub as unknown as MemoryRedis;
}

const redisPluginImpl: FastifyPluginAsync = async (fastify) => {
  if (!process.env.REDIS_URL) {
    fastify.log.warn('REDIS_URL unset; using in-memory redis stub (no network)');
    fastify.decorate('redis', createMemoryRedis());
    return;
  }

  const redis = new Redis(process.env.REDIS_URL, {
    maxRetriesPerRequest: 3,
    retryStrategy: (times: number) => {
      if (times > 3) return null;
      return Math.min(times * 100, 3000);
    },
  });

  redis.on('error', (err) => {
    fastify.log.error({ err }, 'Redis error');
  });

  redis.on('connect', () => {
    fastify.log.info('Redis connected');
  });

  fastify.decorate('redis', redis);

  fastify.addHook('onClose', async (server) => {
    await server.redis.quit();
  });
};

export const redisPlugin = fp(redisPluginImpl, {
  name: 'redis',
});
