import { describe, expect, it } from "vitest";
import { gpsPositionBody } from "./gps.contracts";

const valid = {
    measurementId: "11111111-1111-4111-8111-111111111111",
    trackingSessionId: "22222222-2222-4222-8222-222222222222",
    sourceDeviceKey: "driver-phone-install-1",
    measuredAt: "2026-11-16T00:05:00.123Z",
    latitude: 10.78,
    longitude: 106.69,
    accuracyMetres: 12.5,
};

describe("gpsPositionBody", () => {
    it("accepts a valid payload and normalizes UUIDs to lowercase", () => {
        const parsed = gpsPositionBody.parse({
            ...valid,
            measurementId: valid.measurementId.toUpperCase(),
            trackingSessionId: valid.trackingSessionId.toUpperCase(),
            sourceDeviceKey: "  driver-phone-install-1  ",
        });
        expect(parsed.measurementId).toBe(valid.measurementId);
        expect(parsed.trackingSessionId).toBe(valid.trackingSessionId);
        expect(parsed.sourceDeviceKey).toBe("driver-phone-install-1");
        expect(parsed.measuredAt).toEqual(new Date("2026-11-16T00:05:00.123Z"));
    });

    it("accepts coordinate boundaries and nullable or omitted accuracyMetres", () => {
        expect(
            gpsPositionBody.parse({
                ...valid,
                latitude: -90,
                longitude: 180,
                accuracyMetres: null,
            }).accuracyMetres,
        ).toBeNull();
        const withoutAccuracy = { ...valid } as Record<string, unknown>;
        delete withoutAccuracy.accuracyMetres;
        expect(
            gpsPositionBody.parse({
                ...withoutAccuracy,
                latitude: 90,
                longitude: -180,
            }).accuracyMetres,
        ).toBeUndefined();
    });

    it.each([
        ["latitude > 90", { latitude: 90.001 }],
        ["latitude < -90", { latitude: -90.001 }],
        ["longitude > 180", { longitude: 180.001 }],
        ["longitude < -180", { longitude: -180.001 }],
        ["NaN latitude", { latitude: Number.NaN }],
        ["Infinity longitude", { longitude: Number.POSITIVE_INFINITY }],
        ["negative accuracy", { accuracyMetres: -0.1 }],
        ["Infinity accuracy", { accuracyMetres: Number.POSITIVE_INFINITY }],
        ["blank sourceDeviceKey", { sourceDeviceKey: "   " }],
        ["oversized sourceDeviceKey", { sourceDeviceKey: "x".repeat(201) }],
        ["NUL in sourceDeviceKey", { sourceDeviceKey: "dev\u00001" }],
        ["unpaired surrogate", { sourceDeviceKey: "dev\uD8001" }],
        ["invalid measurementId", { measurementId: "not-a-uuid" }],
        ["invalid trackingSessionId", { trackingSessionId: "not-a-uuid" }],
        ["measuredAt without offset", { measuredAt: "2026-11-16T00:05:00" }],
        [
            "sub-millisecond measuredAt",
            { measuredAt: "2026-11-16T00:05:00.1234Z" },
        ],
        ["unknown client override field", { receivedAt: valid.measuredAt }],
        ["unknown qualityStatus override", { qualityStatus: "ACCEPTED" }],
    ])("rejects %s", (_label, patch) => {
        expect(() => gpsPositionBody.parse({ ...valid, ...patch })).toThrow();
    });
});
