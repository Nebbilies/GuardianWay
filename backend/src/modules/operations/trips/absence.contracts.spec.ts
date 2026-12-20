import { describe, expect, it } from "vitest";
import {
    absenceApproveBody,
    absenceClarifyBody,
    absenceDecisionBody,
} from "./absence.contracts";

const review = {
    resolutionNote: "Đã xác minh 🚍",
    expectedProcessedAt: null,
};
const confirmed = {
    expectedTripDataVersion: 2,
    verification: { notBoarded: true, serviceMilestone: "BEFORE_PICKUP_STOP" },
};

describe("absence decision contracts", () => {
    it("requires the request version and accepts null before the first decision", () => {
        for (const schema of [
            absenceClarifyBody,
            absenceDecisionBody,
            absenceApproveBody,
        ]) {
            const payload =
                schema === absenceApproveBody
                    ? { ...review, ...confirmed }
                    : review;
            expect(schema.safeParse(payload).success).toBe(true);
            expect(
                schema.safeParse({ ...payload, expectedProcessedAt: undefined })
                    .success,
            ).toBe(false);
            expect(
                schema.safeParse({
                    ...payload,
                    expectedProcessedAt: "not-a-timestamp",
                }).success,
            ).toBe(false);
            expect(
                schema.safeParse({
                    ...payload,
                    expectedProcessedAt: "2026-09-08T07:05:00.000Z",
                }).success,
            ).toBe(true);
        }
    });

    it("requires the trip version and an explicit affirmative verification to approve", () => {
        const payload = { ...review, ...confirmed };
        expect(absenceApproveBody.parse(payload)).toEqual(payload);
        expect(
            absenceApproveBody.safeParse({
                ...payload,
                expectedTripDataVersion: undefined,
            }).success,
        ).toBe(false);
        expect(
            absenceApproveBody.safeParse({
                ...payload,
                verification: undefined,
            }).success,
        ).toBe(false);
        expect(
            absenceApproveBody.safeParse({
                ...payload,
                verification: { ...confirmed.verification, notBoarded: false },
            }).success,
        ).toBe(false);
    });

    it("validates resolution notes as database-compatible Unicode", () => {
        for (const note of ["abc\u0000", "abc\uD800", "abc\uDFFF", "  "]) {
            expect(
                absenceDecisionBody.safeParse({
                    ...review,
                    resolutionNote: note,
                }).success,
            ).toBe(false);
        }
        expect(absenceDecisionBody.parse(review)).toEqual(review);
    });
});
