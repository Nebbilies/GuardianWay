import { expect, it, vi } from 'vitest';

import { DriverTripApiError } from './api';
import {
  createAttendanceSession,
  type AttendanceOperation,
} from './attendance-session';
import type { ManualAttendanceReceipt } from './contracts';

const operation: AttendanceOperation = {
  studentId: 'student',
  vehicleId: 'vehicle',
  input: {
    operationKey: 'first',
    tripPassengerId: 'passenger',
    expectedAssignmentId: 'assignment',
    eventKind: 'BOARD',
    occurredAt: '2026-12-16T07:00:00.000Z',
    reason: 'Unreadable card',
    tripStopId: 'stop',
  },
};

const receipt: ManualAttendanceReceipt = {
  event: {
    id: 'event',
    tripId: 'trip',
    tripPassengerId: 'passenger',
    studentId: 'student',
    assignmentId: 'assignment',
    vehicleId: 'vehicle',
    tripStopId: 'stop',
    eventKind: 'BOARD',
    method: 'MANUAL_ONLINE',
    occurredAt: operation.input.occurredAt,
    createdAt: operation.input.occurredAt,
  },
  attendanceStatus: 'ON_BOARD',
  dataVersion: 3,
  replayed: false,
};

it('submits once during a rapid repeated press', async () => {
  const session = createAttendanceSession();
  const response = Promise.withResolvers<ManualAttendanceReceipt>();
  const send = vi.fn(() => response.promise);
  const first = session.submit('trip', operation, send);
  await expect(
    session.submit('trip', operation, send),
  ).resolves.toBeUndefined();
  expect(send).toHaveBeenCalledOnce();
  response.resolve(receipt);
  await expect(first).resolves.toEqual({ kind: 'confirmed', receipt });
});

it('requires the original operation to recover an unconfirmed request', async () => {
  const session = createAttendanceSession();
  const send = vi
    .fn()
    .mockRejectedValueOnce(new DriverTripApiError(0, 'NETWORK_ERROR'))
    .mockResolvedValueOnce({
      ...receipt,
      replayed: true,
      attendanceStatus: 'ALIGHTED',
      dataVersion: 4,
    });
  await session.submit('trip', operation, send);
  const retained = session.store.getState().trip?.student;
  expect(retained?.kind).toBe('unconfirmed');
  const changed = {
    ...operation,
    input: { ...operation.input, operationKey: 'different' },
  };
  await expect(session.submit('trip', changed, send)).resolves.toBeUndefined();
  const outcome = await session.submit('trip', operation, send);
  expect(send.mock.calls.map(([submitted]) => submitted)).toEqual([
    operation,
    operation,
  ]);
  expect(outcome).toMatchObject({
    kind: 'confirmed',
    receipt: { attendanceStatus: 'ALIGHTED', dataVersion: 4, replayed: true },
  });
});

it('discards a late response after the session is cleared', async () => {
  const session = createAttendanceSession();
  const response = Promise.withResolvers<ManualAttendanceReceipt>();
  const first = session.submit('trip', operation, () => response.promise);
  session.clear();
  response.resolve(receipt);
  await expect(first).resolves.toBeUndefined();
  expect(session.store.getState()).toEqual({});
});

it('times out a stalled submission and ignores its result during an exact retry', async () => {
  vi.useFakeTimers();
  try {
    const session = createAttendanceSession();
    const stalled = Promise.withResolvers<ManualAttendanceReceipt>();
    const replay = Promise.withResolvers<ManualAttendanceReceipt>();
    const send = vi
      .fn<Parameters<typeof session.submit>[2]>()
      .mockReturnValueOnce(stalled.promise)
      .mockReturnValueOnce(replay.promise);
    const first = session.submit('trip', operation, send);

    await vi.advanceTimersByTimeAsync(15_000);
    const saved = session.store.getState().trip?.student;
    expect(saved).toMatchObject({ kind: 'unconfirmed', operation });
    expect(send.mock.calls[0][1].aborted).toBe(true);
    await expect(first).resolves.toBe(saved);

    const second = session.submit('trip', operation, send);
    stalled.resolve(receipt);
    await Promise.resolve();
    expect(session.store.getState().trip?.student?.kind).toBe('sending');
    expect(send.mock.calls[1][0]).toBe(operation);
    const replayed = { ...receipt, replayed: true };
    replay.resolve(replayed);
    await expect(second).resolves.toEqual({
      kind: 'confirmed',
      receipt: replayed,
    });
  } finally {
    vi.useRealTimers();
  }
});

it('keeps a definitive API rejection separate from an uncertain result', async () => {
  const session = createAttendanceSession();
  const error = new DriverTripApiError(409, 'ATTENDANCE_TRANSITION_INVALID');
  await expect(
    session.submit('trip', operation, async () => {
      throw error;
    }),
  ).resolves.toEqual({ kind: 'rejected', error });
});
