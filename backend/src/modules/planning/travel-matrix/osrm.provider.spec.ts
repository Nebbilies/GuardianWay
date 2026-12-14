import { createServer, type ServerResponse } from "node:http";
import { once } from "node:events";
import {
    afterAll,
    afterEach,
    beforeAll,
    beforeEach,
    expect,
    it,
    vi,
} from "vitest";
import { logger } from "../../../utils/logger";
import {
    buildTravelMatrix,
    matrixLimits,
    type PreparedMatrixInput,
} from "./index";

const terminal = "00000000-0000-4000-8000-000000000001";
const point = "00000000-0000-4000-8000-000000000002";
const prepared: PreparedMatrixInput = {
    schoolId: "00000000-0000-4000-8000-000000000003",
    schoolStopId: terminal,
    direction: "PICKUP",
    stops: [
        {
            id: terminal,
            latitude: 10.8,
            longitude: 106.7,
            kind: "SCHOOL",
            allowsPickup: true,
            allowsDropoff: true,
        },
        {
            id: point,
            latitude: 10.79,
            longitude: 106.68,
            kind: "SERVICE_POINT",
            allowsPickup: true,
            allowsDropoff: false,
        },
    ],
};
const locations = [{ location: [106.7, 10.8] }, { location: [106.68, 10.79] }];
const valid = {
    code: "Ok",
    sources: locations,
    destinations: locations,
    distances: [
        [0, 1450.7],
        [1200, 0],
    ],
    durations: [
        [0, 185.3],
        [177.7, 0],
    ],
};

let respond: (response: ServerResponse) => void;
const calls: string[] = [];
const server = createServer((req, res) => {
    calls.push(req.method + " " + req.url);
    respond(res);
});
let base: string;
beforeAll(async () => {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") {
        throw new Error("No local port");
    }
    base = "http://127.0.0.1:" + address.port + "/routing/";
});
afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
});
beforeEach(() => {
    vi.stubEnv("OSRM_BASE_URL", base);
    vi.stubEnv("OSRM_PROFILE", "driving");
    vi.spyOn(logger, "info").mockImplementation(() => {});
    calls.length = 0;
    respond = (res) => res.end(JSON.stringify(valid));
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

it("sends a single ordered longitude,latitude request for both annotations at exact size limits", async () => {
    const path =
        "/table/v1/driving/106.700000,10.800000;106.680000,10.790000?annotations=duration,distance";
    const maxUrlBytes = Buffer.byteLength(
        new URL(base).origin + "/routing" + path,
    );
    const maxResponseBytes = Buffer.byteLength(JSON.stringify(valid));
    const limits = { ...matrixLimits(), maxUrlBytes, maxResponseBytes };
    await expect(
        buildTravelMatrix(prepared, undefined, limits),
    ).resolves.toEqual({
        schemaVersion: 1,
        source: "OSRM",
        distanceUnit: "metres",
        durationUnit: "seconds",
        stopOrder: [terminal, point],
        distanceMetres: valid.distances,
        durationSeconds: [
            [0, 186],
            [178, 0],
        ],
    });
    await expect(
        buildTravelMatrix(prepared, undefined, {
            ...limits,
            maxUrlBytes: maxUrlBytes - 1,
        }),
    ).rejects.toMatchObject({
        code: "MATRIX_LIMIT_EXCEEDED",
        details: { resource: "urlBytes" },
    });
    expect(calls).toEqual(["GET /routing" + path]);
});

it.each([false, true])(
    "limits declared and streamed bytes (chunked %s)",
    async (chunked) => {
        respond = (res) => {
            if (chunked) {
                res.write(" ");
            }
            res.end(JSON.stringify(valid));
        };
        await expect(
            buildTravelMatrix(prepared, undefined, {
                ...matrixLimits(),
                maxResponseBytes: 48,
            }),
        ).rejects.toMatchObject({
            code: "MATRIX_LIMIT_EXCEEDED",
            details: { resource: "responseBytes", limit: 48 },
        });
    },
);

it.each([
    [400, "NoSegment", "MATRIX_NO_ROAD_DATA", false],
    [400, "NoTable", "MATRIX_NO_ROAD_DATA", false],
    [400, "TooBig", "MATRIX_LIMIT_EXCEEDED", false],
    [400, "NotImplemented", "MATRIX_PROVIDER_CONFIG", false],
    [200, "InvalidOptions", "MATRIX_PROVIDER_CONFIG", false],
    [200, "Unrecognized", "MATRIX_RESPONSE_INVALID", false],
    [401, "Unauthorized", "MATRIX_PROVIDER_CONFIG", false],
    [414, "", "MATRIX_LIMIT_EXCEEDED", false],
    [504, "", "MATRIX_TIMEOUT", true],
    [429, "", "MATRIX_PROVIDER_UNAVAILABLE", true],
    [503, "", "MATRIX_PROVIDER_UNAVAILABLE", true],
] as const)(
    "translates HTTP %i and %s into %s",
    async (status, providerCode, code, retryable) => {
        respond = (res) => {
            res.writeHead(status);
            res.end(
                JSON.stringify({
                    code: providerCode,
                    message: "PRIVATE " + point,
                }),
            );
        };
        const failure = await buildTravelMatrix(prepared).catch(
            (error) => error,
        );
        expect(failure).toMatchObject({ code, retryable });
        expect(String(failure)).not.toContain("PRIVATE");
        expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toContain(
            point,
        );
        expect(calls).toHaveLength(1);
    },
);

it.each([
    { distances: undefined },
    {
        durations: [
            [0, null],
            [3, 0],
        ],
    },
    {
        distances: [
            [1, 2],
            [3, 0],
        ],
    },
    { distances: [[0, 2], [3]] },
    {
        distances: [
            [0, "42"],
            [3, 0],
        ],
    },
    { durations: [[0, 2]] },
    { destinations: [...locations].reverse() },
    {
        sources: [...locations].reverse(),
        destinations: [...locations].reverse(),
    },
    { sources: [] },
    { fallback_speed_cells: [[1, 0]] },
])("rejects an unusable OSRM response %j", async (override) => {
    respond = (res) => res.end(JSON.stringify({ ...valid, ...override }));
    await expect(buildTravelMatrix(prepared)).rejects.toMatchObject({
        code: "MATRIX_RESPONSE_INVALID",
    });
});

it("allows OSRM to snap a point to the road without modifying its cost", async () => {
    const snapped = [
        { location: [106.7001, 10.8], distance: 10.94 },
        locations[1],
    ];
    respond = (res) =>
        res.end(
            JSON.stringify({
                ...valid,
                sources: snapped,
                destinations: snapped,
            }),
        );
    await expect(buildTravelMatrix(prepared)).resolves.toMatchObject({
        distanceMetres: valid.distances,
    });
});

it("reports the missing forward leg even when the reverse road exists", async () => {
    respond = (res) =>
        res.end(
            JSON.stringify({
                ...valid,
                distances: [
                    [0, null],
                    [1200, 0],
                ],
                durations: [
                    [0, null],
                    [177.7, 0],
                ],
            }),
        );
    await expect(buildTravelMatrix(prepared)).rejects.toMatchObject({
        code: "MATRIX_PAIR_UNREACHABLE",
        details: { fromStopId: terminal, toStopId: point },
    });
});

it("distinguishes malformed JSON from an interrupted body", async () => {
    respond = (res) => res.end('{"code":"Ok",');
    await expect(buildTravelMatrix(prepared)).rejects.toMatchObject({
        code: "MATRIX_RESPONSE_INVALID",
    });
    respond = (res) => {
        res.write('{"code":"Ok",');
        setImmediate(() => res.destroy());
    };
    await expect(buildTravelMatrix(prepared)).rejects.toMatchObject({
        code: "MATRIX_PROVIDER_UNAVAILABLE",
        retryable: true,
    });
});

it("sanitizes a fetch exception and never follows redirects", async () => {
    respond = (res) =>
        res.writeHead(302, { Location: base + "unexpected" }).end();
    await expect(buildTravelMatrix(prepared)).rejects.toMatchObject({
        code: "MATRIX_PROVIDER_CONFIG",
    });
    expect(calls).toHaveLength(1);
    vi.stubGlobal(
        "fetch",
        vi.fn().mockRejectedValue(new Error("secret " + calls[0])),
    );
    const failure = await buildTravelMatrix(prepared).catch((error) => error);
    expect(failure).toMatchObject({
        code: "MATRIX_PROVIDER_UNAVAILABLE",
        retryable: true,
    });
    expect(String(failure)).not.toContain("secret");
    expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toContain(
        "106.700000",
    );
});

it("aborts a slow response and respects caller cancellation", async () => {
    respond = (res) => res.write('{"code":"Ok",');
    await expect(
        buildTravelMatrix(prepared, undefined, {
            ...matrixLimits(),
            timeoutMs: 50,
        }),
    ).rejects.toMatchObject({ code: "MATRIX_TIMEOUT", retryable: true });
    const controller = new AbortController();
    respond = (res) => {
        res.write("partial");
        controller.abort("private reason");
    };
    await expect(
        buildTravelMatrix(prepared, undefined, undefined, controller.signal),
    ).rejects.toMatchObject({ code: "MATRIX_CANCELLED", retryable: false });
    const count = calls.length;
    await expect(
        buildTravelMatrix(prepared, undefined, undefined, controller.signal),
    ).rejects.toMatchObject({ code: "MATRIX_CANCELLED" });
    expect(calls).toHaveLength(count);
});

it("rejects missing or unsafe provider configuration before I/O", async () => {
    for (const endpoint of [
        undefined,
        "",
        "file:///test",
        "http://user:secret@host",
        base + "?key=secret",
    ]) {
        vi.stubEnv("OSRM_BASE_URL", endpoint);
        await expect(buildTravelMatrix(prepared)).rejects.toMatchObject({
            code: "MATRIX_PROVIDER_CONFIG",
            retryable: false,
        });
    }
    vi.stubEnv("OSRM_BASE_URL", base);
    vi.stubEnv("OSRM_PROFILE", "../test");
    await expect(buildTravelMatrix(prepared)).rejects.toMatchObject({
        code: "MATRIX_PROVIDER_CONFIG",
    });
    expect(calls).toEqual([]);
});
