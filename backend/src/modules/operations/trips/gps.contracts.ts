import { z } from "zod";
import { instant } from "../../../http/contracts/values";

const id = z.uuid().toLowerCase();

export const gpsQualityStatus = z.enum(["ACCEPTED", "LOW_ACCURACY", "DELAYED"]);

export const gpsPositionBody = z
    .object({
        measurementId: id,
        trackingSessionId: id,
        sourceDeviceKey: z
            .string()
            .trim()
            .min(1)
            .max(200)
            .refine(
                (key) => !key.includes("\u0000"),
                "Device key must not contain NUL characters",
            )
            .refine(
                (key) => !/[\uD800-\uDFFF]/u.test(key),
                "Device key must not contain unpaired UTF-16 surrogates",
            ),
        measuredAt: instant
            .refine(
                (value) =>
                    !/\.\d{4}/.test(value) &&
                    Number.isFinite(Date.parse(value)),
                "Use an ISO instant with at most millisecond precision",
            )
            .transform((value) => new Date(value)),
        latitude: z.number().finite().min(-90).max(90),
        longitude: z.number().finite().min(-180).max(180),
        accuracyMetres: z.number().finite().min(0).nullable().optional(),
    })
    .strict();

export type GpsQualityStatus = z.infer<typeof gpsQualityStatus>;
export type GpsPositionInput = z.infer<typeof gpsPositionBody>;
