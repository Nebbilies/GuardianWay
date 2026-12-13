import { z } from "zod";
import { instant, localDate } from "../../../http/contracts/values";
import { tripStopSchema } from "./trip.responses";

export const actualAssignmentSchema = z.object({
    id: z.uuid(),
    tripId: z.uuid(),
    vehicleId: z.uuid(),
    driverId: z.uuid(),
    effectiveFrom: instant,
    effectiveTo: instant.nullable(),
});
export const trackingSessionSchema = z.object({
    id: z.uuid(),
    assignmentId: z.uuid(),
    sourceAccountId: z.uuid(),
    sourceDeviceKey: z.string(),
    effectiveFrom: instant,
    effectiveTo: instant.nullable(),
    startedAt: instant,
    endedAt: instant.nullable(),
});
export const driverTripSchema = z.object({
    id: z.uuid(),
    scheduleId: z.uuid(),
    scheduleKey: z.uuid(),
    serviceDate: localDate,
    direction: z.enum(["PICKUP", "DROPOFF"]),
    status: z.enum(["PLANNED", "OPEN", "COMPLETED", "CANCELLED"]),
    dataVersion: z.number().int().positive(),
    plannedStartAt: instant,
    startedAt: instant.nullable(),
    completedAt: instant.nullable(),
    cancellationReason: z.string().nullable(),
    cancelledAt: instant.nullable(),
    initialVehicleId: z.uuid().nullable(),
    initialDriverId: z.uuid().nullable(),
    passengerManifestPrepared: z.boolean(),
    passengerManifestPreparedAt: instant.nullable(),
    vehicle: z
        .object({ id: z.uuid(), code: z.string(), plateNumber: z.string() })
        .nullable(),
    driver: z
        .object({ id: z.uuid(), code: z.string(), name: z.string() })
        .nullable(),
    effectiveAssignment: actualAssignmentSchema.nullable(),
});
export const driverTripDetailSchema = driverTripSchema.extend({
    schedule: z.object({
        id: z.uuid(),
        scheduleKey: z.uuid(),
        routeId: z.uuid(),
        planVersionId: z.uuid(),
        routeCode: z.string(),
        routeLabel: z.string(),
    }),
    stops: z.array(tripStopSchema),
    trackingSession: trackingSessionSchema.nullable(),
});
export const tripStartResponseSchema = z.object({
    trip: driverTripDetailSchema,
    assignment: actualAssignmentSchema,
    trackingSession: trackingSessionSchema,
});
