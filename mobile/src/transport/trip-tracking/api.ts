import { HttpError } from '../../auth/auth-api';
import { RegistrationApiError } from '../registrations/api';
import { withTripRequestTimeout } from '../trips/request-timeout';
import { decodeTrackingDetail, decodeTrackingPage } from './contracts';

export function lostTrackingAccess(error: unknown) {
  return (
    (error instanceof HttpError || error instanceof RegistrationApiError) &&
    [401, 403, 404].includes(error.status)
  );
}

export function createTrackingApi(
  transport: (path: string, init: RequestInit) => Promise<Response>,
) {
  async function read<T>(
    path: string,
    parse: (value: unknown) => T,
    signal: AbortSignal,
  ) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal.aborted) abort();
    signal.addEventListener('abort', abort, { once: true });
    try {
      return await withTripRequestTimeout(async (requestSignal) => {
        const response = await transport(path, { signal: requestSignal });
        if (!response.ok)
          throw new HttpError(response.status, 'Chưa tải được chuyến.');
        return parse(await response.json());
      }, controller);
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }

  return {
    list(studentId: string, date: string, page: number, signal: AbortSignal) {
      const filters = new URLSearchParams({ studentId });
      if (date) filters.set('serviceDate', date);
      if (page > 1) filters.set('page', String(page));
      return read('/api/trip-tracking?' + filters, decodeTrackingPage, signal);
    },
    detail(tripId: string, studentId: string, signal: AbortSignal) {
      const filter = new URLSearchParams({ studentId });
      return read(
        '/api/trip-tracking/' + encodeURIComponent(tripId) + '?' + filter,
        decodeTrackingDetail,
        signal,
      );
    },
  };
}
