import { z } from "zod";
import { apiRequest } from "@/lib/api-client";
import { instant, localDate, metadataSchema } from "@/lib/http/contracts";

const trip = z.object({
    id: z.uuid(),
    direction: z.enum(["PICKUP", "DROPOFF"]),
    serviceDate: localDate,
    status: z.enum(["PLANNED", "OPEN", "COMPLETED", "CANCELLED"]),
});
const position = z.object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    vehicleId: z.uuid(),
    vehicleCode: z.string().nullable(),
    measuredAt: instant,
    receivedAt: instant,
});
const summary = z.object({
    trip,
    vehicle: z
        .object({
            id: z.uuid(),
            code: z.string(),
            plateNumber: z.string(),
        })
        .nullable(),
    latestPosition: position.nullable(),
    freshness: z.object({
        status: z.enum(["FRESH", "STALE", "NO_SIGNAL", "ENDED"]),
    }),
});
const timezone = z.string().min(1);
export const trackingPage = z.object({
    data: z.array(summary),
    metadata: metadataSchema.extend({ schoolTimezone: timezone }),
});
export const trackingDetail = summary.extend({ schoolTimezone: timezone });
export type TrackingTrip = z.infer<typeof summary>;

export const trackingApi = {
    async list(page: number) {
        return trackingPage.parse(
            await apiRequest("/trip-tracking?status=OPEN&page=" + page, {
                signal: AbortSignal.timeout(12_000),
            }),
        );
    },
    async detail(id: string) {
        return trackingDetail.parse(
            await apiRequest("/trip-tracking/" + encodeURIComponent(id), {
                signal: AbortSignal.timeout(12_000),
            }),
        );
    },
};
