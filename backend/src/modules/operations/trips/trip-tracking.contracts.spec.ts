import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
    tripTrackingDetailQuery,
    tripTrackingQuery,
} from "./trip-tracking.contracts";

describe("trip-tracking contracts", () => {
    it("parses defaults and normalizes UUIDs and direction", () => {
        const tripId = randomUUID().toUpperCase();
        const studentId = randomUUID().toUpperCase();
        expect(tripTrackingQuery.parse({})).toEqual({
            page: 1,
            limit: 20,
        });
        expect(
            tripTrackingQuery.parse({
                page: "2",
                limit: "50",
                serviceDate: "2026-09-08",
                direction: "PICKUP",
                status: "OPEN",
                tripId,
                studentId,
            }),
        ).toEqual({
            page: 2,
            limit: 50,
            serviceDate: "2026-09-08",
            direction: "PICKUP",
            status: "OPEN",
            tripId: tripId.toLowerCase(),
            studentId: studentId.toLowerCase(),
        });
    });

    it("rejects invalid query values and unknown parameters", () => {
        for (const bad of [
            { limit: 0 },
            { limit: 101 },
            { page: 0 },
            { serviceDate: "2026-02-30" },
            { direction: "pickup" },
            { direction: "ROUND_TRIP" },
            { status: "ACTIVE" },
            { status: "COMPLETED" },
            { status: "PLANNED" },
            { status: "CANCELLED" },
            { tripId: "not-a-uuid" },
            { studentId: "not-a-uuid" },
            { schoolId: randomUUID() },
        ]) {
            expect(() => tripTrackingQuery.parse(bad)).toThrow();
        }

        expect(
            tripTrackingQuery.parse({
                status: "COMPLETED",
                serviceDate: "2026-09-08",
            }),
        ).toMatchObject({ status: "COMPLETED", serviceDate: "2026-09-08" });
        expect(
            tripTrackingQuery.parse({
                status: "CANCELLED",
                tripId: randomUUID(),
            }).status,
        ).toBe("CANCELLED");

        expect(() =>
            tripTrackingDetailQuery.parse({ studentId: "bad" }),
        ).toThrow();
        expect(() =>
            tripTrackingDetailQuery.parse({ direction: "PICKUP" }),
        ).toThrow();
    });
});
