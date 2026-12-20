import { withTripRequestTimeout } from '../trips/request-timeout';
import {
  decodePupils,
  decodeTrips,
  rangeIsValid,
  type Query,
} from './contracts';

export class TripResultsError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export function tripResultMessage(error: unknown) {
  return error instanceof TripResultsError
    ? error.message
    : 'Chưa kết nối được. Kiểm tra mạng rồi thử lại.';
}
export function accessDenied(error: unknown) {
  return (
    error instanceof TripResultsError && [401, 403, 404].includes(error.status)
  );
}
function statusMessage(status: number) {
  if (status === 401) return 'Phiên đã hết hạn. Đăng nhập lại để tiếp tục.';
  if (status === 403 || status === 404)
    return 'Không tìm thấy kết quả hoặc bạn không còn quyền xem.';
  if (status === 400) return 'Kiểm tra lại khoảng ngày và học sinh đã chọn.';
  return 'Chưa tải được kết quả chuyến. Thử tải lại.';
}
export function createTripResultsApi(
  transport: (path: string, init: RequestInit) => Promise<Response>,
) {
  async function request<T>(
    path: string,
    parse: (value: unknown) => T,
    signal: AbortSignal,
  ): Promise<T> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal.aborted) abort();
    signal.addEventListener('abort', abort, { once: true });
    try {
      const response = await withTripRequestTimeout(
        (nextSignal) => transport(path, { signal: nextSignal }),
        controller,
      );
      if (!response.ok)
        throw new TripResultsError(
          response.status,
          statusMessage(response.status),
        );
      try {
        return parse(await response.json());
      } catch {
        throw new TripResultsError(
          502,
          'Máy chủ trả dữ liệu chưa hợp lệ. Thử tải lại.',
        );
      }
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }
  return {
    list(query: Query, signal: AbortSignal) {
      if (!rangeIsValid(query.dateFrom, query.dateTo))
        throw new TripResultsError(400, statusMessage(400));
      const params = new URLSearchParams({
        studentId: query.studentId,
        dateFrom: query.dateFrom,
        dateTo: query.dateTo,
      });
      if (query.direction) params.set('direction', query.direction);
      if (query.tripId) params.set('tripId', query.tripId);
      if (query.page) params.set('page', String(query.page));
      return request('/api/trip-results?' + params, decodeTrips, signal);
    },
    pupil(tripId: string, studentId: string, signal: AbortSignal) {
      return request(
        '/api/trip-results/' +
          encodeURIComponent(tripId) +
          '/students?' +
          new URLSearchParams({ studentId }),
        decodePupils,
        signal,
      );
    },
  };
}
