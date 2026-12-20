import { describe, expect, it } from "vitest";
import {
    absenceApproveBody,
    absenceClarifyBody,
    absenceDecisionBody,
} from "./absence.contracts";

describe("absence decision contracts", () => {
    it("requires expectedProcessedAt on clarify, approve, and reject", () => {
        for (const schema of [
            absenceClarifyBody,
            absenceDecisionBody,
            absenceApproveBody,
        ]) {
            expect(() =>
                schema.parse({ resolutionNote: "Missing token" }),
            ).toThrow();
            expect(
                schema.parse({
                    resolutionNote: "Initial decision",
                    expectedProcessedAt: null,
                }),
            ).toEqual({
                resolutionNote: "Initial decision",
                expectedProcessedAt: null,
            });
            expect(
                schema.parse({
                    resolutionNote: "Follow-up decision",
                    expectedProcessedAt: "2026-09-08T07:05:00.000Z",
                }),
            ).toEqual({
                resolutionNote: "Follow-up decision",
                expectedProcessedAt: "2026-09-08T07:05:00.000Z",
            });
            expect(() =>
                schema.parse({
                    resolutionNote: "Bad timestamp",
                    expectedProcessedAt: "not-a-timestamp",
                }),
            ).toThrow();
        }
    });

    it("accepts optional expectedTripDataVersion alongside expectedProcessedAt on approve", () => {
        expect(
            absenceApproveBody.parse({
                resolutionNote: "Approved",
                expectedTripDataVersion: 2,
                expectedProcessedAt: "2026-09-08T07:05:00.000Z",
            }),
        ).toEqual({
            resolutionNote: "Approved",
            expectedTripDataVersion: 2,
            expectedProcessedAt: "2026-09-08T07:05:00.000Z",
        });
    });
});
