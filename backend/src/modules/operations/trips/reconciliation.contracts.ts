import { z } from "zod";

export const reconciliationQuery = z.object({}).strict();

export const tripCompletionBody = z
    .object({
        expectedDataVersion: z.number().int().positive(),
        expectedAssignmentId: z.uuid().toLowerCase(),
        vehicleCheckConfirmed: z.literal(true),
    })
    .strict();

export const vehicleCheckScope = z.object({
    aggregate_confirmation: z.literal(true),
    vehicle_ids: z.array(z.uuid()).nonempty(),
});
