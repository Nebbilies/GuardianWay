import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { transaction, type Database } from "../../../config/database";
import {
    ConflictError,
    NotFoundError,
    ValidationError,
} from "../../../errors/http-errors";
import { requireSchoolAdmin, type Principal } from "../../../http/principal";
import {
    dateValue,
    dateText,
    timeText,
    schoolInstant,
    schoolDateAt,
} from "../../../utils/school-time";
import { readSchool } from "../../system/schools";
import { requirePolicy } from "../../system/school-policies";
import { requireActiveSchedule } from "../../planning/schedules";
import { requireApprovedRoute } from "../../planning/route-plans";
import { requireVehicle } from "../../records/vehicles";
import { requireDriver } from "../../records/drivers";
import { requireActiveStops } from "../../planning/stops";
import { recordAudit, type RequestMetadata } from "../../system/audit";
import { tripRepository } from "./trip.repository";
import { recoverBeforeCancellation } from "./stop-change-recovery.service";
import { tripBody, tripPatch, cancelBody, tripQuery } from "./trip.contracts";
import { manifestRepository } from "./manifest.repository";
import { requireTripAssignmentAvailability } from "./assignment-availability.service";
import {
    manifestTransaction,
    prepareTripManifest,
    lockManifestTrip,
    requirePlannedTrip,
    requireManifestCapacity,
    requireNoManifestOperationalChanges,
    manifestChangeInstant,
    rebindManifestStops,
} from "./manifest.service";
type Trip = NonNullable<Awaited<ReturnType<typeof tripRepository.find>>>;
function view<
    T extends { serviceDate: Date; passengerManifestPreparedAt: Date | null },
>(row: T) {
    return {
        ...row,
        serviceDate: dateText(row.serviceDate),
        passengerManifestPrepared: row.passengerManifestPreparedAt !== null,
    };
}
export async function requireSchoolTimezone(
    schoolId: string,
    database: Database,
) {
    const school = await readSchool(schoolId, database, true);
    if (!school) {
        throw new NotFoundError("School not found");
    }
    if (school.deletedAt || school.status !== "ACTIVE") {
        throw new ConflictError("School is not active");
    }
    return school.timezone;
}
export async function checkTripPolicy(
    database: Database,
    schoolId: string,
    policyId: string | null,
    direction: string,
    date: string,
    timezone: string,
    start: Date,
    times: Date[],
) {
    if (!policyId) {
        throw new ValidationError("Operating policy is required");
    }
    const policy = await requirePolicy(schoolId, policyId, database);
    if (
        start < policy.effectiveFrom ||
        (policy.effectiveTo && start >= policy.effectiveTo)
    ) {
        throw new ValidationError(
            "Policy does not apply at the planned trip start",
        );
    }
    if (
        !times.length ||
        start > times[0]! ||
        times.some((time) => schoolDateAt(time, timezone) !== date)
    ) {
        throw new ValidationError(
            "Trip preparation must stay within one school-local service day",
        );
    }
    const boundary =
        direction === "PICKUP"
            ? policy.pickupArrivalTime
            : policy.dropoffDepartureTime;
    if (!boundary) {
        throw new ValidationError(
            "School arrival/departure time is not configured",
        );
    }
    const instant = schoolInstant(date, timeText(boundary), timezone);
    if (
        direction === "PICKUP"
            ? times[times.length - 1]! > instant
            : times[0]! < instant
    ) {
        throw new ValidationError(
            "School arrival/departure time is not satisfied",
        );
    }
}
function planned(before: Trip, version: number) {
    requirePlannedTrip(before, version);
}
export const tripService = {
    async list(actor: Principal, query: z.infer<typeof tripQuery>) {
        const page = await tripRepository.list(
            requireSchoolAdmin(actor).schoolId,
            query,
        );
        return { ...page, data: page.data.map(view) };
    },
    async get(actor: Principal, id: string) {
        const row = await transaction(
            (database) =>
                tripRepository.find(
                    requireSchoolAdmin(actor).schoolId,
                    id,
                    database,
                ),
            "RepeatableRead",
        );
        if (!row) {
            throw new NotFoundError("Trip not found");
        }
        return view(row);
    },
    async create(actor: Principal, input: unknown, metadata: RequestMetadata) {
        const { schoolId } = requireSchoolAdmin(actor),
            data = tripBody.parse(input);
        return manifestTransaction(async (database) => {
            const schedule = await requireActiveSchedule(
                schoolId,
                data.scheduleId,
                data.serviceDate,
                database,
            );
            const { route, plan, stops } = await requireApprovedRoute(
                    schoolId,
                    schedule.routeId,
                    database,
                ),
                date = dateValue(data.serviceDate);
            if (
                await tripRepository.findDuplicate(
                    database,
                    schoolId,
                    schedule.scheduleKey,
                    date,
                    schedule.direction,
                )
            ) {
                throw new ConflictError(
                    "Trip already exists for this schedule, date and direction",
                    "TRIP_ALREADY_EXISTS",
                );
            }
            if (
                schedule.direction !== plan.direction ||
                !plan.effectiveFrom ||
                date < plan.effectiveFrom ||
                (plan.effectiveTo && date > plan.effectiveTo)
            ) {
                throw new ValidationError(
                    "Plan does not apply to this trip date and direction",
                );
            }
            const timezone = await requireSchoolTimezone(schoolId, database),
                plannedStartAt = schoolInstant(
                    data.serviceDate,
                    timeText(schedule.plannedStartTime),
                    timezone,
                );
            const times = stops.map((stop) =>
                schoolInstant(
                    data.serviceDate,
                    timeText(stop.plannedTime),
                    timezone,
                ),
            );
            await checkTripPolicy(
                database,
                schoolId,
                plan.policyVersionId,
                plan.direction,
                data.serviceDate,
                timezone,
                plannedStartAt,
                times,
            );
            const vehicle = await requireVehicle(
                schoolId,
                data.vehicleId ?? schedule.defaultVehicleId ?? route.vehicleId,
                database,
            );
            const driverId = data.driverId ?? schedule.defaultDriverId;
            if (!driverId) {
                throw new ValidationError(
                    "Assign a driver before preparing this trip",
                );
            }
            const driver = await requireDriver(schoolId, driverId, database);
            await requireActiveStops(
                database,
                schoolId,
                stops.map((stop) => stop.stopId),
                true,
            );
            await requireTripAssignmentAvailability(database, schoolId, {
                vehicleId: vehicle.id,
                driverId: driver.id,
                plannedStartAt,
                stops: stops.map((stop, index) => ({
                    sequenceNo: stop.sequenceNo,
                    plannedAt: times[index]!,
                })),
            });
            const row = await tripRepository.create(database, {
                schoolId,
                scheduleId: schedule.id,
                scheduleKey: schedule.scheduleKey,
                serviceDate: date,
                direction: schedule.direction,
                plannedStartAt,
                initialVehicleId: vehicle.id,
                initialDriverId: driver.id,
                operatingPolicyId: plan.policyVersionId,
                status: "PLANNED",
                dataVersion: 1,
            });
            for (const [index, stop] of stops.entries()) {
                await tripRepository.createStop(database, {
                    schoolId,
                    tripId: row.id,
                    logicalStopKey: randomUUID(),
                    versionNo: 1,
                    plannedStopId: stop.id,
                    stopId: stop.stopId,
                    sequenceNo: stop.sequenceNo,
                    plannedAt: times[index]!,
                    stopSnapshot: stop.stopSnapshot!,
                    effectiveFrom: row.createdAt,
                    changedById: actor.accountId,
                });
            }
            await prepareTripManifest(
                database,
                actor,
                row.id,
                { expectedDataVersion: 1, initial: true },
                metadata,
            );
            const after = (await tripRepository.find(
                schoolId,
                row.id,
                database,
            ))!;
            await recordAudit(
                database,
                actor,
                {
                    action: "trip.prepared",
                    subjectKind: "TRIP",
                    subjectReference: row.id,
                    after,
                },
                metadata,
            );
            return view(after);
        });
    },
    async update(
        actor: Principal,
        id: string,
        input: unknown,
        metadata: RequestMetadata,
    ) {
        const { schoolId } = requireSchoolAdmin(actor),
            data = tripPatch.parse(input);
        return manifestTransaction(async (database) => {
            const before = await lockManifestTrip(database, schoolId, id);
            planned(before, data.expectedDataVersion);
            const timezone = await requireSchoolTimezone(schoolId, database),
                date = dateText(before.serviceDate);
            const plannedStartAt = data.plannedStartTime
                ? schoolInstant(date, data.plannedStartTime, timezone)
                : before.plannedStartAt;
            const delta =
                    plannedStartAt.getTime() - before.plannedStartAt.getTime(),
                times = before.stops.map(
                    (stop) => new Date(stop.plannedAt.getTime() + delta),
                );
            await checkTripPolicy(
                database,
                schoolId,
                before.operatingPolicyId,
                before.direction,
                date,
                timezone,
                plannedStartAt,
                times,
            );
            if (data.vehicleId) {
                const current = await manifestRepository.passengers(
                    database,
                    schoolId,
                    id,
                );
                await requireManifestCapacity(
                    database,
                    before,
                    current.length,
                    data.vehicleId,
                );
            }
            if (data.driverId) {
                await requireDriver(schoolId, data.driverId, database);
            }
            await requireTripAssignmentAvailability(database, schoolId, {
                vehicleId: data.vehicleId ?? before.initialVehicleId,
                driverId: data.driverId ?? before.initialDriverId,
                plannedStartAt,
                stops: before.stops.map((stop, index) => ({
                    sequenceNo: stop.sequenceNo,
                    plannedAt: times[index]!,
                })),
                excludeTripId: id,
            });
            const result = await tripRepository.compareAndSet(
                database,
                schoolId,
                id,
                data.expectedDataVersion,
                {
                    plannedStartAt,
                    initialVehicleId: data.vehicleId,
                    initialDriverId: data.driverId,
                },
            );
            if (result.count !== 1) {
                throw new ConflictError(
                    "Trip changed; reload before continuing",
                    "TRIP_VERSION_CONFLICT",
                );
            }
            if (delta) {
                await requireNoManifestOperationalChanges(
                    database,
                    before,
                    true,
                );
                const history = await manifestRepository.history(
                    database,
                    schoolId,
                    id,
                );
                const at = manifestChangeInstant([...before.stops, ...history]);
                const replacements = new Map<
                    string,
                    Awaited<ReturnType<typeof tripRepository.createStop>>
                >();
                for (const [index, stop] of before.stops.entries()) {
                    await tripRepository.closeStop(
                        database,
                        schoolId,
                        id,
                        stop.id,
                        at,
                    );
                    const replacement = await tripRepository.createStop(
                        database,
                        {
                            schoolId,
                            tripId: id,
                            logicalStopKey: stop.logicalStopKey,
                            versionNo: stop.versionNo + 1,
                            previousStopId: stop.id,
                            plannedStopId: stop.plannedStopId,
                            stopId: stop.stopId,
                            sequenceNo: stop.sequenceNo,
                            plannedAt: times[index]!,
                            stopSnapshot: stop.stopSnapshot!,
                            effectiveFrom: at,
                            changeRequestId: stop.changeRequestId,
                            changedById: actor.accountId,
                            changeReason: "Preparation start time changed",
                        },
                    );
                    replacements.set(stop.id, replacement);
                }
                await rebindManifestStops(
                    database,
                    actor,
                    before,
                    replacements,
                    at,
                    history,
                );
            }
            const after = (await tripRepository.find(schoolId, id, database))!;
            await recordAudit(
                database,
                actor,
                {
                    action: "trip.preparation_updated",
                    subjectKind: "TRIP",
                    subjectReference: id,
                    before,
                    after,
                },
                metadata,
            );
            return view(after);
        });
    },
    async cancel(
        actor: Principal,
        id: string,
        input: unknown,
        metadata: RequestMetadata,
    ) {
        const admin = requireSchoolAdmin(actor);
        const { schoolId } = admin;
        const data = cancelBody.parse(input);
        return manifestTransaction(async (database) => {
            const {
                trip: before,
                at,
                restored,
            } = await recoverBeforeCancellation(
                database,
                admin,
                id,
                data.expectedDataVersion,
            );
            const result = await tripRepository.compareAndSet(
                database,
                schoolId,
                id,
                data.expectedDataVersion,
                {
                    status: "CANCELLED",
                    cancelledAt: at,
                    cancelledById: actor.accountId,
                    cancellationReason: data.reason,
                },
            );
            if (result.count !== 1) {
                throw new ConflictError(
                    "Trip changed; reload before continuing",
                    "TRIP_VERSION_CONFLICT",
                );
            }
            const after = (await tripRepository.find(schoolId, id, database))!;
            await recordAudit(
                database,
                actor,
                {
                    action: "trip.cancelled",
                    subjectKind: "TRIP",
                    subjectReference: id,
                    before,
                    after: restored.length ? { ...after, restored } : after,
                    reason: data.reason,
                },
                metadata,
            );
            return view(after);
        });
    },
};
