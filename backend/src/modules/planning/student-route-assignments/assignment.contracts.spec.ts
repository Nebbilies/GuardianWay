import { describe, expect, it } from "vitest";
import {
    assignmentBody,
    assignmentQuery,
    assignmentRoutesQuery,
    assignmentUnassignBody,
} from "./assignment.contracts";

const id = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
const body = { routeId: id, plannedStopId: id, expectedAssignmentVersion: 0 };

describe("student route assignment wire contracts", () => {
    it("normalizes resource IDs and optional justification without accepting context overrides", () => {
        expect(
            assignmentBody.parse({
                ...body,
                reason: "  ",
                warningAcceptanceReason: "  Reviewed  ",
            }),
        ).toMatchObject({
            routeId: id.toLowerCase(),
            plannedStopId: id.toLowerCase(),
            reason: null,
            warningAcceptanceReason: "Reviewed",
        });
        for (const override of [
            "schoolId",
            "studentId",
            "serviceDate",
            "direction",
            "assignmentVersion",
        ]) {
            expect(
                assignmentBody.safeParse({ ...body, [override]: id }).success,
            ).toBe(false);
        }
    });
    it("requires a bounded integer concurrency token and valid resource IDs", () => {
        for (const version of [undefined, -1, 0.5, "0", 2_147_483_647]) {
            expect(
                assignmentBody.safeParse({
                    ...body,
                    expectedAssignmentVersion: version,
                }).success,
            ).toBe(false);
        }
        expect(
            assignmentBody.safeParse({ ...body, routeId: "other-school" })
                .success,
        ).toBe(false);
        expect(
            assignmentBody.safeParse({ ...body, reason: "x".repeat(1001) })
                .success,
        ).toBe(false);
    });
    it("requires date/direction and bounds database pagination before reading candidates", () => {
        const query = { serviceDate: "2026-12-09", direction: "PICKUP" };
        expect(
            assignmentQuery.parse({ ...query, page: "2", limit: "25" }),
        ).toMatchObject({ page: 2, limit: 25, assignmentStatus: "ALL" });
        for (const invalid of [
            { ...query, serviceDate: "2026-02-30" },
            { ...query, direction: "BOTH" },
            { ...query, page: 0 },
            { ...query, limit: 101 },
            { ...query, sort: "student.name" },
        ]) {
            expect(assignmentQuery.safeParse(invalid).success).toBe(false);
        }
        expect(assignmentQuery.safeParse({ direction: "PICKUP" }).success).toBe(
            false,
        );
        expect(
            assignmentRoutesQuery.parse({ registrationDayId: id })
                .registrationDayId,
        ).toBe(id.toLowerCase());
    });
    it("requires a non-blank bounded reason when releasing an allocation", () => {
        for (const reason of [undefined, "", "   ", "x".repeat(1001)]) {
            expect(
                assignmentUnassignBody.safeParse({
                    expectedAssignmentVersion: 1,
                    reason,
                }).success,
            ).toBe(false);
        }
        expect(
            assignmentUnassignBody.parse({
                expectedAssignmentVersion: 1,
                reason: "  Released  ",
            }).reason,
        ).toBe("Released");
    });
});
