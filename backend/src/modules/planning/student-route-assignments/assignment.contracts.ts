import { z } from "zod";
import { direction } from "../../../http/normalization";
import { listQuerySchema } from "../../../http/contracts/pagination";
import { localDateSchema } from "../../../utils/school-time";

const resourceId = z.uuid().transform((id) => id.toLowerCase());
const expectedVersion = z.number().int().min(0).max(2_147_483_646);
const optionalReason = z
    .string()
    .trim()
    .max(1000)
    .transform((value) => value || null)
    .nullable()
    .optional();
const paging = listQuerySchema.pick({ page: true, limit: true });

export const assignmentQuery = paging
    .extend({
        serviceDate: localDateSchema,
        direction,
        studentId: resourceId.optional(),
        routeId: resourceId.optional(),
        assignmentStatus: z
            .enum(["ALL", "ASSIGNED", "UNASSIGNED"])
            .default("ALL"),
        search: z.string().trim().max(200).optional(),
    })
    .strict();
export const assignmentRoutesQuery = paging
    .extend({
        registrationDayId: resourceId,
    })
    .strict();
export const assignmentParams = z
    .object({ registrationDayId: resourceId })
    .strict();
export const assignmentBody = z
    .object({
        routeId: resourceId,
        plannedStopId: resourceId,
        expectedAssignmentVersion: expectedVersion,
        reason: optionalReason,
        warningAcceptanceReason: optionalReason,
    })
    .strict();
export const assignmentUnassignBody = z
    .object({
        expectedAssignmentVersion: expectedVersion,
        reason: z.string().trim().min(1).max(1000),
    })
    .strict();

export type AssignmentQuery = z.infer<typeof assignmentQuery>;
export type AssignmentRoutesQuery = z.infer<typeof assignmentRoutesQuery>;
