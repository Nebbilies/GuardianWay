import {
  decodeLinkedStudents,
  decodeRegistration,
  decodeRegistrationPage,
  decodeServicePoints,
  type RegistrationInput,
} from './contracts';

export type RegistrationTransport = (
  path: string,
  init?: RequestInit,
) => Promise<Response>;
export class RegistrationApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(
      status === 0
        ? 'Không thể kết nối máy chủ. Kiểm tra kết nối rồi thử lại.'
        : status === 401
          ? 'Phiên đăng nhập đã hết hạn. Đăng nhập lại để tiếp tục.'
          : status === 403
            ? 'Bạn không còn quyền truy cập hoặc đăng ký cho học sinh này. Liên hệ nhà trường để kiểm tra.'
            : status === 404
              ? 'Không tìm thấy đăng ký hoặc bạn không còn quyền xem.'
              : status === 400
                ? 'Dữ liệu chưa hợp lệ. Kiểm tra ngày, chiều, địa chỉ và điểm đã chọn.'
                : status === 429
                  ? 'Bạn thao tác quá nhanh. Vui lòng thử lại sau.'
                  : code === 'INVALID_RESPONSE'
                    ? 'Phản hồi từ máy chủ chưa hợp lệ. Tải lại để kiểm tra kết quả.'
                    : 'Không thể tải hoặc lưu đăng ký xe. Vui lòng thử lại.',
    );
    this.name = 'RegistrationApiError';
  }
}
export function registrationErrorMessage(error: unknown) {
  return error instanceof RegistrationApiError
    ? error.message
    : 'Không thể kết nối máy chủ. Kiểm tra kết nối rồi thử lại.';
}
export function createRegistrationApi(transport: RegistrationTransport) {
  async function request<T>(
    path: string,
    decode: (value: unknown) => T,
    init?: RequestInit,
  ): Promise<T> {
    let response: Response;
    try {
      response = await transport('/api/service-registrations' + path, init);
    } catch (error) {
      if (error instanceof RegistrationApiError) throw error;
      const status =
        error &&
        typeof error === 'object' &&
        'status' in error &&
        typeof error.status === 'number'
          ? error.status
          : 0;
      throw new RegistrationApiError(
        status,
        status === 401 ? 'AUTHENTICATION_ERROR' : 'NETWORK_ERROR',
      );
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
      throw new RegistrationApiError(response.status, code);
    }
    try {
      return decode(body);
    } catch {
      throw new RegistrationApiError(502, 'INVALID_RESPONSE');
    }
  }
  return {
    students: (signal?: AbortSignal) =>
      request('/students', decodeLinkedStudents, { signal }),
    servicePoints: () => request('/service-points', decodeServicePoints),
    list: (page = 1) =>
      request('?page=' + page + '&limit=100', decodeRegistrationPage),
    get: (id: string) =>
      request('/' + encodeURIComponent(id), decodeRegistration),
    submit: (input: RegistrationInput) =>
      request('', decodeRegistration, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      }),
  };
}
export type RegistrationApi = ReturnType<typeof createRegistrationApi>;
