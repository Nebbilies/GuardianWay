import {
  decodeAbsenceDetail,
  decodeAbsencePage,
  decodeAbsenceReceipt,
  type AbsenceInput,
} from './contracts';

type Transport = (path: string, init?: RequestInit) => Promise<Response>;

const codeMessages: Partial<Record<string, string>> = {
  ABSENCE_TRIP_NOT_FOUND:
    'Không xác định được chuyến phù hợp. Chọn lại ngày hoặc chiều. Nếu vẫn lỗi, liên hệ nhà trường.',
  ABSENCE_TRIP_NOT_PLANNED:
    'Chuyến này không còn nhận báo nghỉ. Liên hệ nhà trường nếu cần hỗ trợ.',
  MANIFEST_HAS_OPERATIONAL_CHANGES:
    'Danh sách chuyến đã thay đổi. Liên hệ nhà trường để xác nhận.',
  MANIFEST_CONCURRENT_CHANGE:
    'Danh sách chuyến đang được cập nhật. Thử gửi lại.',
  INVALID_RESPONSE:
    'Máy chủ trả dữ liệu không hợp lệ. Tải lại để kiểm tra kết quả.',
};

const statusMessages: Partial<Record<number, string>> = {
  400: 'Ngày hoặc chiều nghỉ chưa hợp lệ. Kiểm tra lại thông tin đã chọn.',
  401: 'Phiên đăng nhập đã hết hạn. Đăng nhập lại để tiếp tục.',
  403: 'Bạn không còn quyền thực hiện thao tác này cho học sinh đã chọn.',
  404: 'Không tìm thấy kết quả báo nghỉ.',
  429: 'Bạn thao tác quá nhanh. Thử lại sau ít phút.',
  503: 'Hệ thống tạm ngừng nhận báo nghỉ. Thử lại sau hoặc liên hệ nhà trường.',
};

class AbsenceApiError extends Error {
  readonly uncertain: boolean;

  constructor(status: number, code = '') {
    super(
      codeMessages[code] ??
        statusMessages[status] ??
        'Không tải được thông tin báo nghỉ. Thử lại.',
    );
    this.uncertain = status >= 500 && status !== 503;
  }
}

export function absenceErrorMessage(error: unknown) {
  if (error instanceof AbsenceApiError) return error.message;
  if (
    error &&
    typeof error === 'object' &&
    'status' in error &&
    error.status === 401
  ) {
    return statusMessages[401]!;
  }
  return 'Không kết nối được với máy chủ. Kiểm tra kết nối và thử lại.';
}

export function absenceSubmissionUncertain(error: unknown) {
  if (error instanceof AbsenceApiError) return error.uncertain;
  return !(
    error &&
    typeof error === 'object' &&
    'status' in error &&
    error.status === 401
  );
}

export function createAbsenceApi(transport: Transport) {
  async function request<T>(
    path: string,
    decode: (value: unknown) => T,
    init?: RequestInit,
  ) {
    const response = await transport('/api/absence-requests' + path, init);
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const code =
        body &&
        typeof body === 'object' &&
        'code' in body &&
        typeof body.code === 'string'
          ? body.code
          : '';
      throw new AbsenceApiError(response.status, code);
    }
    try {
      return decode(body);
    } catch {
      throw new AbsenceApiError(502, 'INVALID_RESPONSE');
    }
  }
  return {
    list: (page: number, signal?: AbortSignal) =>
      request(`?page=${page}&limit=10`, decodeAbsencePage, { signal }),
    get: (id: string, signal?: AbortSignal) =>
      request('/' + encodeURIComponent(id), decodeAbsenceDetail, { signal }),
    submit: (input: AbsenceInput, signal?: AbortSignal) =>
      request('', decodeAbsenceReceipt, {
        signal,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      }),
  };
}
