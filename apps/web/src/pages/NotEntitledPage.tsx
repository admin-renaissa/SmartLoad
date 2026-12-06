export function NotEntitledPage({ accountsUrl = 'http://localhost:9101', orgId }: { accountsUrl?: string; orgId?: string }) {
  const base = accountsUrl.replace(/\/$/, '');
  const href = orgId
    ? `${base}/orgs/${encodeURIComponent(orgId)}/billing?sourceApp=smartload&intent=addons&addon=smartload&returnTo=${encodeURIComponent(window.location.href)}`
    : `${base}/home`;
  return (
    <div style={{ minHeight: '60vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '2rem' }}>
      <div style={{ maxWidth: 480, textAlign: 'center' }}>
        <h1 style={{ fontSize: '1.5rem', fontWeight: 600, marginBottom: '0.75rem' }}>SmartLoad Add-on Required</h1>
        <p style={{ opacity: 0.75, marginBottom: '1.25rem' }}>
          Your organization does not currently have the SmartLoad add-on enabled. Enable it in RenVerse Billing to unlock fleet &amp; load management.
        </p>
        <a
          href={href}
          style={{ display: 'inline-block', padding: '0.6rem 1.2rem', borderRadius: 8, background: '#111827', color: '#fff', textDecoration: 'none' }}
        >
          Unlock in RenVerse Billing
        </a>
      </div>
    </div>
  );
}
