import { z } from "zod";
import type { providerTableSchema, TravelMatrixV1 } from "./matrix.contracts";
import { checkLimit, TravelMatrixError } from "./matrix.errors";

const positive = z.int().positive();
const limitsSchema = z.strictObject({
    maxInputIds: positive,
    maxStops: positive,
    maxCells: positive,
    maxUrlBytes: positive,
    maxResponseBytes: positive,
    timeoutMs: positive.max(2_147_483_647),
});
export type MatrixLimits = z.infer<typeof limitsSchema>;

// Read at point of use so a bad routing configuration cannot break manual planning.
export function matrixLimits(overrides?: MatrixLimits): MatrixLimits {
    const env = process.env;
    const parsed = limitsSchema.safeParse(
        overrides ?? {
            maxInputIds: Number(env.MATRIX_MAX_INPUT_IDS ?? 1000),
            maxStops: Number(env.MATRIX_MAX_STOPS ?? 100),
            maxCells: Number(env.MATRIX_MAX_CELLS ?? 10000),
            maxUrlBytes: Number(env.MATRIX_MAX_URL_BYTES ?? 8192),
            maxResponseBytes: Number(env.MATRIX_MAX_RESPONSE_BYTES ?? 1048576),
            timeoutMs: Number(env.MATRIX_TIMEOUT_MS ?? 5000),
        },
    );
    if (!parsed.success) {
        throw new TravelMatrixError("MATRIX_PROVIDER_CONFIG");
    }
    return parsed.data;
}

export function checkSize(count: number, limits: MatrixLimits) {
    checkLimit("stops", count, limits.maxStops);
    checkLimit("cells", count * count, limits.maxCells);
}

export type MatrixCoordinate = { latitude: number; longitude: number };
export type ProviderTable = z.infer<typeof providerTableSchema>;

export interface TravelMatrixProvider {
    readonly source: TravelMatrixV1["source"];
    table(
        coordinates: readonly MatrixCoordinate[],
        options: Pick<MatrixLimits, "maxUrlBytes" | "maxResponseBytes"> & {
            signal: AbortSignal;
        },
    ): Promise<ProviderTable>;
}
