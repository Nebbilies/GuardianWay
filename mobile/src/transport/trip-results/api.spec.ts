import { afterEach, expect, it, vi } from 'vitest';
import { HttpError } from '../../auth/auth-api';
import { accessDenied, createTripResultsApi } from './api';

const tripId = 'b1d2b7ac-c196-4842-86aa-85a2c80b3982';
const studentId = '20cc3c1d-79a3-4ace-afe5-3c60bf6538f0';
const date = '2026-09-08';
const query = { tripId, studentId, dateFrom: date, dateTo: date };
const metadata = {
  currentPage: 1,
  nextPage: null,
  schoolTimezone: 'Asia/Ho_Chi_Minh',
};
const pupil = {
  student: { id: studentId, name: 'Học sinh mẫu' },
  plan: null,
  attendanceStatus: 'ALIGHTED',
  disposition: 'NONE',
  hasOutsideManifestObservation: false,
  updatedAt: null,
  evidence: null,
};
const trip = {
  id: tripId,
  serviceDate: date,
  direction: 'PICKUP',
  status: 'COMPLETED',
  plannedStartAt: '2026-09-08T00:00:00.000Z',
  plannedVehicleCode: 'BUS001',
  startedAt: null,
  completedAt: null,
  cancelledAt: null,
};

afterEach(() => {
  vi.useRealTimers();
});

it('times out a trip result whose headers arrive before a stalled JSON body', async () => {
  vi.useFakeTimers();
  const response = new Response();
  const readBody = vi
    .spyOn(response, 'json')
    .mockReturnValue(new Promise(() => {}));
  const transport = vi.fn(
    async (_path: string, _init: RequestInit) => response,
  );
  const settled = vi.fn();

  void createTripResultsApi(transport)
    .list(query, new AbortController().signal)
    .then(settled, settled);

  await vi.advanceTimersByTimeAsync(14_999);
  expect(readBody).toHaveBeenCalledOnce();
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(settled).toHaveBeenCalledWith(expect.any(Error));
  expect(transport.mock.calls[0][1].signal?.aborted).toBe(true);
});

it('keeps the pupil result on summary 503 and can retry the summary alone', async () => {
  const loadSummary = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({ data: [{ ...trip, assignments: null }], metadata }),
    );
  const loadPupil = vi.fn(async () =>
    Response.json({ data: [pupil], metadata }),
  );
  const api = createTripResultsApi((path) =>
    path.includes('/students?') ? loadPupil() : loadSummary(),
  );
  const { signal } = new AbortController();

  await expect(api.detail(tripId, studentId, date, signal)).resolves.toEqual({
    pupil,
    trip: undefined,
    zone: metadata.schoolTimezone,
    summaryFailed: true,
  });
  await expect(api.summary(tripId, studentId, date, signal)).resolves.toEqual({
    trip,
    summaryFailed: false,
  });
  expect(loadPupil).toHaveBeenCalledOnce();
  expect(loadSummary).toHaveBeenCalledTimes(2);
});

it.each([401, 403, 404])(
  'does not expose pupil data when the summary denies access with %s',
  async (status) => {
    const api = createTripResultsApi(async (path) =>
      path.includes('/students?')
        ? Response.json({ data: [pupil], metadata })
        : new Response(null, { status }),
    );
    const outcome = await api
      .detail(tripId, studentId, date, new AbortController().signal)
      .catch((error: unknown) => error);

    expect(outcome).toMatchObject({ status });
    expect(accessDenied(outcome)).toBe(true);
  },
);

it('classifies an authentication error from the transport as a denial during summary retry', async () => {
  const denied = new HttpError(401, 'Phiên đăng nhập không hợp lệ');
  const api = createTripResultsApi(async () => {
    throw denied;
  });

  await expect(
    api.summary(tripId, studentId, date, new AbortController().signal),
  ).rejects.toBe(denied);
  expect(accessDenied(denied)).toBe(true);
});
