import { transaction, type Database } from "../../../config/database";
import {
    AuthorizationError,
    ConflictError,
    NotFoundError,
    ValidationError,
} from "../../../errors/http-errors";
import {
    requireParent,
    requireSchoolAdmin,
    requireSchoolRoles,
    type Principal,
} from "../../../http/principal";
import { dateText, dateValue } from "../../../utils/school-time";
import { pageResult } from "../../../http/contracts/pagination";
import { recordAudit, type RequestMetadata } from "../../system/audit";
import {
    listLinkedStudentsForParent,
    lockStudent,
    requireGuardianAccess,
} from "../../records/students";
import { listActiveServicePoints, requireActiveStops } from "../stops";
import {
    registrationApproveBody,
    registrationCreateBody,
    registrationRejectBody,
    type RegistrationQuery,
} from "./registration.contracts";
import {
    registrationRepository,
    type DemandRow,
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

    async approve(
        actor: Principal,
        id: string,
        input: unknown,
        metadata: RequestMetadata,
    ) {
        const { schoolId, accountId } = requireSchoolAdmin(actor);
        const data = registrationApproveBody.parse(input);
        const assignmentMap = new Map<string, string>();
        for (const item of data.assignments) {
            if (assignmentMap.has(item.registrationDayId)) {
                throw new ValidationError(
                    "Duplicate registration day assignment",
                );
            }
            assignmentMap.set(item.registrationDayId, item.approvedStopId);
        }
        return transaction(async (database) => {
            await registrationRepository.lock(database, schoolId, id);
            const before = await registrationRepository.find(
                schoolId,
                id,
                database,
            );
            if (!before) {
                throw new NotFoundError("Service registration not found");
            }
            if (before.status !== "PENDING") {
                throw new ConflictError(
                    "Service registration has already been reviewed",
                    "REGISTRATION_ALREADY_REVIEWED",
                );
            }
            let student;
            try {
                student = await lockStudent(
                    database,
                    schoolId,
                    before.studentId,
                );
            } catch (error) {
                if (error instanceof NotFoundError) {
                    throw new ConflictError(
                        "Student is no longer active",
                        "STUDENT_NOT_ACTIVE",
                    );
                }
                throw error;
            }
            if (student.status !== "ACTIVE") {
                throw new ConflictError(
                    "Student is no longer active",
                    "STUDENT_NOT_ACTIVE",
                );
            }
            const days = before.RegistrationDayByRegistrationId;
            if (
                days.length === 0 ||
                assignmentMap.size !== days.length ||
                days.some((day) => !assignmentMap.has(day.id))
            ) {
                throw new ValidationError(
                    "All registration days must be assigned a valid stop",
                );
            }
            const stops = await requireActiveStops(
                database,
                schoolId,
                [...assignmentMap.values()],
                true,
            );
            const dayAssignments = days.map((day) => {
                const stopId = assignmentMap.get(day.id)!;
                const stop = stops.get(stopId)!;
                if (stop.kind !== "SERVICE_POINT") {
                    throw new ValidationError(
                        "Approved stop must be a service point",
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
                return {
                    id: day.id,
                    approvedStopId: stop.id,
                    approvalStopSnapshot: {
                        schemaVersion: 1,
                        code: stop.code,
                        name: stop.name,
                        address: stop.address,
                        latitude: stop.latitude,
                        longitude: stop.longitude,
                        kind: stop.kind,
                        accessNote: stop.accessNote,
                    },
                };
            });
            const conflicts =
                await registrationRepository.findApprovedDayConflicts(
                    database,
                    schoolId,
                    before.studentId,
                    before.id,
                    days.map((day) => ({
                        serviceDate: day.serviceDate,
                        direction: day.direction,
                    })),
                );
            if (conflicts.length > 0) {
                throw new ConflictError(
                    "Registration overlaps with an already approved service day",
                    "REGISTRATION_DAY_CONFLICT",
                );
            }
            const after = await registrationRepository.approve(
                database,
                schoolId,
                id,
                {
                    reviewedById: accountId,
                    reviewedAt: new Date(),
                    reviewNote: data.reviewNote ?? null,
                },
                dayAssignments,
            );
            await recordAudit(
                database,
                actor,
                {
                    action: "service_registration.approved",
                    subjectKind: "SERVICE_REGISTRATION",
                    subjectReference: after.id,
                    before: {
                        id: before.id,
                        studentId: before.studentId,
                        status: before.status,
                    },
                    after: {
                        id: after.id,
                        studentId: after.studentId,
                        status: after.status,
                        dayCount: after.RegistrationDayByRegistrationId.length,
                    },
                },
                metadata,
            );
            return view(after);
        });
    },

    async reject(
        actor: Principal,
        id: string,
        input: unknown,
        metadata: RequestMetadata,
    ) {
        const { schoolId, accountId } = requireSchoolAdmin(actor);
        const data = registrationRejectBody.parse(input);
        return transaction(async (database) => {
            await registrationRepository.lock(database, schoolId, id);
            const before = await registrationRepository.find(
                schoolId,
                id,
                database,
            );
            if (!before) {
                throw new NotFoundError("Service registration not found");
            }
            if (before.status !== "PENDING") {
                throw new ConflictError(
                    "Service registration has already been reviewed",
                    "REGISTRATION_ALREADY_REVIEWED",
                );
            }
            const after = await registrationRepository.reject(
                database,
                schoolId,
                id,
                {
                    reviewedById: accountId,
                    reviewedAt: new Date(),
                    reviewNote: data.reviewNote,
                },
            );
            await recordAudit(
                database,
                actor,
                {
                    action: "service_registration.rejected",
                    subjectKind: "SERVICE_REGISTRATION",
                    subjectReference: after.id,
                    before: {
                        id: before.id,
                        studentId: before.studentId,
                        status: before.status,
                    },
                    after: {
                        id: after.id,
                        studentId: after.studentId,
                        status: after.status,
                        dayCount: after.RegistrationDayByRegistrationId.length,
                    },
                },
                metadata,
            );
            return view(after);
        });
    },
};

export async function listApprovedDemands(
    schoolId: string,
    filter: DemandFilter,
    database?: Database,
) {
    const rows = await registrationRepository.listApprovedDemands(
        schoolId,
        {
            serviceDate: dateValue(filter.serviceDate),
            direction: filter.direction,
        },
        database,
    );
    return rows.map(approvedDemand);
}

type DemandFilter = { serviceDate: string; direction: "PICKUP" | "DROPOFF" };

function approvedDemand(row: DemandRow) {
    return {
        registrationDayId: row.id,
        registrationId: row.registrationId,
        serviceDate: dateText(row.serviceDate),
        direction: row.direction as "PICKUP" | "DROPOFF",
        studentId: row.registrationIdRef.studentId,
        student: {
            id: row.registrationIdRef.studentIdRef.id,
            code: row.registrationIdRef.studentIdRef.studentCode,
            name: row.registrationIdRef.studentIdRef.fullName,
        },
        approvedStopId: row.approvedStopId!,
        approvedStop: row.approvedStopIdRef!,
        approvalStopSnapshot: row.approvalStopSnapshot,
    };
}

export async function pageApprovedDemands(
    schoolId: string,
    filter: DemandFilter,
    page: { page: number; limit: number },
    database: Database,
) {
    const scope = { ...filter, serviceDate: dateValue(filter.serviceDate) };
    const rows = await registrationRepository.listApprovedDemands(
        schoolId,
        scope,
        database,
        page,
    );
    const count = await registrationRepository.countApprovedDemands(
        schoolId,
        scope,
        database,
    );
    return pageResult(rows.map(approvedDemand), count, page);
}

export async function requireApprovedDemand(
    schoolId: string,
    id: string,
    database: Database,
) {
    const row = await registrationRepository.findDemand(schoolId, id, database);
    if (!row) {
        throw new NotFoundError("Registration day not found");
    }
    if (row.registrationIdRef.status !== "APPROVED" || !row.approvedStopIdRef) {
        throw new ConflictError(
            "Registration day has not been approved",
            "ASSIGNMENT_DEMAND_NOT_APPROVED",
        );
    }
    return approvedDemand(row);
}
