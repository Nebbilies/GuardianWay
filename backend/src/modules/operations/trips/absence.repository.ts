import type { Prisma } from "@prisma/client";
import type { Database } from "../../../config/database";
import type { AbsenceQueueQuery } from "./absence.contracts";

const relatedTrip = {
    select: {
        id: true,
        status: true,
        plannedStartAt: true,
        schoolIdRef: { select: { timezone: true } },
    },
} as const;

const detailInclude = {
    registrationDayIdRef: {
        include: {
            registrationIdRef: {
                include: {
                    studentIdRef: {
                        select: {
                            id: true,
                            studentCode: true,
                            fullName: true,
                        },
                    },
                },
            },
        },
    },
    tripIdRef: {
        select: {
            id: true,
            status: true,
            direction: true,
            serviceDate: true,
            plannedStartAt: true,
            startedAt: true,
            schoolDepartedAt: true,
            completedAt: true,
            cancelledAt: true,
            dataVersion: true,
            initialDriverId: true,
            schoolIdRef: { select: { timezone: true } },
        },
    },
    processedByIdRef: {
        select: {
            id: true,
            displayName: true,
        },
    },
} satisfies Prisma.AbsenceRequestInclude;

const trackedStatuses = [
    "APPLIED",
    "PENDING_COORDINATOR",
    "NEEDS_CLARIFICATION",
    "REJECTED",
];

const openCoordinatorStatuses = ["PENDING_COORDINATOR", "NEEDS_CLARIFICATION"];

export const absenceRepository = {
    candidates(
        db: Database,
        schoolId: string,
        studentId: string,
        date: Date,
        direction: string,
        tripId?: string,
    ) {
        return db.tripPassenger.findMany({
            where: {
                schoolId,
                studentId,
                tripId,
                effectiveTo: null,
                tripIdRef: {
                    serviceDate: date,
                    direction,
                    status: { not: "CANCELLED" },
                },
                // A prepared roster can outlive its allocation until dispatch regenerates it.
                // Approved cross-trip stop-change overlays intentionally have plannedPassengerId = null.
                OR: [
                    { tripIdRef: { status: { not: "PLANNED" } } },
                    { plannedPassengerIdRef: { is: { endedAt: null } } },
                    {
                        plannedPassengerId: null,
                        stopChangeRequestIdRef: {
                            is: {
                                status: "APPROVED",
                                appliedAt: { not: null },
                            },
                        },
                    },
                ],
            },
        });
    },
    history(db: Database, schoolId: string, tripId: string) {
        return db.tripPassenger.findMany({ where: { schoolId, tripId } });
    },
    request(db: Database, schoolId: string, id: string) {
        return db.absenceRequest.findFirst({ where: { schoolId, id } });
    },
    submittedRequest(
        db: Database,
        schoolId: string,
        studentId: string,
        date: Date,
        direction: string,
        tripId?: string,
    ) {
        return db.absenceRequest.findFirst({
            where: {
                schoolId,
                tripId,
                status: { in: trackedStatuses },
                registrationDayIdRef: {
                    serviceDate: date,
                    direction,
                    registrationIdRef: { studentId },
                },
            },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        });
    },
    createRequest(
        db: Database,
        data: {
            schoolId: string;
            registrationDayId: string;
            tripId: string;
            submittedById: string;
            submittedAt: Date;
            appliedAt: Date | null;
            reason?: string;
            status: string;
        },
    ) {
        return db.absenceRequest.create({ data });
    },
    activeRequest(
        db: Database,
        schoolId: string,
        tripId: string,
        registrationDayId: string,
    ) {
        return db.absenceRequest.findFirst({
            where: {
                schoolId,
                tripId,
                registrationDayId,
                status: { in: trackedStatuses },
            },
            orderBy: { submittedAt: "asc" },
        });
    },
    detail(db: Database, schoolId: string, id: string) {
        return db.absenceRequest.findFirst({
            where: { schoolId, id },
            include: detailInclude,
        });
    },
    async forParent(
        db: Database,
        schoolId: string,
        accountId: string,
        studentIds: string[],
        page: number,
        limit: number,
    ) {
        const where: Prisma.AbsenceRequestWhereInput = {
            schoolId,
            submittedById: accountId,
            status: { in: trackedStatuses },
            registrationDayIdRef: {
                registrationIdRef: { studentId: { in: studentIds } },
            },
        };
        const [rows, total] = await Promise.all([
            db.absenceRequest.findMany({
                where,
                select: {
                    id: true,
                    tripId: true,
                    status: true,
                    submittedAt: true,
                    appliedAt: true,
                    processedAt: true,
                    resolutionNote: true,
                    tripIdRef: relatedTrip,
                    registrationDayIdRef: {
                        select: {
                            serviceDate: true,
                            direction: true,
                            registrationIdRef: { select: { studentId: true } },
                        },
                    },
                },
                orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
                skip: (page - 1) * limit,
                take: limit,
            }),
            db.absenceRequest.count({ where }),
        ]);
        return { rows, total };
    },
    async queue(db: Database, schoolId: string, query: AbsenceQueueQuery) {
        const where: Prisma.AbsenceRequestWhereInput = {
            schoolId,
            status: query.status ?? { in: openCoordinatorStatuses },
            ...(query.tripId ? { tripId: query.tripId } : {}),
            ...(query.serviceDate || query.direction
                ? {
                      registrationDayIdRef: {
                          ...(query.serviceDate
                              ? {
                                    serviceDate: new Date(
                                        query.serviceDate + "T00:00:00Z",
                                    ),
                                }
                              : {}),
                          ...(query.direction
                              ? { direction: query.direction }
                              : {}),
                      },
                  }
                : {}),
        };
        const [rows, total] = await Promise.all([
            db.absenceRequest.findMany({
                where,
                include: detailInclude,
                orderBy: [{ submittedAt: "asc" }, { id: "asc" }],
                skip: (query.page - 1) * query.limit,
                take: query.limit,
            }),
            db.absenceRequest.count({ where }),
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
                    select: { stopSnapshot: true, logicalStopKey: true },
                },
            },
        });
    },
    async otherTripAttendanceIds(
        db: Database,
        schoolId: string,
        studentId: string,
        serviceDate: Date,
        direction: string,
        excludeTripId: string,
    ) {
        const rows = await db.attendanceEvent.findMany({
            where: {
                schoolId,
                tripId: { not: excludeTripId },
                tripIdRef: { serviceDate, direction },
                OR: [
                    { studentId },
                    {
                        AttendanceRevisionByAttendanceEventId: {
                            some: { schoolId, effectiveStudentId: studentId },
                        },
                    },
                ],
            },
            select: { tripId: true },
            distinct: ["tripId"],
            orderBy: { tripId: "asc" },
        });
        return rows.map((row) => row.tripId);
    },
    resolutionCount(
        db: Database,
        schoolId: string,
        tripId: string,
        studentId: string,
    ) {
        return db.studentTripResolution.count({
            where: { schoolId, tripId, studentId },
        });
    },
    updateDecision(
        db: Database,
        schoolId: string,
        id: string,
        data: {
            status: "APPLIED" | "NEEDS_CLARIFICATION" | "REJECTED";
            processedById: string;
            processedAt: Date;
            appliedAt: Date | null;
            resolutionNote: string;
        },
        expectedProcessedAt?: Date | null,
    ) {
        return db.absenceRequest.updateMany({
            where: {
                schoolId,
                id,
                status: { in: openCoordinatorStatuses },
                ...(expectedProcessedAt !== undefined
                    ? { processedAt: expectedProcessedAt }
                    : {}),
            },
            data,
        });
    },
    async notificationRecipients(
        db: Database,
        schoolId: string,
        tripId: string | null,
        studentId: string,
        initialDriverId: string | null,
        started: boolean,
        at: Date,
        includeDriver = true,
    ) {
        const assignments =
            includeDriver && started && tripId
                ? await db.tripAssignment.findMany({
                      where: {
                          schoolId,
                          tripId,
                          effectiveFrom: { lte: at },
                          OR: [
                              { effectiveTo: null },
                              { effectiveTo: { gt: at } },
                          ],
                      },
                  })
                : [];
        const driverIds = !includeDriver
            ? []
            : started
              ? assignments.map((a) => a.driverId)
              : initialDriverId
                ? [initialDriverId]
                : [];
        const drivers = await db.driverProfile.findMany({
            where: { schoolId, id: { in: driverIds }, deletedAt: null },
        });
        const links = await db.guardianLink.findMany({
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
        });
        return db.userAccount.findMany({
            where: {
                schoolId,
                deletedAt: null,
                status: "ACTIVE",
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
    close(db: Database, id: string, at: Date) {
        return db.tripPassenger.update({
            where: { id },
            data: { effectiveTo: at },
        });
    },
    createPassenger(
        db: Database,
        data: import("@prisma/client").Prisma.TripPassengerUncheckedCreateInput,
    ) {
        return db.tripPassenger.create({ data });
    },
    bump(db: Database, id: string) {
        return db.trip.update({
            where: { id },
            data: { dataVersion: { increment: 1 } },
        });
    },
};
