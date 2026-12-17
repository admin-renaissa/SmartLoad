import { describe, it, expect, beforeEach, afterEach } from 'vitest';

describe('isServerlessIdlePreferred', () => {
  const keys = ['SMARTLOAD_SERVERLESS_IDLE', 'RAILWAY_ENVIRONMENT_NAME'] as const;
  const previous: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of keys) {
      previous[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });

  async function load() {
    return import('../serverless-idle.js');
  }

  it('is true when SMARTLOAD_SERVERLESS_IDLE=true', async () => {
    process.env.SMARTLOAD_SERVERLESS_IDLE = 'true';
    process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
    const { isServerlessIdlePreferred } = await load();
    expect(isServerlessIdlePreferred()).toBe(true);
  });

  it('is false when SMARTLOAD_SERVERLESS_IDLE=false even on staging name', async () => {
    process.env.SMARTLOAD_SERVERLESS_IDLE = 'false';
    process.env.RAILWAY_ENVIRONMENT_NAME = 'staging';
    const { isServerlessIdlePreferred } = await load();
    expect(isServerlessIdlePreferred()).toBe(false);
  });

  it('is true for RAILWAY_ENVIRONMENT_NAME=staging by default', async () => {
    process.env.RAILWAY_ENVIRONMENT_NAME = 'staging';
    const { isServerlessIdlePreferred } = await load();
    expect(isServerlessIdlePreferred()).toBe(true);
  });

  it('is false for production without explicit idle flag', async () => {
    process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
    const { isServerlessIdlePreferred } = await load();
    expect(isServerlessIdlePreferred()).toBe(false);
  });

  it('installServerlessIdleProcessGuards is a no-op outside idle mode', async () => {
    process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
    const { installServerlessIdleProcessGuards } = await load();
    expect(() => installServerlessIdleProcessGuards()).not.toThrow();
  });
});
