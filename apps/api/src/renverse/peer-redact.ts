/** Drop pair excludeFields from a peer body. Identifiers stay so the caller can still apply the row. */
function peerIdentifier(key: string): boolean {
  return key === 'id' || key === 'idempotencyKey' || /(?:Id|_id)$/.test(key);
}

export function excludeFieldsFromToken(token: string): string[] {
  const part = token.split('.')[1];
  if (!part) return [];
  try {
    const pad = '='.repeat((4 - (part.length % 4)) % 4);
    const payload = JSON.parse(
      Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64').toString('utf8'),
    ) as { exclude_fields?: unknown };
    const raw = payload.exclude_fields;
    return Array.isArray(raw) ? raw.filter((field): field is string => typeof field === 'string') : [];
  } catch {
    return [];
  }
}

export function redactPeerBody(body: Record<string, unknown>, raw: unknown): Record<string, unknown> {
  const exclude = Array.isArray(raw)
    ? raw.filter((field): field is string => typeof field === 'string' && field.length > 0 && !peerIdentifier(field))
    : [];
  if (!exclude.length) return body;
  const drop = new Set(exclude);
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(body)) {
    if (drop.has(key)) continue;
    if ((key === 'data' || key === 'items') && Array.isArray(child)) {
      out[key] = child.map((item) =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? redactPeerBody(item as Record<string, unknown>, exclude)
          : item,
      );
    } else {
      out[key] = child;
    }
  }
  return out;
}
