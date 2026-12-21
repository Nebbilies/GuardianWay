import { describe, expect, it } from "vitest";
import {
    classifyGpsQuality,
    resolveGpsThresholds,
    sameMeasurement,
} from "./gps.policy";
import { gpsPositionBody } from "./gps.contracts";

const baseInput = gpsPositionBody.parse({
    measurementId: "11111111-1111-4111-8111-111111111111",
    trackingSessionId: "22222222-2222-4222-8222-222222222222",
    sourceDeviceKey: "driver-phone-1",
    measuredAt: "2026-11-16T00:05:00.000Z",
    latitude: 10.78,
    longitude: 106.69,
    accuracyMetres: 15,
});

describe("gps.policy", () => {
    it("matches identical measurements including -0 and null/undefined accuracy", () => {
        const saved = {
            id: baseInput.measurementId,
            sourceMessageKey: baseInput.measurementId,
            trackingSessionId: baseInput.trackingSessionId,
            measuredAt: new Date("2026-11-16T00:05:00.000Z"),
            latitude: 0,
            longitude: 0,
            accuracyMetres: null,
        };
        const input = gpsPositionBody.parse({
            measurementId: baseInput.measurementId,
            trackingSessionId: baseInput.trackingSessionId,
            sourceDeviceKey: "driver-phone-1",
            measuredAt: "2026-11-16T00:05:00.000Z",
            latitude: -0,
            longitude: -0,
        });
        expect(sameMeasurement(saved, input)).toBe(true);
    });

    it("detects payload differences on measuredAt, coordinates, accuracy, or session", () => {
        const saved = {
            id: baseInput.measurementId,
            sourceMessageKey: baseInput.measurementId,
            trackingSessionId: baseInput.trackingSessionId,
            measuredAt: new Date("2026-11-16T00:05:00.000Z"),
            latitude: 10.78,
            longitude: 106.69,
            accuracyMetres: 15,
        };
        expect(
            sameMeasurement(saved, {
                ...baseInput,
                measuredAt: new Date("2026-11-16T00:05:01.000Z"),
            }),
        ).toBe(false);
        expect(sameMeasurement(saved, { ...baseInput, latitude: 10.79 })).toBe(
            false,
        );
        expect(sameMeasurement(saved, { ...baseInput, longitude: 106.7 })).toBe(
            false,
        );
        expect(
            sameMeasurement(saved, { ...baseInput, accuracyMetres: 20 }),
        ).toBe(false);
        expect(
            sameMeasurement(saved, {
                ...baseInput,
                trackingSessionId: "33333333-3333-4333-8333-333333333333",
            }),
        ).toBe(false);
    });

    it("classifies ACCEPTED, LOW_ACCURACY, and DELAYED deterministically", () => {
        const thresholds = resolveGpsThresholds({});
        expect(thresholds).toEqual({
            maxFutureSkewMs: 60_000,
            maxAccuracyMetres: 100,
            maxDelayMs: 120_000,
        });
        const receivedAt = new Date("2026-11-16T00:05:30.000Z");
        expect(
            classifyGpsQuality(
                {
                    measuredAt: new Date("2026-11-16T00:05:00.000Z"),
                    receivedAt,
                    accuracyMetres: 100,
                },
                thresholds,
            ),
        ).toEqual({ qualityStatus: "ACCEPTED", qualityReason: null });
        expect(
            classifyGpsQuality(
                {
                    measuredAt: new Date("2026-11-16T00:05:00.000Z"),
                    receivedAt,
                    accuracyMetres: 100.1,
                },
                thresholds,
            ),
        ).toEqual({
            qualityStatus: "LOW_ACCURACY",
            qualityReason: "ACCURACY_EXCEEDED",
        });
        expect(
            classifyGpsQuality(
                {
                    measuredAt: new Date("2026-11-16T00:03:29.999Z"),
                    receivedAt,
                    accuracyMetres: 10,
                },
                thresholds,
            ),
        ).toEqual({
            qualityStatus: "DELAYED",
            qualityReason: "DELAY_EXCEEDED",
        });
    });

    it("parses custom env thresholds and falls back on invalid values", () => {
        expect(
            resolveGpsThresholds({
                GPS_MAX_FUTURE_SKEW_MS: "15000",
                GPS_MAX_ACCURACY_METRES: "50",
                GPS_MAX_DELAY_SECONDS: "45",
            }),
        ).toEqual({
            maxFutureSkewMs: 15_000,
            maxAccuracyMetres: 50,
            maxDelayMs: 45_000,
        });
        expect(
            resolveGpsThresholds({
                GPS_MAX_FUTURE_SKEW_MS: "-5",
                GPS_MAX_ACCURACY_METRES: "0",
                GPS_MAX_DELAY_SECONDS: "abc",
            }),
        ).toEqual({
            maxFutureSkewMs: 60_000,
            maxAccuracyMetres: 100,
            maxDelayMs: 120_000,
        });
    });
});
