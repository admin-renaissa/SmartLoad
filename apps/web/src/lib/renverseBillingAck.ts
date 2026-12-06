export async function consumeRenverseBillingAck(ackEndpoint = '/renverse/billing/ack'): Promise<void> {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  const token = url.searchParams.get('billing_ack');
  const status = url.searchParams.get('billing_status');
  if (!token && !status) return;

  url.searchParams.delete('billing_ack');
  url.searchParams.delete('billing_status');
  window.history.replaceState({}, '', url.pathname + url.search + url.hash);

  if (!token) return;
  try {
    const res = await fetch(ackEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ token }),
    });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      window.dispatchEvent(new CustomEvent('renverse:billing-updated', { detail: data }));
    }
  } catch {
    // Non-fatal
  }
}
