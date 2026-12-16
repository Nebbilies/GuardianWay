import { createStore } from 'zustand/vanilla';

import { DriverTripApiError } from './api';
import type {
  ManualAttendanceInput,
  ManualAttendanceReceipt,
} from './contracts';

export type AttendanceOperation = Readonly<{
  input: Readonly<ManualAttendanceInput>;
  studentId: string;
  vehicleId: string;
}>;

export type AttendanceEntry =
  | { kind: 'sending'; operation: AttendanceOperation }
  | {
      kind: 'unconfirmed';
      operation: AttendanceOperation;
      error: DriverTripApiError;
    }
  | { kind: 'rejected'; error: DriverTripApiError }
  | { kind: 'confirmed'; receipt: ManualAttendanceReceipt };

export type TripAttendance = Readonly<
  Record<string, AttendanceEntry | undefined>
>;
const requestTimeoutMs = 15_000;

export function createAttendanceSession() {
  const store = createStore<Record<string, TripAttendance | undefined>>(
    () => ({}),
  );

  function setEntry(tripId: string, studentId: string, entry: AttendanceEntry) {
    store.setState((trips) => ({
      [tripId]: { ...trips[tripId], [studentId]: entry },
    }));
  }

  return {
    store,
    clear: () => store.setState({}, true),
    async submit(
      tripId: string,
      operation: AttendanceOperation,
      send: (
        operation: AttendanceOperation,
        signal: AbortSignal,
      ) => Promise<ManualAttendanceReceipt>,
    ) {
      const { studentId } = operation;
      const current = store.getState()[tripId]?.[studentId];
      if (
        current?.kind === 'sending' ||
        (current?.kind === 'unconfirmed' && current.operation !== operation)
      ) {
        return;
      }

      const pending = { kind: 'sending', operation } as const;
      setEntry(tripId, studentId, pending);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
      let entry: AttendanceEntry;
      try {
        entry = {
          kind: 'confirmed',
          receipt: await send(operation, controller.signal),
        };
      } catch (error) {
        const problem =
          error instanceof DriverTripApiError
            ? error
            : new DriverTripApiError(0, 'NETWORK_ERROR');
        entry =
          problem.status === 0 ||
          problem.status >= 500 ||
          ['TRIP_VERSION_CONFLICT', 'MANIFEST_CONCURRENT_CHANGE'].includes(
            problem.code,
          )
            ? { kind: 'unconfirmed', operation, error: problem }
            : { kind: 'rejected', error: problem };
      } finally {
        clearTimeout(timer);
      }

      if (store.getState()[tripId]?.[studentId] !== pending) return;
      setEntry(tripId, studentId, entry);
      return entry;
    },
  };
}
