import { z } from "zod";
import { instant, localDate } from "../../../http/contracts/values";

const stopChangeId = z.uuid().toLowerCase();
const dbText = z
    .string()
    .trim()
    .min(1)
    .max(1000)
    .refine(
        (value) => !value.includes("\u0000") && !/[\uD800-\uDFFF]/u.test(value),
        "Invalid characters in stop-change text",
    );
export const stopChangeIdParams = z.object({ id: stopChangeId });

export const stopChangeStatus = z.enum(["PENDING", "APPROVED", "REJECTED"]);
export type StopChangeStatus = z.infer<typeof stopChangeStatus>;

export const stopChangeDirection = z.enum(["PICKUP", "DROPOFF"]);

export const stopChangeContextQuery = z
    .object({
        studentId: stopChangeId,
        serviceDate: localDate,
        direction: stopChangeDirection,
    })
    .strict();

export const stopChangeBody = stopChangeContextQuery.extend({
    requestId: stopChangeId.optional(),
    requestedStopId: stopChangeId,
    reason: dbText.optional(),
});
export type StopChangeBody = z.infer<typeof stopChangeBody>;

export const stopChangeListQuery = z
    .object({
        page: z.coerce.number().int().min(1).max(100000).default(1),
        limit: z.coerce.number().int().min(1).max(100).default(10),
        status: stopChangeStatus.optional(),
        serviceDate: localDate.optional(),
        direction: stopChangeDirection.optional(),
        studentId: stopChangeId.optional(),
        tripId: stopChangeId.optional(),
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
        reviewNote: dbText,
        expectedTripDataVersion: z.number().int().positive().optional(),
        targetTripId: stopChangeId.optional(),
        expectedTargetTripDataVersion: z.number().int().positive().optional(),
        newTripStop: newTripStopInput.optional(),
    })
    .strict()
    .refine((value) => !(value.targetTripId && value.newTripStop), {
        message: "targetTripId and newTripStop cannot be combined",
        path: ["targetTripId"],
    })
    .refine(
        (value) =>
            value.expectedTargetTripDataVersion === undefined ||
            value.targetTripId !== undefined,
        {
            message: "expectedTargetTripDataVersion requires targetTripId",
            path: ["expectedTargetTripDataVersion"],
        },
    );
export type StopChangeApproveBody = z.infer<typeof stopChangeApproveBody>;

export const stopChangeRejectBody = z
    .object({
        reviewNote: dbText,
    })
    .strict();
export type StopChangeRejectBody = z.infer<typeof stopChangeRejectBody>;

export const stopChangeStopRef = z.object({
    id: stopChangeId,
    code: z.string(),
    name: z.string(),
    address: z.string(),
});

export const stopChangeContextResponse = z.object({
    tripId: stopChangeId,
    plannedStartAt: instant,
    currentStop: stopChangeStopRef,
});

export const stopChangeStudentRef = z.object({
    id: stopChangeId,
    code: z.string(),
    name: z.string(),
});

export const stopChangeActorRef = z.object({
    id: stopChangeId,
    displayName: z.string(),
});

export const stopChangeTripSummary = z.object({
    id: stopChangeId,
    serviceDate: localDate,
    direction: stopChangeDirection,
    status: z.enum(["PLANNED", "OPEN", "COMPLETED", "CANCELLED"]),
    plannedStartAt: instant,
    dataVersion: z.number().int().positive(),
    routeCode: z.string(),
    routeLabel: z.string(),
});

export const stopChangeCandidateTrip = z.object({
    id: stopChangeId,
    plannedStartAt: instant,
    dataVersion: z.number().int().positive(),
    routeCode: z.string(),
    routeLabel: z.string(),
    tripStopId: stopChangeId,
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
