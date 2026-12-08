export type Direction = 'PICKUP' | 'DROPOFF';
export type Reference = { id: string; code: string; name: string };
export type Registration = {
  id: string;
  student: Reference;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  submittedAt: string;
  submittedBy: string;
  reviewNote: string | null;
  review: { reviewer: string; reviewedAt: string } | null;
  days: {
    id: string;
    serviceDate: string;
    direction: Direction;
    requestedStop: Reference | null;
    requestedAddress: string | null;
    approvedStop: Reference | null;
  }[];
};
export type LinkedStudent = Reference & {
  classLabel: string | null;
  status: string;
  canTrack: boolean;
  canRequest: boolean;
};
export type ServicePoint = Reference & {
  address: string;
  allowsPickup: boolean;
  allowsDropoff: boolean;
};
export type RegistrationInput = {
  studentId: string;
  days: {
    serviceDate: string;
    direction: Direction;
    requestedStopId: string | null;
    requestedAddress: string | null;
  }[];
};

function invalid(): never {
  throw new Error('Phản hồi đăng ký xe không hợp lệ');
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return invalid();
  return value as Record<string, unknown>;
}
function string(value: unknown): string {
  return typeof value === 'string' ? value : invalid();
}
function id(value: unknown): string {
  const result = string(value);
  return /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
    result,
  )
    ? result
    : invalid();
}
function boolean(value: unknown): boolean {
  return typeof value === 'boolean' ? value : invalid();
}
function nullable<T>(value: unknown, decode: (value: unknown) => T): T | null {
  return value === null ? null : decode(value);
}
function array<T>(value: unknown, decode: (value: unknown) => T): T[] {
  return Array.isArray(value) ? value.map(decode) : invalid();
}
function instant(value: unknown): string {
  const result = string(value);
  return Number.isFinite(Date.parse(result)) ? result : invalid();
}
function reference(value: unknown): Reference {
  const row = object(value);
  return { id: id(row.id), code: string(row.code), name: string(row.name) };
}
function pageNumber(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : invalid();
}
export function decodeRegistration(value: unknown): Registration {
  const row = object(value);
  if (
    row.status !== 'PENDING' &&
    row.status !== 'APPROVED' &&
    row.status !== 'REJECTED'
  )
    return invalid();
  return {
    id: id(row.id),
    student: reference(row.student),
    status: row.status,
    submittedAt: instant(row.submittedAt),
    submittedBy: string(row.submittedBy),
    reviewNote: nullable(row.reviewNote, string),
    review: nullable(row.review, (value) => {
      const review = object(value);
      return {
        reviewer: string(review.reviewer),
        reviewedAt: instant(review.reviewedAt),
      };
    }),
    days: array(row.days, (value) => {
      const day = object(value);
      if (day.direction !== 'PICKUP' && day.direction !== 'DROPOFF')
        return invalid();
      const serviceDate = string(day.serviceDate);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(serviceDate)) return invalid();
      return {
        id: id(day.id),
        serviceDate,
        direction: day.direction,
        requestedStop: nullable(day.requestedStop, reference),
        requestedAddress: nullable(day.requestedAddress, string),
        approvedStop: nullable(day.approvedStop, reference),
      };
    }),
  };
}
export function decodeRegistrationPage(value: unknown) {
  const row = object(value),
    metadata = object(row.metadata);
  const currentPage = pageNumber(metadata.currentPage);
  const nextPage = nullable(metadata.nextPage, pageNumber);
  if (nextPage !== null && nextPage <= currentPage) return invalid();
  return {
    data: array(row.data, decodeRegistration),
    metadata: { currentPage, nextPage },
  };
}
export function decodeLinkedStudents(value: unknown): LinkedStudent[] {
  return array(object(value).data, (value) => {
    const row = object(value);
    return {
      ...reference(row),
      classLabel: nullable(row.classLabel, string),
      status: string(row.status),
      canTrack: boolean(row.canTrack),
      canRequest: boolean(row.canRequest),
    };
  });
}
export function decodeServicePoints(value: unknown): ServicePoint[] {
  return array(object(value).data, (value) => {
    const row = object(value);
    return {
      ...reference(row),
      address: string(row.address),
      allowsPickup: boolean(row.allowsPickup),
      allowsDropoff: boolean(row.allowsDropoff),
    };
  });
}
