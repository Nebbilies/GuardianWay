import type { Prisma } from "@prisma/client";
import prisma from "../../../config/prisma";
import type { Database } from "../../../config/database";
import { listOptions, pageResult } from "../../../http/contracts/pagination";
import type { RegistrationQuery } from "./registration.contracts";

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
};
