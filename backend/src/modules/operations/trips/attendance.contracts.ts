import { z } from "zod";
import { instant } from "../../../http/contracts/values";

export const movementKind = z.enum(["BOARD", "ALIGHT"]);
const id = z.uuid().toLowerCase();

export const manualAttendanceBody = z
    .object({
        operationKey: id,
        tripPassengerId: id,
        expectedAssignmentId: id,
        eventKind: movementKind,
        occurredAt: instant
            .refine(
                (value) =>
                    !/\.\d{4}/.test(value) &&
                    Number.isFinite(Date.parse(value)),
                "Use an ISO instant with at most millisecond precision",
            )
            .transform((value) => new Date(value)),
        reason: z
            .string()
            .trim()
            .min(1)
            .max(1000)
            .refine(
                (value) =>
                    !value.includes("\u0000") &&
                    !/[\uD800-\uDFFF]/u.test(value),
                "Invalid characters in reason",
            ),
        tripStopId: id.optional(),
    })
    .strict();

export type ManualAttendance = z.infer<typeof manualAttendanceBody>;
export type MovementKind = z.infer<typeof movementKind>;
