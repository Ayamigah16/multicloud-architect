import { useCallback, useEffect, useState } from 'react';
import { usd } from '../../core/format';
import { useUpgrade } from '../components/AppShell';
import { ApiError, del, get, patch, post, type ProposalListItem, type ProposalStatus } from '../lib/api';
import { Link, navigate, useTitle } from '../lib/router';
import { useSession } from '../lib/session';
import { Confirm, Dialog, EmptyState, Spinner, timeAgo, useToast } from '../lib/ui';
import { EXAMPLES } from '../state';

const FILTERS: { id: '' | ProposalStatus; label: string }[] = [
  { id: '', label: 'Active' },
  { id: 'draft', label: 'Drafts' },
  { id: 'sent', label: 'Sent' },
  { id: 'won', label: 'Won' },
  { id: 'lost', label: 'Lost' },
  { id: 'archived', label: 'Archived' },
];
const STATUS_LABEL: Record<ProposalStatus, string> = { draft: 'Draft', sent: 'Sent', won: 'Won', lost: 'Lost', archived: 'Archived' };

export function DashboardPage() {
  useTitle('Proposals');
  const { me, refresh } = useSession();
  const toast = useToast();
  const requestUpgrade = useUpgrade();
  const [items, setItems] = useState<ProposalListItem[] | null>(null);
  const [filter, setFilter] = useState<'' | ProposalStatus>('');
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<ProposalListItem | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (filter) params.set('status', filter);
    if (query.trim()) params.set('q', query.trim());
    try {
      const { proposals } = await get<{ proposals: ProposalListItem[] }>(`/proposals?${params}`);
      setItems(proposals);
    } catch (err) {
      toast((err as Error).message, 'error');
      setItems([]);
    }
  }, [filter, query, toast]);

  useEffect(() => {
    const t = setTimeout(() => void load(), query ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, query]);

  const create = async (requirements?: unknown) => {
    setBusy(true);
    try {
      const { id } = await post<{ id: string }>('/proposals', requirements ? { requirements } : {});
      await refresh();
      navigate(`/app/p/${id}`);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'plan_limit') {
        setCreating(false);
        requestUpgrade(err.message);
      } else toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const act = async (fn: () => Promise<unknown>, message: string) => {
    try {
      await fn();
      toast(message);
      await load();
      await refresh();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'plan_limit') requestUpgrade(err.message);
      else toast((err as Error).message, 'error');
    }
  };

  const limit = me?.entitlements?.proposalsPerMonth ?? null;
  const used = me?.usage?.proposalsThisMonth ?? 0;

  return (
    <main className="page" id="main">
      <div className="page-head">
        <div>
          <h1>Proposals</h1>
          <p className="muted">{me?.workspace?.name}</p>
        </div>
        <button type="button" className="btn primary" onClick={() => setCreating(true)}>
          + New proposal
        </button>
      </div>

      {limit !== null && (
        <div className="usage card">
          <div>
            <strong>
              {used} of {limit}
            </strong>{' '}
            proposals used this month
            <div className="meter" aria-hidden>
              <div className={used >= limit ? 'over' : ''} style={{ width: `${Math.min(100, (used / limit) * 100)}%` }} />
            </div>
          </div>
          <button type="button" className="btn" onClick={() => requestUpgrade()}>
            Get unlimited proposals
          </button>
        </div>
      )}

      <div className="list-tools">
        <div className="tabs" role="tablist" aria-label="Filter by status">
          {FILTERS.map((f) => (
            <button key={f.id} type="button" role="tab" aria-selected={filter === f.id} className={`tab${filter === f.id ? ' active' : ''}`} onClick={() => setFilter(f.id)}>
              {f.label}
            </button>
          ))}
        </div>
        <input type="search" className="search" placeholder="Search by title or client" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search proposals" />
      </div>

      {items === null ? (
        <Spinner label="Loading proposals" />
      ) : items.length === 0 ? (
        query || filter ? (
          <EmptyState title="No matching proposals">Try a different search or filter.</EmptyState>
        ) : (
          <EmptyState
            title="Create your first proposal"
            action={
              <button type="button" className="btn primary" onClick={() => setCreating(true)}>
                + New proposal
              </button>
            }
          >
            Enter the client's budget, scale, compliance needs and team skills — get three costed architecture options and a client-ready document.
          </EmptyState>
        )
      ) : (
        <ul className="proposal-grid">
          {items.map((p) => {
            const best = p.summary.options?.[0];
            return (
              <li key={p.id} className="proposal-card card">
                <Link to={`/app/p/${p.id}`} className="proposal-link">
                  <span className={`status-pill s-${p.status}`}>{STATUS_LABEL[p.status]}</span>
                  <h3>{p.title}</h3>
                  <p className="muted">{p.client || 'No client yet'}</p>
                  {best ? (
                    <p className="proposal-best">
                      <span className="dot" style={{ background: best.color }} aria-hidden />
                      {best.title} · <strong>{usd(best.monthly)}</strong>/mo
                      {p.summary.options!.length > 1 && <span className="muted"> · +{p.summary.options!.length - 1} options</span>}
                    </p>
                  ) : (
                    <p className="proposal-best muted">Inputs incomplete</p>
                  )}
                </Link>
                <footer className="proposal-foot">
                  <span className="muted small">
                    Updated {timeAgo(p.updated_at)}
                    {p.views > 0 && ` · viewed ${p.views}×`}
                  </span>
                  <span className="proposal-actions">
                    <select
                      aria-label={`Status of ${p.title}`}
                      value={p.status}
                      onChange={(e) => void act(() => patch(`/proposals/${p.id}`, { status: e.target.value }), 'Status updated')}
                    >
                      {Object.entries(STATUS_LABEL).map(([v, l]) => (
                        <option key={v} value={v}>
                          {l}
                        </option>
                      ))}
                    </select>
                    <button type="button" className="icon-btn" title="Duplicate" aria-label={`Duplicate ${p.title}`} onClick={() => void act(() => post(`/proposals/${p.id}/duplicate`), 'Proposal duplicated')}>
                      ⧉
                    </button>
                    <button type="button" className="icon-btn danger" title="Delete" aria-label={`Delete ${p.title}`} onClick={() => setDeleting(p)}>
                      🗑
                    </button>
                  </span>
                </footer>
              </li>
            );
          })}
        </ul>
      )}

      {creating && (
        <Dialog title="New proposal" onClose={() => setCreating(false)} width={640}>
          <p className="dialog-text">Start from a blank brief (with your workspace branding) or from an example you can adapt.</p>
          <div className="template-grid">
            <button type="button" className="template" disabled={busy} onClick={() => void create()}>
              <strong>Blank proposal</strong>
              <span>Your defaults, ready to fill in</span>
            </button>
            {EXAMPLES.map((ex) => (
              <button key={ex.id} type="button" className="template" disabled={busy} onClick={() => void create(ex.data)}>
                <strong>{ex.label}</strong>
                <span>{ex.data.project.summary?.slice(0, 90)}…</span>
              </button>
            ))}
          </div>
        </Dialog>
      )}

      {deleting && (
        <Confirm
          title="Delete this proposal?"
          message={
            <>
              <strong>{deleting.title}</strong> and its client links will be permanently deleted. This cannot be undone.
            </>
          }
          confirmLabel="Delete proposal"
          danger
          busy={busy}
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            setBusy(true);
            void act(() => del(`/proposals/${deleting.id}`), 'Proposal deleted').finally(() => {
              setBusy(false);
              setDeleting(null);
            });
          }}
        />
      )}
    </main>
  );
}
