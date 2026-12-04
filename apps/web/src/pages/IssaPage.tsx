import { IssaAppPanel } from '../components/IssaAppPanel';
import { issaApiRoot, issaBase, issaHeaders } from '../lib/issa.ts';

/** ISSA inside SmartLoad (an optional RenVerse add-on). */
export default function IssaPage() {
  return (
    <div className="mx-auto w-full max-w-3xl p-4">
      <IssaAppPanel
        title="ISSA Operations Assistant"
        intro="Ask about orders and dispatch."
        suggestions={['Which orders are waiting to dispatch?']}
        base={issaBase}
        headers={issaHeaders}
        signInHref={`${issaApiRoot}/auth/login`}
      />
    </div>
  );
}
