import { expect, it } from "vitest";
import {
    assignmentWindow,
    assignmentWindowsOverlap,
} from "./assignment-availability.policy";

const at = (minutes: number) => new Date(Date.UTC(2026, 8, 1, 0, minutes));
it.each([
    [0, 30, 20, 40, true],
    [20, 40, 0, 30, true],
    [0, 30, 0, 30, true],
    [0, 40, 10, 20, true],
    [10, 20, 0, 40, true],
    [0, 30, 30, 40, false],
    [30, 40, 0, 30, false],
    [0, 10, 20, 30, false],
])("checks half-open windows %s–%s / %s–%s", (a, b, c, d, overlaps) => {
    expect(
        assignmentWindowsOverlap(
            { start: at(a), end: at(b) },
            { start: at(c), end: at(d) },
        ),
    ).toBe(overlaps);
});
it("rejects even a one-millisecond overlap", () => {
    expect(
        assignmentWindowsOverlap(
            { start: at(0), end: at(30) },
            { start: new Date(at(30).getTime() - 1), end: at(40) },
        ),
    ).toBe(true);
});
it("includes travel before the first stop and permits simultaneous stop times", () => {
    expect(
        assignmentWindow(at(0), [
            { sequenceNo: 1, plannedAt: at(10) },
            { sequenceNo: 2, plannedAt: at(10) },
        ]),
    ).toEqual({ start: at(0), end: at(10) });
});
it.each([
    [],
    [{ sequenceNo: 1, plannedAt: at(0) }],
    [{ sequenceNo: 1, plannedAt: at(-1) }],
    [{ sequenceNo: 1, plannedAt: new Date(NaN) }],
    [{ sequenceNo: 0, plannedAt: at(10) }],
    [{ sequenceNo: 1.5, plannedAt: at(10) }],
    [
        { sequenceNo: 1, plannedAt: at(20) },
        { sequenceNo: 1, plannedAt: at(30) },
    ],
    [
        { sequenceNo: 2, plannedAt: at(20) },
        { sequenceNo: 1, plannedAt: at(30) },
    ],
    [
        { sequenceNo: 1, plannedAt: at(20) },
        { sequenceNo: 2, plannedAt: at(10) },
    ],
])("rejects malformed itinerary %#", (...stops) => {
    expect(assignmentWindow(at(0), stops)).toBeNull();
});
it("rejects an invalid start", () => {
    expect(
        assignmentWindow(new Date(NaN), [{ sequenceNo: 1, plannedAt: at(10) }]),
    ).toBeNull();
});
