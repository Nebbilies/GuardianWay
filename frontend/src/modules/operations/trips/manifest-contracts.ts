import { z } from "zod";
import { instant, localDate, callApi, parseInput } from "@/lib/http/contracts";

const reference = z.object({
    id: z.uuid(),
    code: z.string(),
    name: z.string(),
});
export const manifestSchema = z.object({
    trip: z.object({
        id: z.uuid(),
        serviceDate: localDate,
        direction: z.enum(["PICKUP", "DROPOFF"]),
        status: z.enum(["PLANNED", "OPEN", "COMPLETED", "CANCELLED"]),
        completedAt: instant.nullable(),
        cancellationReason: z.string().nullable(),
        dataVersion: z.number().int().positive(),
        passengerManifestPrepared: z.boolean(),
        passengerManifestPreparedAt: instant.nullable(),
    }),
    passengers: z.array(
        z.object({
            id: z.uuid(),
            student: reference,
            stop: reference,
            registrationDayId: z.uuid(),
            plannedPassengerId: z.uuid().nullable(),
            tripStopId: z.uuid(),
            versionNo: z.number().int().positive(),
            disposition: z.string().min(1),
            sequenceNo: z.number().int().positive(),
            plannedAt: instant,
            attendance: z.array(
                z.object({
                    kind: z.enum(["BOARD", "ALIGHT"]),
                    occurredAt: instant,
                }),
            ),
        }),
    ),
});
export const manifestRegenerationInput = z
    .object({
        expectedDataVersion: z.number().int().positive(),
        reason: z.string().trim().max(1000).optional(),
    })
    .strict();
export const manifestApi = {
    get: (id: string) =>
        callApi(
            { path: `/bus-trips/${id}/passengers`, method: "GET" },
            manifestSchema,
        ),
    regenerate: (id: string, input: unknown) =>
        callApi(
            {
                path: `/bus-trips/${id}/passengers/regenerate`,
                method: "POST",
                body: parseInput(manifestRegenerationInput, input),
            },
            manifestSchema,
        ),
};
