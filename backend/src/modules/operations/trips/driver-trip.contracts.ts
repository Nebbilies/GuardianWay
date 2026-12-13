import { z } from "zod";
import { listQuerySchema } from "../../../http/contracts/pagination";
import { tripQuery } from "./trip.contracts";

export const driverTripQuery = listQuerySchema
    .pick({ page: true, limit: true, sort: true })
    .extend({
        serviceDate: tripQuery.shape.serviceDate,
        direction: tripQuery.shape.direction,
        status: tripQuery.shape.status,
    })
    .strict();

export const tripStartBody = z
    .object({
        expectedDataVersion: z.number().int().positive(),
        sourceDeviceKey: z.string().trim().min(1).max(200),
    })
    .strict();
