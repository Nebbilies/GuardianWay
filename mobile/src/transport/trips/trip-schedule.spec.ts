import { describe, expect, it, vi } from 'vitest';

import type { DriverTrip } from './contracts';
import {
  allOpenTrips,
  appendTrips,
  displayHour,
  moveDay,
  schoolDate,
} from './trip-schedule';

describe('lịch theo múi giờ trường', () => {
  it('rolls the school day at midnight independent of local time', () => {
    const boundary = Date.parse('2026-12-13T17:00:00Z');
    expect(schoolDate(boundary - 1, 'Asia/Ho_Chi_Minh')).toBe('2026-12-13');
    expect(schoolDate(boundary, 'Asia/Ho_Chi_Minh')).toBe('2026-12-14');
    expect(schoolDate(boundary, 'America/Los_Angeles')).toBe('2026-12-13');
    expect(displayHour('2026-12-13T17:00:00Z', 'Asia/Ho_Chi_Minh')).toBe(
      '00:00',
    );
    expect(moveDay('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('reads all OPEN pages across dates and deduplicates trips by ID', async () => {
    const previous = {
      id: 'previous',
      serviceDate: '2026-12-13',
    } as DriverTrip;
    const today = { id: 'today', serviceDate: '2026-12-14' } as DriverTrip;
    const list = vi
      .fn()
      .mockResolvedValueOnce({ data: [previous], metadata: { nextPage: 2 } })
      .mockResolvedValueOnce({
        data: [previous, today],
        metadata: { nextPage: null },
      });
    expect(await allOpenTrips({ list })).toEqual([previous, today]);
    expect(list.mock.calls.map(([query]) => query)).toEqual([
      { status: 'OPEN', page: 1, limit: 100 },
      { status: 'OPEN', page: 2, limit: 100 },
    ]);
    expect(appendTrips([previous], [previous, today])).toEqual([
      previous,
      today,
    ]);
  });
});
