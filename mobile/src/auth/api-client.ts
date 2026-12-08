import { getApiUrl, HttpError } from './auth-api';
import { useAuthStore, type AuthStore } from './auth-store';

type ApiClientOptions = {
  store: AuthStore;
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
};

export function createApiClient({
  store,
  fetchImpl = fetch,
}: ApiClientOptions) {
  return async function apiRequest(path: string, init: RequestInit = {}) {
    const { accessToken, user, status } = store.getState();
    if (!accessToken || !user || status !== 'signedIn') {
      throw new HttpError(401, 'Phiên đăng nhập không hợp lệ');
    }

    const assertAccount = () => {
      const current = store.getState();
      if (
        current.status !== 'signedIn' ||
        current.user?.id !== user.id ||
        current.user.schoolId !== user.schoolId ||
        current.user.role !== user.role
      ) {
        throw new HttpError(401, 'Phiên đăng nhập không hợp lệ');
      }
      return current;
    };
    const send = (token: string) => {
      if (assertAccount().accessToken !== token) {
        throw new HttpError(401, 'Phiên đăng nhập không hợp lệ');
      }
      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${token}`);
      return fetchImpl(getApiUrl(path), { ...init, headers });
    };

    const response = await send(accessToken);
    assertAccount();
    if (response.status !== 401) {
      return response;
    }

    try {
      const refreshedAccessToken = await store
        .getState()
        .refreshAccessToken(accessToken);
      assertAccount();
      if (!refreshedAccessToken) {
        await store.getState().signOut();
        return response;
      }

      const retryResponse = await send(refreshedAccessToken);
      assertAccount();
      if (retryResponse.status === 401) {
        await store.getState().signOut();
      }
      return retryResponse;
    } catch (error) {
      assertAccount();
      if (error instanceof HttpError && error.status === 401) {
        return response;
      }
      throw error;
    }
  };
}

export const apiRequest = createApiClient({ store: useAuthStore });
