import { z } from "zod";

export const manifestRegenerationBody = z
    .object({
        expectedDataVersion: z.number().int().positive(),
        reason: z.string().trim().max(1000).optional(),
        preserveAppliedAbsences: z.boolean().optional(),
    })
    .strict();
