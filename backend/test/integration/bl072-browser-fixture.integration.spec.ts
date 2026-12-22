import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import request from "supertest";
import type { Express } from "express";
import { beforeAll, beforeEach, it } from "vitest";
import prisma from "../../src/config/prisma";
import redis from "../../src/config/redis";
import { loadApp, loginAs } from "./helpers/login";
import { buildDriverTrip } from "./helpers/driver-trip";
import { resetAndSeed, TEST_PASSWORD, type Fixture } from "./fixtures";

let app: Express;
let fx: Fixture;
const smokeDirectory = process.env.BL072_SMOKE_DIR ?? "";

beforeAll(async () => {
    process.env.WEB_BASE_URL = "http://localhost:3100";
    app = await loadApp();
});

beforeEach(async () => {
    fx = await resetAndSeed();
    await redis.flushDb();
    process.env.ABSENCE_SUBMISSIONS_ENABLED = "true";
    process.env.ABSENCE_DECISIONS_ENABLED = "true";
});

it.runIf(smokeDirectory !== "")(
    "prepares the BL-072 browser fixture and waits for the UI smoke",
    async () => {
        const admin = await loginAs(app, fx.adminA.email);
        const parent = await loginAs(app, fx.parentA.email);
        const driver = await loginAs(app, fx.driverA.email);
        const built = await buildDriverTrip(app, fx, admin, parent, {
            count: 3,
        });
        const started = await request(app)
            .post("/api/bus-trips/" + built.trip.id + "/start")
            .set("Cookie", driver)
            .send({
                expectedDataVersion: built.trip.dataVersion,
                sourceDeviceKey: "bl072-browser",
            })
            .expect(200);
        const requests = [];
        for (const demand of built.demands) {
            const result = await request(app)
                .post("/api/absence-requests")
                .set("Cookie", parent)
                .send({
                    studentId: demand.studentId,
                    serviceDate: "2026-09-08",
                    direction: "PICKUP",
                    reason: "Học sinh có lịch khám",
                })
                .expect(201);
            requests.push(result.body.id as string);
        }
        const blockedPassenger = await prisma.tripPassenger.findFirstOrThrow({
            where: {
                tripId: built.trip.id,
                studentId: built.demands[1]!.studentId,
                effectiveTo: null,
            },
        });
        await request(app)
            .post("/api/bus-trips/" + built.trip.id + "/attendance/manual")
            .set("Cookie", driver)
            .send({
                operationKey: randomUUID(),
                tripPassengerId: blockedPassenger.id,
                expectedAssignmentId: started.body.assignment.id,
                tripStopId: built.trip.stops[0]!.id,
                eventKind: "BOARD",
                occurredAt: new Date().toISOString(),
                reason: "Smoke fixture boarding",
            })
            .expect(200);

        await mkdir(smokeDirectory, { recursive: true });
        const runId = randomUUID();
        const server = app.listen(18133, "127.0.0.1");
        try {
            await once(server, "listening");
            await writeFile(
                join(smokeDirectory, "browser-fixture.json"),
                JSON.stringify({
                    runId,
                    admin: fx.adminA.email,
                    password: TEST_PASSWORD,
                    students: [fx.studentA.fullName, "Student 2", "Student 3"],
                    requests,
                }),
            );
            const done = join(smokeDirectory, `browser-done-${runId}.txt`);
            const deadline = Date.now() + 300_000;
            while (Date.now() < deadline) {
                if (
                    (await readFile(done, "utf8").catch(() => "")) === "passed"
                ) {
                    return;
                }
                await setTimeout(500);
            }
            throw new Error("Timed out waiting for BL-072 browser smoke");
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    },
    320_000,
);
