import { z } from "zod";
import {
    listQuerySchema,
    pageResponseSchema,
    pageResult,
    type ListQuery,
} from "../../../http/contracts/pagination";
import { instant, localDate } from "../../../http/contracts/values";
import { direction } from "../../../http/normalization";
import { localDateSchema } from "../../../utils/school-time";
import { gpsQualityStatus } from "./gps.contracts";

const id = z.uuid();

export const tripTrackingStatus = z.enum([
    "PLANNED",
    "OPEN",
    "COMPLETED",
    "CANCELLED",
]);
export const trackingFreshnessStatus = z.enum([
    "FRESH",
    "STALE",
    "NO_SIGNAL",
    "ENDED",
]);
export const staleThresholdSource = z.enum(["SCHOOL_POLICY", "DEMO_DEFAULT"]);

export const tripTrackingQuery = listQuerySchema
    .pick({ page: true, limit: true })
    .extend({
        limit: z.coerce.number().int().min(1).max(100).default(20),
        serviceDate: localDateSchema.optional(),
        direction: direction.optional(),
        status: tripTrackingStatus.optional(),
        tripId: id.toLowerCase().optional(),
        studentId: id.toLowerCase().optional(),
    })
    .strict()
    .refine(
        (q) =>
            !q.status ||
            q.status === "OPEN" ||
            Boolean(q.serviceDate || q.tripId),
        {
            message:
                "Supply serviceDate or tripId when filtering by a non-OPEN status",
            path: ["serviceDate"],
        },
    );

export const tripTrackingDetailQuery = z
    .object({
        studentId: id.toLowerCase().optional(),
    })
    .strict();

export const latestGpsPositionSchema = z.strictObject({
    id,
    measuredAt: instant,
    receivedAt: instant,
    latitude: z.number().finite(),
    longitude: z.number().finite(),
    accuracyMetres: z.number().finite().nonnegative().nullable(),
    qualityStatus: gpsQualityStatus,
    qualityReason: z.string().nullable(),
    vehicleId: id,
    vehicleCode: z.string().nullable(),
    assignmentId: id
        .nullable()
        .describe(
            "Actual trip assignment ID for school coordinators. Null for parents.",
        ),
});

export const trackingFreshnessSchema = z.strictObject({
    status: trackingFreshnessStatus,
    evaluatedAt: instant,
    ageSeconds: z.number().int().nonnegative().nullable(),
    staleThresholdSeconds: z.number().int().positive(),
    thresholdSource: staleThresholdSource,
});

export const trackingVehicleSchema = z.strictObject({
    id,
    code: z.string(),
    plateNumber: z.string(),
});

export const trackingDriverSchema = z.strictObject({
    id,
    code: z.string(),
    fullName: z.string(),
});

export const trackingTripSchema = z.strictObject({
    id,
    serviceDate: localDate,
    direction,
    status: tripTrackingStatus,
    plannedStartAt: instant,
    startedAt: instant.nullable(),
    completedAt: instant.nullable(),
    cancelledAt: instant.nullable(),
    trackingActive: z.boolean(),
});

export const trackingStudentSchema = z.strictObject({
    studentId: id,
    studentCode: z.string(),
    fullName: z.string(),
    plannedTripStopId: id.nullable(),
    plannedStopName: z.string().nullable(),
    plannedAt: instant.nullable(),
    disposition: z.string().nullable(),
});

export const trackingPlannedStopSchema = z.strictObject({
    tripStopId: id,
    stopId: id,
    sequenceNo: z.number().int().positive(),
    code: z.string().nullable(),
    name: z.string().nullable(),
    latitude: z.number().finite().nullable(),
    longitude: z.number().finite().nullable(),
    plannedAt: instant,
});

export const tripTrackingSummarySchema = z.strictObject({
    trip: trackingTripSchema,
    vehicle: trackingVehicleSchema.nullable(),
    driver: trackingDriverSchema
        .nullable()
        .describe(
            "Assigned driver summary for coordinators. Null for parents.",
        ),
    latestPosition: latestGpsPositionSchema.nullable(),
    freshness: trackingFreshnessSchema,
    students: z
        .array(trackingStudentSchema)
        .nullable()
        .describe(
            "Linked children participating on the trip for parents. Null for school coordinators.",
        ),
});

export const tripTrackingDetailSchema = tripTrackingSummarySchema
    .extend({
        plannedStops: z.array(trackingPlannedStopSchema),
        schoolTimezone: z.string(),
    })
    .strict();

export function trackingPage<T>(
    data: T[],
    total: number,
    query: Pick<ListQuery, "page" | "limit">,
    schoolTimezone: string,
) {
    const page = pageResult(data, total, query);
    return { ...page, metadata: { ...page.metadata, schoolTimezone } };
}

function trackingPageSchema<T extends z.ZodType>(row: T) {
    const page = pageResponseSchema(row);
    return page
        .extend({
            metadata: page.shape.metadata.extend({
                schoolTimezone: z.string(),
            }),
        })
        .strict();
}

export const tripTrackingListResponse = trackingPageSchema(
    tripTrackingSummarySchema,
);

export type TripTrackingStatus = z.infer<typeof tripTrackingStatus>;
export type TrackingFreshnessStatus = z.infer<typeof trackingFreshnessStatus>;
export type StaleThresholdSource = z.infer<typeof staleThresholdSource>;
export type TripTrackingQuery = z.infer<typeof tripTrackingQuery>;
export type TripTrackingDetailQuery = z.infer<typeof tripTrackingDetailQuery>;
export type TripTrackingSummary = z.infer<typeof tripTrackingSummarySchema>;
export type TripTrackingDetail = z.infer<typeof tripTrackingDetailSchema>;
