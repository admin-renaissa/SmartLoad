/**
 * Run: pnpm --filter @smartload/api exec tsx --test src/renverse/peer-read.test.ts
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  handlePeerListRequest,
  handlePeerReadRequest,
  listSmartloadPeerProjections,
  loadSmartloadPeerProjection,
  peerScopeEntity,
  verifyPeerToken,
} from './peer-read.js';

describe('peer-read', () => {
  it('parses read scopes', () => {
    assert.equal(peerScopeEntity('read:shipment'), 'shipment');
    assert.equal(peerScopeEntity('write:shipment'), '');
  });

  it('rejects a malformed token', async () => {
    await assert.rejects(
      () =>
        verifyPeerToken('not-a-jwt', {
          issuer: 'http://localhost:9100',
          audience: 'smartload',
        }),
    );
  });

  it('standalone 404', async () => {
    const res = await handlePeerReadRequest({
      mode: 'standalone',
      authorization: 'Bearer tok',
      entityType: 'shipment',
      id: 'ship_1',
    });
    assert.equal(res.status, 404);
    assert.equal(res.body.error, 'standalone');
  });

  it('unauth 401', async () => {
    const res = await handlePeerReadRequest({
      mode: 'suite',
      authorization: '',
      entityType: 'shipment',
      id: 'ship_1',
    });
    assert.equal(res.status, 401);
    assert.equal(res.body.error, 'unauthorized');
  });

  it('IDOR 404 when projection is out of org', async () => {
    const res = await handlePeerReadRequest({
      mode: 'suite',
      authorization: 'Bearer peer.jwt',
      entityType: 'shipment',
      id: 'ship_other',
      verify: async () => ({
        sub: 'u1',
        org_id: 'org_a',
        src_app: 'renbooks',
        aud: 'smartload',
        scope: 'read:shipment',
        typ: 'renverse_peer',
      }),
      loadProjection: async () => null,
    });
    assert.equal(res.status, 404);
    assert.equal(res.body.error, 'not_found');
  });

  const prisma = (opts: { member?: boolean; organizationId?: string } = {}) => {
    const po = { id: 'ship_1', poNumber: 'PO-1', status: 'DELIVERED', organizationId: opts.organizationId ?? 'org_local_a' };
    return {
      user: { findUnique: async () => ({ id: 'user_local', isActive: true }) },
      orgMembership: { findFirst: async () => (opts.member === false ? null : { id: 'm1' }) },
      purchaseOrder: { findUnique: async () => po, count: async () => 1, findMany: async () => [po] },
    };
  };
  const findOrgByRenverseId = async () => ({ id: 'org_local_a' });
  const load = (db: ReturnType<typeof prisma>) =>
    loadSmartloadPeerProjection({ entityType: 'shipment', id: 'ship_1', orgId: 'org_a', sub: 'u1', prisma: db, findOrgByRenverseId });
  const list = (db: ReturnType<typeof prisma>) =>
    handlePeerListRequest({
      mode: 'suite',
      authorization: 'Bearer peer.jwt',
      entityType: 'shipment',
      verify: async () => ({
        sub: 'u1',
        org_id: 'org_a',
        src_app: 'renbooks',
        aud: 'smartload',
        scope: 'read:shipment',
        typ: 'renverse_peer',
      }),
      listProjections: (opts) => listSmartloadPeerProjections({ ...opts, prisma: db, findOrgByRenverseId }),
    });

  it('loadSmartloadPeerProjection hides other-org shipments', async () => {
    assert.equal(await load(prisma({ organizationId: 'org_local_b' })), null);
  });

  it('lists and reads shipments for an organization member', async () => {
    const res = await list(prisma());
    assert.equal(res.status, 200);
    assert.equal((res.body.data as Array<{ id: string }>)[0]?.id, 'ship_1');
    assert.equal((await load(prisma()))?.shipmentId, 'ship_1');
  });

  it('shows nothing to a user outside the organization', async () => {
    assert.deepEqual((await list(prisma({ member: false }))).body.data, []);
    assert.equal(await load(prisma({ member: false })), null);
  });
});
