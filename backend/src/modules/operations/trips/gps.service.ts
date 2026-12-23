import type { GpsPosition } from "@prisma/client";
import { transaction, type Database } from "../../../config/database";
import { ConflictError, NotFoundError } from "../../../errors/http-errors";
import {
    requireSchoolRoles,
    type Principal,
    type SchoolPrincipal,
} from "../../../http/principal";
import {
    gpsPositionBody,
    gpsQualityStatus,
    type GpsPositionInput,
} from "./gps.contracts";
import {
    classifyGpsQuality,
    normalizeAccuracy,
    normalizeCoordinate,
    resolveGpsThresholds,
    sameMeasurement,
    type GpsThresholds,
} from "./gps.policy";
import { GpsKeyCollision, gpsRepository as repository } from "./gps.repository";
import {
    authorizeTripDriver,
    requireActiveDriver,
} from "./trip-access.service";

function invalidSource(): never {
    throw new ConflictError(
        "Tracking source is not active for this trip and device",
        "GPS_TRACKING_SOURCE_INVALID",
    );
}

function measurementConflict(): never {
    throw new ConflictError(
        "This measurement key has already been used with a different payload",
        "GPS_MEASUREMENT_CONFLICT",
    );
}

function toReceipt(
    row: GpsPosition,
    tripId: string,
    assignmentId: string,
    vehicleId: string,
    replayed: boolean,
) {
    return {
        position: {
            id: row.id,
            tripId,
            assignmentId,
            vehicleId,
            trackingSessionId: row.trackingSessionId,
            measuredAt: row.measuredAt,
            receivedAt: row.receivedAt,
            latitude: row.latitude,
            longitude: row.longitude,
            accuracyMetres: row.accuracyMetres,
            qualityStatus: gpsQualityStatus.parse(row.qualityStatus),
            qualityReason: row.qualityReason,
        },
        replayed,
    };
}

async function ingest(
    db: Database,
    actor: SchoolPrincipal,
    tripId: string,
    input: GpsPositionInput,
    thresholds: GpsThresholds,
    replayOnly: boolean,
) {
    const { schoolId, accountId } = actor;
    await repository.lockTripShare(db, schoolId, tripId);
    const trip = await repository.trip(db, schoolId, tripId);
    if (!trip) {
        throw new NotFoundError("Trip not found");
    }
    await requireActiveDriver(db, actor);
    const receivedAt = new Date();
    const profile = await authorizeTripDriver(db, actor, trip, receivedAt);

    await repository.lockSession(db, schoolId, input.trackingSessionId);
    const session = await repository.session(
        db,
        schoolId,
        input.trackingSessionId,
    );
    const assignment = session?.assignmentIdRef;
    if (
        !session ||
        !assignment ||
        assignment.tripId !== trip.id ||
        assignment.driverId !== profile?.id ||
        session.sourceAccountId !== accountId ||
        session.sourceDeviceKey !== input.sourceDeviceKey
    ) {
        if (trip.status !== "OPEN") {
            throw new ConflictError(
                "GPS reporting requires an open trip",
                "TRIP_NOT_OPEN",
            );
        }
        invalidSource();
    }

    const sessionIds = (
        await repository.tripSessionIds(db, schoolId, trip.id)
    ).map((row) => row.id);
    const saved = await repository.findByKeyInSessions(
        db,
        schoolId,
        sessionIds,
        input.measurementId,
    );
    if (saved) {
        if (!sameMeasurement(saved, input)) {
            measurementConflict();
        }
        return {
            status: 200 as const,
            body: toReceipt(
                saved,
                trip.id,
                assignment.id,
                assignment.vehicleId,
                true,
            ),
        };
    }
    if (replayOnly) {
        measurementConflict();
    }

    if (trip.status !== "OPEN") {
        throw new ConflictError(
            "GPS reporting requires an open trip",
            "TRIP_NOT_OPEN",
        );
    }
    if (
        !trip.startedAt ||
        !trip.startedById ||
        trip.startedAt > receivedAt ||
        trip.completedAt ||
        trip.cancelledAt ||
        trip.cancelledById ||
        trip.cancellationReason !== null ||
        trip.closedReconciliationId
    ) {
        invalidSource();
    }
    const assignmentEnd = assignment.effectiveTo;
    if (
        (assignmentEnd !== null && receivedAt >= assignmentEnd) ||
        assignment.effectiveFrom > receivedAt ||
        session.effectiveTo !== null ||
        session.endedAt !== null ||
        session.effectiveFrom > receivedAt ||
        session.startedAt > receivedAt
    ) {
        invalidSource();
    }

    const earliestAllowed = Math.max(
        trip.startedAt.getTime(),
        assignment.effectiveFrom.getTime(),
        session.effectiveFrom.getTime(),
        session.startedAt.getTime(),
    );
    const measuredAtMs = input.measuredAt.getTime();
    if (
        measuredAtMs < earliestAllowed ||
        (assignmentEnd !== null && measuredAtMs >= assignmentEnd.getTime()) ||
        measuredAtMs > receivedAt.getTime() + thresholds.maxFutureSkewMs
    ) {
        throw new ConflictError(
            "Measurement timestamp is outside the active tracking window",
            "GPS_TIME_INVALID",
        );
    }

    // Only check/lock the global key registry after verifying the caller is
    // eligible to record a new measurement, avoiding post-closure key disclosure.
    await repository.lockMeasurementKey(db, input.measurementId);
    if (await repository.existsKeyGlobally(db, input.measurementId)) {
        measurementConflict();
    }

    const latitude = normalizeCoordinate(input.latitude);
    const longitude = normalizeCoordinate(input.longitude);
    const accuracyMetres = normalizeAccuracy(input.accuracyMetres);
    const { qualityStatus, qualityReason } = classifyGpsQuality(
        { measuredAt: input.measuredAt, receivedAt, accuracyMetres },
        thresholds,
    );

    const created = await repository.insert(db, {
        id: input.measurementId,
        schoolId,
        trackingSessionId: session.id,
        measuredAt: input.measuredAt,
        receivedAt,
        latitude,
        longitude,
        accuracyMetres,
        sourceMessageKey: input.measurementId,
        qualityStatus,
        qualityReason,
    });

    return {
        status: 201 as const,
        body: toReceipt(
            created,
            trip.id,
            assignment.id,
            assignment.vehicleId,
            false,
        ),
    };
}

export const gpsService = {
    async recordPosition(actor: Principal, tripId: string, body: unknown) {
        const driver = requireSchoolRoles(actor, ["DRIVER"]);
        const input = gpsPositionBody.parse(body);
        const thresholds = resolveGpsThresholds();
        const attempt = (replayOnly: boolean) =>
            transaction((db) =>
                ingest(db, driver, tripId, input, thresholds, replayOnly),
            );
        try {
            return await attempt(false);
        } catch (error) {
            if (!(error instanceof GpsKeyCollision)) {
                throw error;
            }
            // pk_gps_position collision aborted the transaction; re-authorize
            // and re-read cleanly without leaking cross-trip or cross-school data.
            return attempt(true);
        }
    },
};
