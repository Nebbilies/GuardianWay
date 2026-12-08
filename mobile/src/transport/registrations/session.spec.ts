import { describe, expect, it, vi } from 'vitest';
import { createDraft } from './draft';
import { createRegistrationApi } from './api';
import { loadRegistrationSession } from './session';
import type {
  LinkedStudent,
  Registration,
  RegistrationInput,
  ServicePoint,
} from './contracts';

const uid = (n: number) =>
  '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const student: LinkedStudent = {
  id: uid(1),
  code: 'HS01',
  name: 'An',
  classLabel: '5A',
  status: 'ACTIVE',
  canRequest: true,
  canTrack: true,
};
const point: ServicePoint = {
  id: uid(2),
  code: 'BEN',
  name: 'Bến An',
  address: '12 Đường Bến',
  allowsPickup: true,
  allowsDropoff: true,
};
const initial: Registration = {
  id: uid(3),
  student,
  submittedAt: '2026-12-01T00:00:00Z',
  submittedBy: 'Phụ huynh',
  review: null,
  reviewNote: null,
  status: 'PENDING',
  days: [
    {
      id: uid(4),
      serviceDate: '2030-01-07',
      direction: 'PICKUP',
      requestedStop: point,
      requestedAddress: null,
      approvedStop: null,
    },
  ],
};
function server({
  students = [student],
  submitStatus = () => 201,
  paginate = false,
}: {
  students?: LinkedStudent[];
  submitStatus?: () => number;
  paginate?: boolean;
} = {}) {
  const rows = [structuredClone(initial)];
  const transport = vi.fn(async (path: string, init?: RequestInit) => {
    if (path.endsWith('/students')) return Response.json({ data: students });
    if (path.endsWith('/service-points'))
      return Response.json({
        data: [
          point,
          { ...point, id: uid(9), code: 'CV', allowsPickup: false },
        ],
      });
    if (init?.method === 'POST') {
      const status = submitStatus();
      if (status !== 201)
        return Response.json(
          {
            code:
              status === 403 ? 'AUTHORIZATION_ERROR' : 'SERVICE_UNAVAILABLE',
          },
          { status },
        );
      const body = JSON.parse(String(init.body)) as RegistrationInput;
      const row: Registration = {
        ...initial,
        id: uid(10),
        student: students.find((row) => row.id === body.studentId)!,
        days: body.days.map((day, index) => ({
          ...day,
          id: uid(20 + index),
          requestedStop: day.requestedStopId ? point : null,
          approvedStop: null,
        })),
        submittedAt: '2030-01-01T00:00:00Z',
      };
      rows.unshift(row);
      return Response.json(row, { status: 201 });
    }
    if (path.includes('?')) {
      const page = new URL('http://api.test' + path).searchParams.get('page');
      return Response.json({
        data: paginate && page === '1' ? [] : rows,
        metadata: {
          currentPage: Number(page),
          nextPage: paginate && page === '1' ? 2 : null,
        },
      });
    }
    const row = rows.find((row) => path.endsWith('/' + row.id));
    return row
      ? Response.json(row)
      : Response.json({ code: 'NOT_FOUND' }, { status: 404 });
  });
  return { api: createRegistrationApi(transport), transport, rows };
}
function draft() {
  return {
    ...createDraft(),
    studentId: student.id,
    startDate: '2030-01-07',
    endDate: '2030-01-07',
    directions: ['PICKUP' as const, 'DROPOFF' as const],
    points: {
      PICKUP: { stopId: point.id, address: '  Bên trái cổng  ' },
      DROPOFF: { stopId: point.id, address: '' },
    },
  };
}
describe('live parent registration session', () => {
  it('reads linked children, direction-compatible points and every backend list page', async () => {
    const data = server({
      students: [student, { ...student, id: uid(8), canRequest: false }],
      paginate: true,
    });
    const session = await loadRegistrationSession(data.api);
    expect(session.students.map((row) => row.id)).toEqual([student.id]);
    expect(session.getSnapshot().registrations).toHaveLength(1);
    expect(session.pointsFor('PICKUP').map((row) => row.code)).toEqual(['BEN']);
    expect(session.pointsFor('DROPOFF')).toHaveLength(2);
    expect(data.transport.mock.calls.map(([path]) => path)).toContain(
      '/api/service-registrations?page=2&limit=100',
    );
  });
  it('submits exact BL-061 fields and uses only the persisted response', async () => {
    const data = server(),
      session = await loadRegistrationSession(data.api),
      listener = vi.fn();
    session.subscribe(listener);
    const result = await session.submit(draft());
    expect(result.status).toBe('submitted');
    const post = data.transport.mock.calls.find(
      ([, init]) => init?.method === 'POST',
    )!;
    expect(post[0]).toBe('/api/service-registrations');
    expect(JSON.parse(String(post[1]!.body))).toEqual({
      studentId: student.id,
      days: [
        {
          serviceDate: '2030-01-07',
          direction: 'PICKUP',
          requestedStopId: point.id,
          requestedAddress: 'Bên trái cổng',
        },
        {
          serviceDate: '2030-01-07',
          direction: 'DROPOFF',
          requestedStopId: point.id,
          requestedAddress: null,
        },
      ],
    });
    expect(listener).toHaveBeenCalledOnce();
    expect(session.getSnapshot().registrations[0].id).toBe(uid(10));
    const restored = await loadRegistrationSession(data.api);
    expect(restored.find(uid(10))).toEqual(session.find(uid(10)));
  });
  it('keeps the draft and saved list intact on failure and prevents concurrent submissions', async () => {
    let fail = true;
    const data = server({ submitStatus: () => (fail ? 503 : 201) }),
      session = await loadRegistrationSession(data.api);
    const before = session.getSnapshot(),
      input = draft(),
      original = structuredClone(input);
    expect(await session.submit(input)).toMatchObject({
      status: 'failed',
      message: expect.any(String),
    });
    expect(session.getSnapshot()).toBe(before);
    expect(input).toEqual(original);
    fail = false;
    const results = await Promise.all([
      session.submit(input),
      session.submit(input),
    ]);
    expect(results.map((row) => row.status)).toEqual(['submitted', 'busy']);
    expect(session.getSnapshot().registrations).toHaveLength(2);
  });
  it('allows reading for guardians without request rights and rejects invalid assignments before posting', async () => {
    const readOnly = server({ students: [{ ...student, canRequest: false }] });
    const session = await loadRegistrationSession(readOnly.api);
    expect(session.getSnapshot().registrations).toHaveLength(1);
    expect(await session.submit(draft())).toMatchObject({
      status: 'invalid',
      errors: { studentId: expect.any(String) },
    });
    expect(
      readOnly.transport.mock.calls.some(([, init]) => init?.method === 'POST'),
    ).toBe(false);
    const data = server(),
      writable = await loadRegistrationSession(data.api),
      input = draft();
    input.points.PICKUP.stopId = uid(9);
    expect(await writable.submit(input)).toMatchObject({
      status: 'invalid',
      errors: { PICKUP: expect.any(String) },
    });
  });
  it('supports an address-only request and shows the address returned by the backend', async () => {
    const data = server(),
      session = await loadRegistrationSession(data.api),
      input = draft();
    input.points.PICKUP.stopId = '';
    expect(await session.submit(input)).toMatchObject({
      status: 'submitted',
      registration: {
        days: [
          { requestedStop: null, requestedAddress: 'Bên trái cổng' },
          { requestedStop: expect.any(Object) },
        ],
      },
    });
    input.points.PICKUP.address = 'x'.repeat(501);
    expect(await session.submit(input)).toMatchObject({
      status: 'invalid',
      errors: { PICKUP: expect.any(String) },
    });
  });
  it('refreshes the persisted review status and loads details directly from the API', async () => {
    const data = server(),
      session = await loadRegistrationSession(data.api);
    data.rows[0].status = 'APPROVED';
    data.rows[0].review = {
      reviewer: 'Điều phối',
      reviewedAt: '2026-12-02T00:00:00Z',
    };
    await session.refresh();
    expect(session.find(initial.id)?.status).toBe('APPROVED');
    expect(await session.get(initial.id)).toMatchObject({ status: 'APPROVED' });
    await expect(session.get(uid(999))).rejects.toMatchObject({ status: 404 });
  });
  it('clears cached registration data when the backend revokes access', async () => {
    const data = server({ submitStatus: () => 403 }),
      session = await loadRegistrationSession(data.api);
    expect(await session.submit(draft())).toMatchObject({ status: 'failed' });
    expect(session.getSnapshot()).toMatchObject({
      registrations: [],
      students: [],
      points: [],
      error: expect.any(String),
    });
  });
  it('rejects malformed successful responses and HTTP failures without creating local records', async () => {
    const broken = createRegistrationApi(async () =>
      Response.json({ data: 'invalid' }),
    );
    await expect(loadRegistrationSession(broken)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
      status: 502,
    });
  });
});
