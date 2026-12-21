import { z } from "zod";
import { direction } from "../../../http/normalization";
import { localDateSchema } from "../../../utils/school-time";
import { attendanceStatus } from "./attendance.responses";

export const absenceStatus = z.enum([
    "APPLIED",
    "PENDING_COORDINATOR",
    "NEEDS_CLARIFICATION",
    "REJECTED",
]);
export type AbsenceStatus = z.infer<typeof absenceStatus>;

export const absenceBody = z
    .object({
        studentId: z.uuid(),
        tripId: z.uuid().optional(),
        serviceDate: localDateSchema,
        direction,
        reason: z.string().trim().max(1000).optional(),
    })
    .strict();

export const absenceResponse = z.object({
    id: z.uuid(),
    tripId: z.uuid(),
    studentId: z.uuid(),
    serviceDate: localDateSchema,
    direction,
    status: absenceStatus,
    appliedAt: z.date().nullable(),
});

export const relatedTripResponse = z.object({
    id: z.uuid(),
    status: z.enum(["PLANNED", "OPEN", "COMPLETED", "CANCELLED"]),
    plannedStartAt: z.date(),
    timezone: z.string(),
});

export const absenceDetailResponse = absenceResponse.extend({
    tripId: z.uuid().nullable(),
    reason: z.string().nullable(),
    submittedAt: z.date(),
    processedAt: z.date().nullable(),
    resolutionNote: z.string().nullable(),
    relatedTrip: relatedTripResponse.nullable(),
});

export const parentAbsenceRowResponse = absenceResponse.extend({
    tripId: z.uuid().nullable(),
    studentName: z.string(),
    submittedAt: z.date(),
    processedAt: z.date().nullable(),
    resolutionNote: z.string().nullable(),
    relatedTrip: relatedTripResponse.nullable(),
});

export const absencePageQuery = z
    .object({
        page: z.coerce.number().int().min(1).max(100000).default(1),
        limit: z.coerce.number().int().min(1).max(100).default(10),
    })
    .strict();

export const absenceDecisionBody = z
    .object({
        resolutionNote: z
            .string()
            .trim()
            .min(1)
            .max(1000)
            .refine(
                (value) =>
                    !value.includes("\u0000") &&
                    !/[\uD800-\uDFFF]/u.test(value),
                "Invalid characters in resolution note",
            ),
        expectedProcessedAt: z.iso.datetime().nullable(),
    })
    .strict();

export const absenceClarifyBody = absenceDecisionBody;

const serviceMilestone = z.enum([
    "BEFORE_PICKUP_STOP",
    "BEFORE_SCHOOL_DEPARTURE",
]);

export const absenceApproveBody = absenceDecisionBody
    .extend({
        expectedTripDataVersion: z.number().int().positive(),
        verification: z.strictObject({
            notBoarded: z.literal(true),
            serviceMilestone,
        }),
    })
    .meta({
        examples: [
            {
                resolutionNote:
                    "Confirmed with the driver before the pickup stop",
                expectedProcessedAt: null,
                expectedTripDataVersion: 2,
                verification: {
                    notBoarded: true,
                    serviceMilestone: "BEFORE_PICKUP_STOP",
                },
            },
        ],
    });

export const absenceQueueQuery = absencePageQuery
    .extend({
        status: z
            .enum(["PENDING_COORDINATOR", "NEEDS_CLARIFICATION"])
            .optional(),
        serviceDate: localDateSchema.optional(),
        direction: direction.optional(),
        tripId: z.uuid().optional(),
    })
    .strict();
export type AbsenceQueueQuery = z.infer<typeof absenceQueueQuery>;

export const absenceCoordinatorContext = z.object({
    student: z.object({
        id: z.uuid(),
        code: z.string(),
        fullName: z.string(),
    }),
    trip: z
        .object({
            id: z.uuid(),
            status: z.string(),
            direction,
            serviceDate: localDateSchema,
            plannedStartAt: z.date(),
            startedAt: z.date().nullable(),
            completedAt: z.date().nullable(),
            cancelledAt: z.date().nullable(),
            dataVersion: z.number().int(),
        })
        .nullable(),
    passenger: z
        .object({
            id: z.uuid(),
            versionNo: z.number().int(),
            disposition: z.string(),
            stopName: z.string().nullable(),
            absenceRequestId: z.uuid().nullable(),
            stopChangeRequestId: z.uuid().nullable(),
        })
        .nullable(),
    attendance: z.object({
        status: attendanceStatus,
        movements: z.array(
            z.object({
                kind: z.enum(["BOARD", "ALIGHT"]),
                occurredAt: z.date(),
            }),
        ),
        hasOtherTripAttendance: z.boolean(),
        otherTripIds: z.array(z.uuid()),
    }),
    hasResolution: z.boolean(),
    canApprove: z.boolean(),
    requiredServiceMilestone: serviceMilestone.nullable(),
    blockingReason: z.string().nullable(),
});

export const absenceCoordinatorDetailResponse = absenceDetailResponse.extend({
    processedBy: z
        .object({
            id: z.uuid(),
            displayName: z.string(),
        })
        .nullable(),
    context: absenceCoordinatorContext,
});

export const absenceDetailViewResponse = absenceDetailResponse.extend({
    processedBy: z
        .object({
            id: z.uuid(),
            displayName: z.string(),
        })
        .nullable()
        .optional(),
    context: absenceCoordinatorContext.optional(),
});
