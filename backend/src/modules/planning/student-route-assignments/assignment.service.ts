import { transaction, type Database } from "../../../config/database";
import {
    ConflictError,
    InternalError,
    NotFoundError,
    ValidationError,
} from "../../../errors/http-errors";
import { requireSchoolAdmin, type Principal } from "../../../http/principal";
import { dateText, dateValue, timeText } from "../../../utils/school-time";
import { lockStudent } from "../../records/students";
import { requireVehicle } from "../../records/vehicles";
import { recordAudit, type RequestMetadata } from "../../system/audit";
import { requirePolicy } from "../../system/school-policies";
import { requireApprovedRoute } from "../route-plans";
import { lockRegistrationDay } from "../service-registrations";
import { requireActiveStops } from "../stops";
import {
    assignmentBody,
    assignmentUnassignBody,
    type AssignmentQuery,
    type AssignmentRoutesQuery,
} from "./assignment.contracts";
import {
    assignmentRepository,
    type AssignmentDemand,
    type AssignmentRoute,
} from "./assignment.repository";

function applies(route: AssignmentRoute, date: Date, direction: string) {
    const plan = route.planVersionIdRef;
    return (
        plan.status === "APPROVED" &&
        plan.direction === direction &&
        plan.effectiveFrom !== null &&
        date >= plan.effectiveFrom &&
        (plan.effectiveTo === null || date <= plan.effectiveTo)
    );
}
function available(route: AssignmentRoute) {
    return (
        route.vehicleIdRef.status === "AVAILABLE" &&
        route.vehicleIdRef.deletedAt === null
    );
}
function rideInfo(route: AssignmentRoute, plannedStopId: string) {
    const stops = route.PlannedStopByRouteId;
    const point = stops.find((stop) => stop.id === plannedStopId);
    const pickup = route.planVersionIdRef.direction === "PICKUP";
    const terminal = pickup ? stops[stops.length - 1] : stops[0];
    if (!point || !terminal) {
        throw new ConflictError(
            "Assigned route stops are stale",
            "STALE_ROUTE_ASSIGNMENT",
        );
    }
    const seconds =
        (pickup
            ? terminal.plannedTime.getTime() - point.plannedTime.getTime()
            : point.plannedTime.getTime() - terminal.plannedTime.getTime()) /
        1000;
    if (seconds < 0) {
        throw new ConflictError(
            "Assigned route times are stale",
            "STALE_ROUTE_ASSIGNMENT",
        );
    }
    const minutes =
        route.planVersionIdRef.policyVersionIdRef.rideWarningMinutes;
    return {
        estimatedRideSeconds: seconds,
        rideWarning:
            minutes !== null && seconds > minutes * 60
                ? { thresholdSeconds: minutes * 60 }
                : null,
    };
}
function eligibility(
    day: AssignmentDemand,
): "STUDENT_NOT_ACTIVE" | "STOP_NOT_ACTIVE" | "STALE_ROUTE_ASSIGNMENT" | null {
    const student = day.registrationIdRef.studentIdRef;
    if (student.status !== "ACTIVE" || student.deletedAt) {
        return "STUDENT_NOT_ACTIVE";
    }
    const stop = day.approvedStopIdRef;
    if (
        !stop ||
        stop.status !== "ACTIVE" ||
        stop.deletedAt ||
        stop.kind !== "SERVICE_POINT" ||
        !(day.direction === "PICKUP" ? stop.allowsPickup : stop.allowsDropoff)
    ) {
        return "STOP_NOT_ACTIVE";
    }
    const route = day.assignedRouteIdRef;
    if (
        route &&
        (!applies(route, day.serviceDate, day.direction) ||
            !available(route) ||
            !route.PlannedStopByRouteId.some(
                (point) =>
                    point.id === day.assignedPlannedStopId &&
                    point.stopId === day.approvedStopId,
            ))
    ) {
        return "STALE_ROUTE_ASSIGNMENT";
    }
    return null;
}
function view(day: AssignmentDemand) {
    const student = day.registrationIdRef.studentIdRef;
    const stop = day.approvedStopIdRef;
    const route = day.assignedRouteIdRef;
    const reason = eligibility(day);
    return {
        registrationDayId: day.id,
        registrationId: day.registrationId,
        student: {
            id: student.id,
            code: student.studentCode,
            name: student.fullName,
        },
        serviceDate: dateText(day.serviceDate),
        direction: day.direction,
        approvedStop: stop
            ? { id: stop.id, code: stop.code, name: stop.name }
            : null,
        eligible: reason === null,
        eligibilityReason: reason,
        assignmentVersion: day.assignmentVersion,
        assignment: route
            ? {
                  routeId: route.id,
                  planVersionId: route.planVersionId,
                  plannedStopId: day.assignedPlannedStopId!,
                  routeCode: route.routeCode,
                  label: route.label,
                  estimatedRideSeconds: rideInfo(
                      route,
                      day.assignedPlannedStopId!,
                  ).estimatedRideSeconds,
                  warningAcceptanceReason:
                      day.assignmentWarningAcceptanceReason,
                  updatedById: day.assignmentUpdatedById,
                  updatedAt: day.assignmentUpdatedAt?.toISOString() ?? null,
              }
            : null,
    };
}
async function demand(schoolId: string, id: string, database: Database) {
    const row = await assignmentRepository.findDemand(schoolId, id, database);
    if (!row) {
        throw new NotFoundError("Registration day not found");
    }
    return row;
}
function approved(day: {
    approvedStopId: string | null;
    registrationIdRef: { status: string };
}) {
    if (day.registrationIdRef.status !== "APPROVED" || !day.approvedStopId) {
        throw new ConflictError(
            "Registration day must have an approved service point",
            "REGISTRATION_NOT_APPROVED",
        );
    }
}
function version(current: number, expected: number) {
    if (current !== expected) {
        throw new ConflictError(
            "Assignment changed; reload before continuing",
            "ROUTE_ASSIGNMENT_VERSION_CONFLICT",
        );
    }
}
function auditState(day: {
    id: string;
    registrationId: string;
    serviceDate: Date;
    direction: string;
    assignedRouteId: string | null;
    assignedPlannedStopId: string | null;
    assignmentVersion: number;
    assignmentWarningAcceptanceReason: string | null;
    registrationIdRef: { studentId: string };
}) {
    return {
        registrationDayId: day.id,
        registrationId: day.registrationId,
        studentId: day.registrationIdRef.studentId,
        serviceDate: dateText(day.serviceDate),
        direction: day.direction,
        routeId: day.assignedRouteId,
        plannedStopId: day.assignedPlannedStopId,
        assignmentVersion: day.assignmentVersion,
        warningAcceptanceReason: day.assignmentWarningAcceptanceReason,
    };
}

export const assignmentService = {
    async list(actor: Principal, query: AssignmentQuery) {
        const { schoolId } = requireSchoolAdmin(actor);
        return transaction(async (database) => {
            const page = await assignmentRepository.list(
                schoolId,
                query,
                database,
            );
            return { ...page, data: page.data.map(view) };
        }, "RepeatableRead");
    },
    async routes(actor: Principal, query: AssignmentRoutesQuery) {
        const { schoolId } = requireSchoolAdmin(actor);
        return transaction(async (database) => {
            const day = await demand(
                schoolId,
                query.registrationDayId,
                database,
            );
            approved(day);
            const student = day.registrationIdRef.studentIdRef;
            if (student.status !== "ACTIVE" || student.deletedAt) {
                throw new ConflictError(
                    "Student is no longer active",
                    "STUDENT_NOT_ACTIVE",
                );
            }
            const active = await requireActiveStops(
                database,
                schoolId,
                [day.approvedStopId!],
                false,
            );
            const stop = active.get(day.approvedStopId!)!;
            if (
                stop.kind !== "SERVICE_POINT" ||
                !(day.direction === "PICKUP"
                    ? stop.allowsPickup
                    : stop.allowsDropoff)
            ) {
                throw new ValidationError(
                    "Approved service point does not support this direction",
                );
            }
            const page = await assignmentRepository.listRoutes(
                schoolId,
                day,
                query,
                database,
            );
            const counts = await assignmentRepository.occupancy(
                schoolId,
                page.data.map((route) => route.id),
                day.serviceDate,
                day.direction,
                database,
            );
            return {
                ...page,
                data: page.data.map((route) => {
                    const capacity = Math.min(
                        route.capacitySnapshot,
                        route.vehicleIdRef.studentCapacity,
                    );
                    const assignedCount = counts.get(route.id) ?? 0;
                    return {
                        routeId: route.id,
                        planVersionId: route.planVersionId,
                        routeCode: route.routeCode,
                        label: route.label,
                        capacitySnapshot: route.capacitySnapshot,
                        vehicleCapacity: route.vehicleIdRef.studentCapacity,
                        effectiveCapacity: capacity,
                        assignedCount,
                        remainingSeats: Math.max(0, capacity - assignedCount),
                        canAssign:
                            assignedCount -
                                (day.assignedRouteId === route.id ? 1 : 0) <
                            capacity,
                        matchingStops: route.PlannedStopByRouteId.filter(
                            (point) => point.stopId === day.approvedStopId,
                        ).map((point) => ({
                            plannedStopId: point.id,
                            stopId: point.stopId,
                            plannedTime: timeText(point.plannedTime),
                            ...rideInfo(route, point.id),
                        })),
                    };
                }),
            };
        }, "RepeatableRead");
    },
    async assign(
        actor: Principal,
        id: string,
        input: unknown,
        metadata: RequestMetadata,
    ) {
        const { schoolId, accountId } = requireSchoolAdmin(actor);
        const data = assignmentBody.parse(input);
        return transaction(async (database) => {
            const before = await lockRegistrationDay(database, schoolId, id);
            approved(before);
            const student = await lockStudent(
                database,
                schoolId,
                before.registrationIdRef.studentId,
                true,
            );
            if (student.status !== "ACTIVE" || student.deletedAt) {
                throw new ConflictError(
                    "Student is no longer active",
                    "STUDENT_NOT_ACTIVE",
                );
            }
            version(before.assignmentVersion, data.expectedAssignmentVersion);
            await assignmentRepository.lockRoutes(database, schoolId, [
                before.assignedRouteId,
                data.routeId,
            ]);
            const route = await assignmentRepository.findRoute(
                schoolId,
                data.routeId,
                database,
            );
            if (!route) {
                throw new ValidationError(
                    "Route does not belong to this school",
                );
            }
            await requireApprovedRoute(schoolId, data.routeId, database);
            if (!applies(route, before.serviceDate, before.direction)) {
                throw new ValidationError(
                    "Plan does not apply to this service date and direction",
                );
            }
            const point = route.PlannedStopByRouteId.find(
                (stop) =>
                    stop.id === data.plannedStopId &&
                    stop.stopId === before.approvedStopId,
            );
            if (!point) {
                throw new ValidationError(
                    "Planned stop must belong to the route and match the approved service point",
                );
            }
            const vehicle = await requireVehicle(
                schoolId,
                route.vehicleId,
                database,
                true,
            );
            const stops = await requireActiveStops(
                database,
                schoolId,
                [before.approvedStopId!],
                true,
            );
            const stop = stops.get(before.approvedStopId!)!;
            if (
                stop.kind !== "SERVICE_POINT" ||
                !(before.direction === "PICKUP"
                    ? stop.allowsPickup
                    : stop.allowsDropoff)
            ) {
                throw new ValidationError(
                    "Approved stop must be a service point supporting this direction",
                );
            }
            if (
                await assignmentRepository.findStudentConflict(
                    schoolId,
                    student.id,
                    before,
                    database,
                )
            ) {
                throw new ConflictError(
                    "Student already has an allocation for this date and direction",
                    "STUDENT_ROUTE_ASSIGNMENT_CONFLICT",
                );
            }
            const counts = await assignmentRepository.occupancy(
                schoolId,
                [route.id],
                before.serviceDate,
                before.direction,
                database,
                id,
            );
            if (
                (counts.get(route.id) ?? 0) + 1 >
                Math.min(route.capacitySnapshot, vehicle.studentCapacity)
            ) {
                throw new ConflictError(
                    "Route has no remaining student seats",
                    "ROUTE_CAPACITY_EXCEEDED",
                );
            }
            const unchanged =
                before.assignedRouteId === route.id &&
                before.assignedPlannedStopId === point.id;
            if (before.assignedRouteId && !unchanged && !data.reason) {
                throw new ValidationError(
                    "A reason is required to change an assignment",
                );
            }
            await requirePolicy(
                schoolId,
                route.planVersionIdRef.policyVersionId,
                database,
            );
            const info = rideInfo(route, point.id);
            const acceptance = info.rideWarning
                ? unchanged
                    ? before.assignmentWarningAcceptanceReason
                    : data.warningAcceptanceReason
                : null;
            if (info.rideWarning && !acceptance) {
                throw new ValidationError(
                    "A justification is required to accept the ride-time warning",
                );
            }
            if (unchanged) {
                return view(await demand(schoolId, id, database));
            }
            const updated = await assignmentRepository.update(
                database,
                schoolId,
                id,
                before.assignmentVersion,
                {
                    assignedRouteId: route.id,
                    assignedPlannedStopId: point.id,
                    assignmentUpdatedById: accountId,
                    assignmentUpdatedAt: new Date(),
                    assignmentWarningAcceptanceReason: acceptance ?? null,
                },
            );
            if (!updated.count) {
                throw new ConflictError(
                    "Assignment changed; reload before continuing",
                    "ROUTE_ASSIGNMENT_VERSION_CONFLICT",
                );
            }
            const after = await demand(schoolId, id, database);
            await recordAudit(
                database,
                actor,
                {
                    action: before.assignedRouteId
                        ? "student_route_assignment.reassigned"
                        : "student_route_assignment.assigned",
                    subjectKind: "REGISTRATION_DAY",
                    subjectReference: id,
                    reason: data.reason ?? undefined,
                    before: auditState(before),
                    after: auditState(after),
                },
                metadata,
            );
            return view(after);
        });
    },
    async unassign(
        actor: Principal,
        id: string,
        input: unknown,
        metadata: RequestMetadata,
    ) {
        const { schoolId, accountId } = requireSchoolAdmin(actor);
        const data = assignmentUnassignBody.parse(input);
        return transaction(async (database) => {
            const before = await lockRegistrationDay(database, schoolId, id);
            await lockStudent(
                database,
                schoolId,
                before.registrationIdRef.studentId,
                true,
            );
            version(before.assignmentVersion, data.expectedAssignmentVersion);
            await assignmentRepository.lockRoutes(database, schoolId, [
                before.assignedRouteId,
            ]);
            if (!before.assignedRouteId) {
                return view(await demand(schoolId, id, database));
            }
            const updated = await assignmentRepository.update(
                database,
                schoolId,
                id,
                before.assignmentVersion,
                {
                    assignedRouteId: null,
                    assignedPlannedStopId: null,
                    assignmentWarningAcceptanceReason: null,
                    assignmentUpdatedById: accountId,
                    assignmentUpdatedAt: new Date(),
                },
            );
            if (!updated.count) {
                throw new ConflictError(
                    "Assignment changed; reload before continuing",
                    "ROUTE_ASSIGNMENT_VERSION_CONFLICT",
                );
            }
            const after = await demand(schoolId, id, database);
            await recordAudit(
                database,
                actor,
                {
                    action: "student_route_assignment.unassigned",
                    subjectKind: "REGISTRATION_DAY",
                    subjectReference: id,
                    reason: data.reason,
                    before: auditState(before),
                    after: auditState(after),
                },
                metadata,
            );
            return view(after);
        });
    },
};

/**
 * Read route and allocation data from one consistent snapshot.
 * A supplied database must be an active RepeatableRead or Serializable transaction;
 * weaker isolation is rejected. Otherwise, a RepeatableRead transaction is created.
 */
export async function listEffectiveRouteAssignments(
    schoolId: string,
    filter: {
        routeId: string;
        serviceDate: string;
        direction: "PICKUP" | "DROPOFF";
    },
    database?: Database,
) {
    if (database) {
        const isolation =
            await assignmentRepository.transactionIsolation(database);
        if (isolation !== "repeatable read" && isolation !== "serializable") {
            throw new InternalError(
                "Effective route assignments require a RepeatableRead or Serializable transaction",
            );
        }
        return effectiveAssignments(schoolId, filter, database);
    }
    return transaction(
        (connection) => effectiveAssignments(schoolId, filter, connection),
        "RepeatableRead",
    );
}

async function effectiveAssignments(
    schoolId: string,
    filter: {
        routeId: string;
        serviceDate: string;
        direction: "PICKUP" | "DROPOFF";
    },
    database: Database,
) {
    const route = await assignmentRepository.findRoute(
        schoolId,
        filter.routeId,
        database,
    );
    const date = dateValue(filter.serviceDate);
    if (
        !route ||
        !applies(route, date, filter.direction) ||
        !available(route)
    ) {
        throw new ConflictError(
            "Route is not available for this date and direction",
            "STALE_ROUTE_ASSIGNMENT",
        );
    }
    const rows = await assignmentRepository.effectiveRows(
        schoolId,
        route.id,
        date,
        filter.direction,
        database,
    );
    if (
        rows.length >
        Math.min(route.capacitySnapshot, route.vehicleIdRef.studentCapacity)
    ) {
        throw new ConflictError(
            "Assigned route exceeds current capacity",
            "ROUTE_CAPACITY_EXCEEDED",
        );
    }
    const assignedDays = await assignmentRepository.assignedDaysForStudents(
        schoolId,
        [...new Set(rows.map((row) => row.registrationIdRef.studentId))],
        date,
        filter.direction,
        database,
    );
    const assignmentCounts = new Map<string, number>();
    for (const day of assignedDays) {
        const studentId = day.registrationIdRef.studentId;
        assignmentCounts.set(
            studentId,
            (assignmentCounts.get(studentId) ?? 0) + 1,
        );
    }
    const results = [];
    for (const row of rows) {
        const info = rideInfo(route, row.assignedPlannedStopId!);
        if (
            row.registrationIdRef.status !== "APPROVED" ||
            eligibility(row) ||
            (info.rideWarning && !row.assignmentWarningAcceptanceReason) ||
            (assignmentCounts.get(row.registrationIdRef.studentId) ?? 0) > 1
        ) {
            throw new ConflictError(
                "An assigned demand is no longer eligible; review the route allocations",
                "STALE_ROUTE_ASSIGNMENT",
            );
        }
        const serialized = view(row);
        results.push({
            registrationDayId: row.id,
            registrationId: row.registrationId,
            studentId: row.registrationIdRef.studentId,
            student: serialized.student,
            serviceDate: filter.serviceDate,
            direction: filter.direction,
            approvedStopId: row.approvedStopId!,
            routeId: route.id,
            plannedStopId: row.assignedPlannedStopId!,
            assignmentVersion: row.assignmentVersion,
            estimatedRideSeconds: info.estimatedRideSeconds,
            warningAcceptanceReason: row.assignmentWarningAcceptanceReason,
        });
    }
    return results;
}
