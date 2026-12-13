import { HttpError } from '../../auth/auth-api';
import {
  decodeDriverTripPage,
  decodeDriverTripDetail,
  decodeTripStart,
  startTripRequest,
  type StartTripInput,
} from './contracts';

export class DriverTripApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
  ) {
    super(code);
    this.name = 'DriverTripApiError';
  }
}
export function createDriverTripApi(
  transport: (path: string, init?: RequestInit) => Promise<Response>,
) {
  async function request<T>(
    path: string,
    decode: (input: unknown) => T,
    init?: RequestInit,
  ): Promise<T> {
    let response: Response;
    try {
      response = await transport('/api/bus-trips' + path, init);
    } catch (error) {
      if (error instanceof HttpError && error.status === 401) {
        throw new DriverTripApiError(401, 'AUTHENTICATION_ERROR');
      }
      throw new DriverTripApiError(0, 'NETWORK_ERROR');
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const code =
        body &&
        typeof body === 'object' &&
        'code' in body &&
        typeof body.code === 'string'
          ? body.code
          : 'UNKNOWN_ERROR';
      throw new DriverTripApiError(response.status, code);
    }
    try {
      return decode(body);
    } catch {
      throw new DriverTripApiError(502, 'INVALID_RESPONSE');
    }
  }
  return {
    list: (serviceDate?: string, page = 1, limit = 10) =>
      request(
        '?' +
          (serviceDate
            ? 'serviceDate=' + encodeURIComponent(serviceDate) + '&'
            : '') +
          'page=' +
          page +
          '&limit=' +
          limit,
        decodeDriverTripPage,
      ),
    get: (id: string) =>
      request('/' + encodeURIComponent(id), decodeDriverTripDetail),
    start: (id: string, input: StartTripInput) =>
      request('/' + encodeURIComponent(id) + '/start', decodeTripStart, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(startTripRequest(input)),
      }),
  };
}
