import { HttpError } from '../../auth/auth-api';
import {
  decodeDriverManifest,
  decodeManualAttendanceReceipt,
  decodeGpsReceipt,
  decodeDriverTripPage,
  decodeSchoolContext,
  decodeDriverTripDetail,
  decodeTripCompletionReceipt,
  decodeTripReconciliation,
  decodeTripStart,
  startTripRequest,
  type ManualAttendanceInput,
  type GpsSample,
  type GpsSource,
  type ReconciliationPreview,
  type StartTripInput,
} from './contracts';

export class DriverTripApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
  ) {
    super(code);
    this.name = 'DriverTripApiError';
  }
}
type TripQuery = {
  serviceDate?: string;
  status?: 'OPEN';
  sort?: 'plannedStartAt';
  page?: number;
  limit?: number;
};

const tripsPath = '/api/bus-trips';

export function createDriverTripApi(
  transport: (path: string, init?: RequestInit) => Promise<Response>,
) {
  async function request<T>(
    path: string,
    decode: (input: unknown, status: number) => T,
    init?: RequestInit,
  ): Promise<T> {
    let response: Response;
    try {
      response = await transport(path, init);
    } catch (error) {
      if (error instanceof HttpError && error.status === 401) {
        throw new DriverTripApiError(401, 'AUTHENTICATION_ERROR');
      }
      throw new DriverTripApiError(0, 'NETWORK_ERROR');
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const code =
        body &&
        typeof body === 'object' &&
        'code' in body &&
        typeof body.code === 'string'
          ? body.code
          : 'UNKNOWN_ERROR';
      throw new DriverTripApiError(response.status, code);
    }
    try {
      return decode(body, response.status);
    } catch {
      throw new DriverTripApiError(502, 'INVALID_RESPONSE');
    }
  }
  return {
    school: () => request('/api/school-context', decodeSchoolContext),
    list: (input: string | TripQuery = {}, page = 1, limit = 10) => {
      const query = typeof input === 'string' ? { serviceDate: input } : input;
      const params = new URLSearchParams();
      if (query.serviceDate) params.set('serviceDate', query.serviceDate);
      if (query.status) params.set('status', query.status);
      if (query.sort) params.set('sort', query.sort);
      params.set('page', String(query.page ?? page));
      params.set('limit', String(query.limit ?? limit));
      return request(tripsPath + '?' + params, decodeDriverTripPage);
    },
    get: (id: string, signal?: AbortSignal) =>
      request(
        tripsPath + '/' + encodeURIComponent(id),
        decodeDriverTripDetail,
        signal ? { signal } : undefined,
      ),
    gps: (source: GpsSource, sample: GpsSample, signal?: AbortSignal) =>
      request(
        tripsPath + '/' + encodeURIComponent(source.tripId) + '/gps-positions',
        (value, status) => {
          const receipt = decodeGpsReceipt(value);
          const p = receipt.position;
          if (
            (status !== 200 && status !== 201) ||
            receipt.replayed !== (status === 200) ||
            p.id !== sample.measurementId ||
            p.tripId !== source.tripId ||
            p.assignmentId !== source.assignmentId ||
            p.vehicleId !== source.vehicleId ||
            p.trackingSessionId !== source.trackingSessionId ||
            Date.parse(p.measuredAt) !== Date.parse(sample.measuredAt) ||
            p.latitude !== sample.latitude ||
            p.longitude !== sample.longitude ||
            p.accuracyMetres !== sample.accuracyMetres
          ) {
            throw new Error('GPS receipt does not match the request');
          }
          return receipt;
        },
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(sample),
          signal,
        },
      ),
    passengers: (id: string, signal?: AbortSignal) =>
      request(
        tripsPath + '/' + encodeURIComponent(id) + '/passengers',
        decodeDriverManifest,
        signal ? { signal } : undefined,
      ),
    reconciliation: (id: string, signal?: AbortSignal) =>
      request(
        tripsPath + '/' + encodeURIComponent(id) + '/reconciliation',
        (value) => {
          const result = decodeTripReconciliation(value);
          if (result.trip.id !== id) throw new Error('Unexpected trip');
          return result;
        },
        signal ? { signal } : undefined,
      ),
    complete: (
      id: string,
      preview: ReconciliationPreview,
      signal?: AbortSignal,
    ) =>
      request(
        tripsPath + '/' + encodeURIComponent(id) + '/complete',
        (value) => {
          const receipt = decodeTripCompletionReceipt(value);
          const expectedVehicles = new Set(
            preview.vehiclesToCheck.map((vehicle) => vehicle.id),
          );
          if (
            receipt.trip.id !== id ||
            receipt.trip.direction !== preview.trip.direction ||
            receipt.trip.dataVersion !== preview.trip.dataVersion + 1 ||
            receipt.reconciliation.evaluatedDataVersion !==
              preview.trip.dataVersion ||
            receipt.reconciliation.vehicleIds.length !==
              expectedVehicles.size ||
            !receipt.reconciliation.vehicleIds.every((id) =>
              expectedVehicles.delete(id),
            )
          ) {
            throw new Error('Completion receipt does not match the review');
          }
          return receipt;
        },
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            expectedDataVersion: preview.trip.dataVersion,
            expectedAssignmentId: preview.assignment.id,
            vehicleCheckConfirmed: true,
          }),
          signal,
        },
      ),
    manualAttendance: (
      tripId: string,
      input: ManualAttendanceInput,
      studentId: string,
      vehicleId: string,
      signal?: AbortSignal,
    ) =>
      request(
        tripsPath + '/' + encodeURIComponent(tripId) + '/attendance/manual',
        (value) => {
          const receipt = decodeManualAttendanceReceipt(value);
          const { event } = receipt;
          if (
            event.tripId !== tripId ||
            event.tripPassengerId !== input.tripPassengerId ||
            event.studentId !== studentId ||
            event.assignmentId !== input.expectedAssignmentId ||
            event.vehicleId !== vehicleId ||
            event.eventKind !== input.eventKind ||
            event.tripStopId !== (input.tripStopId ?? null) ||
            Date.parse(event.occurredAt) !== Date.parse(input.occurredAt)
          ) {
            throw new Error('Attendance receipt does not match the request');
          }
          return receipt;
        },
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
          signal,
        },
      ),
    start: (id: string, input: StartTripInput) => {
      const body = startTripRequest(input);
      return request(
        tripsPath + '/' + encodeURIComponent(id) + '/start',
        (value) => {
          const result = decodeTripStart(value);
          if (
            result.trip.id !== id ||
            result.trackingSession.sourceDeviceKey !== body.sourceDeviceKey
          ) {
            throw new Error('Trip start response does not match the request');
          }
          return result;
        },
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      );
    },
  };
}
