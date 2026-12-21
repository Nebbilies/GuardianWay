import { Prisma } from "@prisma/client";
import type { Database } from "../../../config/database";

// Preserve pk_gps_position races across TimescaleDB chunks so the service can
// re-read cleanly after rollback without leaking cross-trip/cross-school rows.
export class GpsKeyCollision extends Error {}

export function isGpsKeyCollision(error: unknown) {
    if (
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        error.code !== "P2002"
    ) {
        return false;
    }
    const adapter = error.meta?.driverAdapterError as
        | { cause?: { constraint?: { fields?: unknown; index?: string } } }
        | undefined;
    const constraint = adapter?.cause?.constraint;
    const target =
        error.meta?.target ?? constraint?.fields ?? constraint?.index;
    if (Array.isArray(target)) {
        return (
            target.length === 2 &&
            ((target.includes("measured_at") && target.includes("id")) ||
                (target.includes("measuredAt") && target.includes("id")))
        );
    }
    return (
        typeof target === "string" &&
        (target === "pk_gps_position" || target.endsWith("_pk_gps_position"))
    );
}

export const gpsRepository = {
    // Take FOR SHARE on trip before FOR UPDATE on tracking_session so GPS writes
    // match POST /complete's trip -> tracking_session lock order (deadlock-free)
    // and cannot commit after session closure.
    lockTripShare(db: Database, schoolId: string, tripId: string) {
        return db.$queryRaw`SELECT id FROM trip WHERE school_id = ${schoolId}::uuid AND id = ${tripId}::uuid FOR SHARE`;
    },
    trip(db: Database, schoolId: string, tripId: string) {
        return db.trip.findFirst({
            where: { schoolId, id: tripId },
            select: {
                id: true,
                schoolId: true,
                status: true,
                startedAt: true,
                startedById: true,
                completedAt: true,
                cancelledAt: true,
                cancelledById: true,
                cancellationReason: true,
                closedReconciliationId: true,
            },
        });
    },
    lockSession(db: Database, schoolId: string, sessionId: string) {
        return db.$queryRaw`SELECT id FROM tracking_session WHERE school_id = ${schoolId}::uuid AND id = ${sessionId}::uuid FOR UPDATE`;
    },
    lockMeasurementKey(db: Database, measurementId: string) {
        return db.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${measurementId}, 2))`;
    },
    session(db: Database, schoolId: string, sessionId: string) {
        return db.trackingSession.findFirst({
            where: { schoolId, id: sessionId },
            include: {
                assignmentIdRef: {
                    select: {
                        id: true,
                        tripId: true,
                        vehicleId: true,
                        driverId: true,
                        effectiveFrom: true,
                        effectiveTo: true,
                    },
                },
            },
        });
    },
    tripSessionIds(db: Database, schoolId: string, tripId: string) {
        return db.trackingSession.findMany({
            where: {
                schoolId,
                assignmentIdRef: { schoolId, tripId },
            },
            select: { id: true },
        });
    },
    findByKeyInSessions(
        db: Database,
        schoolId: string,
        sessionIds: string[],
        measurementId: string,
    ) {
        if (!sessionIds.length) {
            return Promise.resolve(null);
        }
        return db.gpsPosition.findFirst({
            where: {
                schoolId,
                trackingSessionId: { in: sessionIds },
                OR: [
                    { id: measurementId },
                    { sourceMessageKey: measurementId },
                ],
            },
            orderBy: [{ measuredAt: "desc" }, { id: "desc" }],
        });
    },
    async existsKeyGlobally(db: Database, measurementId: string) {
        const row = await db.gpsPosition.findFirst({
            where: {
                OR: [
                    { id: measurementId },
                    { sourceMessageKey: measurementId },
                ],
            },
            select: { id: true },
        });
        return row !== null;
    },
    async insert(db: Database, data: Prisma.GpsPositionUncheckedCreateInput) {
        try {
            return await db.gpsPosition.create({ data });
        } catch (error) {
            if (isGpsKeyCollision(error)) {
                throw new GpsKeyCollision();
            }
            throw error;
        }
    },
};
