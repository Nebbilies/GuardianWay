import { Prisma } from "@prisma/client";
import type { Database } from "../../../config/database";
import type { SchoolPrincipal } from "../../../http/principal";
import type { TripTrackingQuery } from "./trip-tracking.contracts";
import {
    participants,
    tripScope,
    visibleStudent,
    visibleTrip,
} from "./trip-visibility.sql";

export { visibleStudent, visibleTrip };

const tripSelect = {
    id: true,
    serviceDate: true,
    direction: true,
    status: true,
    plannedStartAt: true,
    startedAt: true,
    completedAt: true,
    cancelledAt: true,
    initialVehicleIdRef: {
        select: { id: true, code: true, plateNumber: true },
    },
    initialDriverIdRef: {
        select: { id: true, code: true, fullName: true },
    },
    operatingPolicyIdRef: {
        select: { gpsStaleSeconds: true },
    },
} satisfies Prisma.TripSelect;

export type TrackingTripRecord = Prisma.TripGetPayload<{
    select: typeof tripSelect;
}>;

export type LatestPositionRow = {
    tripId: string;
    id: string;
    measuredAt: Date;
    receivedAt: Date;
    latitude: number;
    longitude: number;
    accuracyMetres: number | null;
    qualityStatus: string;
    qualityReason: string | null;
    assignmentId: string;
    vehicleId: string;
    vehicleCode: string | null;
};

export type ParentTripStudentRow = {
    tripId: string;
    studentId: string;
    studentCode: string;
    fullName: string;
    plannedTripStopId: string | null;
    stopSnapshot: Prisma.JsonValue | null;
    plannedAt: Date | null;
    disposition: string | null;
};

export async function tripKeys(
    db: Database,
    actor: SchoolPrincipal,
    query: TripTrackingQuery,
) {
    const effectiveStatus =
        query.status ??
        (!query.serviceDate && !query.tripId ? "OPEN" : undefined);
    const [row] = await db.$queryRaw<{ ids: string[]; total: number }[]>`
        WITH candidates AS (
            SELECT t.id, t.status, t.service_date, t.planned_start_at
            FROM trip t
            WHERE t.school_id = ${actor.schoolId}::uuid
              ${query.serviceDate ? Prisma.sql`AND t.service_date = ${query.serviceDate}::date` : Prisma.empty}
              ${query.direction ? Prisma.sql`AND t.direction = ${query.direction}` : Prisma.empty}
              ${effectiveStatus ? Prisma.sql`AND t.status = ${effectiveStatus}` : Prisma.empty}
              ${query.tripId ? Prisma.sql`AND t.id = ${query.tripId}::uuid` : Prisma.empty}
              ${tripScope(actor, query.studentId)}
        )
        SELECT ARRAY(
            SELECT id
            FROM candidates
            ORDER BY
              CASE WHEN status = 'OPEN' THEN 0 ELSE 1 END,
              service_date DESC,
              planned_start_at ASC,
              id ASC
            LIMIT ${query.limit}
            OFFSET ${(query.page - 1) * query.limit}
        ) AS ids,
        (SELECT count(*)::integer FROM candidates) AS total`;
    return row!;
}

export async function tripsById(
    db: Database,
    schoolId: string,
    ids: string[],
): Promise<TrackingTripRecord[]> {
    if (!ids.length) {
        return [];
    }
    const rows = await db.trip.findMany({
        where: { schoolId, id: { in: ids } },
        select: tripSelect,
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids
        .map((id) => byId.get(id))
        .filter((row): row is TrackingTripRecord => row !== undefined);
}

export function tripAssignments(
    db: Database,
    schoolId: string,
    tripIds: string[],
) {
    if (!tripIds.length) {
        return Promise.resolve([]);
    }
    return db.tripAssignment.findMany({
        where: { schoolId, tripId: { in: tripIds } },
        select: {
            id: true,
            tripId: true,
            effectiveFrom: true,
            effectiveTo: true,
            vehicleIdRef: {
                select: { id: true, code: true, plateNumber: true },
            },
            driverIdRef: {
                select: { id: true, code: true, fullName: true },
            },
        },
        orderBy: [{ effectiveFrom: "desc" }, { id: "desc" }],
    });
}

export type TrackingAssignmentRecord = Awaited<
    ReturnType<typeof tripAssignments>
>[number];

export async function latestPositionsByTrip(
    db: Database,
    schoolId: string,
    tripIds: string[],
    evaluatedAt: Date,
): Promise<LatestPositionRow[]> {
    if (!tripIds.length) {
        return [];
    }
    return db.$queryRaw<LatestPositionRow[]>`
        SELECT DISTINCT ON (s.trip_id)
          s.trip_id AS "tripId",
          s.id,
          s.measured_at AS "measuredAt",
          s.received_at AS "receivedAt",
          s.latitude,
          s.longitude,
          s.accuracy_metres AS "accuracyMetres",
          s.quality_status AS "qualityStatus",
          s.quality_reason AS "qualityReason",
          s.assignment_id AS "assignmentId",
          s.vehicle_id AS "vehicleId",
          s.vehicle_code AS "vehicleCode"
        FROM (
          SELECT
            ta.trip_id,
            g.id,
            g.measured_at,
            g.received_at,
            g.latitude,
            g.longitude,
            g.accuracy_metres,
            g.quality_status,
            g.quality_reason,
            ta.id AS assignment_id,
            ta.vehicle_id,
            v.code AS vehicle_code
          FROM trip_assignment ta
          JOIN tracking_session ts
            ON ts.school_id = ta.school_id
           AND ts.assignment_id = ta.id
          LEFT JOIN vehicle v
            ON v.school_id = ta.school_id
           AND v.id = ta.vehicle_id
          CROSS JOIN LATERAL (
            SELECT
              g.id,
              g.measured_at,
              g.received_at,
              g.latitude,
              g.longitude,
              g.accuracy_metres,
              g.quality_status,
              g.quality_reason
            FROM gps_position g
            WHERE g.school_id = ts.school_id
              AND g.tracking_session_id = ts.id
              AND g.measured_at >= GREATEST(ta.effective_from, ts.effective_from)
              AND g.measured_at <= ${evaluatedAt}::timestamptz
              AND g.measured_at < LEAST(
                COALESCE(ta.effective_to, 'infinity'::timestamptz),
                COALESCE(ts.effective_to, 'infinity'::timestamptz),
                COALESCE(ts.ended_at, 'infinity'::timestamptz)
              )
            ORDER BY g.measured_at DESC, g.id DESC
            LIMIT 1
          ) g
          WHERE ta.school_id = ${schoolId}::uuid
            AND ta.trip_id = ANY(${tripIds}::uuid[])
        ) s
        ORDER BY s.trip_id, s.measured_at DESC, s.id DESC`;
}

export async function parentTripStudents(
    db: Database,
    actor: SchoolPrincipal,
    tripIds: string[],
    studentId?: string,
): Promise<ParentTripStudentRow[]> {
    if (actor.role !== "PARENT" || !tripIds.length) {
        return [];
    }
    return db.$queryRaw<ParentTripStudentRow[]>`
        SELECT
          t.id AS "tripId",
          s.id AS "studentId",
          s.student_code AS "studentCode",
          s.full_name AS "fullName",
          tp.trip_stop_id AS "plannedTripStopId",
          ts.stop_snapshot AS "stopSnapshot",
          ts.planned_at AS "plannedAt",
          tp.disposition AS "disposition"
        FROM trip t
        CROSS JOIN LATERAL (${participants(actor, studentId)}) p
        JOIN student s
          ON s.school_id = t.school_id
         AND s.id = p.id
        LEFT JOIN LATERAL (
          SELECT p_cur.trip_stop_id, p_cur.disposition
          FROM trip_passenger p_cur
          WHERE p_cur.school_id = t.school_id
            AND p_cur.trip_id = t.id
            AND p_cur.student_id = s.id
            AND p_cur.effective_to IS NULL
          ORDER BY p_cur.version_no DESC, p_cur.id DESC
          LIMIT 1
        ) tp ON TRUE
        LEFT JOIN trip_stop ts
          ON ts.school_id = t.school_id
         AND ts.id = tp.trip_stop_id
        WHERE t.school_id = ${actor.schoolId}::uuid
          AND t.id = ANY(${tripIds}::uuid[])
        ORDER BY t.id, s.student_code ASC, s.id ASC`;
}

export function activeTripStops(
    db: Database,
    schoolId: string,
    tripId: string,
) {
    return db.tripStop.findMany({
        where: { schoolId, tripId, effectiveTo: null },
        select: {
            id: true,
            stopId: true,
            sequenceNo: true,
            plannedAt: true,
            stopSnapshot: true,
        },
        orderBy: [{ sequenceNo: "asc" }, { id: "asc" }],
    });
}
