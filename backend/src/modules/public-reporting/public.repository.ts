import prisma from "../../config/prisma";
export const publicRepository = {
    async aggregate(now: Date) {
        const school = { status: "ACTIVE", deletedAt: null };
        const [
            routes,
            activeBuses,
            schoolStops,
            completedTripsLast30Days,
            gps,
        ] = await Promise.all([
            prisma.$queryRaw<{ count: bigint }[]>`
                WITH current_plans AS (
                    SELECT DISTINCT ON (p.school_id, p.plan_key) p.id
                    FROM plan_version p JOIN school s ON s.id = p.school_id
                    WHERE s.status = 'ACTIVE' AND s.deleted_at IS NULL AND p.status = 'APPROVED'
                      AND p.effective_from <= (${now}::timestamptz AT TIME ZONE s.timezone)::date
                      AND (p.effective_to IS NULL OR p.effective_to >= (${now}::timestamptz AT TIME ZONE s.timezone)::date)
                    ORDER BY p.school_id, p.plan_key, p.version_no DESC
                ) SELECT count(*)::bigint AS count FROM planned_route r JOIN current_plans p ON p.id = r.plan_version_id
            `,
            prisma.vehicle.count({
                where: {
                    deletedAt: null,
                    status: "AVAILABLE",
                    schoolIdRef: school,
                },
            }),
            prisma.stop.count({
                where: {
                    deletedAt: null,
                    status: "ACTIVE",
                    kind: "SCHOOL",
                    schoolIdRef: school,
                },
            }),
            prisma.trip.count({
                where: {
                    status: "COMPLETED",
                    completedAt: {
                        gte: new Date(now.getTime() - 30 * 86400000),
                        lte: now,
                    },
                    schoolIdRef: school,
                },
            }),
            prisma.$queryRaw<{ count: bigint; latest: Date | null }[]>`
                SELECT
                    count(g.id)::bigint AS count,
                    max(g.measured_at) AS latest
                FROM gps_position g
                JOIN school s ON s.id = g.school_id
                JOIN tracking_session ts
                  ON ts.school_id = g.school_id
                 AND ts.id = g.tracking_session_id
                WHERE s.status = 'ACTIVE'
                  AND s.deleted_at IS NULL
                  AND g.quality_status = 'ACCEPTED'
                  AND g.accuracy_metres IS NOT NULL
                  AND g.measured_at >= ${new Date(now.getTime() - 86400000)}
                  AND g.measured_at <= ${now}
                  AND g.measured_at >= ts.effective_from
                  AND (ts.effective_to IS NULL OR g.measured_at <= ts.effective_to)
                  AND (ts.ended_at IS NULL OR g.measured_at <= ts.ended_at)
            `,
        ]);
        return {
            activeRoutes: Number(routes[0]?.count ?? 0),
            activeBuses,
            schoolStops,
            completedTripsLast30Days,
            trackingLogsLast24Hours: Number(gps[0]?.count ?? 0),
            latestTrackingAt: gps[0]?.latest?.toISOString() ?? null,
        };
    },
};
