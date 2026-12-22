import { z } from "zod";
import { buildQuery } from "@/lib/api-client";
import { callApi, instant, localDate, pageSchema } from "@/lib/http/contracts";
import { approvalInput } from "./decision";

export const stopChangeStatus = z.enum(["PENDING", "APPROVED", "REJECTED"]);
export const stopChangeDirection = z.enum(["PICKUP", "DROPOFF"]);
const stop = z.object({
    id: z.uuid(),
    code: z.string(),
    name: z.string(),
    address: z.string(),
});
const actor = z.object({ id: z.uuid(), displayName: z.string() });
const trip = z.object({
    id: z.uuid(),
    serviceDate: localDate,
    direction: stopChangeDirection,
    status: z.enum(["PLANNED", "OPEN", "COMPLETED", "CANCELLED"]),
    plannedStartAt: instant,
    dataVersion: z.number().int().positive(),
    routeCode: z.string(),
    routeLabel: z.string(),
});
const candidate = trip
    .pick({
        id: true,
        plannedStartAt: true,
        dataVersion: true,
        routeCode: true,
        routeLabel: true,
    })
    .extend({
        tripStopId: z.uuid(),
        sequenceNo: z.number().int().positive(),
        plannedAt: instant,
        currentPassengerCount: z.number().int().nonnegative(),
        effectiveCapacity: z.number().int().nonnegative(),
        hasCapacity: z.boolean(),
    });
export const stopChangeSchema = z.object({
    id: z.uuid(),
    tripId: z.uuid().nullable(),
    registrationDayId: z.uuid(),
    student: z.object({ id: z.uuid(), code: z.string(), name: z.string() }),
    serviceDate: localDate,
    direction: stopChangeDirection,
    status: stopChangeStatus,
    fromStop: stop,
    requestedStop: stop,
    reason: z.string().nullable(),
    submittedAt: instant,
    reviewedAt: instant.nullable(),
    reviewNote: z.string().nullable(),
    appliedAt: instant.nullable(),
    coordinator: z.object({
        submittedBy: actor,
        reviewedBy: actor.nullable(),
        trip: trip.nullable(),
        currentStop: stop.nullable(),
        stopAlreadyOnTrip: z.boolean(),
        canApprove: z.boolean(),
        blockingReason: z.string().nullable(),
        candidateTrips: z.array(candidate),
    }),
});
export type StopChange = z.infer<typeof stopChangeSchema>;
export type StopChangeStatus = z.infer<typeof stopChangeStatus>;
type ListQuery = {
    page: number;
    limit: number;
    status?: StopChangeStatus;
    direction?: z.infer<typeof stopChangeDirection>;
    serviceDate?: string;
};
const base = "/stop-change-requests";
const detailPath = (id: string) => base + "/" + encodeURIComponent(id);
export const stopChangeApi = {
    list: (query: ListQuery) =>
        callApi(
            { path: base + "?" + buildQuery(query), method: "GET" },
            pageSchema(stopChangeSchema),
        ),
    get: (id: string) =>
        callApi({ path: detailPath(id), method: "GET" }, stopChangeSchema),
    approve: (id: string, body: ReturnType<typeof approvalInput>) =>
        callApi(
            { path: detailPath(id) + "/approve", method: "POST", body },
            stopChangeSchema,
        ),
    reject: (id: string, reviewNote: string) =>
        callApi(
            {
                path: detailPath(id) + "/reject",
                method: "POST",
                body: { reviewNote },
            },
            stopChangeSchema,
        ),
};
