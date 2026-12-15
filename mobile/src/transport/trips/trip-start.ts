import { DriverTripApiError } from './api';
import type { StartTripInput } from './contracts';

export type TripStatus = {
  status: 'PLANNED' | 'OPEN' | 'CANCELLED' | 'COMPLETED';
  trackingSession: { sourceDeviceKey: string } | null;
};

export type TripStartState<T> =
  | { kind: 'starting' | 'checking' | 'unconfirmed' }
  | { kind: 'ready' | 'open' | 'closed'; trip: T }
  | { kind: 'denied'; status: number }
  | { kind: 'blocked' };

export function createTripStartFlow<T extends TripStatus>(
  api: {
    get(id: string): Promise<T>;
    start(id: string, input: StartTripInput): Promise<{ trip: T }>;
  },
  tripId: string,
  update: (state: TripStartState<T>) => void,
) {
  let busy = false;
  let mayStart = true;

  function publishTrip(trip: T) {
    mayStart = trip.status === 'PLANNED';
    update({
      kind: mayStart ? 'ready' : trip.status === 'OPEN' ? 'open' : 'closed',
      trip,
    });
  }

  function publishAccessError(error: unknown) {
    if (
      error instanceof DriverTripApiError &&
      [401, 403, 404].includes(error.status)
    ) {
      update({ kind: 'denied', status: error.status });
      return true;
    }
    return false;
  }

  async function recover() {
    update({ kind: 'checking' });
    try {
      publishTrip(await api.get(tripId));
    } catch (error) {
      if (!publishAccessError(error)) update({ kind: 'unconfirmed' });
    }
  }

  return {
    async start(expectedDataVersion: number, sourceDeviceKey: string) {
      if (busy || !mayStart) return;
      busy = true;
      mayStart = false;
      update({ kind: 'starting' });
      try {
        const { trip } = await api.start(tripId, {
          expectedDataVersion,
          sourceDeviceKey,
        });
        publishTrip(trip);
      } catch (error) {
        if (publishAccessError(error)) return;
        if (
          error instanceof DriverTripApiError &&
          error.status < 500 &&
          error.status !== 0 &&
          ![
            'TRIP_VERSION_CONFLICT',
            'TRIP_NOT_PLANNED',
            'MANIFEST_CONCURRENT_CHANGE',
          ].includes(error.code)
        ) {
          update({ kind: 'blocked' });
        } else {
          await recover();
        }
      } finally {
        busy = false;
      }
    },
    async check() {
      if (busy) return;
      busy = true;
      mayStart = false;
      try {
        await recover();
      } finally {
        busy = false;
      }
    },
  };
}
