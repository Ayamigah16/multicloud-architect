import { useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_REQUIREMENTS, deepMerge, type RequirementsInput } from '../../core/requirements';
import type { DiagramOverrides } from '../../diagram/model';
import { Editor } from '../components/Editor';
import { useUpgrade } from '../components/AppShell';
import { ApiError, del, get, patch, post, put, type ProposalDetail, type ProposalStatus, type ShareLink } from '../lib/api';
import { Link, useTitle } from '../lib/router';
import { useEntitlements } from '../lib/session';
import { Dialog, EmptyState, Spinner, timeAgo, useToast } from '../lib/ui';

type SaveState = 'saved' | 'pending' | 'saving' | 'error' | 'conflict';
const AUTOSAVE_MS = 900;

export function EditorPage({ id }: { id: string }) {
  const toast = useToast();
  const entitlements = useEntitlements();
  const requestUpgrade = useUpgrade();
  const [loaded, setLoaded] = useState<ProposalDetail | null | 'missing'>(null);
  const [draft, setDraft] = useState<RequirementsInput | null>(null);
  const [diagrams, setDiagrams] = useState<Record<string, DiagramOverrides>>({});
  const [status, setStatus] = useState<ProposalStatus>('draft');
  const [save, setSave] = useState<SaveState>('saved');
  const [sharing, setSharing] = useState(false);
  const version = useRef(0);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef<{ draft: RequirementsInput | null; diagrams: Record<string, DiagramOverrides> }>({ draft: null, diagrams: {} });
  useTitle(draft?.project.name ?? 'Proposal');

  const load = useCallback(async () => {
    try {
      const p = await get<ProposalDetail>(`/proposals/${id}`);
      version.current = p.version;
      dirty.current = false;
      // Older or partial records are completed with today's defaults.
      const req = deepMerge(DEFAULT_REQUIREMENTS, p.requirements);
      latest.current = { draft: req, diagrams: p.diagrams ?? {} };
      setDraft(req);
      setDiagrams(p.diagrams ?? {});
      setStatus(p.status);
      setLoaded(p);
      setSave('saved');
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setLoaded('missing');
      else toast((err as Error).message, 'error');
    }
  }, [id, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  // Saves run strictly one after another: overlapping PUTs would carry the same version number and
  // the second would be rejected as a (false) conflict.
  const chain = useRef<Promise<void>>(Promise.resolve());
  const flush = useCallback((): Promise<void> => {
    const run = async () => {
      if (!dirty.current || !latest.current.draft) return;
      dirty.current = false;
      setSave('saving');
      try {
        const res = await put<{ version: number }>(`/proposals/${id}`, {
          requirements: latest.current.draft,
          diagrams: latest.current.diagrams,
          version: version.current,
        });
        version.current = res.version;
        setSave(dirty.current ? 'pending' : 'saved');
      } catch (err) {
        if (err instanceof ApiError && err.code === 'version_conflict') setSave('conflict');
        else {
          dirty.current = true;
          setSave('error');
        }
      }
    };
    chain.current = chain.current.then(run, run);
    return chain.current;
  }, [id]);

  const schedule = useCallback(() => {
    dirty.current = true;
    setSave((s) => (s === 'conflict' ? s : 'pending'));
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), AUTOSAVE_MS);
  }, [flush]);

  // Save before leaving; warn if a save is still outstanding.
  useEffect(() => {
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (dirty.current) {
        void flush();
        e.preventDefault();
      }
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      clearTimeout(timer.current);
      if (dirty.current) void flush();
    };
  }, [flush]);

  const onDraftChange = (next: RequirementsInput | ((prev: RequirementsInput) => RequirementsInput)) => {
    setDraft((prev) => {
      const value = typeof next === 'function' ? next(prev!) : next;
      latest.current.draft = value;
      return value;
    });
    schedule();
  };
  const onDiagramChange = (key: string, next: DiagramOverrides) => {
    setDiagrams((prev) => {
      const value = { ...prev, [key]: next };
      latest.current.diagrams = value;
      return value;
    });
    schedule();
  };

  const overwrite = async () => {
    // Keep local edits: adopt the server's version number, then save on top of it.
    const p = await get<ProposalDetail>(`/proposals/${id}`);
    version.current = p.version;
    dirty.current = true;
    await flush();
  };

  const changeStatus = async (next: ProposalStatus) => {
    setStatus(next);
    try {
      await patch(`/proposals/${id}`, { status: next });
      toast(next === 'sent' ? 'Marked as sent' : `Status: ${next}`);
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  if (loaded === 'missing') {
    return (
      <main className="page" id="main">
        <EmptyState title="Proposal not found" action={<Link to="/app" className="btn primary">Back to proposals</Link>}>
          It may have been deleted, or it belongs to a different workspace.
        </EmptyState>
      </main>
    );
  }
  if (!loaded || !draft) return <Spinner label="Loading proposal" />;

  return (
    <>
      {save === 'conflict' && (
        <div className="banner warn" role="alert">
          <span>This proposal was changed in another tab or by a teammate.</span>
          <button type="button" className="btn" onClick={() => void load()}>
            Load their version
          </button>
          <button type="button" className="btn ghost" onClick={() => void overwrite()}>
            Keep mine
          </button>
        </div>
      )}
      <Editor
        draft={draft}
        onDraftChange={onDraftChange}
        diagrams={diagrams}
        onDiagramChange={onDiagramChange}
        entitlements={entitlements}
        onUpgrade={requestUpgrade}
        toolbarStart={
          <>
            <Link to="/app" className="back-link" aria-label="Back to proposals">
              ←
            </Link>
            <div className="editor-title">
              <strong>{draft.project.name || 'Untitled proposal'}</strong>
              <SaveIndicator state={save} onRetry={() => void flush()} />
            </div>
          </>
        }
        toolbarEnd={
          <>
            <select className="btn" aria-label="Proposal status" value={status} onChange={(e) => void changeStatus(e.target.value as ProposalStatus)}>
              <option value="draft">Draft</option>
              <option value="sent">Sent</option>
              <option value="won">Won</option>
              <option value="lost">Lost</option>
              <option value="archived">Archived</option>
            </select>
            <button type="button" className="btn primary" onClick={() => setSharing(true)}>
              Share with client
            </button>
          </>
        }
      />
      {sharing && <ShareDialog proposalId={id} onClose={() => setSharing(false)} onShared={() => status === 'draft' && void changeStatus('sent')} />}
    </>
  );
}

function SaveIndicator({ state, onRetry }: { state: SaveState; onRetry: () => void }) {
  const text: Record<SaveState, string> = {
    saved: 'All changes saved',
    pending: 'Unsaved changes',
    saving: 'Saving…',
    error: 'Could not save',
    conflict: 'Not saved — conflict',
  };
  return (
    <span className={`save-state s-${state}`} role="status" aria-live="polite">
      {text[state]}
      {state === 'error' && (
        <button type="button" className="link-btn" onClick={onRetry}>
          Retry
        </button>
      )}
    </span>
  );
}

function ShareDialog({ proposalId, onClose, onShared }: { proposalId: string; onClose: () => void; onShared: () => void }) {
  const toast = useToast();
  const [links, setLinks] = useState<ShareLink[] | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const res = await get<{ links: ShareLink[] }>(`/proposals/${proposalId}/share-links`);
    setLinks(res.links);
  }, [proposalId]);
  useEffect(() => {
    void load();
  }, [load]);

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast('Link copied');
    } catch {
      toast('Copy the link from the field', 'info');
    }
  };
  const create = async () => {
    setBusy(true);
    try {
      const link = await post<{ url: string }>(`/proposals/${proposalId}/share-links`);
      await load();
      await copy(link.url);
      onShared();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const revoke = async (id: string) => {
    await del(`/share-links/${id}`);
    toast('Link revoked — it no longer opens');
    await load();
  };

  return (
    <Dialog title="Share with your client" onClose={onClose} width={600}>
      <p className="dialog-text">
        Anyone with the link can view a read-only copy of the proposal — always the latest saved version. You can see when it was opened, and revoke it at any time.
      </p>
      {links === null ? (
        <Spinner />
      ) : links.length === 0 ? (
        <button type="button" className="btn primary" onClick={() => void create()} disabled={busy}>
          {busy ? 'Creating…' : 'Create client link'}
        </button>
      ) : (
        <>
          <ul className="share-list">
            {links.map((l) => (
              <li key={l.id}>
                <input readOnly value={l.url} aria-label="Client link" onFocus={(e) => e.target.select()} />
                <div className="share-meta">
                  <span className="muted small">
                    {l.view_count === 0 ? 'Not opened yet' : `Opened ${l.view_count}× · last ${timeAgo(l.last_viewed_at)}`}
                  </span>
                  <span className="btn-row">
                    <button type="button" className="btn" onClick={() => void copy(l.url)}>
                      Copy
                    </button>
                    <a className="btn" href={l.url} target="_blank" rel="noopener noreferrer">
                      Open
                    </a>
                    <button type="button" className="btn ghost danger" onClick={() => void revoke(l.id)}>
                      Revoke
                    </button>
                  </span>
                </div>
              </li>
            ))}
          </ul>
          <button type="button" className="link-btn" onClick={() => void create()} disabled={busy}>
            + Create another link
          </button>
        </>
      )}
    </Dialog>
  );
}
