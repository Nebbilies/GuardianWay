import { logger } from "../../../utils/logger";
import {
    preparedMatrixSchema,
    travelMatrixV1Schema,
    type PreparedMatrixInput,
    type TravelMatrixV1,
} from "./matrix.contracts";
import { TravelMatrixError } from "./matrix.errors";
import {
    checkSize,
    matrixLimits,
    type MatrixLimits,
    type ProviderTable,
    type TravelMatrixProvider,
} from "./matrix.provider";
import { osrmProvider } from "./osrm.provider";

function normalize(
    stops: PreparedMatrixInput["stops"],
    source: TravelMatrixV1["source"],
    table: ProviderTable,
): TravelMatrixV1 {
    const n = stops.length;
    if (
        !table ||
        table.distanceUnit !== "metres" ||
        table.durationUnit !== "seconds"
    ) {
        throw new TravelMatrixError("MATRIX_RESPONSE_INVALID");
    }
    const { distanceMetres, durationSeconds } = table;
    if (
        ![distanceMetres, durationSeconds].every(
            (array) =>
                Array.isArray(array) &&
                array.length === n &&
                array.every((row) => Array.isArray(row) && row.length === n),
        )
    ) {
        throw new TravelMatrixError("MATRIX_RESPONSE_INVALID");
    }
    const seconds = durationSeconds.map((row, i) =>
        row.map((duration, j) => {
            const metres = distanceMetres[i]![j];
            const from = stops[i]!;
            const to = stops[j]!;
            if (i !== j && duration === null && metres === null) {
                throw new TravelMatrixError("MATRIX_PAIR_UNREACHABLE", {
                    fromStopId: from.id,
                    toStopId: to.id,
                });
            }
            if (
                typeof duration !== "number" ||
                duration < 0 ||
                typeof metres !== "number" ||
                (duration === 0 &&
                    (from.latitude !== to.latitude ||
                        from.longitude !== to.longitude))
            ) {
                throw new TravelMatrixError("MATRIX_RESPONSE_INVALID");
            }
            return Math.ceil(duration);
        }),
    );
    const result = travelMatrixV1Schema.safeParse({
        schemaVersion: 1,
        source,
        stopOrder: stops.map(({ id }) => id),
        distanceUnit: table.distanceUnit,
        durationUnit: table.durationUnit,
        distanceMetres,
        durationSeconds: seconds,
    });
    if (!result.success) {
        throw new TravelMatrixError("MATRIX_RESPONSE_INVALID");
    }
    return result.data;
}

export async function buildTravelMatrix(
    prepared: PreparedMatrixInput,
    provider: TravelMatrixProvider = osrmProvider,
    limits?: MatrixLimits,
    signal?: AbortSignal,
): Promise<TravelMatrixV1> {
    const budget = matrixLimits(limits);
    if (Array.isArray(prepared?.stops)) {
        checkSize(prepared.stops.length, budget);
    }
    const input = preparedMatrixSchema.safeParse(prepared);
    if (!input.success) {
        throw new TravelMatrixError("MATRIX_INPUT_INVALID");
    }
    const { stops } = input.data;
    const coordinates = stops.map(({ latitude, longitude }) => ({
        latitude,
        longitude,
    }));
    const started = Date.now();
    const deadline = AbortSignal.timeout(budget.timeoutMs);
    const request = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let outcome = "OK";
    let onAbort: (() => void) | undefined;
    try {
        request.throwIfAborted();
        // Bound the caller's wait even if a replacement adapter ignores the signal.
        const cancelled = new Promise<never>((_, reject) => {
            onAbort = () => reject(request.reason);
            request.addEventListener("abort", onAbort, { once: true });
        });
        const table = await Promise.race([
            provider.table(coordinates, {
                signal: request,
                maxUrlBytes: budget.maxUrlBytes,
                maxResponseBytes: budget.maxResponseBytes,
            }),
            cancelled,
        ]);
        request.throwIfAborted();
        return normalize(stops, provider.source, table);
    } catch (error) {
        let failure: TravelMatrixError;
        if (request.aborted) {
            failure = new TravelMatrixError(
                deadline.aborted && request.reason === deadline.reason
                    ? "MATRIX_TIMEOUT"
                    : "MATRIX_CANCELLED",
            );
        } else if (error instanceof TravelMatrixError) {
            failure = error;
        } else {
            failure = new TravelMatrixError("MATRIX_PROVIDER_UNAVAILABLE");
        }
        outcome = failure.code;
        throw failure;
    } finally {
        if (onAbort) {
            request.removeEventListener("abort", onAbort);
        }
        logger.info("Travel matrix", {
            source: provider.source,
            stops: stops.length,
            cells: stops.length ** 2,
            elapsedMs: Date.now() - started,
            outcome,
        });
    }
}
