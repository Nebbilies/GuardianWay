import { afterEach, expect, it, vi } from 'vitest';
import { DriverTripApiError } from './api';
import { createGpsTracking, type GpsTrip } from './gps-tracking';
import type { GpsSample } from './contracts';
import { createTripCompletionSession } from './trip-completion-session';

const now = Date.parse('2026-12-16T03:00:00Z');
const started = new Date(now - 1000).toISOString();
const unconfirmedCompletion = {
  kind: 'unconfirmed',
  error: new DriverTripApiError(0, 'NETWORK_ERROR'),
} as const;
const trip: GpsTrip = {
  id: 'trip',
  status: 'OPEN',
  effectiveAssignment: {
    id: 'assignment',
    tripId: 'trip',
    driverId: 'driver',
    vehicleId: 'bus',
    effectiveFrom: started,
    effectiveTo: null,
  },
  trackingSession: {
    id: 'session',
    assignmentId: 'assignment',
    sourceAccountId: 'driver',
    sourceDeviceKey: 'phone',
    startedAt: started,
    effectiveFrom: started,
    effectiveTo: null,
    endedAt: null,
  },
};

function fixture() {
  vi.useFakeTimers({ now });
  const watchers: { point: (fix: Fix) => void; remove: () => void }[] = [];
  type Fix = {
    timestamp: number;
    latitude: number;
    longitude: number;
    accuracy: number | null;
  };
  const read = vi.fn(
    async (_id: string, _signal: AbortSignal): Promise<GpsTrip> => trip,
  );
  const completion = createTripCompletionSession();
  const access = vi.fn(
    async (): Promise<'granted' | 'permission' | 'services'> => 'granted',
  );
  const send = vi.fn(
    async (_scope: unknown, sample: GpsSample, _signal: AbortSignal) => ({
      position: {
        id: sample.measurementId,
        receivedAt: new Date().toISOString(),
        qualityStatus: 'ACCEPTED' as const,
      },
      replayed: false,
    }),
  );
  const tracking = createGpsTracking({
    read,
    completion: (id) => completion.store.getState()[id]?.kind,
    access,
    send,
    uuid: () => 'sample-' + (send.mock.calls.length + 1),
    wallTime: Date.now,
    clock: Date.now,
    watch: async (point) => {
      const remove = vi.fn();
      watchers.push({ point, remove });
      return { remove };
    },
  });
  const point = (timestamp = Date.now()) =>
    watchers.at(-1)?.point({
      timestamp,
      latitude: 10.78,
      longitude: 106.69,
      accuracy: 12,
    });
  const start = async () => {
    tracking.setForeground(true);
    tracking.setOnline(true);
    tracking.observe(trip, 'phone');
    await vi.advanceTimersByTimeAsync(0);
  };
  return { tracking, watchers, point, start, send, access, read, completion };
}

afterEach(() => vi.useRealTimers());

it('requires a running trip, the current phone, permission, foreground and network', async () => {
  const { tracking, watchers, access } = fixture();
  tracking.observe({ ...trip, status: 'PLANNED' }, 'phone');
  tracking.observe(trip, 'other phone');
  tracking.setForeground(true);
  tracking.setOnline(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(watchers).toHaveLength(0);
  access.mockResolvedValueOnce('permission');
  tracking.observe(trip, 'phone');
  await vi.advanceTimersByTimeAsync(0);
  expect(tracking.store.getState().status).toBe('permission');
  expect(watchers).toHaveLength(0);
  tracking.retryAccess();
  await vi.advanceTimersByTimeAsync(0);
  expect(watchers).toHaveLength(1);
});

it('keeps one watch across repeated trip reads and sends new samples 10 seconds apart', async () => {
  const { start, tracking, watchers, point, send } = fixture();
  await start();
  tracking.observe(trip, 'phone');
  point();
  point();
  await vi.advanceTimersByTimeAsync(9999);
  point();
  expect(watchers).toHaveLength(1);
  expect(send).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  point();
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledTimes(2);
  expect(tracking.store.getState()).toMatchObject({
    status: 'sent',
    quality: 'ACCEPTED',
  });
});

it('retries an uncertain submission once with identical data while online', async () => {
  const { start, point, send, tracking } = fixture();
  send.mockRejectedValueOnce(new DriverTripApiError(0, 'NETWORK_ERROR'));
  await start();
  point();
  await vi.advanceTimersByTimeAsync(999);
  expect(send).toHaveBeenCalledTimes(1);
  expect(tracking.store.getState().lastSentAt).toBeNull();
  await vi.advanceTimersByTimeAsync(1);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][1]).toBe(send.mock.calls[0][1]);
  expect(tracking.store.getState().status).toBe('sent');
});

it('accepts a corrected measurement after the backend rejects a future timestamp', async () => {
  const { start, point, send, tracking } = fixture();
  send.mockRejectedValueOnce(new DriverTripApiError(409, 'GPS_TIME_INVALID'));
  await start();
  point(now + 60_000);
  await vi.advanceTimersByTimeAsync(10_000);
  point();
  await vi.advanceTimersByTimeAsync(0);

  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][1].measuredAt).toBe(
    new Date(now + 10_000).toISOString(),
  );
  expect(tracking.store.getState().status).toBe('sent');
});

it('suspends GPS while trip completion is unresolved and resumes after a fresh read', async () => {
  const { start, point, send, tracking, watchers, read, completion } =
    fixture();
  send.mockImplementationOnce(() => new Promise(() => {}));
  completion.store.subscribe(tracking.syncCompletion);
  await start();
  point();

  completion.store.setState({ [trip.id]: { kind: 'sending' } });
  expect(watchers[0].remove).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][2].aborted).toBe(true);
  completion.store.setState({ [trip.id]: unconfirmedCompletion });
  tracking.setOnline(false);
  tracking.setOnline(true);
  tracking.setForeground(false);
  tracking.setForeground(true);
  tracking.observe(trip, 'phone');
  tracking.retryAccess();
  await vi.advanceTimersByTimeAsync(10_000);
  point();
  expect(read).not.toHaveBeenCalled();
  expect(watchers).toHaveLength(1);
  expect(send).toHaveBeenCalledOnce();
  expect(tracking.store.getState().status).toBe('paused');

  completion.clearTrip(trip.id);
  expect(read).toHaveBeenCalledWith(trip.id, expect.any(AbortSignal));
  expect(watchers).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(0);
  expect(watchers).toHaveLength(2);
  point();
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledTimes(2);
});

it('does not start a watcher when a trip already has an unconfirmed completion', async () => {
  const { start, tracking, watchers, read, completion } = fixture();
  completion.store.setState({ [trip.id]: unconfirmedCompletion });

  await start();

  expect(tracking.store.getState().status).toBe('paused');
  expect(watchers).toHaveLength(0);
  expect(read).not.toHaveBeenCalled();
});

it('cancels an outstanding GPS recheck when a new completion starts', async () => {
  const { start, tracking, watchers, read, completion } = fixture();
  let finish!: (value: GpsTrip) => void;
  read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  completion.store.subscribe(tracking.syncCompletion);
  await start();
  completion.store.setState({ [trip.id]: unconfirmedCompletion });
  completion.clearTrip(trip.id);

  completion.store.setState({ [trip.id]: { kind: 'sending' } });
  expect(read.mock.calls[0][1].aborted).toBe(true);
  finish(trip);
  await vi.advanceTimersByTimeAsync(0);

  expect(watchers).toHaveLength(1);
  expect(tracking.store.getState().status).toBe('paused');
});

it.each<GpsTrip>([
  { ...trip, status: 'COMPLETED' },
  { ...trip, trackingSession: { ...trip.trackingSession!, id: 'new-session' } },
])(
  'keeps GPS stopped when the completion read finds a different trip state or source',
  async (latest) => {
    const { start, point, send, tracking, watchers, read, completion } =
      fixture();
    completion.store.subscribe(tracking.syncCompletion);
    await start();
    completion.store.setState({ [trip.id]: unconfirmedCompletion });
    read.mockResolvedValue(latest);
    completion.clearTrip(trip.id);
    await vi.advanceTimersByTimeAsync(0);
    point();
    expect(watchers).toHaveLength(1);
    expect(send).not.toHaveBeenCalled();
    expect(tracking.store.getState().status).toBe('unavailable');
  },
);

it('discards the pending sample on disconnect and revalidates before collecting a new fix', async () => {
  const { start, point, send, tracking, watchers, read } = fixture();
  send.mockRejectedValueOnce(new DriverTripApiError(0, 'NETWORK_ERROR'));
  await start();
  point();
  await vi.advanceTimersByTimeAsync(1);
  tracking.setOnline(false);
  expect(watchers[0].remove).toHaveBeenCalled();
  expect(tracking.store.getState().status).toBe('offline');
  await vi.advanceTimersByTimeAsync(10_000);
  tracking.setOnline(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledWith('trip', expect.any(AbortSignal));
  watchers[0].point({
    timestamp: now,
    latitude: 1,
    longitude: 1,
    accuracy: null,
  });
  point(now);
  expect(send).toHaveBeenCalledTimes(1);
  point();
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][1].measurementId).not.toEqual(
    send.mock.calls[0][1].measurementId,
  );
});

it('ignores a late receipt after leaving foreground and stops on completion', async () => {
  const { start, point, send, tracking, watchers } = fixture();
  let resolve!: (value: Awaited<ReturnType<typeof send>>) => void;
  send.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  await start();
  point();
  tracking.setForeground(false);
  expect(send.mock.calls[0][2].aborted).toBe(true);
  resolve({
    position: {
      id: 'sample-1',
      receivedAt: new Date(now).toISOString(),
      qualityStatus: 'ACCEPTED',
    },
    replayed: false,
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(tracking.store.getState().lastSentAt).toBeNull();
  tracking.setForeground(true);
  await vi.advanceTimersByTimeAsync(0);
  tracking.closeTrip(trip.id);
  expect(watchers.at(-1)?.remove).toHaveBeenCalled();
  expect(tracking.store.getState().status).toBe('stopped');
  point();
  expect(send).toHaveBeenCalledTimes(1);
});

it('stops collecting when the backend reports the session is no longer active', async () => {
  const { start, point, send, tracking, watchers, read } = fixture();
  send.mockRejectedValueOnce(
    new DriverTripApiError(409, 'GPS_TRACKING_SOURCE_INVALID'),
  );
  await start();
  read.mockResolvedValueOnce({ ...trip, trackingSession: null });
  point();
  await vi.advanceTimersByTimeAsync(0);
  expect(watchers[0].remove).toHaveBeenCalled();
  expect(tracking.store.getState().status).toBe('unavailable');
  point();
  expect(send).toHaveBeenCalledTimes(1);
});
