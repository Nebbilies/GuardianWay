import { describe, expect, it } from "vitest";
import type { Stop } from "@/modules/planning/stops/contracts";
import {
    assessReview,
    assignDays,
    approvalAssignments,
    type ReviewRegistration,
} from "./review";
import {
    approveRegistrationRequest,
    rejectRegistrationRequest,
} from "./contracts";

const uid = (n: number) =>
    "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const point: Stop = {
    id: uid(1),
    schoolId: uid(2),
    code: "BEN",
    name: "Bến An",
    address: "Đường Bến An",
    kind: "SERVICE_POINT",
    status: "ACTIVE",
    allowsPickup: true,
    allowsDropoff: true,
    latitude: 0,
    longitude: 0,
    accessNote: null,
    deletedAt: null,
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z",
};
const park: Stop = {
    ...point,
    id: uid(3),
    code: "CV",
    name: "Công viên",
    allowsPickup: false,
};
const registration: ReviewRegistration = {
    id: uid(4),
    student: { id: uid(5), code: "HS01", name: "Hà Lê" },
    status: "PENDING",
    submittedAt: "2026-11-20T01:00:00Z",
    submittedBy: "Hoa Lê",
    reviewNote: null,
    review: null,
    days: [27, 28].map((date) => ({
        id: uid(date),
        serviceDate: "2026-11-" + date,
        direction: "DROPOFF",
        requestedStop: { id: point.id, code: point.code, name: point.name },
        requestedAddress: null,
        approvedStop: null,
    })),
};
describe("live registration review", () => {
    it("sends each persisted day ID and its assigned stop, including per-day overrides", () => {
        const grouped = assessReview(registration, {}, [point, park], []);
        const draft = assignDays(
            assignDays({}, grouped.groups[0].days, park.id),
            [registration.days[1]],
            point.id,
        );
        const assignments = approvalAssignments(registration, draft, [
            point,
            park,
        ]);
        expect(
            approveRegistrationRequest(registration.id, { assignments }),
        ).toEqual({
            path: "/service-registrations/" + registration.id + "/approve",
            method: "POST",
            body: {
                assignments: [
                    { registrationDayId: uid(27), approvedStopId: park.id },
                    { registrationDayId: uid(28), approvedStopId: point.id },
                ],
            },
        });
        expect(registration.status).toBe("PENDING");
    });
    it("never substitutes a different stop that reuses a requested stop code", () => {
        expect(
            assessReview(registration, {}, [{ ...point, id: uid(99) }], [])
                .missing,
        ).toHaveLength(2);
    });
    it("blocks inactive, deleted and direction-incompatible assignments", () => {
        const draft = assignDays({}, registration.days, park.id);
        for (const stop of [
            { ...park, status: "INACTIVE" as const },
            { ...park, deletedAt: "2026-11-23T01:00:00Z" },
            { ...park, allowsDropoff: false },
        ])
            expect(() =>
                approvalAssignments(registration, draft, [point, stop]),
            ).toThrow("Cần gán điểm hợp lệ");
        expect(() =>
            approvalAssignments({ ...registration, status: "APPROVED" }, {}, [
                point,
            ]),
        ).toThrow("đã được xử lý");
    });
    it("requires a trimmed rejection reason within the backend limit", () => {
        expect(
            rejectRegistrationRequest(registration.id, {
                reviewNote: "  Ngoài phạm vi  ",
            }).body,
        ).toEqual({ reviewNote: "Ngoài phạm vi" });
        for (const reviewNote of ["   ", "a".repeat(1001)])
            expect(() =>
                rejectRegistrationRequest(registration.id, { reviewNote }),
            ).toThrow();
    });
});
