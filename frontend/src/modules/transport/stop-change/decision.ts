import { z } from "zod";
import { schoolInstant } from "@/lib/school-time";

export type ApprovalMode = "existing" | "insert" | "transfer";
export const reviewNoteSchema = z
    .string()
    .trim()
    .min(1)
    .max(1000)
    .refine(
        (value) => !value.includes("\u0000") && !/[\uD800-\uDFFF]/u.test(value),
    );

export function approvalInput(
    mode: ApprovalMode,
    base: { reviewNote: string; expectedTripDataVersion: number },
    serviceDate: string,
    timezone: string,
    choice = "",
    time = "",
    targetTripDataVersion?: number,
) {
    const input = {
        ...base,
        reviewNote: reviewNoteSchema.parse(base.reviewNote),
    };
    if (mode === "transfer")
        return {
            ...input,
            targetTripId: z.uuid().parse(choice),
            expectedTargetTripDataVersion: z
                .number()
                .int()
                .positive()
                .parse(targetTripDataVersion),
        };
    if (mode === "insert")
        return {
            ...input,
            newTripStop: {
                sequenceNo: z.coerce
                    .number()
                    .int()
                    .min(1)
                    .max(500)
                    .parse(choice),
                plannedAt: schoolInstant(
                    serviceDate,
                    time,
                    timezone,
                ).toISOString(),
            },
        };
    return input;
}
