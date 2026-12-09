import { z } from "zod";
import {
    listQuerySchema,
    pageResponseSchema,
} from "../../../http/contracts/pagination";
import { localDate, localTime } from "../../../http/contracts/values";
import { localDateSchema } from "../../../utils/school-time";

const uuid = z.uuid().transform((value) => value.toLowerCase());
export const assignmentParams = z.object({ id: uuid, registrationDayId: uuid });
export const assignmentQuery = listQuerySchema
    .pick({ page: true, limit: true })
    .extend({
        serviceDate: localDateSchema,
    });
export const assignmentBody = z
    .object({
        expectedAssignmentId: uuid.nullable(),
        target: z
            .object({ routeId: uuid, plannedStopId: uuid })
            .strict()
            .nullable(),
        reason: z.string().trim().max(1000).optional(),
    })
    .strict();
export type AssignmentQuery = z.infer<typeof assignmentQuery>;
export type AssignmentInput = z.infer<typeof assignmentBody>;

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
export const assignmentListResponse = pageResponseSchema(row).extend({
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
