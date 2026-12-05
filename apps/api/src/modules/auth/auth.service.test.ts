import assert from 'node:assert/strict';
import test from 'node:test';
import bcrypt from 'bcrypt';
import { UserRole } from '@prisma/client';
import { AuthService } from './auth.service.js';

async function service() {
  const user = {
    id: 'u1', email: 'a@b.test', name: 'A', role: UserRole.DRIVER, phone: null, isActive: true,
    passwordHash: await bcrypt.hash('right-password', 4), twoFactorEnabled: false, totpSecret: null,
  };
  const prisma = {
    user: { findUnique: async () => user, update: async () => user },
    orgMembership: { findFirst: async () => null },
    organization: { findUnique: async () => null },
  };
  const redis = { setex: async () => 'OK' };
  const fastify = { jwt: { sign: () => 'access-token' }, log: { warn() {} } };
  return new AuthService(prisma as never, redis as never, fastify as never);
}

test('login returns both tokens', async () => {
  const out = (await (await service()).login('a@b.test', 'right-password')) as { accessToken?: string; refreshToken?: string };
  assert.equal(out.accessToken, 'access-token');
  assert.ok(out.refreshToken);
});

test('login refuses a wrong password', async () => {
  const s = await service();
  await assert.rejects(() => s.login('a@b.test', 'wrong-password'), (e: unknown) => (e as { statusCode?: number }).statusCode === 401);
});
