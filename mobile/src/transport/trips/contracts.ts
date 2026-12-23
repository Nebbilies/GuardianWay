export type StartTripInput = {
  expectedDataVersion: number;
  sourceDeviceKey: string;
};
function invalid(): never {
  throw new Error('Invalid driver trip response');
}
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();
}
function text(value: unknown): string {
  return typeof value === 'string' ? value : invalid();
}
function id(value: unknown): string {
  const result = text(value);
  return /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(result)
    ? result
    : invalid();
}
function instant(value: unknown): string {
  const result = text(value);
  return /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(result) &&
    Number.isFinite(Date.parse(result))
    ? result
    : invalid();
}
function number(value: unknown, minimum = 1): number {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= minimum
    ? value
    : invalid();
}
function bool(value: unknown): boolean {
  return typeof value === 'boolean' ? value : invalid();
}

export type GpsSample = {
  measurementId: string;
  trackingSessionId: string;
  sourceDeviceKey: string;
  measuredAt: string;
  latitude: number;
  longitude: number;
  accuracyMetres: number | null;
};

export type GpsSource = {
  tripId: string;
  assignmentId: string;
  vehicleId: string;
  trackingSessionId: string;
  sourceDeviceKey: string;
};

export type GpsQuality = 'ACCEPTED' | 'LOW_ACCURACY' | 'DELAYED';

function boundedNumber(value: unknown, min: number, max: number) {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < min ||
    value > max
  ) {
    return invalid();
  }
  return value;
}

export function decodeGpsReceipt(value: unknown) {
  const receipt = object(value);
  const p = object(receipt.position);
  return {
    position: {
      id: id(p.id),
      tripId: id(p.tripId),
      assignmentId: id(p.assignmentId),
      vehicleId: id(p.vehicleId),
      trackingSessionId: id(p.trackingSessionId),
      measuredAt: instant(p.measuredAt),
      receivedAt: instant(p.receivedAt),
      latitude: boundedNumber(p.latitude, -90, 90),
      longitude: boundedNumber(p.longitude, -180, 180),
      accuracyMetres: nullable(p.accuracyMetres, (x) =>
        boundedNumber(x, 0, Infinity),
      ),
      qualityStatus: enumeration<GpsQuality>(p.qualityStatus, [
        'ACCEPTED',
        'LOW_ACCURACY',
        'DELAYED',
      ]),
      qualityReason: nullable(p.qualityReason, text),
    },
    replayed: bool(receipt.replayed),
  };
}
function nullable<T>(value: unknown, decode: (input: unknown) => T): T | null {
  return value === null ? null : decode(value);
}
function array<T>(value: unknown, decode: (input: unknown) => T): T[] {
  return Array.isArray(value) ? value.map(decode) : invalid();
}
function enumeration<T extends string>(
  value: unknown,
  values: readonly T[],
): T {
  return typeof value === 'string' && values.includes(value as T)
    ? (value as T)
    : invalid();
}

function nonempty<T>(value: unknown, decode: (input: unknown) => T): T[] {
  const result = array(value, decode);
  return result.length ? result : invalid();
}

function reconciliationTrip(value: unknown) {
  const row = object(value);
  return {
    id: id(row.id),
    direction: enumeration(row.direction, ['PICKUP', 'DROPOFF'] as const),
    dataVersion: number(row.dataVersion),
  };
}

function decodeReconciliationPreview(row: Record<string, unknown>) {
  const trip = object(row.trip);
  const current = object(row.assignment);
  const summary = object(row.summary);
  if (summary.vehicleCheckConfirmed !== false) invalid();
  return {
    trip: {
      ...reconciliationTrip(trip),
      status: 'OPEN' as const,
      serviceDate: serviceDate(trip.serviceDate),
      startedAt: instant(trip.startedAt),
    },
    assignment: {
      id: id(current.id),
      driverId: id(current.driverId),
      vehicleId: id(current.vehicleId),
    },
    vehiclesToCheck: nonempty(row.vehiclesToCheck, (value) => {
      const vehicle = object(value);
      return {
        id: id(vehicle.id),
        code: text(vehicle.code),
        plateNumber: text(vehicle.plateNumber),
      };
    }),
    students: array(row.students, (value) => {
      const pupil = object(value);
      const student = object(pupil.student);
      return {
        student: {
          id: id(student.id),
          code: text(student.code),
          name: text(student.name),
        },
        tripPassengerId: nullable(pupil.tripPassengerId, id),
        attendanceStatus: enumeration(pupil.attendanceStatus, [
          'ON_BOARD',
          'ALIGHTED',
          'REVIEW_REQUIRED',
        ] as const),
        movements: array(pupil.movements, (value) => {
          const move = object(value);
          return {
            kind: enumeration(move.kind, ['BOARD', 'ALIGHT'] as const),
            occurredAt: instant(move.occurredAt),
          };
        }),
        blockingCode: nullable(pupil.blockingCode, (code) =>
          enumeration(code, [
            'TRIP_STUDENTS_ON_BOARD',
            'TRIP_RECONCILIATION_REQUIRED',
          ] as const),
        ),
      };
    }),
    summary: {
      reconciledCount: number(summary.reconciledCount, 0),
      onBoardCount: number(summary.onBoardCount, 0),
      reviewRequiredCount: number(summary.reviewRequiredCount, 0),
      readyForVehicleCheck: bool(summary.readyForVehicleCheck),
      vehicleCheckConfirmed: false as const,
    },
  };
}

export function decodeTripCompletionReceipt(value: unknown) {
  const row = object(value);
  const trip = object(row.trip);
  const saved = object(row.reconciliation);
  if (trip.status !== 'COMPLETED' || saved.result !== 'ELIGIBLE') invalid();
  return {
    trip: {
      ...reconciliationTrip(trip),
      status: 'COMPLETED' as const,
      completedAt: instant(trip.completedAt),
    },
    reconciliation: {
      id: id(saved.id),
      evaluatedDataVersion: number(saved.evaluatedDataVersion, 0),
      reconciledCount: number(saved.reconciledCount, 0),
      vehicleCheckConfirmedAt: instant(saved.vehicleCheckConfirmedAt),
      vehicleIds: nonempty(saved.vehicleIds, id),
      result: 'ELIGIBLE' as const,
    },
  };
}

export function decodeTripReconciliation(value: unknown) {
  const row = object(value);
  return object(row.trip).status === 'OPEN'
    ? decodeReconciliationPreview(row)
    : decodeTripCompletionReceipt(row);
}

export type ReconciliationPreview = ReturnType<
  typeof decodeReconciliationPreview
>;
export type TripCompletionReceipt = ReturnType<
  typeof decodeTripCompletionReceipt
>;
export type TripReconciliation = ReturnType<typeof decodeTripReconciliation>;
function assignment(value: unknown) {
  const row = object(value);
  return {
    id: id(row.id),
    tripId: id(row.tripId),
    vehicleId: id(row.vehicleId),
    driverId: id(row.driverId),
    effectiveFrom: instant(row.effectiveFrom),
    effectiveTo: nullable(row.effectiveTo, instant),
  };
}
function session(value: unknown) {
  const row = object(value);
  return {
    id: id(row.id),
    assignmentId: id(row.assignmentId),
    sourceAccountId: id(row.sourceAccountId),
    sourceDeviceKey: text(row.sourceDeviceKey),
    effectiveFrom: instant(row.effectiveFrom),
    effectiveTo: nullable(row.effectiveTo, instant),
    startedAt: instant(row.startedAt),
    endedAt: nullable(row.endedAt, instant),
  };
}
function serviceDate(value: unknown) {
  const date = text(value);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    invalid();
  return date;
}

export function decodeDriverTrip(value: unknown) {
  const row = object(value);
  const vehicle = nullable(row.vehicle, (input) => {
    const ref = object(input);
    return {
      id: id(ref.id),
      code: text(ref.code),
      plateNumber: text(ref.plateNumber),
    };
  });
  const driver = nullable(row.driver, (input) => {
    const ref = object(input);
    return { id: id(ref.id), code: text(ref.code), name: text(ref.name) };
  });
  return {
    id: id(row.id),
    scheduleId: id(row.scheduleId),
    scheduleKey: id(row.scheduleKey),
    serviceDate: serviceDate(row.serviceDate),
    direction: enumeration(row.direction, ['PICKUP', 'DROPOFF'] as const),
    status: enumeration(row.status, [
      'PLANNED',
      'OPEN',
      'COMPLETED',
      'CANCELLED',
    ] as const),
    dataVersion: number(row.dataVersion),
    plannedStartAt: instant(row.plannedStartAt),
    startedAt: nullable(row.startedAt, instant),
    completedAt: nullable(row.completedAt, instant),
    cancellationReason: nullable(row.cancellationReason, text),
    cancelledAt: nullable(row.cancelledAt, instant),
    initialVehicleId: nullable(row.initialVehicleId, id),
    initialDriverId: nullable(row.initialDriverId, id),
    passengerManifestPrepared: bool(row.passengerManifestPrepared),
    passengerManifestPreparedAt: nullable(
      row.passengerManifestPreparedAt,
      instant,
    ),
    vehicle,
    driver,
    effectiveAssignment: nullable(row.effectiveAssignment, assignment),
  };
}
export function decodeDriverTripDetail(value: unknown) {
  const row = object(value),
    schedule = object(row.schedule);
  return {
    ...decodeDriverTrip(value),
    schedule: {
      id: id(schedule.id),
      scheduleKey: id(schedule.scheduleKey),
      routeId: id(schedule.routeId),
      planVersionId: id(schedule.planVersionId),
      routeCode: text(schedule.routeCode),
      routeLabel: text(schedule.routeLabel),
    },
    stops: array(row.stops, (input) => {
      const stop = object(input),
        snapshot = object(stop.stopSnapshot);
      return {
        id: id(stop.id),
        stopId: id(stop.stopId),
        sequenceNo: number(stop.sequenceNo),
        plannedAt: instant(stop.plannedAt),
        name: text(snapshot.name),
        code: text(snapshot.code),
      };
    }),
    trackingSession: nullable(row.trackingSession, session),
  };
}
export function decodeSchoolContext(value: unknown) {
  const row = object(value);
  const timezone = text(row.timezone);
  new Intl.DateTimeFormat('vi-VN', { timeZone: timezone });
  return { id: id(row.id), timezone };
}

export type AttendanceKind = 'BOARD' | 'ALIGHT';
export type ManualAttendanceInput = {
  operationKey: string;
  tripPassengerId: string;
  expectedAssignmentId: string;
  eventKind: AttendanceKind;
  occurredAt: string;
  reason: string;
  tripStopId?: string;
};

function decodeAttendanceStatus(value: unknown) {
  return enumeration(value, [
    'NOT_BOARDED',
    'ON_BOARD',
    'ALIGHTED',
    'REVIEW_REQUIRED',
  ] as const);
}

export function decodeManualAttendanceReceipt(value: unknown) {
  const row = object(value);
  const event = object(row.event);
  return {
    event: {
      id: id(event.id),
      tripId: id(event.tripId),
      tripPassengerId: id(event.tripPassengerId),
      studentId: id(event.studentId),
      assignmentId: id(event.assignmentId),
      vehicleId: id(event.vehicleId),
      tripStopId: nullable(event.tripStopId, id),
      eventKind: enumeration(event.eventKind, ['BOARD', 'ALIGHT'] as const),
      method: enumeration(event.method, ['MANUAL_ONLINE'] as const),
      occurredAt: instant(event.occurredAt),
      createdAt: instant(event.createdAt),
    },
    attendanceStatus: decodeAttendanceStatus(row.attendanceStatus),
    dataVersion: number(row.dataVersion),
    replayed: bool(row.replayed),
  };
}

export type ManualAttendanceReceipt = ReturnType<
  typeof decodeManualAttendanceReceipt
>;
export type AttendanceStatus = ReturnType<typeof decodeAttendanceStatus>;

export function decodeDriverManifest(value: unknown) {
  const row = object(value);
  const trip = object(row.trip);
  return {
    trip: {
      id: id(trip.id),
      dataVersion: number(trip.dataVersion),
      passengerManifestPrepared: bool(trip.passengerManifestPrepared),
    },
    passengers: array(row.passengers, (value) => {
      const pupil = object(value);
      return {
        id: id(pupil.id),
        tripStopId: id(pupil.tripStopId),
        stopName: text(object(pupil.stop).name),
        studentName: text(object(pupil.student).name),
        studentId: id(object(pupil.student).id),
        disposition: text(pupil.disposition),
        lateAbsenceApproved:
          pupil.lateAbsenceApproved === undefined
            ? false
            : bool(pupil.lateAbsenceApproved),
        attendanceStatus: decodeAttendanceStatus(pupil.attendanceStatus),
        sequenceNo: number(pupil.sequenceNo),
        plannedAt: instant(pupil.plannedAt),
      };
    }),
  };
}

export type DriverTrip = ReturnType<typeof decodeDriverTrip>;
export type DriverTripDetail = ReturnType<typeof decodeDriverTripDetail>;
export type DriverManifest = ReturnType<typeof decodeDriverManifest>;

export function decodeDriverTripPage(value: unknown) {
  const row = object(value),
    meta = object(row.metadata);
  return {
    data: array(row.data, decodeDriverTrip),
    metadata: {
      currentPage: number(meta.currentPage),
      pageCount: number(meta.pageCount, 0),
      totalCount: number(meta.totalCount, 0),
      previousPage: nullable(meta.previousPage, number),
      nextPage: nullable(meta.nextPage, number),
      isFirstPage: bool(meta.isFirstPage),
      isLastPage: bool(meta.isLastPage),
    },
  };
}
export function decodeTripStart(value: unknown) {
  const row = object(value),
    trip = decodeDriverTripDetail(row.trip),
    actual = assignment(row.assignment),
    trackingSession = session(row.trackingSession);
  if (
    trip.status !== 'OPEN' ||
    !trip.startedAt ||
    !trip.passengerManifestPrepared ||
    trip.id !== actual.tripId ||
    actual.id !== trackingSession.assignmentId ||
    trip.effectiveAssignment?.id !== actual.id ||
    trip.trackingSession?.id !== trackingSession.id
  )
    invalid();
  return { trip, assignment: actual, trackingSession };
}
export function startTripRequest(input: StartTripInput): StartTripInput {
  if (
    !Number.isSafeInteger(input.expectedDataVersion) ||
    input.expectedDataVersion <= 0 ||
    typeof input.sourceDeviceKey !== 'string' ||
    !input.sourceDeviceKey.trim() ||
    input.sourceDeviceKey.trim().length > 200
  )
    throw new Error('Invalid trip start request');
  return {
    expectedDataVersion: input.expectedDataVersion,
    sourceDeviceKey: input.sourceDeviceKey.trim(),
  };
}
