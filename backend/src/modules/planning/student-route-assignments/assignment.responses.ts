import { z } from "zod";
import { instant, localDate, localTime } from "../../../http/contracts/values";

const stopReference = z.object({
    id: z.uuid(),
    code: z.string(),
    name: z.string(),
});
export const assignmentSchema = z.object({
    registrationDayId: z.uuid(),
    registrationId: z.uuid(),
    student: stopReference,
    serviceDate: localDate,
    direction: z.enum(["PICKUP", "DROPOFF"]),
    approvedStop: stopReference.nullable(),
    eligible: z.boolean(),
    eligibilityReason: z
        .enum([
            "STUDENT_NOT_ACTIVE",
            "STOP_NOT_ACTIVE",
            "STALE_ROUTE_ASSIGNMENT",
        ])
        .nullable(),
    assignmentVersion: z.number().int().nonnegative(),
    assignment: z
        .object({
            routeId: z.uuid(),
            planVersionId: z.uuid(),
            plannedStopId: z.uuid(),
            routeCode: z.string(),
            label: z.string(),
            estimatedRideSeconds: z.number().int().nonnegative(),
            warningAcceptanceReason: z.string().nullable(),
            updatedById: z.uuid().nullable(),
            updatedAt: instant.nullable(),
        })
        .nullable(),
});
export const assignmentRouteSchema = z.object({
    routeId: z.uuid(),
    planVersionId: z.uuid(),
    routeCode: z.string(),
    label: z.string(),
    capacitySnapshot: z.number().int().positive(),
    vehicleCapacity: z.number().int().positive(),
    effectiveCapacity: z.number().int().positive(),
    assignedCount: z.number().int().nonnegative(),
    remainingSeats: z.number().int().nonnegative(),
    canAssign: z.boolean(),
    matchingStops: z.array(
        z.object({
            plannedStopId: z.uuid(),
            stopId: z.uuid(),
            plannedTime: localTime,
            estimatedRideSeconds: z.number().int().nonnegative(),
            rideWarning: z
                .object({ thresholdSeconds: z.number().nonnegative() })
                .nullable(),
        }),
    ),
});
