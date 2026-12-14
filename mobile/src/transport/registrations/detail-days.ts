import type {
  Direction,
  Registration,
} from '../../../../fixtures/transport/contract';

type StopGroup = {
  requested?: string;
  approved?: string;
  approvedMatchesRequest: boolean;
  dates: Set<string>;
};

export function groupRegistrationStops(
  days: (Registration['days'][number] & { requestedAddress?: string | null })[],
  direction: Direction,
  totalDates: number,
) {
  const groups = new Map<string, StopGroup>();
  for (const day of days) {
    if (day.direction !== direction) continue;
    const key = JSON.stringify([
      day.requestedStop?.id,
      day.requestedAddress,
      day.approvedStop?.id,
    ]);
    const existing = groups.get(key);
    if (existing) existing.dates.add(day.serviceDate);
    else
      groups.set(key, {
        requested:
          [day.requestedStop?.name, day.requestedAddress]
            .filter(Boolean)
            .join(', ') || undefined,
        approved: day.approvedStop?.name,
        approvedMatchesRequest:
          !!day.requestedStop &&
          day.requestedStop.id === day.approvedStop?.id &&
          !day.requestedAddress?.trim(),
        dates: new Set([day.serviceDate]),
      });
  }
  return Array.from(
    groups,
    ([key, { requested, approved, approvedMatchesRequest, dates }]) => ({
      key,
      requested,
      approved,
      approvedMatchesRequest,
      displayDates: dates.size === totalDates ? [] : [...dates].sort(),
    }),
  );
}
