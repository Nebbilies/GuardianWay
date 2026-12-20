import { apiRequest } from '@/auth/api-client';
import { createRegistrationApi } from '../registrations/api';
import { withTripRequestTimeout } from '../trips/request-timeout';
import { createAbsenceApi } from './api';

async function boundedRequest(path: string, init: RequestInit = {}) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (init.signal?.aborted) abort();
  init.signal?.addEventListener('abort', abort, { once: true });
  try {
    return await withTripRequestTimeout(
      (signal) => apiRequest(path, { ...init, signal }),
      controller,
    );
  } finally {
    init.signal?.removeEventListener('abort', abort);
  }
}

export const absenceApi = createAbsenceApi(boundedRequest);
export const loadAbsenceStudents =
  createRegistrationApi(boundedRequest).students;
