import { expect, it, vi } from 'vitest';

import { createDriverTripApi, DriverTripApiError } from './api';
import {
  completionReviewKey,
  createTripCompletionSession,
} from './trip-completion-session';

const tripId = '10000000-0000-4000-8000-000000000001';
const assignmentId = '20000000-0000-4000-8000-000000000001';
const vehicleId = '30000000-0000-4000-8000-000000000001';
const at = '2026-12-19T00:00:00Z';
const preview = {
  trip: {
    id: tripId,
    direction: 'PICKUP' as const,
    serviceDate: '2026-12-19',
    status: 'OPEN' as const,
    dataVersion: 4,
    startedAt: at,
  },
  assignment: { id: assignmentId, driverId: assignmentId, vehicleId },
  vehiclesToCheck: [
    { id: vehicleId, code: 'XE-01', plateNumber: '51B-123.45' },
  ],
  students: [],
  summary: {
    reconciledCount: 0,
    onBoardCount: 0,
    reviewRequiredCount: 0,
    readyForVehicleCheck: true,
    vehicleCheckConfirmed: false as const,
  },
};
const receipt = {
  trip: {
    id: tripId,
    direction: 'PICKUP' as const,
    status: 'COMPLETED' as const,
    dataVersion: 5,
    completedAt: at,
  },
  reconciliation: {
    id: assignmentId,
    evaluatedDataVersion: 4,
    reconciledCount: 0,
    vehicleCheckConfirmedAt: at,
    vehicleIds: [vehicleId],
    result: 'ELIGIBLE' as const,
  },
};

it('reads an open preview with unresolved off-roster evidence and a legacy receipt', async () => {
  const blocked = {
    ...preview,
    students: [
      {
        student: {
          id: tripId,
          name: 'Học sinh ngoài danh sách',
          code: 'HS-01',
        },
        tripPassengerId: null,
        attendanceStatus: 'ON_BOARD',
        movements: [{ kind: 'BOARD', occurredAt: at }],
        blockingCode: 'TRIP_STUDENTS_ON_BOARD',
      },
    ],
    summary: {
      ...preview.summary,
      onBoardCount: 1,
      readyForVehicleCheck: false,
    },
  };
  const legacy = {
    ...receipt,
    reconciliation: { ...receipt.reconciliation, evaluatedDataVersion: 5 },
  };
  const transport = vi
    .fn()
    .mockResolvedValueOnce(Response.json(blocked))
    .mockResolvedValueOnce(Response.json(legacy));
  const api = createDriverTripApi(transport);
  await expect(api.reconciliation(tripId)).resolves.toEqual(blocked);
  await expect(api.reconciliation(tripId)).resolves.toEqual(legacy);
  expect(transport).toHaveBeenNthCalledWith(
    1,
    `/api/bus-trips/${tripId}/reconciliation`,
    undefined,
  );
});

it('sends exactly the reviewed version, assignment and confirmation', async () => {
  const transport = vi.fn(async () => Response.json(receipt));
  const api = createDriverTripApi(transport);
  await expect(api.complete(tripId, preview)).resolves.toEqual(receipt);
  expect(transport).toHaveBeenCalledWith(
    `/api/bus-trips/${tripId}/complete`,
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        expectedDataVersion: 4,
        expectedAssignmentId: assignmentId,
        vehicleCheckConfirmed: true,
      }),
    }),
  );
});

it.each([
  { ...receipt, trip: { ...receipt.trip, id: vehicleId } },
  { ...receipt, trip: { ...receipt.trip, direction: 'DROPOFF' } },
  {
    ...receipt,
    reconciliation: { ...receipt.reconciliation, evaluatedDataVersion: 5 },
  },
])(
  'treats a POST receipt for a different review as unconfirmed',
  async (other) => {
    const api = createDriverTripApi(async () => Response.json(other));
    await expect(api.complete(tripId, preview)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
  },
);

it('requires the exact review and prevents back-to-back submissions', async () => {
  const session = createTripCompletionSession();
  const send = vi.fn(async () => receipt);
  const key = completionReviewKey(preview);
  expect(
    await session.submit(tripId, preview, null, false, send),
  ).toBeUndefined();
  expect(
    await session.submit(tripId, preview, key, true, send),
  ).toBeUndefined();
  expect(
    await session.submit(
      tripId,
      { ...preview, trip: { ...preview.trip, dataVersion: 6 } },
      key,
      false,
      send,
    ),
  ).toBeUndefined();
  const pending = session.submit(tripId, preview, key, false, send);
  expect(
    await session.submit(tripId, preview, key, false, send),
  ).toBeUndefined();
  expect(await pending).toMatchObject({ kind: 'completed', receipt });
  expect(send).toHaveBeenCalledOnce();
  expect(session.acceptRead(tripId, preview)).toEqual(receipt);
});

it('requires a successful read after a lost POST and recovers without resending', async () => {
  const session = createTripCompletionSession();
  const send = vi.fn(async () => {
    throw new DriverTripApiError(0, 'NETWORK_ERROR');
  });
  const key = completionReviewKey(preview);
  expect(await session.submit(tripId, preview, key, false, send)).toMatchObject(
    { kind: 'unconfirmed' },
  );
  expect(
    await session.submit(tripId, preview, key, false, send),
  ).toBeUndefined();
  expect(session.acceptRead(tripId, receipt)).toEqual(receipt);
  expect(send).toHaveBeenCalledOnce();
});

it('requires fresh confirmation when the read finds an open trip or a write conflicts', async () => {
  const session = createTripCompletionSession();
  const send = vi.fn(async () => {
    throw new DriverTripApiError(409, 'TRIP_VERSION_CONFLICT');
  });
  const key = completionReviewKey(preview);
  expect(await session.submit(tripId, preview, key, false, send)).toMatchObject(
    { kind: 'rejected' },
  );
  expect(
    await session.submit(tripId, preview, key, false, send),
  ).toBeUndefined();
  expect(session.acceptRead(tripId, preview)).toEqual(preview);
  expect(
    await session.submit(tripId, preview, null, false, send),
  ).toBeUndefined();
  expect(send).toHaveBeenCalledOnce();
});

it('discards the write result after the driver session is cleared', async () => {
  const session = createTripCompletionSession();
  let finish!: (value: typeof receipt) => void;
  const pending = session.submit(
    tripId,
    preview,
    completionReviewKey(preview),
    false,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  session.clear();
  finish(receipt);
  expect(await pending).toBeUndefined();
  expect(session.store.getState()[tripId]).toBeUndefined();
});
