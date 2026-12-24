import type { TrackingTrip } from './contracts';

export const directionLabel = { PICKUP: 'Đón', DROPOFF: 'Trả' };
export const tripLabel = {
  PLANNED: 'Theo kế hoạch',
  OPEN: 'Đang chạy',
  COMPLETED: 'Đã kết thúc',
  CANCELLED: 'Đã hủy',
};
export const gpsLabels = {
  FRESH: { label: 'Vị trí mới', tone: 'success' },
  STALE: { label: 'Vị trí cũ', tone: 'warning' },
  NO_SIGNAL: { label: 'Chưa nhận GPS', tone: 'info' },
  ENDED: { label: 'Đã kết thúc', tone: 'neutral' },
} as const;

export function schoolDay(timeZone: string, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  return ['year', 'month', 'day']
    .map((type) => parts.find((part) => part.type === type)?.value)
    .join('-');
}

export function trackingTime(
  value: string,
  timeZone: string,
  now = new Date(),
) {
  return plannedTime(value, timeZone, schoolDay(timeZone, now));
}

export function plannedTime(
  value: string,
  timeZone: string,
  serviceDate: string,
) {
  const date = new Date(value);
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone,
    timeStyle: 'short',
    ...(schoolDay(timeZone, date) === serviceDate
      ? {}
      : { dateStyle: 'short' }),
  }).format(date);
}

export function selectChildPlan(trip: TrackingTrip, studentId: string) {
  return (
    trip.students.find((student) => student.studentId === studentId) ?? null
  );
}
