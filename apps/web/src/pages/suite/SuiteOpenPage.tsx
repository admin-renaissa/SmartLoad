import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuthStore } from '../../store/authStore.ts';

/** Inbound suite deep-link: /suite/open?type=&sid= */
export default function SuiteOpenPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const accessToken = useAuthStore((s) => s.accessToken);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const type = (params.get('type') || '').trim();
    const sid = (params.get('sid') || '').trim();
    if (!type || !sid) {
      setError('Missing type or sid');
      return;
    }
    const returnPath = `/suite/open?${params.toString()}`;
    if (!isAuthenticated || !accessToken) {
      navigate(`/login?returnPath=${encodeURIComponent(returnPath)}`, { replace: true });
      return;
    }
    const q = new URLSearchParams({ type, sid });
    const src = (params.get('src') || '').trim();
    const orgId = (params.get('orgId') || '').trim();
    if (src) q.set('src', src);
    if (orgId) q.set('orgId', orgId);
    void fetch(`/renverse/suite/open?${q.toString()}`, {
      credentials: 'include',
      headers: { Authorization: `Bearer ${accessToken}` },
    })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { redirect?: string; error?: string };
        if (res.status === 401) {
          navigate(`/login?returnPath=${encodeURIComponent(returnPath)}`, { replace: true });
          return;
        }
        if (!res.ok || !body.redirect) {
          setError(body.error === 'unmapped' ? 'This record is not linked to SmartLoad.' : 'This record was not found.');
          return;
        }
        navigate(body.redirect, { replace: true });
      })
      .catch(() => setError('This suite link could not be opened.'));
  }, [params, navigate, isAuthenticated, accessToken]);

  if (error) return <p role="alert">{error}</p>;
  return <p>Opening SmartLoad…</p>;
}
