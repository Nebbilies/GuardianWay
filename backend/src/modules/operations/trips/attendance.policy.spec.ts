import { expect, it } from "vitest";
import {
    projectAttendance,
    requireMovement,
    type AttendanceFact,
} from "./attendance.policy";
import type { ManualAttendance } from "./attendance.contracts";

const board = {
    studentId: "student",
    kind: "BOARD",
    occurredAt: new Date(100),
    vehicleId: "bus",
};
const alight = { ...board, kind: "ALIGHT", occurredAt: new Date(101) };
const request: ManualAttendance = {
    operationKey: "key",
    tripPassengerId: "row",
    expectedAssignmentId: "actual",
    eventKind: "BOARD",
    reason: "No card",
    occurredAt: new Date(102),
};

it("uses one transition policy for the receipt and the reloaded roster", () => {
    const empty = projectAttendance([]);
    const aboard = projectAttendance([board]);
    const complete = projectAttendance([board, alight]);
    expect(empty.status).toBe("NOT_BOARDED");
    expect(requireMovement(empty, request, "bus")).toBe(aboard.status);
    expect(aboard.status).toBe("ON_BOARD");
    expect(
        requireMovement(aboard, { ...request, eventKind: "ALIGHT" }, "bus"),
    ).toBe(complete.status);
    expect(complete.status).toBe("ALIGHTED");
    expect(complete.attendance).toEqual([
        { kind: "BOARD", occurredAt: board.occurredAt },
        { kind: "ALIGHT", occurredAt: alight.occurredAt },
    ]);
    for (const state of [aboard, complete]) {
        expect(() => requireMovement(state, request, "bus")).toThrow();
    }
    for (const state of [empty, complete]) {
        expect(() =>
            requireMovement(state, { ...request, eventKind: "ALIGHT" }, "bus"),
        ).toThrow();
    }
    expect(() =>
        requireMovement(aboard, { ...request, eventKind: "ALIGHT" }, "other"),
    ).toThrow();
    expect(() =>
        requireMovement(
            aboard,
            { ...request, eventKind: "ALIGHT", occurredAt: board.occurredAt },
            "bus",
        ),
    ).toThrow();
});

const uncertain: AttendanceFact[][] = [
    [alight],
    [board, board],
    [board, alight, board],
    [board, { ...alight, vehicleId: "other" }],
    [board, { ...alight, occurredAt: board.occurredAt }],
    [{ ...board, vehicleId: null }],
    [{ ...board, kind: "unknown" }],
    [{ ...board, kind: null }, board, alight],
];
it.each(uncertain.map((facts) => ({ facts })))(
    "keeps ambiguous history under review %#",
    ({ facts }) => {
        const prior = projectAttendance(facts);
        expect(prior.status).toBe("REVIEW_REQUIRED");
        expect(() => requireMovement(prior, request, "bus")).toThrow();
        expect(() =>
            requireMovement(prior, { ...request, eventKind: "ALIGHT" }, "bus"),
        ).toThrow();
    },
);
