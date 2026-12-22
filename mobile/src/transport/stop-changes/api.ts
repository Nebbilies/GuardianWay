import {
  absenceInput,
  type AbsenceDraft,
  type AbsenceInput,
} from '../absences/contracts';
import { parseCivilDate } from '../registrations/draft';
import type { Direction } from '../registrations/contracts';
import { withTripRequestTimeout } from '../trips/request-timeout';

type Transport = (path: string, init?: RequestInit) => Promise<Response>;
type Status = 'PENDING' | 'APPROVED' | 'REJECTED';
type StopChangeInput = AbsenceInput & {
  requestedStopId: string;
  reason?: string;
};
export type StopChangeSubmission = StopChangeInput & { requestId: string };

export async function withDeadline<T>(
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

export function stopChangeInput(
  draft: AbsenceDraft,
  requestedStopId: string,
  note: string,
): StopChangeInput | null {
  const selection = absenceInput(draft);
  const reason = note.trim();
  if (
    !selection ||
    !requestedStopId ||
    reason.length > 1000 ||
    reason.includes('\u0000') ||
    /[\uD800-\uDFFF]/u.test(reason)
  )
    return null;
  return { ...selection, requestedStopId, ...(reason ? { reason } : {}) };
}

function invalid(): never {
  throw new Error('Phản hồi đổi điểm không hợp lệ');
}
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();
}
function string(value: unknown) {
  return typeof value === 'string' ? value : invalid();
}
function instant(value: unknown) {
  const text = string(value);
  return Number.isFinite(Date.parse(text)) ? text : invalid();
}
function id(value: unknown) {
  const text = string(value);
  return /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(text)
    ? text
    : invalid();
}
function stop(value: unknown) {
  const row = object(value);
  return {
    id: id(row.id),
    name: string(row.name),
    address: string(row.address),
    code: string(row.code),
  };
}
export function decodeContext(value: unknown) {
  const row = object(value);
  return {
    tripId: id(row.tripId),
    plannedStartAt: instant(row.plannedStartAt),
    currentStop: stop(row.currentStop),
  };
}
export function decodeStopChange(value: unknown) {
  const row = object(value);
  const student = object(row.student);
  const { direction, status } = row;
  if (
    (direction !== 'PICKUP' && direction !== 'DROPOFF') ||
    (status !== 'PENDING' && status !== 'APPROVED' && status !== 'REJECTED')
  )
    return invalid();
  const serviceDate = string(row.serviceDate);
  if (!parseCivilDate(serviceDate)) return invalid();
  return {
    id: id(row.id),
    serviceDate,
    direction: direction as Direction,
    status: status as Status,
    student: { id: id(student.id), name: string(student.name) },
    fromStop: stop(row.fromStop),
    requestedStop: stop(row.requestedStop),
    submittedAt: instant(row.submittedAt),
    reviewedAt: row.reviewedAt === null ? null : instant(row.reviewedAt),
    reviewNote: row.reviewNote === null ? null : string(row.reviewNote),
  };
}
export type StopChange = ReturnType<typeof decodeStopChange>;
export function decodeStopChangePage(value: unknown) {
  const row = object(value);
  const nextPage = object(row.metadata).nextPage;
  if (
    !Array.isArray(row.data) ||
    (nextPage !== null &&
      (typeof nextPage !== 'number' ||
        !Number.isInteger(nextPage) ||
        nextPage < 1))
  )
    return invalid();
  return { data: row.data.map(decodeStopChange), nextPage };
}

const messages: Record<string, string> = {
  STOP_CHANGE_NO_ELIGIBLE_TRIP:
    'Chưa xác định được chuyến cho ngày và chiều đã chọn.',
  STOP_CHANGE_TRIP_NOT_PLANNED: 'Chuyến đã mở hoặc đã qua hạn đổi điểm.',
  STOP_CHANGE_STUDENT_ABSENT:
    'Học sinh không còn trong danh sách dự kiến đi chuyến này.',
  STOP_CHANGE_ALREADY_PENDING:
    'Đã có yêu cầu chờ duyệt cho lượt này. Mở lịch sử để xem.',
  STOP_CHANGE_REQUEST_ID_CONFLICT:
    'Không thể khôi phục yêu cầu này. Mở lịch sử để kiểm tra.',
  STOP_CHANGE_SAME_STOP: 'Đây là điểm đang áp dụng. Hãy chọn điểm khác.',
  400: 'Kiểm tra lại ngày, chiều và điểm đã chọn.',
  401: 'Phiên đã hết hạn. Đăng nhập lại để tiếp tục.',
  403: 'Bạn không còn quyền thao tác cho học sinh đã chọn.',
  404: 'Không tìm thấy thông tin đổi điểm.',
  503: 'Dịch vụ đổi điểm tạm thời gián đoạn. Thử lại sau.',
};
class StopChangeError extends Error {
  constructor(
    readonly status: number,
    code?: string,
  ) {
    super(
      messages[code ?? ''] ??
        messages[status] ??
        'Chưa tải được thông tin đổi điểm.',
    );
  }
}
export function stopChangeErrorMessage(error: unknown) {
  return error instanceof StopChangeError
    ? error.message
    : 'Kiểm tra kết nối mạng và thử lại.';
}
export function submissionUncertain(error: unknown) {
  return error instanceof StopChangeError
    ? error.status >= 500 && error.status !== 503
    : !(
        error &&
        typeof error === 'object' &&
        'status' in error &&
        error.status === 401
      );
}

export function createStopChangeApi(transport: Transport) {
  async function request<T>(
    suffix: string,
    decode: (value: unknown) => T,
    init?: RequestInit,
  ) {
    return withDeadline(async (signal) => {
      const response = await transport('/api/stop-change-requests' + suffix, {
        ...init,
        signal,
      });
      const body: unknown = await response.json().catch(() => undefined);
      if (!response.ok) {
        const code =
          body &&
          typeof body === 'object' &&
          'code' in body &&
          typeof body.code === 'string'
            ? body.code
            : undefined;
        throw new StopChangeError(response.status, code);
      }
      try {
        return decode(body);
      } catch {
        throw new StopChangeError(502);
      }
    }, init?.signal);
  }
  return {
    context: (query: AbsenceInput, signal?: AbortSignal) =>
      request(
        '/context?' + new URLSearchParams(query).toString(),
        decodeContext,
        { signal },
      ),
    list: (page: number, signal?: AbortSignal) =>
      request('?page=' + page + '&limit=10', decodeStopChangePage, { signal }),
    get: (id: string, signal?: AbortSignal) =>
      request('/' + encodeURIComponent(id), decodeStopChange, { signal }),
    submit: (input: StopChangeSubmission, signal?: AbortSignal) =>
      request('', decodeStopChange, {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      }),
  };
}
