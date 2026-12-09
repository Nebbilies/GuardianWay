import { z } from "zod";
import {
    callApi,
    localDate,
    localTime,
    pageSchema,
} from "@/lib/http/contracts";

const trip = z.object({
    id: z.uuid(),
    status: z.string(),
    started: z.boolean(),
});
const point = z.object({
    id: z.uuid(),
    stopId: z.uuid(),
    name: z.string(),
    sequenceNo: z.number().int().positive(),
    plannedTime: localTime,
});
const route = z.object({
    id: z.uuid(),
    routeCode: z.string(),
    label: z.string(),
});
const assignment = z.object({
    id: z.uuid(),
    planVersionId: z.uuid(),
    versionNo: z.number().int().positive(),
    routeId: z.uuid(),
    plannedStopId: z.uuid(),
    route,
    point,
    estimatedRideSeconds: z.number().int().nonnegative(),
});
const row = z.object({
    registrationDayId: z.uuid(),
    student: z.object({ id: z.uuid(), code: z.string(), name: z.string() }),
    approvedStop: z.object({
        id: z.uuid(),
        code: z.string(),
        name: z.string(),
    }),
    assignment: assignment.nullable(),
    trips: z.array(trip),
});
export const assignmentResponse = z.object({
    assignment: assignment.nullable(),
});
export const assignmentListResponse = pageSchema(row).extend({
    plan: z.object({
        id: z.uuid(),
        versionNo: z.number().int().positive(),
        direction: z.enum(["PICKUP", "DROPOFF"]),
        effectiveFrom: localDate,
        effectiveTo: localDate.nullable(),
    }),
    serviceDate: localDate,
    routes: z.array(
        route.extend({
            capacity: z.number().int().positive(),
            assignedCount: z.number().int().nonnegative(),
            stops: z.array(point),
            trips: z.array(trip),
        }),
    ),
});
export type AssignmentList = z.infer<typeof assignmentListResponse>;
export type AssignmentRow = z.infer<typeof row>;
export type AssignmentTarget = { routeId: string; plannedStopId: string };
export type AssignmentInput = {
    expectedAssignmentId: string | null;
    target: AssignmentTarget | null;
};

const path = (id: string) =>
    `/route-plans/${encodeURIComponent(id)}/passenger-assignments`;
export const assignmentApi = {
    list: (id: string, serviceDate: string, page: number) =>
        callApi(
            {
                method: "GET",
                path: `${path(id)}?${new URLSearchParams({ serviceDate, page: String(page) })}`,
            },
            assignmentListResponse,
        ),
    save: (id: string, registrationDayId: string, body: AssignmentInput) =>
        callApi(
            {
                method: "PUT",
                path: `${path(id)}/${encodeURIComponent(registrationDayId)}`,
                body,
            },
            assignmentResponse,
        ),
};
