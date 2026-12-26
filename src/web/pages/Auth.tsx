import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, get, post } from '../lib/api';
import { Link, navigate, useLocation, useTitle } from '../lib/router';
import { useSession } from '../lib/session';
import { Spinner, useToast } from '../lib/ui';

export function AuthLayout({ title, subtitle, children, footer }: { title: string; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  useTitle(title);
  return (
    <div className="auth-page">
      <Link to="/" className="auth-brand">
        <span className="logo" aria-hidden>
          ◆
        </span>
        Multicloud Architect
      </Link>
      <main className="auth-card" id="main">
        <h1>{title}</h1>
        {subtitle && <p className="auth-sub">{subtitle}</p>}
        {children}
      </main>
      {footer && <p className="auth-footer">{footer}</p>}
    </div>
  );
}

function Field({ label, error, ...input }: { label: string; error?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className={`auth-field${error ? ' invalid' : ''}`}>
      <span>{label}</span>
      <input {...input} aria-invalid={Boolean(error)} />
      {error && <small className="error">{error}</small>}
    </label>
  );
}

/** Shared submit handling: busy state, API errors mapped to a message and per-field errors. */
function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setFieldErrors({});
    try {
      await fn();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'validation_failed' && Array.isArray(err.details)) {
        setFieldErrors(Object.fromEntries((err.details as { path: string; message: string }[]).map((d) => [d.path, d.message])));
      }
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, fieldErrors, run };
}

/** Post-login destination: same-site paths only (never `//host` or absolute URLs, to avoid open redirects). */
export const safeNext = (next: string | null) => (next && /^\/(?!\/)[^\\]*$/.test(next) ? next : '/app');

export function LoginPage() {
  const loc = useLocation();
  const { refresh } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { busy, error, run } = useSubmit();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await post('/auth/login', { email, password });
      await refresh();
      navigate(safeNext(loc.searchParams.get('next')), { replace: true });
    });
  };
  return (
    <AuthLayout title="Welcome back" subtitle="Sign in to your proposals." footer={<>New here? <Link to="/signup">Create an account</Link></>}>
      <form onSubmit={submit} noValidate>
        {error && <div className="form-error" role="alert">{error}</div>}
        <Field label="Email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
        <Field label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <button className="btn primary block" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <p className="auth-aside">
          <Link to="/forgot-password">Forgot your password?</Link>
        </p>
      </form>
    </AuthLayout>
  );
}

export function SignupPage() {
  const loc = useLocation();
  const { refresh } = useSession();
  const inviteToken = loc.searchParams.get('invite') ?? undefined;
  const [invite, setInvite] = useState<{ email: string; workspace: string } | null>(null);
  const [form, setForm] = useState({ name: '', email: '', password: '', workspaceName: '' });
  const { busy, error, fieldErrors, run } = useSubmit();

  useEffect(() => {
    if (!inviteToken) return;
    get<{ email: string; workspace: string }>(`/invitations/${encodeURIComponent(inviteToken)}`)
      .then((i) => {
        setInvite(i);
        setForm((f) => ({ ...f, email: i.email }));
      })
      .catch(() => setInvite(null));
  }, [inviteToken]);

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await post('/auth/signup', { ...form, workspaceName: form.workspaceName || undefined, inviteToken });
      await refresh();
      navigate('/app', { replace: true });
    });
  };
  return (
    <AuthLayout
      title={invite ? `Join ${invite.workspace}` : 'Create your account'}
      subtitle={invite ? 'Create an account to accept the invitation.' : 'Free for your first three proposals every month. No card required.'}
      footer={<>Already have an account? <Link to={inviteToken ? `/login?next=${encodeURIComponent(`/invite?token=${inviteToken}`)}` : '/login'}>Sign in</Link></>}
    >
      <form onSubmit={submit} noValidate>
        {error && <div className="form-error" role="alert">{error}</div>}
        <Field label="Your name" autoComplete="name" required value={form.name} onChange={set('name')} error={fieldErrors.name} autoFocus />
        <Field label="Work email" type="email" autoComplete="email" required value={form.email} onChange={set('email')} error={fieldErrors.email} readOnly={Boolean(invite)} />
        <Field label="Password" type="password" autoComplete="new-password" required minLength={10} value={form.password} onChange={set('password')} error={fieldErrors.password} placeholder="At least 10 characters" />
        {!invite && (
          <Field label="Company or workspace name (optional)" autoComplete="organization" value={form.workspaceName} onChange={set('workspaceName')} placeholder="e.g. Lee Cloud Advisory" />
        )}
        <button className="btn primary block" disabled={busy}>
          {busy ? 'Creating account…' : invite ? 'Create account and join' : 'Create account'}
        </button>
      </form>
    </AuthLayout>
  );
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const { busy, error, run } = useSubmit();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await post('/auth/forgot-password', { email });
      setSent(true);
    });
  };
  return (
    <AuthLayout title="Reset your password" footer={<Link to="/login">Back to sign in</Link>}>
      {sent ? (
        <p className="auth-success" role="status">
          If an account exists for <strong>{email}</strong>, a reset link is on its way. It expires in one hour.
        </p>
      ) : (
        <form onSubmit={submit} noValidate>
          <p className="auth-sub">Enter your email and we will send you a reset link.</p>
          {error && <div className="form-error" role="alert">{error}</div>}
          <Field label="Email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
          <button className="btn primary block" disabled={busy}>
            {busy ? 'Sending…' : 'Send reset link'}
          </button>
        </form>
      )}
    </AuthLayout>
  );
}

export function ResetPasswordPage() {
  const loc = useLocation();
  const token = loc.searchParams.get('token') ?? '';
  const [password, setPassword] = useState('');
  const toast = useToast();
  const { busy, error, fieldErrors, run } = useSubmit();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await post('/auth/reset-password', { token, password });
      toast('Password updated. Sign in with your new password.');
      navigate('/login', { replace: true });
    });
  };
  return (
    <AuthLayout title="Choose a new password" footer={<Link to="/login">Back to sign in</Link>}>
      <form onSubmit={submit} noValidate>
        {error && <div className="form-error" role="alert">{error}</div>}
        <Field label="New password" type="password" autoComplete="new-password" minLength={10} required value={password} onChange={(e) => setPassword(e.target.value)} error={fieldErrors.password} autoFocus placeholder="At least 10 characters" />
        <button className="btn primary block" disabled={busy || !token}>
          {busy ? 'Saving…' : 'Update password'}
        </button>
      </form>
    </AuthLayout>
  );
}

export function InvitePage() {
  const loc = useLocation();
  const token = loc.searchParams.get('token') ?? '';
  const { me, loading, refresh } = useSession();
  const [invite, setInvite] = useState<{ email: string; workspace: string } | null | 'invalid'>(null);
  const { busy, error, run } = useSubmit();

  useEffect(() => {
    get<{ email: string; workspace: string }>(`/invitations/${encodeURIComponent(token)}`)
      .then(setInvite)
      .catch(() => setInvite('invalid'));
  }, [token]);

  if (loading || invite === null) {
    return (
      <AuthLayout title="Invitation">
        <Spinner />
      </AuthLayout>
    );
  }
  if (invite === 'invalid') {
    return (
      <AuthLayout title="Invitation unavailable" footer={<Link to="/">Go to the home page</Link>}>
        <p className="auth-sub">This invitation is invalid or has expired. Ask whoever invited you to send a new one.</p>
      </AuthLayout>
    );
  }
  if (!me?.user) {
    return (
      <AuthLayout title={`Join ${invite.workspace}`} subtitle={`You were invited as ${invite.email}.`}>
        <Link to={`/signup?invite=${encodeURIComponent(token)}`} className="btn primary block">
          Create an account
        </Link>
        <p className="auth-aside">
          Already have one? <Link to={`/login?next=${encodeURIComponent(`/invite?token=${token}`)}`}>Sign in to accept</Link>
        </p>
      </AuthLayout>
    );
  }
  return (
    <AuthLayout title={`Join ${invite.workspace}`} subtitle={`Signed in as ${me.user.email}.`}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <button
        className="btn primary block"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            await post('/invitations/accept', { token });
            await refresh();
            navigate('/app', { replace: true });
          })
        }
      >
        {busy ? 'Joining…' : `Accept and open ${invite.workspace}`}
      </button>
    </AuthLayout>
  );
}
