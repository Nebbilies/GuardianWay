import { z } from "zod";
import { instant } from "../../../http/contracts/values";
import { gpsQualityStatus } from "./gps.contracts";

export const gpsPositionSchema = z.object({
    id: z.uuid(),
    tripId: z.uuid(),
    assignmentId: z.uuid(),
    vehicleId: z.uuid(),
    trackingSessionId: z.uuid(),
    measuredAt: instant,
    receivedAt: instant,
    latitude: z.number(),
    longitude: z.number(),
    accuracyMetres: z.number().nullable(),
    qualityStatus: gpsQualityStatus,
    qualityReason: z.string().nullable(),
});

export const gpsPositionReceiptSchema = z.object({
    position: gpsPositionSchema,
    replayed: z.boolean(),
});

export type GpsPositionReceipt = z.infer<typeof gpsPositionReceiptSchema>;
