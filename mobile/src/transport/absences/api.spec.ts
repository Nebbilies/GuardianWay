import { expect, it, vi } from 'vitest';
import { createAbsenceApi, absenceErrorMessage } from './api';
import { absenceInput, decodeAbsencePage } from './contracts';

const id = 'd628493c-3c52-4f6b-94b2-e89683759b11';
const instant = '2026-02-28T23:02:00.000Z';
const input = {
  studentId: id,
  serviceDate: '2028-02-29',
  direction: 'DROPOFF',
} as const;
const receipt = {
  ...input,
  id,
  tripId: id,
  status: 'PENDING_COORDINATOR',
  appliedAt: null,
};

it('validates and sends one civil date and direction without timezone conversion', async () => {
  expect(absenceInput({ ...input, serviceDate: '2026-02-29' })).toBeNull();
  expect(absenceInput({ ...input, serviceDate: '2026-04-31' })).toBeNull();
  expect(
    absenceInput({ ...input, serviceDate: '2026-12-31' })?.serviceDate,
  ).toBe('2026-12-31');
  expect(absenceInput(input)).toEqual(input);
  const send = vi.fn(async (_path: string, _init?: RequestInit) =>
    Response.json(receipt, { status: 201 }),
  );
  const api = createAbsenceApi(send);
  expect(await api.submit(input)).toEqual(receipt);
  expect(send.mock.calls[0]?.[0]).toBe('/api/absence-requests');
  expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toEqual(input);
});

it('distinguishes an empty page from bad data and localizes no-trip feedback', async () => {
  expect(decodeAbsencePage({ data: [], metadata: { nextPage: null } })).toEqual(
    { data: [], nextPage: null },
  );
  expect(() =>
    decodeAbsencePage({ data: [], metadata: { nextPage: '2' } }),
  ).toThrow();
  const send = vi.fn(async () =>
    Response.json({ code: 'ABSENCE_TRIP_NOT_FOUND' }, { status: 409 }),
  );
  const error = await createAbsenceApi(send)
    .submit(input)
    .catch((caught) => caught);
  expect(absenceErrorMessage(error)).toContain('Không xác định được chuyến');
});

it('decodes server time and cancelled related service without changing the saved outcome', () => {
  const row = {
    ...receipt,
    status: 'APPLIED',
    appliedAt: instant,
    submittedAt: instant,
    studentName: 'Học sinh mẫu',
    relatedTrip: { id, status: 'CANCELLED', plannedStartAt: instant },
  };
  expect(decodeAbsencePage({ data: [row], metadata: { nextPage: 2 } })).toEqual(
    { data: [row], nextPage: 2 },
  );
});

it('decodes coordinator clarification and rejection outcomes across submit recovery, detail and history', async () => {
  const clarified = {
    ...receipt,
    status: 'NEEDS_CLARIFICATION' as const,
    appliedAt: null,
  };
  const rejectedDetail = {
    ...receipt,
    status: 'REJECTED' as const,
    appliedAt: null,
    submittedAt: instant,
    processedAt: instant,
    resolutionNote: 'Học sinh đã lên xe theo xác nhận của tài xế',
    relatedTrip: { id, status: 'OPEN' as const, plannedStartAt: instant },
  };
  const historyPage = {
    data: [
      { ...rejectedDetail, studentName: 'Học sinh A' },
      {
        ...clarified,
        submittedAt: instant,
        processedAt: instant,
        resolutionNote: 'Vui lòng gọi lại văn phòng',
        studentName: 'Học sinh B',
        relatedTrip: { id, status: 'OPEN' as const, plannedStartAt: instant },
      },
    ],
    metadata: { nextPage: null },
  };

  const api = createAbsenceApi(async (path, init) => {
    if (init?.method === 'POST')
      return Response.json(clarified, { status: 201 });
    if (path.startsWith('/api/absence-requests?'))
      return Response.json(historyPage, { status: 200 });
    return Response.json(rejectedDetail, { status: 200 });
  });

  expect(await api.submit(input)).toEqual(clarified);
  expect(await api.get(id)).toEqual(rejectedDetail);
  expect(await api.list(1)).toEqual({
    data: historyPage.data,
    nextPage: null,
  });
  expect(() =>
    decodeAbsencePage({
      data: [{ ...rejectedDetail, status: 'UNKNOWN', studentName: 'X' }],
      metadata: { nextPage: null },
    }),
  ).toThrow();
});
