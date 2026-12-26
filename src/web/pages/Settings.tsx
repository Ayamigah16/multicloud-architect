import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { PLANS } from '../../core/plans';
import { useUpgrade } from '../components/AppShell';
import { ApiError, del, get, patch, post, type BillingInfo, type Role } from '../lib/api';
import { Link, navigate, useLocation, useTitle } from '../lib/router';
import { useSession } from '../lib/session';
import { Confirm, Spinner, timeAgo, useToast } from '../lib/ui';

type Tab = 'profile' | 'workspace' | 'team' | 'billing' | 'data' | 'audit';

export function SettingsPage({ tab }: { tab?: string }) {
  const { me } = useSession();
  const role = me?.workspace?.role ?? 'member';
  const admin = role === 'owner' || role === 'admin';
  const tabs: { id: Tab; label: string; show: boolean }[] = [
    { id: 'profile', label: 'Profile', show: true },
    { id: 'workspace', label: 'Workspace', show: admin },
    { id: 'team', label: 'Team', show: true },
    { id: 'billing', label: 'Billing', show: Boolean(me?.billingEnabled) },
    { id: 'data', label: 'Data & privacy', show: true },
    { id: 'audit', label: 'Audit log', show: admin },
  ];
  const visible = tabs.filter((t) => t.show);
  const active = (visible.find((t) => t.id === tab)?.id ?? 'profile') as Tab;
  useTitle(`Settings · ${visible.find((t) => t.id === active)?.label}`);

  return (
    <main className="page settings" id="main">
      <div className="page-head">
        <h1>Settings</h1>
      </div>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          {visible.map((t) => (
            <Link key={t.id} to={`/app/settings/${t.id}`} className={active === t.id ? 'active' : ''} aria-current={active === t.id ? 'page' : undefined}>
              {t.label}
            </Link>
          ))}
        </nav>
        <section className="settings-body">
          {active === 'profile' && <Profile />}
          {active === 'workspace' && <Workspace />}
          {active === 'team' && <Team />}
          {active === 'billing' && <Billing />}
          {active === 'data' && <DataPrivacy />}
          {active === 'audit' && <Audit />}
        </section>
      </div>
    </main>
  );
}

function Panel({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <div className="panel card">
      <h2>{title}</h2>
      {description && <p className="muted">{description}</p>}
      {children}
    </div>
  );
}

function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>, success?: string) => {
    setBusy(true);
    try {
      await fn();
      if (success) toast(success);
      return true;
    } catch (err) {
      toast((err as Error).message, 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

function Profile() {
  const { me, refresh } = useSession();
  const [name, setName] = useState(me?.user?.name ?? '');
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' });
  const profile = useAction();
  const password = useAction();
  return (
    <>
      <Panel title="Profile">
        <form
          className="settings-form"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void profile.run(async () => {
              await patch('/me', { name });
              await refresh();
            }, 'Profile saved');
          }}
        >
          <label>
            Name
            <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required />
          </label>
          <label>
            Email
            <input value={me?.user?.email ?? ''} readOnly />
          </label>
          <button className="btn primary" disabled={profile.busy}>
            Save profile
          </button>
        </form>
      </Panel>
      <Panel title="Password" description="Changing your password signs you out on every other device.">
        <form
          className="settings-form"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void password.run(async () => {
              await post('/me/password', pw);
              setPw({ currentPassword: '', newPassword: '' });
            }, 'Password changed');
          }}
        >
          <label>
            Current password
            <input type="password" autoComplete="current-password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} required />
          </label>
          <label>
            New password
            <input type="password" autoComplete="new-password" minLength={10} value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} required placeholder="At least 10 characters" />
          </label>
          <button className="btn" disabled={password.busy}>
            Change password
          </button>
        </form>
      </Panel>
    </>
  );
}

function Workspace() {
  const { me, refresh } = useSession();
  const requestUpgrade = useUpgrade();
  const ws = me!.workspace!;
  const [name, setName] = useState(ws.name);
  const [b, setB] = useState({
    company: ws.branding.company ?? '',
    consultantName: ws.branding.consultantName ?? '',
    email: ws.branding.email ?? '',
    dailyRateUsd: ws.branding.dailyRateUsd ?? 0,
    accentColor: ws.branding.accentColor ?? '#1f4e79',
  });
  const action = useAction();
  const brandingLocked = !me?.entitlements?.customBranding;
  return (
    <Panel title="Workspace & proposal defaults" description="New proposals start with these details. Existing proposals keep their own values.">
      <form
        className="settings-form"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void action.run(async () => {
            await patch('/workspace', { name, branding: b });
            await refresh();
          }, 'Workspace saved');
        }}
      >
        <label>
          Workspace name
          <input value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
        <div className="form-grid">
          <label>
            Consultant name
            <input value={b.consultantName} onChange={(e) => setB({ ...b, consultantName: e.target.value })} />
          </label>
          <label>
            Company
            <input value={b.company} onChange={(e) => setB({ ...b, company: e.target.value })} />
          </label>
          <label>
            Contact email
            <input type="email" value={b.email} onChange={(e) => setB({ ...b, email: e.target.value })} />
          </label>
          <label>
            Day rate (USD, 0 hides fees)
            <input type="number" min={0} step={50} value={b.dailyRateUsd} onChange={(e) => setB({ ...b, dailyRateUsd: Number(e.target.value) || 0 })} />
          </label>
          <label>
            Brand colour
            <span className="color-field">
              <input type="color" value={b.accentColor} onChange={(e) => setB({ ...b, accentColor: e.target.value })} />
              {brandingLocked && (
                <button type="button" className="link-btn" onClick={() => requestUpgrade('Custom branding on client links is included in Pro and Team.')}>
                  Shown on client links with Pro
                </button>
              )}
            </span>
          </label>
        </div>
        <button className="btn primary" disabled={action.busy}>
          Save workspace
        </button>
      </form>
    </Panel>
  );
}

interface Member {
  id: string;
  email: string;
  name: string;
  role: Role;
  created_at: string;
}

function Team() {
  const { me, refresh } = useSession();
  const requestUpgrade = useUpgrade();
  const toast = useToast();
  const [data, setData] = useState<{ members: Member[]; invitations: { id: string; email: string; role: Role; expires_at: string }[]; maxMembers: number } | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'member' | 'admin'>('member');
  const [removing, setRemoving] = useState<Member | null>(null);
  const action = useAction();
  const admin = me?.workspace?.role === 'owner' || me?.workspace?.role === 'admin';
  const load = useCallback(async () => setData(await get('/workspace/members')), []);
  useEffect(() => {
    void load();
  }, [load]);

  const invite = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await post('/workspace/invitations', { email, role });
      toast(`Invitation sent to ${email}`);
      setEmail('');
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'plan_limit') requestUpgrade(err.message);
      else toast((err as Error).message, 'error');
    }
  };

  if (!data) return <Spinner />;
  return (
    <>
      <Panel title="Team" description={`${data.members.length} of ${data.maxMembers >= 1000 ? 'unlimited' : data.maxMembers} seats used.`}>
        <ul className="member-list">
          {data.members.map((m) => (
            <li key={m.id}>
              <span className="avatar small" aria-hidden>
                {(m.name || m.email)[0]!.toUpperCase()}
              </span>
              <span className="member-who">
                <strong>{m.name || m.email}</strong>
                <span className="muted small">{m.email}</span>
              </span>
              <span className={`role-pill r-${m.role}`}>{m.role}</span>
              {m.role !== 'owner' && (admin || m.id === me?.user?.id) && (
                <button type="button" className="btn ghost danger" onClick={() => setRemoving(m)}>
                  {m.id === me?.user?.id ? 'Leave' : 'Remove'}
                </button>
              )}
            </li>
          ))}
          {data.invitations.map((i) => (
            <li key={i.id} className="pending">
              <span className="avatar small muted-avatar" aria-hidden>
                ✉
              </span>
              <span className="member-who">
                <strong>{i.email}</strong>
                <span className="muted small">Invitation pending · expires {new Date(i.expires_at).toLocaleDateString()}</span>
              </span>
              <span className={`role-pill r-${i.role}`}>{i.role}</span>
              <button type="button" className="btn ghost" onClick={() => void action.run(async () => { await del(`/workspace/invitations/${i.id}`); await load(); }, 'Invitation revoked')}>
                Revoke
              </button>
            </li>
          ))}
        </ul>
      </Panel>
      {admin && (
        <Panel title="Invite a teammate" description="They get an email with a link that is valid for 7 days.">
          <form className="inline-form" onSubmit={(e) => void invite(e)}>
            <input type="email" placeholder="name@company.com" value={email} onChange={(e) => setEmail(e.target.value)} required aria-label="Email address" />
            <select value={role} onChange={(e) => setRole(e.target.value as 'member' | 'admin')} aria-label="Role">
              <option value="member">Member</option>
              <option value="admin">Admin</option>
            </select>
            <button className="btn primary">Send invite</button>
          </form>
          <p className="muted small">Admins can manage members, billing and workspace settings. Members can create and edit proposals.</p>
        </Panel>
      )}
      {removing && (
        <Confirm
          title={removing.id === me?.user?.id ? 'Leave this workspace?' : `Remove ${removing.name || removing.email}?`}
          message={removing.id === me?.user?.id ? 'You will lose access to its proposals.' : 'They lose access to this workspace immediately. Their proposals stay.'}
          confirmLabel={removing.id === me?.user?.id ? 'Leave workspace' : 'Remove'}
          danger
          busy={action.busy}
          onCancel={() => setRemoving(null)}
          onConfirm={() =>
            void action
              .run(async () => {
                await del(`/workspace/members/${removing.id}`);
                if (removing.id === me?.user?.id) {
                  await refresh();
                  navigate('/app');
                } else await load();
              }, 'Done')
              .finally(() => setRemoving(null))
          }
        />
      )}
    </>
  );
}

function Billing() {
  const { me, refresh } = useSession();
  const loc = useLocation();
  const requestUpgrade = useUpgrade();
  const [info, setInfo] = useState<BillingInfo | null>(null);
  const action = useAction();
  const admin = me?.workspace?.role === 'owner' || me?.workspace?.role === 'admin';
  const checkoutDone = loc.searchParams.get('checkout') === 'success';
  useEffect(() => {
    void get<BillingInfo>('/billing').then(setInfo);
    // Returning from Stripe Checkout: pick up the new plan once the webhook has landed.
    if (checkoutDone) void refresh();
  }, [checkoutDone, refresh]);
  if (!info) return <Spinner />;
  const plan = PLANS[info.plan];
  return (
    <Panel title="Billing" description="Payments are handled securely by Stripe.">
      {checkoutDone && (
        <p className="success-note" role="status">
          Thanks! Your subscription is being activated — it can take a few seconds to appear.
        </p>
      )}
      <div className="billing-plan">
        <div>
          <span className="muted small">Current plan</span>
          <h3>
            {plan.name} {plan.priceMonthly > 0 && <span className="muted">· ${plan.priceMonthly}/month</span>}
          </h3>
          {info.subscription_status && (
            <p className="muted small">
              Status: {info.subscription_status.replace('_', ' ')}
              {info.current_period_end && ` · renews ${new Date(info.current_period_end).toLocaleDateString()}`}
            </p>
          )}
          {info.subscription_status === 'past_due' && <p className="error">Your last payment failed. Update your card in the billing portal to keep paid features.</p>}
        </div>
        <div className="btn-row">
          {info.plan !== 'team' && (
            <button type="button" className="btn primary" onClick={() => requestUpgrade()} disabled={!admin}>
              Upgrade
            </button>
          )}
          {info.has_customer && (
            <button
              type="button"
              className="btn"
              disabled={!admin || action.busy}
              onClick={() =>
                void action.run(async () => {
                  const { url } = await post<{ url: string }>('/billing/portal');
                  window.location.assign(url);
                })
              }
            >
              Manage subscription & invoices
            </button>
          )}
        </div>
      </div>
      {!admin && <p className="muted small">Only owners and admins can change billing.</p>}
    </Panel>
  );
}

function DataPrivacy() {
  const { me, refresh } = useSession();
  const [deleting, setDeleting] = useState(false);
  const [password, setPassword] = useState('');
  const action = useAction();
  return (
    <>
      <Panel title="Export your data" description="Download your profile, workspace memberships and every proposal you created as JSON.">
        <a className="btn" href="/api/account/export" download>
          Download my data
        </a>
      </Panel>
      <Panel title="Delete account" description="Permanently deletes your account. Workspaces you own alone are deleted with all their proposals and client links.">
        <button type="button" className="btn danger-solid" onClick={() => setDeleting(true)}>
          Delete my account
        </button>
      </Panel>
      {deleting && (
        <Confirm
          title="Delete your account?"
          message={`This permanently deletes ${me?.user?.email} and cannot be undone.`}
          confirmLabel="Delete account"
          danger
          busy={action.busy}
          disabled={password.length === 0}
          onCancel={() => setDeleting(false)}
          onConfirm={() =>
            void action.run(async () => {
              await del('/account', { password });
              await refresh();
              navigate('/', { replace: true });
            }, 'Your account has been deleted')
          }
        >
          <label className="confirm-field">
            Confirm with your password
            <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
          </label>
        </Confirm>
      )}
    </>
  );
}

function Audit() {
  const [events, setEvents] = useState<{ action: string; target: string | null; actor: string | null; created_at: string }[] | null>(null);
  useEffect(() => {
    void get<{ events: NonNullable<typeof events> }>('/workspace/audit').then((r) => setEvents(r.events));
  }, []);
  if (!events) return <Spinner />;
  return (
    <Panel title="Audit log" description="The last 100 security-relevant events in this workspace.">
      <table className="audit">
        <thead>
          <tr>
            <th>When</th>
            <th>Who</th>
            <th>Event</th>
          </tr>
        </thead>
        <tbody>
          {events.map((e, i) => (
            <tr key={i}>
              <td title={new Date(e.created_at).toLocaleString()}>{timeAgo(e.created_at)}</td>
              <td>{e.actor ?? '—'}</td>
              <td>
                <code>{e.action}</code>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}
