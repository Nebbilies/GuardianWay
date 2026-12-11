import {
    requireSerializableTransaction,
    type Database,
} from "../../../config/database";
import { ConflictError, ValidationError } from "../../../errors/http-errors";
import {
    assignmentWindow,
    assignmentWindowsOverlap,
    type AssignmentStop,
} from "./assignment-availability.policy";
import { assignmentAvailabilityRepository } from "./assignment-availability.repository";

function invalidEvidence(): never {
    throw new ConflictError(
        "Saved assignment times or running assignment are invalid; contact the coordinator",
        "TRIP_ASSIGNMENT_WINDOW_INVALID",
    );
}

export async function requireTripAssignmentAvailability(
    database: Database,
    schoolId: string,
    proposal: {
        vehicleId: string | null;
        driverId: string | null;
        plannedStartAt: Date;
        stops: readonly AssignmentStop[];
        excludeTripId?: string;
        checkAt?: Date;
    },
) {
    await requireSerializableTransaction(database);
    if (!proposal.vehicleId || !proposal.driverId) {
        invalidEvidence();
    }
    const window = assignmentWindow(proposal.plannedStartAt, proposal.stops);
    if (!window) {
        throw new ValidationError(
            "Trip requires ordered stop times and a positive planned duration",
        );
    }
    const checkAt = proposal.checkAt ?? new Date();
    const candidates = await assignmentAvailabilityRepository.candidates(
        database,
        schoolId,
        proposal.vehicleId,
        proposal.driverId,
        proposal.excludeTripId,
    );
    let vehicleConflict = false;
    let driverConflict = false;
    for (const trip of candidates) {
        let vehicleId = trip.initialVehicleId;
        let driverId = trip.initialDriverId;
        if (trip.status === "OPEN") {
            const assignments = trip.TripAssignmentByTripId;
            if (
                assignments.length !== 1 ||
                assignments[0]!.effectiveFrom > checkAt
            ) {
                invalidEvidence();
            }
            vehicleId = assignments[0]!.vehicleId;
            driverId = assignments[0]!.driverId;
        }
        if (
            vehicleId !== proposal.vehicleId &&
            driverId !== proposal.driverId
        ) {
            continue;
        }
        const savedWindow = assignmentWindow(
            trip.plannedStartAt,
            trip.TripStopByTripId,
        );
        if (!savedWindow || !vehicleId || !driverId) {
            invalidEvidence();
        }
        if (assignmentWindowsOverlap(window, savedWindow)) {
            vehicleConflict ||= vehicleId === proposal.vehicleId;
            driverConflict ||= driverId === proposal.driverId;
        }
    }
    if (vehicleConflict) {
        throw new ConflictError(
            "Vehicle is reserved by an overlapping trip; choose another vehicle or time",
            "TRIP_VEHICLE_TIME_CONFLICT",
        );
    }
    if (driverConflict) {
        throw new ConflictError(
            "Driver is reserved by an overlapping trip; choose another driver or time",
            "TRIP_DRIVER_TIME_CONFLICT",
        );
    }
}
