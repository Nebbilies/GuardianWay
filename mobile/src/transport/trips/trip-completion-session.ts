import { createStore } from 'zustand/vanilla';

import { DriverTripApiError } from './api';
import type {
  ReconciliationPreview,
  TripCompletionReceipt,
  TripReconciliation,
} from './contracts';
import { withTripRequestTimeout } from './request-timeout';

export type CompletionEntry =
  | { kind: 'sending' }
  | { kind: 'unconfirmed' | 'rejected'; error: DriverTripApiError }
  | { kind: 'completed'; receipt: TripCompletionReceipt };

export function completionReviewKey(preview: ReconciliationPreview) {
  return JSON.stringify([
    preview.trip.id,
    preview.trip.dataVersion,
    preview.assignment.id,
    preview.vehiclesToCheck.map((vehicle) => vehicle.id).sort(),
  ]);
}

export function canInspectTrip(preview: ReconciliationPreview) {
  const { summary } = preview;
  return (
    summary.readyForVehicleCheck &&
    summary.onBoardCount === 0 &&
    summary.reviewRequiredCount === 0 &&
    preview.students.every((pupil) => pupil.attendanceStatus === 'ALIGHTED')
  );
}

export function createTripCompletionSession() {
  const store = createStore<Record<string, CompletionEntry | undefined>>(
    () => ({}),
  );
  const clearTrip = (tripId: string) => store.setState({ [tripId]: undefined });

  return {
    store,
    clear: () => store.setState({}, true),
    clearTrip,
    acceptRead(tripId: string, result: TripReconciliation) {
      const current = store.getState()[tripId];
      if (result.trip.id !== tripId || current?.kind === 'sending') return;
      if (
        current?.kind === 'completed' &&
        current.receipt.trip.dataVersion >= result.trip.dataVersion
      ) {
        return current.receipt;
      }
      if ('reconciliation' in result) {
        store.setState({ [tripId]: { kind: 'completed', receipt: result } });
      } else {
        clearTrip(tripId);
      }
      return result;
    },
    async submit(
      tripId: string,
      preview: ReconciliationPreview,
      reviewedKey: string | null,
      attendancePending: boolean,
      send: (signal: AbortSignal) => Promise<TripCompletionReceipt>,
    ) {
      if (
        store.getState()[tripId] ||
        preview.trip.id !== tripId ||
        attendancePending ||
        !canInspectTrip(preview) ||
        reviewedKey !== completionReviewKey(preview)
      )
        return;
      const pending = { kind: 'sending' } as const;
      store.setState({ [tripId]: pending });
      let result: CompletionEntry;
      try {
        result = {
          kind: 'completed',
          receipt: await withTripRequestTimeout(send),
        };
      } catch (error) {
        const problem =
          error instanceof DriverTripApiError
            ? error
            : new DriverTripApiError(0, 'NETWORK_ERROR');
        result = {
          kind:
            problem.status === 0 ||
            problem.status >= 500 ||
            problem.code === 'TRIP_NOT_OPEN'
              ? 'unconfirmed'
              : 'rejected',
          error: problem,
        };
      }
      if (store.getState()[tripId] !== pending) return;
      store.setState({ [tripId]: result });
      return result;
    },
  };
}
