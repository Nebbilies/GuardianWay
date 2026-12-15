import { useCallback, useEffect, useMemo, useState } from 'react';
import { AppState } from 'react-native';

import { apiRequest } from '@/auth/api-client';
import { HttpError } from '@/auth/auth-api';
import { useAuthStore } from '@/auth/auth-store';

import { createDriverTripApi } from './api';
import type { DriverTrip } from './contracts';

export function useDriverApi() {
  const generation = useAuthStore((state) => state.sessionGeneration);
  return useMemo(
    () =>
      createDriverTripApi((path, init) => {
        if (useAuthStore.getState().sessionGeneration !== generation) {
          return Promise.reject(
            new HttpError(401, 'Phiên đăng nhập không hợp lệ'),
          );
        }
        return apiRequest(path, init);
      }),
    [generation],
  );
}

export function useSchoolContext(api: ReturnType<typeof createDriverTripApi>) {
  const [result, setResult] = useState<{ timezone: string } | 'error' | null>(
    null,
  );
  const [request, setRequest] = useState(0);
  const retry = useCallback(() => {
    setResult(null);
    setRequest((value) => value + 1);
  }, []);

  useEffect(() => {
    let active = true;
    api.school().then(
      (school) => {
        if (active) setResult(school);
      },
      () => {
        if (active) setResult('error');
      },
    );
    return () => {
      active = false;
    };
  }, [api, request]);

  return { result, retry };
}

export function useTripClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout>;
    const update = () => {
      clearTimeout(timeout);
      const instant = Date.now();
      setNow(instant);
      timeout = setTimeout(update, 60_000 - (instant % 60_000));
    };
    update();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') update();
    });
    return () => {
      clearTimeout(timeout);
      subscription.remove();
    };
  }, []);
  return now;
}

export const tripStates: Record<
  DriverTrip['status'],
  { label: string; tone: 'neutral' | 'info' | 'success' | 'danger' }
> = {
  PLANNED: { label: 'Đang chuẩn bị', tone: 'neutral' },
  OPEN: { label: 'Đang chạy', tone: 'success' },
  COMPLETED: { label: 'Đã hoàn thành', tone: 'info' },
  CANCELLED: { label: 'Đã hủy', tone: 'danger' },
};

export function tripDirection(direction: DriverTrip['direction']) {
  return direction === 'PICKUP' ? 'Đón học sinh' : 'Trả học sinh';
}
