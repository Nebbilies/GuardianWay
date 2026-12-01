import { transaction } from "../../../config/database";
import {
    AuthorizationError,
    NotFoundError,
    ValidationError,
} from "../../../errors/http-errors";
import {
    requireParent,
    requireSchoolRoles,
    type Principal,
} from "../../../http/principal";
import { dateText, dateValue } from "../../../utils/school-time";
import { recordAudit, type RequestMetadata } from "../../system/audit";
import {
    listLinkedStudentsForParent,
    lockStudent,
    requireGuardianAccess,
} from "../../records/students";
import { listActiveServicePoints, requireActiveStops } from "../stops";
import {
    registrationCreateBody,
    type RegistrationQuery,
} from "./registration.contracts";
import {
    registrationRepository,
    type RegistrationRecord,
} from "./registration.repository";

function view(row: RegistrationRecord) {
    return {
        id: row.id,
        student: {
            id: row.studentIdRef.id,
            code: row.studentIdRef.studentCode,
            name: row.studentIdRef.fullName,
        },
        status: row.status as "PENDING" | "APPROVED" | "REJECTED",
        submittedAt: row.submittedAt.toISOString(),
        submittedBy: row.submittedByIdRef.displayName,
        reviewNote: row.reviewNote,
        review:
            row.reviewedAt && row.reviewedByIdRef
                ? {
                      reviewer: row.reviewedByIdRef.displayName,
                      reviewedAt: row.reviewedAt.toISOString(),
                  }
                : null,
        days: row.RegistrationDayByRegistrationId.map((day) => ({
            id: day.id,
            serviceDate: dateText(day.serviceDate),
            direction: day.direction as "PICKUP" | "DROPOFF",
            requestedStop: day.requestedStopIdRef
                ? {
                      id: day.requestedStopIdRef.id,
                      code: day.requestedStopIdRef.code,
                      name: day.requestedStopIdRef.name,
                  }
                : null,
            requestedAddress: day.requestedAddress,
            approvedStop: day.approvedStopIdRef
                ? {
                      id: day.approvedStopIdRef.id,
                      code: day.approvedStopIdRef.code,
                      name: day.approvedStopIdRef.name,
                  }
                : null,
        })),
    };
}

export const registrationService = {
    async listLinkedStudents(actor: Principal) {
        const { schoolId, accountId } = requireParent(actor);
        return {
            data: await listLinkedStudentsForParent(schoolId, accountId),
        };
    },

    async listServicePoints(actor: Principal) {
        const { schoolId } = requireParent(actor);
        return {
            data: await listActiveServicePoints(schoolId),
        };
    },

    async list(actor: Principal, query: RegistrationQuery) {
        const principal = requireSchoolRoles(actor, ["SCHOOL_ADMIN", "PARENT"]);
        if (principal.role === "PARENT") {
            const linked = await listLinkedStudentsForParent(
                principal.schoolId,
                principal.accountId,
            );
            const allowedIds = linked.map((student) => student.id);
            if (query.studentId && !allowedIds.includes(query.studentId)) {
                throw new AuthorizationError(
                    "You do not have access to this student",
                );
            }
            const page = await registrationRepository.list(
                principal.schoolId,
                query,
                allowedIds,
            );
            return { ...page, data: page.data.map(view) };
        }
        const page = await registrationRepository.list(
            principal.schoolId,
            query,
        );
        return { ...page, data: page.data.map(view) };
    },

    async get(actor: Principal, id: string) {
        const principal = requireSchoolRoles(actor, ["SCHOOL_ADMIN", "PARENT"]);
        const row = await registrationRepository.find(principal.schoolId, id);
        if (!row) {
            throw new NotFoundError("Service registration not found");
        }
        if (principal.role === "PARENT") {
            await requireGuardianAccess(
                principal.schoolId,
                row.studentId,
                principal.accountId,
            );
        }
        return view(row);
    },

    async create(actor: Principal, input: unknown, metadata: RequestMetadata) {
        const { schoolId, accountId } = requireParent(actor);
        const data = registrationCreateBody.parse(input);
        const seenKeys = new Set<string>();
        for (const day of data.days) {
            const key = `${day.serviceDate}:${day.direction}`;
            if (seenKeys.has(key)) {
                throw new ValidationError(
                    "Duplicate service date and direction in registration",
                );
            }
            seenKeys.add(key);
        }
        return transaction(async (database) => {
            try {
                await lockStudent(database, schoolId, data.studentId);
            } catch (error) {
                if (error instanceof NotFoundError) {
                    throw new AuthorizationError(
                        "You do not have access to this student",
                    );
                }
                throw error;
            }
            await requireGuardianAccess(
                schoolId,
                data.studentId,
                accountId,
                { requireRequestPermission: true },
                database,
            );
            const requestedStopIds = data.days
                .map((day) => day.requestedStopId)
                .filter((id): id is string => Boolean(id));
            if (requestedStopIds.length > 0) {
                const stops = await requireActiveStops(
                    database,
                    schoolId,
                    requestedStopIds,
                    true,
                );
                for (const day of data.days) {
                    if (!day.requestedStopId) {
                        continue;
                    }
                    const stop = stops.get(day.requestedStopId)!;
                    if (stop.kind !== "SERVICE_POINT") {
                        throw new ValidationError(
                            "Requested stop must be a service point",
                        );
                    }
                    if (
                        day.direction === "PICKUP"
                            ? !stop.allowsPickup
                            : !stop.allowsDropoff
                    ) {
                        throw new ValidationError(
                            "Stop does not support this direction",
                        );
                    }
                }
            }
            const row = await registrationRepository.create(
                database,
                {
                    schoolId,
                    studentId: data.studentId,
                    submittedById: accountId,
                    submittedAt: new Date(),
                    status: "PENDING",
                },
                data.days.map((day) => ({
                    serviceDate: dateValue(day.serviceDate),
                    direction: day.direction,
                    requestedStopId: day.requestedStopId ?? null,
                    requestedAddress: day.requestedAddress ?? null,
                    approvedStopId: null,
                })),
            );
            const result = view(row);
            await recordAudit(
                database,
                actor,
                {
                    action: "service_registration.submitted",
                    subjectKind: "SERVICE_REGISTRATION",
                    subjectReference: row.id,
                    after: {
                        id: row.id,
                        studentId: row.studentId,
                        status: row.status,
                        dayCount: row.RegistrationDayByRegistrationId.length,
                    },
                },
                metadata,
            );
            return result;
        });
    },
};
