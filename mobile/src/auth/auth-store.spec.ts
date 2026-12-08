import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuthStore } from './auth-store';

vi.mock('expo-secure-store', () => ({
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
  deleteItemAsync: vi.fn(),
}));

function makeSession(
  role: 'DRIVER' | 'PARENT' | 'ADMIN' = 'PARENT',
  suffix = 'next',
) {
  return {
    user: {
      id: 'user-1',
      name: 'Guardian User',
      email: 'guardian@example.com',
      role,
      schoolId: 'school-1',
    },
    session: {
      tokenType: 'Bearer' as const,
      accessToken: `access-${suffix}`,
      refreshToken: `refresh-${suffix}`,
      accessTokenExpiresIn: 900,
      refreshTokenExpiresIn: 604800,
    },
  };
}

function setup() {
  const storage = {
    getRefreshToken: vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValue(null),
    setRefreshToken: vi
      .fn<(token: string) => Promise<void>>()
      .mockResolvedValue(undefined),
    clearRefreshToken: vi
      .fn<() => Promise<void>>()
      .mockResolvedValue(undefined),
  };
  const api = {
    login: vi.fn(),
    refresh: vi.fn(),
    logout: vi.fn().mockResolvedValue(undefined),
    me: vi.fn(),
  };
  const store = createAuthStore({ storage, api } as never);
  store.setState({ status: 'signedOut' });
  return { api, storage, store };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((ready) => (resolve = ready));
  return { promise, resolve };
}

describe('auth store', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('stores the refresh token and keeps access token in the active session', async () => {
    const { api, storage, store } = setup();
    api.login.mockResolvedValue(makeSession('DRIVER', 'login'));

    await store.getState().signIn('driver@example.com', 'password');

    expect(storage.setRefreshToken).toHaveBeenCalledWith('refresh-login');
    expect(store.getState()).toMatchObject({
      status: 'signedIn',
      accessToken: 'access-login',
      refreshToken: 'refresh-login',
      user: { role: 'DRIVER' },
    });
  });

  it('rotates stored refresh token before hydrating the current user', async () => {
    const { api, storage, store } = setup();
    const events: string[] = [];
    storage.getRefreshToken.mockImplementation(async () => {
      events.push('read');
      return 'refresh-old';
    });
    storage.setRefreshToken.mockImplementation(async (token) => {
      events.push(`save:${token}`);
    });
    api.refresh.mockImplementation(async () => {
      events.push('refresh');
      return makeSession('PARENT', 'rotated');
    });
    api.me.mockImplementation(async () => {
      events.push('me');
      return { user: makeSession('PARENT', 'me').user };
    });

    await store.getState().restoreSession();

    expect(events).toEqual(['read', 'refresh', 'save:refresh-rotated', 'me']);
    expect(store.getState()).toMatchObject({
      status: 'signedIn',
      user: { role: 'PARENT' },
    });
  });

  it('does not expose authenticated routes before /me confirms the restored user', async () => {
    const { api, storage, store } = setup();
    storage.getRefreshToken.mockResolvedValue('refresh-old');
    api.refresh.mockResolvedValue(makeSession('PARENT', 'rotated'));

    let confirmMeStarted!: () => void;
    let resolveMe!: (value: {
      user: ReturnType<typeof makeSession>['user'];
    }) => void;
    const meStarted = new Promise<void>(
      (resolve) => (confirmMeStarted = resolve),
    );
    api.me.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveMe = resolve;
          confirmMeStarted();
        }),
    );

    const restore = store.getState().restoreSession();
    await meStarted;

    expect(store.getState().status).toBe('restoring');
    resolveMe({ user: makeSession('PARENT', 'confirmed').user });
    await restore;
    expect(store.getState().status).toBe('signedIn');
  });

  it('does not apply a stale restoration result over a later login', async () => {
    const { api, storage, store } = setup();
    storage.getRefreshToken.mockResolvedValue('refresh-old');
    api.refresh.mockResolvedValue(makeSession('PARENT', 'restored'));
    const me = deferred<{ user: ReturnType<typeof makeSession>['user'] }>();
    api.me.mockReturnValue(me.promise);
    const restore = store.getState().restoreSession();
    await vi.waitFor(() => expect(api.me).toHaveBeenCalledOnce());
    const next = makeSession('PARENT', 'new-login');
    next.user.id = 'user-2';
    api.login.mockResolvedValue(next);
    await store.getState().signIn('other@example.com', 'password');
    me.resolve({ user: makeSession('PARENT', 'restored').user });
    await restore;
    expect(store.getState()).toMatchObject({
      status: 'signedIn',
      user: { id: 'user-2' },
      accessToken: 'access-new-login',
      refreshToken: 'refresh-new-login',
    });
  });

  it('revokes and rejects roles outside driver and parent', async () => {
    const { api, storage, store } = setup();
    api.login.mockResolvedValue(makeSession('ADMIN', 'admin'));

    await expect(
      store.getState().signIn('admin@example.com', 'password'),
    ).rejects.toThrow();

    expect(api.logout).toHaveBeenCalledWith('refresh-admin');
    expect(storage.setRefreshToken).not.toHaveBeenCalled();
    expect(store.getState()).toMatchObject({
      status: 'signedOut',
      accessToken: null,
      user: null,
    });
  });

  it('retains credentials and offers retry after a transient restore failure', async () => {
    const { api, storage, store } = setup();
    storage.getRefreshToken.mockResolvedValue('refresh-old');
    api.refresh
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockResolvedValueOnce(makeSession('PARENT', 'retry'));
    api.me.mockResolvedValue({ user: makeSession('PARENT', 'me').user });

    await store.getState().restoreSession();

    expect(store.getState()).toMatchObject({
      status: 'unavailable',
      refreshToken: 'refresh-old',
    });
    await store.getState().restoreSession();
    expect(store.getState()).toMatchObject({
      status: 'signedIn',
      refreshToken: 'refresh-retry',
    });
  });

  it('clears session after an invalid refresh token', async () => {
    const { api, storage, store } = setup();
    storage.getRefreshToken.mockResolvedValue('refresh-expired');
    api.refresh.mockRejectedValue({ status: 401 });

    await store.getState().restoreSession();

    expect(storage.clearRefreshToken).toHaveBeenCalledOnce();
    expect(store.getState()).toMatchObject({
      status: 'signedOut',
      refreshToken: null,
      user: null,
    });
  });

  it('always clears local credentials when logout request fails', async () => {
    const { api, storage, store } = setup();
    api.login.mockResolvedValue(makeSession('PARENT', 'login'));
    await store.getState().signIn('parent@example.com', 'password');
    api.logout.mockRejectedValue(new Error('network unavailable'));

    await store.getState().signOut();

    expect(storage.clearRefreshToken).toHaveBeenCalledOnce();
    expect(store.getState()).toMatchObject({
      status: 'signedOut',
      accessToken: null,
      user: null,
    });
  });

  it('still revokes the session if clearing secure storage fails', async () => {
    const { api, storage, store } = setup();
    api.login.mockResolvedValue(makeSession('PARENT', 'login'));
    await store.getState().signIn('guardian@example.com', 'password');
    storage.clearRefreshToken.mockRejectedValue(
      new Error('secure storage unavailable'),
    );
    await expect(store.getState().signOut()).rejects.toThrow(
      'secure storage unavailable',
    );
    expect(store.getState().status).toBe('signedOut');
    expect(api.logout).toHaveBeenCalledWith('refresh-login');
  });

  it('shares a refresh across simultaneous requests', async () => {
    const { api, store } = setup();
    api.login.mockResolvedValue(makeSession('PARENT', 'login'));
    await store.getState().signIn('parent@example.com', 'password');
    let resolveRefresh!: (session: ReturnType<typeof makeSession>) => void;
    api.refresh.mockImplementation(
      () => new Promise((resolve) => (resolveRefresh = resolve)),
    );

    const first = store.getState().refreshAccessToken('access-login');
    const second = store.getState().refreshAccessToken('access-login');
    resolveRefresh(makeSession('PARENT', 'concurrent'));

    await expect(Promise.all([first, second])).resolves.toEqual([
      'access-concurrent',
      'access-concurrent',
    ]);
    expect(api.refresh).toHaveBeenCalledOnce();
  });

  it('keeps a new login after an older refresh token write finishes', async () => {
    const { api, storage, store } = setup();
    api.login.mockResolvedValue(makeSession('PARENT', 'login'));
    await store.getState().signIn('guardian@example.com', 'password');
    let finishWrite!: () => void;
    storage.setRefreshToken.mockImplementation((token) =>
      token === 'refresh-rotated'
        ? new Promise<void>((resolve) => (finishWrite = resolve))
        : Promise.resolve(),
    );
    api.refresh.mockResolvedValue(makeSession('PARENT', 'rotated'));
    const refresh = store.getState().refreshAccessToken('access-login');
    await vi.waitFor(() => expect(finishWrite).toBeTypeOf('function'));
    const next = makeSession('PARENT', 'other');
    next.user.id = 'user-2';
    api.login.mockResolvedValue(next);
    const login = store.getState().signIn('other@example.com', 'password');
    await Promise.resolve();
    finishWrite();
    await Promise.all([refresh, login]);
    expect(store.getState()).toMatchObject({
      user: { id: 'user-2' },
      accessToken: 'access-other',
      refreshToken: 'refresh-other',
    });
    expect(storage.setRefreshToken).toHaveBeenLastCalledWith('refresh-other');
  });

  it('changes the login generation on login and logout but keeps it during token rotation', async () => {
    const { api, store } = setup();
    const initialGeneration = store.getState().sessionGeneration;
    api.login.mockResolvedValue(makeSession('PARENT', 'login'));
    await store.getState().signIn('guardian@example.com', 'password');
    const loginGeneration = store.getState().sessionGeneration;
    expect(loginGeneration).not.toBe(initialGeneration);
    api.refresh.mockResolvedValue(makeSession('PARENT', 'rotated'));
    await store.getState().refreshAccessToken('access-login');
    expect(store.getState().sessionGeneration).toBe(loginGeneration);
    await store.getState().signOut();
    const logoutGeneration = store.getState().sessionGeneration;
    expect(logoutGeneration).not.toBe(loginGeneration);
    await store.getState().signIn('guardian@example.com', 'password');
    expect(store.getState().sessionGeneration).not.toBe(logoutGeneration);
    expect(store.getState().sessionGeneration).not.toBe(loginGeneration);
  });

  it('clears a login when its refresh token rotates while logout is queued', async () => {
    const { api, storage, store } = setup();
    api.login.mockResolvedValue(makeSession('PARENT', 'login'));
    await store.getState().signIn('guardian@example.com', 'password');
    const write = deferred<void>();
    storage.setRefreshToken.mockImplementation((token) =>
      token === 'refresh-rotated' ? write.promise : Promise.resolve(),
    );
    api.refresh.mockResolvedValue(makeSession('PARENT', 'rotated'));
    const refresh = store.getState().refreshAccessToken('access-login');
    await vi.waitFor(() =>
      expect(storage.setRefreshToken).toHaveBeenCalledWith('refresh-rotated'),
    );
    const logout = store.getState().signOut();
    write.resolve();
    await Promise.all([refresh, logout]);
    expect(store.getState()).toMatchObject({
      status: 'signedOut',
      accessToken: null,
      refreshToken: null,
      user: null,
    });
    expect(storage.clearRefreshToken).toHaveBeenCalledOnce();
    expect(api.logout).toHaveBeenCalledWith('refresh-rotated');
  });

  it('revokes the old logout token without clearing an independent later login', async () => {
    const { api, storage, store } = setup();
    api.login.mockResolvedValue(makeSession('PARENT', 'login'));
    await store.getState().signIn('guardian@example.com', 'password');
    const write = deferred<void>();
    storage.setRefreshToken.mockImplementation((token) =>
      token === 'refresh-rotated' ? write.promise : Promise.resolve(),
    );
    api.refresh.mockResolvedValue(makeSession('PARENT', 'rotated'));
    const refresh = store.getState().refreshAccessToken('access-login');
    await vi.waitFor(() =>
      expect(storage.setRefreshToken).toHaveBeenCalledWith('refresh-rotated'),
    );
    api.login.mockResolvedValue(makeSession('PARENT', 'next-login'));
    const login = store.getState().signIn('guardian@example.com', 'password');
    await Promise.resolve();
    const logout = store.getState().signOut();
    write.resolve();
    await Promise.all([refresh, login, logout]);
    expect(store.getState()).toMatchObject({
      status: 'signedIn',
      accessToken: 'access-next-login',
      refreshToken: 'refresh-next-login',
    });
    expect(storage.clearRefreshToken).not.toHaveBeenCalled();
    expect(api.logout).toHaveBeenCalledWith('refresh-login');
    expect(api.logout).toHaveBeenCalledOnce();
    expect(api.logout).not.toHaveBeenCalledWith('refresh-next-login');
    expect(storage.setRefreshToken).toHaveBeenLastCalledWith(
      'refresh-next-login',
    );
  });

  it.each(['unsupported role', 'secure storage failure'])(
    'cleans up %s without a stalled revocation blocking the session queue',
    async (failure) => {
      const { api, storage, store } = setup();
      api.login.mockResolvedValue(makeSession('PARENT', 'login'));
      await store.getState().signIn('guardian@example.com', 'password');
      const revoke = deferred<void>();
      api.logout.mockReturnValue(revoke.promise);
      let failed: Promise<unknown>;
      if (failure === 'unsupported role') {
        api.login.mockResolvedValue(makeSession('ADMIN', 'rejected'));
        failed = store
          .getState()
          .signIn('admin@example.com', 'password')
          .catch((error) => error);
      } else {
        api.refresh.mockResolvedValue(makeSession('PARENT', 'rejected'));
        storage.setRefreshToken.mockRejectedValue(
          new Error('secure storage unavailable'),
        );
        failed = store
          .getState()
          .refreshAccessToken('access-login')
          .catch((error) => error);
      }
      try {
        await vi.waitFor(() =>
          expect(storage.clearRefreshToken).toHaveBeenCalledOnce(),
        );
        expect(await failed).toBeInstanceOf(Error);
        expect(store.getState()).toMatchObject({
          status: 'signedOut',
          accessToken: null,
          refreshToken: null,
        });
        await store.getState().signOut();
        storage.setRefreshToken.mockResolvedValue(undefined);
        api.login.mockResolvedValue(makeSession('PARENT', 'next-login'));
        await store.getState().signIn('guardian@example.com', 'password');
        expect(store.getState().accessToken).toBe('access-next-login');
        expect(api.logout).toHaveBeenCalledWith('refresh-rejected');
      } finally {
        revoke.resolve();
        await failed;
      }
    },
  );

  it('completes local logout even if remote revocation never responds', async () => {
    const { api, store } = setup();
    api.login.mockResolvedValue(makeSession('PARENT', 'login'));
    await store.getState().signIn('guardian@example.com', 'password');
    const revoke = deferred<void>();
    api.logout.mockReturnValue(revoke.promise);
    let completed = false;
    const logout = store
      .getState()
      .signOut()
      .then(() => {
        completed = true;
      });
    try {
      await vi.waitFor(() => expect(completed).toBe(true));
      expect(store.getState().status).toBe('signedOut');
    } finally {
      revoke.resolve();
      await logout;
    }
  });
});

it('revokes a newly created session when secure storage cannot save its refresh token', async () => {
  const { api, storage, store } = setup();
  api.login.mockResolvedValue(makeSession('PARENT', 'login'));
  storage.setRefreshToken.mockRejectedValue(
    new Error('secure storage unavailable'),
  );

  await expect(
    store.getState().signIn('parent@example.com', 'password'),
  ).rejects.toThrow('secure storage unavailable');

  expect(api.logout).toHaveBeenCalledWith('refresh-login');
  expect(store.getState()).toMatchObject({
    status: 'signedOut',
    accessToken: null,
    user: null,
  });
});
