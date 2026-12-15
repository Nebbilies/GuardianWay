import { afterEach, expect, it, vi } from 'vitest';

import { getInstallationKey } from './installation-key.web';

afterEach(() => vi.unstubAllGlobals());

it('waits for the shared lock before reading and creates the key only once', async () => {
  const lock = Promise.withResolvers<void>();
  let tail: Promise<unknown> = lock.promise;
  const request = vi.fn((_name: string, callback: () => string) => {
    const result = tail.then(callback);
    tail = result;
    return result;
  });
  let saved: string | null = null;
  const getItem = vi.fn(() => saved);
  const setItem = vi.fn((_key: string, value: string) => {
    saved = value;
  });
  const randomUUID = vi.fn(() => 'installation-id');
  vi.stubGlobal('navigator', { locks: { request } });
  vi.stubGlobal('localStorage', { getItem, setItem });
  vi.stubGlobal('crypto', { randomUUID });

  const keys = [getInstallationKey(), getInstallationKey()];
  expect(getItem).not.toHaveBeenCalled();

  lock.resolve();
  await expect(Promise.all(keys)).resolves.toEqual([
    'installation-id',
    'installation-id',
  ]);
  expect(request.mock.calls.map(([name]) => name)).toEqual([
    'guardianway.installation',
    'guardianway.installation',
  ]);
  expect(randomUUID).toHaveBeenCalledOnce();
  expect(setItem).toHaveBeenCalledExactlyOnceWith(
    'guardianway.installation',
    'installation-id',
  );
});
