import { describe, expect, it } from "vitest";
import { trackingDetail, trackingPage } from "./contracts";
import { trackingTime } from "./presentation";

const id = "00000000-0000-4000-8000-000000000001";
const at = "2026-12-23T17:01:00.000Z";

it("shows the date only when the fix is from another school day", () => {
    const now = new Date("2026-12-23T17:10:00.000Z");
    const timezone = "Asia/Ho_Chi_Minh";
    expect(trackingTime(at, timezone, now)).toBe("00:01");
    expect(trackingTime("2026-12-23T16:59:00.000Z", timezone, now)).toBe(
        "23:59 23/12/26",
    );
});
const summary = {
    trip: {
        id,
        direction: "PICKUP",
        serviceDate: "2026-12-24",
        status: "OPEN",
    },
    vehicle: { id, code: "XE-02", plateNumber: "51B-000.02" },
    latestPosition: null,
    freshness: { status: "NO_SIGNAL" },
};
const metadata = {
    currentPage: 1,
    pageCount: 1,
    totalCount: 1,
    isFirstPage: true,
    isLastPage: true,
    previousPage: null,
    nextPage: null,
    schoolTimezone: "Asia/Ho_Chi_Minh",
};

describe("BL-046 tracking response", () => {
    it("keeps trips without a GPS fix in the current page", () => {
        expect(trackingPage.parse({ data: [summary], metadata }).data).toEqual([
            summary,
        ]);
    });

    it.each(["FRESH", "STALE", "ENDED"])(
        "keeps the original vehicle and clocks for %s",
        (status) => {
            const latestPosition = {
                latitude: 10.77,
                longitude: 106.7,
                vehicleCode: "XE-01",
                vehicleId: "00000000-0000-4000-8000-000000000002",
                measuredAt: at,
                receivedAt: at,
            };
            const detail = trackingDetail.parse({
                ...summary,
                freshness: { status },
                latestPosition,
                schoolTimezone: metadata.schoolTimezone,
            });
            expect(detail.latestPosition).toEqual(latestPosition);
            expect(detail.freshness.status).toBe(status);
        },
    );

    it("rejects a malformed coordinate", () => {
        expect(
            trackingDetail.safeParse({
                ...summary,
                latestPosition: {
                    latitude: "10.77",
                    longitude: 106.7,
                    measuredAt: at,
                    receivedAt: at,
                    vehicleId: id,
                    vehicleCode: "XE-02",
                },
                schoolTimezone: metadata.schoolTimezone,
            }).success,
        ).toBe(false);
    });
});
