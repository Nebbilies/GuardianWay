import { expect, it } from "vitest";
import { driverTripQuery, tripStartBody } from "./driver-trip.contracts";

it("requires a current version and bounded device binding without resource overrides", () => {
    expect(
        tripStartBody.parse({
            expectedDataVersion: 1,
            sourceDeviceKey: " phone ",
        }),
    ).toEqual({ expectedDataVersion: 1, sourceDeviceKey: "phone" });
    for (const input of [
        {},
        { expectedDataVersion: 0, sourceDeviceKey: "phone" },
        { expectedDataVersion: 1, sourceDeviceKey: " " },
        { expectedDataVersion: 1, sourceDeviceKey: "x".repeat(201) },
        {
            expectedDataVersion: 1,
            sourceDeviceKey: "phone",
            vehicleId: "override",
        },
    ]) {
        expect(tripStartBody.safeParse(input).success).toBe(false);
    }
});
it("rejects driver ownership overrides and invalid dates/paging", () => {
    for (const input of [
        { schoolId: "override" },
        { driverId: "override" },
        { accountId: "override" },
        { serviceDate: "2026-02-30" },
        { limit: 101 },
        { page: 0 },
    ]) {
        expect(driverTripQuery.safeParse(input).success).toBe(false);
    }
});
