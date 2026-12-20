import { describe, expect, it } from "vitest";
import {
    absenceApproveBody,
    absenceClarifyBody,
    absenceDecisionBody,
} from "./absence.contracts";

describe("absence decision contracts", () => {
    it("requires expectedProcessedAt on clarify while allowing null or an ISO timestamp", () => {
        expect(() =>
            absenceClarifyBody.parse({ resolutionNote: "Missing token" }),
        ).toThrow();
        expect(
            absenceClarifyBody.parse({
                resolutionNote: "Initial clarification",
                expectedProcessedAt: null,
            }),
        ).toEqual({
            resolutionNote: "Initial clarification",
            expectedProcessedAt: null,
        });
        expect(
            absenceClarifyBody.parse({
                resolutionNote: "Follow-up clarification",
                expectedProcessedAt: "2026-09-08T07:05:00.000Z",
            }),
        ).toEqual({
            resolutionNote: "Follow-up clarification",
            expectedProcessedAt: "2026-09-08T07:05:00.000Z",
        });
        expect(() =>
            absenceClarifyBody.parse({
                resolutionNote: "Bad timestamp",
                expectedProcessedAt: "not-a-timestamp",
            }),
        ).toThrow();
    });

    it("supports optional expectedProcessedAt on approve and reject", () => {
        expect(
            absenceDecisionBody.parse({ resolutionNote: "Declined" }),
        ).toEqual({ resolutionNote: "Declined" });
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
