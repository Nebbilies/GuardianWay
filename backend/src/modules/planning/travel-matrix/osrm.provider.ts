import { z } from "zod";
import { latitude, longitude, providerTableSchema } from "./matrix.contracts";
import { checkLimit, TravelMatrixError } from "./matrix.errors";
import type { MatrixCoordinate, TravelMatrixProvider } from "./matrix.provider";

const waypoint = z.object({
    location: z.tuple([longitude, latitude]),
    distance: z.number().nonnegative().optional(),
});
const tableResponse = z.object({
    code: z.literal("Ok"),
    sources: z.array(waypoint),
    destinations: z.array(waypoint),
    distances: providerTableSchema.shape.distanceMetres,
    durations: providerTableSchema.shape.durationSeconds,
    fallback_speed_cells: z.array(z.unknown()).max(0).optional(),
});

function tableUrl(points: readonly MatrixCoordinate[]) {
    const base = process.env.OSRM_BASE_URL;
    const profile = process.env.OSRM_PROFILE;
    if (!base || !URL.canParse(base) || !profile || !/^[\w-]+$/.test(profile)) {
        throw new TravelMatrixError("MATRIX_PROVIDER_CONFIG");
    }
    const url = new URL(base);
    if (
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
    ) {
        throw new TravelMatrixError("MATRIX_PROVIDER_CONFIG");
    }
    const coordinates = points
        .map(
            ({ longitude, latitude }) =>
                longitude.toFixed(6) + "," + latitude.toFixed(6),
        )
        .join(";");
    url.pathname =
        url.pathname.replace(/\/+$/, "") +
        "/table/v1/" +
        profile +
        "/" +
        coordinates;
    url.search = "?annotations=duration,distance";
    return url;
}

// A compressed or chunked response may have no useful Content-Length.
async function readJson(
    response: Response,
    maxBytes: number,
): Promise<unknown> {
    if (!response.body) {
        throw new TravelMatrixError("MATRIX_RESPONSE_INVALID");
    }
    checkLimit(
        "responseBytes",
        Number(response.headers.get("content-length")),
        maxBytes,
    );
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            bytes += value.byteLength;
            checkLimit("responseBytes", bytes, maxBytes);
            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }
    try {
        return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
        throw new TravelMatrixError("MATRIX_RESPONSE_INVALID");
    }
}

function checkStatus(status: number) {
    if (status === 408 || status === 504) {
        throw new TravelMatrixError("MATRIX_TIMEOUT");
    }
    if (status === 429 || status >= 500) {
        throw new TravelMatrixError("MATRIX_PROVIDER_UNAVAILABLE");
    }
    if (status === 413 || status === 414) {
        throw new TravelMatrixError("MATRIX_LIMIT_EXCEEDED");
    }
    // OSRM uses 400 for errors such as NoSegment and TooBig.
    if (status !== 200 && status !== 400) {
        throw new TravelMatrixError("MATRIX_PROVIDER_CONFIG");
    }
}

// Both axes could be permuted together. Check each waypoint against the
// requested position, allowing OSRM's reported snap displacement. This
// geometric check never supplies a road cost.
function matchesInput(
    { location: [lon, lat], distance = 0 }: z.infer<typeof waypoint>,
    point: MatrixCoordinate,
) {
    const rad = Math.PI / 180;
    const chord =
        2 *
        6371000 *
        Math.sqrt(
            Math.sin(((lat - point.latitude) * rad) / 2) ** 2 +
                Math.cos(lat * rad) *
                    Math.cos(point.latitude * rad) *
                    Math.sin(((lon - point.longitude) * rad) / 2) ** 2,
        );
    // Allow for six-decimal coordinates and different geodesic approximations.
    return chord <= distance * 1.01 + 1;
}

function parseTable(
    body: unknown,
    status: number,
    points: readonly MatrixCoordinate[],
) {
    const result = z.object({ code: z.string() }).safeParse(body);
    if (!result.success) {
        throw new TravelMatrixError("MATRIX_RESPONSE_INVALID");
    }
    switch (result.data.code) {
        case "NoSegment":
        case "NoTable":
        case "NoRoute":
            throw new TravelMatrixError("MATRIX_NO_ROAD_DATA");
        case "TooBig":
            throw new TravelMatrixError("MATRIX_LIMIT_EXCEEDED");
        case "InvalidUrl":
        case "InvalidService":
        case "InvalidVersion":
        case "InvalidOptions":
        case "InvalidQuery":
        case "InvalidValue":
        case "NotImplemented":
            throw new TravelMatrixError("MATRIX_PROVIDER_CONFIG");
    }
    const table = tableResponse.safeParse(body);
    if (!table.success || status !== 200) {
        throw new TravelMatrixError("MATRIX_RESPONSE_INVALID");
    }
    const { sources, destinations, distances, durations } = table.data;
    // All-pairs requests use the same ordered, snapped waypoints on both axes.
    if (
        sources.length !== points.length ||
        destinations.length !== points.length ||
        sources.some(
            (origin, i) =>
                !matchesInput(origin, points[i]!) ||
                origin.location.some(
                    (value, axis) => value !== destinations[i]!.location[axis],
                ),
        )
    ) {
        throw new TravelMatrixError("MATRIX_RESPONSE_INVALID");
    }
    return {
        distanceUnit: "metres" as const,
        durationUnit: "seconds" as const,
        distanceMetres: distances,
        durationSeconds: durations,
    };
}

export const osrmProvider: TravelMatrixProvider = {
    source: "OSRM",
    async table(points, { signal, maxUrlBytes, maxResponseBytes }) {
        const url = tableUrl(points);
        checkLimit("urlBytes", Buffer.byteLength(url.href), maxUrlBytes);
        // Never forward coordinates to a redirected host.
        const response = await fetch(url, { signal, redirect: "manual" });
        try {
            checkStatus(response.status);
            const body = await readJson(response, maxResponseBytes);
            return parseTable(body, response.status, points);
        } finally {
            await response.body?.cancel().catch(() => {});
        }
    },
};
