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

it.each(["\u0000phone", "pho\u0000ne", "phone\u0000"])(
    "rejects NUL in a device key at its field",
    (sourceDeviceKey) => {
        const parsed = tripStartBody.safeParse({
            expectedDataVersion: 1,
            sourceDeviceKey,
        });
        expect(parsed.success).toBe(false);
        if (!parsed.success) {
            expect(parsed.error.issues[0]!.path).toEqual(["sourceDeviceKey"]);
        }
    },
);

it.each([
    "\uD800phone",
    "pho\uDBFFne",
    "phone\uDC00",
    "pho\uDFFFne",
    "phone\uDC00\uD800",
    "phone\uD83D\uDCF1\uD800",
])(
    "rejects unpaired UTF-16 surrogates at the device-key field",
    (sourceDeviceKey) => {
        const parsed = tripStartBody.safeParse({
            expectedDataVersion: 1,
            sourceDeviceKey,
        });
        expect(parsed.success).toBe(false);
        if (!parsed.success) {
            expect(parsed.error.issues[0]!.path).toEqual(["sourceDeviceKey"]);
        }
    },
);

it("preserves a trimmed device key with a valid surrogate pair", () => {
    expect(
        tripStartBody.parse({
            expectedDataVersion: 1,
            sourceDeviceKey: " phone-\uD83D\uDCF1 ",
        }).sourceDeviceKey,
    ).toBe("phone-\uD83D\uDCF1");
});
