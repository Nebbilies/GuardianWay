import { describe, expect, it, vi } from 'vitest';

import { DriverTripApiError } from './api';
import { createTripStartFlow, type TripStatus } from './trip-start';

const prepared = {
  status: 'PLANNED',
  trackingSession: null,
} satisfies TripStatus;
const opened = {
  status: 'OPEN',
  trackingSession: { sourceDeviceKey: 'this-phone' },
} satisfies TripStatus;
const networkError = new DriverTripApiError(0, 'NETWORK_ERROR');

describe('bắt đầu chuyến', () => {
  it('sends one request for repeated taps and recovers a committed start via GET', async () => {
    const start = vi.fn().mockRejectedValueOnce(networkError);
    const get = vi.fn().mockResolvedValueOnce(opened);
    const update = vi.fn();
    const flow = createTripStartFlow({ start, get }, 'trip', update);
    await Promise.all([
      flow.start(7, 'this-phone'),
      flow.start(7, 'this-phone'),
    ]);
    expect(start).toHaveBeenCalledExactlyOnceWith('trip', {
      expectedDataVersion: 7,
      sourceDeviceKey: 'this-phone',
    });
    expect(get).toHaveBeenCalledExactlyOnceWith('trip');
    expect(update).toHaveBeenLastCalledWith({ kind: 'open', trip: opened });
  });

  it('shows a confirmed start from the successful command response', async () => {
    const start = vi.fn().mockResolvedValue({ trip: opened });
    const get = vi.fn();
    const update = vi.fn();
    const flow = createTripStartFlow({ start, get }, 'trip', update);
    await flow.start(7, 'this-phone');
    await flow.start(7, 'this-phone');
    expect(start).toHaveBeenCalledOnce();
    expect(get).not.toHaveBeenCalled();
    expect(update.mock.calls).toEqual([
      [{ kind: 'starting' }],
      [{ kind: 'open', trip: opened }],
    ]);
  });

  it('checks an unresolved result without sending another start', async () => {
    const start = vi.fn().mockRejectedValueOnce(networkError);
    const get = vi
      .fn()
      .mockRejectedValueOnce(networkError)
      .mockResolvedValueOnce(prepared);
    const update = vi.fn();
    const flow = createTripStartFlow({ start, get }, 'trip', update);
    await flow.start(7, 'this-phone');
    expect(update).toHaveBeenLastCalledWith({ kind: 'unconfirmed' });
    await flow.start(7, 'this-phone');
    expect(start).toHaveBeenCalledOnce();
    await flow.check();
    expect(update).toHaveBeenLastCalledWith({ kind: 'ready', trip: prepared });
  });

  it('removes stale access when the verification read is forbidden', async () => {
    const update = vi.fn();
    const flow = createTripStartFlow(
      {
        start: vi.fn().mockRejectedValueOnce(networkError),
        get: vi
          .fn()
          .mockRejectedValueOnce(new DriverTripApiError(403, 'FORBIDDEN')),
      },
      'trip',
      update,
    );
    await flow.start(7, 'this-phone');
    expect(update).toHaveBeenLastCalledWith({ kind: 'denied', status: 403 });
  });
});
