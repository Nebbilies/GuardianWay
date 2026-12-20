import { Prisma } from "@prisma/client";
import type { Database } from "../../../config/database";
import type { AttendanceEvidence } from "./attendance.policy";

// Prisma maps P2002 to a generic conflict at the transaction boundary.
// Preserve this specific race so the service can re-read after rollback.
export class AttendanceKeyCollision extends Error {}

export function isAttendanceKeyCollision(error: unknown) {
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
            ((target.includes("school_id") &&
                target.includes("operation_key")) ||
                (target.includes("schoolId") &&
                    target.includes("operationKey")))
        );
    }
    return target === "uq_attendance_event_school_id_operation_key";
}

// Use the same passenger interval checks for live history and milestone evidence.
const invalidPassengerObservation = Prisma.sql`
    p.student_id IS DISTINCT FROM e.student_id
    OR e.occurred_at < p.effective_from
    OR (
        p.effective_to IS NOT NULL
        AND e.occurred_at >= p.effective_to
        AND NOT (
            p.disposition = 'EXPECTED'
            AND p.absence_request_id IS NULL
            AND EXISTS (
                SELECT 1
                FROM trip_passenger succ
                JOIN trip t ON t.school_id = p.school_id
                    AND t.id = p.trip_id
                WHERE succ.school_id = p.school_id
                    AND succ.trip_id = p.trip_id
                    AND succ.student_id = p.student_id
                    AND succ.previous_passenger_id = p.id
                    AND succ.disposition = 'ABSENT_APPROVED'
                    AND succ.absence_request_id IS NOT NULL
                    AND t.started_at IS NOT NULL
                    AND succ.effective_from > t.started_at
                    AND succ.effective_from = p.effective_to
                    AND (
                        succ.effective_to IS NULL
                        OR e.occurred_at < succ.effective_to
                    )
            )
        )
    )
`;

export const attendanceRepository = {
    byKey(db: Database, schoolId: string, operationKey: string) {
        return db.attendanceEvent.findUnique({
            where: { schoolId_operationKey: { schoolId, operationKey } },
            include: {
                assignmentIdRef: {
                    select: {
                        vehicleId: true,
                        tripId: true,
                        effectiveFrom: true,
                        effectiveTo: true,
                    },
                },
                tripPassengerIdRef: {
                    select: { tripId: true, studentId: true },
                },
            },
        });
    },
    passenger(db: Database, schoolId: string, tripId: string, id: string) {
        return db.tripPassenger.findFirst({
            where: { schoolId, tripId, id },
            select: {
                id: true,
                studentId: true,
                tripStopId: true,
                effectiveFrom: true,
                effectiveTo: true,
                disposition: true,
                absenceRequestId: true,
            },
        });
    },
    lateAbsenceSuccessor(
        db: Database,
        schoolId: string,
        tripId: string,
        studentId: string,
        previousPassengerId: string,
        effectiveFrom: Date,
    ) {
        return db.tripPassenger.findFirst({
            where: {
                schoolId,
                tripId,
                studentId,
                previousPassengerId,
                disposition: "ABSENT_APPROVED",
                absenceRequestId: { not: null },
                effectiveFrom,
            },
            select: { id: true, effectiveFrom: true, effectiveTo: true },
        });
    },
    // Trip ownership already requires exactly one assignment at this instant.
    assignment(db: Database, schoolId: string, tripId: string, at: Date) {
        return db.tripAssignment.findFirst({
            where: {
                schoolId,
                tripId,
                effectiveFrom: { lte: at },
                OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }],
            },
            select: {
                id: true,
                driverId: true,
                vehicleId: true,
                effectiveFrom: true,
            },
        });
    },
    // A null kind marks evidence for review without inventing a movement.
    // The left join keeps the movement even when its assignment was inactive.
    // Check passenger and stop versions at the observation time. Keep the ID
    // joins unfiltered so a conflicting passenger link flags both pupils.
    history(
        db: Database,
        schoolId: string,
        tripId: string,
        studentId?: string,
    ) {
        const pupil = studentId
            ? Prisma.sql`WHERE student_id = ${studentId}::uuid`
            : Prisma.empty;
        return db.$queryRaw<AttendanceEvidence[]>`
            SELECT student_id AS "studentId", kind, occurred_at AS "occurredAt", vehicle_id AS "vehicleId",
                   event_id AS "attendanceEventId", trip_passenger_id AS "tripPassengerId",
                   assignment_id AS "assignmentId"
            FROM (
                SELECT e.student_id, e.event_kind AS kind, e.occurred_at, a.vehicle_id, e.id,
                       e.id AS event_id, e.trip_passenger_id, e.assignment_id
                FROM attendance_event e
                LEFT JOIN trip_assignment a ON a.school_id = e.school_id
                    AND a.trip_id = e.trip_id AND a.id = e.assignment_id
                    AND a.effective_from <= e.occurred_at
                    AND (a.effective_to IS NULL OR e.occurred_at < a.effective_to)
                WHERE e.school_id = ${schoolId}::uuid AND e.trip_id = ${tripId}::uuid
                UNION ALL
                SELECT affected.id, NULL, e.occurred_at, NULL, e.id, NULL, NULL, NULL
                FROM attendance_event e
                LEFT JOIN trip_passenger p ON p.school_id = e.school_id
                    AND p.trip_id = e.trip_id AND p.id = e.trip_passenger_id
                LEFT JOIN trip_stop s ON s.school_id = e.school_id
                    AND s.trip_id = e.trip_id AND s.id = e.trip_stop_id
                CROSS JOIN LATERAL (VALUES (e.student_id), (NULLIF(p.student_id, e.student_id))) affected(id)
                WHERE e.school_id = ${schoolId}::uuid AND e.trip_id = ${tripId}::uuid
                    AND (
                        (e.trip_passenger_id IS NOT NULL AND (
                            ${invalidPassengerObservation}
                        ))
                        OR (e.trip_stop_id IS NOT NULL AND (
                            s.id IS NULL
                            OR e.occurred_at < s.effective_from
                            OR (s.effective_to IS NOT NULL AND e.occurred_at >= s.effective_to)
                        ))
                    )
                    AND affected.id IS NOT NULL
                UNION ALL
                SELECT affected.id, NULL, r.created_at, NULL, r.id, NULL, NULL, NULL
                FROM attendance_revision r
                JOIN attendance_event e ON e.school_id = r.school_id AND e.id = r.attendance_event_id
                CROSS JOIN LATERAL (VALUES (e.student_id), (r.effective_student_id)) affected(id)
                WHERE e.school_id = ${schoolId}::uuid AND e.trip_id = ${tripId}::uuid
                    AND affected.id IS NOT NULL
                UNION ALL
                SELECT s.student_id, NULL, s.occurred_at, NULL, s.id, NULL, NULL, NULL
                FROM student_transfer s
                WHERE s.school_id = ${schoolId}::uuid AND EXISTS (
                    SELECT 1 FROM trip_assignment a
                    WHERE a.school_id = s.school_id AND a.trip_id = ${tripId}::uuid
                        AND a.id IN (s.from_assignment_id, s.to_assignment_id)
                )
            ) facts
            ${pupil}
            ORDER BY student_id, occurred_at, id`;
    },
    async hasAttendanceBeyondMilestone(
        db: Database,
        schoolId: string,
        tripId: string,
        startedAt: Date,
        pickupStopKey: string | null,
    ) {
        const milestone = pickupStopKey
            ? Prisma.sql`m.logical_stop_key = ${pickupStopKey}::uuid`
            : Prisma.sql`m.stop_snapshot->>'kind' = 'SCHOOL'`;
        // Revisions are held for review by the operational attendance reader.
        // An observation at the milestone itself does not prove the bus left it.
        const [row] = await db.$queryRaw<{ passed: boolean }[]>`
            SELECT EXISTS (
                SELECT 1 FROM attendance_event e
                JOIN trip_assignment a ON a.school_id = e.school_id
                    AND a.trip_id = e.trip_id AND a.id = e.assignment_id
                    AND e.occurred_at >= a.effective_from
                    AND (a.effective_to IS NULL OR e.occurred_at < a.effective_to)
                JOIN trip_stop observed ON observed.school_id = e.school_id
                    AND observed.trip_id = e.trip_id AND observed.id = e.trip_stop_id
                    AND e.occurred_at >= observed.effective_from
                    AND (observed.effective_to IS NULL OR e.occurred_at < observed.effective_to)
                JOIN trip_stop m ON m.school_id = e.school_id AND m.trip_id = e.trip_id
                    AND ${milestone} AND observed.sequence_no > m.sequence_no
                    AND e.occurred_at >= m.effective_from
                    AND (m.effective_to IS NULL OR e.occurred_at < m.effective_to)
                LEFT JOIN trip_passenger p ON p.school_id = e.school_id
                    AND p.trip_id = e.trip_id AND p.id = e.trip_passenger_id
                WHERE e.school_id = ${schoolId}::uuid AND e.trip_id = ${tripId}::uuid
                    AND e.event_kind IN ('BOARD', 'ALIGHT')
                    AND e.occurred_at BETWEEN ${startedAt} AND CURRENT_TIMESTAMP
                    AND (e.trip_passenger_id IS NULL OR NOT (${invalidPassengerObservation}))
                    AND NOT EXISTS (
                        SELECT 1 FROM attendance_revision r
                        WHERE r.school_id = e.school_id AND r.attendance_event_id = e.id
                    )
            ) AS passed
        `;
        return row?.passed ?? false;
    },
    async insert(
        db: Database,
        data: Prisma.AttendanceEventUncheckedCreateInput,
    ) {
        try {
            return await db.attendanceEvent.create({ data });
        } catch (error) {
            if (isAttendanceKeyCollision(error)) {
                throw new AttendanceKeyCollision();
            }
            throw error;
        }
    },
    advanceVersion(
        db: Database,
        schoolId: string,
        id: string,
        dataVersion: number,
        startedAt: Date,
    ) {
        return db.trip.updateMany({
            where: {
                schoolId,
                id,
                dataVersion,
                status: "OPEN",
                startedAt,
                completedAt: null,
                cancelledAt: null,
                closedReconciliationId: null,
            },
            data: { dataVersion: { increment: 1 } },
        });
    },
};
