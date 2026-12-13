import { expect, it, vi } from 'vitest';
import { createDriverTripApi } from './api';

it('leaves a lost start response unresolved and sends the command only once', async () => {
  const transport = vi.fn(async () => {
    throw new Error('Connection lost');
  });
  const trips = createDriverTripApi(transport);
  await expect(
    trips.start('trip', { expectedDataVersion: 1, sourceDeviceKey: 'phone' }),
  ).rejects.toMatchObject({ status: 0, code: 'NETWORK_ERROR' });
  expect(transport).toHaveBeenCalledOnce();
});
it('rejects a success response without the committed trip and source context', async () => {
  const trips = createDriverTripApi(
    async () => new Response('{}', { status: 200 }),
  );
  await expect(
    trips.start('trip', { expectedDataVersion: 1, sourceDeviceKey: 'phone' }),
  ).rejects.toMatchObject({ status: 502, code: 'INVALID_RESPONSE' });
});
it('does not send an invalid version or missing device binding', () => {
  const transport = vi.fn();
  const trips = createDriverTripApi(transport);
  expect(() =>
    trips.start('trip', { expectedDataVersion: 0, sourceDeviceKey: 'phone' }),
  ).toThrow();
  expect(() =>
    trips.start('trip', { expectedDataVersion: 1, sourceDeviceKey: ' ' }),
  ).toThrow();
  expect(transport).not.toHaveBeenCalled();
});
