import { createStore } from 'zustand/vanilla';
import { DriverTripApiError } from './api';
import type {
  DriverTripDetail,
  GpsQuality,
  GpsSample,
  GpsSource,
} from './contracts';
import { withTripRequestTimeout } from './request-timeout';
import type { CompletionEntry } from './trip-completion-session';

export type GpsTrip = Pick<
  DriverTripDetail,
  'id' | 'status' | 'effectiveAssignment' | 'trackingSession'
>;
export type GpsAccess =
  'granted' | 'permission' | 'settings' | 'services' | 'unsupported';
export type GpsFix = {
  timestamp: number;
  latitude: number;
  longitude: number;
  accuracy: number | null;
};
type GpsStatus =
  | Exclude<GpsAccess, 'granted'>
  | 'checking'
  | 'waiting'
  | 'sent'
  | 'offline'
  | 'paused'
  | 'unconfirmed'
  | 'unavailable'
  | 'stopped';
type GpsState = {
  tripId: string | null;
  status: GpsStatus;
  lastSentAt: string | null;
  quality: GpsQuality | null;
};
type Scope = GpsSource & { starts: number; ends: number };
type Dependencies = {
  read: (id: string, signal: AbortSignal) => Promise<GpsTrip>;
  completion: (id: string) => CompletionEntry['kind'] | undefined;
  send: (
    scope: GpsSource,
    sample: GpsSample,
    signal: AbortSignal,
  ) => Promise<{
    position: { receivedAt: string; qualityStatus: GpsQuality };
  }>;
  access: (prompt: boolean) => Promise<GpsAccess>;
  watch: (
    point: (fix: GpsFix) => void,
    failed: () => void,
  ) => Promise<{ remove: () => void }>;
  uuid: () => string;
  wallTime: () => number;
  clock: () => number;
};
const interval = 10_000;
const inactive = {
  tripId: null,
  status: 'stopped',
  lastSentAt: null,
  quality: null,
} as const;

function scopeOf(trip: GpsTrip, device: string, now: number): Scope | null {
  const { effectiveAssignment: assignment, trackingSession: session } = trip;
  if (
    trip.status !== 'OPEN' ||
    !assignment ||
    !session ||
    assignment.tripId !== trip.id ||
    assignment.id !== session.assignmentId ||
    session.sourceDeviceKey !== device ||
    session.endedAt ||
    session.effectiveTo
  )
    return null;
  const starts = Math.max(
    Date.parse(assignment.effectiveFrom),
    Date.parse(session.effectiveFrom),
    Date.parse(session.startedAt),
  );
  const ends = assignment.effectiveTo
    ? Date.parse(assignment.effectiveTo)
    : Infinity;
  if (!(starts <= now && now < ends)) return null;
  return {
    tripId: trip.id,
    assignmentId: assignment.id,
    vehicleId: assignment.vehicleId,
    trackingSessionId: session.id,
    sourceDeviceKey: device,
    starts,
    ends,
  };
}

export function createGpsTracking(deps: Dependencies) {
  const store = createStore<GpsState>(() => inactive);
  let scope: Scope | null = null;
  let completionPaused = false;
  let foreground = false,
    online = false,
    prompted = false;
  let generation = 0;
  let pending: AbortController | undefined;
  let watch: { remove(): void } | undefined;
  let checking: AbortController | undefined;
  let busy = false;
  let lastStarted = -Infinity,
    lastAcceptedMeasurement = -Infinity;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let cancelDelay: (() => void) | undefined;

  function suspend(status: GpsStatus) {
    generation++;
    watch?.remove();
    watch = undefined;
    checking?.abort();
    checking = undefined;
    pending?.abort();
    clearTimeout(retryTimer);
    cancelDelay?.();
    if (scope) store.setState({ status });
  }

  function clear() {
    suspend('stopped');
    scope = null;
    completionPaused = false;
    lastStarted = lastAcceptedMeasurement = -Infinity;
    store.setState(inactive, true);
  }

  function syncCompletion() {
    if (!scope) return;
    const completion = deps.completion(scope.tripId);
    if (completion === 'completed') {
      clear();
    } else if (completion) {
      completionPaused = true;
      suspend('paused');
    } else if (completionPaused) {
      void begin();
    }
  }

  function current(run: number) {
    return run === generation && foreground && online;
  }

  async function submit(source: Scope, sample: GpsSample, run: number) {
    busy = true;
    try {
      for (let attempt = 0; attempt < 2 && current(run); attempt++) {
        pending = new AbortController();
        try {
          const { position } = await withTripRequestTimeout(
            (signal) => deps.send(source, sample, signal),
            pending,
          );
          if (current(run)) {
            lastAcceptedMeasurement = Date.parse(sample.measuredAt);
            store.setState({
              status: 'sent',
              lastSentAt: position.receivedAt,
              quality: position.qualityStatus,
            });
          }
          return;
        } catch (error) {
          if (!current(run)) return;
          const failure = error instanceof DriverTripApiError ? error : null;
          if (
            (failure && [401, 403, 404].includes(failure.status)) ||
            failure?.code === 'TRIP_NOT_OPEN' ||
            failure?.code === 'GPS_TRACKING_SOURCE_INVALID'
          ) {
            suspend('unavailable');
            return;
          }
          store.setState({ status: 'unconfirmed' });
          if (
            (failure && failure.status > 0 && failure.status < 500) ||
            attempt === 1
          )
            return;
          await new Promise<void>((resolve) => {
            cancelDelay = resolve;
            retryTimer = setTimeout(resolve, 1000);
          });
        }
      }
    } finally {
      busy = false;
      pending = undefined;
      retryTimer = undefined;
      cancelDelay = undefined;
    }
  }

  async function begin(known?: Scope, requestAccess = false) {
    if (!scope || !foreground || !online || deps.completion(scope.tripId))
      return;
    const last = scope;
    suspend('checking');
    const run = generation;
    const controller = new AbortController();
    checking = controller;
    try {
      const next =
        known ??
        scopeOf(
          await withTripRequestTimeout(
            (signal) => deps.read(last.tripId, signal),
            controller,
          ),
          last.sourceDeviceKey,
          deps.wallTime(),
        );
      if (!current(run)) return;
      if (!next || next.tripId !== last.tripId) {
        suspend('unavailable');
        return;
      }
      if (
        next.trackingSessionId !== last.trackingSessionId ||
        next.assignmentId !== last.assignmentId ||
        next.vehicleId !== last.vehicleId
      ) {
        if (completionPaused) {
          suspend('unavailable');
          return;
        }
        store.setState({ lastSentAt: null, quality: null });
        lastAcceptedMeasurement = -Infinity;
      }
      completionPaused = false;
      scope = next;
      const prompt = requestAccess || !prompted;
      prompted = true;
      const access = await deps.access(prompt);
      if (!current(run)) return;
      if (access !== 'granted') {
        store.setState({ status: access });
        return;
      }
      const started = Math.max(next.starts, deps.wallTime());
      store.setState({ status: 'waiting' });
      const subscription = await deps.watch(
        (fix) => {
          if (!current(run)) return;
          if (deps.wallTime() >= next.ends) {
            suspend('unavailable');
            return;
          }
          const timestamp = new Date(fix.timestamp);
          const time = deps.clock();
          if (
            busy ||
            time - lastStarted < interval ||
            !Number.isFinite(timestamp.getTime()) ||
            fix.timestamp < started ||
            fix.timestamp <= lastAcceptedMeasurement ||
            fix.timestamp >= next.ends ||
            !Number.isFinite(fix.latitude) ||
            Math.abs(fix.latitude) > 90 ||
            !Number.isFinite(fix.longitude) ||
            Math.abs(fix.longitude) > 180
          )
            return;
          lastStarted = time;
          void submit(
            next,
            {
              measurementId: deps.uuid(),
              trackingSessionId: next.trackingSessionId,
              sourceDeviceKey: next.sourceDeviceKey,
              measuredAt: timestamp.toISOString(),
              latitude: fix.latitude,
              longitude: fix.longitude,
              accuracyMetres:
                fix.accuracy !== null &&
                Number.isFinite(fix.accuracy) &&
                fix.accuracy >= 0
                  ? fix.accuracy
                  : null,
            },
            run,
          );
        },
        () => {
          if (current(run)) suspend('services');
        },
      );
      if (current(run)) watch = subscription;
      else subscription.remove();
    } catch {
      if (current(run)) suspend('unavailable');
    } finally {
      if (checking === controller) checking = undefined;
    }
  }

  return {
    store,
    clear,
    syncCompletion,
    observe(trip: GpsTrip, device: string) {
      const completion = deps.completion(trip.id);
      const next = scopeOf(trip, device, deps.wallTime());
      if (!next || completion === 'completed') {
        if (scope?.tripId === trip.id) clear();
        return;
      }
      if (scope?.tripId === trip.id && completionPaused) return;
      if (
        scope?.trackingSessionId === next.trackingSessionId &&
        scope.assignmentId === next.assignmentId &&
        scope.starts === next.starts &&
        scope.ends === next.ends &&
        store.getState().status !== 'unavailable'
      )
        return;
      if (scope?.tripId !== next.tripId) clear();
      else if (
        scope.trackingSessionId !== next.trackingSessionId ||
        scope.assignmentId !== next.assignmentId
      ) {
        lastAcceptedMeasurement = -Infinity;
        store.setState({ lastSentAt: null, quality: null });
      }
      scope = next;
      store.setState({
        tripId: next.tripId,
        status: !online ? 'offline' : 'paused',
      });
      if (completion) syncCompletion();
      else void begin(next);
    },
    closeTrip(id: string) {
      if (scope?.tripId === id) clear();
    },
    setForeground(value: boolean) {
      if (foreground === value) return;
      foreground = value;
      if (value && online) void begin();
      else if (value && !completionPaused) suspend('offline');
      else suspend('paused');
    },
    setOnline(value: boolean) {
      if (online === value) return;
      online = value;
      if (value) void begin();
      else suspend(completionPaused ? 'paused' : 'offline');
    },
    retryAccess() {
      void begin(undefined, true);
    },
  };
}
