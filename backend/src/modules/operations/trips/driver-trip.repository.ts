import { Prisma } from "@prisma/client";
import type { Database } from "../../../config/database";
import type { z } from "zod";
import type { driverTripQuery } from "./driver-trip.contracts";

// The same predicate controls list membership, count, detail, and manifest reads.
// All interpolated values are parameters; the only raw fragments are allowlisted sorts.
function ownership(driverId: string, at: Date) {
    return Prisma.sql`(
        (
            t.started_at IS NULL AND t.status IN ('PLANNED', 'CANCELLED')
            AND t.initial_driver_id = ${driverId}::uuid
            AND NOT EXISTS (
                SELECT 1 FROM trip_assignment a
                WHERE a.school_id = t.school_id AND a.trip_id = t.id
            )
        )
        OR (
            NOT EXISTS (
                SELECT 1 FROM trip_assignment a
                JOIN trip_assignment b
                  ON b.school_id = a.school_id AND b.trip_id = a.trip_id
                 AND (a.effective_from, a.id) < (b.effective_from, b.id)
                WHERE a.school_id = t.school_id AND a.trip_id = t.id
                  AND (a.effective_to IS NULL OR a.effective_to > b.effective_from)
            )
            AND (
                (
                    t.status IN ('COMPLETED', 'CANCELLED')
                    AND (SELECT a.driver_id FROM trip_assignment a
                         WHERE a.school_id = t.school_id AND a.trip_id = t.id
                         ORDER BY a.effective_from DESC, a.id ASC LIMIT 1)
                        = ${driverId}::uuid
                )
                OR (
                    t.status = 'OPEN' AND t.started_at IS NOT NULL
                    AND (
                        SELECT count(*) = 1 AND bool_and(a.driver_id = ${driverId}::uuid)
                        FROM trip_assignment a
                        WHERE a.school_id = t.school_id AND a.trip_id = t.id
                          AND a.effective_from <= ${at}
                          AND (a.effective_to IS NULL OR a.effective_to > ${at})
                    )
                )
            )
        )
    )`;
}
const vehicleFields = { id: true, code: true, plateNumber: true } as const;
const driverFields = { id: true, code: true, fullName: true } as const;
const assignmentOrder = [
    { effectiveFrom: "desc" },
    { id: "asc" },
] satisfies Prisma.TripAssignmentOrderByWithRelationInput[];
const resourceRefs = {
    vehicleIdRef: { select: vehicleFields },
    driverIdRef: { select: driverFields },
} as const;
function summaryFields(schoolId: string, at: Date) {
    return {
        id: true,
        scheduleId: true,
        scheduleKey: true,
        serviceDate: true,
        direction: true,
        status: true,
        dataVersion: true,
        plannedStartAt: true,
        startedAt: true,
        completedAt: true,
        cancellationReason: true,
        cancelledAt: true,
        initialVehicleId: true,
        initialDriverId: true,
        passengerManifestPreparedAt: true,
        initialVehicleIdRef: { select: vehicleFields },
        initialDriverIdRef: { select: driverFields },
        TripAssignmentByTripId: {
            where: {
                schoolId,
                OR: [
                    {
                        tripIdRef: {
                            status: { in: ["COMPLETED", "CANCELLED"] },
                        },
                    },
                    {
                        tripIdRef: { status: "OPEN" },
                        effectiveFrom: { lte: at },
                        OR: [
                            { effectiveTo: null },
                            { effectiveTo: { gt: at } },
                        ],
                    },
                ],
            },
            orderBy: assignmentOrder,
            take: 1,
            select: {
                id: true,
                tripId: true,
                vehicleId: true,
                driverId: true,
                effectiveFrom: true,
                effectiveTo: true,
                ...resourceRefs,
            },
        },
    } satisfies Prisma.TripSelect;
}
function relations(schoolId: string) {
    return {
        initialVehicleIdRef: { select: vehicleFields },
        initialDriverIdRef: { select: driverFields },
        scheduleIdRef: {
            select: {
                id: true,
                scheduleKey: true,
                routeIdRef: {
                    select: {
                        id: true,
                        planVersionId: true,
                        routeCode: true,
                        label: true,
                    },
                },
            },
        },
        TripStopByTripId: {
            where: { schoolId, effectiveTo: null },
            orderBy: { sequenceNo: "asc" },
        },
        TripAssignmentByTripId: {
            where: { schoolId },
            orderBy: assignmentOrder,
            include: {
                ...resourceRefs,
                TrackingSessionByAssignmentId: {
                    where: { schoolId },
                    orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }],
                },
            },
        },
    } satisfies Prisma.TripInclude;
}
export const driverTripRepository = {
    profiles(db: Database, schoolId: string, accountId: string) {
        return db.driverProfile.findMany({
            where: { schoolId, accountId, deletedAt: null },
            select: { id: true },
        });
    },
    async owns(
        db: Database,
        schoolId: string,
        tripId: string,
        driverId: string,
        at: Date,
    ) {
        const rows = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
            SELECT t.id FROM trip t
            WHERE t.school_id = ${schoolId}::uuid AND t.id = ${tripId}::uuid
              AND ${ownership(driverId, at)}
        `);
        return rows.length === 1;
    },
    find(db: Database, schoolId: string, tripId: string) {
        return db.trip.findFirst({
            where: { schoolId, id: tripId },
            include: relations(schoolId),
        });
    },
    async list(
        db: Database,
        schoolId: string,
        driverId: string,
        query: z.infer<typeof driverTripQuery>,
        at: Date,
    ) {
        const orderFields = {
            plannedStartAt: "t.planned_start_at",
            serviceDate: "t.service_date",
            createdAt: "t.created_at",
            status: "t.status",
        } as const;
        const sort = query.sort ?? "-plannedStartAt";
        const descending = sort.startsWith("-");
        const field = descending ? sort.slice(1) : sort;
        if (!Object.prototype.hasOwnProperty.call(orderFields, field)) {
            return null;
        }
        const order = Prisma.raw(
            orderFields[field as keyof typeof orderFields] +
                (descending ? " DESC" : " ASC") +
                ", t.id ASC",
        );
        const where = Prisma.sql`t.school_id = ${schoolId}::uuid AND ${ownership(driverId, at)}
            ${query.status ? Prisma.sql`AND t.status = ${query.status}` : Prisma.empty}
            ${query.direction ? Prisma.sql`AND t.direction = ${query.direction}` : Prisma.empty}
            ${query.serviceDate ? Prisma.sql`AND t.service_date = ${query.serviceDate}::date` : Prisma.empty}`;
        const ids = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
                SELECT t.id FROM trip t WHERE ${where} ORDER BY ${order}
                LIMIT ${query.limit} OFFSET ${(query.page - 1) * query.limit}`);
        const counts = await db.$queryRaw<{ count: bigint }[]>(
            Prisma.sql`SELECT count(*) FROM trip t WHERE ${where}`,
        );
        const rows = await db.trip.findMany({
            where: { schoolId, id: { in: ids.map((row) => row.id) } },
            select: summaryFields(schoolId, at),
        });
        const byId = new Map(rows.map((row) => [row.id, row]));
        return {
            rows: ids.map((row) => byId.get(row.id)!),
            count: Number(counts[0]!.count),
        };
    },
    assignmentCount(db: Database, schoolId: string, tripId: string) {
        return db.tripAssignment.count({ where: { schoolId, tripId } });
    },
    latestPassengerStart(db: Database, schoolId: string, tripId: string) {
        return db.tripPassenger.aggregate({
            where: { schoolId, tripId, effectiveTo: null },
            _max: { effectiveFrom: true },
        });
    },
    createAssignment(
        db: Database,
        data: Prisma.TripAssignmentUncheckedCreateInput,
    ) {
        return db.tripAssignment.create({ data });
    },
    createSession(
        db: Database,
        data: Prisma.TrackingSessionUncheckedCreateInput,
    ) {
        return db.trackingSession.create({ data });
    },
};
