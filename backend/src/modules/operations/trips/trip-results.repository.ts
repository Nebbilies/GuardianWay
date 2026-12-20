import { Prisma } from "@prisma/client";
import type { Database } from "../../../config/database";
import type { SchoolPrincipal } from "../../../http/principal";
import { trackingGrant } from "../../records/students";
import type {
    TripResultsQuery,
    ResultStudentsQuery,
} from "./trip-results.contracts";

function studentScope(actor: SchoolPrincipal, tripStart?: Prisma.Sql) {
    return actor.role === "PARENT"
        ? Prisma.sql`AND s.deleted_at IS NULL AND
        ${trackingGrant(actor.schoolId, actor.accountId, Prisma.sql`s.id`, tripStart)}`
        : Prisma.empty;
}
export async function visibleStudent(
    db: Database,
    actor: SchoolPrincipal,
    id: string,
) {
    const rows = await db.$queryRaw<
        unknown[]
    >`SELECT 1 FROM student s WHERE s.school_id = ${actor.schoolId}::uuid
        AND s.id = ${id}::uuid ${studentScope(actor)}`;
    return rows.length > 0;
}

// Correlated to a dated trip, so both discovery and the detail count use the
// same population, including students known only through operational evidence.
function participants(actor: SchoolPrincipal, studentId?: string) {
    return Prisma.sql`SELECT s.id, s.student_code FROM (
        SELECT p.student_id FROM trip_passenger p
          WHERE p.school_id=t.school_id AND p.trip_id=t.id AND p.effective_to IS NULL
        UNION SELECT p.student_id FROM trip_passenger p
          JOIN absence_request a ON a.school_id=p.school_id AND a.id=p.absence_request_id
            AND a.trip_id=p.trip_id AND a.registration_day_id=p.registration_day_id
          JOIN registration_day d ON d.school_id=p.school_id AND d.id=p.registration_day_id
          JOIN service_registration r ON r.school_id=d.school_id AND r.id=d.registration_id
            AND r.student_id=p.student_id
          WHERE p.school_id=t.school_id AND p.trip_id=t.id AND p.effective_to IS NOT NULL
            AND p.disposition='ABSENT_APPROVED' AND a.status='APPLIED' AND a.applied_at IS NOT NULL
            AND d.service_date=t.service_date AND d.direction=t.direction
        UNION SELECT e.student_id FROM attendance_event e WHERE e.school_id=t.school_id AND e.trip_id=t.id
        UNION SELECT p.student_id FROM attendance_event e JOIN trip_passenger p
          ON p.school_id=e.school_id AND p.trip_id=e.trip_id AND p.id=e.trip_passenger_id
          WHERE e.school_id=t.school_id AND e.trip_id=t.id
        UNION SELECT r.effective_student_id FROM attendance_event e JOIN attendance_revision r
          ON r.school_id=e.school_id AND r.attendance_event_id=e.id WHERE e.school_id=t.school_id AND e.trip_id=t.id
        UNION SELECT x.student_id FROM student_trip_resolution x WHERE x.school_id=t.school_id AND x.trip_id=t.id
        UNION SELECT x.student_id FROM trip_assignment a JOIN student_transfer x ON x.school_id=a.school_id
          AND a.id IN (x.from_assignment_id,x.to_assignment_id) WHERE a.school_id=t.school_id AND a.trip_id=t.id
        UNION SELECT i.student_id FROM reconciliation_item i WHERE i.school_id=t.school_id AND i.reconciliation_id=t.closed_reconciliation_id
    ) p JOIN student s ON s.school_id=t.school_id AND s.id=p.student_id
    WHERE TRUE ${studentId ? Prisma.sql`AND s.id=${studentId}::uuid` : Prisma.empty}
    ${studentScope(actor, Prisma.sql`t.planned_start_at`)}`;
}
const assignmentSelect = {
    id: true,
    vehicleId: true,
    driverId: true,
    vehicleIdRef: { select: { code: true } },
    driverIdRef: { select: { fullName: true } },
    effectiveFrom: true,
    effectiveTo: true,
    updatedAt: true,
} as const;
const tripSelect = {
    id: true,
    serviceDate: true,
    direction: true,
    status: true,
    plannedStartAt: true,
    initialVehicleId: true,
    initialVehicleIdRef: { select: { code: true } },
    startedAt: true,
    completedAt: true,
    cancelledAt: true,
    passengerManifestPreparedAt: true,
    dataVersion: true,
    closedReconciliationIdRef: {
        select: {
            id: true,
            evaluatedAt: true,
            result: true,
            purpose: true,
            evaluatedDataVersion: true,
            performedById: true,
            vehicleCheckById: true,
            vehicleCheckConfirmedAt: true,
            vehicleCheckScope: true,
        },
    },
} satisfies Prisma.TripSelect;
export type ResultTripRecord = Prisma.TripGetPayload<{
    select: typeof tripSelect;
}>;
export function tripsById(db: Database, schoolId: string, ids: string[]) {
    return db.trip.findMany({
        where: { schoolId, id: { in: ids } },
        select: tripSelect,
        orderBy: [
            { serviceDate: "asc" },
            { plannedStartAt: "asc" },
            { id: "asc" },
        ],
    });
}
export function tripAssignments(
    db: Database,
    schoolId: string,
    tripIds: string[],
) {
    return db.tripAssignment.findMany({
        where: { schoolId, tripId: { in: tripIds } },
        select: { ...assignmentSelect, tripId: true },
        orderBy: [{ effectiveFrom: "asc" }, { id: "asc" }],
    });
}
function tripScope(actor: SchoolPrincipal, studentId?: string) {
    return actor.role === "PARENT" || studentId
        ? Prisma.sql`AND EXISTS (${participants(actor, studentId)})`
        : Prisma.empty;
}
export async function visibleTrip(
    db: Database,
    actor: SchoolPrincipal,
    tripId: string,
    studentId?: string,
) {
    const rows = await db.$queryRaw<
        unknown[]
    >`SELECT 1 FROM trip t WHERE t.school_id=${actor.schoolId}::uuid AND t.id=${tripId}::uuid
        ${tripScope(actor, studentId)}`;
    return rows.length > 0;
}
async function keys(
    db: Database,
    source: Prisma.Sql,
    order: Prisma.Sql,
    { page, limit }: ResultStudentsQuery,
) {
    const [row] = await db.$queryRaw<
        { ids: string[]; total: number }[]
    >`WITH candidates AS (${source})
        SELECT ARRAY(SELECT id FROM candidates ORDER BY ${order} LIMIT ${limit} OFFSET ${(page - 1) * limit}) AS ids,
        (SELECT count(*)::integer FROM candidates) AS total`;
    return row!;
}
export function tripKeys(
    db: Database,
    actor: SchoolPrincipal,
    query: TripResultsQuery,
) {
    const { dateFrom, dateTo, direction, tripId, studentId } = query;
    return keys(
        db,
        Prisma.sql`SELECT t.id,t.service_date,t.planned_start_at FROM trip t
        WHERE t.school_id=${actor.schoolId}::uuid AND t.service_date BETWEEN ${dateFrom}::date AND ${dateTo}::date
        ${direction ? Prisma.sql`AND t.direction=${direction}` : Prisma.empty}
        ${tripId ? Prisma.sql`AND t.id=${tripId}::uuid` : Prisma.empty} ${tripScope(actor, studentId)}`,
        Prisma.sql`service_date,planned_start_at,id`,
        query,
    );
}
export function studentKeys(
    db: Database,
    actor: SchoolPrincipal,
    tripId: string,
    query: ResultStudentsQuery,
) {
    return keys(
        db,
        Prisma.sql`SELECT p.id,p.student_code FROM trip t CROSS JOIN LATERAL
        (${participants(actor, query.studentId)}) p WHERE t.school_id=${actor.schoolId}::uuid AND t.id=${tripId}::uuid`,
        Prisma.sql`student_code,id`,
        query,
    );
}

const stopSelect = {
    id: true,
    tripId: true,
    plannedAt: true,
    stopSnapshot: true,
    versionNo: true,
    effectiveFrom: true,
    effectiveTo: true,
} as const;
export async function studentEvidence(
    db: Database,
    actor: SchoolPrincipal,
    tripId: string,
    ids: string[],
    closeId?: string,
) {
    const { schoolId } = actor;
    const studentId = { in: ids };
    const scope = { schoolId, tripId, studentId };
    const [
        students,
        passengers,
        events,
        transfers,
        assignments,
        resolutions,
        items,
    ] = await Promise.all([
        db.student.findMany({
            where: { schoolId, id: studentId },
            select: { id: true, studentCode: true, fullName: true },
            orderBy: [{ studentCode: "asc" }, { id: "asc" }],
        }),
        db.tripPassenger.findMany({
            where: scope,
            include: {
                tripStopIdRef: { select: stopSelect },
                absenceRequestIdRef: {
                    select: {
                        id: true,
                        status: true,
                        appliedAt: true,
                        tripId: true,
                        registrationDayId: true,
                    },
                },
                registrationDayIdRef: {
                    select: {
                        direction: true,
                        serviceDate: true,
                        registrationIdRef: { select: { studentId: true } },
                    },
                },
            },
            orderBy: { versionNo: "asc" },
        }),
        db.attendanceEvent.findMany({
            where: {
                schoolId,
                tripId,
                OR: [
                    { studentId },
                    { tripPassengerIdRef: { tripId, studentId } },
                    {
                        AttendanceRevisionByAttendanceEventId: {
                            some: { schoolId, effectiveStudentId: studentId },
                        },
                    },
                ],
            },
            select: {
                id: true,
                studentId: true,
                eventKind: true,
                occurredAt: true,
                createdAt: true,
                assignmentId: true,
                tripPassengerId: true,
                outsideManifest: true,
                method: true,
                tripStopIdRef: { select: stopSelect },
                AttendanceRevisionByAttendanceEventId: {
                    where: { schoolId },
                    orderBy: [{ revisionNo: "asc" }, { id: "asc" }],
                    select: {
                        id: true,
                        revisionNo: true,
                        previousRevisionId: true,
                        action: true,
                        createdAt: true,
                        effectiveOccurredAt: true,
                        effectiveEventKind: true,
                        effectiveStudentId: true,
                        effectiveAssignmentId: true,
                        effectiveTripStopIdRef: { select: stopSelect },
                    },
                },
            },
            orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
        }),
        db.studentTransfer.findMany({
            where: {
                schoolId,
                studentId,
                OR: [
                    { fromAssignmentIdRef: { tripId } },
                    { toAssignmentIdRef: { tripId } },
                ],
            },
            select: {
                id: true,
                studentId: true,
                fromAssignmentId: true,
                toAssignmentId: true,
                occurredAt: true,
                createdAt: true,
            },
            orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
        }),
        tripAssignments(db, schoolId, [tripId]),
        db.studentTripResolution.findMany({
            where: scope,
            orderBy: [{ caseKey: "asc" }, { revisionNo: "asc" }],
        }),
        closeId
            ? db.reconciliationItem.findMany({
                  where: { schoolId, studentId, reconciliationId: closeId },
                  select: {
                      studentId: true,
                      result: true,
                      tripPassengerId: true,
                      ReconciliationEvidenceByItemId: {
                          where: { schoolId },
                          orderBy: { id: "asc" },
                          select: {
                              attendanceEventId: true,
                              attendanceRevisionId: true,
                              transferId: true,
                          },
                      },
                  },
              })
            : [],
    ]);
    const known = new Set(assignments.map((a) => a.id));
    const externalIds = Array.from(
        new Set(
            transfers.flatMap((t) =>
                [t.fromAssignmentId, t.toAssignmentId].filter(
                    (id) => !known.has(id),
                ),
            ),
        ),
    );
    const transferAssignments = externalIds.length
        ? await db.tripAssignment.findMany({
              where: { schoolId, id: { in: externalIds } },
              select: { ...assignmentSelect, tripId: true },
              orderBy: [{ effectiveFrom: "asc" }, { id: "asc" }],
          })
        : [];
    let allowedTransferTrips: Set<string> | null = null;
    if (transferAssignments.length && actor.role === "PARENT") {
        const otherTripIds = Array.from(
            new Set(transferAssignments.map((a) => a.tripId)),
        );
        const transferStudentIds = Array.from(
            new Set(transfers.map((t) => t.studentId)),
        );
        const rows = await db.$queryRaw<
            { studentId: string; tripId: string }[]
        >`SELECT s.id AS "studentId", t.id AS "tripId"
            FROM student s
            JOIN trip t ON t.school_id = s.school_id
            WHERE s.school_id = ${schoolId}::uuid
              AND s.id = ANY(${transferStudentIds}::uuid[])
              AND t.id = ANY(${otherTripIds}::uuid[])
              ${studentScope(actor, Prisma.sql`t.planned_start_at`)}`;
        allowedTransferTrips = new Set(
            rows.map((row) => `${row.studentId}:${row.tripId}`),
        );
    }
    return {
        students,
        passengers,
        events,
        transfers,
        assignments,
        transferAssignments,
        canReadTransferTrip: (student: string, otherTripId: string) =>
            allowedTransferTrips === null ||
            allowedTransferTrips.has(`${student}:${otherTripId}`),
        resolutions,
        items,
    };
}
export type StudentEvidence = Awaited<ReturnType<typeof studentEvidence>>;
