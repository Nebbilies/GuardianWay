import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { lostTrackingAccess } from './api';

const refreshMs = 15_000;

export function useTrackingRequest<T>(
  read: (signal: AbortSignal) => Promise<T>,
  continuePolling?: (value: T) => boolean,
) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<unknown>();
  const [loading, setLoading] = useState(true);
  const refresh = useRef<() => void>(() => undefined);

  useFocusEffect(
    useCallback(() => {
      let request: AbortController | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let focused = true;
      let active =
        AppState.currentState !== 'background' &&
        AppState.currentState !== 'inactive';

      async function load() {
        if (!focused || !active || request) return;
        clearTimeout(timer);
        const current = new AbortController();
        request = current;
        setLoading(true);
        let repeat = Boolean(continuePolling);
        try {
          const next = await read(current.signal);
          if (current.signal.aborted) return;
          setData(next);
          setError(undefined);
          repeat = continuePolling?.(next) ?? false;
        } catch (failure) {
          if (current.signal.aborted) return;
          if (lostTrackingAccess(failure)) {
            setData(undefined);
            repeat = false;
          }
          setError(failure);
        } finally {
          if (request === current) {
            request = undefined;
            setLoading(false);
            if (repeat && active && focused)
              timer = setTimeout(() => void load(), refreshMs);
          }
        }
      }

      function pause() {
        clearTimeout(timer);
        request?.abort();
        request = undefined;
      }

      refresh.current = () => void load();
      const subscription = AppState.addEventListener('change', (state) => {
        active = state === 'active';
        if (active) void load();
        else pause();
      });
      void load();
      return () => {
        focused = false;
        pause();
        subscription.remove();
        refresh.current = () => undefined;
      };
    }, [read, continuePolling]),
  );

  return { data, error, loading, reload: () => refresh.current() };
}
