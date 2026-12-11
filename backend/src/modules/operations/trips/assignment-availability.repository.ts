import type { Database } from "../../../config/database";

export const assignmentAvailabilityRepository = {
    candidates(
        database: Database,
        schoolId: string,
        vehicleId: string,
        driverId: string,
        checkAt: Date,
        excludeTripId?: string,
    ) {
        const notEnded = {
            OR: [{ effectiveTo: null }, { effectiveTo: { gt: checkAt } }],
        };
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
                                    // A future assignment can identify a trip with no effective assignment yet.
                                    some: {
                                        schoolId,
                                        AND: [
                                            notEnded,
                                            {
                                                OR: [
                                                    { vehicleId },
                                                    { driverId },
                                                ],
                                            },
                                        ],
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
                    where: {
                        schoolId,
                        effectiveFrom: { lte: checkAt },
                        ...notEnded,
                    },
                    select: {
                        vehicleId: true,
                        driverId: true,
                    },
                },
            },
            orderBy: { id: "asc" },
        });
    },
};
