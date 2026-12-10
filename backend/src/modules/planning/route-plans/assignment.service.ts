import { Prisma } from "@prisma/client";
import {
    transaction,
    requireSerializableTransaction,
    type Database,
} from "../../../config/database";
import {
    ConflictError,
    NotFoundError,
    ValidationError,
} from "../../../errors/http-errors";
import { requireSchoolAdmin, type Principal } from "../../../http/principal";
import { dateText, dateValue, timeText } from "../../../utils/school-time";
import {
    pageApprovedDemands,
    requireApprovedDemand,
} from "../service-registrations";
import { recordAudit, type RequestMetadata } from "../../system/audit";
import type { AssignmentInput, AssignmentQuery } from "./assignment.contracts";
import {
    assignmentRepository as repository,
    ConcurrentAssignmentWrite,
    type AssignmentRecord,
} from "./assignment.repository";
import { planRepository } from "./plan.repository";
import { stopSnapshotSchema } from "./plan.responses";
import { requireApprovedRoute } from "./plan.service";
import { requireActiveStops } from "../stops";

export async function listEffectiveRouteAssignments(
    schoolId: string,
    context: {
        routeId: string;
        serviceDate: string;
        direction: "PICKUP" | "DROPOFF";
    },
    database: Database,
) {
    await requireSerializableTransaction(database);
    const invalid = () =>
        new ConflictError(
            "Daily assignments contain stale or inconsistent source data",
            "MANIFEST_SOURCE_INVALID",
        );
    const date = dateValue(context.serviceDate);
    let basis;
    try {
        basis = await requireApprovedRoute(schoolId, context.routeId, database);
    } catch (error) {
        if (error instanceof ConflictError) {
            throw invalid();
        }
        throw error;
    }
    const { plan, route } = basis;
    if (
        !plan.effectiveFrom ||
        plan.direction !== context.direction ||
        date < plan.effectiveFrom ||
        (plan.effectiveTo && date > plan.effectiveTo)
    ) {
        throw invalid();
    }
    const rows = await repository.effective(
        database,
        {
            schoolId,
            serviceDate: date,
            direction: context.direction,
        },
        route.id,
    );
    await repository.lockStudents(
        database,
        schoolId,
        rows.map((row) => row.studentId),
    );
    let points;
    try {
        points = await requireActiveStops(
            database,
            schoolId,
            rows.map((row) => row.plannedStopIdRef.stopId),
            true,
        );
    } catch (error) {
        if (error instanceof ValidationError) {
            throw invalid();
        }
        throw error;
    }
    return rows.map((row) => {
        const demand = row.sourceDemandIdRef;
        const day = demand?.registrationDayIdRef;
        const registration = day?.registrationIdRef;
        const plannedStop = row.plannedStopIdRef;
        const point = points.get(plannedStop.stopId);
        if (
            row.planVersionId !== plan.id ||
            !demand ||
            !day ||
            !registration ||
            demand.schoolId !== schoolId ||
            demand.planVersionId !== plan.id ||
            demand.studentId !== row.studentId ||
            demand.stopId !== plannedStop.stopId ||
            day.schoolId !== schoolId ||
            day.serviceDate.getTime() !== date.getTime() ||
            day.direction !== context.direction ||
            day.approvedStopId !== plannedStop.stopId ||
            registration.schoolId !== schoolId ||
            registration.studentId !== row.studentId ||
            registration.status !== "APPROVED" ||
            plannedStop.schoolId !== schoolId ||
            plannedStop.routeId !== route.id ||
            !basis.stops.some((stop) => stop.id === plannedStop.id) ||
            row.studentIdRef.schoolId !== schoolId ||
            row.studentIdRef.status !== "ACTIVE" ||
            row.studentIdRef.deletedAt ||
            !point ||
            point.kind !== "SERVICE_POINT" ||
            !(context.direction === "PICKUP"
                ? point.allowsPickup
                : point.allowsDropoff)
        ) {
            throw invalid();
        }
        return {
            plannedPassengerId: row.id,
            registrationDayId: day.id,
            studentId: row.studentId,
            plannedStopId: row.plannedStopId,
            approvedStopId: point.id,
        };
    });
}

function planOnDate(
    plan: Awaited<ReturnType<typeof planRepository.find>>,
    date: Date,
) {
    if (!plan) {
        throw new NotFoundError("Route plan not found");
    }
    const { direction, effectiveFrom, effectiveTo } = plan;
    if (
        plan.status !== "APPROVED" ||
        !effectiveFrom ||
        (direction !== "PICKUP" && direction !== "DROPOFF") ||
        date < effectiveFrom ||
        (effectiveTo && date > effectiveTo)
    ) {
        throw new ConflictError(
            "Route plan is not applicable on this date",
            "ASSIGNMENT_PLAN_NOT_APPLICABLE",
        );
    }
    const serviceDirection: "PICKUP" | "DROPOFF" = direction;
    return { ...plan, direction: serviceDirection, effectiveFrom };
}

function pointView(point: AssignmentRecord["plannedStopIdRef"]) {
    return {
        id: point.id,
        stopId: point.stopId,
        sequenceNo: point.sequenceNo,
        plannedTime: timeText(point.plannedTime),
        name: stopSnapshotSchema.parse(point.stopSnapshot).name,
    };
}

function assignmentView(row: AssignmentRecord | undefined) {
    if (!row) {
        return null;
    }
    return {
        id: row.id,
        planVersionId: row.planVersionId,
        versionNo: row.planVersionIdRef.versionNo,
        routeId: row.routeId,
        plannedStopId: row.plannedStopId,
        route: row.routeIdRef,
        point: pointView(row.plannedStopIdRef),
        estimatedRideSeconds: row.estimatedRideSeconds,
    };
}

function tripView(trip: {
    id: string;
    status: string;
    startedAt: Date | null;
}) {
    return {
        id: trip.id,
        status: trip.status,
        started:
            trip.startedAt !== null ||
            trip.status === "OPEN" ||
            trip.status === "COMPLETED",
    };
}

const changed = () =>
    new ConflictError(
        "The assignment has changed. Reload before editing.",
        "ASSIGNMENT_CHANGED",
    );

export async function listAssignments(
    actor: Principal,
    planId: string,
    query: AssignmentQuery,
) {
    const { schoolId } = requireSchoolAdmin(actor);
    const serviceDate = dateValue(query.serviceDate);
    return transaction(async (db) => {
        const plan = planOnDate(
            await planRepository.find(schoolId, planId, db),
            serviceDate,
        );
        const scope = { schoolId, serviceDate, direction: plan.direction };
        const routeIds = plan.routes.map((route) => route.id);
        const demand = await pageApprovedDemands(
            schoolId,
            { serviceDate: query.serviceDate, direction: plan.direction },
            query,
            db,
        );
        const loads = await repository.loads(db, scope, routeIds);
        const current = await repository.current(
            db,
            scope,
            demand.data.map((row) => row.studentId),
        );
        const trips = await repository.trips(
            db,
            scope,
            [...new Set([...routeIds, ...current.map((row) => row.routeId)])],
            demand.data.map((row) => row.registrationDayId),
        );
        const byStudent = new Map(current.map((row) => [row.studentId, row]));
        const loadByRoute = new Map(
            loads.map((row) => [row.routeId, row._count._all]),
        );
        const tripsByRoute = new Map<string, ReturnType<typeof tripView>[]>();
        const tripsByDay = new Map<string, ReturnType<typeof tripView>[]>();
        for (const trip of trips) {
            const { routeId } = trip.scheduleIdRef;
            const view = tripView(trip);
            const views = tripsByRoute.get(routeId) ?? [];
            views.push(view);
            tripsByRoute.set(routeId, views);
            for (const { registrationDayId } of trip.TripPassengerByTripId) {
                const linked = tripsByDay.get(registrationDayId) ?? [];
                linked.push(view);
                tripsByDay.set(registrationDayId, linked);
            }
        }
        return {
            serviceDate: query.serviceDate,
            plan: {
                id: plan.id,
                versionNo: plan.versionNo,
                direction: plan.direction,
                effectiveFrom: dateText(plan.effectiveFrom),
                effectiveTo: plan.effectiveTo && dateText(plan.effectiveTo),
            },
            metadata: demand.metadata,
            data: demand.data.map((row) => {
                const assignment = byStudent.get(row.studentId);
                const routeTrips = assignment
                    ? (tripsByRoute.get(assignment.routeId) ?? [])
                    : [];
                const linkedTrips = tripsByDay.get(row.registrationDayId) ?? [];
                const affectedTrips = new Map(
                    [...routeTrips, ...linkedTrips].map((trip) => [
                        trip.id,
                        trip,
                    ]),
                );
                return {
                    registrationDayId: row.registrationDayId,
                    student: row.student,
                    approvedStop: row.approvedStop,
                    assignment: assignmentView(assignment),
                    trips: [...affectedTrips.values()],
                };
            }),
            routes: plan.routes.map((route) => ({
                id: route.id,
                routeCode: route.routeCode,
                label: route.label,
                capacity: route.capacitySnapshot,
                assignedCount: loadByRoute.get(route.id) ?? 0,
                stops: route.stops.map(pointView),
                trips: tripsByRoute.get(route.id) ?? [],
            })),
        };
    }, "RepeatableRead");
}

export async function saveAssignment(
    actor: Principal,
    planId: string,
    registrationDayId: string,
    input: AssignmentInput,
    metadata: RequestMetadata,
) {
    const { schoolId } = requireSchoolAdmin(actor);
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            return await transaction(async (db) => {
                const demand = await requireApprovedDemand(
                    schoolId,
                    registrationDayId,
                    db,
                );
                const scope = {
                    schoolId,
                    serviceDate: dateValue(demand.serviceDate),
                    direction: demand.direction,
                };
                const plan = planOnDate(
                    await planRepository.find(schoolId, planId, db),
                    scope.serviceDate,
                );
                if (plan.direction !== demand.direction) {
                    throw new ConflictError(
                        "Route plan and demand use different directions",
                        "ASSIGNMENT_PLAN_NOT_APPLICABLE",
                    );
                }
                const [current] = await repository.current(db, scope, [
                    demand.studentId,
                ]);
                const target = input.target;
                if (
                    (!current && !target) ||
                    (current &&
                        target &&
                        current.planVersionId === plan.id &&
                        current.routeId === target.routeId &&
                        current.plannedStopId === target.plannedStopId)
                ) {
                    return { assignment: assignmentView(current) };
                }
                if (
                    (current?.id ?? null) !== input.expectedAssignmentId ||
                    (!target && current?.planVersionId !== plan.id)
                ) {
                    throw changed();
                }

                const before = assignmentView(current);
                if (!target) {
                    const trips = await repository.trips(
                        db,
                        scope,
                        [current!.routeId],
                        [registrationDayId],
                    );
                    if (trips.some((trip) => tripView(trip).started)) {
                        throw new ConflictError(
                            "An affected trip has started",
                            "ASSIGNMENT_TRIP_STARTED",
                        );
                    }
                    await repository.end(db, schoolId, current!.id);
                    await recordAudit(
                        db,
                        actor,
                        {
                            action: "planned_passenger.removed",
                            subjectKind: "PLANNED_PASSENGER",
                            subjectReference: current!.id,
                            before,
                            after: null,
                            reason: input.reason,
                        },
                        metadata,
                    );
                    return { assignment: null };
                }

                const route = plan.routes.find(
                    (item) => item.id === target.routeId,
                );
                if (!route) {
                    if (
                        !(await planRepository.route(
                            schoolId,
                            target.routeId,
                            db,
                        ))
                    ) {
                        throw new NotFoundError("Route not found");
                    }
                    throw new ValidationError(
                        "Route is outside the selected plan",
                        undefined,
                        "ASSIGNMENT_ROUTE_MISMATCH",
                    );
                }
                const point = route.stops.find(
                    (item) => item.id === target.plannedStopId,
                );
                if (
                    !point &&
                    !(await repository.stop(db, schoolId, target.plannedStopId))
                ) {
                    throw new NotFoundError("Planned stop not found");
                }
                if (!point || point.stopId !== demand.approvedStopId) {
                    throw new ValidationError(
                        "The route point must match the approved stop",
                        undefined,
                        "ASSIGNMENT_STOP_MISMATCH",
                    );
                }
                const trips = await repository.trips(
                    db,
                    scope,
                    current ? [current.routeId, route.id] : [route.id],
                    [registrationDayId],
                );
                if (trips.some((trip) => tripView(trip).started)) {
                    throw new ConflictError(
                        "An affected trip has started",
                        "ASSIGNMENT_TRIP_STARTED",
                    );
                }
                const [load] = await repository.loads(db, scope, [route.id]);
                if (
                    (load?._count._all ?? 0) >= route.capacitySnapshot &&
                    current?.routeId !== route.id
                ) {
                    throw new ConflictError(
                        "The selected route is full",
                        "ASSIGNMENT_ROUTE_FULL",
                    );
                }
                const terminal =
                    plan.direction === "PICKUP"
                        ? route.stops.at(-1)!
                        : route.stops[0]!;
                const estimatedRideSeconds =
                    Math.abs(
                        terminal.plannedTime.getTime() -
                            point.plannedTime.getTime(),
                    ) / 1000;
                if (current) {
                    await repository.end(db, schoolId, current.id);
                }
                const saved = await repository.create(
                    db,
                    {
                        ...scope,
                        planVersionId: plan.id,
                        routeId: route.id,
                        studentId: demand.studentId,
                        plannedStopId: point.id,
                        estimatedRideSeconds,
                    },
                    {
                        schoolId,
                        planVersionId: plan.id,
                        registrationDayId,
                        studentId: demand.studentId,
                        stopId: demand.approvedStopId,
                        demandSnapshot: {
                            schemaVersion: 1,
                            approvalStopSnapshot: demand.approvalStopSnapshot,
                        },
                    },
                );
                if (!saved) {
                    throw changed();
                }
                const after = assignmentView(saved);
                await recordAudit(
                    db,
                    actor,
                    {
                        action: current
                            ? "planned_passenger.moved"
                            : "planned_passenger.assigned",
                        subjectKind: "PLANNED_PASSENGER",
                        subjectReference: saved.id,
                        before,
                        after,
                        reason: input.reason,
                    },
                    metadata,
                );
                return { assignment: after };
            }, "Serializable");
        } catch (error) {
            const retryable =
                error instanceof ConcurrentAssignmentWrite ||
                (error instanceof Prisma.PrismaClientKnownRequestError &&
                    error.code === "P2034");
            if (!retryable) {
                throw error;
            }
            if (attempt === 3) {
                throw changed();
            }
        }
    }
    throw changed();
}
