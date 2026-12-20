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
