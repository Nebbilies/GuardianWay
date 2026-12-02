import { z } from "zod";
import { instant, localDate } from "../../../http/contracts/values";

const referenceSchema = z.object({
    id: z.uuid(),
    code: z.string(),
    name: z.string(),
});

export const registrationDaySchema = z.object({
    id: z.uuid(),
    serviceDate: localDate,
    direction: z.enum(["PICKUP", "DROPOFF"]),
    requestedStop: referenceSchema.nullable(),
    requestedAddress: z.string().nullable(),
    approvedStop: referenceSchema.nullable(),
});

export const registrationReviewSchema = z.object({
    reviewer: z.string(),
    reviewedAt: instant,
});

export const registrationSchema = z.object({
    id: z.uuid(),
    student: referenceSchema,
    status: z.enum(["PENDING", "APPROVED", "REJECTED"]),
    submittedAt: instant,
    submittedBy: z.string(),
    reviewNote: z.string().nullable(),
    review: registrationReviewSchema.nullable(),
    days: z.array(registrationDaySchema),
});

export const linkedStudentSchema = z.object({
    id: z.uuid(),
    code: z.string(),
    name: z.string(),
    classLabel: z.string().nullable(),
    status: z.string(),
    canTrack: z.boolean(),
    canRequest: z.boolean(),
});

export const linkedStudentsResponseSchema = z.object({
    data: z.array(linkedStudentSchema),
});

export const servicePointOptionSchema = z.object({
    id: z.uuid(),
    code: z.string(),
    name: z.string(),
    address: z.string(),
    allowsPickup: z.boolean(),
    allowsDropoff: z.boolean(),
});

export const servicePointsResponseSchema = z.object({
    data: z.array(servicePointOptionSchema),
});
