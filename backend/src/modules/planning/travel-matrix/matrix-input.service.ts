import type { Database } from "../../../config/database";
import { ValidationError } from "../../../errors/http-errors";
import { requireActiveStops } from "../stops";
import {
    matrixInputSchema,
    preparedMatrixSchema,
    stopId,
    type MatrixInput,
    type PreparedMatrixInput,
} from "./matrix.contracts";
import { checkLimit, TravelMatrixError } from "./matrix.errors";
import { checkSize, matrixLimits, type MatrixLimits } from "./matrix.provider";

export async function prepareMatrixInput(
    database: Database,
    schoolId: string,
    input: MatrixInput,
    limits?: MatrixLimits,
): Promise<PreparedMatrixInput> {
    const budget = matrixLimits(limits);
    if (Array.isArray(input?.serviceStopIds)) {
        checkLimit(
            "serviceStopIds",
            input.serviceStopIds.length,
            budget.maxInputIds,
        );
    }
    const scope = stopId.safeParse(schoolId);
    const parsed = matrixInputSchema.safeParse(input);
    if (!scope.success || !parsed.success) {
        throw new TravelMatrixError("MATRIX_INPUT_INVALID");
    }
    const { schoolStopId, serviceStopIds, direction } = parsed.data;
    const unique = new Set(serviceStopIds);
    if (unique.has(schoolStopId)) {
        throw new TravelMatrixError("MATRIX_INPUT_INVALID");
    }
    checkSize(unique.size + 1, budget);
    const order = [schoolStopId, ...[...unique].sort()];
    try {
        const rows = await requireActiveStops(
            database,
            scope.data,
            order,
            false,
        );
        const snapshot = preparedMatrixSchema.safeParse({
            schoolId: scope.data,
            schoolStopId,
            direction,
            stops: order.map((id) => rows.get(id)),
        });
        if (!snapshot.success) {
            throw new TravelMatrixError("MATRIX_INPUT_INVALID");
        }
        return snapshot.data;
    } catch (error) {
        if (error instanceof ValidationError) {
            // Preserve the same failure for a missing, deleted or foreign stop.
            throw new TravelMatrixError("MATRIX_INPUT_INVALID");
        }
        throw error;
    }
}
