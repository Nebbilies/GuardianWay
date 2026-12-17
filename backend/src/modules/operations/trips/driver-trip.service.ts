import { Prisma } from "@prisma/client";
import type { z } from "zod";
import { transaction, type Database } from "../../../config/database";
import {
    AuthorizationError,
    ConflictError,
    NotFoundError,
    ValidationError,
} from "../../../errors/http-errors";
import { pageResult } from "../../../http/contracts/pagination";
import { requireSchoolRoles, type Principal } from "../../../http/principal";
import { dateText } from "../../../utils/school-time";
import { requireDriver } from "../../records/drivers";
import { requireVehicle } from "../../records/vehicles";
import { requireLinkedAccount } from "../../system/accounts";
import { readSchool } from "../../system/schools";
import { recordAudit, type RequestMetadata } from "../../system/audit";
import { driverTripRepository as repository } from "./driver-trip.repository";
import { driverTripQuery, tripStartBody } from "./driver-trip.contracts";
import { driverProfile, authorizeTripDriver } from "./trip-access.service";
import { tripRepository } from "./trip.repository";
import {
    manifestTransaction,
    lockManifestTrip,
    requirePlannedTrip,
    prepareTripManifest,
} from "./manifest.service";
import { requireTripAssignmentAvailability } from "./assignment-availability.service";

type Row = NonNullable<Awaited<ReturnType<typeof repository.find>>>;
type SummaryRow = NonNullable<
    Awaited<ReturnType<typeof repository.list>>
>["rows"][number];
type Assignment = SummaryRow["TripAssignmentByTripId"][number];

function assignmentView(row: Assignment) {
    return {
        id: row.id,
        tripId: row.tripId,
        vehicleId: row.vehicleId,
        driverId: row.driverId,
        effectiveFrom: row.effectiveFrom,
        effectiveTo: row.effectiveTo,
    };
}
function sessionView(
    row: Row["TripAssignmentByTripId"][number]["TrackingSessionByAssignmentId"][number],
) {
    return {
        id: row.id,
        assignmentId: row.assignmentId,
        sourceAccountId: row.sourceAccountId,
        sourceDeviceKey: row.sourceDeviceKey,
        effectiveFrom: row.effectiveFrom,
        effectiveTo: row.effectiveTo,
        startedAt: row.startedAt,
        endedAt: row.endedAt,
    };
}
function assignmentAt(row: Row, at: Date) {
    return row.status === "COMPLETED" || row.status === "CANCELLED"
        ? row.TripAssignmentByTripId[0]
        : row.TripAssignmentByTripId.find(
              (value) =>
                  value.effectiveFrom <= at &&
                  (value.effectiveTo === null || value.effectiveTo > at),
          );
}
function summary(row: SummaryRow, actual: Assignment | undefined) {
    const vehicle = actual?.vehicleIdRef ?? row.initialVehicleIdRef;
    const driver = actual?.driverIdRef ?? row.initialDriverIdRef;
    return {
        id: row.id,
        scheduleId: row.scheduleId,
        scheduleKey: row.scheduleKey,
        serviceDate: dateText(row.serviceDate),
        direction: row.direction,
        status: row.status,
        dataVersion: row.dataVersion,
        plannedStartAt: row.plannedStartAt,
        startedAt: row.startedAt,
        completedAt: row.completedAt,
        cancellationReason: row.cancellationReason,
        cancelledAt: row.cancelledAt,
        initialVehicleId: row.initialVehicleId,
        initialDriverId: row.initialDriverId,
        passengerManifestPrepared: row.passengerManifestPreparedAt !== null,
        passengerManifestPreparedAt: row.passengerManifestPreparedAt,
        vehicle,
        driver: driver
            ? { id: driver.id, code: driver.code, name: driver.fullName }
            : null,
        effectiveAssignment: actual ? assignmentView(actual) : null,
    };
}
function detail(row: Row, actor: Principal, at: Date) {
    const schedule = row.scheduleIdRef,
        route = schedule.routeIdRef;
    const actual = assignmentAt(row, at);
    const session = actual?.TrackingSessionByAssignmentId.find(
        (value) =>
            value.sourceAccountId === actor.accountId &&
            value.effectiveFrom <= at &&
            (row.status === "COMPLETED" ||
                row.status === "CANCELLED" ||
                (value.effectiveTo === null && value.endedAt === null)),
    );
    return {
        ...summary(row, actual),
        schedule: {
            id: schedule.id,
            scheduleKey: schedule.scheduleKey,
            routeId: route.id,
            planVersionId: route.planVersionId,
            routeCode: route.routeCode,
            routeLabel: route.label,
        },
        stops: row.TripStopByTripId.map((stop) => ({
            id: stop.id,
            logicalStopKey: stop.logicalStopKey,
            versionNo: stop.versionNo,
            previousStopId: stop.previousStopId,
            stopId: stop.stopId,
            sequenceNo: stop.sequenceNo,
            plannedAt: stop.plannedAt,
            stopSnapshot: stop.stopSnapshot,
            effectiveFrom: stop.effectiveFrom,
            effectiveTo: stop.effectiveTo,
        })),
        trackingSession: session ? sessionView(session) : null,
    };
}
function invalidContext(): never {
    throw new ConflictError(
        "Trip resources or start context are invalid; contact the coordinator",
        "TRIP_START_CONTEXT_INVALID",
    );
}
async function startResources(
    db: Database,
    actor: Principal,
    trip: {
        schoolId: string;
        initialDriverId: string | null;
        initialVehicleId: string | null;
    },
) {
    if (!trip.initialDriverId || !trip.initialVehicleId) {
        invalidContext();
    }
    try {
        const driver = await requireDriver(
            trip.schoolId,
            trip.initialDriverId,
            db,
        );
        if (driver.accountId !== actor.accountId) {
            throw new AuthorizationError(
                "This trip is not assigned to this driver",
            );
        }
        const account = await requireLinkedAccount(
            db,
            trip.schoolId,
            actor.accountId,
            "DRIVER",
        );
        const school = await readSchool(trip.schoolId, db, true);
        if (
            account.status !== "ACTIVE" ||
            !school ||
            school.deletedAt ||
            school.status !== "ACTIVE"
        ) {
            invalidContext();
        }
        await requireVehicle(trip.schoolId, trip.initialVehicleId, db, true);
    } catch (error) {
        if (error instanceof ValidationError) {
            invalidContext();
        }
        throw error;
    }
}
export const driverTripService = {
    async list(actor: Principal, input: unknown) {
        const { schoolId } = requireSchoolRoles(actor, ["DRIVER"]);
        const query: z.infer<typeof driverTripQuery> =
            driverTripQuery.parse(input);
        return transaction(async (db) => {
            const profile = await driverProfile(db, actor),
                at = new Date();
            const result = await repository.list(
                db,
                schoolId,
                profile.id,
                query,
                at,
            );
            if (!result) {
                throw new ValidationError("Invalid sort field");
            }
            return pageResult(
                result.rows.map((row) =>
                    summary(row, row.TripAssignmentByTripId[0]),
                ),
                result.count,
                query,
            );
        }, "RepeatableRead");
    },
    async get(actor: Principal, id: string) {
        const { schoolId } = requireSchoolRoles(actor, ["DRIVER"]);
        return transaction(async (db) => {
            const row = await repository.find(db, schoolId, id);
            if (!row) {
                throw new NotFoundError("Trip not found");
            }
            const at = new Date();
            await authorizeTripDriver(db, actor, row, at);
            return detail(row, actor, at);
        }, "RepeatableRead");
    },
    async start(
        actor: Principal,
        id: string,
        input: unknown,
        metadata: RequestMetadata = {},
    ) {
        const { schoolId } = requireSchoolRoles(actor, ["DRIVER"]);
        const data = tripStartBody.parse(input);
        return manifestTransaction(async (db) => {
            const before = await lockManifestTrip(db, schoolId, id);
            const profile = await driverProfile(db, actor);
            // Identity precedes state/version errors, including repeated commands.
            if (before.status === "OPEN" || before.status === "COMPLETED") {
                await authorizeTripDriver(db, actor, before);
            } else if (before.initialDriverId !== profile.id) {
                throw new AuthorizationError(
                    "This trip is not assigned to this driver",
                );
            }
            requirePlannedTrip(before, data.expectedDataVersion);
            if (
                before.startedById ||
                before.completedAt ||
                before.cancelledAt ||
                before.schoolDepartedAt ||
                before.departureCheckedVersion !== null ||
                before.cancelledById ||
                before.cancellationReason ||
                before.closedReconciliationId ||
                (await repository.assignmentCount(db, schoolId, id))
            ) {
                invalidContext();
            }
            await startResources(db, actor, before);
            const manifest = await prepareTripManifest(
                db,
                actor,
                id,
                {
                    expectedDataVersion: data.expectedDataVersion,
                    allowAppliedAbsences: true,
                },
                metadata,
            );
            const refreshed = (await tripRepository.find(schoolId, id, db))!;
            const passengerStart = (
                await repository.latestPassengerStart(db, schoolId, id)
            )._max.effectiveFrom;
            // Match the clock used by driver reads without backdating preparation history.
            const at = new Date();
            if (
                (before.passengerManifestPreparedAt !== null &&
                    before.passengerManifestPreparedAt > at) ||
                refreshed.passengerManifestPreparedAt! > at ||
                refreshed.stops.some((stop) => stop.effectiveFrom > at) ||
                (passengerStart !== null && passengerStart > at)
            ) {
                throw new ConflictError(
                    "Trip preparation is not effective yet; retry shortly",
                    "MANIFEST_CONCURRENT_CHANGE",
                );
            }
            await requireTripAssignmentAvailability(db, schoolId, {
                vehicleId: refreshed.initialVehicleId,
                driverId: refreshed.initialDriverId,
                plannedStartAt: refreshed.plannedStartAt,
                stops: refreshed.stops,
                excludeTripId: id,
                checkAt: at,
            });
            let assignment, session;
            try {
                assignment = await repository.createAssignment(db, {
                    schoolId,
                    tripId: id,
                    vehicleId: refreshed.initialVehicleId!,
                    driverId: profile.id,
                    previousAssignmentId: null,
                    effectiveFrom: at,
                    effectiveTo: null,
                    assignedById: actor.accountId,
                });
                session = await repository.createSession(db, {
                    schoolId,
                    assignmentId: assignment.id,
                    sourceAccountId: actor.accountId,
                    sourceDeviceKey: data.sourceDeviceKey,
                    effectiveFrom: at,
                    startedAt: at,
                    effectiveTo: null,
                    endedAt: null,
                });
            } catch (error) {
                if (
                    error instanceof Prisma.PrismaClientKnownRequestError &&
                    error.code === "P2002"
                ) {
                    invalidContext();
                }
                throw error;
            }
            const updated = await tripRepository.compareAndSet(
                db,
                schoolId,
                id,
                refreshed.dataVersion,
                {
                    status: "OPEN",
                    startedAt: at,
                    startedById: actor.accountId,
                },
            );
            if (updated.count !== 1) {
                throw new ConflictError(
                    "Trip changed; reload before continuing",
                    "TRIP_VERSION_CONFLICT",
                );
            }
            const after = (await repository.find(db, schoolId, id))!;
            await recordAudit(
                db,
                actor,
                {
                    action: "trip.started",
                    subjectKind: "TRIP",
                    subjectReference: id,
                    before: {
                        status: before.status,
                        dataVersion: before.dataVersion,
                    },
                    after: {
                        status: after.status,
                        dataVersion: after.dataVersion,
                        startedAt: at,
                        assignmentId: assignment.id,
                        trackingSessionId: session.id,
                        vehicleId: assignment.vehicleId,
                        driverId: assignment.driverId,
                        passengerCount: manifest.passengers.length,
                        passengerManifestPreparedAt:
                            after.passengerManifestPreparedAt,
                    },
                },
                metadata,
            );
            return {
                trip: detail(after, actor, at),
                assignment: {
                    id: assignment.id,
                    tripId: id,
                    vehicleId: assignment.vehicleId,
                    driverId: assignment.driverId,
                    effectiveFrom: at,
                    effectiveTo: null,
                },
                trackingSession: sessionView(session),
            };
        });
    },
};
