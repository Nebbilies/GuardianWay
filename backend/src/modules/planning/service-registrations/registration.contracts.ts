import { z } from "zod";
import { direction } from "../../../http/normalization";
import { listQuerySchema } from "../../../http/contracts/pagination";
import { localDateSchema } from "../../../utils/school-time";

const resourceId = z.uuid().transform((id) => id.toLowerCase());

export const registrationStatus = z.enum(["PENDING", "APPROVED", "REJECTED"]);

export const registrationDayInput = z
    .object({
        serviceDate: localDateSchema,
        direction,
        requestedStopId: resourceId.nullable().optional(),
        requestedAddress: z
            .string()
            .trim()
            .max(500)
            .transform((value) => value || null)
            .nullable()
            .optional(),
    })
    .strict()
    .refine(
        (day) => Boolean(day.requestedStopId || day.requestedAddress),
        "Either requestedStopId or requestedAddress is required",
    );

export const registrationCreateBody = z
    .object({
        studentId: resourceId,
        days: z.array(registrationDayInput).min(1).max(1000),
    })
    .strict();

export const registrationQuery = listQuerySchema.extend({
    status: registrationStatus.optional(),
    studentId: resourceId.optional(),
});

export const registrationDayAssignmentInput = z
    .object({
        registrationDayId: resourceId,
        approvedStopId: resourceId,
    })
    .strict();

export const registrationApproveBody = z
    .object({
        assignments: z.array(registrationDayAssignmentInput).min(1).max(1000),
        reviewNote: z
            .string()
            .trim()
            .max(1000)
            .transform((value) => value || null)
            .nullable()
            .optional(),
    })
    .strict();

export const registrationRejectBody = z
    .object({
        reviewNote: z.string().trim().min(1).max(1000),
    })
    .strict();

export type RegistrationCreateInput = z.infer<typeof registrationCreateBody>;
export type RegistrationQuery = z.infer<typeof registrationQuery>;
export type RegistrationApproveInput = z.infer<typeof registrationApproveBody>;
export type RegistrationRejectInput = z.infer<typeof registrationRejectBody>;
