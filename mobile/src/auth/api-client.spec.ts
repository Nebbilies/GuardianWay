import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuthStore } from './auth-store';
import { createApiClient } from './api-client';

vi.mock('expo-secure-store', () => ({
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
  deleteItemAsync: vi.fn(),
}));

function makeSession(
  accessToken: string,
  refreshToken: string,
  userId = 'user-1',
  schoolId = 'school-1',
) {
  return {
    user: {
      id: userId,
      name: 'Parent',
      email: 'parent@example.com',
      role: 'PARENT' as const,
      schoolId,
    },
    session: {
      tokenType: 'Bearer' as const,
      accessToken,
      refreshToken,
      accessTokenExpiresIn: 900,
      refreshTokenExpiresIn: 604800,
    },
  };
}

function response(status: number) {
  return { status, ok: status >= 200 && status < 300 } as Response;
}

function setup(
  fetchImpl: NonNullable<Parameters<typeof createApiClient>[0]['fetchImpl']>,
) {
  const api = {
    login: vi.fn().mockResolvedValue(makeSession('access-old', 'refresh-old')),
    refresh: vi
      .fn()
      .mockResolvedValue(makeSession('access-new', 'refresh-new')),
    logout: vi.fn().mockResolvedValue(undefined),
    me: vi.fn(),
  };
  const storage = {
    getRefreshToken: vi.fn().mockResolvedValue(null),
    setRefreshToken: vi.fn().mockResolvedValue(undefined),
    clearRefreshToken: vi.fn().mockResolvedValue(undefined),
  };
  const store = createAuthStore({ api, storage } as never);
  store.setState({ status: 'signedOut' });
  const client = createApiClient({ store, fetchImpl });
  return { api, client, store, storage };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((ready) => (resolve = ready));
  return { promise, resolve };
}

describe('authenticated API client', () => {
  beforeEach(() => {
    vi.stubEnv('EXPO_PUBLIC_API_URL', 'http://localhost:8000');
  });

  it('refreshes once after 401 and retries with the new access token', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(401))
      .mockResolvedValueOnce(response(200));
    const { api, client, store } = setup(fetchImpl);
    await store.getState().signIn('parent@example.com', 'password');

    const result = await client('/api/students');

    expect(result.status).toBe(200);
    expect(api.refresh).toHaveBeenCalledOnce();
    expect(
      fetchImpl.mock.calls.map((call) =>
        new Headers(call[1]?.headers).get('Authorization'),
      ),
    ).toEqual(['Bearer access-old', 'Bearer access-new']);
  });

  it('shares refresh across concurrent unauthorized requests', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(401))
      .mockResolvedValueOnce(response(401))
      .mockResolvedValueOnce(response(200))
      .mockResolvedValueOnce(response(200));
    const { api, client, store } = setup(fetchImpl);
    await store.getState().signIn('parent@example.com', 'password');

    const [first, second] = await Promise.all([
      client('/api/students'),
      client('/api/buses'),
    ]);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(api.refresh).toHaveBeenCalledOnce();
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('does not replay an aborted request when its shared refresh finishes', async () => {
    const refresh = deferred<ReturnType<typeof makeSession>>();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(401))
      .mockResolvedValueOnce(response(401))
      .mockResolvedValue(response(200));
    const { api, client, store } = setup(fetchImpl);
    await store.getState().signIn('parent@example.com', 'password');
    api.refresh.mockReturnValue(refresh.promise);
    const controller = new AbortController();
    const first = client('/api/first', { signal: controller.signal });
    const second = client('/api/second');
    await vi.waitFor(() => expect(api.refresh).toHaveBeenCalledOnce());

    controller.abort();
    refresh.resolve(makeSession('access-new', 'refresh-new'));

    await expect(first).rejects.toThrow('Request aborted');
    await expect(second).resolves.toMatchObject({ status: 200 });
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      'http://localhost:8000/api/first',
      'http://localhost:8000/api/second',
      'http://localhost:8000/api/second',
    ]);
  });

  it('retries a delayed 401 after rotation within the initiating login', async () => {
    const delayed = deferred<Response>();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(delayed.promise)
      .mockResolvedValueOnce(response(200));
    const { api, client, store } = setup(fetchImpl);
    await store.getState().signIn('parent@example.com', 'password');
    const request = client('/api/service-registrations');
    await store.getState().refreshAccessToken('access-old');
    delayed.resolve(response(401));
    await expect(request).resolves.toMatchObject({ status: 200 });
    expect(api.refresh).toHaveBeenCalledOnce();
    expect(
      new Headers(fetchImpl.mock.calls[1][1]?.headers).get('Authorization'),
    ).toBe('Bearer access-new');
  });

  it('does not retry the original request more than once', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(401))
      .mockResolvedValueOnce(response(401));
    const { api, client, store } = setup(fetchImpl);
    await store.getState().signIn('parent@example.com', 'password');

    const result = await client('/api/students');

    expect(result.status).toBe(401);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(api.refresh).toHaveBeenCalledOnce();
    expect(api.logout).toHaveBeenCalledWith('refresh-new');
    expect(store.getState().status).toBe('signedOut');
  });

  it.each([
    ['another account', 'user-2', 'school-1'],
    ['another school', 'user-1', 'school-2'],
    ['another login for the same account', 'user-1', 'school-1'],
  ])(
    'does not retry a delayed 401 after switching to %s',
    async (_, id, schoolId) => {
      const pendingResponse = deferred<Response>();
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockReturnValue(pendingResponse.promise);
      const { api, client, store } = setup(fetchImpl);
      await store.getState().signIn('parent@example.com', 'password');
      const request = client('/api/service-registrations', { method: 'POST' });
      api.login.mockResolvedValue(
        makeSession('access-b', 'refresh-b', id, schoolId),
      );
      await store.getState().signIn('other@example.com', 'password');
      pendingResponse.resolve(response(401));

      await expect(request).rejects.toMatchObject({ status: 401 });
      expect(fetchImpl).toHaveBeenCalledOnce();
      expect(api.refresh).not.toHaveBeenCalled();
      expect(api.logout).not.toHaveBeenCalled();
      expect(store.getState().accessToken).toBe('access-b');
    },
  );

  it.each(['user-1', 'user-2'])(
    'discards an old refresh result without replacing or signing out a new login for %s',
    async (userId) => {
      const pendingRefresh = deferred<ReturnType<typeof makeSession>>();
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(response(401));
      const { api, client, store, storage } = setup(fetchImpl);
      await store.getState().signIn('parent@example.com', 'password');
      api.refresh.mockReturnValue(pendingRefresh.promise);
      const request = client('/api/service-registrations', { method: 'POST' });
      await vi.waitFor(() => expect(api.refresh).toHaveBeenCalledOnce());
      api.login.mockResolvedValue(makeSession('access-b', 'refresh-b', userId));
      await store.getState().signIn('other@example.com', 'password');
      pendingRefresh.resolve(makeSession('access-a-new', 'refresh-a-new'));

      await expect(request).rejects.toMatchObject({ status: 401 });
      expect(fetchImpl).toHaveBeenCalledOnce();
      expect(store.getState().accessToken).toBe('access-b');
      expect(storage.setRefreshToken).toHaveBeenLastCalledWith('refresh-b');
      expect(api.logout).not.toHaveBeenCalled();
    },
  );

  it('does not sign out the new account when the initiating refresh is rejected', async () => {
    let rejectRefresh!: (error: unknown) => void;
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(response(401));
    const { api, client, store } = setup(fetchImpl);
    await store.getState().signIn('parent@example.com', 'password');
    api.refresh.mockImplementation(
      () =>
        new Promise((_, reject) => {
          rejectRefresh = reject;
        }),
    );
    const request = client('/api/service-registrations');
    await vi.waitFor(() => expect(api.refresh).toHaveBeenCalledOnce());
    api.login.mockResolvedValue(makeSession('access-b', 'refresh-b', 'user-2'));
    await store.getState().signIn('other@example.com', 'password');
    rejectRefresh({ status: 401 });

    await expect(request).rejects.toMatchObject({ status: 401 });
    expect(store.getState().accessToken).toBe('access-b');
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(api.logout).not.toHaveBeenCalled();
  });

  it('keeps concurrent refresh requests separate for different accounts', async () => {
    const oldRefresh = deferred<ReturnType<typeof makeSession>>();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(async (_, init) =>
        response(
          new Headers(init?.headers).get('Authorization') ===
            'Bearer access-b-new'
            ? 200
            : 401,
        ),
      );
    const { api, client, store } = setup(fetchImpl);
    await store.getState().signIn('parent@example.com', 'password');
    api.refresh
      .mockReturnValueOnce(oldRefresh.promise)
      .mockResolvedValue(
        makeSession('access-b-new', 'refresh-b-new', 'user-2'),
      );
    const first = client('/api/service-registrations');
    await vi.waitFor(() => expect(api.refresh).toHaveBeenCalledOnce());
    api.login.mockResolvedValue(makeSession('access-b', 'refresh-b', 'user-2'));
    await store.getState().signIn('other@example.com', 'password');
    const second = client('/api/service-registrations');
    await vi.waitFor(() => expect(api.refresh).toHaveBeenCalledTimes(2));
    await expect(second).resolves.toMatchObject({ status: 200 });
    oldRefresh.resolve(makeSession('access-a-new', 'refresh-a-new'));
    await expect(first).rejects.toMatchObject({ status: 401 });
    expect(api.refresh.mock.calls).toEqual([['refresh-old'], ['refresh-b']]);
    expect(store.getState().accessToken).toBe('access-b-new');
  });

  it('rejects a refresh response belonging to another account before retrying', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(response(401));
    const { api, client, store, storage } = setup(fetchImpl);
    await store.getState().signIn('parent@example.com', 'password');
    api.refresh.mockResolvedValue(
      makeSession('access-b', 'refresh-b', 'user-2'),
    );
    await expect(client('/api/service-registrations')).rejects.toMatchObject({
      status: 401,
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(storage.setRefreshToken).not.toHaveBeenCalledWith('refresh-b');
  });
});
