import { Prisma } from "@prisma/client";
import type { Database } from "../../../config/database";

type Scope = { schoolId: string; serviceDate: Date; direction: string };
const assignmentInclude = {
    routeIdRef: { select: { id: true, routeCode: true, label: true } },
    plannedStopIdRef: true,
    planVersionIdRef: { select: { versionNo: true } },
} satisfies Prisma.PlannedPassengerInclude;
export type AssignmentRecord = Prisma.PlannedPassengerGetPayload<{
    include: typeof assignmentInclude;
}>;
export class ConcurrentAssignmentWrite extends Error {}

export const assignmentRepository = {
    effective(db: Database, scope: Scope, routeId: string) {
        return db.plannedPassenger.findMany({
            where: { ...scope, routeId, endedAt: null },
            include: {
                studentIdRef: true,
                plannedStopIdRef: true,
                sourceDemandIdRef: {
                    include: {
                        registrationDayIdRef: {
                            include: { registrationIdRef: true },
                        },
                    },
                },
            },
            orderBy: { id: "asc" },
        });
    },
    async lockStudents(db: Database, schoolId: string, ids: string[]) {
        if (!ids.length) {
            return;
        }
        await db.$queryRaw(Prisma.sql`
            SELECT id FROM student WHERE school_id = ${schoolId}::uuid
            AND id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
            ORDER BY id FOR SHARE
        `);
    },
    current(db: Database, scope: Scope, studentIds: string[]) {
        return db.plannedPassenger.findMany({
            where: { ...scope, endedAt: null, studentId: { in: studentIds } },
            include: assignmentInclude,
        });
    },
    loads(db: Database, scope: Scope, routeIds: string[]) {
        return db.plannedPassenger.groupBy({
            by: ["routeId"],
            where: { ...scope, endedAt: null, routeId: { in: routeIds } },
            _count: { _all: true },
        });
    },
    trips(
        db: Database,
        scope: Scope,
        routeIds: string[],
        registrationDayIds: string[],
    ) {
        const linkedPassengers = {
            schoolId: scope.schoolId,
            registrationDayId: { in: registrationDayIds },
        };
        return db.trip.findMany({
            where: {
                ...scope,
                OR: [
                    {
                        scheduleIdRef: {
                            schoolId: scope.schoolId,
                            routeId: { in: routeIds },
                        },
                    },
                    { TripPassengerByTripId: { some: linkedPassengers } },
                ],
            },
            select: {
                id: true,
                status: true,
                startedAt: true,
                scheduleIdRef: { select: { routeId: true } },
                TripPassengerByTripId: {
                    where: linkedPassengers,
                    select: { registrationDayId: true },
                    distinct: ["registrationDayId"],
                },
            },
            orderBy: [{ plannedStartAt: "asc" }, { id: "asc" }],
        });
    },
    stop(db: Database, schoolId: string, id: string) {
        return db.plannedStop.findFirst({
            where: { schoolId, id },
            select: { id: true },
        });
    },
    async create(
        db: Database,
        data: Prisma.PlannedPassengerUncheckedCreateInput,
        source: Prisma.PlanDemandUncheckedCreateInput,
    ) {
        try {
            const demand = await db.planDemand.upsert({
                where: {
                    planVersionId_registrationDayId: {
                        planVersionId: source.planVersionId,
                        registrationDayId: source.registrationDayId,
                    },
                },
                create: source,
                update: {},
            });
            if (
                demand.schoolId !== source.schoolId ||
                demand.studentId !== source.studentId ||
                demand.stopId !== source.stopId
            ) {
                return null;
            }
            return await db.plannedPassenger.create({
                data: { ...data, sourceDemandId: demand.id },
                include: assignmentInclude,
            });
        } catch (error) {
            if (
                error instanceof Prisma.PrismaClientKnownRequestError &&
                error.code === "P2002"
            ) {
                throw new ConcurrentAssignmentWrite();
            }
            throw error;
        }
    },
    end(db: Database, schoolId: string, id: string) {
        return db.plannedPassenger.update({
            where: { id, schoolId },
            data: { endedAt: new Date() },
        });
    },
};
