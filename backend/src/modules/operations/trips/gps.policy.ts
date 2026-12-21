import type { GpsPosition } from "@prisma/client";
import type { GpsPositionInput, GpsQualityStatus } from "./gps.contracts";

export type GpsThresholds = {
    maxFutureSkewMs: number;
    maxAccuracyMetres: number;
    maxDelayMs: number;
};

const DEFAULT_MAX_FUTURE_SKEW_MS = 60_000;
const DEFAULT_MAX_ACCURACY_METRES = 100;
const DEFAULT_MAX_DELAY_SECONDS = 120;

function parseNonNegativeNumber(
    raw: string | undefined,
    fallback: number,
    allowZero = true,
) {
    if (!raw || raw.trim() === "") {
        return fallback;
    }
    const parsed = Number(raw);
    if (
        !Number.isFinite(parsed) ||
        parsed < 0 ||
        (!allowZero && parsed === 0)
    ) {
        return fallback;
    }
    return parsed;
}

export function resolveGpsThresholds(
    env: NodeJS.ProcessEnv = process.env,
): GpsThresholds {
    const maxFutureSkewMs = parseNonNegativeNumber(
        env.GPS_MAX_FUTURE_SKEW_MS,
        DEFAULT_MAX_FUTURE_SKEW_MS,
    );
    const maxAccuracyMetres = parseNonNegativeNumber(
        env.GPS_MAX_ACCURACY_METRES,
        DEFAULT_MAX_ACCURACY_METRES,
        false,
    );
    const maxDelaySeconds = parseNonNegativeNumber(
        env.GPS_MAX_DELAY_SECONDS,
        DEFAULT_MAX_DELAY_SECONDS,
    );
    return {
        maxFutureSkewMs,
        maxAccuracyMetres,
        maxDelayMs: maxDelaySeconds * 1000,
    };
}

export function normalizeCoordinate(value: number) {
    return Object.is(value, -0) ? 0 : value;
}

export function normalizeAccuracy(value: number | null | undefined) {
    if (value === null || value === undefined) {
        return null;
    }
    return Object.is(value, -0) ? 0 : value;
}

export function sameMeasurement(
    saved: Pick<
        GpsPosition,
        | "id"
        | "sourceMessageKey"
        | "trackingSessionId"
        | "measuredAt"
        | "latitude"
        | "longitude"
        | "accuracyMetres"
    >,
    input: GpsPositionInput,
) {
    return (
        saved.id === input.measurementId &&
        saved.sourceMessageKey === input.measurementId &&
        saved.trackingSessionId === input.trackingSessionId &&
        saved.measuredAt.getTime() === input.measuredAt.getTime() &&
        normalizeCoordinate(saved.latitude) ===
            normalizeCoordinate(input.latitude) &&
        normalizeCoordinate(saved.longitude) ===
            normalizeCoordinate(input.longitude) &&
        normalizeAccuracy(saved.accuracyMetres) ===
            normalizeAccuracy(input.accuracyMetres)
    );
}

export function classifyGpsQuality(
    sample: {
        measuredAt: Date;
        receivedAt: Date;
        accuracyMetres: number | null;
    },
    thresholds: GpsThresholds,
): { qualityStatus: GpsQualityStatus; qualityReason: string | null } {
    if (
        sample.accuracyMetres !== null &&
        sample.accuracyMetres > thresholds.maxAccuracyMetres
    ) {
        return {
            qualityStatus: "LOW_ACCURACY",
            qualityReason: "ACCURACY_EXCEEDED",
        };
    }
    if (
        sample.receivedAt.getTime() - sample.measuredAt.getTime() >
        thresholds.maxDelayMs
    ) {
        return {
            qualityStatus: "DELAYED",
            qualityReason: "DELAY_EXCEEDED",
        };
    }
    return { qualityStatus: "ACCEPTED", qualityReason: null };
}
