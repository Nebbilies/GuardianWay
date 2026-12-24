import { describe, expect, it, vi } from 'vitest';
import { createTrackingApi } from './api';
import {
  plannedTime,
  schoolDay,
  selectChildPlan,
  trackingTime,
} from './presentation';

const id = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const at = '2026-12-23T17:01:00.000Z';

it('shows the date only when the fix is from another school day', () => {
  const now = new Date('2026-12-23T17:10:00.000Z');
  const timezone = 'Asia/Ho_Chi_Minh';
  expect(trackingTime(at, timezone, now)).toBe('00:01');
  expect(trackingTime('2026-12-23T16:59:00.000Z', timezone, now)).toBe(
    '23:59 23/12/26',
  );
});
const student = {
  studentId: id,
  plannedTripStopId: id,
  plannedStopName: 'Cổng A',
  plannedAt: at,
};
const summary = {
  trip: {
    id,
    status: 'PLANNED',
    serviceDate: '2026-12-24',
    direction: 'DROPOFF',
  },
  vehicle: null,
  latestPosition: null,
  freshness: { status: 'NO_SIGNAL' },
  students: [student],
};
const metadata = {
  currentPage: 1,
  previousPage: null,
  nextPage: null,
  schoolTimezone: 'Asia/Ho_Chi_Minh',
};

describe('BL-047 tracking API', () => {
  it('filters list and detail by the selected child and reads their plan', async () => {
    const transport = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ data: [summary], metadata }))
      .mockResolvedValueOnce(
        Response.json({
          ...summary,
          plannedStops: [],
          schoolTimezone: metadata.schoolTimezone,
        }),
      );
    const api = createTrackingApi(transport);
    const signal = new AbortController().signal;
    const list = await api.list(id, '2026-12-24', 2, signal);
    const detail = await api.detail(id, id, signal);
    expect(transport.mock.calls[0][0]).toBe(
      '/api/trip-tracking?studentId=' + id + '&serviceDate=2026-12-24&page=2',
    );
    expect(transport.mock.calls[1][0]).toBe(
      '/api/trip-tracking/' + id + '?studentId=' + id,
    );
    expect(list.metadata.schoolTimezone).toBe(metadata.schoolTimezone);
    expect(selectChildPlan(detail, id)).toEqual(student);
    expect(selectChildPlan(detail, other)).toBeNull();
  });

  it('uses the school calendar day across midnight', () => {
    expect(schoolDay(metadata.schoolTimezone, new Date(at))).toBe('2026-12-24');
  });

  it('keeps the date when the scheduled stop falls on another school day', () => {
    expect(plannedTime(at, metadata.schoolTimezone, '2026-12-24')).toBe(
      '00:01',
    );
    expect(plannedTime(at, metadata.schoolTimezone, '2026-12-23')).toContain(
      '24/12',
    );
  });

  it('preserves ended without a GPS sample', async () => {
    const api = createTrackingApi(async () =>
      Response.json({
        ...summary,
        trip: { ...summary.trip, status: 'CANCELLED' },
        freshness: { status: 'ENDED' },
        plannedStops: [],
        schoolTimezone: metadata.schoolTimezone,
      }),
    );
    const detail = await api.detail(id, id, new AbortController().signal);
    expect(detail.freshness.status).toBe('ENDED');
    expect(detail.latestPosition).toBeNull();
  });
});
