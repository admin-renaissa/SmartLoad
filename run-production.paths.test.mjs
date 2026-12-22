import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'run-production.mjs'), 'utf8');

describe('SmartLoad production gateway', () => {
  it('proxies ISSA tool callbacks to the API and leaves suite-open on the SPA', () => {
    assert.match(src, /urlPath\.startsWith\('\/issa'\)/);
    assert.doesNotMatch(src, /urlPath\.startsWith\('\/suite'\)/);
  });
});
