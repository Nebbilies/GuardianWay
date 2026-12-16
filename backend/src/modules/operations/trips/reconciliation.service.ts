import { randomUUID } from "node:crypto";
import type { Trip } from "@prisma/client";
import { transaction, type Database } from "../../../config/database";
import { ConflictError, NotFoundError } from "../../../errors/http-errors";
import { requireSchoolRoles, type Principal } from "../../../http/principal";
import { dateText } from "../../../utils/school-time";
import { recordAudit, type RequestMetadata } from "../../system/audit";
import { attendanceRepository } from "./attendance.repository";
import { lockManifestTrip, manifestTransaction } from "./manifest.service";
import {
    reconciliationQuery,
    tripCompletionBody,
    vehicleCheckScope,
} from "./reconciliation.contracts";
import {
    invalidCompletionContext,
    reconcile,
    requireClosingInstant,
    requireReconciled,
    type Evaluation,
} from "./reconciliation.policy";
import { reconciliationRepository as repository } from "./reconciliation.repository";
import {
    authorizeTripDriver,
    requireActiveDriver,
    requireTripReader,
} from "./trip-access.service";
import { tripRepository } from "./trip.repository";

function versionConflict(): never {
    throw new ConflictError(
        "Review the latest reconciliation and confirm again",
        "TRIP_VERSION_CONFLICT",
    );
}

function openStart(trip: Trip, at: Date) {
    if (trip.status !== "OPEN") {
        throw new ConflictError(
            "Completion requires an open trip",
            "TRIP_NOT_OPEN",
        );
    }
    if (
        !trip.startedAt ||
        trip.startedAt > at ||
        !trip.startedById ||
        !trip.passengerManifestPreparedAt ||
        trip.passengerManifestPreparedAt > trip.startedAt ||
        trip.completedAt ||
        trip.closedReconciliationId ||
        trip.cancelledAt ||
        trip.cancelledById ||
        trip.cancellationReason !== null
    ) {
        invalidCompletionContext();
    }
    return trip.startedAt;
}

type Assignments = Awaited<ReturnType<typeof repository.assignments>>;

// A successor would become the historical owner after closing. Check every
// assignment, including sessions that would otherwise be left running.
function resources(rows: Assignments, startedAt: Date, at: Date) {
    const assignment = rows.at(-1);
    if (
        !assignment ||
        rows[0]!.effectiveFrom.getTime() !== startedAt.getTime() ||
        (assignment.effectiveTo && assignment.effectiveTo <= at)
    ) {
        invalidCompletionContext();
    }
    const vehicles = new Map<string, Assignments[number]["vehicleIdRef"]>();
    const active = [];
    for (const [index, row] of rows.entries()) {
        const previous = rows[index - 1];
        if (
            row.effectiveFrom > at ||
            (previous &&
                (!previous.effectiveTo ||
                    previous.effectiveTo > row.effectiveFrom))
        ) {
            invalidCompletionContext();
        }
        vehicles.set(row.vehicleId, row.vehicleIdRef);
        for (const session of row.TrackingSessionByAssignmentId) {
            if (
                session.effectiveFrom < row.effectiveFrom ||
                session.effectiveFrom > at ||
                session.startedAt < row.effectiveFrom ||
                session.startedAt > at
            ) {
                invalidCompletionContext();
            }
            if (!session.endedAt && !session.effectiveTo) {
                active.push(session);
            } else if (
                !session.endedAt ||
                !session.effectiveTo ||
                session.endedAt > at ||
                session.effectiveTo > at ||
                (row.effectiveTo && session.effectiveTo > row.effectiveTo)
            ) {
                invalidCompletionContext();
            }
        }
    }
    const session = active[0];
    if (
        active.length !== 1 ||
        !session ||
        session.assignmentId !== assignment.id ||
        session.sourceAccountId !== assignment.driverIdRef.accountId
    ) {
        invalidCompletionContext();
    }
    return { assignment, session, vehiclesToCheck: [...vehicles.values()] };
}

async function evaluate(db: Database, trip: Trip, startedAt: Date, at: Date) {
    const rows = await repository.assignments(db, trip.schoolId, trip.id);
    const context = resources(rows, startedAt, at);
    const facts = await attendanceRepository.history(
        db,
        trip.schoolId,
        trip.id,
    );
    return { ...context, facts, evaluation: reconcile(facts, startedAt, at) };
}

function receipt(
    trip: Trip,
    completedAt: Date,
    dataVersion: number,
    reconciliation: {
        id: string;
        evaluatedDataVersion: number;
        reconciledCount: number;
        vehicleCheckConfirmedAt: Date;
        vehicleIds: string[];
    },
) {
    return {
        trip: {
            id: trip.id,
            direction: trip.direction,
            status: "COMPLETED",
            dataVersion,
            completedAt,
        },
        reconciliation: { ...reconciliation, result: "ELIGIBLE" },
    };
}

async function savedReceipt(db: Database, trip: Trip) {
    if (
        !trip.startedAt ||
        !trip.completedAt ||
        !trip.closedReconciliationId ||
        trip.cancelledAt ||
        trip.cancelledById ||
        trip.cancellationReason !== null
    ) {
        invalidCompletionContext();
    }
    const check = await repository.saved(
        db,
        trip.schoolId,
        trip.id,
        trip.closedReconciliationId,
    );
    if (
        !check ||
        check.performedById !== check.vehicleCheckById ||
        !check.vehicleCheckConfirmedAt ||
        check.vehicleCheckConfirmedAt < trip.startedAt ||
        check.vehicleCheckConfirmedAt > trip.completedAt ||
        check.evaluatedAt < trip.startedAt ||
        check.evaluatedAt > trip.completedAt ||
        check.evaluatedDataVersion > trip.dataVersion
    ) {
        invalidCompletionContext();
    }
    const scope = vehicleCheckScope.safeParse(check.vehicleCheckScope);
    if (!scope.success) {
        invalidCompletionContext();
    }
    const rows = await repository.assignments(db, trip.schoolId, trip.id);
    const vehicles = new Set(rows.map((row) => row.vehicleId));
    if (
        scope.data.vehicle_ids.length !== vehicles.size ||
        !scope.data.vehicle_ids.every((id) => vehicles.delete(id))
    ) {
        invalidCompletionContext();
    }

    // Read only the decision's own links. Later revisions must not rewrite it.
    const items = check.ReconciliationItemByReconciliationId;
    for (const item of items) {
        const events = item.ReconciliationEvidenceByItemId.map(
            (link) => link.attendanceEventIdRef,
        );
        if (
            item.result !== "RECONCILED" ||
            events.length !== 2 ||
            events.some(
                (e) =>
                    !e ||
                    e.tripId !== trip.id ||
                    e.studentId !== item.studentId,
            ) ||
            !events.some(
                (e) =>
                    e?.eventKind === "BOARD" &&
                    e.tripPassengerId === item.tripPassengerId,
            ) ||
            !events.some((e) => e?.eventKind === "ALIGHT")
        ) {
            invalidCompletionContext();
        }
    }
    return receipt(trip, trip.completedAt, trip.dataVersion, {
        id: check.id,
        evaluatedDataVersion: check.evaluatedDataVersion,
        reconciledCount: items.length,
        vehicleCheckConfirmedAt: check.vehicleCheckConfirmedAt,
        vehicleIds: scope.data.vehicle_ids,
    });
}

async function persistCheck(
    db: Database,
    trip: Trip,
    accountId: string,
    at: Date,
    vehicleIds: string[],
    evaluation: Evaluation,
) {
    const { schoolId } = trip;
    const check = await repository.createCheck(db, {
        schoolId,
        tripId: trip.id,
        purpose: "CLOSE_CHECK",
        evaluatedDataVersion: trip.dataVersion,
        evaluatedAt: at,
        performedById: accountId,
        result: "ELIGIBLE",
        vehicleCheckById: accountId,
        vehicleCheckConfirmedAt: at,
        vehicleCheckScope: {
            aggregate_confirmation: true,
            vehicle_ids: vehicleIds,
        },
    });
    if (evaluation.students.length) {
        const evidence = [];
        const items = [];
        for (const student of evaluation.students) {
            const itemId = randomUUID();
            items.push({
                id: itemId,
                schoolId,
                reconciliationId: check.id,
                studentId: student.studentId,
                tripPassengerId: student.tripPassengerId,
                result: "RECONCILED",
            });
            for (const row of student.evidence) {
                if (!row.attendanceEventId) {
                    invalidCompletionContext();
                }
                evidence.push({
                    schoolId,
                    itemId,
                    attendanceEventId: row.attendanceEventId,
                });
            }
        }
        if (
            items.length !== evaluation.summary.reconciledCount ||
            evidence.length !== 2 * items.length ||
            (await repository.createItems(db, items)).count !== items.length ||
            (await repository.createEvidence(db, evidence)).count !==
                evidence.length
        ) {
            invalidCompletionContext();
        }
    }
    return check.id;
}

export const reconciliationService = {
    async get(actor: Principal, id: string, query: unknown) {
        const reader = requireSchoolRoles(actor, ["DRIVER", "SCHOOL_ADMIN"]);
        reconciliationQuery.parse(query);
        return transaction(async (db) => {
            const trip = await tripRepository.find(reader.schoolId, id, db);
            if (!trip) {
                throw new NotFoundError("Trip not found");
            }
            await requireTripReader(db, reader);
            const at = new Date();
            await authorizeTripDriver(db, reader, trip, at);
            if (trip.status === "COMPLETED") {
                return savedReceipt(db, trip);
            }
            const startedAt = openStart(trip, at);
            const { assignment, vehiclesToCheck, evaluation } = await evaluate(
                db,
                trip,
                startedAt,
                at,
            );
            const byId = new Map(
                evaluation.students.map((student) => [
                    student.studentId,
                    student,
                ]),
            );
            const labels = await repository.students(db, trip.schoolId, [
                ...byId.keys(),
            ]);
            if (labels.length !== byId.size) {
                invalidCompletionContext();
            }
            return {
                trip: {
                    id: trip.id,
                    serviceDate: dateText(trip.serviceDate),
                    direction: trip.direction,
                    status: "OPEN",
                    dataVersion: trip.dataVersion,
                    startedAt,
                },
                assignment: {
                    id: assignment.id,
                    driverId: assignment.driverId,
                    vehicleId: assignment.vehicleId,
                },
                vehiclesToCheck,
                summary: evaluation.summary,
                students: labels.map((label) => {
                    const row = byId.get(label.id)!;
                    return {
                        student: {
                            id: label.id,
                            code: label.studentCode,
                            name: label.fullName,
                        },
                        tripPassengerId: row.tripPassengerId,
                        attendanceStatus: row.attendanceStatus,
                        movements: row.movements,
                        blockingCode: row.blockingCode,
                    };
                }),
            };
        }, "RepeatableRead");
    },
    async complete(
        actor: Principal,
        id: string,
        body: unknown,
        metadata: RequestMetadata = {},
    ) {
        const driver = requireSchoolRoles(actor, ["DRIVER"]);
        const input = tripCompletionBody.parse(body);
        return manifestTransaction(async (db) => {
            const trip = await lockManifestTrip(db, driver.schoolId, id);
            await requireActiveDriver(db, driver);
            const at = new Date();
            const profile = await authorizeTripDriver(db, driver, trip, at);
            const startedAt = openStart(trip, at);
            if (trip.dataVersion !== input.expectedDataVersion) {
                versionConflict();
            }
            const { assignment, session, vehiclesToCheck, facts, evaluation } =
                await evaluate(db, trip, startedAt, at);
            if (
                assignment.driverId !== profile?.id ||
                assignment.id !== input.expectedAssignmentId ||
                session.sourceAccountId !== driver.accountId
            ) {
                invalidCompletionContext();
            }
            requireReconciled(evaluation);
            requireClosingInstant(at, assignment, session, facts);

            const vehicleIds = vehiclesToCheck.map((vehicle) => vehicle.id);
            const checkId = await persistCheck(
                db,
                trip,
                driver.accountId,
                at,
                vehicleIds,
                evaluation,
            );
            const { schoolId } = trip;
            if (
                (await repository.endSession(db, schoolId, session, at))
                    .count !== 1 ||
                (
                    await repository.endAssignment(
                        db,
                        schoolId,
                        trip.id,
                        assignment,
                        at,
                    )
                ).count !== 1
            ) {
                invalidCompletionContext();
            }
            if (
                (await repository.complete(db, trip, startedAt, checkId, at))
                    .count !== 1
            ) {
                versionConflict();
            }

            const dataVersion = trip.dataVersion + 1;
            const { reconciledCount } = evaluation.summary;
            await recordAudit(
                db,
                driver,
                {
                    action: "trip.completed",
                    subjectKind: "TRIP",
                    subjectReference: trip.id,
                    before: {
                        status: trip.status,
                        dataVersion: trip.dataVersion,
                    },
                    after: {
                        status: "COMPLETED",
                        dataVersion,
                        completedAt: at,
                        reconciliationId: checkId,
                        assignmentId: assignment.id,
                        trackingSessionId: session.id,
                        reconciledCount,
                    },
                },
                metadata,
            );
            return receipt(trip, at, dataVersion, {
                id: checkId,
                evaluatedDataVersion: trip.dataVersion,
                reconciledCount,
                vehicleCheckConfirmedAt: at,
                vehicleIds,
            });
        });
    },
};
