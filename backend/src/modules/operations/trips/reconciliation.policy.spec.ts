import { expect, it } from "vitest";
import type { AttendanceEvidence } from "./attendance.policy";
import { tripCompletionBody } from "./reconciliation.contracts";
import {
    reconcile,
    requireClosingInstant,
    requireReconciled,
} from "./reconciliation.policy";

const input = {
    expectedDataVersion: 4,
    expectedAssignmentId: "B79A82A1-337C-4EB8-9533-D0F654AE66A1",
    vehicleCheckConfirmed: true,
};
it("requires the reviewed version, actual assignment and explicit inspection", () => {
    expect(tripCompletionBody.parse(input).expectedAssignmentId).toBe(
        input.expectedAssignmentId.toLowerCase(),
    );
    for (const change of [
        ...[undefined, null, false, "true", 1].map((vehicleCheckConfirmed) => ({
            vehicleCheckConfirmed,
        })),
        ...[0, -1, 1.5, "4", undefined].map((expectedDataVersion) => ({
            expectedDataVersion,
        })),
        { expectedAssignmentId: "invalid" },
        { expectedAssignmentId: undefined },
        { vehicleIds: [] },
        { completedAt: "now" },
        { schoolId: input.expectedAssignmentId },
        { result: "ELIGIBLE" },
    ]) {
        expect(
            tripCompletionBody.safeParse({ ...input, ...change }).success,
        ).toBe(false);
    }
});

const start = new Date(100);
const now = new Date(200);
const assignment = { id: "current", effectiveFrom: start };
const board: AttendanceEvidence = {
    studentId: "a",
    attendanceEventId: "first",
    assignmentId: assignment.id,
    tripPassengerId: "old",
    vehicleId: "bus",
    kind: "BOARD",
    occurredAt: start,
};
const exit = {
    ...board,
    kind: "ALIGHT",
    tripPassengerId: "new",
    attendanceEventId: "second",
    occurredAt: new Date(180),
};

it("groups by student across passenger versions and preserves the original boarding reference", () => {
    const result = reconcile([board, exit], start, now);
    expect(result.students[0]).toMatchObject({
        tripPassengerId: "old",
        attendanceStatus: "ALIGHTED",
        evidence: [board, exit],
    });
    expect(result.summary).toEqual({
        onBoardCount: 0,
        reviewRequiredCount: 0,
        reconciledCount: 1,
        readyForVehicleCheck: true,
        vehicleCheckConfirmed: false,
    });
    requireReconciled(result);
});

it("keeps both a missing exit and an orphan exit even when totals balance", () => {
    const result = reconcile([board, { ...exit, studentId: "b" }], start, now);
    expect(result.summary).toMatchObject({
        onBoardCount: 1,
        reviewRequiredCount: 1,
        readyForVehicleCheck: false,
    });
    expect(() => requireReconciled(result)).toThrowError(
        expect.objectContaining({ code: "TRIP_STUDENTS_ON_BOARD" }),
    );
});

it.each(
    [
        [exit],
        [board, board],
        [board, exit, exit],
        [board, { ...exit, vehicleId: "other" }],
        [{ ...board, kind: "UNKNOWN" }],
        [{ ...board, kind: null, attendanceEventId: null }],
        [{ ...board, occurredAt: new Date(99) }, exit],
        [board, { ...exit, occurredAt: new Date(201) }],
        [board, { ...exit, occurredAt: start }],
        [board, { ...exit, vehicleId: null }],
        [board, exit, { ...exit, kind: null, attendanceEventId: null }],
    ].map((facts) => ({ facts })),
)("blocks ambiguous or out-of-trip evidence %#", ({ facts }) => {
    const result = reconcile(facts, start, now);
    expect(result.students[0]!.tripPassengerId).toBeNull();
    expect(result.summary).toMatchObject({
        reviewRequiredCount: 1,
        readyForVehicleCheck: false,
    });
    expect(() => requireReconciled(result)).toThrowError(
        expect.objectContaining({ code: "TRIP_RECONCILIATION_REQUIRED" }),
    );
});

it("preserves the exclusive end for the last movement, assignment and tracking session", () => {
    const session = { effectiveFrom: start };
    for (const at of [start, exit.occurredAt]) {
        expect(() =>
            requireClosingInstant(at, assignment, session, [board, exit]),
        ).toThrowError(
            expect.objectContaining({ code: "MANIFEST_CONCURRENT_CHANGE" }),
        );
    }
    expect(() =>
        requireClosingInstant(now, assignment, { effectiveFrom: now }, []),
    ).toThrow();
    requireClosingInstant(now, assignment, session, [board, exit]);
});
