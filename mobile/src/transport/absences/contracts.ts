import type { Direction } from '../registrations/contracts';
import { parseCivilDate } from '../registrations/draft';

export type AbsenceDraft = {
  studentId: string;
  serviceDate: string;
  direction: Direction | '';
};
export type AbsenceInput = AbsenceDraft & { direction: Direction };
export type AbsenceStatus =
  'APPLIED' | 'PENDING_COORDINATOR' | 'NEEDS_CLARIFICATION' | 'REJECTED';
export type AbsenceReceipt = AbsenceInput & {
  id: string;
  tripId: string | null;
  status: AbsenceStatus;
  appliedAt: string | null;
};
export type RelatedTrip = {
  id: string;
  status: 'PLANNED' | 'OPEN' | 'COMPLETED' | 'CANCELLED';
  plannedStartAt: string;
  timezone?: string;
};
export type AbsenceDetail = AbsenceReceipt & {
  submittedAt: string;
  processedAt?: string | null;
  resolutionNote?: string | null;
  relatedTrip: RelatedTrip | null;
};
export type AbsenceHistoryRow = AbsenceDetail & { studentName: string };
export type AbsencePage = {
  data: AbsenceHistoryRow[];
  nextPage: number | null;
};

export function absenceInput(draft: AbsenceDraft): AbsenceInput | null {
  const { studentId, serviceDate, direction } = draft;
  if (!studentId || !parseCivilDate(serviceDate) || !isDirection(direction))
    return null;
  return { studentId, serviceDate, direction };
}

function isDirection(value: unknown): value is Direction {
  return value === 'PICKUP' || value === 'DROPOFF';
}
function isAbsenceStatus(value: unknown): value is AbsenceStatus {
  return (
    value === 'APPLIED' ||
    value === 'PENDING_COORDINATOR' ||
    value === 'NEEDS_CLARIFICATION' ||
    value === 'REJECTED'
  );
}
function invalid(): never {
  throw new Error('Phản hồi báo nghỉ không hợp lệ');
}
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();
}
function string(value: unknown) {
  return typeof value === 'string' ? value : invalid();
}
function id(value: unknown) {
  const candidate = string(value);
  return /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(candidate)
    ? candidate
    : invalid();
}
function instant(value: unknown) {
  const candidate = string(value);
  return Number.isFinite(Date.parse(candidate)) ? candidate : invalid();
}
export function decodeAbsenceReceipt(value: unknown): AbsenceReceipt {
  const row = object(value);
  const { direction, status } = row;
  const serviceDate = string(row.serviceDate);
  if (
    !isDirection(direction) ||
    !parseCivilDate(serviceDate) ||
    !isAbsenceStatus(status)
  )
    return invalid();
  return {
    id: id(row.id),
    studentId: id(row.studentId),
    tripId: row.tripId === null ? null : id(row.tripId),
    serviceDate,
    direction,
    status,
    appliedAt: row.appliedAt === null ? null : instant(row.appliedAt),
  };
}

function decodeRelatedTrip(value: unknown): RelatedTrip | null {
  if (value === null) return null;
  const trip = object(value);
  const { status } = trip;
  if (
    status !== 'PLANNED' &&
    status !== 'OPEN' &&
    status !== 'COMPLETED' &&
    status !== 'CANCELLED'
  )
    return invalid();
  return {
    id: id(trip.id),
    status,
    plannedStartAt: instant(trip.plannedStartAt),
    ...(trip.timezone === undefined ? {} : { timezone: string(trip.timezone) }),
  };
}

export function decodeAbsenceDetail(value: unknown): AbsenceDetail {
  const row = object(value);
  const receipt = decodeAbsenceReceipt(row);
  const relatedTrip = decodeRelatedTrip(row.relatedTrip);
  if (relatedTrip && relatedTrip.id !== receipt.tripId) return invalid();
  const processedAt =
    row.processedAt === undefined
      ? undefined
      : row.processedAt === null
        ? null
        : instant(row.processedAt);
  const resolutionNote =
    row.resolutionNote === undefined
      ? undefined
      : row.resolutionNote === null
        ? null
        : string(row.resolutionNote);
  return {
    ...receipt,
    submittedAt: instant(row.submittedAt),
    ...(processedAt === undefined ? {} : { processedAt }),
    ...(resolutionNote === undefined ? {} : { resolutionNote }),
    relatedTrip,
  };
}

export function decodeAbsencePage(value: unknown): AbsencePage {
  const page = object(value);
  const { nextPage } = object(page.metadata);
  if (
    nextPage !== null &&
    (typeof nextPage !== 'number' ||
      !Number.isSafeInteger(nextPage) ||
      nextPage < 1)
  )
    return invalid();
  if (!Array.isArray(page.data)) return invalid();
  return {
    data: page.data.map((value: unknown) => {
      const row = object(value);
      return {
        ...decodeAbsenceDetail(row),
        studentName: string(row.studentName),
      };
    }),
    nextPage,
  };
}
