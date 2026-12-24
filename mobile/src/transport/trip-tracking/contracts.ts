function invalid(): never {
  throw new Error('Phản hồi theo dõi xe không hợp lệ');
}

function object(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return invalid();
  return value as Record<string, unknown>;
}
function text(value: unknown) {
  return typeof value === 'string' && value.length ? value : invalid();
}
function instant(value: unknown) {
  const result = text(value);
  return Number.isFinite(Date.parse(result)) ? result : invalid();
}
function numeric(value: unknown, min: number, max: number) {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= min &&
    value <= max
    ? value
    : invalid();
}
function nullable<T>(value: unknown, parse: (value: unknown) => T) {
  return value === null ? null : parse(value);
}
function list<T>(value: unknown, parse: (value: unknown) => T) {
  return Array.isArray(value) ? value.map(parse) : invalid();
}
function choice<const T extends string>(value: unknown, values: readonly T[]) {
  return values.find((candidate) => candidate === value) ?? invalid();
}
function student(value: unknown) {
  const row = object(value);
  return {
    studentId: text(row.studentId),
    plannedTripStopId: nullable(row.plannedTripStopId, text),
    plannedStopName: nullable(row.plannedStopName, text),
    plannedAt: nullable(row.plannedAt, instant),
  };
}
function stop(value: unknown) {
  const row = object(value);
  return {
    tripStopId: text(row.tripStopId),
    latitude: nullable(row.latitude, (v) => numeric(v, -90, 90)),
    longitude: nullable(row.longitude, (v) => numeric(v, -180, 180)),
  };
}
function position(value: unknown) {
  const row = object(value);
  return {
    latitude: numeric(row.latitude, -90, 90),
    longitude: numeric(row.longitude, -180, 180),
    measuredAt: instant(row.measuredAt),
    receivedAt: instant(row.receivedAt),
    vehicleCode: nullable(row.vehicleCode, text),
    vehicleId: text(row.vehicleId),
  };
}
function summary(value: unknown) {
  const row = object(value);
  const trip = object(row.trip);
  return {
    trip: {
      id: text(trip.id),
      serviceDate: text(trip.serviceDate),
      direction: choice(trip.direction, ['PICKUP', 'DROPOFF']),
      status: choice(trip.status, [
        'PLANNED',
        'OPEN',
        'COMPLETED',
        'CANCELLED',
      ]),
    },
    vehicle: nullable(row.vehicle, (value) => {
      const car = object(value);
      return {
        id: text(car.id),
        code: text(car.code),
        plateNumber: text(car.plateNumber),
      };
    }),
    latestPosition: nullable(row.latestPosition, position),
    freshness: {
      status: choice(object(row.freshness).status, [
        'FRESH',
        'STALE',
        'NO_SIGNAL',
        'ENDED',
      ]),
    },
    students: list(row.students, student),
  };
}
function timezone(value: unknown) {
  const zone = text(value);
  new Intl.DateTimeFormat('vi-VN', { timeZone: zone });
  return zone;
}
export function decodeTrackingPage(value: unknown) {
  const page = object(value);
  const metadata = object(page.metadata);
  return {
    data: list(page.data, summary),
    metadata: {
      schoolTimezone: timezone(metadata.schoolTimezone),
      currentPage: numeric(metadata.currentPage, 1, Number.MAX_SAFE_INTEGER),
      previousPage: nullable(metadata.previousPage, (v) =>
        numeric(v, 1, Number.MAX_SAFE_INTEGER),
      ),
      nextPage: nullable(metadata.nextPage, (v) =>
        numeric(v, 1, Number.MAX_SAFE_INTEGER),
      ),
    },
  };
}
export function decodeTrackingDetail(value: unknown) {
  const row = object(value);
  return {
    ...summary(row),
    schoolTimezone: timezone(row.schoolTimezone),
    plannedStops: list(row.plannedStops, stop),
  };
}
export type TrackingTrip = ReturnType<typeof summary>;
export type TrackingDetail = ReturnType<typeof decodeTrackingDetail>;
