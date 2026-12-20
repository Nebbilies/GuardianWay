import { expect, it } from 'vitest';

import {
  canSubmitAttendanceDraft,
  isLateAbsenceDraft,
  resolveAttendanceRowAction,
} from './attendance-action';
import {
  decodeDriverManifest,
  type ManualAttendanceReceipt,
} from './contracts';

const tripId = '00000000-0000-4000-8000-000000000001';
const passengerId = '00000000-0000-4000-8000-000000000002';
const stopId = '00000000-0000-4000-8000-000000000003';
const studentId = '00000000-0000-4000-8000-000000000004';
const assignmentId = '00000000-0000-4000-8000-000000000005';
const vehicleId = '00000000-0000-4000-8000-000000000006';
const eventId = '00000000-0000-4000-8000-000000000007';

function manifestPayload(extra: Record<string, unknown> = {}) {
  return {
    trip: {
      id: tripId,
      dataVersion: 3,
      passengerManifestPrepared: true,
    },
    passengers: [
      {
        id: passengerId,
        tripStopId: stopId,
        stop: { id: stopId, code: 'S1', name: 'Stop 1' },
        student: { id: studentId, code: 'ST1', name: 'Nguyen Van A' },
        disposition: 'ABSENT_APPROVED',
        attendanceStatus: 'NOT_BOARDED',
        sequenceNo: 1,
        plannedAt: '2026-12-20T07:00:00.000Z',
        ...extra,
      },
    ],
  };
}

it('offers normal BOARD for an EXPECTED student who has not boarded', () => {
  expect(
    resolveAttendanceRowAction(
      {
        disposition: 'EXPECTED',
        attendanceStatus: 'NOT_BOARDED',
        lateAbsenceApproved: false,
      },
      undefined,
      3,
    ),
  ).toEqual({
    status: 'NOT_BOARDED',
    action: 'BOARD',
    isAbsent: false,
    lateAbsenceBoard: false,
  });
});

it('blocks BOARD for a pre-trip ABSENT_APPROVED student', () => {
  expect(
    resolveAttendanceRowAction(
      {
        disposition: 'ABSENT_APPROVED',
        attendanceStatus: 'NOT_BOARDED',
        lateAbsenceApproved: false,
      },
      undefined,
      3,
    ),
  ).toEqual({
    status: 'NOT_BOARDED',
    action: null,
    isAbsent: true,
    lateAbsenceBoard: false,
  });
});

it('offers explicit actual BOARD for a post-start late-approved ABSENT_APPROVED student while keeping absent status', () => {
  expect(
    resolveAttendanceRowAction(
      {
        disposition: 'ABSENT_APPROVED',
        attendanceStatus: 'NOT_BOARDED',
        lateAbsenceApproved: true,
      },
      undefined,
      3,
    ),
  ).toEqual({
    status: 'NOT_BOARDED',
    action: 'BOARD',
    isAbsent: true,
    lateAbsenceBoard: true,
  });
});

it('transitions a late-approved student to ALIGHT once actual BOARD is confirmed', () => {
  const receipt: ManualAttendanceReceipt = {
    event: {
      id: eventId,
      tripId,
      tripPassengerId: passengerId,
      studentId,
      assignmentId,
      vehicleId,
      tripStopId: stopId,
      eventKind: 'BOARD',
      method: 'MANUAL_ONLINE',
      occurredAt: '2026-12-20T07:10:00.000Z',
      createdAt: '2026-12-20T07:10:00.000Z',
    },
    attendanceStatus: 'ON_BOARD',
    dataVersion: 4,
    replayed: false,
  };
  expect(
    resolveAttendanceRowAction(
      {
        disposition: 'ABSENT_APPROVED',
        attendanceStatus: 'NOT_BOARDED',
        lateAbsenceApproved: true,
      },
      { kind: 'confirmed', receipt },
      3,
    ),
  ).toEqual({
    status: 'ON_BOARD',
    action: 'ALIGHT',
    isAbsent: false,
    lateAbsenceBoard: false,
  });
});

it('decodes lateAbsenceApproved when present, defaults to false when omitted, and rejects non-booleans', () => {
  expect(
    decodeDriverManifest(manifestPayload({ lateAbsenceApproved: true }))
      .passengers[0]?.lateAbsenceApproved,
  ).toBe(true);
  expect(
    decodeDriverManifest(manifestPayload({ lateAbsenceApproved: false }))
      .passengers[0]?.lateAbsenceApproved,
  ).toBe(false);
  expect(
    decodeDriverManifest(manifestPayload()).passengers[0]?.lateAbsenceApproved,
  ).toBe(false);
  expect(() =>
    decodeDriverManifest(manifestPayload({ lateAbsenceApproved: 'yes' })),
  ).toThrow();
});

it('allows submitting an open EXPECTED draft via its predecessor ID after a post-start late approval refresh', () => {
  const successorId = '00000000-0000-4000-8000-000000000099';
  const draft = {
    passenger: {
      id: passengerId,
      studentId,
      disposition: 'EXPECTED',
      lateAbsenceApproved: false,
    },
    eventKind: 'BOARD' as const,
    assignmentId,
  };
  const refreshedManifest = decodeDriverManifest(
    manifestPayload({ id: successorId, lateAbsenceApproved: true }),
  );
  expect(canSubmitAttendanceDraft(draft, refreshedManifest, assignmentId)).toBe(
    true,
  );
  expect(isLateAbsenceDraft(draft, refreshedManifest.passengers[0])).toBe(true);
});

it('rejects a stale draft when assignment changed or passenger was replaced without post-start late approval', () => {
  const successorId = '00000000-0000-4000-8000-000000000099';
  const otherAssignmentId = '00000000-0000-4000-8000-000000000088';
  const draft = {
    passenger: {
      id: passengerId,
      studentId,
      disposition: 'EXPECTED',
      lateAbsenceApproved: false,
    },
    eventKind: 'BOARD' as const,
    assignmentId,
  };
  const lateApprovedManifest = decodeDriverManifest(
    manifestPayload({ id: successorId, lateAbsenceApproved: true }),
  );
  const preTripAbsentManifest = decodeDriverManifest(
    manifestPayload({ id: successorId, lateAbsenceApproved: false }),
  );
  const otherExpectedManifest = decodeDriverManifest(
    manifestPayload({
      id: successorId,
      disposition: 'EXPECTED',
      lateAbsenceApproved: false,
    }),
  );

  expect(
    canSubmitAttendanceDraft(draft, lateApprovedManifest, otherAssignmentId),
  ).toBe(false);
  expect(
    canSubmitAttendanceDraft(draft, preTripAbsentManifest, assignmentId),
  ).toBe(false);
  expect(
    canSubmitAttendanceDraft(draft, otherExpectedManifest, assignmentId),
  ).toBe(false);
  expect(
    canSubmitAttendanceDraft(draft, { passengers: [] }, assignmentId),
  ).toBe(false);
});
