import { authorizeTripDriver } from "./trip-access.service";
import { attendanceRepository } from "./attendance.repository";
import { projectAttendance, type AttendanceFact } from "./attendance.policy";
import { Prisma } from "@prisma/client";
import type { TripPassenger, TripStop } from "@prisma/client";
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
import {
    requireSchoolAdmin,
    requireSchoolRoles,
    type Principal,
} from "../../../http/principal";
import { dateText } from "../../../utils/school-time";
import {
    listEffectiveRouteAssignments,
    requireApprovedRoute,
    stopSnapshotSchema,
} from "../../planning/route-plans";
import { requireVehicle } from "../../records/vehicles";
import { requireStudent } from "../../records/students";
import { recordAudit, type RequestMetadata } from "../../system/audit";
import { manifestRegenerationBody } from "./manifest.contracts";
import { manifestRepository as repository } from "./manifest.repository";
import { tripRepository } from "./trip.repository";

type Trip = NonNullable<Awaited<ReturnType<typeof tripRepository.find>>>;

export async function manifestTransaction<T>(
    work: (db: Database) => Promise<T>,
): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await transaction(work, "Serializable");
        } catch (error) {
            const meta =
                error instanceof Prisma.PrismaClientKnownRequestError
                    ? error.meta
                    : undefined;
            // Raw row locks report SQLSTATE 40001/40P01 as P2010; ORM writes
            // report the same retryable transaction failures as P2034.
            const adapterError = meta?.driverAdapterError as
                { cause?: { originalCode?: string } } | undefined;
            const rawStates = [meta?.code, adapterError?.cause?.originalCode];
            // At COMMIT the pg adapter can expose its error directly instead
            // of wrapping it in P2034/P2010. PostgreSQL has rolled back the
            // transaction, so retry the entire callback just as for ORM errors.
            const commitCause =
                error instanceof Error && error.name === "DriverAdapterError"
                    ? (error as Error & { cause?: { originalCode?: string } })
                          .cause
                    : undefined;
            const retryable =
                commitCause?.originalCode === "40001" ||
                commitCause?.originalCode === "40P01" ||
                (error instanceof Prisma.PrismaClientKnownRequestError &&
                    (error.code === "P2034" ||
                        (error.code === "P2010" &&
                            rawStates.some(
                                (state) =>
                                    state === "40001" || state === "40P01",
                            ))));
            if (!retryable) {
                throw error;
            }
            if (attempt === 3) {
                throw new ConflictError(
                    "Assignments or trip changed concurrently; reload and retry",
                    "MANIFEST_CONCURRENT_CHANGE",
                );
            }
        }
    }
}

export function requirePlannedTrip(trip: Trip, expectedDataVersion: number) {
    if (trip.status !== "PLANNED" || trip.startedAt !== null) {
        throw new ConflictError(
            "Only never-started planned trips can be changed",
            "TRIP_NOT_PLANNED",
        );
    }
    if (trip.dataVersion !== expectedDataVersion) {
        throw new ConflictError(
            "Trip changed; reload before continuing",
            "TRIP_VERSION_CONFLICT",
        );
    }
}

export async function lockManifestTrip(
    db: Database,
    schoolId: string,
    id: string,
) {
    await repository.lock(db, schoolId, id);
    const trip = await tripRepository.find(schoolId, id, db);
    if (!trip) {
        throw new NotFoundError("Trip not found");
    }
    return trip;
}

export function manifestChangeInstant(
    rows: { effectiveFrom: Date; effectiveTo: Date | null }[],
) {
    return new Date(
        rows.reduce(
            (time, row) =>
                Math.max(
                    time,
                    row.effectiveFrom.getTime() + 1,
                    row.effectiveTo ? row.effectiveTo.getTime() + 1 : time,
                ),
            Date.now(),
        ),
    );
}

export async function requireNoManifestOperationalChanges(
    db: Database,
    trip: Trip,
    allowPreTripOverlays = false,
) {
    if (
        allowPreTripOverlays &&
        (await repository.onlyPreTripOverlays(db, trip.schoolId, trip.id))
    ) {
        return;
    }
    if (await repository.operationalChanges(db, trip.schoolId, trip.id)) {
        throw new ConflictError(
            "This manifest has operational changes requiring their own reconciliation",
            "MANIFEST_HAS_OPERATIONAL_CHANGES",
        );
    }
}

async function tripBasis(db: Database, trip: Trip) {
    const schedule = await repository.basis(db, trip.schoolId, trip.scheduleId);
    if (!schedule || schedule.direction !== trip.direction) {
        throw new ConflictError(
            "Trip schedule context is inconsistent",
            "MANIFEST_SOURCE_INVALID",
        );
    }
    try {
        return {
            schedule,
            ...(await requireApprovedRoute(
                trip.schoolId,
                schedule.routeId,
                db,
            )),
        };
    } catch (error) {
        if (error instanceof ConflictError) {
            throw new ConflictError(
                "Trip route no longer has an approved basis",
                "MANIFEST_SOURCE_INVALID",
            );
        }
        throw error;
    }
}

export async function requireManifestCapacity(
    db: Database,
    trip: Trip,
    count: number,
    vehicleId = trip.initialVehicleId,
) {
    const { route } = await tripBasis(db, trip);
    if (!vehicleId) {
        throw new ConflictError(
            "Trip requires a selected vehicle",
            "MANIFEST_SOURCE_INVALID",
        );
    }
    const vehicle = await requireVehicle(
        trip.schoolId,
        vehicleId,
        db,
        true,
    ).catch((error: unknown) => {
        if (error instanceof ValidationError) {
            throw new ConflictError(
                "The selected trip vehicle is no longer eligible",
                "MANIFEST_SOURCE_INVALID",
            );
        }
        throw error;
    });
    if (count > Math.min(route.capacitySnapshot, vehicle.studentCapacity)) {
        throw new ConflictError(
            "Passenger count exceeds the selected trip vehicle or approved route capacity",
            "MANIFEST_CAPACITY_EXCEEDED",
        );
    }
}

async function readSaved(db: Database, trip: Trip) {
    const passengers = await repository.passengers(db, trip.schoolId, trip.id);
    const events = await attendanceRepository.history(
        db,
        trip.schoolId,
        trip.id,
    );
    const attendance = new Map<string, AttendanceFact[]>();
    for (const event of events) {
        const values = attendance.get(event.studentId) ?? [];
        values.push(event);
        attendance.set(event.studentId, values);
    }
    const views = passengers.map((row) => {
        const student = row.studentIdRef,
            stop = row.tripStopIdRef;
        const snapshot = stopSnapshotSchema.parse(stop.stopSnapshot);
        const history = projectAttendance(attendance.get(student.id) ?? []);
        const lateAbsenceApproved =
            trip.startedAt !== null &&
            row.disposition === "ABSENT_APPROVED" &&
            row.absenceRequestId !== null &&
            row.effectiveFrom > trip.startedAt;
        return {
            id: row.id,
            student: {
                id: student.id,
                code: student.studentCode,
                name: student.fullName,
            },
            stop: { id: stop.stopId, code: snapshot.code, name: snapshot.name },
            registrationDayId: row.registrationDayId,
            plannedPassengerId: row.plannedPassengerId,
            tripStopId: stop.id,
            versionNo: row.versionNo,
            disposition: row.disposition,
            lateAbsenceApproved,
            sequenceNo: stop.sequenceNo,
            plannedAt: stop.plannedAt,
            attendance: history.attendance,
            attendanceStatus: history.status,
        };
    });
    views.sort(
        (a, b) =>
            a.sequenceNo - b.sequenceNo ||
            a.student.code.localeCompare(b.student.code) ||
            a.id.localeCompare(b.id),
    );
    return {
        trip: {
            id: trip.id,
            serviceDate: dateText(trip.serviceDate),
            direction: trip.direction,
            status: trip.status,
            completedAt: trip.completedAt,
            cancellationReason: trip.cancellationReason,
            dataVersion: trip.dataVersion,
            passengerManifestPrepared:
                trip.passengerManifestPreparedAt !== null,
            passengerManifestPreparedAt: trip.passengerManifestPreparedAt,
        },
        passengers: views,
    };
}

// Shared by initial creation, explicit regeneration, and BL-017 immediately before start.
// The caller owns the Serializable transaction; this function never commits it.
export async function prepareTripManifest(
    db: Database,
    actor: Principal,
    tripId: string,
    options: {
        expectedDataVersion: number;
        initial?: boolean;
        reason?: string;
        allowAppliedAbsences?: boolean;
        preserveAppliedAbsences?: boolean;
    },
    metadata: RequestMetadata = {},
) {
    const { schoolId } = requireSchoolRoles(actor, ["SCHOOL_ADMIN", "DRIVER"]);
    await requireSerializableTransaction(db);
    const trip = await lockManifestTrip(db, schoolId, tripId);
    requirePlannedTrip(trip, options.expectedDataVersion);
    await authorizeTripDriver(db, actor, trip);
    const preserveOverlays =
        (options.allowAppliedAbsences || options.preserveAppliedAbsences) &&
        (await repository.onlyPreTripOverlays(db, schoolId, tripId));
    if (!preserveOverlays) {
        await requireNoManifestOperationalChanges(db, trip);
    }
    const { schedule } = await tripBasis(db, trip);
    const assignments = await listEffectiveRouteAssignments(
        schoolId,
        {
            routeId: schedule.routeId,
            serviceDate: dateText(trip.serviceDate),
            direction: trip.direction as "PICKUP" | "DROPOFF",
        },
        db,
    );
    const history = await repository.history(db, schoolId, trip.id);
    const current = history.filter((row) => !row.effectiveTo);
    const movedOut = await repository.movedOutRegistrationDayIds(
        db,
        schoolId,
        trip.id,
        assignments.map((a) => a.registrationDayId),
    );
    const activeByDay = new Map(
        current.map((row) => [row.registrationDayId, row]),
    );
    const resolveActiveStop = (tripStopId: string) => {
        const direct = trip.stops.find((stop) => stop.id === tripStopId);
        if (direct) {
            return direct;
        }
        const historical = trip.stopHistory.find(
            (stop) => stop.id === tripStopId,
        );
        return historical
            ? trip.stops.find(
                  (stop) => stop.logicalStopKey === historical.logicalStopKey,
              )
            : undefined;
    };
    const targets: {
        studentId: string;
        registrationDayId: string;
        plannedPassengerId: string | null;
        tripStopId: string;
        stopChangeRequestId: string | null;
    }[] = [];
    for (const assignment of assignments) {
        if (movedOut.has(assignment.registrationDayId)) {
            continue;
        }
        const existingOverlay = preserveOverlays
            ? activeByDay.get(assignment.registrationDayId)
            : undefined;
        if (
            existingOverlay &&
            existingOverlay.stopChangeRequestId &&
            trip.stops.some((stop) => stop.id === existingOverlay.tripStopId)
        ) {
            targets.push({
                studentId: assignment.studentId,
                registrationDayId: assignment.registrationDayId,
                plannedPassengerId:
                    existingOverlay.plannedPassengerId === null
                        ? null
                        : assignment.plannedPassengerId,
                tripStopId: existingOverlay.tripStopId,
                stopChangeRequestId: existingOverlay.stopChangeRequestId,
            });
            continue;
        }
        // If this student had an approved same-trip stop change on this trip before
        // moving to another trip that was later cancelled, restore that stop and
        // its stop-change binding instead of falling back to the original stop.
        const closedOverlay =
            !existingOverlay && preserveOverlays
                ? history.find(
                      (row) =>
                          row.effectiveTo !== null &&
                          row.studentId === assignment.studentId &&
                          row.registrationDayId ===
                              assignment.registrationDayId &&
                          row.stopChangeRequestId !== null &&
                          row.disposition === "EXPECTED",
                  )
                : undefined;
        const closedOverlayStop = closedOverlay
            ? resolveActiveStop(closedOverlay.tripStopId)
            : undefined;
        if (closedOverlay && closedOverlayStop) {
            targets.push({
                studentId: assignment.studentId,
                registrationDayId: assignment.registrationDayId,
                plannedPassengerId:
                    closedOverlay.plannedPassengerId === null
                        ? null
                        : assignment.plannedPassengerId,
                tripStopId: closedOverlayStop.id,
                stopChangeRequestId: closedOverlay.stopChangeRequestId,
            });
            continue;
        }
        const stops = trip.stops.filter(
            (stop) =>
                stop.plannedStopId === assignment.plannedStopId &&
                stop.stopId === assignment.approvedStopId,
        );
        if (stops.length !== 1) {
            throw new ConflictError(
                "Assignment cannot map to exactly one current trip stop",
                "MANIFEST_STOP_MISMATCH",
            );
        }
        targets.push({
            studentId: assignment.studentId,
            registrationDayId: assignment.registrationDayId,
            plannedPassengerId: assignment.plannedPassengerId,
            tripStopId: stops[0]!.id,
            stopChangeRequestId: null,
        });
    }
    if (preserveOverlays) {
        const requireActiveOverlayStudent = async (studentId: string) => {
            const student = await requireStudent(schoolId, studentId, db).catch(
                (error: unknown) => {
                    if (error instanceof NotFoundError) {
                        return null;
                    }
                    throw error;
                },
            );
            if (!student || student.status !== "ACTIVE") {
                throw new ConflictError(
                    "Student is no longer active for stop-change passenger",
                    "MANIFEST_SOURCE_INVALID",
                );
            }
        };
        for (const row of current) {
            if (
                row.plannedPassengerId === null &&
                row.stopChangeRequestId !== null &&
                !targets.some(
                    (target) =>
                        target.registrationDayId === row.registrationDayId,
                )
            ) {
                if (!trip.stops.some((stop) => stop.id === row.tripStopId)) {
                    throw new ConflictError(
                        "Stop-change passenger references an inactive trip stop",
                        "MANIFEST_STOP_MISMATCH",
                    );
                }
                await requireActiveOverlayStudent(row.studentId);
                targets.push({
                    studentId: row.studentId,
                    registrationDayId: row.registrationDayId,
                    plannedPassengerId: null,
                    tripStopId: row.tripStopId,
                    stopChangeRequestId: row.stopChangeRequestId,
                });
            }
        }
        // Chained cross-trip move recovery (T1 -> T2 -> T3, then T3 cancelled):
        // if T2 has a closed non-planned overlay row whose receiving trip was
        // cancelled and no other non-cancelled trip currently holds that day,
        // allow T2 to restore the closed overlay without duplicating across trips.
        const latestClosedByDay = new Map<string, TripPassenger>();
        for (const row of history) {
            if (
                row.effectiveTo !== null &&
                row.plannedPassengerId === null &&
                row.stopChangeRequestId !== null &&
                row.disposition === "EXPECTED" &&
                !activeByDay.has(row.registrationDayId) &&
                !targets.some(
                    (target) =>
                        target.registrationDayId === row.registrationDayId,
                ) &&
                !latestClosedByDay.has(row.registrationDayId)
            ) {
                latestClosedByDay.set(row.registrationDayId, row);
            }
        }
        if (latestClosedByDay.size > 0) {
            const candidateDayIds = [...latestClosedByDay.keys()];
            const [activeElsewhere, cancelledElsewhere, supersededElsewhere] =
                await Promise.all([
                    repository.activeRegistrationDayIdsOnOtherTrips(
                        db,
                        schoolId,
                        trip.id,
                        candidateDayIds,
                    ),
                    repository.cancelledMoveOutRegistrationDayIds(
                        db,
                        schoolId,
                        trip.id,
                        candidateDayIds,
                    ),
                    repository.supersededCancelledRecoveryDayIds(
                        db,
                        schoolId,
                        trip.id,
                        candidateDayIds,
                    ),
                ]);
            for (const [dayId, closedRow] of latestClosedByDay) {
                if (
                    activeElsewhere.has(dayId) ||
                    !cancelledElsewhere.has(dayId) ||
                    supersededElsewhere.has(dayId)
                ) {
                    continue;
                }
                const activeStop = resolveActiveStop(closedRow.tripStopId);
                if (!activeStop) {
                    continue;
                }
                await requireActiveOverlayStudent(closedRow.studentId);
                targets.push({
                    studentId: closedRow.studentId,
                    registrationDayId: closedRow.registrationDayId,
                    plannedPassengerId: null,
                    tripStopId: activeStop.id,
                    stopChangeRequestId: closedRow.stopChangeRequestId,
                });
            }
        }
    }
    await requireManifestCapacity(db, trip, targets.length);
    const same = (row: TripPassenger, target: (typeof targets)[number]) =>
        row.studentId === target.studentId &&
        row.registrationDayId === target.registrationDayId &&
        row.plannedPassengerId === target.plannedPassengerId &&
        row.tripStopId === target.tripStopId &&
        row.stopChangeRequestId === target.stopChangeRequestId &&
        (row.disposition === "EXPECTED" ||
            (preserveOverlays &&
                row.disposition === "ABSENT_APPROVED" &&
                !!row.absenceRequestId));
    const removed = current.filter(
        (row) => !targets.some((target) => same(row, target)),
    );
    const added = targets.filter(
        (target) => !current.some((row) => same(row, target)),
    );
    const cancelledMoveOuts =
        preserveOverlays && !options.preserveAppliedAbsences && added.length
            ? await repository.cancelledMoveOutRegistrationDayIds(
                  db,
                  schoolId,
                  trip.id,
                  added.map((target) => target.registrationDayId),
              )
            : new Set<string>();
    const isCancelledMoveRestore = (target: (typeof targets)[number]) =>
        cancelledMoveOuts.has(target.registrationDayId) &&
        history.some(
            (row) =>
                row.studentId === target.studentId &&
                row.registrationDayId === target.registrationDayId &&
                row.effectiveTo !== null,
        );
    const unexpectedAdded = added.filter(
        (target) => !isCancelledMoveRestore(target),
    );
    if (
        preserveOverlays &&
        !options.preserveAppliedAbsences &&
        (removed.length || unexpectedAdded.length)
    ) {
        throw new ConflictError(
            "Assignments changed after an operational overlay was applied",
            "MANIFEST_HAS_OPERATIONAL_CHANGES",
        );
    }
    if (trip.passengerManifestPreparedAt && !removed.length && !added.length) {
        return readSaved(db, trip);
    }
    const at = manifestChangeInstant(history);
    for (const row of removed) {
        await repository.close(db, schoolId, trip.id, row.id, at);
    }
    const addedIds: string[] = [];
    for (const target of added) {
        const previous = history.find(
            (row) => row.studentId === target.studentId,
        );
        const absence = preserveOverlays
            ? history.find(
                  (row) =>
                      row.studentId === target.studentId &&
                      row.registrationDayId === target.registrationDayId &&
                      row.disposition === "ABSENT_APPROVED" &&
                      row.absenceRequestId,
              )
            : undefined;
        if (
            preserveOverlays &&
            !absence &&
            history.some(
                (row) =>
                    row.studentId === target.studentId && row.absenceRequestId,
            )
        ) {
            throw new ConflictError(
                "The student's absence belongs to a different registration day; review the assignment",
                "MANIFEST_HAS_OPERATIONAL_CHANGES",
            );
        }
        const row = await repository.create(db, {
            schoolId,
            tripId: trip.id,
            studentId: target.studentId,
            registrationDayId: target.registrationDayId,
            plannedPassengerId: target.plannedPassengerId,
            tripStopId: target.tripStopId,
            versionNo: (previous?.versionNo ?? 0) + 1,
            previousPassengerId: previous?.id,
            disposition: absence ? "ABSENT_APPROVED" : "EXPECTED",
            absenceRequestId: absence?.absenceRequestId,
            stopChangeRequestId: target.stopChangeRequestId,
            effectiveFrom: at,
            changedById: actor.accountId,
            changeReason: isCancelledMoveRestore(target)
                ? (options.reason ??
                  "Restored after receiving trip cancellation")
                : options.reason,
        });
        addedIds.push(row.id);
    }
    const result = await repository.mark(
        db,
        schoolId,
        trip.id,
        trip.dataVersion,
        at,
        options.initial === true,
    );
    if (result.count !== 1) {
        throw new ConflictError(
            "Trip changed; reload before continuing",
            "TRIP_VERSION_CONFLICT",
        );
    }
    await recordAudit(
        db,
        actor,
        {
            action: trip.passengerManifestPreparedAt
                ? "trip.manifest_regenerated"
                : "trip.manifest_prepared",
            subjectKind: "TRIP",
            subjectReference: trip.id,
            reason: options.reason,
            before: {
                dataVersion: trip.dataVersion,
                passengerCount: current.length,
            },
            after: {
                dataVersion: trip.dataVersion + (options.initial ? 0 : 1),
                passengerCount: targets.length,
                addedPassengerIds: addedIds,
                closedPassengerIds: removed.map((row) => row.id),
                plannedPassengerIds: targets.map(
                    (row) => row.plannedPassengerId,
                ),
                registrationDayIds: targets.map((row) => row.registrationDayId),
            },
        },
        metadata,
    );
    return readSaved(db, (await tripRepository.find(schoolId, trip.id, db))!);
}

export async function rebindManifestStops(
    db: Database,
    actor: Principal,
    trip: Trip,
    replacements: Map<string, TripStop>,
    at: Date,
    history: TripPassenger[],
) {
    for (const row of history.filter((item) => !item.effectiveTo)) {
        const stop = replacements.get(row.tripStopId);
        if (!stop) {
            throw new ConflictError(
                "Passenger references an unexpected trip stop",
                "MANIFEST_STOP_MISMATCH",
            );
        }
        await repository.close(db, trip.schoolId, trip.id, row.id, at);
        await repository.create(db, {
            schoolId: row.schoolId,
            tripId: row.tripId,
            studentId: row.studentId,
            registrationDayId: row.registrationDayId,
            plannedPassengerId: row.plannedPassengerId,
            tripStopId: stop.id,
            versionNo: row.versionNo + 1,
            previousPassengerId: row.id,
            disposition: row.disposition,
            absenceRequestId: row.absenceRequestId,
            stopChangeRequestId: row.stopChangeRequestId,
            effectiveFrom: at,
            changedById: actor.accountId,
            changeReason: "Preparation start time changed",
        });
    }
}

export const manifestService = {
    async get(actor: Principal, id: string) {
        const { schoolId } = requireSchoolRoles(actor, [
            "SCHOOL_ADMIN",
            "DRIVER",
        ]);
        return transaction(async (db) => {
            const trip = await tripRepository.find(schoolId, id, db);
            if (!trip) {
                throw new NotFoundError("Trip not found");
            }
            await authorizeTripDriver(db, actor, trip);
            return readSaved(db, trip);
        }, "RepeatableRead");
    },
    async regenerate(
        actor: Principal,
        id: string,
        input: unknown,
        metadata: RequestMetadata,
    ) {
        requireSchoolAdmin(actor);
        const options = manifestRegenerationBody.parse(input);
        return manifestTransaction((db) =>
            prepareTripManifest(db, actor, id, options, metadata),
        );
    },
};
