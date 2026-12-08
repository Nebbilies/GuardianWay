import { create } from 'zustand';

import {
  authApi,
  HttpError,
  type AuthSessionResponse,
  type AuthUser,
} from './auth-api';
import { tokenStorage } from './token-storage';

type SessionStatus = 'restoring' | 'signedOut' | 'signedIn' | 'unavailable';
type TokenStorage = typeof tokenStorage;
type AuthApi = typeof authApi;

type AuthState = {
  status: SessionStatus;
  sessionGeneration: number;
  user: AuthUser | null;
  accessToken: string | null;
  refreshToken: string | null;
  restoreError: string | null;
  restoreSession: () => Promise<void>;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  refreshAccessToken: (rejectedAccessToken?: string) => Promise<string | null>;
};

type AuthStoreDependencies = { api: AuthApi; storage: TokenStorage };

export class UnsupportedRoleError extends Error {
  constructor() {
    super('Ứng dụng chỉ hỗ trợ tài khoản tài xế và phụ huynh');
    this.name = 'UnsupportedRoleError';
  }
}

const initialState = {
  status: 'restoring' as SessionStatus,
  sessionGeneration: 0,
  user: null,
  accessToken: null,
  refreshToken: null,
  restoreError: null,
};

function isSupportedRole(user: AuthUser) {
  return user.role === 'DRIVER' || user.role === 'PARENT';
}

function isUnauthorized(error: unknown) {
  return error instanceof HttpError
    ? error.status === 401
    : typeof error === 'object' &&
        error !== null &&
        'status' in error &&
        error.status === 401;
}

export function createAuthStore({ api, storage }: AuthStoreDependencies) {
  const refreshRequests = new Map<number, Promise<string | null>>();
  // Keep secure storage writes and in-memory session changes in the same order.
  let sessionUpdate: Promise<unknown> = Promise.resolve();
  function updateSession<T>(change: () => Promise<T>) {
    const pending = sessionUpdate.then(change, change);
    sessionUpdate = pending.catch(() => undefined);
    return pending;
  }

  return create<AuthState>((set, get) => {
    const resetSession = () =>
      set({
        ...initialState,
        status: 'signedOut',
        sessionGeneration: get().sessionGeneration + 1,
      });

    const revokeSession = async (refreshToken: string | null) => {
      if (!refreshToken) return;
      try {
        await api.logout(refreshToken);
      } catch {
        // Remote revocation must not delay or undo local cleanup.
      }
    };

    const clearSession = async () => {
      try {
        await storage.clearRefreshToken();
      } finally {
        resetSession();
      }
    };
    const clearStoredSession = async (
      expectedGeneration: number,
      initialRefreshToken: string | null = null,
    ) => {
      let refreshToken = initialRefreshToken;
      try {
        await updateSession(async () => {
          if (get().sessionGeneration !== expectedGeneration) return;
          refreshToken = get().refreshToken;
          await clearSession();
        });
      } finally {
        void revokeSession(refreshToken);
      }
    };

    const applySession = async (
      session: AuthSessionResponse,
      expectedGeneration?: number,
    ) => {
      try {
        return await updateSession(async () => {
          if (
            expectedGeneration !== undefined &&
            get().sessionGeneration !== expectedGeneration
          )
            return null;
          if (!isSupportedRole(session.user)) {
            await clearSession();
            throw new UnsupportedRoleError();
          }

          try {
            await storage.setRefreshToken(session.session.refreshToken);
          } catch (error) {
            await clearSession();
            throw error;
          }
          set({
            status:
              expectedGeneration !== undefined && get().status === 'restoring'
                ? 'restoring'
                : 'signedIn',
            sessionGeneration:
              get().sessionGeneration +
              (expectedGeneration === undefined ? 1 : 0),
            user: session.user,
            accessToken: session.session.accessToken,
            refreshToken: session.session.refreshToken,
            restoreError: null,
          });
          return session.session.accessToken;
        });
      } catch (error) {
        void revokeSession(session.session.refreshToken);
        throw error;
      }
    };

    const refresh = async () => {
      const current = get();
      if (!current.refreshToken) {
        return null;
      }

      const session = await api.refresh(current.refreshToken);
      if (
        current.user &&
        (session.user.id !== current.user.id ||
          session.user.schoolId !== current.user.schoolId ||
          session.user.role !== current.user.role)
      ) {
        throw new HttpError(401, 'Phiên đăng nhập không hợp lệ');
      }
      return applySession(session, current.sessionGeneration);
    };

    return {
      ...initialState,

      async restoreSession() {
        const generation = get().sessionGeneration;
        set({ status: 'restoring', restoreError: null });
        try {
          const storedRefreshToken = await storage.getRefreshToken();
          if (get().sessionGeneration !== generation) return;
          if (!storedRefreshToken) {
            await clearStoredSession(generation);
            return;
          }

          set({ refreshToken: storedRefreshToken });
          const accessToken = await get().refreshAccessToken();
          if (get().sessionGeneration !== generation) return;
          if (!accessToken) {
            await clearStoredSession(generation);
            return;
          }

          const { user } = await api.me(accessToken);
          if (get().sessionGeneration !== generation) return;
          if (!isSupportedRole(user)) {
            await clearStoredSession(generation);
            return;
          }
          set({ user, status: 'signedIn', restoreError: null });
        } catch (error) {
          if (get().sessionGeneration !== generation) return;
          if (isUnauthorized(error) || error instanceof UnsupportedRoleError) {
            if (get().status !== 'signedOut' || get().refreshToken !== null) {
              await clearStoredSession(generation);
            }
            return;
          }

          set({
            status: 'unavailable',
            restoreError:
              'Không thể khôi phục phiên. Kiểm tra kết nối rồi thử lại.',
          });
        }
      },

      async signIn(email, password) {
        const session = await api.login(email, password);
        await applySession(session);
      },

      async signOut() {
        const { sessionGeneration, refreshToken } = get();
        await clearStoredSession(sessionGeneration, refreshToken);
      },

      async refreshAccessToken(rejectedAccessToken) {
        const { accessToken, refreshToken, sessionGeneration } = get();
        if (
          rejectedAccessToken &&
          accessToken &&
          accessToken !== rejectedAccessToken
        ) {
          return accessToken;
        }
        if (!refreshToken) return null;
        let request = refreshRequests.get(sessionGeneration);
        if (!request) {
          request = refresh().finally(() => {
            refreshRequests.delete(sessionGeneration);
          });
          refreshRequests.set(sessionGeneration, request);
        }
        try {
          return await request;
        } catch (error) {
          if (isUnauthorized(error)) {
            await clearStoredSession(sessionGeneration);
          }
          throw error;
        }
      },
    };
  });
}

export const useAuthStore = createAuthStore({
  api: authApi,
  storage: tokenStorage,
});
export type AuthStore = typeof useAuthStore;
