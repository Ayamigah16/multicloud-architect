import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { UNLIMITED } from '../../core/plans';
import { get, post, type Me } from './api';

interface SessionValue {
  me: Me | null;
  loading: boolean;
  /** Set when the API could not be reached (e.g. the static site is served without the server). */
  offline: boolean;
  refresh: () => Promise<Me | null>;
  logout: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const next = await get<Me>('/me');
      setMe(next);
      setOffline(false);
      return next;
    } catch {
      setMe(null);
      setOffline(true);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  const logout = useCallback(async () => {
    try {
      await post('/auth/logout');
    } finally {
      setMe((m) => (m ? { ...m, user: null } : m));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return <SessionContext.Provider value={{ me, loading, offline, refresh, logout }}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside SessionProvider');
  return value;
}

/** Entitlements for the signed-in workspace (everything unlocked when signed out / guest). */
export function useEntitlements() {
  const { me } = useSession();
  return me?.entitlements ?? UNLIMITED;
}
