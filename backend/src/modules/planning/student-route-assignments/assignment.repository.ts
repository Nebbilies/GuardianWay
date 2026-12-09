import { Prisma } from "@prisma/client";
import prisma from "../../../config/prisma";
import type { Database } from "../../../config/database";
import { pageResult } from "../../../http/contracts/pagination";
import { dateValue } from "../../../utils/school-time";
import type {
    AssignmentQuery,
    AssignmentRoutesQuery,
} from "./assignment.contracts";

const stopSelect = {
    id: true,
    code: true,
    name: true,
    kind: true,
    status: true,
    deletedAt: true,
    allowsPickup: true,
    allowsDropoff: true,
} satisfies Prisma.StopSelect;
const routeInclude = {
    planVersionIdRef: { include: { policyVersionIdRef: true } },
    vehicleIdRef: {
        select: { studentCapacity: true, status: true, deletedAt: true },
    },
    PlannedStopByRouteId: { orderBy: { sequenceNo: "asc" } },
} satisfies Prisma.PlannedRouteInclude;
const demandInclude = {
    registrationIdRef: {
        select: {
            status: true,
            studentId: true,
            studentIdRef: {
                select: {
                    id: true,
                    studentCode: true,
                    fullName: true,
                    status: true,
                    deletedAt: true,
                },
            },
        },
    },
    approvedStopIdRef: { select: stopSelect },
    assignedRouteIdRef: { include: routeInclude },
} satisfies Prisma.RegistrationDayInclude;

export type AssignmentRoute = Prisma.PlannedRouteGetPayload<{
    include: typeof routeInclude;
}>;
export type AssignmentDemand = Prisma.RegistrationDayGetPayload<{
    include: typeof demandInclude;
}>;

export const assignmentRepository = {
    async transactionIsolation(database: Database) {
        const [row] = await database.$queryRaw<{ isolationLevel: string }[]>`
            SELECT current_setting('transaction_isolation') AS "isolationLevel"
        `;
        return row.isolationLevel;
    },
    findDemand(schoolId: string, id: string, database: Database = prisma) {
        return database.registrationDay.findFirst({
            where: { schoolId, id },
            include: demandInclude,
        });
    },
    async list(schoolId: string, query: AssignmentQuery, database: Database) {
        const assignmentFilter: Prisma.RegistrationDayWhereInput =
            query.assignmentStatus === "ASSIGNED"
                ? { assignedRouteId: { not: null } }
                : query.assignmentStatus === "UNASSIGNED"
                  ? { assignedRouteId: null }
                  : {};
        const where: Prisma.RegistrationDayWhereInput = {
            schoolId,
            serviceDate: dateValue(query.serviceDate),
            direction: query.direction,
            registrationIdRef: {
                schoolId,
                status: "APPROVED",
                studentId: query.studentId,
                ...(query.search
                    ? {
                          studentIdRef: {
                              OR: [
                                  {
                                      studentCode: {
                                          contains: query.search,
                                          mode: "insensitive",
                                      },
                                  },
                                  {
                                      fullName: {
                                          contains: query.search,
                                          mode: "insensitive",
                                      },
                                  },
                              ],
                          },
                      }
                    : {}),
            },
            AND: [
                assignmentFilter,
                ...(query.routeId ? [{ assignedRouteId: query.routeId }] : []),
            ],
            // Keep stale reservations visible for release, while excluding inactive unassigned students.
            OR: [
                { assignedRouteId: { not: null } },
                {
                    registrationIdRef: {
                        studentIdRef: { status: "ACTIVE", deletedAt: null },
                    },
                },
            ],
        };
        const [rows, count] = await Promise.all([
            database.registrationDay.findMany({
                where,
                include: demandInclude,
                skip: (query.page - 1) * query.limit,
                take: query.limit,
                orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            }),
            database.registrationDay.count({ where }),
        ]);
        return pageResult(rows, count, query);
    },
    findRoute(schoolId: string, id: string, database: Database) {
        return database.plannedRoute.findFirst({
            where: { schoolId, id },
            include: routeInclude,
        });
    },
    async listRoutes(
        schoolId: string,
        day: AssignmentDemand,
        query: AssignmentRoutesQuery,
        database: Database,
    ) {
        const where: Prisma.PlannedRouteWhereInput = {
            schoolId,
            planVersionIdRef: {
                schoolId,
                status: "APPROVED",
                direction: day.direction,
                effectiveFrom: { lte: day.serviceDate },
                OR: [
                    { effectiveTo: null },
                    { effectiveTo: { gte: day.serviceDate } },
                ],
            },
            vehicleIdRef: { status: "AVAILABLE", deletedAt: null },
            PlannedStopByRouteId: { some: { stopId: day.approvedStopId! } },
        };
        const [rows, count] = await Promise.all([
            database.plannedRoute.findMany({
                where,
                include: routeInclude,
                skip: (query.page - 1) * query.limit,
                take: query.limit,
                orderBy: [{ routeCode: "asc" }, { id: "asc" }],
            }),
            database.plannedRoute.count({ where }),
        ]);
        return pageResult(rows, count, query);
    },
    async lockRoutes(
        database: Database,
        schoolId: string,
        ids: (string | null)[],
    ) {
        const sorted = [
            ...new Set(ids.filter((id): id is string => id !== null)),
        ].sort();
        if (sorted.length) {
            await database.$queryRaw`SELECT id FROM planned_route WHERE school_id = ${schoolId}::uuid
                AND id IN (${Prisma.join(sorted.map((id) => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR UPDATE`;
        }
    },
    async occupancy(
        schoolId: string,
        routeIds: string[],
        serviceDate: Date,
        direction: string,
        database: Database,
        excludeDayId?: string,
    ) {
        const rows = await database.registrationDay.groupBy({
            by: ["assignedRouteId"],
            where: {
                schoolId,
                assignedRouteId: { in: routeIds },
                serviceDate,
                direction,
                ...(excludeDayId ? { id: { not: excludeDayId } } : {}),
            },
            _count: { _all: true },
        });
        return new Map(
            rows.map((row) => [row.assignedRouteId!, row._count._all]),
        );
    },
    findStudentConflict(
        schoolId: string,
        studentId: string,
        day: { id: string; serviceDate: Date; direction: string },
        database: Database,
    ) {
        return database.registrationDay.findFirst({
            where: {
                schoolId,
                id: { not: day.id },
                serviceDate: day.serviceDate,
                direction: day.direction,
                assignedRouteId: { not: null },
                registrationIdRef: { schoolId, studentId },
            },
            select: { id: true },
        });
    },
    async assignedDaysForStudents(
        schoolId: string,
        studentIds: string[],
        serviceDate: Date,
        direction: string,
        database: Database,
    ) {
        if (studentIds.length === 0) {
            return [];
        }
        return database.registrationDay.findMany({
            where: {
                schoolId,
                serviceDate,
                direction,
                assignedRouteId: { not: null },
                registrationIdRef: { schoolId, studentId: { in: studentIds } },
            },
            select: { registrationIdRef: { select: { studentId: true } } },
        });
    },
    update(
        database: Database,
        schoolId: string,
        id: string,
        expectedVersion: number,
        data: Pick<
            Prisma.RegistrationDayUncheckedUpdateInput,
            | "assignedRouteId"
            | "assignedPlannedStopId"
            | "assignmentUpdatedById"
            | "assignmentUpdatedAt"
            | "assignmentWarningAcceptanceReason"
        >,
    ) {
        return database.registrationDay.updateMany({
            where: { schoolId, id, assignmentVersion: expectedVersion },
            data: { ...data, assignmentVersion: { increment: 1 } },
        });
    },
    effectiveRows(
        schoolId: string,
        routeId: string,
        serviceDate: Date,
        direction: string,
        database: Database,
    ) {
        return database.registrationDay.findMany({
            where: {
                schoolId,
                assignedRouteId: routeId,
                serviceDate,
                direction,
            },
            include: demandInclude,
            orderBy: { id: "asc" },
        });
    },
};
