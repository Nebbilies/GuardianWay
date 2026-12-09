import type { Prisma } from "@prisma/client";
import prisma from "../../../config/prisma";
import type { Database } from "../../../config/database";
import { listOptions, pageResult } from "../../../http/contracts/pagination";
import type { RegistrationQuery } from "./registration.contracts";

const demandInclude = {
    registrationIdRef: {
        select: {
            status: true,
            studentId: true,
            studentIdRef: {
                select: { id: true, studentCode: true, fullName: true },
            },
        },
    },
    approvedStopIdRef: { select: { id: true, code: true, name: true } },
} satisfies Prisma.RegistrationDayInclude;
export type DemandRow = Prisma.RegistrationDayGetPayload<{
    include: typeof demandInclude;
}>;
type DemandScope = { serviceDate: Date; direction: "PICKUP" | "DROPOFF" };

function approvedDemandWhere(schoolId: string, filter: DemandScope) {
    return {
        schoolId,
        ...filter,
        approvedStopId: { not: null },
        registrationIdRef: { schoolId, status: "APPROVED" },
    } satisfies Prisma.RegistrationDayWhereInput;
}

const registrationInclude = {
    studentIdRef: {
        select: { id: true, studentCode: true, fullName: true },
    },
    submittedByIdRef: {
        select: { displayName: true },
    },
    reviewedByIdRef: {
        select: { displayName: true },
    },
    RegistrationDayByRegistrationId: {
        orderBy: [
            { serviceDate: "asc" as const },
            { direction: "asc" as const },
        ],
        include: {
            requestedStopIdRef: {
                select: { id: true, code: true, name: true },
            },
            approvedStopIdRef: {
                select: { id: true, code: true, name: true },
            },
        },
    },
} satisfies Prisma.ServiceRegistrationInclude;

export type RegistrationRecord = Prisma.ServiceRegistrationGetPayload<{
    include: typeof registrationInclude;
}>;

export const registrationRepository = {
    async lock(database: Database, schoolId: string, id: string) {
        await database.$queryRaw`SELECT id FROM service_registration WHERE school_id = ${schoolId}::uuid AND id = ${id}::uuid FOR UPDATE`;
    },

    async list(
        schoolId: string,
        query: RegistrationQuery,
        allowedStudentIds?: string[],
        database: Database = prisma,
    ) {
        if (allowedStudentIds && allowedStudentIds.length === 0) {
            return pageResult<RegistrationRecord>([], 0, query);
        }
        const where: Prisma.ServiceRegistrationWhereInput = {
            schoolId,
            status: query.status,
            ...(allowedStudentIds
                ? {
                      studentId: query.studentId
                          ? query.studentId
                          : { in: allowedStudentIds },
                  }
                : query.studentId
                  ? { studentId: query.studentId }
                  : {}),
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
        };
        const [rows, count] = await Promise.all([
            database.serviceRegistration.findMany({
                where,
                include: registrationInclude,
                ...listOptions(
                    query,
                    ["submittedAt", "createdAt", "status"],
                    "-submittedAt",
                ),
            }),
            database.serviceRegistration.count({ where }),
        ]);
        return pageResult(rows, count, query);
    },

    find(schoolId: string, id: string, database: Database = prisma) {
        return database.serviceRegistration.findFirst({
            where: { schoolId, id },
            include: registrationInclude,
        });
    },

    async create(
        database: Database,
        data: Prisma.ServiceRegistrationUncheckedCreateInput,
        days: Omit<
            Prisma.RegistrationDayUncheckedCreateInput,
            "schoolId" | "registrationId"
        >[],
    ) {
        const created = await database.serviceRegistration.create({ data });
        await database.registrationDay.createMany({
            data: days.map((day) => ({
                ...day,
                schoolId: data.schoolId,
                registrationId: created.id,
            })),
        });
        return database.serviceRegistration.findFirstOrThrow({
            where: { schoolId: data.schoolId, id: created.id },
            include: registrationInclude,
        });
    },

    findApprovedDayConflicts(
        database: Database,
        schoolId: string,
        studentId: string,
        excludeRegistrationId: string,
        days: { serviceDate: Date; direction: string }[],
    ) {
        if (days.length === 0) {
            return Promise.resolve([]);
        }
        return database.registrationDay.findMany({
            where: {
                schoolId,
                registrationId: { not: excludeRegistrationId },
                registrationIdRef: {
                    schoolId,
                    studentId,
                    status: "APPROVED",
                },
                OR: days.map((day) => ({
                    serviceDate: day.serviceDate,
                    direction: day.direction,
                })),
            },
            select: {
                id: true,
                registrationId: true,
                serviceDate: true,
                direction: true,
            },
        });
    },

    async approve(
        database: Database,
        schoolId: string,
        id: string,
        review: {
            reviewedById: string;
            reviewedAt: Date;
            reviewNote: string | null;
        },
        dayAssignments: {
            id: string;
            approvedStopId: string;
            approvalStopSnapshot: Prisma.InputJsonValue;
        }[],
    ) {
        for (const item of dayAssignments) {
            await database.registrationDay.updateMany({
                where: { schoolId, registrationId: id, id: item.id },
                data: {
                    approvedStopId: item.approvedStopId,
                    approvalStopSnapshot: item.approvalStopSnapshot,
                },
            });
        }
        await database.serviceRegistration.updateMany({
            where: { schoolId, id },
            data: {
                status: "APPROVED",
                reviewedById: review.reviewedById,
                reviewedAt: review.reviewedAt,
                reviewNote: review.reviewNote,
            },
        });
        return database.serviceRegistration.findFirstOrThrow({
            where: { schoolId, id },
            include: registrationInclude,
        });
    },

    async reject(
        database: Database,
        schoolId: string,
        id: string,
        review: {
            reviewedById: string;
            reviewedAt: Date;
            reviewNote: string;
        },
    ) {
        await database.serviceRegistration.updateMany({
            where: { schoolId, id },
            data: {
                status: "REJECTED",
                reviewedById: review.reviewedById,
                reviewedAt: review.reviewedAt,
                reviewNote: review.reviewNote,
            },
        });
        return database.serviceRegistration.findFirstOrThrow({
            where: { schoolId, id },
            include: registrationInclude,
        });
    },

    listApprovedDemands(
        schoolId: string,
        filter: DemandScope,
        database: Database = prisma,
        page?: { page: number; limit: number },
    ) {
        return database.registrationDay.findMany({
            where: approvedDemandWhere(schoolId, filter),
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            skip: page && (page.page - 1) * page.limit,
            take: page?.limit,
            include: demandInclude,
        });
    },
    countApprovedDemands(
        schoolId: string,
        filter: DemandScope,
        database: Database,
    ) {
        return database.registrationDay.count({
            where: approvedDemandWhere(schoolId, filter),
        });
    },
    findDemand(schoolId: string, id: string, database: Database) {
        return database.registrationDay.findFirst({
            where: { schoolId, id, registrationIdRef: { schoolId } },
            include: demandInclude,
        });
    },
};
