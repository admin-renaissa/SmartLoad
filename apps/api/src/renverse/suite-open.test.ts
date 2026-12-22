import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveSmartloadSuiteOpen, type SuiteOpenDeps } from './suite-open.js';

function deps(over: Partial<SuiteOpenDeps> = {}): SuiteOpenDeps {
  return {
    findOrder: async (id, organizationId) =>
      id === 'po_1' && organizationId === 'org_local' ? { id: 'po_1' } : null,
    resolveIdMap: async () => null,
    orgRenverseId: async (id) => (id === 'org_local' ? 'org_a' : null),
    ...over,
  };
}

const suite = { RENVERSE_MODE: 'suite' };
const user = { userId: 'u1', organizationId: 'org_local' };

test('redirects a tenant shipment to the order page', async () => {
  const out = await resolveSmartloadSuiteOpen({ type: 'shipment', sid: 'po_1', src: 'smartload' }, user, deps(), suite);
  assert.deepEqual(out, { status: 200, redirect: '/app/orders/po_1' });
});

test('401 without a session user', async () => {
  const out = await resolveSmartloadSuiteOpen({ type: 'shipment', sid: 'po_1' }, null, deps(), suite);
  assert.equal(out.status, 401);
});

test("404 for another org's shipment", async () => {
  const out = await resolveSmartloadSuiteOpen({ type: 'shipment', sid: 'po_other' }, user, deps(), suite);
  assert.equal(out.status, 404);
});

test('resolves a foreign sid through IdMap', async () => {
  const out = await resolveSmartloadSuiteOpen(
    { type: 'shipment', sid: 'ext_9', src: 'renovax' },
    user,
    deps({ resolveIdMap: async (q) => (q.sourceId === 'ext_9' ? 'po_1' : null) }),
    suite,
  );
  assert.deepEqual(out, { status: 200, redirect: '/app/orders/po_1' });
});

test('404 when a foreign sid is unmapped', async () => {
  const out = await resolveSmartloadSuiteOpen({ type: 'shipment', sid: 'ext_9', src: 'renovax' }, user, deps(), suite);
  assert.equal(out.status, 404);
  if (out.status === 404) assert.equal(out.error, 'unmapped');
});
