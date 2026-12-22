import { z } from "zod";
import {
    callApi,
    instant,
    localDate,
    pageSchema,
    parseInput,
} from "@/lib/http/contracts";
import { buildQuery } from "@/lib/api-client";

const id = z.uuid();
const direction = z.enum(["PICKUP", "DROPOFF"]);
const absenceStatus = z.enum([
    "APPLIED",
    "PENDING_COORDINATOR",
    "NEEDS_CLARIFICATION",
    "REJECTED",
]);
const attendanceStatus = z.enum([
    "NOT_BOARDED",
    "ON_BOARD",
    "ALIGHTED",
    "REVIEW_REQUIRED",
]);
const serviceMilestone = z.enum([
    "BEFORE_PICKUP_STOP",
    "BEFORE_SCHOOL_DEPARTURE",
]);

const relatedTrip = z.object({
    id,
    status: z.enum(["PLANNED", "OPEN", "COMPLETED", "CANCELLED"]),
    plannedStartAt: instant,
    timezone: z.string(),
});

const coordinatorContext = z.object({
    student: z.object({ id, code: z.string(), fullName: z.string() }),
    trip: z
        .object({
            id,
            status: z.string(),
            direction,
            serviceDate: localDate,
            plannedStartAt: instant,
            startedAt: instant.nullable(),
            completedAt: instant.nullable(),
            cancelledAt: instant.nullable(),
            dataVersion: z.number().int(),
        })
        .nullable(),
    passenger: z
        .object({
            id,
            versionNo: z.number().int(),
            disposition: z.string(),
            stopName: z.string().nullable(),
            absenceRequestId: id.nullable(),
            stopChangeRequestId: id.nullable(),
        })
        .nullable(),
    attendance: z.object({
        status: attendanceStatus,
        movements: z.array(
            z.object({
                kind: z.enum(["BOARD", "ALIGHT"]),
                occurredAt: instant,
            }),
        ),
        hasOtherTripAttendance: z.boolean(),
        otherTripIds: z.array(id),
    }),
    hasResolution: z.boolean(),
    canApprove: z.boolean(),
    requiredServiceMilestone: serviceMilestone.nullable(),
    blockingReason: z.string().nullable(),
});

export const lateAbsenceSchema = z.object({
    id,
    tripId: id.nullable(),
    studentId: id,
    serviceDate: localDate,
    direction,
    status: absenceStatus,
    reason: z.string().nullable(),
    submittedAt: instant,
    appliedAt: instant.nullable(),
    processedAt: instant.nullable(),
    resolutionNote: z.string().nullable(),
    relatedTrip: relatedTrip.nullable(),
    processedBy: z
        .object({ id, displayName: z.string() })
        .nullable()
        .optional(),
    context: coordinatorContext.optional(),
});

const decisionBody = z
    .object({
        resolutionNote: z.string().trim().min(1).max(1000),
        expectedProcessedAt: instant.nullable(),
    })
    .strict();

const approveBody = decisionBody
    .extend({
        expectedTripDataVersion: z.number().int().positive(),
        verification: z.object({
            notBoarded: z.literal(true),
            serviceMilestone,
        }),
    })
    .strict();

export type LateAbsence = z.infer<typeof lateAbsenceSchema>;
export type LateAbsenceQuery = {
    page: number;
    limit: number;
    status?: "PENDING_COORDINATOR" | "NEEDS_CLARIFICATION";
    serviceDate?: string;
    direction?: "PICKUP" | "DROPOFF";
};
export type LateAbsenceStatus = z.infer<typeof absenceStatus>;
export type ServiceMilestone = z.infer<typeof serviceMilestone>;

function queuePath(query: LateAbsenceQuery) {
    const encoded = buildQuery({
        page: query.page,
        limit: query.limit,
        status: query.status,
        serviceDate: query.serviceDate,
        direction: query.direction,
    });
    return "/absence-requests/pending" + (encoded ? "?" + encoded : "");
}

export const lateAbsenceApi = {
    queue: (query: LateAbsenceQuery) =>
        callApi(
            { path: queuePath(query), method: "GET" },
            pageSchema(lateAbsenceSchema),
        ),
    get: (requestId: string) =>
        callApi(
            {
                path: "/absence-requests/" + encodeURIComponent(requestId),
                method: "GET",
            },
            lateAbsenceSchema,
        ),
    approve: (requestId: string, input: unknown) =>
        callApi(
            {
                path:
                    "/absence-requests/" +
                    encodeURIComponent(requestId) +
                    "/approve",
                method: "POST",
                body: parseInput(approveBody, input),
            },
            lateAbsenceSchema,
        ),
    reject: (requestId: string, input: unknown) =>
        callApi(
            {
                path:
                    "/absence-requests/" +
                    encodeURIComponent(requestId) +
                    "/reject",
                method: "POST",
                body: parseInput(decisionBody, input),
            },
            lateAbsenceSchema,
        ),
    clarify: (requestId: string, input: unknown) =>
        callApi(
            {
                path:
                    "/absence-requests/" +
                    encodeURIComponent(requestId) +
                    "/clarify",
                method: "POST",
                body: parseInput(decisionBody, input),
            },
            lateAbsenceSchema,
        ),
};
