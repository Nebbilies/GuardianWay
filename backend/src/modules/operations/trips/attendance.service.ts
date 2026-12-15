import type { AttendanceEvent } from "@prisma/client";
import type { Database } from "../../../config/database";
import {
    AuthorizationError,
    ConflictError,
    NotFoundError,
    ValidationError,
} from "../../../errors/http-errors";
import {
    requireSchoolRoles,
    type Principal,
    type SchoolPrincipal,
} from "../../../http/principal";
import { requireLinkedAccount } from "../../system/accounts";
import { readSchool } from "../../system/schools";
import { recordAudit, type RequestMetadata } from "../../system/audit";
import {
    manualAttendanceBody,
    type ManualAttendance,
} from "./attendance.contracts";
import {
    projectAttendance,
    requireMovement,
    sameOperation,
} from "./attendance.policy";
import {
    attendanceRepository as repository,
    AttendanceKeyCollision,
} from "./attendance.repository";
import type { AttendanceStatus } from "./attendance.responses";
import { lockManifestTrip, manifestTransaction } from "./manifest.service";
import { authorizeTripDriver } from "./trip-access.service";

function invalidContext(): never {
    throw new ConflictError(
        "Refresh the trip, assignment and passenger list",
        "ATTENDANCE_CONTEXT_INVALID",
    );
}

async function requireActiveAccount(db: Database, actor: SchoolPrincipal) {
    try {
        const account = await requireLinkedAccount(
            db,
            actor.schoolId,
            actor.accountId,
            "DRIVER",
        );
        const school = await readSchool(actor.schoolId, db, true);
        if (
            account.status !== "ACTIVE" ||
            !school ||
            school.deletedAt ||
            school.status !== "ACTIVE"
        ) {
            throw new AuthorizationError();
        }
    } catch (error) {
        if (error instanceof ValidationError) {
            throw new AuthorizationError();
        }
        throw error;
    }
}

function receipt(
    event: AttendanceEvent,
    vehicleId: string,
    attendanceStatus: AttendanceStatus,
    dataVersion: number,
    replayed: boolean,
) {
    return {
        event: {
            id: event.id,
            tripId: event.tripId,
            tripPassengerId: event.tripPassengerId,
            studentId: event.studentId,
            assignmentId: event.assignmentId,
            vehicleId,
            tripStopId: event.tripStopId,
            eventKind: event.eventKind,
            method: event.method,
            occurredAt: event.occurredAt,
            createdAt: event.createdAt,
        },
        attendanceStatus,
        dataVersion,
        replayed,
    };
}

async function record(
    db: Database,
    actor: SchoolPrincipal,
    id: string,
    input: ManualAttendance,
    metadata: RequestMetadata,
    replayOnly: boolean,
) {
    const { schoolId, accountId } = actor;
    const trip = await lockManifestTrip(db, schoolId, id);
    await requireActiveAccount(db, actor);
    const at = new Date();
    const profile = await authorizeTripDriver(db, actor, trip, at);

    // Only an authorized original caller can recover a receipt. Its event is
    // immutable, but the student may have alighted since a lost response.
    const saved = await repository.byKey(db, schoolId, input.operationKey);
    if (saved) {
        if (!sameOperation(saved, trip.id, accountId, input)) {
            throw new ConflictError(
                "This operation key has already been used",
                "ATTENDANCE_OPERATION_CONFLICT",
            );
        }
        const originalAssignment = saved.assignmentIdRef;
        if (
            originalAssignment.tripId !== trip.id ||
            saved.occurredAt < originalAssignment.effectiveFrom ||
            (originalAssignment.effectiveTo !== null &&
                saved.occurredAt >= originalAssignment.effectiveTo) ||
            saved.tripPassengerIdRef?.tripId !== trip.id ||
            saved.tripPassengerIdRef.studentId !== saved.studentId ||
            (saved.tripStopId &&
                !trip.stopHistory.some((row) => row.id === saved.tripStopId))
        ) {
            invalidContext();
        }
        const facts = await repository.history(
            db,
            schoolId,
            trip.id,
            saved.studentId,
        );
        return receipt(
            saved,
            originalAssignment.vehicleId,
            projectAttendance(facts).status,
            trip.dataVersion,
            true,
        );
    }
    if (replayOnly) {
        throw new ConflictError(
            "Could not confirm the saved operation. Retry with the original key",
            "MANIFEST_CONCURRENT_CHANGE",
        );
    }
    if (trip.status !== "OPEN") {
        throw new ConflictError(
            "Attendance requires an open trip",
            "TRIP_NOT_OPEN",
        );
    }
    if (
        !trip.startedAt ||
        !trip.startedById ||
        trip.startedAt > at ||
        !trip.passengerManifestPreparedAt ||
        trip.passengerManifestPreparedAt > trip.startedAt ||
        trip.completedAt ||
        trip.cancelledAt ||
        trip.cancelledById ||
        trip.cancellationReason !== null ||
        trip.closedReconciliationId
    ) {
        invalidContext();
    }

    const assignment = await repository.assignment(db, schoolId, trip.id, at);
    if (
        !assignment ||
        assignment.driverId !== profile?.id ||
        assignment.id !== input.expectedAssignmentId
    ) {
        invalidContext();
    }
    const passenger = await repository.passenger(
        db,
        schoolId,
        trip.id,
        input.tripPassengerId,
    );
    if (!passenger) {
        throw new NotFoundError(
            "Passenger not found on this trip. Check with school dispatch",
        );
    }
    const stop = input.tripStopId
        ? trip.stops.find((row) => row.id === input.tripStopId)
        : undefined;
    if (
        passenger.effectiveTo ||
        passenger.effectiveFrom > at ||
        !trip.stops.some(
            (row) => row.id === passenger.tripStopId && row.effectiveFrom <= at,
        ) ||
        (input.tripStopId && !stop) ||
        (input.eventKind === "BOARD" &&
            (passenger.disposition !== "EXPECTED" ||
                passenger.absenceRequestId))
    ) {
        invalidContext();
    }

    const { occurredAt } = input;
    if (
        occurredAt > at ||
        occurredAt < trip.startedAt ||
        occurredAt < assignment.effectiveFrom ||
        occurredAt < passenger.effectiveFrom ||
        (stop && occurredAt < stop.effectiveFrom)
    ) {
        throw new ConflictError(
            "Check the observation time and the active trip context",
            "ATTENDANCE_TIME_INVALID",
        );
    }

    const prior = projectAttendance(
        await repository.history(db, schoolId, trip.id, passenger.studentId),
    );
    const status = requireMovement(prior, input, assignment.vehicleId);
    const event = await repository.insert(db, {
        schoolId,
        tripId: trip.id,
        studentId: passenger.studentId,
        assignmentId: assignment.id,
        tripPassengerId: passenger.id,
        tripStopId: stop?.id ?? null,
        eventKind: input.eventKind,
        method: "MANUAL_ONLINE",
        occurredAt,
        createdAt: at,
        recordedById: accountId,
        reason: input.reason,
        outsideManifest: false,
        operationKey: input.operationKey,
    });
    const changed = await repository.advanceVersion(
        db,
        schoolId,
        trip.id,
        trip.dataVersion,
        trip.startedAt,
    );
    if (changed.count !== 1) {
        throw new ConflictError(
            "Trip changed. Reload before continuing",
            "TRIP_VERSION_CONFLICT",
        );
    }
    const dataVersion = trip.dataVersion + 1;
    await recordAudit(
        db,
        actor,
        {
            action: "trip.attendance.recorded",
            subjectKind: "ATTENDANCE_EVENT",
            subjectReference: event.id,
            reason: input.reason,
            before: {
                attendanceStatus: prior.status,
                dataVersion: trip.dataVersion,
            },
            after: {
                tripId: trip.id,
                tripPassengerId: passenger.id,
                assignmentId: assignment.id,
                eventKind: input.eventKind,
                attendanceStatus: status,
                dataVersion,
            },
        },
        metadata,
    );
    return receipt(event, assignment.vehicleId, status, dataVersion, false);
}

export const attendanceService = {
    async manual(
        actor: Principal,
        id: string,
        body: unknown,
        metadata: RequestMetadata = {},
    ) {
        const driver = requireSchoolRoles(actor, ["DRIVER"]);
        const input = manualAttendanceBody.parse(body);
        const attempt = (replayOnly: boolean) =>
            manifestTransaction((db) =>
                record(db, driver, id, input, metadata, replayOnly),
            );
        try {
            return await attempt(false);
        } catch (error) {
            if (!(error instanceof AttendanceKeyCollision)) {
                throw error;
            }
            // The conflicting key may have been inserted under another trip's lock.
            // The original transaction is aborted. Authorize and read once afresh.
            return attempt(true);
        }
    },
};
