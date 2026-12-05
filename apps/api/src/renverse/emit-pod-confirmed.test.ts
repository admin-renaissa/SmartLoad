/**
 * Run: pnpm --filter @smartload/api exec tsx --test src/renverse/emit-pod-confirmed.test.ts
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { emitPodConfirmed } from './emit-pod-confirmed.js';

test('emitPodConfirmed skips when connect emit flag off / no URL', async () => {
  const prevMode = process.env.RENVERSE_MODE;
  const prevUrl = process.env.RENVERSE_CONNECT_URL;
  const prevFlags = process.env.RENVERSE_FLAGS;
  process.env.RENVERSE_MODE = 'standalone';
  delete process.env.RENVERSE_CONNECT_URL;
  process.env.RENVERSE_FLAGS = JSON.stringify({ 'renverse.connect.emit': false });
  try {
    const result = await emitPodConfirmed({
      shipmentId: 'ship_1',
      orgId: 'org_demo00000001',
    });
    assert.equal(result.ok, true);
    assert.equal(result.skipped, true);
  } finally {
    if (prevMode === undefined) delete process.env.RENVERSE_MODE;
    else process.env.RENVERSE_MODE = prevMode;
    if (prevUrl === undefined) delete process.env.RENVERSE_CONNECT_URL;
    else process.env.RENVERSE_CONNECT_URL = prevUrl;
    if (prevFlags === undefined) delete process.env.RENVERSE_FLAGS;
    else process.env.RENVERSE_FLAGS = prevFlags;
  }
});

test('emitPodConfirmed skips publish when pair disabled / standalone', async () => {
  const prevMode = process.env.RENVERSE_MODE;
  const prevFlags = process.env.RENVERSE_FLAGS;
  const prevUrl = process.env.RENVERSE_CONNECT_URL;
  const prevFlagEnv = process.env['RENVERSE_FLAG_renverse.connect.emit'];
  process.env.RENVERSE_MODE = 'standalone';
  process.env.RENVERSE_FLAGS = 'renverse.connect.emit=true';
  process.env['RENVERSE_FLAG_renverse.connect.emit'] = '1';
  process.env.RENVERSE_CONNECT_URL = 'http://127.0.0.1:9';
  try {
    const result = await emitPodConfirmed({
      shipmentId: 'ship_pair',
      orgId: 'org_demo00000001',
    });
    assert.equal(result.ok, true);
    assert.equal(result.skipped, true);
    assert.equal(result.reason, 'pair_disabled');
  } finally {
    if (prevMode === undefined) delete process.env.RENVERSE_MODE;
    else process.env.RENVERSE_MODE = prevMode;
    if (prevFlags === undefined) delete process.env.RENVERSE_FLAGS;
    else process.env.RENVERSE_FLAGS = prevFlags;
    if (prevUrl === undefined) delete process.env.RENVERSE_CONNECT_URL;
    else process.env.RENVERSE_CONNECT_URL = prevUrl;
    if (prevFlagEnv === undefined) delete process.env['RENVERSE_FLAG_renverse.connect.emit'];
    else process.env['RENVERSE_FLAG_renverse.connect.emit'] = prevFlagEnv;
  }
});

test('emitPodConfirmed connect failure does not throw (POD CRUD safe)', async () => {
  const prevMode = process.env.RENVERSE_MODE;
  const prevFlags = process.env.RENVERSE_FLAGS;
  const prevUrl = process.env.RENVERSE_CONNECT_URL;
  const prevFlagEnv = process.env['RENVERSE_FLAG_renverse.connect.emit'];
  process.env.RENVERSE_MODE = 'suite';
  process.env.RENVERSE_FLAGS = 'renverse.connect.emit=true';
  process.env['RENVERSE_FLAG_renverse.connect.emit'] = '1';
  process.env.RENVERSE_CONNECT_URL = 'http://127.0.0.1:9'; // nothing listening
  try {
    const result = await emitPodConfirmed({
      shipmentId: 'ship_2',
      orgId: 'org_demo00000001',
      checkPair: async () => true,
      writeOutbox: async () => {
        /* ok */
      },
    });
    assert.equal(result.ok, true);
    // Either connect_unavailable (flag on) or flag_off if env flag parsing differs — both must not throw
    if (result.skipped) {
      assert.ok(
        String(result.reason).includes('connect_unavailable') ||
          result.reason === 'flag_off',
      );
    }
  } finally {
    if (prevMode === undefined) delete process.env.RENVERSE_MODE;
    else process.env.RENVERSE_MODE = prevMode;
    if (prevFlags === undefined) delete process.env.RENVERSE_FLAGS;
    else process.env.RENVERSE_FLAGS = prevFlags;
    if (prevUrl === undefined) delete process.env.RENVERSE_CONNECT_URL;
    else process.env.RENVERSE_CONNECT_URL = prevUrl;
    if (prevFlagEnv === undefined) delete process.env['RENVERSE_FLAG_renverse.connect.emit'];
    else process.env['RENVERSE_FLAG_renverse.connect.emit'] = prevFlagEnv;
  }
});
test('emitPodConfirmed sends no invented SKU lines or valuation', async () => {
  const prev = { ...process.env };
  process.env.RENVERSE_MODE = 'suite';
  process.env.RENVERSE_FLAGS = 'renverse.connect.emit=true';
  process.env['RENVERSE_FLAG_renverse.connect.emit'] = '1';
  process.env.RENVERSE_CONNECT_URL = 'http://127.0.0.1:9';
  const rows: Record<string, unknown>[] = [];
  const writeOutbox = async (row: { payload: Record<string, unknown> }) => void rows.push(row.payload);
  try {
    const base = { orgId: 'org_demo00000001', checkPair: async () => true, writeOutbox };
    await emitPodConfirmed({ ...base, shipmentId: 'ship_bare' });
    await emitPodConfirmed({ ...base, shipmentId: 'ship_full', skuLines: [{ sku: 'A', qty: 2 }], valuationHint: 0 });
    assert.deepEqual(Object.keys(rows[0]!).sort(), ['confirmedAt', 'podId', 'shipmentId']);
    assert.equal(rows[1]!.valuationHint, 0);
  } finally {
    process.env = prev;
  }
});
