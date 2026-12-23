import { randomUUID } from 'expo-crypto';
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  type ReactNode,
} from 'react';
import { AppState } from 'react-native';
import { useAuthStore } from '@/auth/auth-store';
import { tripCompletionSession, useDriverApi } from './driver-context';
import { gpsPlatform } from './gps-platform';
import { createGpsTracking } from './gps-tracking';

type Tracking = ReturnType<typeof createGpsTracking>;
const DriverGps = createContext<Tracking | null>(null);
const monotonicNow = () => performance.now();

export function useDriverGps() {
  const tracking = useContext(DriverGps);
  if (!tracking) throw new Error('DriverGpsProvider is missing');
  return tracking;
}

export function DriverGpsProvider({ children }: { children: ReactNode }) {
  const api = useDriverApi();
  const enabled = useAuthStore(
    (state) => state.status === 'signedIn' && state.user?.role === 'DRIVER',
  );
  const tracking = useMemo(
    () =>
      createGpsTracking({
        ...gpsPlatform,
        read: api.get,
        completion: (id) => tripCompletionSession.store.getState()[id]?.kind,
        send: api.gps,
        uuid: randomUUID,
        wallTime: Date.now,
        clock: monotonicNow,
      }),
    [api],
  );

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let foreground = false;
    let networkVersion = 0;
    let appStateVersion = 0;
    const updateNetwork = (online: boolean) => {
      networkVersion++;
      tracking.setOnline(online);
    };
    const onAppState = (state: typeof AppState.currentState) => {
      const appVersion = ++appStateVersion;
      foreground = state === 'active';
      if (!foreground) {
        tracking.setForeground(false);
        return;
      }
      const version = ++networkVersion;
      void gpsPlatform
        .online()
        .catch(() => false)
        .then((online) => {
          if (!active || appVersion !== appStateVersion) return;
          if (version === networkVersion) tracking.setOnline(online);
          tracking.setForeground(true);
        });
    };
    const network = gpsPlatform.onNetworkChange(updateNetwork);
    const appState = AppState.addEventListener('change', onAppState);
    const unsubscribe = tripCompletionSession.store.subscribe(
      (state, previous) => {
        const id = tracking.store.getState().tripId;
        if (id && state[id] !== previous[id]) tracking.syncCompletion();
      },
    );
    const unsubscribeAuth = useAuthStore.subscribe((state, previous) => {
      if (state.sessionGeneration !== previous.sessionGeneration)
        tracking.clear();
    });
    onAppState(AppState.currentState);
    return () => {
      active = false;
      network.remove();
      appState.remove();
      unsubscribe();
      unsubscribeAuth();
      tracking.setForeground(false);
      tracking.clear();
    };
  }, [enabled, tracking]);

  return <DriverGps.Provider value={tracking}>{children}</DriverGps.Provider>;
}
