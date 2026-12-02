import { describe, expect, it } from "vitest";
import {
    registrationApproveBody,
    registrationCreateBody,
    registrationQuery,
    registrationRejectBody,
} from "./registration.contracts";

const STUDENT_ID = "32f4830d-49f6-53c7-9ff3-d9bf2018cbe7";
const STOP_ID = "139876b8-bdf3-5f5e-8800-9a06706f91bc";
const DAY_ID = "46ed1c8f-dee8-5cb1-9f2a-030cc667837c";

describe("registration.contracts", () => {
    it("accepts a valid registration payload with requestedStopId and/or requestedAddress", () => {
        const parsed = registrationCreateBody.parse({
            studentId: STUDENT_ID.toUpperCase(),
            days: [
                {
                    serviceDate: "2026-12-10",
                    direction: "PICKUP",
                    requestedStopId: STOP_ID.toUpperCase(),
                },
                {
                    serviceDate: "2026-12-10",
                    direction: "DROPOFF",
                    requestedAddress: "  12 Duong Ben An  ",
                },
            ],
        });
        expect(parsed.studentId).toBe(STUDENT_ID);
        expect(parsed.days[0].requestedStopId).toBe(STOP_ID);
        expect(parsed.days[1].requestedAddress).toBe("12 Duong Ben An");
    });

    it("rejects days missing both requestedStopId and requestedAddress", () => {
        const result = registrationCreateBody.safeParse({
            studentId: STUDENT_ID,
            days: [{ serviceDate: "2026-12-10", direction: "PICKUP" }],
        });
        expect(result.success).toBe(false);
    });

    it("rejects empty days array and unknown fields", () => {
        expect(
            registrationCreateBody.safeParse({
                studentId: STUDENT_ID,
                days: [],
            }).success,
        ).toBe(false);
        expect(
            registrationCreateBody.safeParse({
                studentId: STUDENT_ID,
                days: [
                    {
                        serviceDate: "2026-12-10",
                        direction: "PICKUP",
                        requestedStopId: STOP_ID,
                    },
                ],
                extraField: true,
            }).success,
        ).toBe(false);
    });

    it("validates list query parameters", () => {
        const parsed = registrationQuery.parse({
            page: "1",
            limit: "10",
            status: "PENDING",
            studentId: STUDENT_ID.toUpperCase(),
        });
        expect(parsed.page).toBe(1);
        expect(parsed.limit).toBe(10);
        expect(parsed.status).toBe("PENDING");
        expect(parsed.studentId).toBe(STUDENT_ID);
    });

    it("validates approve and reject review payloads", () => {
        const approved = registrationApproveBody.parse({
            assignments: [
                {
                    registrationDayId: DAY_ID.toUpperCase(),
                    approvedStopId: STOP_ID.toUpperCase(),
                },
            ],
            reviewNote: "   ",
        });
        expect(approved.assignments[0].registrationDayId).toBe(DAY_ID);
        expect(approved.assignments[0].approvedStopId).toBe(STOP_ID);
        expect(approved.reviewNote).toBeNull();

        expect(
            registrationApproveBody.safeParse({ assignments: [] }).success,
        ).toBe(false);

        const rejected = registrationRejectBody.parse({
            reviewNote: "  Out of service area  ",
        });
        expect(rejected.reviewNote).toBe("Out of service area");

        expect(
            registrationRejectBody.safeParse({ reviewNote: "   " }).success,
        ).toBe(false);
    });
});
