import fp from 'fastify-plugin';
import type { FastifyPluginAsync } from 'fastify';
import { Queue } from 'bullmq';
import { QUEUES } from '@smartload/shared';

declare module 'fastify' {
  interface FastifyInstance {
    queues: {
      inventoryDeduction: Queue;
      tallySync: Queue;
      podCreation: Queue;
      notifications: Queue;
    };
  }
}

const connection = () => ({
  host: new URL(process.env.REDIS_URL || 'redis://localhost:6386').hostname,
  port: parseInt(new URL(process.env.REDIS_URL || 'redis://localhost:6386').port || '6386', 10),
});

const queueDefaults = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 5000 },
  removeOnComplete: 100,
  removeOnFail: 200,
};

type NoopJob = { id: string };
type NoopQueue = {
  add: (..._args: unknown[]) => Promise<NoopJob>;
  close: () => Promise<void>;
};

function createNoopQueue(name: string): NoopQueue {
  return {
    add: async () => ({ id: `noop-${name}` }),
    close: async () => undefined,
  };
}

const bullmqPluginImpl: FastifyPluginAsync = async (fastify) => {
  if (!process.env.REDIS_URL) {
    fastify.log.warn('REDIS_URL unset; BullMQ queues are no-op (jobs not persisted)');
    fastify.decorate('queues', {
      inventoryDeduction: createNoopQueue(QUEUES.INVENTORY_DEDUCTION) as unknown as Queue,
      tallySync: createNoopQueue(QUEUES.TALLY_SYNC) as unknown as Queue,
      podCreation: createNoopQueue(QUEUES.POD_CREATION) as unknown as Queue,
      notifications: createNoopQueue(QUEUES.NOTIFICATIONS) as unknown as Queue,
    });
    return;
  }

  const conn = connection();
  const inventoryDeduction = new Queue(QUEUES.INVENTORY_DEDUCTION, {
    connection: conn,
    defaultJobOptions: queueDefaults,
  });
  const tallySync = new Queue(QUEUES.TALLY_SYNC, {
    connection: conn,
    defaultJobOptions: queueDefaults,
  });
  const podCreation = new Queue(QUEUES.POD_CREATION, {
    connection: conn,
    defaultJobOptions: {
      ...queueDefaults,
      backoff: { type: 'exponential', delay: 3000 },
    },
  });
  const notifications = new Queue(QUEUES.NOTIFICATIONS, {
    connection: conn,
    defaultJobOptions: queueDefaults,
  });

  fastify.decorate('queues', {
    inventoryDeduction,
    tallySync,
    podCreation,
    notifications,
  });

  fastify.addHook('onClose', async () => {
    await Promise.all([
      inventoryDeduction.close(),
      tallySync.close(),
      podCreation.close(),
      notifications.close(),
    ]);
  });
};

export const bullmqPlugin = fp(bullmqPluginImpl, { name: 'bullmq' });
