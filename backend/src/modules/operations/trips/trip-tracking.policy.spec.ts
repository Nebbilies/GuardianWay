import { describe, expect, it } from "vitest";
import {
    DEFAULT_GPS_STALE_SECONDS,
    evaluateFreshness,
    resolveStaleThreshold,
} from "./trip-tracking.policy";

describe("trip-tracking policy", () => {
    it("prefers SchoolPolicyVersion.gpsStaleSeconds over demo default env", () => {
        expect(resolveStaleThreshold(90, { GPS_STALE_SECONDS: "45" })).toEqual({
            staleThresholdSeconds: 90,
            thresholdSource: "SCHOOL_POLICY",
        });
    });

    it("falls back to GPS_STALE_SECONDS env and then default 120s when policy value is null or invalid", () => {
        expect(
            resolveStaleThreshold(null, { GPS_STALE_SECONDS: "45" }),
        ).toEqual({
            staleThresholdSeconds: 45,
            thresholdSource: "DEMO_DEFAULT",
        });
        expect(
            resolveStaleThreshold(undefined, { GPS_STALE_SECONDS: "0" }),
        ).toEqual({
            staleThresholdSeconds: DEFAULT_GPS_STALE_SECONDS,
            thresholdSource: "DEMO_DEFAULT",
        });
        expect(
            resolveStaleThreshold(null, { GPS_STALE_SECONDS: "12.5" }),
        ).toEqual({
            staleThresholdSeconds: DEFAULT_GPS_STALE_SECONDS,
            thresholdSource: "DEMO_DEFAULT",
        });
        expect(resolveStaleThreshold(0, {})).toEqual({
            staleThresholdSeconds: DEFAULT_GPS_STALE_SECONDS,
            thresholdSource: "DEMO_DEFAULT",
        });
    });

    it.each([
        ["PLANNED", "NO_SIGNAL"],
        ["OPEN", "NO_SIGNAL"],
        ["COMPLETED", "ENDED"],
        ["CANCELLED", "ENDED"],
    ] as const)(
        "classifies %s without a GPS fix as %s",
        (tripStatus, status) => {
            const threshold = resolveStaleThreshold(60);
            const evaluatedAt = new Date("2026-09-08T01:10:00.000Z");

            expect(
                evaluateFreshness({
                    tripStatus,
                    latestMeasuredAt: null,
                    evaluatedAt,
                    threshold,
                }),
            ).toEqual({
                status,
                evaluatedAt: evaluatedAt.toISOString(),
                ageSeconds: null,
                staleThresholdSeconds: 60,
                thresholdSource: "SCHOOL_POLICY",
            });
        },
    );

    it("classifies FRESH, STALE, and ENDED for saved positions", () => {
        const threshold = resolveStaleThreshold(60);
        const evaluatedAt = new Date("2026-09-08T01:10:00.000Z");

        // Exact boundary: ageSeconds === staleThresholdSeconds -> still FRESH
        expect(
            evaluateFreshness({
                tripStatus: "OPEN",
                latestMeasuredAt: new Date("2026-09-08T01:09:00.000Z"),
                evaluatedAt,
                threshold,
            }),
        ).toMatchObject({
            status: "FRESH",
            ageSeconds: 60,
        });

        // One second past threshold -> STALE
        expect(
            evaluateFreshness({
                tripStatus: "OPEN",
                latestMeasuredAt: new Date("2026-09-08T01:08:59.000Z"),
                evaluatedAt,
                threshold,
            }),
        ).toMatchObject({
            status: "STALE",
            ageSeconds: 61,
        });

        // Completed or cancelled trip with final position -> ENDED (never live FRESH or broken STALE)
        expect(
            evaluateFreshness({
                tripStatus: "COMPLETED",
                latestMeasuredAt: new Date("2026-09-08T01:09:50.000Z"),
                evaluatedAt,
                threshold,
            }),
        ).toMatchObject({
            status: "ENDED",
            ageSeconds: 10,
        });

        expect(
            evaluateFreshness({
                tripStatus: "CANCELLED",
                latestMeasuredAt: new Date("2026-09-08T01:00:00.000Z"),
                evaluatedAt,
                threshold,
            }),
        ).toMatchObject({
            status: "ENDED",
            ageSeconds: 600,
        });

        // Clamps negative clock drift to 0
        expect(
            evaluateFreshness({
                tripStatus: "OPEN",
                latestMeasuredAt: new Date("2026-09-08T01:10:05.000Z"),
                evaluatedAt,
                threshold,
            }),
        ).toMatchObject({
            status: "FRESH",
            ageSeconds: 0,
        });
    });
});
