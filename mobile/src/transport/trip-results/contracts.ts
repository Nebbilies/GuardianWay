import { parseCivilDate } from '../registrations/draft';

export type Query = {
  studentId: string;
  dateFrom: string;
  dateTo: string;
  direction?: 'PICKUP' | 'DROPOFF';
  tripId?: string;
  page?: number;
};

export function rangeIsValid(from: string, to: string) {
  const first = parseCivilDate(from);
  const last = parseCivilDate(to);
  if (!first || !last) return false;
  const span = (last.getTime() - first.getTime()) / 86_400_000;
  return span >= 0 && span < 31;
}

function invalid(): never {
  throw new Error('Phản hồi kết quả chuyến không hợp lệ');
}
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();
}
function text(value: unknown) {
  return typeof value === 'string' ? value : invalid();
}
function boolean(value: unknown) {
  return typeof value === 'boolean' ? value : invalid();
}
export function isId(value: string) {
  return /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value);
}
function id(value: unknown) {
  const result = text(value);
  return isId(result) ? result : invalid();
}
function instant(value: unknown) {
  const result = text(value);
  return Number.isFinite(Date.parse(result)) ? result : invalid();
}
function integer(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : invalid();
}
function nullable<T>(value: unknown, parse: (value: unknown) => T) {
  return value === null ? null : parse(value);
}
function array<T>(value: unknown, parse: (value: unknown) => T) {
  return Array.isArray(value) ? value.map(parse) : invalid();
}
function enumeration<const T extends string>(
  value: unknown,
  options: readonly T[],
) {
  return options.find((option) => option === value) ?? invalid();
}
const attendance = [
  'NOT_BOARDED',
  'ON_BOARD',
  'ALIGHTED',
  'REVIEW_REQUIRED',
] as const;
const dispositions = [
  'NONE',
  'ABSENT_APPROVED',
  'ABSENT_CONFIRMED',
  'VERIFICATION_PENDING',
  'REVIEW_REQUIRED',
] as const;
function stop(value: unknown) {
  const row = object(value);
  return { name: nullable(row.name, text), plannedAt: instant(row.plannedAt) };
}
function observation(value: unknown) {
  const row = object(value);
  return {
    kind: nullable(row.kind, (v) => enumeration(v, ['BOARD', 'ALIGHT'])),
    occurredAt: instant(row.occurredAt),
    assignmentId: nullable(row.assignmentId, id),
    stop: nullable(row.stop, stop),
  };
}
function assignment(value: unknown) {
  const row = object(value);
  if (row.driverId !== null || row.driverName !== null) return invalid();
  return {
    id: id(row.id),
    vehicleCode: nullable(row.vehicleCode, text),
    tripId: id(row.tripId),
    effectiveFrom: instant(row.effectiveFrom),
    effectiveTo: nullable(row.effectiveTo, instant),
  };
}
function evidence(value: unknown) {
  const row = object(value);
  return {
    movements: array(row.movements, (value) => {
      const entry = object(value);
      return {
        eventId: nullable(entry.eventId, id),
        original: nullable(entry.original, observation),
        originalMethod: nullable(entry.originalMethod, text),
        recordedAt: nullable(entry.recordedAt, instant),
        effect: enumeration(entry.effect, [
          'RECORDED',
          'REPLACED',
          'REMOVED',
          'REVIEW_REQUIRED',
        ]),
        revisions: array(entry.revisions, (value) => {
          const rev = object(value);
          return {
            id: id(rev.id),
            action: enumeration(rev.action, ['REPLACE', 'VOID', 'UNKNOWN']),
            recordedAt: instant(rev.recordedAt),
            replacement: nullable(rev.replacement, observation),
          };
        }),
      };
    }),
    transfers: array(row.transfers, (value) => {
      const transfer = object(value);
      return {
        id: id(transfer.id),
        occurredAt: instant(transfer.occurredAt),
        fromAssignmentId: nullable(transfer.fromAssignmentId, id),
        toAssignmentId: nullable(transfer.toAssignmentId, id),
      };
    }),
    assignments: array(row.assignments, assignment),
    absence: nullable(row.absence, (value) => ({
      appliedAt: instant(object(value).appliedAt),
    })),
    resolutions: array(row.resolutions, (value) => {
      const resolution = object(value);
      return {
        id: id(resolution.id),
        status: enumeration(resolution.status, dispositions),
        openedAt: instant(resolution.openedAt),
        resolvedAt: nullable(resolution.resolvedAt, instant),
      };
    }),
    closeItem: nullable(row.closeItem, (value) => {
      const close = object(value);
      return {
        result: enumeration(close.result, ['RECONCILED', 'REVIEW_REQUIRED']),
        evaluatedAt: instant(close.evaluatedAt),
      };
    }),
  };
}
function trip(value: unknown) {
  const row = object(value);
  if (row.assignments !== null) return invalid();
  const serviceDate = text(row.serviceDate);
  if (!parseCivilDate(serviceDate)) return invalid();
  return {
    id: id(row.id),
    serviceDate,
    direction: enumeration(row.direction, ['PICKUP', 'DROPOFF']),
    status: enumeration(row.status, [
      'PLANNED',
      'OPEN',
      'COMPLETED',
      'CANCELLED',
    ]),
    plannedStartAt: instant(row.plannedStartAt),
    plannedVehicleCode: nullable(row.plannedVehicleCode, text),
    startedAt: nullable(row.startedAt, instant),
    completedAt: nullable(row.completedAt, instant),
    cancelledAt: nullable(row.cancelledAt, instant),
  };
}
function pupil(value: unknown) {
  const row = object(value),
    student = object(row.student);
  return {
    student: { id: id(student.id), name: text(student.name) },
    plan: nullable(row.plan, (value) => ({ stop: stop(object(value).stop) })),
    attendanceStatus: enumeration(row.attendanceStatus, attendance),
    disposition: enumeration(row.disposition, dispositions),
    hasOutsideManifestObservation: boolean(row.hasOutsideManifestObservation),
    updatedAt: nullable(row.updatedAt, instant),
    evidence: nullable(row.evidence, evidence),
  };
}
function page<T>(value: unknown, parse: (value: unknown) => T) {
  const row = object(value),
    metadata = object(row.metadata);
  const currentPage = integer(metadata.currentPage);
  const nextPage = nullable(metadata.nextPage, integer);
  const schoolTimezone = text(metadata.schoolTimezone);
  if (
    !currentPage ||
    (nextPage !== null && nextPage <= currentPage) ||
    !schoolTimezone
  )
    return invalid();
  try {
    new Intl.DateTimeFormat('vi-VN', { timeZone: schoolTimezone });
  } catch {
    return invalid();
  }
  return {
    data: array(row.data, parse),
    metadata: { nextPage, schoolTimezone },
  };
}
export const decodeTrips = (value: unknown) => page(value, trip);
export const decodePupils = (value: unknown) => page(value, pupil);
export type Trip = ReturnType<typeof trip>;
export type Pupil = ReturnType<typeof pupil>;
