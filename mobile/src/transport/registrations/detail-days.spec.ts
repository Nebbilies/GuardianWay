import { describe, expect, it } from 'vitest';

import type { Registration } from '../../../../fixtures/transport/contract';
import { groupRegistrationStops } from './detail-days';

function day(
  serviceDate: string,
  direction: Registration['days'][number]['direction'],
) {
  return { serviceDate, direction, requestedStop: null, approvedStop: null };
}

describe('registration detail dates', () => {
  it('combines the approved and requested display only for the same stop without a supplied address', () => {
    const requestedStop = { id: 'stop-1', code: 'S1', name: 'Điểm trường' };
    const sameNameStop = { ...requestedStop, id: 'stop-2' };

    const days = [
      {
        ...day('2026-11-23', 'PICKUP'),
        requestedStop,
        approvedStop: requestedStop,
      },
      {
        ...day('2026-11-24', 'PICKUP'),
        requestedStop,
        approvedStop: requestedStop,
        requestedAddress: 'Cổng sau',
      },
      {
        ...day('2026-11-25', 'PICKUP'),
        requestedStop,
        approvedStop: sameNameStop,
      },
    ];

    expect(groupRegistrationStops(days, 'PICKUP', 3)).toMatchObject([
      { approvedMatchesRequest: true, displayDates: ['2026-11-23'] },
      { approvedMatchesRequest: false, displayDates: ['2026-11-24'] },
      { approvedMatchesRequest: false, displayDates: ['2026-11-25'] },
    ]);
  });
  it('keeps distinct requested addresses visible when no stop was selected', () => {
    const days = [
      { ...day('2026-11-23', 'PICKUP'), requestedAddress: '12 Đường Bến' },
      { ...day('2026-11-24', 'PICKUP'), requestedAddress: '18 Đường Bến' },
    ];
    expect(groupRegistrationStops(days, 'PICKUP', 2)).toMatchObject([
      { requested: '12 Đường Bến', displayDates: ['2026-11-23'] },
      { requested: '18 Đường Bến', displayDates: ['2026-11-24'] },
    ]);
  });
  it('shows separate dates when each direction has one stop group on different days', () => {
    const days = [day('2026-11-23', 'PICKUP'), day('2026-11-24', 'DROPOFF')];

    expect(groupRegistrationStops(days, 'PICKUP', 2)).toMatchObject([
      { displayDates: ['2026-11-23'] },
    ]);
    expect(groupRegistrationStops(days, 'DROPOFF', 2)).toMatchObject([
      { displayDates: ['2026-11-24'] },
    ]);
  });

  it('omits repeated date labels when both directions cover the full schedule', () => {
    const days = [
      day('2026-11-23', 'PICKUP'),
      day('2026-11-24', 'PICKUP'),
      day('2026-11-23', 'DROPOFF'),
      day('2026-11-24', 'DROPOFF'),
    ];

    expect(groupRegistrationStops(days, 'PICKUP', 2)).toMatchObject([
      { displayDates: [] },
    ]);
    expect(groupRegistrationStops(days, 'DROPOFF', 2)).toMatchObject([
      { displayDates: [] },
    ]);
  });
});
