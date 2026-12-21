import type { TripPassenger } from "@prisma/client";
import type { Database } from "../../../config/database";
import { ConflictError, ValidationError } from "../../../errors/http-errors";
import type { SchoolPrincipal } from "../../../http/principal";
import { dateText } from "../../../utils/school-time";
import { listEffectiveRouteAssignments } from "../../planning/route-plans";
import { requireDriver } from "../../records/drivers";
import { requireActiveStops } from "../../planning/stops";
import { manifestRepository as repository } from "./manifest.repository";
import {
    lockManifestTrip,
    manifestChangeInstant,
    requireManifestCapacity,
    requirePlannedTrip,
} from "./manifest.service";
import { tripRepository } from "./trip.repository";

type LockedTrip = Awaited<ReturnType<typeof lockManifestTrip>>;
const restorationReason = "Restored after receiving trip cancellation";

function unavailable() {
    return new ConflictError(
        "Assign a prepared trip with capacity to all transferred students before cancelling",
        "STOP_CHANGE_RECOVERY_UNAVAILABLE",
    );
}

function recoveryStop(trip: LockedTrip, passenger: TripPassenger) {
    const prior = trip.stopHistory.find(
        (stop) => stop.id === passenger.tripStopId,
    );
    return trip.stops.find(
        (stop) => stop.logicalStopKey === prior?.logicalStopKey,
    );
}

async function currentPlannedPassengerId(
    db: Database,
    schoolId: string,
    trip: LockedTrip,
    registrationDayId: string,
): Promise<string | null> {
    const basis = await repository.basis(db, schoolId, trip.scheduleId);
    if (!basis || basis.direction !== trip.direction) {
        return null;
    }
    const assignments = await listEffectiveRouteAssignments(
        schoolId,
        {
            routeId: basis.routeId,
            serviceDate: dateText(trip.serviceDate),
            direction: trip.direction as "PICKUP" | "DROPOFF",
        },
        db,
    );
    return (
        assignments.find(
            (assignment) => assignment.registrationDayId === registrationDayId,
        )?.plannedPassengerId ?? null
    );
}

export async function recoverBeforeCancellation(
    db: Database,
    actor: SchoolPrincipal,
    tripId: string,
    expectedDataVersion: number,
) {
    const { schoolId } = actor;
    const toRecover = await repository.incomingStopChanges(
        db,
        schoolId,
        tripId,
    );
    const days = toRecover.map((row) => row.registrationDayId);
    const history = days.length
        ? await repository.recoveryPassengerHistory(db, schoolId, tripId, days)
        : [];
    // Follow the same lock order as cross-trip approval. Serializable retries
    // re-read candidates if another operation changes a locked trip.
    const locked = new Map<string, LockedTrip>();
    for (const id of [
        ...new Set([tripId, ...history.map((row) => row.tripId)]),
    ].sort()) {
        locked.set(id, await lockManifestTrip(db, schoolId, id));
    }
    const trip = locked.get(tripId)!;
    requirePlannedTrip(trip, expectedDataVersion);
    const source = await repository.history(db, schoolId, tripId);
    if (!days.length) {
        return { trip, at: manifestChangeInstant(source), restored: [] };
    }

    const activeElsewhere =
        await repository.activeRegistrationDayIdsOnOtherTrips(
            db,
            schoolId,
            tripId,
            days,
        );
    if (activeElsewhere.size) {
        throw unavailable();
    }
    const byDay = new Map(
        source
            .filter((row) => !row.effectiveTo)
            .map((row) => [row.registrationDayId, row]),
    );
    const destinations = new Map<
        string,
        { trip: LockedTrip; history: TripPassenger[]; count: number }
    >();
    const restored: {
        from: TripPassenger;
        previous: TripPassenger;
        tripStopId: string;
        plannedPassengerId: string | null;
    }[] = [];

    for (const day of [...days].sort()) {
        const from = byDay.get(day);
        const seen = new Set<string>();
        for (const previous of history.filter(
            (row) => row.registrationDayId === day,
        )) {
            const owner = locked.get(previous.tripId)!;
            if (seen.has(owner.id)) {
                continue;
            }
            seen.add(owner.id);
            if (
                !from ||
                previous.studentId !== from.studentId ||
                owner.status !== "PLANNED" ||
                owner.startedAt ||
                !owner.passengerManifestPreparedAt ||
                owner.direction !== trip.direction ||
                owner.serviceDate.getTime() !== trip.serviceDate.getTime() ||
                !owner.initialDriverId
            ) {
                continue;
            }
            const stop = recoveryStop(owner, previous);
            if (!stop) {
                continue;
            }
            const saved = destinations.get(owner.id);
            const ownerHistory =
                saved?.history ??
                (await repository.history(db, schoolId, owner.id));
            const count =
                saved?.count ??
                ownerHistory.filter((row) => !row.effectiveTo).length;
            if (
                ownerHistory.some(
                    (row) =>
                        !row.effectiveTo && row.studentId === from.studentId,
                )
            ) {
                continue;
            }
            try {
                const stops = await requireActiveStops(
                    db,
                    schoolId,
                    [stop.stopId],
                    true,
                );
                const activeStop = stops.get(stop.stopId);
                if (
                    !activeStop ||
                    activeStop.kind !== "SERVICE_POINT" ||
                    (owner.direction === "PICKUP"
                        ? !activeStop.allowsPickup
                        : !activeStop.allowsDropoff)
                ) {
                    continue;
                }
                await requireDriver(schoolId, owner.initialDriverId, db);
                await requireManifestCapacity(db, owner, count + 1);
                const plannedPassengerId =
                    previous.plannedPassengerId === null
                        ? null
                        : await currentPlannedPassengerId(
                              db,
                              schoolId,
                              owner,
                              from.registrationDayId,
                          );
                if (
                    previous.plannedPassengerId !== null &&
                    !plannedPassengerId
                ) {
                    continue;
                }
                restored.push({
                    from,
                    previous,
                    tripStopId: stop.id,
                    plannedPassengerId,
                });
                destinations.set(owner.id, {
                    trip: owner,
                    history: ownerHistory,
                    count: count + 1,
                });
                break;
            } catch (error) {
                if (
                    error instanceof ValidationError ||
                    error instanceof ConflictError
                ) {
                    continue;
                }
                throw error;
            }
        }
        if (restored.at(-1)?.from.registrationDayId !== day) {
            throw unavailable();
        }
    }

    const at = manifestChangeInstant([
        ...source,
        ...[...destinations.values()].flatMap(
            (destination) => destination.history,
        ),
    ]);
    for (const { from, previous, tripStopId, plannedPassengerId } of restored) {
        const owner = destinations.get(previous.tripId)!;
        const latest = owner.history.find(
            (row) => row.studentId === from.studentId,
        )!;
        const closed = await repository.close(
            db,
            schoolId,
            tripId,
            from.id,
            at,
        );
        if (closed.count !== 1) {
            throw unavailable();
        }
        await repository.create(db, {
            schoolId,
            tripId: owner.trip.id,
            studentId: from.studentId,
            registrationDayId: from.registrationDayId,
            plannedPassengerId,
            tripStopId,
            versionNo: latest.versionNo + 1,
            previousPassengerId: latest.id,
            disposition: "EXPECTED",
            stopChangeRequestId: previous.stopChangeRequestId,
            effectiveFrom: at,
            changedById: actor.accountId,
            changeReason: restorationReason,
        });
    }
    for (const { trip: owner } of destinations.values()) {
        const updated = await tripRepository.compareAndSet(
            db,
            schoolId,
            owner.id,
            owner.dataVersion,
            {},
        );
        if (updated.count !== 1) {
            throw unavailable();
        }
    }
    return {
        trip,
        at,
        restored: restored.map(({ from, previous, tripStopId }) => ({
            studentId: from.studentId,
            registrationDayId: from.registrationDayId,
            tripId: previous.tripId,
            tripStopId,
        })),
    };
}
