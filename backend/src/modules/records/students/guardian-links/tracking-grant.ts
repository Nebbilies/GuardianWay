import { Prisma } from "@prisma/client";

// Both instants must belong to the same grant. A later re-grant cannot
// retroactively unlock trips from a previous relationship.
export function trackingGrant(
    schoolId: string,
    accountId: string,
    student: Prisma.Sql,
    tripStart: Prisma.Sql = Prisma.sql`CURRENT_TIMESTAMP`,
) {
    return Prisma.sql`EXISTS (
        SELECT 1 FROM guardian_link g
        WHERE g.school_id = ${schoolId}::uuid AND g.guardian_account_id = ${accountId}::uuid
          AND g.student_id = ${student} AND g.can_track
          AND g.effective_from <= LEAST(CURRENT_TIMESTAMP, ${tripStart})
          AND (g.effective_to IS NULL OR g.effective_to > GREATEST(CURRENT_TIMESTAMP, ${tripStart}))
    )`;
}
