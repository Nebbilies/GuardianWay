import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, afterEach, expect, it, vi } from "vitest";
import request from "supertest";
import type { Express } from "express";
import prisma from "../../src/config/prisma";
import redis from "../../src/config/redis";
import { transaction } from "../../src/config/database";
import { resetAndSeed, type Fixture } from "./fixtures";
import { loadApp, loginAs } from "./helpers/login";
import { assignmentAvailabilityRepository as repository } from "../../src/modules/operations/trips/assignment-availability.repository";
import { requireTripAssignmentAvailability } from "../../src/modules/operations/trips";
import { accountRepository } from "../../src/modules/system/accounts/account.repository";

let app: Express, fx: Fixture, admin: string[];
beforeAll(async () => {
    app = await loadApp();
});
beforeEach(async () => {
    fx = await resetAndSeed();
    await redis.flushDb();
    admin = await loginAs(app, fx.adminA.email);
});
afterEach(() => vi.restoreAllMocks());
const post = (scheduleId: string, extra = {}) =>
    request(app)
        .post("/api/bus-trips")
        .set("Cookie", admin)
        .send({ scheduleId, serviceDate: "2026-09-01", ...extra });
const patch = (id: string, extra = {}) =>
    request(app)
        .patch(`/api/bus-trips/${id}`)
        .set("Cookie", admin)
        .send({ expectedDataVersion: 1, ...extra });
async function schedule(start = "06:30", end = "07:00") {
    const route = await prisma.plannedRoute.create({
        data: {
            schoolId: fx.schoolA.id,
            planVersionId: fx.resourcesA.plan.id,
            routeCode: randomUUID(),
            label: "Conflict test",
            vehicleId: fx.busA.id,
            capacitySnapshot: 29,
            distanceMetres: 1000,
            durationSeconds: 3600,
        },
    });
    const source = await prisma.plannedStop.findFirstOrThrow({
        where: { routeId: fx.routeA.id },
    });
    await prisma.plannedStop.create({
        data: {
            schoolId: fx.schoolA.id,
            routeId: route.id,
            stopId: fx.stopA.id,
            sequenceNo: 1,
            plannedTime: new Date(`1970-01-01T${end}Z`),
            stopSnapshot: source.stopSnapshot!,
        },
    });
    const row = await prisma.recurringSchedule.create({
        data: {
            schoolId: fx.schoolA.id,
            scheduleKey: randomUUID(),
            versionNo: 1,
            routeId: route.id,
            direction: "PICKUP",
            effectiveFrom: new Date("2026-09-01Z"),
            plannedStartTime: new Date(`1970-01-01T${start}Z`),
            defaultVehicleId: fx.busA.id,
            defaultDriverId: fx.resourcesA.driver.id,
            status: "ACTIVE",
            createdById: fx.adminA.id,
        },
    });
    await prisma.scheduleWeekday.create({
        data: { schoolId: fx.schoolA.id, scheduleId: row.id, isoWeekday: 2 },
    });
    return row.id;
}
async function resources(code = "SECOND") {
    const vehicle = await prisma.vehicle.create({
        data: {
            schoolId: fx.schoolA.id,
            code,
            plateNumber: code,
            studentCapacity: 29,
            status: "AVAILABLE",
        },
    });
    const account = await prisma.userAccount.create({
        data: {
            schoolId: fx.schoolA.id,
            email: `${code.toLowerCase()}@gw.test`,
            displayName: code,
            role: "DRIVER",
            status: "ACTIVE",
            activatedAt: new Date(),
            passwordHash: fx.driverA.passwordHash,
        },
    });
    const driver = await prisma.driverProfile.create({
        data: {
            schoolId: fx.schoolA.id,
            accountId: account.id,
            code,
            fullName: code,
            phone: "0900000001",
            status: "AVAILABLE",
        },
    });
    return { vehicleId: vehicle.id, driverId: driver.id };
}
async function snapshot() {
    return {
        trips: await prisma.trip.findMany({ orderBy: { id: "asc" } }),
        stops: await prisma.tripStop.findMany({ orderBy: { id: "asc" } }),
        passengers: await prisma.tripPassenger.findMany({
            orderBy: { id: "asc" },
        }),
        audits: await prisma.auditLog.count(),
    };
}
it("rejects default vehicle conflicts atomically and preserves logical duplicates", async () => {
    const id = await schedule();
    const before = await snapshot();
    expect((await post(id)).body.code).toBe("TRIP_VEHICLE_TIME_CONFLICT");
    expect(await snapshot()).toEqual(before);
    const duplicate = await post(fx.resourcesA.schedule.id);
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.code).toBe("TRIP_ALREADY_EXISTS");
});
it("checks driver conflicts after an explicit vehicle override", async () => {
    const { vehicleId } = await resources();
    const response = await post(await schedule(), { vehicleId });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe("TRIP_DRIVER_TIME_CONFLICT");
});
it("accepts free overrides, preserves version 1 and ignores another school's trips", async () => {
    const response = await post(await schedule(), await resources());
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
        dataVersion: 1,
        passengerManifestPrepared: true,
    });
});
it("allows exact adjacency and uses saved stops rather than route duration", async () => {
    const response = await post(await schedule("07:00", "07:30"));
    expect(response.status).toBe(201);
    expect(response.body.plannedStartAt).toBe("2026-09-01T00:00:00.000Z");
    expect(
        (await patch(response.body.id, { plannedStartTime: "06:59:59" })).body
            .code,
    ).toBe("TRIP_VEHICLE_TIME_CONFLICT");
});
it("self-excludes unchanged values and shifts stop history after a safe time edit", async () => {
    const response = await patch(fx.tripA.id, { plannedStartTime: "06:35" });
    expect(response.status).toBe(200);
    expect(response.body.dataVersion).toBe(2);
    expect(response.body.stops[0]).toMatchObject({
        versionNo: 2,
        plannedAt: "2026-09-01T00:05:00.000Z",
    });
    expect(response.body.stopHistory).toHaveLength(2);
});
it.each(["vehicle", "driver", "time"])(
    "validates retained resources for a %s-only edit and rolls back",
    async (field) => {
        const second = await resources();
        const created = await post(await schedule("07:00", "07:30"), second);
        expect(created.status).toBe(201);
        // Put the trip in an existing overlap with only one shared resource.
        await prisma.trip.update({
            where: { id: created.body.id },
            data: {
                plannedStartAt: new Date("2026-08-31T23:30Z"),
                ...(field === "vehicle"
                    ? { initialDriverId: fx.resourcesA.driver.id }
                    : { initialVehicleId: fx.busA.id }),
            },
        });
        const before = await snapshot();
        const response = await patch(
            created.body.id,
            field === "vehicle"
                ? { vehicleId: second.vehicleId }
                : field === "driver"
                  ? { driverId: second.driverId }
                  : { plannedStartTime: "06:40" },
        );
        expect(response.status).toBe(409);
        expect(response.body.code).toBe(
            field === "vehicle"
                ? "TRIP_DRIVER_TIME_CONFLICT"
                : "TRIP_VEHICLE_TIME_CONFLICT",
        );
        expect(await snapshot()).toEqual(before);
        expect(
            (
                await patch(created.body.id, {
                    expectedDataVersion: 99,
                    plannedStartTime: "06:40",
                })
            ).body.code,
        ).toBe("TRIP_VERSION_CONFLICT");
    },
);
it.each(["COMPLETED", "CANCELLED"])(
    "does not reserve %s trips",
    async (status) => {
        await prisma.trip.update({
            where: { id: fx.tripA.id },
            data: { status },
        });
        expect((await post(await schedule())).status).toBe(201);
    },
);
it("releases resources after the real cancellation command without removing history", async () => {
    await request(app)
        .post(`/api/bus-trips/${fx.tripA.id}/cancel`)
        .set("Cookie", admin)
        .send({ expectedDataVersion: 1, reason: "School closed" })
        .expect(200);
    expect((await post(await schedule())).status).toBe(201);
    expect(
        await prisma.tripStop.count({ where: { tripId: fx.tripA.id } }),
    ).toBe(1);
});
it("uses the actual current OPEN assignment, not initial or closed assignments", async () => {
    const second = await resources();
    await prisma.trip.update({
        where: { id: fx.tripA.id },
        data: { status: "OPEN", startedAt: new Date() },
    });
    await prisma.tripAssignment.create({
        data: {
            schoolId: fx.schoolA.id,
            tripId: fx.tripA.id,
            vehicleId: fx.busA.id,
            driverId: fx.resourcesA.driver.id,
            effectiveFrom: new Date(Date.now() - 20000),
            effectiveTo: new Date(Date.now() - 10000),
            assignedById: fx.adminA.id,
        },
    });
    await prisma.tripAssignment.create({
        data: {
            schoolId: fx.schoolA.id,
            tripId: fx.tripA.id,
            ...second,
            effectiveFrom: new Date(Date.now() - 10000),
            assignedById: fx.adminA.id,
        },
    });
    const id = await schedule();
    expect((await post(id, second)).body.code).toBe(
        "TRIP_VEHICLE_TIME_CONFLICT",
    );
    expect((await post(id)).status).toBe(201);
    expect(
        (await patch(fx.tripA.id, { plannedStartTime: "06:35" })).body.code,
    ).toBe("TRIP_NOT_PLANNED");
});
it.each([
    ["create", "vehicle"],
    ["create", "driver"],
    ["edit", "vehicle"],
    ["edit", "driver"],
] as const)(
    "blocks a %s overlapping an in-effect OPEN assignment with a finite end (%s)",
    async (action, resource) => {
        const actual = await resources();
        const free = await resources("THIRD");
        const assigned = {
            vehicleId:
                resource === "vehicle" ? actual.vehicleId : free.vehicleId,
            driverId: resource === "driver" ? actual.driverId : free.driverId,
        };
        const startedAt = new Date(Date.now() - 60_000);
        await prisma.trip.update({
            where: { id: fx.tripA.id },
            data: { status: "OPEN", startedAt },
        });
        await prisma.tripAssignment.create({
            data: {
                schoolId: fx.schoolA.id,
                tripId: fx.tripA.id,
                ...actual,
                effectiveFrom: startedAt,
                effectiveTo: new Date(Date.now() + 60 * 60_000),
                assignedById: fx.adminA.id,
            },
        });
        const scheduleId =
            action === "create"
                ? await schedule()
                : await schedule("07:00", "07:30");
        const created =
            action === "edit"
                ? await post(scheduleId, assigned).expect(201)
                : null;
        const before = await snapshot();
        const response = created
            ? await patch(created.body.id, { plannedStartTime: "06:40" })
            : await post(scheduleId, assigned);
        expect(response.status).toBe(409);
        expect(response.body.code).toBe(
            resource === "vehicle"
                ? "TRIP_VEHICLE_TIME_CONFLICT"
                : "TRIP_DRIVER_TIME_CONFLICT",
        );
        expect(await snapshot()).toEqual(before);
    },
);
it.each([
    "missing-assignment",
    "future-assignment",
    "missing-stops",
    "incomplete-resources",
])("fails closed for %s evidence", async (kind) => {
    if (kind.includes("assignment")) {
        await prisma.trip.update({
            where: { id: fx.tripA.id },
            data: { status: "OPEN" },
        });
        if (kind === "future-assignment") {
            await prisma.tripAssignment.create({
                data: {
                    schoolId: fx.schoolA.id,
                    tripId: fx.tripA.id,
                    vehicleId: fx.busA.id,
                    driverId: fx.resourcesA.driver.id,
                    effectiveFrom: new Date(Date.now() + 60000),
                    assignedById: fx.adminA.id,
                },
            });
        }
    } else if (kind === "missing-stops") {
        await prisma.tripStop.deleteMany({ where: { tripId: fx.tripA.id } });
    } else {
        await prisma.trip.update({
            where: { id: fx.tripA.id },
            data: { initialDriverId: null },
        });
    }
    const response = await post(await schedule());
    expect(response.status).toBe(409);
    expect(response.body.code).toBe("TRIP_ASSIGNMENT_WINDOW_INVALID");
});
it.each([
    ["starts at checkAt", "TRIP_VEHICLE_TIME_CONFLICT"],
    ["ends at checkAt", null],
    ["overlaps another effective assignment", "TRIP_ASSIGNMENT_WINDOW_INVALID"],
] as const)("resolves actual assignment that %s", async (scenario, code) => {
    const actual = await resources();
    const checkAt = new Date("2026-08-31T23:45Z");
    const startedAt = new Date("2026-08-31T23:30Z");
    const endsLater = new Date("2026-09-01T00:30Z");
    await prisma.trip.update({
        where: { id: fx.tripA.id },
        data: { status: "OPEN", startedAt },
    });
    const assignment = {
        schoolId: fx.schoolA.id,
        tripId: fx.tripA.id,
        assignedById: fx.adminA.id,
    };
    await prisma.tripAssignment.create({
        data: {
            ...assignment,
            ...actual,
            effectiveFrom:
                scenario === "starts at checkAt" ? checkAt : startedAt,
            effectiveTo: scenario === "ends at checkAt" ? checkAt : endsLater,
        },
    });
    if (scenario !== "starts at checkAt") {
        await prisma.tripAssignment.create({
            data: {
                ...assignment,
                vehicleId: fx.busA.id,
                driverId: fx.resourcesA.driver.id,
                effectiveFrom: checkAt,
            },
        });
    }
    const check = transaction(
        (db) =>
            requireTripAssignmentAvailability(db, fx.schoolA.id, {
                ...actual,
                checkAt,
                plannedStartAt: startedAt,
                stops: [
                    { sequenceNo: 1, plannedAt: new Date("2026-09-01T00:00Z") },
                ],
            }),
        "Serializable",
    );
    if (code) {
        await expect(check).rejects.toMatchObject({ status: 409, code });
    } else {
        await expect(check).resolves.toBeUndefined();
    }
});
it("rejects unauthenticated/forbidden/cross-school edits before availability", async () => {
    await request(app).post("/api/bus-trips").send({}).expect(401);
    const parent = await loginAs(app, fx.parentA.email);
    await request(app)
        .post("/api/bus-trips")
        .set("Cookie", parent)
        .send({})
        .expect(403);
    expect(
        (await patch(fx.tripB.id, { plannedStartTime: "06:30" })).status,
    ).toBe(404);
});
it("requires a Serializable transaction for availability checks", async () => {
    await expect(
        transaction((db) =>
            requireTripAssignmentAvailability(db, fx.schoolA.id, {
                vehicleId: fx.busA.id,
                driverId: fx.resourcesA.driver.id,
                plannedStartAt: new Date("2026-09-01T00:00Z"),
                stops: [
                    { sequenceNo: 1, plannedAt: new Date("2026-09-01T00:30Z") },
                ],
            }),
        ),
    ).rejects.toThrow("Serializable");
});

// Hold the first two predicate reads after they finish, so both requests have
// observed a free resource before either writes. Retries pass without waiting.
async function synchronizeReads(
    requests: [request.Test, request.Test],
    sharedDriver = false,
) {
    const original = repository.candidates.bind(repository);
    let count = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    if (sharedDriver) {
        // Driver validation already takes an exclusive account lock before the
        // availability read. Release the first request when its competitor
        // attempts that lock; waiting for two completed reads would deadlock.
        const lockAndFind =
            accountRepository.lockAndFind.bind(accountRepository);
        let lockAttempts = 0;
        vi.spyOn(accountRepository, "lockAndFind").mockImplementation(
            async (...args) => {
                if (++lockAttempts === 2) {
                    release();
                }
                return lockAndFind(...args);
            },
        );
    }
    vi.spyOn(repository, "candidates").mockImplementation(async (...args) => {
        const rows = await original(...args);
        if (++count <= 2) {
            if (count === 2) {
                release();
            }
            await gate;
        }
        return rows;
    });
    const pending = requests.map((operation) =>
        Promise.resolve(operation.timeout({ deadline: 15000 })),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        await Promise.race([
            gate,
            Promise.race(pending).then((response) => {
                throw new Error(
                    `Request completed before assignment synchronization: HTTP ${response.status} ${response.body.code ?? ""}`,
                );
            }),
            new Promise<never>((_, reject) => {
                timer = setTimeout(
                    () =>
                        reject(
                            new Error("Assignment synchronization timed out"),
                        ),
                    4000,
                );
            }),
        ]);
        return await Promise.all(pending);
    } finally {
        clearTimeout(timer);
        release();
        await Promise.allSettled(pending);
    }
}
it.each(["vehicle", "driver"])(
    "serializes competing creates on the same %s",
    async (kind) => {
        const second = await resources();
        const a = await schedule("07:00", "07:30"),
            b = await schedule("07:00", "07:30");
        const results = await synchronizeReads(
            [
                post(a),
                post(
                    b,
                    kind === "vehicle"
                        ? { driverId: second.driverId }
                        : { vehicleId: second.vehicleId },
                ),
            ],
            kind === "driver",
        );
        expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
        expect(results.find((r) => r.status === 409)!.body.code).toBe(
            kind === "vehicle"
                ? "TRIP_VEHICLE_TIME_CONFLICT"
                : "TRIP_DRIVER_TIME_CONFLICT",
        );
        expect(
            await prisma.trip.count({ where: { schoolId: fx.schoolA.id } }),
        ).toBe(2);
    },
);
it("serializes overlapping edits on distinct trips and preserves the loser's history", async () => {
    const second = await resources();
    const created = await post(await schedule("07:00", "07:30"), second);
    expect(created.status).toBe(201);
    const results = await synchronizeReads([
        patch(fx.tripA.id, { plannedStartTime: "07:00" }),
        patch(created.body.id, {
            vehicleId: fx.busA.id,
            driverId: fx.resourcesA.driver.id,
        }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const rows = await prisma.trip.findMany({
        where: { schoolId: fx.schoolA.id },
    });
    expect(rows.map((r) => r.dataVersion).sort()).toEqual([1, 2]);
});
it("serializes a create against a distinct-trip time edit", async () => {
    const id = await schedule("07:00", "07:30");
    const results = await synchronizeReads([
        post(id),
        patch(fx.tripA.id, { plannedStartTime: "07:00" }),
    ]);
    expect(results.filter((r) => r.status < 300)).toHaveLength(1);
    expect(results.find((r) => r.status === 409)!.body.code).toBe(
        "TRIP_VEHICLE_TIME_CONFLICT",
    );
});
