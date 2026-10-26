import type { Session } from '@supabase/supabase-js';
import { useQueryClient } from '@tanstack/react-query';
import { del, get, set } from 'idb-keyval';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { DataStore } from '../lib/data/types.ts';
import { LocalStore } from '../lib/store/localStore.ts';
import { SupabaseStore } from '../lib/store/supabaseStore.ts';
import { supabase, supabaseConfigured } from '../lib/supabase.ts';
import { readLocal, writeLocal } from '../lib/utils.ts';

export type Mode = 'supabase' | 'local';

interface SessionState {
  ready: boolean;
  mode: Mode | null;
  email: string | null;
  store: DataStore | null;
  /** Bumps whenever the backing store changes so queries refetch. */
  storeKey: string;
  enterLocalMode(): void;
  signOut(): Promise<void>;
}

const Ctx = createContext<SessionState | null>(null);

const localStorageBackend = { get, set, del };

export function SessionProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [localMode, setLocalMode] = useState(() => readLocal('ht:mode', '') === 'local');
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(!supabaseConfigured || localMode);

  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setReady(true);
    });
    const { data } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  const userId = session?.user.id ?? null;
  const store = useMemo<DataStore | null>(() => {
    if (localMode) return new LocalStore(localStorageBackend);
    if (supabase && userId) return new SupabaseStore(supabase, userId);
    return null;
  }, [localMode, userId]);

  const enterLocalMode = useCallback(() => {
    writeLocal('ht:mode', 'local');
    setLocalMode(true);
    setReady(true);
  }, []);

  const signOut = useCallback(async () => {
    writeLocal('ht:mode', null);
    setLocalMode(false);
    if (supabase && session) await supabase.auth.signOut();
    queryClient.clear();
  }, [queryClient, session]);

  const value: SessionState = {
    ready,
    mode: localMode ? 'local' : userId ? 'supabase' : null,
    email: session?.user.email ?? null,
    store,
    storeKey: localMode ? 'local' : (userId ?? 'none'),
    enterLocalMode,
    signOut,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession outside SessionProvider');
  return v;
}

/** The active store; only call inside authenticated routes. */
export function useStore(): DataStore {
  const { store } = useSession();
  if (!store) throw new Error('No data store — user is not signed in');
  return store;
}
