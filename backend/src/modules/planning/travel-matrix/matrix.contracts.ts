import { z } from "zod";
import { direction } from "../../../http/normalization";

export const stopId = z.uuid().toLowerCase();
export const matrixInputSchema = z.strictObject({
    direction,
    schoolStopId: stopId,
    serviceStopIds: z.array(stopId).min(1),
});
export type MatrixInput = z.input<typeof matrixInputSchema>;

export const latitude = z.number().finite().min(-90).max(90);
export const longitude = z.number().finite().min(-180).max(180);
const point = z.object({
    id: stopId,
    kind: z.enum(["SCHOOL", "SERVICE_POINT"]),
    latitude,
    longitude,
    allowsPickup: z.boolean(),
    allowsDropoff: z.boolean(),
});

function canonicalOrder(ids: string[]) {
    return (
        new Set(ids).size === ids.length &&
        ids.every((id, i) => i < 2 || ids[i - 1]! < id)
    );
}

// Project catalog records to a snapshot without names, addresses or access notes.
export const preparedMatrixSchema = z
    .object({
        schoolId: stopId,
        direction,
        schoolStopId: stopId,
        stops: z.array(point).min(2),
    })
    .refine(
        ({ direction, schoolStopId, stops }) =>
            stops[0]?.id === schoolStopId &&
            canonicalOrder(stops.map(({ id }) => id)) &&
            stops.every(
                (stop, index) =>
                    stop.kind === (index === 0 ? "SCHOOL" : "SERVICE_POINT") &&
                    (direction === "PICKUP"
                        ? stop.allowsPickup
                        : stop.allowsDropoff),
            ),
    );
export type PreparedMatrixInput = z.infer<typeof preparedMatrixSchema>;

const distance = z.number().finite().nonnegative();
const seconds = z.int().nonnegative();
export const providerTableSchema = z.object({
    distanceUnit: z.literal("metres"),
    durationUnit: z.literal("seconds"),
    distanceMetres: z.array(z.array(distance.nullable())),
    durationSeconds: z.array(z.array(distance.nullable())),
});

export const travelMatrixV1Schema = z
    .strictObject({
        schemaVersion: z.literal(1),
        source: z.enum(["OSRM", "TEST_ONLY"]),
        distanceUnit: z.literal("metres"),
        durationUnit: z.literal("seconds"),
        stopOrder: z.array(stopId).min(2).refine(canonicalOrder),
        distanceMetres: z.array(z.array(distance)),
        durationSeconds: z.array(z.array(seconds)),
    })
    .refine(({ stopOrder, distanceMetres, durationSeconds }) => {
        const n = stopOrder.length;
        return (
            [distanceMetres, durationSeconds].every(
                (array) =>
                    array.length === n &&
                    array.every((row, i) => row.length === n && row[i] === 0),
            ) &&
            distanceMetres.every((row, i) =>
                row.every(
                    (metres, j) =>
                        (metres === 0) === (durationSeconds[i]![j] === 0),
                ),
            )
        );
    });
export type TravelMatrixV1 = z.infer<typeof travelMatrixV1Schema>;
