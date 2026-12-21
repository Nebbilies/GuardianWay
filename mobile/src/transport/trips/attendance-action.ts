import type { AttendanceEntry } from './attendance-session';
import type {
  AttendanceKind,
  AttendanceStatus,
  DriverManifest,
} from './contracts';

export type AttendancePassenger = DriverManifest['passengers'][number];

export type AttendanceRowAction = {
  status: AttendanceStatus;
  action: AttendanceKind | null;
  isAbsent: boolean;
  lateAbsenceBoard: boolean;
};

export function resolveAttendanceRowAction(
  passenger: Pick<
    AttendancePassenger,
    'disposition' | 'attendanceStatus' | 'lateAbsenceApproved'
  >,
  entry: AttendanceEntry | undefined,
  rosterVersion: number,
): AttendanceRowAction {
  const status =
    entry?.kind === 'confirmed' && entry.receipt.dataVersion > rosterVersion
      ? entry.receipt.attendanceStatus
      : passenger.attendanceStatus;
  const isAbsent =
    status === 'NOT_BOARDED' && passenger.disposition === 'ABSENT_APPROVED';
  const lateAbsenceBoard = isAbsent && passenger.lateAbsenceApproved;
  const action: AttendanceKind | null =
    status === 'ON_BOARD'
      ? 'ALIGHT'
      : status === 'NOT_BOARDED' &&
          (passenger.disposition === 'EXPECTED' || lateAbsenceBoard)
        ? 'BOARD'
        : null;
  return { status, action, isAbsent, lateAbsenceBoard };
}

export type AttendanceDraftContext = {
  passenger: Pick<
    AttendancePassenger,
    'id' | 'studentId' | 'disposition' | 'lateAbsenceApproved'
  >;
  eventKind: AttendanceKind;
  assignmentId: string;
};

export function canSubmitAttendanceDraft(
  draft: AttendanceDraftContext,
  manifest: Pick<DriverManifest, 'passengers'> | null,
  activeAssignmentId: string | undefined,
): boolean {
  if (!manifest || !activeAssignmentId) return false;
  if (draft.assignmentId !== activeAssignmentId) return false;
  const current = manifest.passengers.find(
    (student) => student.studentId === draft.passenger.studentId,
  );
  if (!current) return false;
  if (current.id === draft.passenger.id) return true;
  return (
    draft.passenger.disposition === 'EXPECTED' &&
    current.disposition === 'ABSENT_APPROVED' &&
    current.lateAbsenceApproved
  );
}

export function isLateAbsenceDraft(
  draft: AttendanceDraftContext,
  currentPassenger:
    | Pick<AttendancePassenger, 'disposition' | 'lateAbsenceApproved'>
    | undefined,
): boolean {
  if (draft.eventKind !== 'BOARD') return false;
  return (
    (draft.passenger.disposition === 'ABSENT_APPROVED' &&
      draft.passenger.lateAbsenceApproved) ||
    (currentPassenger?.disposition === 'ABSENT_APPROVED' &&
      currentPassenger.lateAbsenceApproved)
  );
}
