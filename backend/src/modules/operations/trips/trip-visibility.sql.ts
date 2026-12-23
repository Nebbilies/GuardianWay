import { Prisma } from "@prisma/client";
import type { Database } from "../../../config/database";
import type { SchoolPrincipal } from "../../../http/principal";
import { trackingGrant } from "../../records/students";

export function studentScope(actor: SchoolPrincipal, tripStart?: Prisma.Sql) {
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

// Correlated to a dated trip (alias `t`), so discovery, detail, and tracking
// reads all share the exact same population and guardian tracking grant rules.
export function participants(actor: SchoolPrincipal, studentId?: string) {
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

export function tripScope(actor: SchoolPrincipal, studentId?: string) {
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
