import type { Database } from "../../../config/database";

export const assignmentAvailabilityRepository = {
    candidates(
        database: Database,
        schoolId: string,
        vehicleId: string,
        driverId: string,
        excludeTripId?: string,
    ) {
        return database.trip.findMany({
            where: {
                schoolId,
                id: excludeTripId ? { not: excludeTripId } : undefined,
                OR: [
                    {
                        status: "PLANNED",
                        OR: [
                            { initialVehicleId: vehicleId },
                            { initialDriverId: driverId },
                        ],
                    },
                    {
                        status: "OPEN",
                        OR: [
                            { initialVehicleId: vehicleId },
                            { initialDriverId: driverId },
                            {
                                TripAssignmentByTripId: {
                                    some: {
                                        effectiveTo: null,
                                        OR: [{ vehicleId }, { driverId }],
                                    },
                                },
                            },
                        ],
                    },
                ],
            },
            select: {
                id: true,
                status: true,
                plannedStartAt: true,
                initialVehicleId: true,
                initialDriverId: true,
                TripStopByTripId: {
                    where: { schoolId, effectiveTo: null },
                    select: { sequenceNo: true, plannedAt: true },
                    orderBy: { sequenceNo: "asc" },
                },
                TripAssignmentByTripId: {
                    where: { schoolId, effectiveTo: null },
                    select: {
                        vehicleId: true,
                        driverId: true,
                        effectiveFrom: true,
                    },
                },
            },
            orderBy: { id: "asc" },
        });
    },
};
