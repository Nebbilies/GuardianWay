import type { createDriverTripApi } from './api';
import type { DriverTrip } from './contracts';

export function schoolDate(now: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  return ['year', 'month', 'day']
    .map((key) => parts.find((part) => part.type === key)?.value)
    .join('-');
}

export function moveDay(day: string, offset: number) {
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

export function displayDay(day: string) {
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'numeric',
  }).format(new Date(day + 'T00:00:00Z'));
}

export function displayHour(instant: string, timeZone: string) {
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(instant));
}

export async function allOpenTrips(
  api: Pick<ReturnType<typeof createDriverTripApi>, 'list'>,
) {
  const trips = new Map<string, DriverTrip>();
  let page = 1;
  while (true) {
    const response = await api.list({ status: 'OPEN', page, limit: 100 });
    response.data.forEach((trip) => trips.set(trip.id, trip));
    const next = response.metadata.nextPage;
    if (next === null) return [...trips.values()];
    if (next <= page) throw new Error('Invalid next trips page');
    page = next;
  }
}

export function appendTrips(current: DriverTrip[], next: DriverTrip[]) {
  return [
    ...new Map([...current, ...next].map((trip) => [trip.id, trip])).values(),
  ];
}
