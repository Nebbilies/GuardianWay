import { randomUUID } from "node:crypto";
import type { Express } from "express";
import request from "supertest";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { transaction } from "../../src/config/database";
import prisma from "../../src/config/prisma";
import redis from "../../src/config/redis";
import {
    listApprovedDemands,
    registrationSchema,
} from "../../src/modules/planning/service-registrations";
import { stopSchema } from "../../src/modules/planning/stops";
import {
    buildTravelMatrix,
    prepareMatrixInput,
    type TravelMatrixProvider,
} from "../../src/modules/planning/travel-matrix";
import { resetAndSeed, type Fixture } from "./fixtures";
import { loadApp, loginAs } from "./helpers/login";

let app: Express, fx: Fixture, admin: string[], schoolStopId: string;
const filter = { serviceDate: "2026-09-08", direction: "PICKUP" } as const;

async function addStop(code: string, overrides = {}, cookies = admin) {
    const res = await request(app)
        .post("/api/bus-stops")
        .set("Cookie", cookies)
        .send({
            code,
            name: "Synthetic stop",
            address: "Example street",
            latitude: 10.8,
            longitude: 106.7,
            kind: "SERVICE_POINT",
            allowsPickup: true,
            allowsDropoff: true,
            ...overrides,
        })
        .expect(201);
    return stopSchema.parse(res.body).id;
}

beforeAll(async () => {
    app = await loadApp();
});
beforeEach(async () => {
    fx = await resetAndSeed();
    await redis.flushDb();
    admin = await loginAs(app, fx.adminA.email);
    schoolStopId = await addStop("SCHOOL", { kind: "SCHOOL" });
});

it("rejects foreign, unknown, unavailable, wrong-kind and wrong-direction stops before routing", async () => {
    const otherAdmin = await loginAs(app, fx.adminB.email);
    const other = await addStop("FOREIGN", {}, otherAdmin);
    const inactive = await addStop("INACTIVE", { status: "INACTIVE" });
    const deleted = await addStop("DELETED");
    await request(app)
        .delete("/api/bus-stops/" + deleted)
        .set("Cookie", admin)
        .expect(200);
    const dropoffOnly = await addStop("DROPOFF", { allowsPickup: false });
    const pickupSchool = await addStop("PICKUP", {
        kind: "SCHOOL",
        allowsDropoff: false,
    });
    const cases = [
        [schoolStopId, other],
        [schoolStopId, randomUUID()],
        [schoolStopId, inactive],
        [schoolStopId, deleted],
        [schoolStopId, pickupSchool],
        [schoolStopId, schoolStopId],
        [schoolStopId, dropoffOnly],
        [fx.stopA.id, dropoffOnly],
        [randomUUID(), fx.stopA.id],
        [other, fx.stopA.id],
    ];
    for (const [terminal, point] of cases) {
        await expect(
            transaction((db) =>
                prepareMatrixInput(db, fx.schoolA.id, {
                    direction: "PICKUP",
                    schoolStopId: terminal,
                    serviceStopIds: [point],
                }),
            ),
        ).rejects.toMatchObject({
            code: "MATRIX_INPUT_INVALID",
            retryable: false,
            details: undefined,
        });
    }
    const dropoff = (id: string) =>
        transaction((db) =>
            prepareMatrixInput(db, fx.schoolA.id, {
                direction: "DROPOFF",
                schoolStopId: id,
                serviceStopIds: [dropoffOnly],
            }),
        );
    await expect(dropoff(pickupSchool)).rejects.toMatchObject({
        code: "MATRIX_INPUT_INVALID",
    });
    await expect(dropoff(schoolStopId)).resolves.toMatchObject({
        stops: [{ id: schoolStopId }, { id: dropoffOnly }],
    });
});

it("preserves two approved demands at one location and uses current coordinates after the read transaction", async () => {
    const parent = await loginAs(app, fx.parentA.email);
    const post = (url: string, body: object, cookies = admin) =>
        request(app).post(url).set("Cookie", cookies).send(body).expect(201);
    const sibling = await post("/api/students", {
        studentCode: "SIBLING",
        fullName: "Second student",
        status: "ACTIVE",
    });
    const pending = await post("/api/students", {
        studentCode: "PENDING",
        fullName: "Pending student",
        status: "ACTIVE",
    });
    const approvedIds: string[] = [];
    for (const studentId of [
        fx.studentA.id,
        sibling.body.id,
        pending.body.id,
    ]) {
        await post("/api/students/" + studentId + "/guardians", {
            guardianAccountId: fx.parentA.id,
            relationshipLabel: "Parent",
            canTrack: true,
            canRequest: true,
        });
        const submitted = await post(
            "/api/service-registrations",
            {
                studentId,
                days: [
                    filter,
                    { ...filter, direction: "DROPOFF" },
                    { ...filter, serviceDate: "2026-09-09" },
                ].map((day) => ({ ...day, requestedStopId: fx.stopA.id })),
            },
            parent,
        );
        if (studentId === pending.body.id) {
            continue;
        }
        const { id, days } = registrationSchema.parse(submitted.body);
        await request(app)
            .post("/api/service-registrations/" + id + "/approve")
            .set("Cookie", admin)
            .send({
                assignments: days.map((day) => ({
                    registrationDayId: day.id,
                    approvedStopId: fx.stopA.id,
                })),
            })
            .expect(200);
        approvedIds.push(
            days.find(
                (day) =>
                    day.serviceDate === filter.serviceDate &&
                    day.direction === filter.direction,
            )!.id,
        );
    }
    await request(app)
        .patch("/api/bus-stops/" + fx.stopA.id)
        .set("Cookie", admin)
        .send({ latitude: 10.79 })
        .expect(200);

    const before = await prisma.planVersion.count();
    const { demands, prepared } = await transaction(async (db) => {
        const demands = await listApprovedDemands(fx.schoolA.id, filter, db);
        const prepared = await prepareMatrixInput(db, fx.schoolA.id, {
            schoolStopId,
            direction: filter.direction,
            serviceStopIds: demands.map((day) => day.approvedStopId),
        });
        return { demands, prepared };
    }, "RepeatableRead");
    expect(demands.map((d) => d.registrationDayId).sort()).toEqual(
        approvedIds.sort(),
    );
    expect(await listApprovedDemands(fx.schoolB.id, filter)).toEqual([]);
    expect(prepared.stops).toHaveLength(2);
    const source: TravelMatrixProvider = {
        source: "TEST_ONLY",
        table: vi.fn().mockResolvedValue({
            distanceUnit: "metres",
            durationUnit: "seconds",
            distanceMetres: [
                [0, 870],
                [1320, 0],
            ],
            durationSeconds: [
                [0, 105.6],
                [147.2, 0],
            ],
        }),
    };
    const matrix = await buildTravelMatrix(prepared, source);
    expect(source.table).toHaveBeenCalledExactlyOnceWith(
        [
            { latitude: 10.8, longitude: 106.7 },
            { latitude: 10.79, longitude: fx.stopA.longitude },
        ],
        expect.anything(),
    );
    expect(matrix.stopOrder).toEqual([schoolStopId, fx.stopA.id]);
    expect(matrix.durationSeconds).toEqual([
        [0, 106],
        [148, 0],
    ]);
    expect(await prisma.planVersion.count()).toBe(before);
    const after = await listApprovedDemands(fx.schoolA.id, filter);
    expect(after).toEqual(demands);
    for (const demand of after) {
        expect(demand.approvalStopSnapshot).toMatchObject({
            latitude: fx.stopA.latitude,
        });
    }
});
