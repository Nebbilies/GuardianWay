import type { Database } from "../../../config/database";
import type { Prisma } from "@prisma/client";

const relatedTrip = {
    select: {
        id: true,
        status: true,
        plannedStartAt: true,
        schoolIdRef: { select: { timezone: true } },
    },
} as const;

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
                OR: [
                    { tripIdRef: { status: { not: "PLANNED" } } },
                    { plannedPassengerIdRef: { is: { endedAt: null } } },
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
                status: { in: ["APPLIED", "PENDING_COORDINATOR"] },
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
                status: { in: ["APPLIED", "PENDING_COORDINATOR"] },
            },
            orderBy: { submittedAt: "asc" },
        });
    },
    detail(db: Database, schoolId: string, id: string) {
        return db.absenceRequest.findFirst({
            where: { schoolId, id },
            include: {
                registrationDayIdRef: { include: { registrationIdRef: true } },
                tripIdRef: relatedTrip,
            },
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
            status: { in: ["APPLIED", "PENDING_COORDINATOR"] },
            registrationDayIdRef: {
                registrationIdRef: { studentId: { in: studentIds } },
            },
        };
        const rows = await db.absenceRequest.findMany({
            where,
            select: {
                id: true,
                tripId: true,
                status: true,
                submittedAt: true,
                appliedAt: true,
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
        });
        const total = await db.absenceRequest.count({ where });
        return { rows, total };
    },
    async queue(db: Database, schoolId: string, page: number, limit: number) {
        const where = { schoolId, status: "PENDING_COORDINATOR" };
        const [rows, total] = await Promise.all([
            db.absenceRequest.findMany({
                where,
                include: {
                    registrationDayIdRef: {
                        include: { registrationIdRef: true },
                    },
                },
                orderBy: [{ submittedAt: "asc" }, { id: "asc" }],
                skip: (page - 1) * limit,
                take: limit,
            }),
            db.absenceRequest.count({ where }),
        ]);
        return { rows, total };
    },
    async notificationRecipients(
        db: Database,
        schoolId: string,
        tripId: string,
        studentId: string,
        initialDriverId: string | null,
        started: boolean,
        at: Date,
    ) {
        const assignments = started
            ? await db.tripAssignment.findMany({
                  where: {
                      schoolId,
                      tripId,
                      effectiveFrom: { lte: at },
                      OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }],
                  },
              })
            : [];
        const driverIds = started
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
