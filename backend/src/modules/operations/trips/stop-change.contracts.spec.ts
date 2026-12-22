import { describe, expect, it } from "vitest";
import {
    stopChangeApproveBody,
    stopChangeBody,
    stopChangeListQuery,
    stopChangeRejectBody,
} from "./stop-change.contracts";

const uuidA = "00000000-0000-4000-8000-000000000001";
const uuidB = "00000000-0000-4000-8000-000000000002";
const uuidC = "00000000-0000-4000-8000-000000000003";

describe("stop-change contracts", () => {
    it("accepts valid submission body and trims optional reason", () => {
        const parsed = stopChangeBody.parse({
            studentId: uuidA,
            serviceDate: "2026-12-22",
            direction: "PICKUP",
            requestedStopId: uuidB,
            reason: "  Grandparent pickup today  ",
        });
        expect(parsed).toEqual({
            studentId: uuidA,
            serviceDate: "2026-12-22",
            direction: "PICKUP",
            requestedStopId: uuidB,
            reason: "Grandparent pickup today",
        });
    });

    it("rejects unknown fields, empty reason, and invalid direction on submission", () => {
        expect(() =>
            stopChangeBody.parse({
                studentId: uuidA,
                serviceDate: "2026-12-22",
                direction: "PICKUP",
                requestedStopId: uuidB,
                schoolId: uuidC,
            }),
        ).toThrow();
        expect(() =>
            stopChangeBody.parse({
                studentId: uuidA,
                serviceDate: "2026-12-22",
                direction: "PICKUP",
                requestedStopId: uuidB,
                reason: "   ",
            }),
        ).toThrow();
        expect(() =>
            stopChangeBody.parse({
                studentId: uuidA,
                serviceDate: "2026-12-22",
                direction: "BOTH",
                requestedStopId: uuidB,
            }),
        ).toThrow();
    });

    it("accepts approve body for same-trip, targetTripId, or newTripStop, and rejects combining targetTripId and newTripStop", () => {
        expect(
            stopChangeApproveBody.parse({
                reviewNote: "Approved at existing stop",
                expectedTripDataVersion: 2,
            }),
        ).toEqual({
            reviewNote: "Approved at existing stop",
            expectedTripDataVersion: 2,
        });

        expect(
            stopChangeApproveBody.parse({
                reviewNote: "Moved to Route B",
                targetTripId: uuidC,
            }),
        ).toEqual({
            reviewNote: "Moved to Route B",
            targetTripId: uuidC,
        });

        const withNewStop = stopChangeApproveBody.parse({
            reviewNote: "Inserted stop before school",
            newTripStop: {
                sequenceNo: 2,
                plannedAt: "2026-12-22T00:15:00.000Z",
            },
        });
        expect(withNewStop.newTripStop?.sequenceNo).toBe(2);
        expect(withNewStop.newTripStop?.plannedAt).toBe(
            "2026-12-22T00:15:00.000Z",
        );

        expect(() =>
            stopChangeApproveBody.parse({
                reviewNote: "Invalid combination",
                targetTripId: uuidC,
                newTripStop: {
                    sequenceNo: 2,
                    plannedAt: "2026-12-22T00:15:00.000Z",
                },
            }),
        ).toThrow();
    });

    it("canonicalizes UUIDs and rejects text PostgreSQL cannot store", () => {
        const uuid = "aabbccdd-0011-4000-8000-000000000001";
        expect(
            stopChangeApproveBody.parse({
                reviewNote: "Confirmed",
                targetTripId: uuid.toUpperCase(),
            }).targetTripId,
        ).toBe(uuid);
        expect(
            stopChangeListQuery.parse({
                studentId: uuid.toUpperCase(),
                tripId: uuid.toUpperCase(),
            }),
        ).toMatchObject({ studentId: uuid, tripId: uuid });
        for (const reviewNote of ["abc\u0000", "abc\uD800", "abc\uDFFF"]) {
            expect(
                stopChangeApproveBody.safeParse({ reviewNote }).success,
            ).toBe(false);
            expect(stopChangeRejectBody.safeParse({ reviewNote }).success).toBe(
                false,
            );
        }
    });

    it("requires non-empty reviewNote on reject and defaults pagination on list query", () => {
        expect(() =>
            stopChangeRejectBody.parse({ reviewNote: "  " }),
        ).toThrow();
        expect(
            stopChangeRejectBody.parse({ reviewNote: "Route full" }),
        ).toEqual({ reviewNote: "Route full" });
        expect(stopChangeListQuery.parse({})).toEqual({ page: 1, limit: 10 });
    });
});
