import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Database } from "../../../config/database";
import { logger } from "../../../utils/logger";
import {
    buildTravelMatrix,
    matrixLimits,
    prepareMatrixInput,
    travelMatrixV1Schema,
    type MatrixInput,
    type ProviderTable,
    type TravelMatrixProvider,
} from "./index";

const schoolId = "10000000-0000-4000-8000-00000000000a";
const terminal = "00000000-0000-4000-8000-000000000001";
const a = "00000000-0000-4000-8000-000000000002";
const b = "00000000-0000-4000-8000-000000000003";
const order = [terminal, a, b];
const rows = order.map((id, index) => ({
    id,
    schoolId,
    kind: index === 0 ? "SCHOOL" : "SERVICE_POINT",
    latitude: index,
    longitude: 106 + index,
    allowsPickup: true,
    allowsDropoff: true,
    name: "Private stop",
    address: "Private address",
}));
const selection: MatrixInput = {
    schoolStopId: terminal,
    serviceStopIds: [b, a, b],
    direction: "PICKUP",
};
const costs: ProviderTable = {
    distanceUnit: "metres",
    durationUnit: "seconds",
    distanceMetres: [
        [0, 1200, 1700],
        [1450, 0, 620],
        [1900, 790, 0],
    ],
    durationSeconds: [
        [0, 180, 245],
        [210, 0, 100],
        [270, 115, 0],
    ],
};
const example = {
    schemaVersion: 1,
    source: "TEST_ONLY",
    stopOrder: order,
    ...costs,
};

function catalog(records: unknown[] = [...rows].reverse()) {
    const findMany = vi.fn().mockResolvedValue(records);
    const db = { stop: { findMany } } as unknown as Database;
    return { db, findMany };
}

function provider(table: ProviderTable = costs): TravelMatrixProvider {
    return { source: "TEST_ONLY", table: vi.fn().mockResolvedValue(table) };
}

beforeEach(() => {
    vi.spyOn(logger, "info").mockImplementation(() => {});
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

it.each(["PICKUP", "DROPOFF"] as const)(
    "orders %s by ID and preserves directed costs",
    async (direction) => {
        const { db, findMany } = catalog();
        const limits = {
            ...matrixLimits(),
            maxInputIds: 3,
            maxStops: 3,
            maxCells: 9,
        };
        const snapshot = await prepareMatrixInput(
            db,
            schoolId.toUpperCase(),
            {
                ...selection,
                direction,
            },
            limits,
        );
        expect(findMany).toHaveBeenCalledExactlyOnceWith({
            where: {
                schoolId,
                id: { in: order },
                status: "ACTIVE",
                deletedAt: null,
            },
        });
        expect(snapshot.stops.map((s) => s.id)).toEqual(order);
        expect(JSON.stringify(snapshot)).not.toContain("Private");
        const source = provider();
        const matrix = await buildTravelMatrix(snapshot, source, limits);
        expect(matrix).toEqual(example);
        expect(source.table).toHaveBeenCalledExactlyOnceWith(
            rows.map(({ longitude, latitude }) => ({ latitude, longitude })),
            expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );
        const { distanceMetres: m, durationSeconds: s } = matrix;
        expect([m[1][2] + m[2][0], s[1][2] + s[2][0]]).toEqual([2520, 370]);
        expect([m[0][2] + m[2][1], s[0][2] + s[2][1]]).toEqual([2490, 360]);
        expect(selection.serviceStopIds).toEqual([b, a, b]);
    },
);

it("normalizes case and retains distinct, co-located stop IDs", async () => {
    const id = "00000000-0000-4000-8000-0000000000ab";
    const { db } = catalog([rows[0], { ...rows[1], id }, rows[1]]);
    const prepared = await prepareMatrixInput(db, schoolId, {
        ...selection,
        serviceStopIds: [id.toUpperCase(), id, a],
    });
    const table = structuredClone(costs);
    table.distanceMetres[1][2] = table.durationSeconds[1][2] = 0;
    table.distanceMetres[2][1] = table.durationSeconds[2][1] = 0;
    await expect(
        buildTravelMatrix(prepared, provider(table)),
    ).resolves.toMatchObject({
        stopOrder: [terminal, a, id],
    });
});

it("rejects invalid selections and all input size overruns before reading", async () => {
    const { db, findMany } = catalog();
    for (const input of [
        { ...selection, serviceStopIds: [] },
        { ...selection, serviceStopIds: [terminal] },
        { ...selection, serviceStopIds: ["bad"] },
        { ...selection, schoolStopId: "" },
        { ...selection, schoolId },
    ]) {
        await expect(
            prepareMatrixInput(db, schoolId, input),
        ).rejects.toMatchObject({
            code: "MATRIX_INPUT_INVALID",
            retryable: false,
        });
    }
    for (const override of [
        { maxInputIds: 2 },
        { maxStops: 2 },
        { maxCells: 8 },
    ]) {
        await expect(
            prepareMatrixInput(db, schoolId, selection, {
                ...matrixLimits(),
                ...override,
            }),
        ).rejects.toMatchObject({ code: "MATRIX_LIMIT_EXCEEDED" });
    }
    expect(findMany).not.toHaveBeenCalled();
});

it("keeps missing records generic and rejects bad coordinates and roles", async () => {
    for (const invalid of [
        { latitude: NaN },
        { latitude: null },
        { latitude: "10" },
        { latitude: -91 },
        { longitude: Infinity },
        { longitude: 181 },
        { longitude: undefined },
        { allowsPickup: false },
        { kind: "SCHOOL" },
    ]) {
        const { db } = catalog([rows[0], { ...rows[1], ...invalid }, rows[2]]);
        await expect(
            prepareMatrixInput(db, schoolId, selection),
        ).rejects.toMatchObject({
            code: "MATRIX_INPUT_INVALID",
        });
    }
    await expect(
        prepareMatrixInput(catalog([]).db, schoolId, selection),
    ).rejects.toMatchObject({
        code: "MATRIX_INPUT_INVALID",
        details: undefined,
    });
});

it("rejects contract drift, non-square costs and noncanonical IDs", () => {
    expect(travelMatrixV1Schema.parse(example)).toEqual(example);
    for (const changes of [
        { schemaVersion: 2 },
        { distanceUnit: "km" },
        { durationUnit: "minutes" },
        { source: "FICTIONAL_SEED" },
        { stopOrder: [terminal, a, a] },
        { stopOrder: [terminal, b, a] },
        { stopOrder: [terminal, a] },
        {
            durationSeconds: [
                [0, 1.1, 2],
                [1, 0, 3],
                [2, 3, 0],
            ],
        },
        { distanceMetres: costs.distanceMetres.slice(1) },
        { durationSeconds: [[0, 1], ...costs.durationSeconds.slice(1)] },
    ]) {
        expect(
            travelMatrixV1Schema.safeParse({ ...example, ...changes }).success,
        ).toBe(false);
    }
});

it("rejects corrupt cells and converts durations only once", async () => {
    const snapshot = await prepareMatrixInput(
        catalog().db,
        schoolId,
        selection,
    );
    for (const [metres, seconds] of [
        [null, 1],
        [1, null],
        [-1, 1],
        [1, -0.1],
        [NaN, 1],
        [1, Infinity],
        [0, 1],
        [1, 0],
        [0, 0],
        [1, Number.MAX_SAFE_INTEGER + 1],
    ]) {
        const table = structuredClone(costs);
        table.distanceMetres[1][2] = metres;
        table.durationSeconds[1][2] = seconds;
        await expect(
            buildTravelMatrix(snapshot, provider(table)),
        ).rejects.toMatchObject({
            code: "MATRIX_RESPONSE_INVALID",
            retryable: false,
        });
    }
    const table = structuredClone(costs);
    table.durationSeconds[2][1] = 114.2;
    table.distanceMetres[2][1] = 789.5;
    const matrix = await buildTravelMatrix(snapshot, provider(table));
    expect(matrix.durationSeconds[2][1]).toBe(115);
    expect(matrix.distanceMetres[2][1]).toBe(789.5);
    expect(table.durationSeconds[2][1]).toBe(114.2);
});

it("identifies a disconnected leg without leaking the stop IDs to logs", async () => {
    const snapshot = await prepareMatrixInput(
        catalog().db,
        schoolId,
        selection,
    );
    const table = structuredClone(costs);
    table.distanceMetres[2][1] = table.durationSeconds[2][1] = null;
    await expect(
        buildTravelMatrix(snapshot, provider(table)),
    ).rejects.toMatchObject({
        code: "MATRIX_PAIR_UNREACHABLE",
        retryable: false,
        details: { fromStopId: b, toStopId: a },
    });
    expect(logger.info).toHaveBeenCalledExactlyOnceWith("Travel matrix", {
        source: "TEST_ONLY",
        stops: 3,
        cells: 9,
        elapsedMs: expect.any(Number),
        outcome: "MATRIX_PAIR_UNREACHABLE",
    });
});

it("validates prepared snapshots and configured budgets again before I/O", async () => {
    const snapshot = await prepareMatrixInput(
        catalog().db,
        schoolId,
        selection,
    );
    const source = provider();
    await expect(
        buildTravelMatrix(snapshot, source, { ...matrixLimits(), maxCells: 8 }),
    ).rejects.toMatchObject({
        code: "MATRIX_LIMIT_EXCEEDED",
        details: {
            resource: "cells",
            requested: 9,
            limit: 8,
        },
    });
    snapshot.stops.reverse();
    await expect(buildTravelMatrix(snapshot, source)).rejects.toMatchObject({
        code: "MATRIX_INPUT_INVALID",
    });
    vi.stubEnv("MATRIX_TIMEOUT_MS", "0");
    await expect(buildTravelMatrix(snapshot, source)).rejects.toMatchObject({
        code: "MATRIX_PROVIDER_CONFIG",
    });
    expect(source.table).not.toHaveBeenCalled();
});

it("bounds the wait for a non-cooperative provider and rejects unit mismatches", async () => {
    const snapshot = await prepareMatrixInput(
        catalog().db,
        schoolId,
        selection,
    );
    const providerAbort = vi.fn();
    let providerSignal: AbortSignal | undefined;
    const stalled: TravelMatrixProvider = {
        source: "TEST_ONLY",
        table: (_, { signal }) => {
            providerSignal = signal;
            signal.onabort = providerAbort;
            return new Promise(() => {});
        },
    };
    await expect(
        buildTravelMatrix(snapshot, stalled, {
            ...matrixLimits(),
            timeoutMs: 20,
        }),
    ).rejects.toMatchObject({ code: "MATRIX_TIMEOUT", retryable: true });
    expect(providerAbort).toHaveBeenCalledOnce();
    expect(providerSignal?.onabort).toBe(providerAbort);
    const wrongUnits: TravelMatrixProvider = {
        source: "TEST_ONLY",
        table: vi.fn().mockResolvedValue({ ...costs, distanceUnit: "km" }),
    };
    await expect(buildTravelMatrix(snapshot, wrongUnits)).rejects.toMatchObject(
        {
            code: "MATRIX_RESPONSE_INVALID",
            retryable: false,
        },
    );
});
