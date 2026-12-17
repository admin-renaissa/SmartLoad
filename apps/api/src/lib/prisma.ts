import { PrismaClient } from '@prisma/client';

/** One Prisma client for the worker process. Each client loads its own query engine. */
export const prisma = new PrismaClient({
  log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
});
