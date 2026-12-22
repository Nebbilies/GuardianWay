import { apiRequest } from '@/auth/api-client';
import { createRegistrationApi } from '../registrations/api';
import { withTripRequestTimeout } from '../trips/request-timeout';
import { createStopChangeApi } from './api';

async function withDeadline<T>(
  run: (signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal | null,
) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    return await withTripRequestTimeout(run, controller);
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}

const registrations = createRegistrationApi(apiRequest);
export const stopChangeApi = createStopChangeApi((path, init) =>
  withDeadline((signal) => apiRequest(path, { ...init, signal }), init?.signal),
);
export const loadStudents = (signal: AbortSignal) =>
  withDeadline(registrations.students, signal);
export const loadPoints = (signal: AbortSignal) =>
  withDeadline(
    (requestSignal) =>
      createRegistrationApi((path, init) =>
        apiRequest(path, { ...init, signal: requestSignal }),
      ).servicePoints(),
    signal,
  );
