import { Prisma } from "@prisma/client";
import type { Database } from "../../../config/database";
import type { SchoolPrincipal } from "../../../http/principal";
import type { StopChangeListQuery } from "./stop-change.contracts";

export class StopChangePendingCollision extends Error {}
export class StopChangeRequestIdCollision extends Error {}

export function isStopChangePendingCollision(error: unknown) {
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
                target.includes("registration_day_id")) ||
                (target.includes("schoolId") &&
                    target.includes("registrationDayId")))
        );
    }
    return target === "ux_stop_change_request_pending";
}

const stopRefSelect = {
    id: true,
    code: true,
    name: true,
    address: true,
} as const;

const requestDetailInclude = {
    registrationDayIdRef: {
        include: {
            registrationIdRef: {
                include: {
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
        },
    },
    fromStopIdRef: { select: stopRefSelect },
    requestedStopIdRef: { select: stopRefSelect },
    submittedByIdRef: { select: { id: true, displayName: true } },
    reviewedByIdRef: { select: { id: true, displayName: true } },
    tripIdRef: {
        include: {
            scheduleIdRef: {
                include: {
                    routeIdRef: {
                        select: {
                            id: true,
                            routeCode: true,
                            label: true,
                            capacitySnapshot: true,
                        },
                    },
                },
            },
            TripStopByTripId: {
                where: { effectiveTo: null },
                include: { stopIdRef: { select: stopRefSelect } },
                orderBy: [{ sequenceNo: "asc" }, { id: "asc" }],
            },
        },
    },
} satisfies Prisma.StopChangeRequestInclude;

export type StopChangeDetailRow = NonNullable<
    Awaited<ReturnType<typeof stopChangeRepository.detail>>
>;

export const stopChangeRepository = {
    candidates(
        db: Database,
        schoolId: string,
        studentId: string,
        serviceDate: Date,
        direction: string,
    ) {
        return db.tripPassenger.findMany({
            where: {
                schoolId,
                studentId,
                effectiveTo: null,
                tripIdRef: {
                    serviceDate,
                    direction,
                    status: { not: "CANCELLED" },
                },
                registrationDayIdRef: {
                    serviceDate,
                    direction,
                    registrationIdRef: { studentId, status: "APPROVED" },
                },
            },
            include: {
                tripIdRef: {
                    select: {
                        id: true,
                        status: true,
                        startedAt: true,
                        plannedStartAt: true,
                        passengerManifestPreparedAt: true,
                        dataVersion: true,
                        initialDriverId: true,
                    },
                },
                tripStopIdRef: {
                    include: { stopIdRef: { select: stopRefSelect } },
                },
                registrationDayIdRef: true,
            },
        });
    },
    pendingForDay(db: Database, schoolId: string, registrationDayId: string) {
        return db.stopChangeRequest.findFirst({
            where: { schoolId, registrationDayId, status: "PENDING" },
        });
    },
    pendingForStudentDateDirection(
        db: Database,
        schoolId: string,
        studentId: string,
        serviceDate: Date,
        direction: string,
    ) {
        return db.stopChangeRequest.findFirst({
            where: {
                schoolId,
                status: "PENDING",
                registrationDayIdRef: {
                    serviceDate,
                    direction,
                    registrationIdRef: { studentId },
                },
            },
            orderBy: [{ submittedAt: "asc" }, { id: "asc" }],
        });
    },
    async create(
        db: Database,
        data: Prisma.StopChangeRequestUncheckedCreateInput,
    ) {
        try {
            return await db.stopChangeRequest.create({ data });
        } catch (error) {
            if (isStopChangePendingCollision(error)) {
                throw new StopChangePendingCollision();
            }
            if (
                data.id &&
                error instanceof Prisma.PrismaClientKnownRequestError &&
                error.code === "P2002"
            ) {
                throw new StopChangeRequestIdCollision();
            }
            throw error;
        }
    },
    findRaw(db: Database, schoolId: string, id: string) {
        return db.stopChangeRequest.findFirst({
            where: { schoolId, id },
            include: {
                registrationDayIdRef: {
                    include: {
                        registrationIdRef: {
                            select: { studentId: true },
                        },
                    },
                },
            },
        });
    },
    detail(db: Database, schoolId: string, id: string) {
        return db.stopChangeRequest.findFirst({
            where: { schoolId, id },
            include: requestDetailInclude,
        });
    },
    async list(
        db: Database,
        actor: SchoolPrincipal,
        query: StopChangeListQuery,
        at: Date,
    ) {
        const where: Prisma.StopChangeRequestWhereInput = {
            schoolId: actor.schoolId,
            status: query.status,
            tripId: query.tripId,
            registrationDayIdRef: {
                serviceDate: query.serviceDate
                    ? new Date(query.serviceDate + "T00:00:00Z")
                    : undefined,
                direction: query.direction,
                registrationIdRef: {
                    studentId: query.studentId,
                    ...(actor.role === "PARENT"
                        ? {
                              studentIdRef: {
                                  deletedAt: null,
                                  GuardianLinkByStudentId: {
                                      some: {
                                          guardianAccountId: actor.accountId,
                                          effectiveFrom: { lte: at },
                                          AND: [
                                              {
                                                  OR: [
                                                      { effectiveTo: null },
                                                      {
                                                          effectiveTo: {
                                                              gt: at,
                                                          },
                                                      },
                                                  ],
                                              },
                                              {
                                                  OR: [
                                                      { canRequest: true },
                                                      { canTrack: true },
                                                  ],
                                              },
                                          ],
                                      },
                                  },
                              },
                          }
                        : {}),
                },
            },
        };
        const [rows, total] = await Promise.all([
            db.stopChangeRequest.findMany({
                where,
                include: requestDetailInclude,
                orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
                skip: (query.page - 1) * query.limit,
                take: query.limit,
            }),
            db.stopChangeRequest.count({ where }),
        ]);
        return { rows, total };
    },
    currentPassenger(
        db: Database,
        schoolId: string,
        tripId: string,
        studentId: string,
    ) {
        return db.tripPassenger.findFirst({
            where: { schoolId, tripId, studentId, effectiveTo: null },
            include: {
                tripStopIdRef: {
                    include: { stopIdRef: { select: stopRefSelect } },
                },
            },
        });
    },
    currentPassengersByTrip(db: Database, schoolId: string, tripId: string) {
        return db.tripPassenger.findMany({
            where: { schoolId, tripId, effectiveTo: null },
        });
    },
    passengerHistory(db: Database, schoolId: string, tripId: string) {
        return db.tripPassenger.findMany({
            where: { schoolId, tripId },
            orderBy: [{ versionNo: "desc" }, { id: "asc" }],
        });
    },
    closePassenger(
        db: Database,
        schoolId: string,
        tripId: string,
        id: string,
        at: Date,
    ) {
        return db.tripPassenger.updateMany({
            where: { schoolId, tripId, id, effectiveTo: null },
            data: { effectiveTo: at },
        });
    },
    createPassenger(
        db: Database,
        data: Prisma.TripPassengerUncheckedCreateInput,
    ) {
        return db.tripPassenger.create({ data });
    },
    updateDecision(
        db: Database,
        schoolId: string,
        id: string,
        data: Prisma.StopChangeRequestUncheckedUpdateManyInput,
    ) {
        return db.stopChangeRequest.updateMany({
            where: { schoolId, id, status: "PENDING" },
            data,
        });
    },
    candidateTripsServingStop(
        db: Database,
        schoolId: string,
        serviceDate: Date,
        direction: string,
        stopId: string,
        excludeTripId: string | null,
    ) {
        return db.trip.findMany({
            where: {
                schoolId,
                serviceDate,
                direction,
                status: "PLANNED",
                startedAt: null,
                passengerManifestPreparedAt: { not: null },
                ...(excludeTripId ? { id: { not: excludeTripId } } : {}),
                TripStopByTripId: {
                    some: { stopId, effectiveTo: null },
                },
            },
            include: {
                scheduleIdRef: {
                    include: {
                        routeIdRef: {
                            select: {
                                routeCode: true,
                                label: true,
                                capacitySnapshot: true,
                            },
                        },
                    },
                },
                initialVehicleIdRef: {
                    select: { id: true, studentCapacity: true },
                },
                TripStopByTripId: {
                    where: { stopId, effectiveTo: null },
                    orderBy: [{ sequenceNo: "asc" }, { id: "asc" }],
                },
                _count: {
                    select: {
                        TripPassengerByTripId: {
                            where: { effectiveTo: null },
                        },
                    },
                },
            },
            orderBy: [{ plannedStartAt: "asc" }, { id: "asc" }],
        });
    },
    async driverAccounts(db: Database, schoolId: string, driverIds: string[]) {
        if (!driverIds.length) {
            return [];
        }
        const drivers = await db.driverProfile.findMany({
            where: {
                schoolId,
                id: { in: [...new Set(driverIds)] },
                deletedAt: null,
            },
            select: { accountId: true },
        });
        const accountIds = drivers.flatMap((d) =>
            d.accountId ? [d.accountId] : [],
        );
        if (!accountIds.length) {
            return [];
        }
        return db.userAccount.findMany({
            where: {
                schoolId,
                role: "DRIVER",
                status: "ACTIVE",
                deletedAt: null,
                id: { in: accountIds },
            },
            select: { id: true },
        });
    },
    async notificationRecipients(
        db: Database,
        schoolId: string,
        studentId: string,
        driverIds: string[],
        at: Date,
    ) {
        const [links, drivers] = await Promise.all([
            db.guardianLink.findMany({
                where: {
                    schoolId,
                    studentId,
                    effectiveFrom: { lte: at },
                    AND: [
                        {
                            OR: [
                                { effectiveTo: null },
                                { effectiveTo: { gt: at } },
                            ],
                        },
                        { OR: [{ canRequest: true }, { canTrack: true }] },
                    ],
                },
                select: { guardianAccountId: true },
            }),
            driverIds.length
                ? db.driverProfile.findMany({
                      where: {
                          schoolId,
                          id: { in: [...new Set(driverIds)] },
                          deletedAt: null,
                      },
                      select: { accountId: true },
                  })
                : Promise.resolve([]),
        ]);
        return db.userAccount.findMany({
            where: {
                schoolId,
                status: "ACTIVE",
                deletedAt: null,
                OR: [
                    { role: "SCHOOL_ADMIN" },
                    {
                        role: "DRIVER",
                        id: {
                            in: drivers.flatMap((d) =>
                                d.accountId ? [d.accountId] : [],
                            ),
                        },
                    },
                    {
                        role: "PARENT",
                        id: { in: links.map((l) => l.guardianAccountId) },
                    },
                ],
            },
            select: { id: true },
        });
    },
};
