import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useAuthStore } from '@/auth/auth-store';
import { apiRequest } from '@/auth/api-client';
import {
  createRegistrationApi,
  RegistrationApiError,
  registrationErrorMessage,
} from './api';
import { loadRegistrationSession, type RegistrationSession } from './session';

type SessionState = (
  | { ready: RegistrationSession; error?: never }
  | { error: string; ready?: never }
) & { retry: () => void };
const RegistrationContext = createContext<SessionState | null>(null);
const subscribeEmpty = () => () => {};
const snapshotEmpty = () => null;

export function useRegistrationAccess() {
  return useAuthStore(
    (state) => state.status === 'signedIn' && state.user?.role === 'PARENT',
  );
}
export function RegistrationProvider({ children }: { children: ReactNode }) {
  const enabled = useRegistrationAccess();
  const id = useAuthStore((state) => state.user?.id);
  const schoolId = useAuthStore((state) => state.user?.schoolId ?? null);
  const key = enabled && id && schoolId ? JSON.stringify([schoolId, id]) : null;
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const [loaded, setLoaded] = useState<{
    key: string | null;
    value: SessionState | null;
  }>({ key: null, value: null });
  if (loaded.key !== key) setLoaded({ key, value: null });
  useEffect(() => {
    if (!key) return;
    let active = true;
    const assertScope = () => {
      const state = useAuthStore.getState();
      if (
        state.status !== 'signedIn' ||
        state.user?.role !== 'PARENT' ||
        state.user.id !== id ||
        state.user.schoolId !== schoolId
      )
        throw new RegistrationApiError(401, 'AUTHENTICATION_ERROR');
    };
    const api = createRegistrationApi(async (path, init) => {
      assertScope();
      const response = await apiRequest(path, init);
      assertScope();
      return response;
    });
    void loadRegistrationSession(api).then(
      (ready) => {
        if (active) setLoaded({ key, value: { ready, retry } });
      },
      (error) => {
        if (active)
          setLoaded({
            key,
            value: { error: registrationErrorMessage(error), retry },
          });
      },
    );
    return () => {
      active = false;
    };
  }, [attempt, id, key, retry, schoolId]);
  return (
    <RegistrationContext.Provider
      value={loaded.key === key ? loaded.value : null}
    >
      {children}
    </RegistrationContext.Provider>
  );
}
export function useRegistrationSession() {
  const state = useContext(RegistrationContext);
  useSyncExternalStore<ReturnType<RegistrationSession['getSnapshot']> | null>(
    state?.ready?.subscribe ?? subscribeEmpty,
    state?.ready?.getSnapshot ?? snapshotEmpty,
    snapshotEmpty,
  );
  return state;
}
