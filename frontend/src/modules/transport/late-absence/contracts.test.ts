import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lateAbsenceApi } from "./contracts";

const id = "00000000-0000-4000-8000-000000000001";
const response = {
    id,
    tripId: id,
    studentId: id,
    serviceDate: "2026-09-08",
    direction: "PICKUP",
    status: "PENDING_COORDINATOR",
    reason: "Fever",
    submittedAt: "2026-09-08T07:10:00.000Z",
    appliedAt: null,
    processedAt: null,
    resolutionNote: null,
    relatedTrip: {
        id,
        status: "OPEN",
        plannedStartAt: "2026-09-08T06:45:00.000Z",
        timezone: "Asia/Ho_Chi_Minh",
    },
    context: {
        student: { id, code: "HS01", fullName: "Hà Lê" },
        trip: {
            id,
            status: "OPEN",
            direction: "PICKUP",
            serviceDate: "2026-09-08",
            plannedStartAt: "2026-09-08T06:45:00.000Z",
            startedAt: "2026-09-08T07:00:00.000Z",
            completedAt: null,
            cancelledAt: null,
            dataVersion: 2,
        },
        passenger: {
            id,
            versionNo: 1,
            disposition: "EXPECTED",
            stopName: "Bến An",
            absenceRequestId: null,
            stopChangeRequestId: null,
        },
        attendance: {
            status: "NOT_BOARDED",
            movements: [],
            hasOtherTripAttendance: false,
            otherTripIds: [],
        },
        hasResolution: false,
        canApprove: true,
        requiredServiceMilestone: "BEFORE_PICKUP_STOP",
        blockingReason: null,
    },
};

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});
beforeEach(() => {
    process.env.NEXT_PUBLIC_API_URL = "http://api.test/api";
});

describe("late absence API contract", () => {
    it("sends queue filters and parses the coordinator row", async () => {
        const fetch = vi.fn(async (url: string) => {
            void url;
            return Response.json({
                data: [response],
                metadata: {
                    currentPage: 1,
                    isFirstPage: true,
                    isLastPage: true,
                    previousPage: null,
                    nextPage: null,
                    pageCount: 1,
                    totalCount: 1,
                },
            });
        });
        vi.stubGlobal("fetch", fetch);
        const result = await lateAbsenceApi.queue({
            page: 1,
            limit: 10,
            status: "PENDING_COORDINATOR",
            direction: "PICKUP",
            serviceDate: "2026-09-08",
        });
        expect(result.data[0]?.context?.canApprove).toBe(true);
        expect(String(fetch.mock.calls[0]?.[0])).toContain(
            "status=PENDING_COORDINATOR",
        );
        expect(String(fetch.mock.calls[0]?.[0])).toContain("direction=PICKUP");
    });

    it("sends the server version and milestone when approving", async () => {
        const fetch = vi.fn(async (_url: string, init: RequestInit) =>
            Response.json(response, {
                status: init.method === "POST" ? 200 : 200,
            }),
        );
        vi.stubGlobal("fetch", fetch);
        await lateAbsenceApi.approve(id, {
            resolutionNote: "Đã xác minh với tài xế",
            expectedProcessedAt: null,
            expectedTripDataVersion: 2,
            verification: {
                notBoarded: true,
                serviceMilestone: "BEFORE_PICKUP_STOP",
            },
        });
        const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
        expect(body).toMatchObject({
            expectedTripDataVersion: 2,
            verification: {
                notBoarded: true,
                serviceMilestone: "BEFORE_PICKUP_STOP",
            },
        });
    });
});
