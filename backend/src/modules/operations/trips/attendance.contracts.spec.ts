import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { manualAttendanceBody } from "./attendance.contracts";

const request = {
    operationKey: randomUUID(),
    tripPassengerId: randomUUID(),
    expectedAssignmentId: randomUUID(),
    eventKind: "BOARD",
    occurredAt: "2026-12-15T07:00:11.123+07:00",
    reason: "  Thẻ không đọc được 🚌  ",
};

it("canonicalizes manual requests without losing timestamp precision or Vietnamese text", () => {
    const command = manualAttendanceBody.parse({
        ...request,
        operationKey: request.operationKey.toUpperCase(),
        tripStopId: request.tripPassengerId.toUpperCase(),
        eventKind: "ALIGHT",
    });
    expect(command).toEqual({
        ...request,
        eventKind: "ALIGHT",
        tripStopId: request.tripPassengerId,
        reason: "Thẻ không đọc được 🚌",
        occurredAt: new Date("2026-12-15T00:00:11.123Z"),
    });
    for (const field of Object.keys(request)) {
        expect(
            manualAttendanceBody.safeParse({ ...request, [field]: undefined })
                .success,
        ).toBe(false);
    }
});
it.each([
    { operationKey: "retry" },
    { tripPassengerId: 0 },
    { expectedAssignmentId: "bad" },
    { tripStopId: null },
    { tripStopId: "bad" },
    { eventKind: "ABSENT" },
    { eventKind: "board" },
    { reason: " " },
    { reason: "x".repeat(1001) },
    { reason: "\u0000" },
    { reason: "bad\uDFFF" },
    { occurredAt: "2026-12-15T07:00:11" },
    { occurredAt: "2026-02-30T00:00:00Z" },
    { occurredAt: "2026-12-15T07:00:11.1234Z" },
    { occurredAt: "2026-12-15T07:00:11+25:00" },
    { schoolId: randomUUID() },
    { studentId: randomUUID() },
    { vehicleId: randomUUID() },
    { recordedById: randomUUID() },
    { method: "MANUAL_ONLINE" },
    { createdAt: request.occurredAt },
    { outsideManifest: true },
    { expectedDataVersion: 2 },
])("rejects invalid or caller-controlled field %#", (patch) => {
    expect(
        manualAttendanceBody.safeParse({ ...request, ...patch }).success,
    ).toBe(false);
});
