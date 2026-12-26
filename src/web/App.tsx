import { Component, useEffect, type ReactNode } from 'react';
import { AppShell } from './components/AppShell';
import { Link, match, navigate, useLocation } from './lib/router';
import { SessionProvider, useSession } from './lib/session';
import { EmptyState, Spinner, ToastProvider } from './lib/ui';
import { ForgotPasswordPage, InvitePage, LoginPage, ResetPasswordPage, SignupPage } from './pages/Auth';
import { DashboardPage } from './pages/Dashboard';
import { EditorPage } from './pages/EditorPage';
import { GuestEditorPage } from './pages/GuestEditor';
import { LandingPage } from './pages/Landing';
import { SettingsPage } from './pages/Settings';

export function App() {
  return (
    <ErrorBoundary>
      <ToastProvider>
        <SessionProvider>
          <Routes />
        </SessionProvider>
      </ToastProvider>
    </ErrorBoundary>
  );
}

function Routes() {
  const loc = useLocation();
  const path = loc.pathname.replace(/\/+$/, '') || '/';
  const { me, loading, offline } = useSession();

  // Without the API (static hosting), the product still works as the local-only editor.
  if (!loading && offline && path !== '/try') return <GuestEditorPage />;

  if (path === '/') return <LandingPage />;
  if (path === '/try') return <GuestEditorPage />;
  if (path === '/login') return <GuestOnly><LoginPage /></GuestOnly>;
  if (path === '/signup') return <GuestOnly><SignupPage /></GuestOnly>;
  if (path === '/forgot-password') return <ForgotPasswordPage />;
  if (path === '/reset-password') return <ResetPasswordPage />;
  if (path === '/invite') return <InvitePage />;

  if (path === '/app' || path.startsWith('/app/')) {
    if (loading) return <Spinner label="Loading your workspace" />;
    if (!me?.user) return <Redirect to={`/login?next=${encodeURIComponent(path + loc.search)}`} />;
    let page: ReactNode = <NotFound />;
    if (path === '/app') page = <DashboardPage />;
    const editor = match('/app/p/:id', path);
    if (editor) page = <EditorPage key={editor.id} id={editor.id!} />;
    const settings = match('/app/settings/:tab?', path);
    if (settings) page = <SettingsPage tab={settings.tab} />;
    return <AppShell>{page}</AppShell>;
  }
  return <NotFound />;
}

function GuestOnly({ children }: { children: ReactNode }) {
  const { me, loading } = useSession();
  if (loading) return <Spinner />;
  if (me?.user) return <Redirect to="/app" />;
  return <>{children}</>;
}

function Redirect({ to }: { to: string }) {
  useEffect(() => navigate(to, { replace: true }), [to]);
  return null;
}

function NotFound() {
  return (
    <main className="page" id="main">
      <EmptyState title="Page not found" action={<Link to="/" className="btn primary">Go home</Link>}>
        The page you were looking for does not exist or has moved.
      </EmptyState>
    </main>
  );
}

/** Last-resort boundary so a rendering bug shows a recoverable message instead of a blank page. */
class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="page" id="main">
        <EmptyState
          title="Something went wrong"
          action={
            <button type="button" className="btn primary" onClick={() => window.location.reload()}>
              Reload the page
            </button>
          }
        >
          Your saved work is safe. Reloading usually fixes this.
        </EmptyState>
      </main>
    );
  }
}
