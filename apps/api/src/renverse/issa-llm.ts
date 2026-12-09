/**
 * SmartLoad model path. Suite calls go to the ISSA hub. A missing hub fails.
 * Hub 402, 423, and 5xx are returned to the caller. This file does not construct a vendor client.
 */
export type IssaModelPath = 'issa' | 'standalone';

export function issaModelPath(env: NodeJS.ProcessEnv = process.env): IssaModelPath {
  const hub = (env.RENVERSE_ISSA_URL || '').trim();
  const key = (env.RENVERSE_ISSA_API_KEY || env.ISSA_APP_TOKEN_SMARTLOAD || '').trim();
  const suite = env.RENVERSE_ENV === 'staging' || env.RENVERSE_ENV === 'production' || Boolean(hub || key);
  if (!suite) return 'standalone';
  if (!hub || !key) throw new Error('ISSA hub is required while SmartLoad is on the suite path');
  return 'issa';
}
