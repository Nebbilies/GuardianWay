const messages = {
    MATRIX_INPUT_INVALID:
        "Check the selected school, stops, direction and coordinates.",
    MATRIX_LIMIT_EXCEEDED:
        "The matrix exceeds a configured size limit. Review the scope or provider limits.",
    MATRIX_NO_ROAD_DATA:
        "Check road coverage, routing profile and stop locations.",
    MATRIX_PAIR_UNREACHABLE:
        "No road route connects the indicated stops in this direction.",
    MATRIX_RESPONSE_INVALID:
        "The provider returned an incomplete or invalid road matrix.",
    MATRIX_PROVIDER_CONFIG:
        "Check the routing endpoint, profile and matrix settings.",
    MATRIX_TIMEOUT: "The routing request timed out. Try again later.",
    MATRIX_PROVIDER_UNAVAILABLE:
        "The routing service is unavailable. Try again later.",
    MATRIX_CANCELLED: "The routing request was cancelled.",
};

export type MatrixErrorCode = keyof typeof messages;

type MatrixDetails =
    | { fromStopId: string; toStopId: string }
    | { resource: string; requested: number; limit: number };

export class TravelMatrixError extends Error {
    readonly retryable: boolean;

    constructor(
        readonly code: MatrixErrorCode,
        readonly details?: MatrixDetails,
    ) {
        super(messages[code]);
        this.name = "TravelMatrixError";
        this.retryable =
            code === "MATRIX_TIMEOUT" || code === "MATRIX_PROVIDER_UNAVAILABLE";
    }
}

export function checkLimit(resource: string, requested: number, limit: number) {
    if (requested > limit) {
        throw new TravelMatrixError("MATRIX_LIMIT_EXCEEDED", {
            resource,
            requested,
            limit,
        });
    }
}
