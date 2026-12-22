import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import request from "supertest";
import { it } from "vitest";
import redis from "../../src/config/redis";
import { resetAndSeed, TEST_PASSWORD } from "./fixtures";
import { loadApp, loginAs } from "./helpers/login";
import { buildDriverTrip, replacementDriver } from "./helpers/driver-trip";

const directory = process.env.BL073_SMOKE_DIR;

it.runIf(Boolean(directory))(
    "serves the BL-073 browser smoke fixture",
    async () => {
        process.env.WEB_BASE_URL = "http://localhost:3100";
        const app = await loadApp();
        const fx = await resetAndSeed();
        await redis.flushDb();
        const admin = await loginAs(app, fx.adminA.email);
        const parent = await loginAs(app, fx.parentA.email);
        const built = await buildDriverTrip(app, fx, admin, parent, {
            count: 4,
            siblingRoute: true,
        });
        const receiver = await replacementDriver(app, fx.schoolA.id);
        const sibling = built.plan.routes.find(
            (row) => row.routeCode === "SIBLING",
        )!;
        const schedule = await request(app)
            .post("/api/recurring-schedules")
            .set("Cookie", admin)
            .send({
                routeId: sibling.id,
                effectiveFrom: "2026-09-01",
                effectiveTo: "2026-12-31",
                weekdays: [1, 2, 3, 4, 5, 6, 7],
                plannedStartTime: "06:45",
                defaultVehicleId: sibling.vehicleId,
                defaultDriverId: receiver.profile.id,
            })
            .expect(201);
        await request(app)
            .post("/api/recurring-schedules/" + schedule.body.id + "/activate")
            .set("Cookie", admin)
            .send({})
            .expect(200);
        const receiving = await request(app)
            .post("/api/bus-trips")
            .set("Cookie", admin)
            .send({
                scheduleId: schedule.body.id,
                serviceDate: "2026-09-08",
            })
            .expect(201);
        const newPoint = await request(app)
            .post("/api/bus-stops")
            .set("Cookie", admin)
            .send({
                code: "STOP-SMOKE",
                name: "Cổng khu dân cư An Phú",
                address: "32 đường An Phú",
                latitude: 10.8,
                longitude: 106.7,
                kind: "SERVICE_POINT",
                allowsPickup: true,
                allowsDropoff: true,
                status: "ACTIVE",
            })
            .expect(201);
        const laterRequests = [];
        for (const student of built.demands.slice(2)) {
            const response = await request(app)
                .post("/api/stop-change-requests")
                .set("Cookie", parent)
                .send({
                    studentId: student.studentId,
                    serviceDate: "2026-09-08",
                    direction: "PICKUP",
                    requestedStopId: newPoint.body.id,
                })
                .expect(201);
            laterRequests.push(response.body.id as string);
        }

        await mkdir(directory!, { recursive: true });
        const server = app.listen(18143, "127.0.0.1");
        try {
            await once(server, "listening");
            const runId = randomUUID();
            await writeFile(
                join(directory!, "browser-fixture.json"),
                JSON.stringify({
                    runId,
                    admin: fx.adminA.email,
                    parent: fx.parentA.email,
                    driver: fx.driverA.email,
                    password: TEST_PASSWORD,
                    date: "2026-09-08",
                    studentId: fx.studentA.id,
                    student: fx.studentA.fullName,
                    oldPoint: fx.stopA.id,
                    oldPointName: fx.stopA.name,
                    newPoint: newPoint.body.id,
                    newPointName: newPoint.body.name,
                    source: built.trip.id,
                    receiving: receiving.body.id,
                    laterRequests,
                }),
            );
            const done = join(directory!, "browser-done-" + runId + ".txt");
            const deadline = Date.now() + 900_000;
            while (Date.now() < deadline) {
                if (
                    (await readFile(done, "utf8").catch(() => "")) === "passed"
                ) {
                    return;
                }
                await setTimeout(500);
            }
            throw new Error("Timed out waiting for BL-073 browser smoke");
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    },
    950_000,
);
