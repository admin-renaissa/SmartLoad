// GENERATED from RenVerse packages/ui/src/appPanel/IssaAppPanel.tsx by scripts/sync-ai-sdk-gateway.mjs. Do not edit.
/**
 * ISSA inside a product app (contracts/issa/in-app.md). Talks only to the app's own server
 * (`createAppChatHandler`). Self-contained (React only) and styled from `currentColor`, so it
 * takes on each app's theme; product repos carry a vendored copy.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';

export type IssaPending = {
  toolId: string;
  action: string;
  record?: string;
  appLabel?: string;
  fields: Array<{ name: string; value: string }>;
  confirmToken?: string;
  arguments: Record<string, unknown>;
};

export type IssaTurn = {
  conversationId?: string | undefined;
  traceId?: string | undefined;
  answer: string;
  step: number;
  working: string;
  pending: IssaPending[];
  undo: IssaPending[];
  suggestions: string[];
  usedAi: boolean;
  shortcut: boolean;
  error: string;
  notice: string;
  /** Set when the turn stopped for lack of credits. */
  credit?: IssaCredit | undefined;
  done: boolean;
};

export type IssaCredit = { memberLimit: boolean; message: string; topUpUrl?: string | undefined };

const asCredit = (data: Record<string, unknown>): IssaCredit | undefined =>
  data.code === 'insufficient_credits'
    ? {
        memberLimit: data.memberLimit === true,
        message: typeof data.message === 'string' ? data.message : 'No AI credits are available.',
        topUpUrl: typeof data.topUpUrl === 'string' && data.topUpUrl.startsWith('/') ? data.topUpUrl : undefined,
      }
    : undefined;

/** Where a person goes from a credit stop; each link brings them back to the screen they were on. */
export function creditLinks(credit: IssaCredit, accountsUrl: string, orgId: string, returnTo: string): Array<{ label: string; href: string }> {
  const billing = `/orgs/${encodeURIComponent(orgId)}/billing`;
  const to = (path: string) =>
    `${accountsUrl.replace(/\/+$/, '')}${path}${path.includes('?') ? '&' : '?'}returnTo=${encodeURIComponent(returnTo)}`;
  if (credit.memberLimit) return [{ label: 'Request a limit increase', href: to(`${billing}?requestLimit=1`) }];
  return [
    { label: 'Buy a top-up pack', href: to(credit.topUpUrl || `${billing}?topup=1`) },
    { label: 'Upgrade plan or add apps', href: to(billing) },
  ];
}

export const emptyTurn = (conversationId?: string): IssaTurn => ({
  conversationId,
  answer: '',
  step: 0,
  working: '',
  pending: [],
  undo: [],
  suggestions: [],
  usedAi: false,
  shortcut: false,
  error: '',
  notice: '',
  done: false,
});

const asPending = (v: unknown): IssaPending | null => {
  const p = v as Partial<IssaPending> | undefined;
  if (!p || typeof p.toolId !== 'string' || typeof p.action !== 'string') return null;
  return { ...p, toolId: p.toolId, action: p.action, fields: Array.isArray(p.fields) ? p.fields : [], arguments: p.arguments || {} };
};

/** One Hub stream event applied to the turn (contracts/issa/chat-stream.protocol.md). */
export function applyIssaEvent(turn: IssaTurn, type: string, data: Record<string, unknown>): IssaTurn {
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  switch (type) {
    case 'trace':
      return { ...turn, traceId: text(data.traceId), conversationId: text(data.conversationId) || turn.conversationId };
    case 'token': {
      const step = Number(data.step) || 0;
      return { ...turn, step, answer: (step === turn.step ? turn.answer : '') + text(data.content) };
    }
    case 'delta':
      return { ...turn, answer: text(data.content), working: '' };
    case 'tool_call':
      return { ...turn, working: text(data.toolId).split('.').slice(1).join(' ') };
    case 'tool_result': {
      const preview = data.errorCode === 'confirm_required' ? asPending(data.preview) : null;
      const undo = asPending(data.undo);
      return { ...turn, working: '', pending: preview ? [...turn.pending, preview] : turn.pending, undo: undo ? [...turn.undo, undo] : turn.undo };
    }
    case 'intent':
      return { ...turn, shortcut: true };
    case 'model':
      return { ...turn, usedAi: true };
    case 'suggestions':
      return { ...turn, suggestions: Array.isArray(data.items) ? data.items.filter((i): i is string => typeof i === 'string').slice(0, 3) : [] };
    case 'notice':
      return asCredit(data) ? { ...turn, credit: asCredit(data) } : { ...turn, notice: text(data.message) };
    case 'error':
      return asCredit(data)
        ? { ...turn, credit: asCredit(data), done: true, working: '' }
        : { ...turn, error: text(data.message) || 'ISSA could not finish this answer.', done: true, working: '' };
    case 'done':
      return { ...turn, done: true, working: '' };
    default:
      return turn;
  }
}

/** Splits buffered SSE text into complete events and the unfinished rest. */
export function readIssaEvents(buffer: string): { events: Array<{ type: string; data: Record<string, unknown> }>; rest: string } {
  const blocks = buffer.split('\n\n');
  const rest = blocks.pop() || '';
  const events = blocks.flatMap((block) => {
    const type = /^event:\s*(.+)$/m.exec(block)?.[1]?.trim();
    if (!type) return [];
    try {
      return [{ type, data: JSON.parse(/^data:\s*(.*)$/m.exec(block)?.[1] || '{}') as Record<string, unknown> }];
    } catch {
      return [];
    }
  });
  return { events, rest };
}

export type IssaUsage = { pct: number; balance: number; resetsAt?: string | undefined };

/** The non-blocking warning shown from 80% (stronger from 95%) of this month's credits. */
export function creditWarning(usage: IssaUsage | null): { level: 80 | 95; text: string } | null {
  if (!usage || !(usage.pct >= 80) || usage.balance <= 0) return null;
  const reset = usage.resetsAt ? new Date(usage.resetsAt) : null;
  const when = reset && !Number.isNaN(reset.getTime()) ? ` Monthly usage resets on ${reset.toISOString().slice(0, 10)}.` : '';
  return {
    level: usage.pct >= 95 ? 95 : 80,
    text: `${Math.floor(usage.pct)}% of this month's AI credits are used; ${Math.floor(usage.balance).toLocaleString('en-US')} remain.${when}`,
  };
}

/** True once the app's server says in-app ISSA can be used; for showing a menu link. */
export function useIssaAvailable(base = '/renverse/issa-chat', headers?: () => Record<string, string>): boolean {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let live = true;
    fetch(`${base}/status`, { credentials: 'include', headers: headers?.() ?? {} })
      .then((r) => (r.ok ? r.json() : null))
      .then((s) => live && setAvailable(Boolean(s?.available || s?.reason === 'no_suite_session')))
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base]);
  return available;
}

/** `?route=&entityType=&entityId=` on the assistant's own address (the server validates them). */
export function pageFromSearch(search: string): IssaAppPanelProps['page'] {
  const q = new URLSearchParams(search);
  const page = { route: q.get('route') || undefined, entityType: q.get('entityType') || undefined, entityId: q.get('entityId') || undefined };
  return page.route || page.entityId ? page : undefined;
}

export type IssaAppPanelProps = {
  title: string;
  intro?: string;
  suggestions?: readonly string[];
  /** Where the app mounted `createAppChatHandler`. */
  base?: string;
  /** The record on screen, ids only. */
  page?: { route?: string | undefined; entityType?: string | undefined; entityId?: string | undefined } | undefined;
  /** The app's own auth / CSRF headers for its server. */
  headers?: () => Record<string, string>;
  signInHref?: string;
  /** The app's existing assistant, shown whenever in-app ISSA cannot be used. */
  fallback?: ReactNode;
  launcherUrl?: string;
  maxHeight?: string;
  /** Placement when the app floats the panel; `onClose` adds a close button. */
  style?: CSSProperties;
  onClose?: () => void;
  /** The app's page shell around the panel; the fallback brings its own. */
  frame?: (panel: ReactNode) => ReactNode;
};

type Message = { role: 'user' | 'assistant'; content: string };
type Thread = { conversationId: string; title: string };
type Memory = { id: string; kind: string; text: string };
type ProjectItem = { id: string; sourceApp: string; kind: string; title: string; deepLink?: string | null };

const line = 'color-mix(in srgb, currentColor 18%, transparent)';
const soft = 'color-mix(in srgb, currentColor 6%, transparent)';
const box: CSSProperties = { border: `1px solid ${line}`, borderRadius: 10, padding: 12 };
const button: CSSProperties = { border: `1px solid ${line}`, borderRadius: 8, padding: '6px 12px', background: 'transparent', color: 'inherit', font: 'inherit', cursor: 'pointer' };
const input: CSSProperties = { ...button, flex: 1, minWidth: 0, cursor: 'text' };
const row: CSSProperties = { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' };
const quiet: CSSProperties = { opacity: 0.7, fontSize: '0.85em', margin: 0 };

export function IssaAppPanel(props: IssaAppPanelProps) {
  const { base = '/renverse/issa-chat', signInHref = '/auth/login', headers, fallback } = props;
  const [status, setStatus] = useState<{ available: boolean; reason?: string; appKey?: string; launcherUrl?: string; accountsUrl?: string; orgId?: string } | null>(null);
  const [view, setView] = useState<'chat' | 'history' | 'memory' | 'project'>('chat');
  const [project, setProject] = useState<{ project: { id: string; name: string } | null; items: ProjectItem[] } | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [turn, setTurn] = useState<IssaTurn>(emptyTurn());
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState('');
  const [threads, setThreads] = useState<Thread[]>([]);
  const [memory, setMemory] = useState<Memory[]>([]);
  const [fact, setFact] = useState('');
  const [rated, setRated] = useState('');
  const [problem, setProblem] = useState('');
  const abort = useRef<AbortController | null>(null);
  const [usage, setUsage] = useState<IssaUsage | null>(null);

  const request = useCallback(
    (path: string, init: { method?: string; body?: unknown; accept?: string; signal?: AbortSignal } = {}) =>
      fetch(`${base}${path}`, {
        method: init.method || 'GET',
        credentials: 'include',
        headers: {
          ...(headers?.() || {}),
          accept: init.accept || 'application/json',
          'x-issa-chat': '1',
          ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : null,
        signal: init.signal ?? null,
      }),
    [base, headers],
  );

  useEffect(() => {
    let live = true;
    request('/status')
      .then((r) => (r.ok ? r.json() : { available: false, reason: 'not_configured' }))
      .catch(() => ({ available: false, reason: 'not_configured' }))
      .then((s) => live && setStatus(s));
    return () => {
      live = false;
      abort.current?.abort();
    };
    // Asked once per mount; `headers` is read at call time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base]);

  // Read when the panel opens and again after each answer. A failure just means no banner.
  useEffect(() => {
    if (!status?.available || busy) return;
    let live = true;
    request('/credits')
      .then((r) => (r.ok ? r.json() : null))
      .then((u) => live && setUsage(u))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [status?.available, busy, request]);

  const run = async (text: string, confirmedActions?: IssaPending[]) => {
    const content = text.trim();
    if (!content || busy) return;
    const history: Message[] = [...messages, { role: 'user', content }];
    setMessages(history);
    setDraft('');
    setBusy(true);
    setProblem('');
    let next = emptyTurn(turn.conversationId);
    setTurn(next);
    const controller = new AbortController();
    abort.current = controller;
    try {
      const res = await request('/chat', {
        method: 'POST',
        accept: 'text/event-stream',
        signal: controller.signal,
        body: {
          messages: history,
          conversationId: turn.conversationId,
          page: props.page ?? pageFromSearch(window.location.search),
          confirmedActions: confirmedActions?.map((a) => ({ toolId: a.toolId, arguments: a.arguments, token: a.confirmToken })),
        },
      });
      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        next = applyIssaEvent(next, 'error', body);
      } else {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const read = readIssaEvents(buffer + decoder.decode(value, { stream: true }));
          buffer = read.rest;
          for (const e of read.events) next = applyIssaEvent(next, e.type, e.data);
          setTurn(next);
        }
      }
    } catch {
      next = applyIssaEvent(next, controller.signal.aborted ? 'done' : 'error', { message: 'The connection to ISSA dropped.' });
    }
    if (next.answer) setMessages([...history, { role: 'assistant', content: next.answer }]);
    setTurn({ ...next, answer: '', done: true });
    setBusy(false);
  };

  const stop = () => {
    if (turn.traceId) void request(`/chat/${turn.traceId}/cancel`, { method: 'POST' }).catch(() => undefined);
    abort.current?.abort();
  };

  const load = async <T,>(path: string, apply: (items: T[]) => void, init?: { method?: string; body?: unknown }) => {
    setProblem('');
    try {
      const res = await request(path, init);
      if (!res.ok) throw new Error();
      if (res.status !== 204) apply(((await res.json()) as { items?: T[] }).items || []);
    } catch {
      setProblem('That did not work. Try again.');
    }
  };

  const show = (v: 'chat' | 'history' | 'memory' | 'project') => {
    setView(v);
    if (v === 'project') {
      setProject(null);
      const at = props.page ?? pageFromSearch(window.location.search);
      const q = new URLSearchParams({ ...(at?.entityId ? { entityId: at.entityId } : {}), ...(at?.entityType ? { entityType: at.entityType } : {}) });
      request(`/project?${q.toString()}`)
        .then(async (r) => (r.ok ? await r.json() : Promise.reject(new Error())))
        .then(setProject)
        .catch(() => setProblem('Could not read the project.'));
    }
    if (v === 'history') void load<Thread>('/conversations', setThreads);
    if (v === 'memory') void load<Memory>('/memory', setMemory);
  };

  const open = async (id: string) => {
    await load<Message>(`/conversations/${id}/messages`, (items) => {
      setMessages(items.map((m) => ({ role: m.role, content: m.content })));
      setTurn(emptyTurn(id));
      setView('chat');
    });
  };

  if (!status) return <p style={{ ...quiet, ...props.style }}>Loading ISSA…</p>;
  if (!status.available) {
    return (
      <>
        {status.reason === 'no_suite_session' ? (
          <p style={{ ...quiet, padding: 8 }}>
            <a href={signInHref}>Sign in with RenVerse</a> to use ISSA here.
          </p>
        ) : null}
        {fallback ?? (status.reason === 'no_suite_session' ? null : <p style={quiet}>ISSA is not available here yet.</p>)}
      </>
    );
  }

  const starters = turn.suggestions.length ? turn.suggestions : messages.length ? [] : props.suggestions || [];

  // The hub link carries the record on screen, so the hub can open (or offer to link) its project.
  const launcher = props.launcherUrl || status.launcherUrl;
  const page = props.page ?? (typeof window === 'undefined' ? undefined : pageFromSearch(window.location.search));
  const hubQuery = new URLSearchParams(
    page?.entityId && status.appKey ? { app: status.appKey, entityType: page.entityType || 'project', entityId: page.entityId } : {},
  ).toString();
  const hubHref = launcher ? `${launcher.replace(/\/+$/, '')}/projects${hubQuery ? `?${hubQuery}` : ''}` : '';

  const panel = (
    <section aria-label={props.title} style={{ ...box, display: 'flex', flexDirection: 'column', gap: 10, minHeight: 0, ...props.style }}>
      <header style={{ ...row, justifyContent: 'space-between' }}>
        <strong>{props.title}</strong>
        <nav style={row}>
          <button type="button" style={button} onClick={() => { setMessages([]); setTurn(emptyTurn()); setView('chat'); }} disabled={busy}>
            New chat
          </button>
          <button type="button" style={button} aria-pressed={view === 'history'} onClick={() => show(view === 'history' ? 'chat' : 'history')}>
            History
          </button>
          <button type="button" style={button} aria-pressed={view === 'memory'} onClick={() => show(view === 'memory' ? 'chat' : 'memory')}>
            Memory
          </button>
          <button type="button" style={button} aria-pressed={view === 'project'} onClick={() => show(view === 'project' ? 'chat' : 'project')}>
            Project
          </button>
          {hubHref ? (
            <a href={hubHref} target="_blank" rel="noreferrer" style={{ ...button, textDecoration: 'none' }}>
              Project Hub ↗
            </a>
          ) : null}
          {props.onClose ? (
            <button type="button" style={button} onClick={props.onClose}>
              Close
            </button>
          ) : null}
        </nav>
      </header>
      {problem ? <p role="alert" style={quiet}>{problem}</p> : null}

      {creditWarning(usage) ? (
        <p role="status" style={{ ...box, ...(creditWarning(usage)!.level === 95 ? { borderColor: 'currentColor' } : {}), fontSize: '0.85em', margin: 0 }}>
          {creditWarning(usage)!.text}
        </p>
      ) : null}

      {view === 'history' ? (
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 6 }}>
          {threads.length === 0 ? <li style={quiet}>No chats yet.</li> : null}
          {threads.map((t) => (
            <li key={t.conversationId} style={row}>
              <button type="button" style={{ ...button, flex: 1, textAlign: 'left' }} onClick={() => void open(t.conversationId)}>
                {t.title}
              </button>
              <button type="button" style={button} onClick={() => void load(`/conversations/${t.conversationId}`, () => undefined, { method: 'DELETE' }).then(() => setThreads((l) => l.filter((x) => x.conversationId !== t.conversationId)))}>
                Delete
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {view === 'project' ? (
        <div style={{ display: 'grid', gap: 6 }}>
          {!project ? <p style={quiet}>Reading…</p> : null}
          {project && !project.project ? <p style={quiet}>The record on screen is not in a suite project yet. Link it from the Project Hub.</p> : null}
          {project?.project ? <strong>{project.project.name}</strong> : null}
          {project?.items.map((a) => (
            <div key={a.id} style={row}>
              <span style={{ flex: 1 }}>
                <span style={quiet}>{a.sourceApp} · {a.kind} </span>
                {a.title}
              </span>
              {a.deepLink && /^https?:\/\//i.test(a.deepLink) ? <a href={a.deepLink} target="_blank" rel="noreferrer">Open ↗</a> : null}
            </div>
          ))}
        </div>
      ) : null}

      {view === 'memory' ? (
        <div style={{ display: 'grid', gap: 6 }}>
          <p style={quiet}>What ISSA remembers about you in every RenVerse app, plus your organization&apos;s terms.</p>
          {memory.map((m) => (
            <div key={m.id} style={row}>
              <span style={{ flex: 1 }}>{m.text}</span>
              {m.kind === 'fact' ? (
                <button type="button" style={button} onClick={() => void load(`/memory/${m.id}`, () => undefined, { method: 'DELETE' }).then(() => setMemory((l) => l.filter((x) => x.id !== m.id)))}>
                  Forget
                </button>
              ) : null}
            </div>
          ))}
          <form style={row} onSubmit={(e: FormEvent) => { e.preventDefault(); if (fact.trim()) void load<Memory>('/memory', (items) => { setMemory(items); setFact(''); }, { method: 'POST', body: { text: fact.trim() } }); }}>
            <input aria-label="Something to remember" placeholder="Something to remember" style={input} value={fact} onChange={(e) => setFact(e.target.value)} maxLength={500} />
            <button type="submit" style={button}>Remember</button>
          </form>
        </div>
      ) : null}

      {view === 'chat' ? (
        <>
          <div aria-live="polite" style={{ overflowY: 'auto', maxHeight: props.maxHeight || '60vh', display: 'grid', gap: 8 }}>
            {messages.length === 0 && props.intro ? <p style={quiet}>{props.intro}</p> : null}
            {messages.map((m, i) => (
              <div key={i} style={{ ...box, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', background: m.role === 'user' ? soft : 'transparent', marginLeft: m.role === 'user' ? 32 : 0 }}>
                {m.content}
              </div>
            ))}
            {busy ? <div style={{ ...box, whiteSpace: 'pre-wrap' }}>{turn.answer || (turn.working ? `Working: ${turn.working}…` : 'Thinking…')}</div> : null}
            {turn.pending.map((p) => (
              <div key={p.confirmToken || p.toolId} style={{ ...box, display: 'grid', gap: 4 }}>
                <strong>{p.action}{p.record ? ` · ${p.record}` : ''}</strong>
                {p.fields.map((f) => (
                  <span key={f.name} style={quiet}>{f.name}: {f.value}</span>
                ))}
                <div style={row}>
                  <button type="button" style={button} disabled={busy || !p.confirmToken} onClick={() => void run(`Approve: ${p.action}`, [p])}>Approve</button>
                  <button type="button" style={button} onClick={() => setTurn((t) => ({ ...t, pending: t.pending.filter((x) => x !== p) }))}>Dismiss</button>
                </div>
              </div>
            ))}
            {turn.undo.map((u) => (
              <button key={u.confirmToken || u.toolId} type="button" style={button} disabled={busy || !u.confirmToken} onClick={() => void run(`Undo: ${u.action}`, [u])}>
                Undo: {u.action}
              </button>
            ))}
            {turn.error ? <p role="alert" style={box}>{turn.error}</p> : null}
            {turn.credit ? (
              <div role="alert" style={{ ...box, display: 'grid', gap: 8 }}>
                <strong>{turn.credit.memberLimit ? 'Your AI credit limit is reached' : 'Your organization is out of AI credits'}</strong>
                <span style={quiet}>{turn.credit.message}</span>
                {status.accountsUrl && status.orgId ? (
                  <div style={row}>
                    {creditLinks(turn.credit, status.accountsUrl, status.orgId, window.location.href).map((l) => (
                      <a key={l.label} href={l.href} style={{ ...button, textDecoration: 'none' }}>{l.label}</a>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
            {turn.notice ? <p style={quiet}>{turn.notice}</p> : null}
            {turn.done && turn.traceId && !turn.error ? (
              <div style={row}>
                <span style={quiet}>{turn.shortcut && !turn.usedAi ? 'Quick answer from app shortcuts. No AI was used.' : 'ISSA can be wrong. Check important details.'}</span>
                {rated === turn.traceId ? (
                  <span style={quiet}>Thanks for the feedback.</span>
                ) : (
                  ([['Helpful', 1], ['Not helpful', -1]] as const).map(([label, rating]) => (
                    <button key={label} type="button" style={{ ...button, fontSize: '0.85em' }} onClick={() => void load('/feedback', () => undefined, { method: 'POST', body: { traceId: turn.traceId, rating } }).then(() => setRated(turn.traceId || ''))}>
                      {label}
                    </button>
                  ))
                )}
              </div>
            ) : null}
          </div>
          {starters.length ? (
            <div style={row}>
              {starters.map((s) => (
                <button key={s} type="button" style={{ ...button, fontSize: '0.85em' }} disabled={busy} onClick={() => void run(s)}>{s}</button>
              ))}
            </div>
          ) : null}
          <form style={row} onSubmit={(e: FormEvent) => { e.preventDefault(); void run(draft); }}>
            <input aria-label="Ask ISSA" placeholder="Ask ISSA" style={input} value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={20000} />
            {busy ? (
              <button type="button" style={button} onClick={stop}>Stop</button>
            ) : (
              <button type="submit" style={button} disabled={!draft.trim()}>Send</button>
            )}
          </form>
        </>
      ) : null}
    </section>
  );
  return <>{props.frame ? props.frame(panel) : panel}</>;
}
