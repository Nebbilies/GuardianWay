import { apiRequest } from '@/auth/api-client';
import { createRegistrationApi } from '../registrations/api';
import { withTripRequestTimeout } from '../trips/request-timeout';
import { createAbsenceApi } from './api';

async function withRequestDeadline<T>(
  run: (signal: AbortSignal) => Promise<T>,
  callerSignal?: AbortSignal | null,
) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (callerSignal?.aborted) abort();
  callerSignal?.addEventListener('abort', abort, { once: true });
  try {
    return await withTripRequestTimeout(run, controller);
  } finally {
    callerSignal?.removeEventListener('abort', abort);
  }
}

export const absenceApi = createAbsenceApi((path, init = {}) =>
  withRequestDeadline(
    (signal) => apiRequest(path, { ...init, signal }),
    init.signal,
  ),
);
const registrations = createRegistrationApi(apiRequest);
export const loadAbsenceStudents = (signal?: AbortSignal) =>
  withRequestDeadline(registrations.students, signal);
