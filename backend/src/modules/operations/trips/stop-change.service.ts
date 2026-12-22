import { randomUUID } from "node:crypto";
import { transaction, type Database } from "../../../config/database";
import {
    AuthorizationError,
    ConflictError,
    NotFoundError,
    ServiceUnavailableError,
    ValidationError,
} from "../../../errors/http-errors";
import { pageResult } from "../../../http/contracts/pagination";
import {
    requireSchoolAdmin,
    requireSchoolRoles,
    type Principal,
} from "../../../http/principal";
import { dateText } from "../../../utils/school-time";
import { requireActiveStops } from "../../planning/stops";
import { lockStudent, requireGuardianAccess } from "../../records/students";
import { recordAudit, type RequestMetadata } from "../../system/audit";
import { publishStopChangeNotification } from "../../system/notifications";
import { requireTripAssignmentAvailability } from "./assignment-availability.service";
import {
    lockManifestTrip,
    manifestChangeInstant,
    manifestTransaction,
    requireManifestCapacity,
} from "./manifest.service";
import {
    stopChangeApproveBody,
    stopChangeBody,
    stopChangeContextQuery,
    stopChangeListQuery,
    stopChangeRejectBody,
} from "./stop-change.contracts";
import {
    stopChangeRepository as repository,
    StopChangePendingCollision,
    StopChangeRequestIdCollision,
    type StopChangeDetailRow,
} from "./stop-change.repository";
import { requireTripReader } from "./trip-access.service";
import { tripRepository } from "./trip.repository";
import { checkTripPolicy, requireSchoolTimezone } from "./trip.service";

function cutoffMinutes(): number {
    const raw = process.env.STOP_CHANGE_CUTOFF_MINUTES;
    if (raw === undefined) {
        return 0;
    }
    const parsed = Number(raw);
    if (
        !/^[1-9][0-9]*$/.test(raw) ||
        !Number.isSafeInteger(parsed) ||
        parsed > Math.floor(Number.MAX_SAFE_INTEGER / 60_000)
    ) {
        throw new ServiceUnavailableError(
            "Stop-change cutoff configuration is invalid",
        );
    }
    return parsed;
}

function isPastCutoff(plannedStartAt: Date, at: Date): boolean {
    const minutes = cutoffMinutes();
    if (minutes <= 0) {
        return false;
    }
    return at.getTime() > plannedStartAt.getTime() - minutes * 60_000;
}

function assertDirectionStop(
    stop: { kind: string; allowsPickup: boolean; allowsDropoff: boolean },
    direction: string,
) {
    if (stop.kind !== "SERVICE_POINT") {
        throw new ValidationError(
            "Requested stop must be an active service point",
        );
    }
    if (direction === "PICKUP" && !stop.allowsPickup) {
        throw new ValidationError("Requested stop does not support pickup");
    }
    if (direction === "DROPOFF" && !stop.allowsDropoff) {
        throw new ValidationError("Requested stop does not support dropoff");
    }
}

function presentBase(row: StopChangeDetailRow) {
    const day = row.registrationDayIdRef;
    const student = day.registrationIdRef.studentIdRef;
    return {
        id: row.id,
        tripId: row.tripId,
        registrationDayId: row.registrationDayId,
        student: {
            id: student.id,
            code: student.studentCode,
            name: student.fullName,
        },
        serviceDate: dateText(day.serviceDate),
        direction: day.direction as "PICKUP" | "DROPOFF",
        fromStop: row.fromStopIdRef,
        requestedStop: row.requestedStopIdRef,
        status: row.status as "PENDING" | "APPROVED" | "REJECTED",
        reason: row.reason,
        submittedAt: row.submittedAt,
        reviewedAt: row.reviewedAt,
        reviewNote: row.reviewNote,
        appliedAt: row.appliedAt,
    };
}

async function presentCoordinator(
    db: Database,
    schoolId: string,
    row: StopChangeDetailRow,
    at: Date,
) {
    const trip = row.tripIdRef;
    const day = row.registrationDayIdRef;
    const studentId = day.registrationIdRef.studentIdRef.id;
    const passenger = trip
        ? await repository.currentPassenger(db, schoolId, trip.id, studentId)
        : null;
    const stopAlreadyOnTrip = Boolean(
        trip?.TripStopByTripId.some((s) => s.stopId === row.requestedStopId),
    );
    const candidateRows =
        row.status === "PENDING"
            ? await repository.candidateTripsServingStop(
                  db,
                  schoolId,
                  day.serviceDate,
                  day.direction,
                  row.requestedStopId,
                  trip?.id ?? null,
              )
            : [];
    const candidateTrips = candidateRows.flatMap((item) => {
        const matchStop = item.TripStopByTripId[0];
        if (!matchStop) {
            return [];
        }
        const routeCap = item.scheduleIdRef.routeIdRef.capacitySnapshot;
        const vehicleCap = item.initialVehicleIdRef?.studentCapacity ?? 0;
        const effectiveCapacity = Math.min(routeCap, vehicleCap);
        const currentPassengerCount = item._count.TripPassengerByTripId;
        return [
            {
                id: item.id,
                plannedStartAt: item.plannedStartAt,
                dataVersion: item.dataVersion,
                routeCode: item.scheduleIdRef.routeIdRef.routeCode,
                routeLabel: item.scheduleIdRef.routeIdRef.label,
                tripStopId: matchStop.id,
                sequenceNo: matchStop.sequenceNo,
                plannedAt: matchStop.plannedAt,
                currentPassengerCount,
                effectiveCapacity,
                hasCapacity: currentPassengerCount + 1 <= effectiveCapacity,
            },
        ];
    });

    let blockingReason: string | null = null;
    if (row.status !== "PENDING") {
        blockingReason = "STOP_CHANGE_ALREADY_REVIEWED";
    } else if (
        !trip ||
        trip.status !== "PLANNED" ||
        trip.startedAt !== null ||
        !trip.passengerManifestPreparedAt ||
        isPastCutoff(trip.plannedStartAt, at)
    ) {
        blockingReason = "STOP_CHANGE_TRIP_NOT_PLANNED";
    } else if (
        day.registrationIdRef.studentIdRef.status !== "ACTIVE" ||
        day.registrationIdRef.studentIdRef.deletedAt
    ) {
        blockingReason = "STOP_CHANGE_STUDENT_ABSENT";
    } else if (
        !passenger ||
        passenger.registrationDayId !== row.registrationDayId ||
        passenger.disposition !== "EXPECTED" ||
        passenger.absenceRequestId !== null
    ) {
        blockingReason = "STOP_CHANGE_STUDENT_ABSENT";
    } else if (passenger.tripStopIdRef.stopId !== row.fromStopId) {
        blockingReason = "MANIFEST_HAS_OPERATIONAL_CHANGES";
    }

    return {
        submittedBy: row.submittedByIdRef,
        reviewedBy: row.reviewedByIdRef,
        trip: trip
            ? {
                  id: trip.id,
                  serviceDate: dateText(trip.serviceDate),
                  direction: trip.direction as "PICKUP" | "DROPOFF",
                  status: trip.status as
                      "PLANNED" | "OPEN" | "COMPLETED" | "CANCELLED",
                  plannedStartAt: trip.plannedStartAt,
                  dataVersion: trip.dataVersion,
                  routeCode: trip.scheduleIdRef.routeIdRef.routeCode,
                  routeLabel: trip.scheduleIdRef.routeIdRef.label,
              }
            : null,
        currentStop: passenger?.tripStopIdRef.stopIdRef ?? null,
        stopAlreadyOnTrip,
        canApprove: blockingReason === null,
        blockingReason,
        candidateTrips,
    };
}

type StopChangeCandidate = Awaited<
    ReturnType<typeof repository.candidates>
>[number];

function noEligibleTrip() {
    return new ConflictError(
        "No unique prepared trip exists for this student, date and direction",
        "STOP_CHANGE_NO_ELIGIBLE_TRIP",
    );
}

function requireStopChangeEligibility(
    trip: StopChangeCandidate["tripIdRef"],
    passenger: StopChangeCandidate,
    at: Date,
) {
    if (!trip.passengerManifestPreparedAt) {
        throw noEligibleTrip();
    }
    if (
        trip.status !== "PLANNED" ||
        trip.startedAt !== null ||
        isPastCutoff(trip.plannedStartAt, at)
    ) {
        throw new ConflictError(
            "Stop changes can only be submitted before the planned trip starts",
            "STOP_CHANGE_TRIP_NOT_PLANNED",
        );
    }
    if (
        passenger.disposition !== "EXPECTED" ||
        passenger.absenceRequestId !== null
    ) {
        throw new ConflictError(
            "Student is not expected on this trip",
            "STOP_CHANGE_STUDENT_ABSENT",
        );
    }
}

export async function readStopChangeContext(actor: Principal, input: unknown) {
    const parent = requireSchoolRoles(actor, ["PARENT"]);
    const { studentId, serviceDate, direction } =
        stopChangeContextQuery.parse(input);
    return transaction(async (db) => {
        await requireTripReader(db, parent);
        await requireGuardianAccess(
            parent.schoolId,
            studentId,
            parent.accountId,
            {
                requireRequestPermission: true,
            },
            db,
        );
        const matches = await repository.candidates(
            db,
            parent.schoolId,
            studentId,
            new Date(serviceDate + "T00:00:00Z"),
            direction,
        );
        if (matches.length !== 1) {
            throw noEligibleTrip();
        }
        const passenger = matches[0]!;
        const trip = passenger.tripIdRef;
        requireStopChangeEligibility(trip, passenger, new Date());
        return {
            tripId: trip.id,
            plannedStartAt: trip.plannedStartAt,
            currentStop: passenger.tripStopIdRef.stopIdRef,
        };
    }, "RepeatableRead");
}

export async function submitStopChange(
    actor: Principal,
    input: unknown,
    metadata: RequestMetadata = {},
) {
    const parent = requireSchoolRoles(actor, ["PARENT"]);
    const data = stopChangeBody.parse(input);
    const date = new Date(data.serviceDate + "T00:00:00Z");

    function requestIdConflict() {
        return new ConflictError(
            "Stop-change request ID is already in use",
            "STOP_CHANGE_REQUEST_ID_CONFLICT",
        );
    }

    async function replaySubmission(db: Database) {
        if (!data.requestId) {
            return;
        }
        const saved = await repository.detail(
            db,
            parent.schoolId,
            data.requestId,
        );
        if (!saved) {
            return;
        }
        const day = saved.registrationDayIdRef;
        if (
            saved.submittedById !== parent.accountId ||
            day.registrationIdRef.studentId !== data.studentId ||
            dateText(day.serviceDate) !== data.serviceDate ||
            day.direction !== data.direction ||
            saved.requestedStopId !== data.requestedStopId ||
            saved.reason !== (data.reason ?? null)
        ) {
            throw requestIdConflict();
        }
        return { created: false, data: presentBase(saved) };
    }

    const run = () =>
        manifestTransaction(async (db) => {
            await requireTripReader(db, parent);
            await lockStudent(db, parent.schoolId, data.studentId);
            await requireGuardianAccess(
                parent.schoolId,
                data.studentId,
                parent.accountId,
                { requireRequestPermission: true },
                db,
            );
            const replay = await replaySubmission(db);
            if (replay) {
                return replay;
            }
            // Resolve an identical pending request before new-request eligibility checks so
            // retries still recover even if the trip later starts or passes cutoff.
            const earlyPending =
                await repository.pendingForStudentDateDirection(
                    db,
                    parent.schoolId,
                    data.studentId,
                    date,
                    data.direction,
                );
            if (earlyPending) {
                if (
                    !data.requestId &&
                    earlyPending.requestedStopId === data.requestedStopId &&
                    (earlyPending.reason ?? null) === (data.reason ?? null)
                ) {
                    const saved = (await repository.detail(
                        db,
                        parent.schoolId,
                        earlyPending.id,
                    ))!;
                    return { created: false, data: presentBase(saved) };
                }
                throw new ConflictError(
                    "A pending stop-change request already exists for this date and direction",
                    "STOP_CHANGE_ALREADY_PENDING",
                );
            }
            const stopMap = await requireActiveStops(
                db,
                parent.schoolId,
                [data.requestedStopId],
                true,
            );
            const requestedStop = stopMap.get(data.requestedStopId)!;
            assertDirectionStop(requestedStop, data.direction);

            const matches = await repository.candidates(
                db,
                parent.schoolId,
                data.studentId,
                date,
                data.direction,
            );
            if (matches.length !== 1) {
                throw noEligibleTrip();
            }
            const trip = await lockManifestTrip(
                db,
                parent.schoolId,
                matches[0]!.tripId,
            );
            await requireGuardianAccess(
                parent.schoolId,
                data.studentId,
                parent.accountId,
                { requireRequestPermission: true },
                db,
            );
            const current = (
                await repository.candidates(
                    db,
                    parent.schoolId,
                    data.studentId,
                    date,
                    data.direction,
                )
            ).filter((row) => row.tripId === trip.id);
            if (current.length !== 1) {
                throw noEligibleTrip();
            }
            const passenger = current[0]!;
            const now = new Date();
            requireStopChangeEligibility(trip, passenger, now);
            const fromStopId = passenger.tripStopIdRef.stopId;
            if (fromStopId === data.requestedStopId) {
                throw new ConflictError(
                    "Requested stop matches the student's current stop",
                    "STOP_CHANGE_SAME_STOP",
                );
            }

            const existing = await repository.pendingForDay(
                db,
                parent.schoolId,
                passenger.registrationDayId,
            );
            if (existing) {
                if (
                    !data.requestId &&
                    existing.requestedStopId === data.requestedStopId &&
                    existing.tripId === trip.id &&
                    (existing.reason ?? null) === (data.reason ?? null)
                ) {
                    const saved = (await repository.detail(
                        db,
                        parent.schoolId,
                        existing.id,
                    ))!;
                    return { created: false, data: presentBase(saved) };
                }
                throw new ConflictError(
                    "A pending stop-change request already exists for this date and direction",
                    "STOP_CHANGE_ALREADY_PENDING",
                );
            }

            const created = await repository.create(db, {
                ...(data.requestId ? { id: data.requestId } : {}),
                schoolId: parent.schoolId,
                registrationDayId: passenger.registrationDayId,
                tripId: trip.id,
                fromStopId,
                requestedStopId: data.requestedStopId,
                submittedById: parent.accountId,
                submittedAt: now,
                reason: data.reason,
                status: "PENDING",
            });

            const recipients = await repository.notificationRecipients(
                db,
                parent.schoolId,
                data.studentId,
                [],
                now,
            );
            await publishStopChangeNotification(db, {
                schoolId: parent.schoolId,
                requestId: created.id,
                tripId: trip.id,
                studentId: data.studentId,
                actorId: parent.accountId,
                at: now,
                status: "PENDING",
                accountIds: recipients.map((r) => r.id),
            });
            await recordAudit(
                db,
                actor,
                {
                    action: "stop_change.submitted",
                    subjectKind: "STOP_CHANGE_REQUEST",
                    subjectReference: created.id,
                    after: {
                        tripId: trip.id,
                        registrationDayId: passenger.registrationDayId,
                        studentId: data.studentId,
                        fromStopId,
                        requestedStopId: data.requestedStopId,
                        status: "PENDING",
                    },
                },
                metadata,
            );

            const detail = (await repository.detail(
                db,
                parent.schoolId,
                created.id,
            ))!;
            return { created: true, data: presentBase(detail) };
        });

    try {
        return await run();
    } catch (error) {
        const idCollision = error instanceof StopChangeRequestIdCollision;
        if (!idCollision && !(error instanceof StopChangePendingCollision)) {
            throw error;
        }
        return transaction(async (db) => {
            await requireTripReader(db, parent);
            await requireGuardianAccess(
                parent.schoolId,
                data.studentId,
                parent.accountId,
                { requireRequestPermission: true },
                db,
            );
            const replay = await replaySubmission(db);
            if (replay) {
                return replay;
            }
            if (idCollision) {
                throw requestIdConflict();
            }
            const matches = await repository.candidates(
                db,
                parent.schoolId,
                data.studentId,
                date,
                data.direction,
            );
            const registrationDayId = matches[0]?.registrationDayId;
            if (registrationDayId) {
                const existing = await repository.pendingForDay(
                    db,
                    parent.schoolId,
                    registrationDayId,
                );
                if (
                    !data.requestId &&
                    existing &&
                    existing.requestedStopId === data.requestedStopId &&
                    (existing.reason ?? null) === (data.reason ?? null)
                ) {
                    const detail = (await repository.detail(
                        db,
                        parent.schoolId,
                        existing.id,
                    ))!;
                    return { created: false, data: presentBase(detail) };
                }
            }
            throw new ConflictError(
                "A pending stop-change request already exists for this date and direction",
                "STOP_CHANGE_ALREADY_PENDING",
            );
        }, "RepeatableRead");
    }
}

export async function listStopChanges(actor: Principal, query: unknown) {
    const scoped = requireSchoolRoles(actor, ["SCHOOL_ADMIN", "PARENT"]);
    const data = stopChangeListQuery.parse(query);
    return transaction(async (db) => {
        await requireTripReader(db, scoped);
        const at = new Date();
        const { rows, total } = await repository.list(db, scoped, data, at);
        const items = await Promise.all(
            rows.map(async (row) => {
                const base = presentBase(row);
                if (scoped.role !== "SCHOOL_ADMIN") {
                    return base;
                }
                return {
                    ...base,
                    coordinator: await presentCoordinator(
                        db,
                        scoped.schoolId,
                        row,
                        at,
                    ),
                };
            }),
        );
        return pageResult(items, total, data);
    }, "RepeatableRead");
}

export async function readStopChange(actor: Principal, id: string) {
    const scoped = requireSchoolRoles(actor, ["SCHOOL_ADMIN", "PARENT"]);
    return transaction(async (db) => {
        await requireTripReader(db, scoped);
        const row = await repository.detail(db, scoped.schoolId, id);
        if (!row) {
            throw new NotFoundError("Stop-change request not found");
        }
        const studentId =
            row.registrationDayIdRef.registrationIdRef.studentIdRef.id;
        if (scoped.role === "PARENT") {
            const link = await requireGuardianAccess(
                scoped.schoolId,
                studentId,
                scoped.accountId,
                {},
                db,
            );
            if (!link.canRequest && !link.canTrack) {
                throw new AuthorizationError(
                    "You do not have access to this stop-change request",
                );
            }
            return presentBase(row);
        }
        return {
            ...presentBase(row),
            coordinator: await presentCoordinator(
                db,
                scoped.schoolId,
                row,
                new Date(),
            ),
        };
    }, "RepeatableRead");
}

export async function approveStopChange(
    actor: Principal,
    id: string,
    input: unknown,
    metadata: RequestMetadata = {},
) {
    const admin = requireSchoolAdmin(actor);
    if (process.env.STOP_CHANGE_APPROVALS_ENABLED !== "true") {
        throw new ServiceUnavailableError(
            "Stop-change approvals are not enabled during this deployment",
        );
    }
    const data = stopChangeApproveBody.parse(input);
    return manifestTransaction(async (db) => {
        await requireTripReader(db, admin);
        const initial = await repository.findRaw(db, admin.schoolId, id);
        if (!initial) {
            throw new NotFoundError("Stop-change request not found");
        }
        if (initial.status !== "PENDING") {
            throw new ConflictError(
                "Stop-change request has already been reviewed",
                "STOP_CHANGE_ALREADY_REVIEWED",
            );
        }
        if (!initial.tripId) {
            throw new ConflictError(
                "Stop-change request is not linked to a planned trip",
                "STOP_CHANGE_TRIP_NOT_PLANNED",
            );
        }

        const crossTrip =
            Boolean(data.targetTripId) && data.targetTripId !== initial.tripId;
        const lockIds = crossTrip
            ? [initial.tripId, data.targetTripId!].sort()
            : [initial.tripId];
        const lockedTrips = new Map<
            string,
            Awaited<ReturnType<typeof lockManifestTrip>>
        >();
        for (const tripId of lockIds) {
            lockedTrips.set(
                tripId,
                await lockManifestTrip(db, admin.schoolId, tripId),
            );
        }

        const reqRow = await repository.findRaw(db, admin.schoolId, id);
        if (!reqRow || reqRow.status !== "PENDING") {
            throw new ConflictError(
                "Stop-change request has already been reviewed",
                "STOP_CHANGE_ALREADY_REVIEWED",
            );
        }
        if (reqRow.tripId !== initial.tripId) {
            throw new ConflictError(
                "The request trip changed; reload before reviewing",
                "TRIP_VERSION_CONFLICT",
            );
        }
        const sourceTrip = lockedTrips.get(initial.tripId)!;
        const day = reqRow.registrationDayIdRef;
        const studentId = day.registrationIdRef.studentId;
        const now = new Date();
        const student = await db.student.findFirst({
            where: { schoolId: admin.schoolId, id: studentId },
            select: { status: true, deletedAt: true },
        });
        if (!student || student.status !== "ACTIVE" || student.deletedAt) {
            throw new ConflictError(
                "Student is no longer eligible for stop-change approval",
                "STOP_CHANGE_STUDENT_ABSENT",
            );
        }

        if (
            sourceTrip.status !== "PLANNED" ||
            sourceTrip.startedAt !== null ||
            !sourceTrip.passengerManifestPreparedAt ||
            isPastCutoff(sourceTrip.plannedStartAt, now)
        ) {
            throw new ConflictError(
                "Stop changes can only be applied before the planned trip starts",
                "STOP_CHANGE_TRIP_NOT_PLANNED",
            );
        }
        if (
            data.expectedTripDataVersion !== undefined &&
            sourceTrip.dataVersion !== data.expectedTripDataVersion
        ) {
            throw new ConflictError(
                "Trip changed; reload before continuing",
                "TRIP_VERSION_CONFLICT",
            );
        }

        const stopMap = await requireActiveStops(
            db,
            admin.schoolId,
            [reqRow.requestedStopId],
            true,
        );
        const requestedStop = stopMap.get(reqRow.requestedStopId)!;
        assertDirectionStop(requestedStop, day.direction);

        const currentPassenger = await repository.currentPassenger(
            db,
            admin.schoolId,
            sourceTrip.id,
            studentId,
        );
        if (
            !currentPassenger ||
            currentPassenger.registrationDayId !== reqRow.registrationDayId ||
            currentPassenger.disposition !== "EXPECTED" ||
            currentPassenger.absenceRequestId !== null
        ) {
            throw new ConflictError(
                "Student is no longer an active expected passenger on this trip",
                "STOP_CHANGE_STUDENT_ABSENT",
            );
        }
        if (currentPassenger.tripStopIdRef.stopId !== reqRow.fromStopId) {
            throw new ConflictError(
                "Student's stop has already changed; reload and submit a new request",
                "MANIFEST_HAS_OPERATIONAL_CHANGES",
            );
        }

        let appliedAt: Date;
        let effectiveTripId = sourceTrip.id;
        let newPassengerId: string;
        let newTripStopId: string | null = null;
        let targetDriverId: string | null = null;
        const sourceDriverId = sourceTrip.initialDriverId;

        const sourceHistory = await repository.passengerHistory(
            db,
            admin.schoolId,
            sourceTrip.id,
        );

        if (crossTrip) {
            // Path C: cross-trip reassignment to another PLANNED same-school/date/direction trip
            const targetTrip = lockedTrips.get(data.targetTripId!)!;
            if (
                data.expectedTargetTripDataVersion !== undefined &&
                targetTrip.dataVersion !== data.expectedTargetTripDataVersion
            ) {
                throw new ConflictError(
                    "Receiving trip changed; reload before reviewing",
                    "TRIP_VERSION_CONFLICT",
                );
            }
            if (
                dateText(targetTrip.serviceDate) !==
                    dateText(day.serviceDate) ||
                targetTrip.direction !== day.direction
            ) {
                throw new ConflictError(
                    "Target trip does not match the request date and direction",
                    "STOP_CHANGE_TARGET_TRIP_INVALID",
                );
            }
            if (
                targetTrip.status !== "PLANNED" ||
                targetTrip.startedAt !== null ||
                !targetTrip.passengerManifestPreparedAt ||
                isPastCutoff(targetTrip.plannedStartAt, now)
            ) {
                throw new ConflictError(
                    "Target trip must be a prepared planned trip",
                    "STOP_CHANGE_TRIP_NOT_PLANNED",
                );
            }
            const targetStop = targetTrip.stops.find(
                (s) => s.stopId === reqRow.requestedStopId,
            );
            if (!targetStop) {
                throw new ConflictError(
                    "Requested stop is not on the target trip",
                    "STOP_CHANGE_STOP_NOT_ON_TRIP",
                );
            }
            const targetCurrentPassengers =
                await repository.currentPassengersByTrip(
                    db,
                    admin.schoolId,
                    targetTrip.id,
                );
            if (
                targetCurrentPassengers.some((p) => p.studentId === studentId)
            ) {
                throw new ConflictError(
                    "Student is already assigned to the target trip",
                    "MANIFEST_HAS_OPERATIONAL_CHANGES",
                );
            }
            await requireManifestCapacity(
                db,
                targetTrip,
                targetCurrentPassengers.length + 1,
            );

            const targetHistory = await repository.passengerHistory(
                db,
                admin.schoolId,
                targetTrip.id,
            );
            const at = new Date(
                Math.max(
                    manifestChangeInstant([
                        ...sourceHistory,
                        ...targetHistory,
                        ...sourceTrip.stopHistory,
                        ...targetTrip.stopHistory,
                    ]).getTime(),
                    reqRow.submittedAt.getTime() + 1,
                ),
            );
            appliedAt = at;

            await repository.closePassenger(
                db,
                admin.schoolId,
                sourceTrip.id,
                currentPassenger.id,
                at,
            );
            const previousOnTarget = targetHistory.find(
                (p) => p.studentId === studentId,
            );
            const inserted = await repository.createPassenger(db, {
                schoolId: admin.schoolId,
                tripId: targetTrip.id,
                studentId,
                registrationDayId: currentPassenger.registrationDayId,
                plannedPassengerId: null,
                tripStopId: targetStop.id,
                versionNo: (previousOnTarget?.versionNo ?? 0) + 1,
                previousPassengerId: previousOnTarget?.id,
                disposition: "EXPECTED",
                stopChangeRequestId: reqRow.id,
                effectiveFrom: at,
                changedById: admin.accountId,
                changeReason: data.reviewNote,
            });
            newPassengerId = inserted.id;
            effectiveTripId = targetTrip.id;
            targetDriverId = targetTrip.initialDriverId;

            const bumpSource = await tripRepository.compareAndSet(
                db,
                admin.schoolId,
                sourceTrip.id,
                sourceTrip.dataVersion,
                {},
            );
            const bumpTarget = await tripRepository.compareAndSet(
                db,
                admin.schoolId,
                targetTrip.id,
                targetTrip.dataVersion,
                {},
            );
            if (bumpSource.count !== 1 || bumpTarget.count !== 1) {
                throw new ConflictError(
                    "Trip changed; reload before continuing",
                    "TRIP_VERSION_CONFLICT",
                );
            }
        } else if (data.newTripStop) {
            // Path B: insert a new ad-hoc TripStop on sourceTrip and rebind student
            const existingOnTrip = sourceTrip.stops.find(
                (s) => s.stopId === reqRow.requestedStopId,
            );
            if (existingOnTrip) {
                throw new ConflictError(
                    "Requested stop is already on this trip; omit newTripStop to reuse it",
                    "STOP_CHANGE_TARGET_TRIP_INVALID",
                );
            }
            const activeStops = [...sourceTrip.stops].sort(
                (a, b) => a.sequenceNo - b.sequenceNo,
            );
            const { sequenceNo } = data.newTripStop;
            const newPlannedAt = new Date(data.newTripStop.plannedAt);
            if (sequenceNo < 1 || sequenceNo > activeStops.length + 1) {
                throw new ValidationError(
                    `sequenceNo must be between 1 and ${activeStops.length + 1}`,
                );
            }
            const schoolStop = activeStops.find(
                (stop) =>
                    (stop.stopSnapshot as { kind?: string } | null)?.kind ===
                    "SCHOOL",
            );
            if (schoolStop) {
                if (
                    sourceTrip.direction === "PICKUP" &&
                    sequenceNo > schoolStop.sequenceNo
                ) {
                    throw new ValidationError(
                        "Pickup stop cannot be inserted after the school stop",
                    );
                }
                if (
                    sourceTrip.direction === "DROPOFF" &&
                    sequenceNo <= schoolStop.sequenceNo
                ) {
                    throw new ValidationError(
                        "Dropoff stop cannot be inserted before the school stop",
                    );
                }
            }
            const orderedTimes = [
                ...activeStops.slice(0, sequenceNo - 1).map((s) => s.plannedAt),
                newPlannedAt,
                ...activeStops.slice(sequenceNo - 1).map((s) => s.plannedAt),
            ];
            for (let i = 1; i < orderedTimes.length; i++) {
                if (
                    orderedTimes[i]!.getTime() < orderedTimes[i - 1]!.getTime()
                ) {
                    throw new ValidationError(
                        "Inserted stop plannedAt must stay in chronological sequence order",
                    );
                }
            }
            const timezone = await requireSchoolTimezone(admin.schoolId, db);
            await checkTripPolicy(
                db,
                admin.schoolId,
                sourceTrip.operatingPolicyId,
                sourceTrip.direction,
                dateText(sourceTrip.serviceDate),
                timezone,
                sourceTrip.plannedStartAt,
                orderedTimes,
            );
            await requireTripAssignmentAvailability(db, admin.schoolId, {
                vehicleId: sourceTrip.initialVehicleId,
                driverId: sourceTrip.initialDriverId,
                plannedStartAt: sourceTrip.plannedStartAt,
                stops: orderedTimes.map((plannedAt, index) => ({
                    sequenceNo: index + 1,
                    plannedAt,
                })),
                excludeTripId: sourceTrip.id,
            });

            const at = new Date(
                Math.max(
                    manifestChangeInstant([
                        ...sourceTrip.stopHistory,
                        ...sourceHistory,
                    ]).getTime(),
                    reqRow.submittedAt.getTime() + 1,
                ),
            );
            appliedAt = at;

            // Shift existing stops at >= sequenceNo to preserve clean sequence ordering
            const shiftedReplacements = new Map<string, string>();
            for (const stop of activeStops) {
                if (stop.sequenceNo >= sequenceNo) {
                    await tripRepository.closeStop(
                        db,
                        admin.schoolId,
                        sourceTrip.id,
                        stop.id,
                        at,
                    );
                    const replaced = await tripRepository.createStop(db, {
                        schoolId: admin.schoolId,
                        tripId: sourceTrip.id,
                        logicalStopKey: stop.logicalStopKey,
                        versionNo: stop.versionNo + 1,
                        previousStopId: stop.id,
                        plannedStopId: stop.plannedStopId,
                        stopId: stop.stopId,
                        sequenceNo: stop.sequenceNo + 1,
                        plannedAt: stop.plannedAt,
                        stopSnapshot: stop.stopSnapshot!,
                        effectiveFrom: at,
                        changeRequestId: stop.changeRequestId ?? reqRow.id,
                        changedById: admin.accountId,
                        changeReason: data.reviewNote,
                    });
                    shiftedReplacements.set(stop.id, replaced.id);
                }
            }

            const insertedStop = await tripRepository.createStop(db, {
                schoolId: admin.schoolId,
                tripId: sourceTrip.id,
                logicalStopKey: randomUUID(),
                versionNo: 1,
                plannedStopId: null,
                stopId: requestedStop.id,
                sequenceNo,
                plannedAt: newPlannedAt,
                stopSnapshot: {
                    code: requestedStop.code,
                    name: requestedStop.name,
                    address: requestedStop.address,
                    latitude: requestedStop.latitude,
                    longitude: requestedStop.longitude,
                    kind: requestedStop.kind,
                    accessNote: requestedStop.accessNote,
                },
                effectiveFrom: at,
                changeRequestId: reqRow.id,
                changedById: admin.accountId,
                changeReason: data.reviewNote,
            });
            newTripStopId = insertedStop.id;

            // Rebind other passengers whose active stop was shifted
            for (const row of sourceHistory.filter(
                (item) => !item.effectiveTo && item.studentId !== studentId,
            )) {
                const replacementStopId = shiftedReplacements.get(
                    row.tripStopId,
                );
                if (!replacementStopId) {
                    continue;
                }
                await repository.closePassenger(
                    db,
                    admin.schoolId,
                    sourceTrip.id,
                    row.id,
                    at,
                );
                await repository.createPassenger(db, {
                    schoolId: row.schoolId,
                    tripId: row.tripId,
                    studentId: row.studentId,
                    registrationDayId: row.registrationDayId,
                    plannedPassengerId: row.plannedPassengerId,
                    tripStopId: replacementStopId,
                    versionNo: row.versionNo + 1,
                    previousPassengerId: row.id,
                    disposition: row.disposition,
                    absenceRequestId: row.absenceRequestId,
                    stopChangeRequestId: row.stopChangeRequestId,
                    effectiveFrom: at,
                    changedById: admin.accountId,
                    changeReason:
                        "Stop sequence shifted for approved stop change",
                });
            }

            await repository.closePassenger(
                db,
                admin.schoolId,
                sourceTrip.id,
                currentPassenger.id,
                at,
            );
            const nextPassenger = await repository.createPassenger(db, {
                schoolId: admin.schoolId,
                tripId: sourceTrip.id,
                studentId,
                registrationDayId: currentPassenger.registrationDayId,
                plannedPassengerId: currentPassenger.plannedPassengerId,
                tripStopId: insertedStop.id,
                versionNo: currentPassenger.versionNo + 1,
                previousPassengerId: currentPassenger.id,
                disposition: "EXPECTED",
                stopChangeRequestId: reqRow.id,
                effectiveFrom: at,
                changedById: admin.accountId,
                changeReason: data.reviewNote,
            });
            newPassengerId = nextPassenger.id;

            const bump = await tripRepository.compareAndSet(
                db,
                admin.schoolId,
                sourceTrip.id,
                sourceTrip.dataVersion,
                {},
            );
            if (bump.count !== 1) {
                throw new ConflictError(
                    "Trip changed; reload before continuing",
                    "TRIP_VERSION_CONFLICT",
                );
            }
        } else {
            // Path A: requested stop is already an active TripStop on sourceTrip
            const targetStop = sourceTrip.stops.find(
                (s) => s.stopId === reqRow.requestedStopId,
            );
            if (!targetStop) {
                throw new ConflictError(
                    "Requested stop is not on this trip; supply targetTripId or newTripStop, or reject the request",
                    "STOP_CHANGE_STOP_NOT_ON_TRIP",
                );
            }
            const at = new Date(
                Math.max(
                    manifestChangeInstant(sourceHistory).getTime(),
                    reqRow.submittedAt.getTime() + 1,
                ),
            );
            appliedAt = at;

            await repository.closePassenger(
                db,
                admin.schoolId,
                sourceTrip.id,
                currentPassenger.id,
                at,
            );
            const nextPassenger = await repository.createPassenger(db, {
                schoolId: admin.schoolId,
                tripId: sourceTrip.id,
                studentId,
                registrationDayId: currentPassenger.registrationDayId,
                plannedPassengerId: currentPassenger.plannedPassengerId,
                tripStopId: targetStop.id,
                versionNo: currentPassenger.versionNo + 1,
                previousPassengerId: currentPassenger.id,
                disposition: "EXPECTED",
                stopChangeRequestId: reqRow.id,
                effectiveFrom: at,
                changedById: admin.accountId,
                changeReason: data.reviewNote,
            });
            newPassengerId = nextPassenger.id;

            const bump = await tripRepository.compareAndSet(
                db,
                admin.schoolId,
                sourceTrip.id,
                sourceTrip.dataVersion,
                {},
            );
            if (bump.count !== 1) {
                throw new ConflictError(
                    "Trip changed; reload before continuing",
                    "TRIP_VERSION_CONFLICT",
                );
            }
        }

        const updated = await repository.updateDecision(
            db,
            admin.schoolId,
            reqRow.id,
            {
                status: "APPROVED",
                reviewedById: admin.accountId,
                reviewedAt: appliedAt,
                reviewNote: data.reviewNote,
                appliedAt,
                tripId: effectiveTripId,
            },
        );
        if (updated.count !== 1) {
            throw new ConflictError(
                "Stop-change request has already been reviewed",
                "STOP_CHANGE_ALREADY_REVIEWED",
            );
        }

        const primaryDriverIds = crossTrip
            ? targetDriverId
                ? [targetDriverId]
                : []
            : sourceDriverId
              ? [sourceDriverId]
              : [];
        const recipients = await repository.notificationRecipients(
            db,
            admin.schoolId,
            studentId,
            primaryDriverIds,
            appliedAt,
        );
        await publishStopChangeNotification(db, {
            schoolId: admin.schoolId,
            requestId: reqRow.id,
            tripId: effectiveTripId,
            studentId,
            actorId: admin.accountId,
            at: appliedAt,
            status: "APPROVED",
            accountIds: recipients.map((r) => r.id),
        });
        if (crossTrip && sourceDriverId && sourceDriverId !== targetDriverId) {
            const sourceDriverAccounts = await repository.driverAccounts(
                db,
                admin.schoolId,
                [sourceDriverId],
            );
            if (sourceDriverAccounts.length) {
                await publishStopChangeNotification(db, {
                    schoolId: admin.schoolId,
                    requestId: reqRow.id,
                    tripId: sourceTrip.id,
                    studentId,
                    actorId: admin.accountId,
                    at: appliedAt,
                    status: "APPROVED",
                    occurrenceKeySuffix: "SOURCE_TRIP",
                    accountIds: sourceDriverAccounts.map((a) => a.id),
                });
            }
        }
        await recordAudit(
            db,
            actor,
            {
                action: "stop_change.approved",
                subjectKind: "STOP_CHANGE_REQUEST",
                subjectReference: reqRow.id,
                before: {
                    status: "PENDING",
                    tripId: sourceTrip.id,
                    fromStopId: reqRow.fromStopId,
                    previousPassengerId: currentPassenger.id,
                },
                after: {
                    status: "APPROVED",
                    tripId: effectiveTripId,
                    requestedStopId: reqRow.requestedStopId,
                    newPassengerId,
                    ...(newTripStopId ? { newTripStopId } : {}),
                },
            },
            metadata,
        );

        const detail = (await repository.detail(
            db,
            admin.schoolId,
            reqRow.id,
        ))!;
        return {
            ...presentBase(detail),
            coordinator: await presentCoordinator(
                db,
                admin.schoolId,
                detail,
                appliedAt,
            ),
        };
    });
}

export async function rejectStopChange(
    actor: Principal,
    id: string,
    input: unknown,
    metadata: RequestMetadata = {},
) {
    const admin = requireSchoolAdmin(actor);
    const data = stopChangeRejectBody.parse(input);
    return manifestTransaction(async (db) => {
        await requireTripReader(db, admin);
        const initial = await repository.findRaw(db, admin.schoolId, id);
        if (!initial) {
            throw new NotFoundError("Stop-change request not found");
        }
        if (initial.status !== "PENDING") {
            throw new ConflictError(
                "Stop-change request has already been reviewed",
                "STOP_CHANGE_ALREADY_REVIEWED",
            );
        }
        if (initial.tripId) {
            await lockManifestTrip(db, admin.schoolId, initial.tripId);
        }
        const reqRow = await repository.findRaw(db, admin.schoolId, id);
        if (!reqRow || reqRow.status !== "PENDING") {
            throw new ConflictError(
                "Stop-change request has already been reviewed",
                "STOP_CHANGE_ALREADY_REVIEWED",
            );
        }
        const studentId =
            reqRow.registrationDayIdRef.registrationIdRef.studentId;
        const at = new Date(
            Math.max(Date.now(), reqRow.submittedAt.getTime() + 1),
        );

        const updated = await repository.updateDecision(
            db,
            admin.schoolId,
            reqRow.id,
            {
                status: "REJECTED",
                reviewedById: admin.accountId,
                reviewedAt: at,
                reviewNote: data.reviewNote,
                appliedAt: null,
            },
        );
        if (updated.count !== 1) {
            throw new ConflictError(
                "Stop-change request has already been reviewed",
                "STOP_CHANGE_ALREADY_REVIEWED",
            );
        }

        const recipients = await repository.notificationRecipients(
            db,
            admin.schoolId,
            studentId,
            [],
            at,
        );
        await publishStopChangeNotification(db, {
            schoolId: admin.schoolId,
            requestId: reqRow.id,
            tripId: reqRow.tripId,
            studentId,
            actorId: admin.accountId,
            at,
            status: "REJECTED",
            accountIds: recipients.map((r) => r.id),
        });
        await recordAudit(
            db,
            actor,
            {
                action: "stop_change.rejected",
                subjectKind: "STOP_CHANGE_REQUEST",
                subjectReference: reqRow.id,
                before: {
                    status: "PENDING",
                    tripId: reqRow.tripId,
                    fromStopId: reqRow.fromStopId,
                    requestedStopId: reqRow.requestedStopId,
                },
                after: {
                    status: "REJECTED",
                    tripId: reqRow.tripId,
                },
            },
            metadata,
        );

        const detail = (await repository.detail(
            db,
            admin.schoolId,
            reqRow.id,
        ))!;
        return {
            ...presentBase(detail),
            coordinator: await presentCoordinator(
                db,
                admin.schoolId,
                detail,
                at,
            ),
        };
    });
}
