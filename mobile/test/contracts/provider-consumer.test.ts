import { createRequire } from 'node:module';
import { afterEach, expect, it, vi } from 'vitest';
import { authApi } from '../../src/auth/auth-api';
import { createRegistrationApi } from '../../src/transport/registrations/api';
import { createAbsenceApi } from '../../src/transport/absences/api';
import {
  createStopChangeApi,
  decodeContext,
  decodeStopChange,
  decodeStopChangePage,
  stopChangeInput,
} from '../../src/transport/stop-changes/api';
import {
  decodeAbsenceDetail,
  decodeAbsencePage,
  decodeAbsenceReceipt,
  type AbsenceInput,
} from '../../src/transport/absences/contracts';
import { createDriverTripApi } from '../../src/transport/trips/api';
import { createTripResultsApi } from '../../src/transport/trip-results/api';
import { createTrackingApi } from '../../src/transport/trip-tracking/api';
import {
  decodeTrackingDetail,
  decodeTrackingPage,
} from '../../src/transport/trip-tracking/contracts';
import {
  decodePupils,
  decodeTrips,
  rangeIsValid,
} from '../../src/transport/trip-results/contracts';
import {
  decodeDriverTripDetail,
  decodeDriverTripPage,
  decodeDriverManifest,
  decodeGpsReceipt,
  type GpsSample,
  decodeManualAttendanceReceipt,
  type ManualAttendanceInput,
  decodeSchoolContext,
  decodeTripStart,
  type StartTripInput,
} from '../../src/transport/trips/contracts';
import {
  decodeLinkedStudents,
  decodeServicePoints,
  decodeRegistration,
  decodeRegistrationPage,
  type RegistrationInput,
} from '../../src/transport/registrations/contracts';
import {
  decodeAuthSession,
  decodeCurrentUser,
  decodeLogout,
  decodeErrorMessage,
} from '../../src/auth/auth-contract';
type Case = {
  id: string;
  request: { path: string; method: string; body?: Record<string, unknown> };
  response: { status: number; body: unknown };
};
const requireFromTest = createRequire(import.meta.url);
const { loadCases, consumed, clientCases } = requireFromTest(
  '../../../scripts/contract-cases.cjs',
) as {
  loadCases: () => { cases: Case[] };
  clientCases: (app: string) => string[];
  consumed: (app: string, ids: string[]) => void;
};
const ids = clientCases('mobile');
const records = loadCases().cases.filter((record) => ids.includes(record.id));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
it('keeps mobile auth compatible with real backend response shapes and accepted request bodies', async () => {
  vi.stubEnv('EXPO_PUBLIC_API_URL', 'http://provider.test');
  for (const record of records) {
    if (record.id === 'problem.credentials') {
      expect(decodeErrorMessage(record.response.body)).toBe(
        'Invalid email or password',
      );
      continue;
    }
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify(record.response.body), {
          status: record.response.status,
        }),
    );
    vi.stubGlobal('fetch', fetch);
    let result: unknown, expected: unknown;
    const registrations = createRegistrationApi((path, init = {}) =>
      globalThis.fetch('http://provider.test' + path, init),
    );
    const trips = createDriverTripApi((path, init = {}) =>
      globalThis.fetch('http://provider.test' + path, init),
    );
    const absences = createAbsenceApi((path, init = {}) =>
      globalThis.fetch('http://provider.test' + path, init),
    );
    switch (record.id) {
      case 'stop-changes.parent.context':
      case 'stop-changes.parent.submit':
      case 'stop-changes.parent.replay':
      case 'stop-changes.parent.detail':
      case 'stop-changes.parent.history': {
        const api = createStopChangeApi((path, init) =>
          globalThis.fetch('http://provider.test' + path, init),
        );
        const params = new URL(record.request.path, 'http://provider.test')
          .searchParams;
        if (record.id === 'stop-changes.parent.context') {
          result = await api.context({
            studentId: params.get('studentId')!,
            serviceDate: params.get('serviceDate')!,
            direction: 'PICKUP',
          });
          expected = decodeContext(record.response.body);
        } else if (record.id === 'stop-changes.parent.history') {
          result = await api.list(1);
          expected = decodeStopChangePage(record.response.body);
        } else if (record.id === 'stop-changes.parent.detail') {
          result = await api.get(record.request.path.split('/')[3]!);
          expected = decodeStopChange(record.response.body);
        } else {
          const body = record.request.body!;
          const input = stopChangeInput(
            {
              studentId: String(body.studentId),
              serviceDate: String(body.serviceDate),
              direction: 'PICKUP',
            },
            String(body.requestedStopId),
            String(body.reason),
          );
          result = await api.submit({
            ...input!,
            requestId: String(body.requestId),
          });
          expected = decodeStopChange(record.response.body);
        }
        break;
      }
      case 'trip-results.parent.list':
      case 'trip-results.parent.empty':
      case 'trip-results.parent.detail':
      case 'trip-results.parent.denied': {
        const tripResults = createTripResultsApi((path, init) =>
          globalThis.fetch('http://provider.test' + path, init),
        );
        const url = new URL(record.request.path, 'http://provider.test');
        const studentId = url.searchParams.get('studentId')!;
        const signal = new AbortController().signal;
        if (
          record.id === 'trip-results.parent.detail' ||
          record.id === 'trip-results.parent.denied'
        ) {
          result = await tripResults
            .pupil(url.pathname.split('/')[3]!, studentId, signal)
            .catch((error) => error);
          if (record.id === 'trip-results.parent.denied') {
            expect(result).toMatchObject({ status: 404 });
            expected = result;
          } else expected = decodePupils(record.response.body);
        } else {
          result = await tripResults.list(
            {
              studentId,
              dateFrom: url.searchParams.get('dateFrom')!,
              dateTo: url.searchParams.get('dateTo')!,
            },
            signal,
          );
          expected = decodeTrips(record.response.body);
        }
        break;
      }
      case 'trip-tracking.parent.list':
      case 'trip-tracking.parent.detail': {
        const tracking = createTrackingApi((path, init) =>
          globalThis.fetch('http://provider.test' + path, init),
        );
        const url = new URL(record.request.path, 'http://provider.test');
        const studentId = url.searchParams.get('studentId')!;
        const signal = new AbortController().signal;
        if (record.id === 'trip-tracking.parent.detail') {
          result = await tracking.detail(
            url.pathname.split('/')[3]!,
            studentId,
            signal,
          );
          expected = decodeTrackingDetail(record.response.body);
        } else {
          result = await tracking.list(
            studentId,
            url.searchParams.get('serviceDate')!,
            1,
            signal,
          );
          expected = decodeTrackingPage(record.response.body);
        }
        break;
      }
      case 'absences.applied':
      case 'absences.pending':
        result = await absences.submit(record.request.body as AbsenceInput);
        expected = decodeAbsenceReceipt(record.response.body);
        break;
      case 'absences.detail':
        result = await absences.get(record.request.path.split('/')[3]!);
        expected = decodeAbsenceDetail(record.response.body);
        break;
      case 'absences.history':
        result = await absences.list(1);
        expected = decodeAbsencePage(record.response.body);
        break;
      case 'driver-trips.school':
        result = await trips.school();
        expected = decodeSchoolContext(record.response.body);
        break;
      case 'driver-trips.open':
        result = await trips.list({ status: 'OPEN' });
        expected = decodeDriverTripPage(record.response.body);
        break;
      case 'driver-trips.passengers':
      case 'driver-trips.attendance.manifest':
        result = await trips.passengers(record.request.path.split('/')[3]!);
        expected = decodeDriverManifest(record.response.body);
        break;
      case 'driver-trips.gps.record':
      case 'driver-trips.gps.replay': {
        const receipt = decodeGpsReceipt(record.response.body);
        const sample = record.request.body as GpsSample;
        expect(receipt.replayed).toBe(record.id.endsWith('.replay'));
        result = await trips.gps(
          {
            tripId: record.request.path.split('/')[3]!,
            assignmentId: receipt.position.assignmentId,
            vehicleId: receipt.position.vehicleId,
            trackingSessionId: sample.trackingSessionId,
            sourceDeviceKey: sample.sourceDeviceKey,
          },
          sample,
        );
        expected = receipt;
        break;
      }
      case 'driver-trips.attendance.record':
      case 'driver-trips.attendance.replay': {
        const receipt = decodeManualAttendanceReceipt(record.response.body);
        result = await trips.manualAttendance(
          record.request.path.split('/')[3]!,
          record.request.body as ManualAttendanceInput,
          receipt.event.studentId,
          receipt.event.vehicleId,
        );
        expected = receipt;
        break;
      }
      case 'driver-trips.list':
        result = await trips.list('2026-09-04');
        expected = decodeDriverTripPage(record.response.body);
        break;
      case 'driver-trips.detail':
      case 'driver-trips.recovery':
        result = await trips.get(record.request.path.split('/')[3]!);
        expected = decodeDriverTripDetail(record.response.body);
        break;
      case 'driver-trips.start':
        result = await trips.start(
          record.request.path.split('/')[3]!,
          record.request.body as StartTripInput,
        );
        expected = decodeTripStart(record.response.body);
        break;
      case 'problem.driver-trips.forbidden':
      case 'problem.driver-trips.version':
      case 'problem.driver-trips.state':
        result = await trips
          .start(
            record.request.path.split('/')[3]!,
            record.request.body as StartTripInput,
          )
          .catch((error) => error);
        expect(result).toMatchObject({
          status: record.response.status,
          code: (record.response.body as { code: string }).code,
        });
        expected = result;
        break;
      case 'registrations.parent.students':
        result = await registrations.students();
        expected = decodeLinkedStudents(record.response.body);
        break;
      case 'registrations.parent.points':
        result = await registrations.servicePoints();
        expected = decodeServicePoints(record.response.body);
        break;
      case 'registrations.list':
        result = await registrations.list();
        expected = decodeRegistrationPage(record.response.body);
        break;
      case 'registrations.detail':
      case 'registrations.parent.reviewed':
        result = await registrations.get(record.request.path.split('/')[3]!);
        expected = decodeRegistration(record.response.body);
        break;
      case 'registrations.parent.submit':
      case 'registrations.parent.address-submit':
        result = await registrations.submit(
          record.request.body as RegistrationInput,
        );
        expected = decodeRegistration(record.response.body);
        break;
      case 'registrations.parent.forbidden':
        result = await registrations
          .submit(record.request.body as RegistrationInput)
          .catch((error) => error);
        expect(result).toMatchObject({
          status: 403,
          code: 'AUTHORIZATION_ERROR',
        });
        expected = result;
        break;
      case 'auth.mobile.login':
        result = await authApi.login(
          String(record.request.body!.email),
          String(record.request.body!.password),
        );
        expected = decodeAuthSession(record.response.body);
        break;
      case 'auth.mobile.refresh':
        result = await authApi.refresh(
          String(record.request.body!.refreshToken),
        );
        expected = decodeAuthSession(record.response.body);
        break;
      case 'auth.mobile.logout':
        result = await authApi.logout(
          String(record.request.body!.refreshToken),
        );
        expected = decodeLogout(record.response.body);
        break;
      case 'auth.me':
        result = await authApi.me('opaque-access-token');
        expected = decodeCurrentUser(record.response.body);
        break;
    }
    expect(result).toEqual(expected);
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(url).pathname + new URL(url).search).toBe(
      record.request.path,
    );
    expect(init.method ?? 'GET').toBe(record.request.method);
    expect(init.body ? JSON.parse(String(init.body)) : undefined).toEqual(
      record.request.body,
    );
    if (record.id === 'auth.me')
      expect(init.headers).toEqual({
        Authorization: 'Bearer opaque-access-token',
      });
  }
  consumed('mobile', ids);
});
it('rejects incomplete sessions and invalid roles or token lifetimes', () => {
  const body = records.find((record) => record.id === 'auth.mobile.login')!
    .response.body as {
    user: Record<string, unknown>;
    session: Record<string, unknown>;
  };
  expect(() => decodeAuthSession({ user: body.user })).toThrow();
  expect(() =>
    decodeAuthSession({ ...body, user: { ...body.user, role: 'UNKNOWN' } }),
  ).toThrow();
  expect(() =>
    decodeAuthSession({
      ...body,
      session: { ...body.session, accessTokenExpiresIn: 0 },
    }),
  ).toThrow();
  expect(() =>
    decodeAuthSession({ ...body, user: { ...body.user, schoolId: null } }),
  ).toThrow();
});

it('validates inclusive trip-result calendar ranges independently of the device offset', () => {
  expect(rangeIsValid('2028-02-29', '2028-02-29')).toBe(true);
  expect(rangeIsValid('2026-09-01', '2026-10-01')).toBe(true);
  expect(rangeIsValid('2026-09-01', '2026-10-02')).toBe(false);
  expect(rangeIsValid('2026-02-29', '2026-03-01')).toBe(false);
});
