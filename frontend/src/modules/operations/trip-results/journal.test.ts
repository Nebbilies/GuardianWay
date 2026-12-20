import { expect, it } from "vitest";
import { journalEntries } from "./presentation";

type Evidence = NonNullable<Parameters<typeof journalEntries>[0]>;
type Entry = Evidence["movements"][number];

const board = {
    kind: "BOARD" as const,
    occurredAt: "2026-09-08T00:04:00Z",
    assignmentId: "old",
    stop: { name: "Cổng cũ", plannedAt: "2026-09-08T00:00:00Z" },
};
const alight = {
    ...board,
    kind: "ALIGHT" as const,
    occurredAt: "2026-09-08T00:14:00Z",
};
const corrected = {
    ...alight,
    assignmentId: "new",
    stop: { ...alight.stop, name: "Cổng trường" },
};
const assignment = {
    id: "old",
    tripId: "trip",
    vehicleCode: "BUS001",
    driverName: null,
    effectiveFrom: board.occurredAt,
    effectiveTo: null,
};
const original: Entry = {
    eventId: "board",
    original: board,
    originalMethod: "MANUAL_ONLINE",
    recordedAt: alight.occurredAt,
    effect: "RECORDED",
    revisions: [],
};

it("shows the latest usable movement in occurrence order with its scoped vehicle and stop", () => {
    const actual = journalEntries({
        assignments: [
            assignment,
            { ...assignment, id: "new", vehicleCode: "BUS002" },
        ],
        movements: [
            {
                ...original,
                eventId: null,
                original: null,
                effect: "REPLACED",
                revisions: [
                    {
                        id: "first",
                        action: "REPLACE",
                        recordedAt: alight.occurredAt,
                        replacement: alight,
                    },
                    {
                        id: "accepted",
                        action: "REPLACE",
                        recordedAt: alight.occurredAt,
                        replacement: corrected,
                    },
                ],
            },
            original,
            { ...original, eventId: "removed", effect: "REMOVED" },
            { ...original, eventId: "ambiguous", effect: "REVIEW_REQUIRED" },
        ],
    });
    expect(actual).toEqual([
        {
            id: "board",
            kind: "BOARD",
            occurredAt: board.occurredAt,
            vehicleCode: "BUS001",
            stopName: "Cổng cũ",
        },
        {
            id: "accepted",
            kind: "ALIGHT",
            occurredAt: corrected.occurredAt,
            vehicleCode: "BUS002",
            stopName: "Cổng trường",
        },
    ]);
});
