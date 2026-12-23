import type { Prisma } from "@prisma/client";
import { transaction, type Database } from "../../../config/database";
import { NotFoundError } from "../../../errors/http-errors";
import {
    requireSchoolRoles,
    type Principal,
    type SchoolPrincipal,
} from "../../../http/principal";
import { dateText } from "../../../utils/school-time";
import { gpsQualityStatus } from "./gps.contracts";
import { requireTripReader } from "./trip-access.service";
import {
    trackingPage,
    tripTrackingDetailQuery,
    tripTrackingDetailSchema,
    tripTrackingQuery,
    tripTrackingStatus,
    tripTrackingSummarySchema,
    type TripTrackingDetail,
    type TripTrackingSummary,
} from "./trip-tracking.contracts";
import {
    evaluateFreshness,
    resolveStaleThreshold,
} from "./trip-tracking.policy";
import * as repository from "./trip-tracking.repository";
import type {
    LatestPositionRow,
    ParentTripStudentRow,
    TrackingAssignmentRecord,
    TrackingTripRecord,
} from "./trip-tracking.repository";

async function authorizeFilters(
    db: Database,
    actor: SchoolPrincipal,
    tripId?: string,
    studentId?: string,
) {
    const school = await requireTripReader(db, actor);
    if (tripId) {
        if (!(await repository.visibleTrip(db, actor, tripId, studentId))) {
            throw new NotFoundError();
        }
    } else if (
        studentId &&
        !(await repository.visibleStudent(db, actor, studentId))
    ) {
        throw new NotFoundError();
    }
    return school.timezone;
}

function readSnapshotFields(snapshot: Prisma.JsonValue | null | undefined) {
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
        return {
            code: null,
            name: null,
            latitude: null,
            longitude: null,
        };
    }
    const record = snapshot as Record<string, unknown>;
    return {
        code: typeof record.code === "string" ? record.code : null,
        name: typeof record.name === "string" ? record.name : null,
        latitude:
            typeof record.latitude === "number" &&
            Number.isFinite(record.latitude)
                ? record.latitude
                : null,
        longitude:
            typeof record.longitude === "number" &&
            Number.isFinite(record.longitude)
                ? record.longitude
                : null,
    };
}

function pickEffectiveAssignment(
    trip: TrackingTripRecord,
    assignments: TrackingAssignmentRecord[],
    evaluatedAt: Date,
) {
    if (!trip.startedAt) {
        return null;
    }
    if (trip.status === "OPEN") {
        return (
            assignments.find(
                ({ effectiveFrom, effectiveTo }) =>
                    effectiveFrom <= evaluatedAt &&
                    (!effectiveTo || effectiveTo > evaluatedAt),
            ) ?? null
        );
    }
    const closedAt = trip.completedAt ?? trip.cancelledAt;
    return closedAt
        ? (assignments.find(({ effectiveFrom }) => effectiveFrom < closedAt) ??
              null)
        : null;
}

function projectSummary(params: {
    trip: TrackingTripRecord;
    assignments: TrackingAssignmentRecord[];
    position: LatestPositionRow | null;
    students: ParentTripStudentRow[] | null;
    includeCoordinatorFields: boolean;
    evaluatedAt: Date;
}): TripTrackingSummary {
    const {
        trip,
        assignments,
        position,
        students,
        includeCoordinatorFields,
        evaluatedAt,
    } = params;
    const status = tripTrackingStatus.parse(trip.status);
    const effectiveAssignment = pickEffectiveAssignment(
        trip,
        assignments,
        evaluatedAt,
    );
    const vehicle =
        effectiveAssignment?.vehicleIdRef ??
        (status === "OPEN" ? null : trip.initialVehicleIdRef);
    const driver = includeCoordinatorFields
        ? (effectiveAssignment?.driverIdRef ??
          (status === "OPEN" ? null : trip.initialDriverIdRef))
        : null;
    const threshold = resolveStaleThreshold(
        trip.operatingPolicyIdRef?.gpsStaleSeconds,
    );
    const freshness = evaluateFreshness({
        tripStatus: status,
        latestMeasuredAt: position?.measuredAt ?? null,
        evaluatedAt,
        threshold,
    });
    const latestPosition = position
        ? {
              id: position.id,
              measuredAt: position.measuredAt.toISOString(),
              receivedAt: position.receivedAt.toISOString(),
              latitude: Number(position.latitude),
              longitude: Number(position.longitude),
              accuracyMetres:
                  position.accuracyMetres === null
                      ? null
                      : Number(position.accuracyMetres),
              qualityStatus: gpsQualityStatus.parse(position.qualityStatus),
              qualityReason: position.qualityReason,
              vehicleId: position.vehicleId,
              vehicleCode: position.vehicleCode,
              assignmentId: includeCoordinatorFields
                  ? position.assignmentId
                  : null,
          }
        : null;

    return tripTrackingSummarySchema.parse({
        trip: {
            id: trip.id,
            serviceDate: dateText(trip.serviceDate),
            direction: trip.direction,
            status,
            plannedStartAt: trip.plannedStartAt.toISOString(),
            startedAt: trip.startedAt?.toISOString() ?? null,
            completedAt: trip.completedAt?.toISOString() ?? null,
            cancelledAt: trip.cancelledAt?.toISOString() ?? null,
            trackingActive: status === "OPEN",
        },
        vehicle: vehicle
            ? {
                  id: vehicle.id,
                  code: vehicle.code,
                  plateNumber: vehicle.plateNumber,
              }
            : null,
        driver: driver
            ? {
                  id: driver.id,
                  code: driver.code,
                  fullName: driver.fullName,
              }
            : null,
        latestPosition,
        freshness,
        students: students
            ? students.map((row) => {
                  const snap = readSnapshotFields(row.stopSnapshot);
                  return {
                      studentId: row.studentId,
                      studentCode: row.studentCode,
                      fullName: row.fullName,
                      plannedTripStopId: row.plannedTripStopId,
                      plannedStopName: snap.name,
                      plannedAt: row.plannedAt?.toISOString() ?? null,
                      disposition: row.disposition,
                  };
              })
            : null,
    });
}

export function listTripTracking(principal: Principal, filters: unknown) {
    const actor = requireSchoolRoles(principal, ["PARENT", "SCHOOL_ADMIN"]);
    const query = tripTrackingQuery.parse(filters);
    return transaction(async (db) => {
        const timezone = await authorizeFilters(
            db,
            actor,
            query.tripId,
            query.studentId,
        );
        const evaluatedAt = new Date();
        const { ids, total } = await repository.tripKeys(db, actor, query);
        if (!ids.length) {
            return trackingPage([], total, query, timezone);
        }
        const [trips, assignments, positions, parentStudents] =
            await Promise.all([
                repository.tripsById(db, actor.schoolId, ids),
                repository.tripAssignments(db, actor.schoolId, ids),
                repository.latestPositionsByTrip(
                    db,
                    actor.schoolId,
                    ids,
                    evaluatedAt,
                ),
                actor.role === "PARENT"
                    ? repository.parentTripStudents(
                          db,
                          actor,
                          ids,
                          query.studentId,
                      )
                    : Promise.resolve(null),
            ]);
        const assignmentsByTrip = new Map<string, TrackingAssignmentRecord[]>();
        for (const assignment of assignments) {
            const list = assignmentsByTrip.get(assignment.tripId) ?? [];
            list.push(assignment);
            assignmentsByTrip.set(assignment.tripId, list);
        }
        const positionsByTrip = new Map(
            positions.map((pos) => [pos.tripId, pos]),
        );
        const studentsByTrip = new Map<string, ParentTripStudentRow[]>();
        if (parentStudents) {
            for (const row of parentStudents) {
                const list = studentsByTrip.get(row.tripId) ?? [];
                list.push(row);
                studentsByTrip.set(row.tripId, list);
            }
        }
        const includeCoordinatorFields = actor.role === "SCHOOL_ADMIN";
        const data = trips.map((trip) =>
            projectSummary({
                trip,
                assignments: assignmentsByTrip.get(trip.id) ?? [],
                position: positionsByTrip.get(trip.id) ?? null,
                students:
                    actor.role === "PARENT"
                        ? (studentsByTrip.get(trip.id) ?? [])
                        : null,
                includeCoordinatorFields,
                evaluatedAt,
            }),
        );
        return trackingPage(data, total, query, timezone);
    }, "RepeatableRead");
}

export function readTripTracking(
    principal: Principal,
    tripId: string,
    filters: unknown,
): Promise<TripTrackingDetail> {
    const actor = requireSchoolRoles(principal, ["PARENT", "SCHOOL_ADMIN"]);
    const query = tripTrackingDetailQuery.parse(filters);
    return transaction(async (db) => {
        const timezone = await authorizeFilters(
            db,
            actor,
            tripId,
            query.studentId,
        );
        const evaluatedAt = new Date();
        const [trips, assignments, positions, parentStudents, stops] =
            await Promise.all([
                repository.tripsById(db, actor.schoolId, [tripId]),
                repository.tripAssignments(db, actor.schoolId, [tripId]),
                repository.latestPositionsByTrip(
                    db,
                    actor.schoolId,
                    [tripId],
                    evaluatedAt,
                ),
                actor.role === "PARENT"
                    ? repository.parentTripStudents(
                          db,
                          actor,
                          [tripId],
                          query.studentId,
                      )
                    : Promise.resolve(null),
                repository.activeTripStops(db, actor.schoolId, tripId),
            ]);
        const trip = trips[0];
        if (!trip) {
            throw new NotFoundError();
        }
        const summary = projectSummary({
            trip,
            assignments,
            position: positions[0] ?? null,
            students: actor.role === "PARENT" ? (parentStudents ?? []) : null,
            includeCoordinatorFields: actor.role === "SCHOOL_ADMIN",
            evaluatedAt,
        });
        return tripTrackingDetailSchema.parse({
            ...summary,
            plannedStops: stops.map((stop) => {
                const snap = readSnapshotFields(stop.stopSnapshot);
                return {
                    tripStopId: stop.id,
                    stopId: stop.stopId,
                    sequenceNo: stop.sequenceNo,
                    code: snap.code,
                    name: snap.name,
                    latitude: snap.latitude,
                    longitude: snap.longitude,
                    plannedAt: stop.plannedAt.toISOString(),
                };
            }),
            schoolTimezone: timezone,
        });
    }, "RepeatableRead");
}
