import type {
  Direction,
  LinkedStudent,
  Registration,
  ServicePoint,
} from './contracts';
import {
  RegistrationApiError,
  registrationErrorMessage,
  type RegistrationApi,
} from './api';
import {
  prepareDraft,
  type DraftErrors,
  type RegistrationDraft,
} from './draft';

type SubmitResult =
  | { status: 'invalid'; errors: DraftErrors }
  | { status: 'failed'; message: string }
  | { status: 'busy' }
  | { status: 'submitted'; registration: Registration };
type Snapshot = {
  registrations: Registration[];
  students: LinkedStudent[];
  points: ServicePoint[];
  refreshing: boolean;
  error: string | null;
};

async function readRegistrations(api: RegistrationApi) {
  const rows = new Map<string, Registration>();
  let page: number | null = 1;
  while (page !== null) {
    const result = await api.list(page);
    for (const row of result.data) rows.set(row.id, row);
    page = result.metadata.nextPage;
  }
  return [...rows.values()].sort(
    (a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt),
  );
}
export async function loadRegistrationSession(api: RegistrationApi) {
  const load = async () => {
    const [students, points, registrations] = await Promise.all([
      api.students(),
      api.servicePoints(),
      readRegistrations(api),
    ]);
    return { students, points, registrations };
  };
  let snapshot: Snapshot = {
    ...(await load()),
    refreshing: false,
    error: null,
  };
  const listeners = new Set<() => void>();
  let sending = false;
  let refreshRequest: Promise<void> | null = null;
  function publish(change: Partial<Snapshot>) {
    snapshot = { ...snapshot, ...change };
    listeners.forEach((listener) => listener());
  }
  function refresh(): Promise<void> {
    if (refreshRequest) return refreshRequest;
    if (sending) return Promise.resolve();
    publish({ refreshing: true, error: null });
    refreshRequest = load()
      .then(
        (loaded) => publish({ ...loaded, refreshing: false, error: null }),
        (error) =>
          publish({
            ...(error instanceof RegistrationApiError &&
            (error.status === 401 || error.status === 403)
              ? { registrations: [], students: [], points: [] }
              : {}),
            refreshing: false,
            error: registrationErrorMessage(error),
          }),
      )
      .finally(() => {
        refreshRequest = null;
      });
    return refreshRequest;
  }
  async function submit(draft: RegistrationDraft): Promise<SubmitResult> {
    if (sending) return { status: 'busy' };
    sending = true;
    try {
      if (refreshRequest) await refreshRequest;
      const prepared = prepareDraft(draft);
      if (!prepared.ok) return { status: 'invalid', errors: prepared.errors };
      const student = snapshot.students.find(
        (row) =>
          row.id === draft.studentId &&
          row.canRequest &&
          row.status === 'ACTIVE',
      );
      if (!student)
        return {
          status: 'invalid',
          errors: {
            studentId: 'Bạn không có quyền đăng ký xe cho học sinh này.',
          },
        };
      for (const day of prepared.days) {
        if (
          day.stopId &&
          !snapshot.points.some(
            (point) =>
              point.id === day.stopId &&
              (day.direction === 'PICKUP'
                ? point.allowsPickup
                : point.allowsDropoff),
          )
        )
          return {
            status: 'invalid',
            errors: {
              [day.direction]: 'Chọn điểm phục vụ phù hợp với chiều này.',
            },
          };
      }
      const registration = await api.submit({
        studentId: draft.studentId,
        days: prepared.days.map((day) => ({
          serviceDate: day.serviceDate,
          direction: day.direction,
          requestedStopId: day.stopId || null,
          requestedAddress: day.address,
        })),
      });
      publish({
        registrations: [
          registration,
          ...snapshot.registrations.filter((row) => row.id !== registration.id),
        ],
        error: null,
      });
      return { status: 'submitted', registration };
    } catch (error) {
      if (error instanceof RegistrationApiError && error.status === 403)
        publish({
          registrations: [],
          students: [],
          points: [],
          error: error.message,
        });
      return {
        status: 'failed',
        message:
          error instanceof RegistrationApiError && error.status === 0
            ? 'Không nhận được xác nhận từ máy chủ. Kiểm tra danh sách trước khi gửi lại.'
            : registrationErrorMessage(error),
      };
    } finally {
      sending = false;
    }
  }
  return {
    schoolName: null,
    get students() {
      return snapshot.students.filter(
        (student) => student.canRequest && student.status === 'ACTIVE',
      );
    },
    pointsFor: (direction: Direction) =>
      snapshot.points.filter((point) =>
        direction === 'PICKUP' ? point.allowsPickup : point.allowsDropoff,
      ),
    getSnapshot: () => snapshot,
    find: (id: string) => snapshot.registrations.find((row) => row.id === id),
    get: api.get,
    refresh,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    submit,
  };
}
export type RegistrationSession = Awaited<
  ReturnType<typeof loadRegistrationSession>
>;
