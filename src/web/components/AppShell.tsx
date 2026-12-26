import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { PLANS, type PlanId } from '../../core/plans';
import { post } from '../lib/api';
import { Link, navigate, useLocation } from '../lib/router';
import { useSession } from '../lib/session';
import { Dialog, useToast } from '../lib/ui';

const UpgradeContext = createContext<(reason?: string) => void>(() => {});
/** Opens the upgrade dialog from anywhere inside the app shell. */
export const useUpgrade = () => useContext(UpgradeContext);

export function AppShell({ children }: { children: ReactNode }) {
  const { me, logout, refresh } = useSession();
  const loc = useLocation();
  const toast = useToast();
  const [upgradeReason, setUpgradeReason] = useState<string | null>(null);
  const requestUpgrade = useCallback((reason?: string) => setUpgradeReason(reason ?? ''), []);
  const ws = me?.workspace;
  const user = me?.user;
  const plan = ws ? PLANS[ws.plan] : PLANS.free;
  const nav = [
    { to: '/app', label: 'Proposals', active: loc.pathname === '/app' || loc.pathname.startsWith('/app/p/') },
    { to: '/app/settings', label: 'Settings', active: loc.pathname.startsWith('/app/settings') },
  ];

  const switchWorkspace = async (workspaceId: string) => {
    try {
      await post('/session/workspace', { workspaceId });
      await refresh();
      navigate('/app');
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  return (
    <UpgradeContext.Provider value={requestUpgrade}>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <header className="app-nav">
        <div className="app-nav-start">
          <Link to="/app" className="brand-link" aria-label="Multicloud Architect home">
            <span className="logo" aria-hidden>
              ◆
            </span>
            <span className="brand-name">Multicloud Architect</span>
          </Link>
          {me?.workspaces && me.workspaces.length > 1 ? (
            <select className="ws-switch" aria-label="Switch workspace" value={ws?.id} onChange={(e) => void switchWorkspace(e.target.value)}>
              {me.workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          ) : (
            <span className="ws-name">{ws?.name}</span>
          )}
          <nav aria-label="Main">
            {nav.map((n) => (
              <Link key={n.to} to={n.to} className={`nav-link${n.active ? ' active' : ''}`} aria-current={n.active ? 'page' : undefined}>
                {n.label}
              </Link>
            ))}
          </nav>
        </div>
        <div className="app-nav-end">
          {me?.billingEnabled && ws && (
            <button type="button" className={`plan-badge plan-${ws.plan}`} onClick={() => (ws.plan === 'team' ? navigate('/app/settings/billing') : requestUpgrade())}>
              {plan.name}
              {ws.plan !== 'team' && <span>Upgrade</span>}
            </button>
          )}
          {user && <UserMenu name={user.name || user.email} email={user.email} onLogout={async () => {
            await logout();
            navigate('/login', { replace: true });
          }} />}
        </div>
      </header>
      {children}
      {upgradeReason !== null && <UpgradeDialog reason={upgradeReason} onClose={() => setUpgradeReason(null)} />}
    </UpgradeContext.Provider>
  );
}

function UserMenu({ name, email, onLogout }: { name: string; email: string; onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  const initials = name
    .split(/[\s@]/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
  return (
    <div className="user-menu" ref={ref}>
      <button type="button" className="avatar" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} aria-label={`Account menu for ${name}`}>
        {initials}
      </button>
      {open && (
        <div className="menu" role="menu">
          <div className="menu-head">
            <strong>{name}</strong>
            <span>{email}</span>
          </div>
          <Link to="/app/settings/profile" role="menuitem" className="menu-item" onClick={() => setOpen(false)}>
            Profile & password
          </Link>
          <Link to="/app/settings/workspace" role="menuitem" className="menu-item" onClick={() => setOpen(false)}>
            Workspace settings
          </Link>
          <button type="button" role="menuitem" className="menu-item" onClick={onLogout}>
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}

export function UpgradeDialog({ reason, onClose }: { reason?: string; onClose: () => void }) {
  const { me } = useSession();
  const toast = useToast();
  const [busy, setBusy] = useState<PlanId | null>(null);
  const current = me?.workspace?.plan ?? 'free';
  const canManage = me?.workspace?.role === 'owner' || me?.workspace?.role === 'admin';
  const choose = async (plan: 'pro' | 'team') => {
    setBusy(plan);
    try {
      const { url } = await post<{ url: string }>('/billing/checkout', { plan });
      window.location.assign(url);
    } catch (err) {
      toast((err as Error).message, 'error');
      setBusy(null);
    }
  };
  return (
    <Dialog title="Upgrade your workspace" onClose={onClose} width={760}>
      {reason && <p className="upgrade-reason">{reason}</p>}
      <div className="plan-grid">
        {(['free', 'pro', 'team'] as const).map((id) => {
          const p = PLANS[id];
          return (
            <div key={id} className={`plan-card${id === 'pro' ? ' featured' : ''}${id === current ? ' current' : ''}`}>
              {id === 'pro' && <span className="plan-flag">Most popular</span>}
              <h3>{p.name}</h3>
              <p className="plan-tag">{p.tagline}</p>
              <p className="plan-price">
                {p.priceMonthly === 0 ? 'Free' : `$${p.priceMonthly}`}
                {p.priceMonthly > 0 && <span>/month</span>}
              </p>
              <ul>
                {p.highlights.map((h) => (
                  <li key={h}>{h}</li>
                ))}
              </ul>
              {id === current ? (
                <span className="plan-current">Current plan</span>
              ) : id === 'free' ? null : (
                <button type="button" className={`btn block ${id === 'pro' ? 'primary' : ''}`} disabled={!canManage || busy !== null} onClick={() => void choose(id)}>
                  {busy === id ? 'Opening checkout…' : `Choose ${p.name}`}
                </button>
              )}
            </div>
          );
        })}
      </div>
      {!canManage && <p className="muted small">Only workspace owners and admins can change the plan.</p>}
      <p className="muted small">Secure checkout by Stripe. Cancel or change plans any time from Settings → Billing.</p>
    </Dialog>
  );
}
