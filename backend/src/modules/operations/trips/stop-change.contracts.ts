import { z } from "zod";
import { instant, localDate } from "../../../http/contracts/values";

export const stopChangeStatus = z.enum(["PENDING", "APPROVED", "REJECTED"]);
export type StopChangeStatus = z.infer<typeof stopChangeStatus>;

export const stopChangeDirection = z.enum(["PICKUP", "DROPOFF"]);

export const stopChangeBody = z
    .object({
        studentId: z.uuid(),
        serviceDate: localDate,
        direction: stopChangeDirection,
        requestedStopId: z.uuid(),
        reason: z.string().trim().min(1).max(1000).optional(),
    })
    .strict();
export type StopChangeBody = z.infer<typeof stopChangeBody>;

export const stopChangeListQuery = z
    .object({
        page: z.coerce.number().int().min(1).max(100000).default(1),
        limit: z.coerce.number().int().min(1).max(100).default(10),
        status: stopChangeStatus.optional(),
        serviceDate: localDate.optional(),
        direction: stopChangeDirection.optional(),
        studentId: z.uuid().optional(),
        tripId: z.uuid().optional(),
    })
    .strict();
export type StopChangeListQuery = z.infer<typeof stopChangeListQuery>;

export const newTripStopInput = z
    .object({
        sequenceNo: z.number().int().min(1).max(500),
        plannedAt: instant,
    })
    .strict();

export const stopChangeApproveBody = z
    .object({
        reviewNote: z.string().trim().min(1).max(1000),
        expectedTripDataVersion: z.number().int().positive().optional(),
        targetTripId: z.uuid().optional(),
        newTripStop: newTripStopInput.optional(),
    })
    .strict()
    .refine((value) => !(value.targetTripId && value.newTripStop), {
        message: "targetTripId and newTripStop cannot be combined",
        path: ["targetTripId"],
    });
export type StopChangeApproveBody = z.infer<typeof stopChangeApproveBody>;

export const stopChangeRejectBody = z
    .object({
        reviewNote: z.string().trim().min(1).max(1000),
    })
    .strict();
export type StopChangeRejectBody = z.infer<typeof stopChangeRejectBody>;

export const stopChangeStopRef = z.object({
    id: z.uuid(),
    code: z.string(),
    name: z.string(),
    address: z.string(),
});

export const stopChangeStudentRef = z.object({
    id: z.uuid(),
    code: z.string(),
    name: z.string(),
});

export const stopChangeActorRef = z.object({
    id: z.uuid(),
    displayName: z.string(),
});

export const stopChangeTripSummary = z.object({
    id: z.uuid(),
    serviceDate: localDate,
    direction: stopChangeDirection,
    status: z.enum(["PLANNED", "OPEN", "COMPLETED", "CANCELLED"]),
    plannedStartAt: instant,
    dataVersion: z.number().int().positive(),
    routeCode: z.string(),
    routeLabel: z.string(),
});

export const stopChangeCandidateTrip = z.object({
    id: z.uuid(),
    plannedStartAt: instant,
    dataVersion: z.number().int().positive(),
    routeCode: z.string(),
    routeLabel: z.string(),
    tripStopId: z.uuid(),
    sequenceNo: z.number().int().positive(),
    plannedAt: instant,
    currentPassengerCount: z.number().int().min(0),
    effectiveCapacity: z.number().int().min(0),
    hasCapacity: z.boolean(),
});

export const stopChangeBaseResponse = z.object({
    id: z.uuid(),
    tripId: z.uuid().nullable(),
    registrationDayId: z.uuid(),
    student: stopChangeStudentRef,
    serviceDate: localDate,
    direction: stopChangeDirection,
    fromStop: stopChangeStopRef,
    requestedStop: stopChangeStopRef,
    status: stopChangeStatus,
    reason: z.string().nullable(),
    submittedAt: instant,
    reviewedAt: instant.nullable(),
    reviewNote: z.string().nullable(),
    appliedAt: instant.nullable(),
});

export const stopChangeCoordinatorContext = z.object({
    submittedBy: stopChangeActorRef,
    reviewedBy: stopChangeActorRef.nullable(),
    trip: stopChangeTripSummary.nullable(),
    currentStop: stopChangeStopRef.nullable(),
    stopAlreadyOnTrip: z.boolean(),
    canApprove: z.boolean(),
    blockingReason: z.string().nullable(),
    candidateTrips: z.array(stopChangeCandidateTrip),
});

export const stopChangeDetailResponse = stopChangeBaseResponse.extend({
    coordinator: stopChangeCoordinatorContext.optional(),
});
