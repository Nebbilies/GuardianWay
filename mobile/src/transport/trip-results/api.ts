import { HttpError } from '../../auth/auth-api';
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
function errorStatus(error: unknown) {
  return error instanceof TripResultsError || error instanceof HttpError
    ? error.status
    : undefined;
}
export function tripResultMessage(error: unknown) {
  if (error instanceof TripResultsError) return error.message;
  if (error instanceof HttpError) return statusMessage(error.status);
  return 'Chưa kết nối được. Kiểm tra mạng rồi thử lại.';
}
export function accessDenied(error: unknown) {
  const status = errorStatus(error);
  return status === 401 || status === 403 || status === 404;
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
      return await withTripRequestTimeout(async (nextSignal) => {
        const response = await transport(path, { signal: nextSignal });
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
      }, controller);
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }
  function list(query: Query, signal: AbortSignal) {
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
  }

  function pupil(tripId: string, studentId: string, signal: AbortSignal) {
    return request(
      '/api/trip-results/' +
        encodeURIComponent(tripId) +
        '/students?' +
        new URLSearchParams({ studentId }),
      decodePupils,
      signal,
    );
  }

  async function summary(
    tripId: string,
    studentId: string,
    date: string,
    signal: AbortSignal,
  ) {
    try {
      const { data } = await list(
        { tripId, studentId, dateFrom: date, dateTo: date },
        signal,
      );
      return {
        trip: data.find((row) => row.id === tripId),
        summaryFailed: false,
      };
    } catch (error) {
      const status = errorStatus(error);
      if (
        signal.aborted ||
        (status !== undefined &&
          status < 500 &&
          status !== 408 &&
          status !== 429)
      ) {
        throw error;
      }
      return { trip: undefined, summaryFailed: true };
    }
  }

  return {
    list,
    pupil,
    summary,
    async detail(
      tripId: string,
      studentId: string,
      date: string,
      signal: AbortSignal,
    ) {
      const [page, tripSummary] = await Promise.all([
        pupil(tripId, studentId, signal),
        date ? summary(tripId, studentId, date, signal) : undefined,
      ]);
      return {
        pupil: page.data.find((row) => row.student.id === studentId),
        trip: tripSummary?.trip,
        summaryFailed: tripSummary?.summaryFailed ?? false,
        zone: page.metadata.schoolTimezone,
      };
    },
  };
}
