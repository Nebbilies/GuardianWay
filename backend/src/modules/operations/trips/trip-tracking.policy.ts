import type {
    StaleThresholdSource,
    TrackingFreshnessStatus,
    TripTrackingStatus,
} from "./trip-tracking.contracts";

export const DEFAULT_GPS_STALE_SECONDS = 120;

export type StaleThreshold = {
    staleThresholdSeconds: number;
    thresholdSource: StaleThresholdSource;
};

function parsePositiveInt(raw: string | undefined, fallback: number) {
    if (!raw || raw.trim() === "") {
        return fallback;
    }
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed <= 0) {
        return fallback;
    }
    return parsed;
}

export function resolveStaleThreshold(
    policyGpsStaleSeconds: number | null | undefined,
    env: NodeJS.ProcessEnv = process.env,
): StaleThreshold {
    if (
        typeof policyGpsStaleSeconds === "number" &&
        Number.isInteger(policyGpsStaleSeconds) &&
        policyGpsStaleSeconds > 0
    ) {
        return {
            staleThresholdSeconds: policyGpsStaleSeconds,
            thresholdSource: "SCHOOL_POLICY",
        };
    }
    return {
        staleThresholdSeconds: parsePositiveInt(
            env.GPS_STALE_SECONDS,
            DEFAULT_GPS_STALE_SECONDS,
        ),
        thresholdSource: "DEMO_DEFAULT",
    };
}

export function evaluateFreshness(params: {
    tripStatus: TripTrackingStatus;
    latestMeasuredAt: Date | null;
    evaluatedAt: Date;
    threshold: StaleThreshold;
}): {
    status: TrackingFreshnessStatus;
    evaluatedAt: string;
    ageSeconds: number | null;
    staleThresholdSeconds: number;
    thresholdSource: StaleThresholdSource;
} {
    const { tripStatus, latestMeasuredAt, evaluatedAt, threshold } = params;
    if (!latestMeasuredAt) {
        const ended = tripStatus === "COMPLETED" || tripStatus === "CANCELLED";
        return {
            status: ended ? "ENDED" : "NO_SIGNAL",
            evaluatedAt: evaluatedAt.toISOString(),
            ageSeconds: null,
            staleThresholdSeconds: threshold.staleThresholdSeconds,
            thresholdSource: threshold.thresholdSource,
        };
    }
    const ageSeconds = Math.max(
        0,
        Math.floor((evaluatedAt.getTime() - latestMeasuredAt.getTime()) / 1000),
    );
    const status: TrackingFreshnessStatus =
        tripStatus === "OPEN"
            ? ageSeconds > threshold.staleThresholdSeconds
                ? "STALE"
                : "FRESH"
            : "ENDED";
    return {
        status,
        evaluatedAt: evaluatedAt.toISOString(),
        ageSeconds,
        staleThresholdSeconds: threshold.staleThresholdSeconds,
        thresholdSource: threshold.thresholdSource,
    };
}
