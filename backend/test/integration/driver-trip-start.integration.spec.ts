import { beforeAll, beforeEach, afterEach, expect, it, vi } from "vitest";
import request from "supertest";
import bcrypt from "bcrypt";
import crypto from "node:crypto";

import type { Express } from "express";
import prisma from "../../src/config/prisma";
import redis from "../../src/config/redis";
import { resetAndSeed, TEST_PASSWORD, type Fixture } from "./fixtures";
import { loadApp, loginAs } from "./helpers/login";
import { buildDriverTrip } from "./helpers/driver-trip";
import {
    driverTripDetailSchema,
    tripStartResponseSchema,
} from "../../src/modules/operations/trips";
import { driverTripRepository } from "../../src/modules/operations/trips/driver-trip.repository";
import { tripRepository } from "../../src/modules/operations/trips/trip.repository";
import { manifestRepository } from "../../src/modules/operations/trips/manifest.repository";
import * as database from "../../src/config/database";
import { driverTripService } from "../../src/modules/operations/trips/driver-trip.service";
import { ValidationError } from "../../src/errors/http-errors";

let app: Express,
    fx: Fixture,
    admin: string[],
    parent: string[],
    driver: string[];
beforeAll(async () => {
    app = await loadApp();
});
beforeEach(async () => {
    fx = await resetAndSeed();
    await redis.flushDb();
    admin = await loginAs(app, fx.adminA.email);
    parent = await loginAs(app, fx.parentA.email);
    driver = await loginAs(app, fx.driverA.email);
});
afterEach(() => vi.restoreAllMocks());

it("starts with the latest preparation resources and requires the newly assigned driver/version", async () => {
    const c = await build(),
        other = await secondDriver();
    const vehicle = await prisma.vehicle.create({
        data: {
            schoolId: fx.schoolA.id,
            code: "EDIT017",
            plateNumber: "EDIT017",
            studentCapacity: 29,
            status: "AVAILABLE",
        },
    });
    await request(app)
        .patch("/api/bus-trips/" + c.trip.id)
        .set("Cookie", admin)
        .send({
            expectedDataVersion: 1,
            driverId: other.profile.id,
            vehicleId: vehicle.id,
            plannedStartTime: "06:50",
        })
        .expect(200);
    await get(c.trip.id).expect(403);
    await start(c.trip.id).expect(403);
    expect(
        (await start(c.trip.id, 1, other.cookies).expect(409)).body.code,
    ).toBe("TRIP_VERSION_CONFLICT");
    const opened = await start(c.trip.id, 2, other.cookies).expect(200);
    expect(opened.body.assignment).toMatchObject({
        driverId: other.profile.id,
        vehicleId: vehicle.id,
    });
    expect(opened.body.trip.dataVersion).toBe(3);
    expect(opened.body.trip.stops[0].versionNo).toBe(2);
});

const build = (options: Parameters<typeof buildDriverTrip>[4] = {}) =>
    buildDriverTrip(app, fx, admin, parent, options);
const start = (
    id: string,
    version = 1,
    cookies = driver,
    sourceDeviceKey = "synthetic-phone",
) =>
    request(app)
        .post("/api/bus-trips/" + id + "/start")
        .set("Cookie", cookies)
        .send({ expectedDataVersion: version, sourceDeviceKey });
const get = (id: string, suffix = "", cookies = driver) =>
    request(app)
        .get("/api/bus-trips/" + id + suffix)
        .set("Cookie", cookies);
async function state(id: string) {
    return {
        trip: await prisma.trip.findUniqueOrThrow({ where: { id } }),
        passengers: await prisma.tripPassenger.findMany({
            where: { tripId: id },
            orderBy: { id: "asc" },
        }),
        stops: await prisma.tripStop.findMany({
            where: { tripId: id },
            orderBy: { id: "asc" },
        }),
        assignments: await prisma.tripAssignment.findMany({
            where: { tripId: id },
            orderBy: { id: "asc" },
        }),
        sessions: await prisma.trackingSession.findMany({
            where: { assignmentIdRef: { tripId: id } },
            orderBy: { id: "asc" },
        }),
        audits: await prisma.auditLog.count({
            where: { subjectReference: id },
        }),
    };
}
async function secondDriver() {
    const user = await prisma.userAccount.create({
        data: {
            schoolId: fx.schoolA.id,
            email: "second-driver@gw.test",
            displayName: "Second driver",
            role: "DRIVER",
            status: "ACTIVE",
            activatedAt: new Date(),
            passwordHash: await bcrypt.hash(TEST_PASSWORD, 10),
        },
    });
    const profile = await prisma.driverProfile.create({
        data: {
            schoolId: fx.schoolA.id,
            accountId: user.id,
            code: "SECOND",
            fullName: "Second driver",
            phone: "0900000001",
            status: "AVAILABLE",
        },
    });
    return { user, profile, cookies: await loginAs(app, user.email) };
}
async function unassign(c: Awaited<ReturnType<typeof build>>) {
    return request(app)
        .put(c.assignmentPath + "/" + c.demands[0]!.dayId)
        .set("Cookie", admin)
        .send({
            expectedAssignmentId: c.demands[0]!.assignmentId,
            target: null,
            reason: "Start freshness check",
        });
}

it.each([
    ["NUL", "phone\u0000key"],
    ["unpaired high surrogate", "phone\uD800key"],
    ["unpaired low surrogate", "phone\uDC00key"],
])(
    "rejects a %s device key with a field error before starting a transaction",
    async (_, sourceDeviceKey) => {
        const c = await build({ count: 0 });
        const before = await state(c.trip.id);
        const work = vi.spyOn(database, "transaction");
        const response = await start(
            c.trip.id,
            1,
            driver,
            sourceDeviceKey,
        ).expect(400);
        expect(response.body.errors).toContainEqual(
            expect.objectContaining({ field: "sourceDeviceKey" }),
        );
        expect(work).not.toHaveBeenCalled();
        expect(await state(c.trip.id)).toEqual(before);
    },
);

it("starts with a trimmed device key containing a valid surrogate pair", async () => {
    const c = await build({ count: 0 });
    const response = await start(
        c.trip.id,
        1,
        driver,
        " phone-\uD83D\uDCF1 ",
    ).expect(200);
    expect(response.body.trackingSession.sourceDeviceKey).toBe(
        "phone-\uD83D\uDCF1",
    );
    expect((await state(c.trip.id)).sessions[0]!.sourceDeviceKey).toBe(
        "phone-\uD83D\uDCF1",
    );
});

it("opens at the driver-read clock even when Date.now reports a later time", async () => {
    const c = await build();
    vi.spyOn(Date, "now").mockReturnValue(new Date().getTime() + 60_000);
    const response = await start(c.trip.id).expect(200);
    expect(
        new Date(response.body.assignment.effectiveFrom).getTime(),
    ).toBeLessThanOrEqual(new Date().getTime());
    expect((await get(c.trip.id).expect(200)).body.effectiveAssignment.id).toBe(
        response.body.assignment.id,
    );
    await get(c.trip.id, "/passengers").expect(200);
    const page = await request(app)
        .get("/api/bus-trips?serviceDate=2026-09-08")
        .set("Cookie", driver)
        .expect(200);
    expect(page.body.data.map((trip: { id: string }) => trip.id)).toContain(
        c.trip.id,
    );
});

it("starts with an applied pre-trip absence preserved in the driver manifest", async () => {
    const c = await build();
    await request(app)
        .post("/api/absence-requests")
        .set("Cookie", parent)
        .send({
            studentId: fx.studentA.id,
            serviceDate: "2026-09-08",
            direction: "PICKUP",
        })
        .expect(201);
    await start(c.trip.id, 2).expect(200);
    const manifest = await get(c.trip.id, "/passengers").expect(200);
    expect(manifest.body.passengers[0].disposition).toBe("ABSENT_APPROVED");
});

it.each([
    "marker",
    "regenerated-marker",
    "stop",
    "passenger",
    "regeneration",
] as const)(
    "preserves future %s timestamps and rejects start with a retryable conflict",
    async (kind) => {
        const c = await build();
        const future = new Date(new Date().getTime() + 60_000);
        if (kind === "marker" || kind === "regenerated-marker") {
            if (kind === "regenerated-marker") {
                expect((await unassign(c)).status).toBe(200);
            }
            await prisma.trip.update({
                where: { id: c.trip.id },
                data: { passengerManifestPreparedAt: future },
            });
        } else if (kind === "stop") {
            await prisma.tripStop.updateMany({
                where: { tripId: c.trip.id, effectiveTo: null },
                data: { effectiveFrom: future },
            });
        } else {
            if (kind === "regeneration") {
                expect((await unassign(c)).status).toBe(200);
            }
            await prisma.tripPassenger.updateMany({
                where: { tripId: c.trip.id, effectiveTo: null },
                data: { effectiveFrom: future },
            });
        }
        const before = await state(c.trip.id);
        const response = await start(c.trip.id).expect(409);
        expect(response.body.code).toBe("MANIFEST_CONCURRENT_CHANGE");
        expect(await state(c.trip.id)).toEqual(before);
    },
);

it.each(["PICKUP", "DROPOFF"] as const)(
    "starts a real %s manifest with exactly one actual assignment and phone context",
    async (direction) => {
        const c = await build({ direction });
        const response = await start(c.trip.id).expect(200);
        const body = tripStartResponseSchema.parse(response.body);
        expect(body.trip).toMatchObject({
            status: "OPEN",
            dataVersion: 2,
            direction,
            passengerManifestPrepared: true,
        });
        expect(body.assignment).toMatchObject({
            tripId: c.trip.id,
            vehicleId: fx.busA.id,
            driverId: fx.resourcesA.driver.id,
            effectiveTo: null,
        });
        expect(body.trackingSession).toMatchObject({
            assignmentId: body.assignment.id,
            sourceAccountId: fx.driverA.id,
            sourceDeviceKey: "synthetic-phone",
            effectiveTo: null,
            endedAt: null,
        });
        expect(body.trip.startedAt).toBe(body.assignment.effectiveFrom);
        expect(body.trackingSession.startedAt).toBe(
            body.assignment.effectiveFrom,
        );
        const saved = await state(c.trip.id);
        expect(saved.assignments).toHaveLength(1);
        expect(saved.sessions).toHaveLength(1);
        expect(saved.trip).toMatchObject({
            startedById: fx.driverA.id,
            schoolDepartedAt: null,
        });
        const audit = await prisma.auditLog.findFirstOrThrow({
            where: { subjectReference: c.trip.id, action: "trip.started" },
        });
        expect(JSON.stringify(audit)).not.toContain("synthetic-phone");
        expect(
            await prisma.attendanceEvent.count({
                where: { tripId: c.trip.id },
            }),
        ).toBe(0);
        expect(
            driverTripDetailSchema.parse(
                (await get(c.trip.id).expect(200)).body,
            ),
        ).toEqual(body.trip);
        expect(
            (await get(c.trip.id, "/passengers").expect(200)).body
                .passengers[0],
        ).toMatchObject({ plannedPassengerId: c.demands[0]!.assignmentId });
    },
);

it("synchronizes changed membership and uses the refreshed version before opening", async () => {
    const c = await build();
    await unassign(c).then((r) => expect(r.status).toBe(200));
    const opened = await start(c.trip.id).expect(200);
    expect(opened.body.trip.dataVersion).toBe(3);
    const saved = await state(c.trip.id);
    expect(saved.passengers).toHaveLength(1);
    expect(saved.passengers[0]!.effectiveTo).not.toBeNull();
    expect(
        (await get(c.trip.id, "/passengers").expect(200)).body.passengers,
    ).toEqual([]);
    const blocked = await request(app)
        .put(c.assignmentPath + "/" + c.demands[0]!.dayId)
        .set("Cookie", admin)
        .send({
            expectedAssignmentId: null,
            target: { routeId: c.route.id, plannedStopId: c.point.id },
        });
    expect(blocked.body.code).toBe("ASSIGNMENT_TRIP_STARTED");
});
it("prepares an older empty trip without treating the absent marker as fresh", async () => {
    const c = await build({ count: 0 });
    await prisma.trip.update({
        where: { id: c.trip.id },
        data: { passengerManifestPreparedAt: null },
    });
    expect((await start(c.trip.id).expect(200)).body.trip).toMatchObject({
        dataVersion: 3,
        passengerManifestPrepared: true,
    });
});
it("retains the pinned schedule after deactivation", async () => {
    const c = await build();
    await request(app)
        .post("/api/recurring-schedules/" + c.schedule.id + "/deactivate")
        .set("Cookie", admin)
        .send({})
        .expect(200);
    expect(
        (await start(c.trip.id).expect(200)).body.trip.schedule.routeId,
    ).toBe(c.route.id);
});
it("filters ownership before pagination/count, preserves admin reads, and rejects overrides", async () => {
    const c = await build({ count: 0 }),
        other = await secondDriver();
    const query = "/api/bus-trips?serviceDate=2026-09-08&page=1&limit=1";
    const mine = await request(app)
        .get(query)
        .set("Cookie", driver)
        .expect(200);
    expect(mine.body.data.map((row: { id: string }) => row.id)).toEqual([
        c.trip.id,
    ]);
    expect(mine.body.metadata.totalCount).toBe(1);
    const empty = await request(app)
        .get(query)
        .set("Cookie", other.cookies)
        .expect(200);
    expect(empty.body.metadata.totalCount).toBe(0);
    expect(empty.body.data).toEqual([]);
    await get(c.trip.id, "", other.cookies).expect(403);
    await get(c.trip.id, "/passengers", other.cookies).expect(403);
    await start(c.trip.id, 1, other.cookies).expect(403);
    await request(app)
        .get(query + "&driverId=" + fx.resourcesA.driver.id)
        .set("Cookie", driver)
        .expect(400);
    await request(app)
        .get(query + "&sort=injection")
        .set("Cookie", driver)
        .expect(400);
    expect(
        (await get(c.trip.id, "", admin).expect(200)).body.stopHistory,
    ).toHaveLength(2);
    const before = await state(c.trip.id);
    await get(c.trip.id).expect(200);
    expect(await state(c.trip.id)).toEqual(before);
});
it("rejects missing, foreign, anonymous and forbidden-role commands without broadening mutations", async () => {
    const c = await build({ count: 0 });
    await request(app)
        .post("/api/bus-trips/" + c.trip.id + "/start")
        .send({})
        .expect(401);
    for (const cookies of [
        admin,
        parent,
        await loginAs(app, fx.superAdmin.email),
    ]) {
        await start(c.trip.id, 1, cookies).expect(403);
    }
    const foreign = await loginAs(app, "driver-b@gw.test");
    await start(c.trip.id, 1, foreign).expect(404);
    await get(fx.tripB.id).expect(404);
    await get("00000000-0000-4000-8000-000000000000").expect(404);
    await request(app)
        .post("/api/bus-trips")
        .set("Cookie", driver)
        .send({})
        .expect(403);
    await request(app)
        .patch("/api/bus-trips/" + c.trip.id)
        .set("Cookie", driver)
        .send({ expectedDataVersion: 1, plannedStartTime: "06:50" })
        .expect(403);
    await request(app)
        .post("/api/bus-trips/" + c.trip.id + "/cancel")
        .set("Cookie", driver)
        .send({ expectedDataVersion: 1, reason: "No" })
        .expect(403);
});
it("rejects stale and repeated/cancelled starts and never replaces the phone", async () => {
    const c = await build({ count: 0 });
    expect((await start(c.trip.id, 2).expect(409)).body.code).toBe(
        "TRIP_VERSION_CONFLICT",
    );
    await start(c.trip.id).expect(200);
    const before = await state(c.trip.id);
    expect(
        (await start(c.trip.id, 2, driver, "another-phone").expect(409)).body
            .code,
    ).toBe("TRIP_NOT_PLANNED");
    expect(await state(c.trip.id)).toEqual(before);
    await prisma.trip.update({
        where: { id: c.trip.id },
        data: { status: "COMPLETED", completedAt: new Date() },
    });
    expect((await start(c.trip.id, 2).expect(409)).body.code).toBe(
        "TRIP_NOT_PLANNED",
    );
    await request(app)
        .post("/api/bus-trips/" + fx.tripA.id + "/cancel")
        .set("Cookie", admin)
        .send({ expectedDataVersion: 1, reason: "School closed" })
        .expect(200);
    expect((await start(fx.tripA.id).expect(409)).body.code).toBe(
        "TRIP_NOT_PLANNED",
    );
});
it.each([
    "vehicle",
    "driver",
    "account",
    "school",
    "metadata",
    "assignment",
    "capacity",
    "source",
    "overlay",
] as const)(
    "rejects invalid %s context and preserves all trip history",
    async (kind) => {
        const c = await build({ count: kind === "capacity" ? 2 : 1 });
        if (kind === "vehicle") {
            await prisma.vehicle.update({
                where: { id: fx.busA.id },
                data: { status: "UNAVAILABLE" },
            });
        }
        if (kind === "driver") {
            await prisma.driverProfile.update({
                where: { id: fx.resourcesA.driver.id },
                data: { status: "UNAVAILABLE" },
            });
        }
        if (kind === "account") {
            await prisma.userAccount.update({
                where: { id: fx.driverA.id },
                data: { status: "LOCKED" },
            });
        }
        if (kind === "school") {
            await prisma.school.update({
                where: { id: fx.schoolA.id },
                data: { status: "INACTIVE" },
            });
        }
        if (kind === "metadata") {
            await prisma.trip.update({
                where: { id: c.trip.id },
                data: { startedById: fx.driverA.id },
            });
        }
        if (kind === "assignment") {
            await prisma.tripAssignment.create({
                data: {
                    schoolId: fx.schoolA.id,
                    tripId: c.trip.id,
                    vehicleId: fx.busA.id,
                    driverId: fx.resourcesA.driver.id,
                    assignedById: fx.adminA.id,
                    effectiveFrom: new Date(),
                },
            });
        }
        if (kind === "capacity") {
            await prisma.vehicle.update({
                where: { id: fx.busA.id },
                data: { studentCapacity: 1 },
            });
        }
        if (kind === "source") {
            await prisma.serviceRegistration.update({
                where: { id: c.demands[0]!.registrationId },
                data: { status: "REJECTED" },
            });
        }
        if (kind === "overlay") {
            await prisma.tripPassenger.updateMany({
                where: { tripId: c.trip.id },
                data: { disposition: "ABSENT_APPROVED" },
            });
        }
        const before = await state(c.trip.id);
        const result = await start(c.trip.id);
        expect(result.status).toBe(409);
        expect(await state(c.trip.id)).toEqual(before);
    },
);
it.each(["session", "conditional-update"] as const)(
    "rolls back synchronized passengers and all writes after a %s failure",
    async (failure) => {
        const c = await build();
        await unassign(c).then((r) => expect(r.status).toBe(200));
        const before = await state(c.trip.id);
        if (failure === "session") {
            vi.spyOn(
                driverTripRepository,
                "createSession",
            ).mockRejectedValueOnce(new Error("Injected session failure"));
        } else {
            vi.spyOn(tripRepository, "compareAndSet").mockResolvedValueOnce({
                count: 0,
            });
        }
        await start(c.trip.id).expect(failure === "session" ? 500 : 409);
        expect(await state(c.trip.id)).toEqual(before);
    },
);
it("reads an OPEN trip only during its actual assignment's half-open window", async () => {
    const c = await build();
    const opened = await start(c.trip.id).expect(200);
    const { assignment } = opened.body;
    const effectiveFrom = new Date(assignment.effectiveFrom);
    const effectiveTo = new Date(effectiveFrom.getTime() + 60_000);
    await prisma.tripAssignment.update({
        where: { id: assignment.id },
        data: { effectiveTo },
    });

    const list = () =>
        request(app)
            .get("/api/bus-trips?status=OPEN")
            .set("Cookie", driver)
            .expect(200);

    try {
        vi.setSystemTime(effectiveFrom);
        const expected = {
            id: c.trip.id,
            driver: { id: assignment.driverId },
            vehicle: { id: assignment.vehicleId },
            effectiveAssignment: {
                ...assignment,
                effectiveTo: effectiveTo.toISOString(),
            },
        };
        const page = await list();
        const detail = await get(c.trip.id).expect(200);
        const manifest = await get(c.trip.id, "/passengers").expect(200);
        expect(page.body.metadata.totalCount).toBe(1);
        expect(page.body.data[0]).toMatchObject(expected);
        expect(detail.body).toMatchObject(expected);
        expect(manifest.body.passengers).toHaveLength(1);

        vi.setSystemTime(effectiveTo);
        const expired = await list();
        expect(expired.body.data).toEqual([]);
        expect(expired.body.metadata.totalCount).toBe(0);
        await get(c.trip.id).expect(403);
        await get(c.trip.id, "/passengers").expect(403);
    } finally {
        vi.useRealTimers();
    }
});

it("uses the final actual driver for all reads and excludes overlapping evidence", async () => {
    const c = await build({ count: 0 }),
        other = await secondDriver();
    const from = new Date(Date.now() - 60000),
        split = new Date(Date.now() - 30000);
    await prisma.tripAssignment.create({
        data: {
            schoolId: fx.schoolA.id,
            tripId: c.trip.id,
            vehicleId: fx.busA.id,
            driverId: fx.resourcesA.driver.id,
            assignedById: fx.adminA.id,
            effectiveFrom: from,
            effectiveTo: split,
        },
    });
    const assignment = await prisma.tripAssignment.create({
        data: {
            schoolId: fx.schoolA.id,
            tripId: c.trip.id,
            vehicleId: fx.busA.id,
            driverId: other.profile.id,
            assignedById: fx.adminA.id,
            effectiveFrom: split,
        },
    });
    await prisma.trip.update({
        where: { id: c.trip.id },
        data: { status: "OPEN", startedAt: from },
    });
    for (const suffix of ["", "/passengers"]) {
        await get(c.trip.id, suffix).expect(403);
        await get(c.trip.id, suffix, other.cookies).expect(200);
    }
    expect((await get(c.trip.id, "", other.cookies)).body.driver.id).toBe(
        other.profile.id,
    );
    await prisma.tripAssignment.update({
        where: { id: assignment.id },
        data: { effectiveTo: new Date() },
    });
    await prisma.trip.update({
        where: { id: c.trip.id },
        data: { status: "COMPLETED", completedAt: new Date() },
    });
    await prisma.driverProfile.update({
        where: { id: other.profile.id },
        data: { status: "UNAVAILABLE" },
    });
    await get(c.trip.id, "", other.cookies).expect(200);
    const completed = await request(app)
        .get("/api/bus-trips?status=COMPLETED")
        .set("Cookie", other.cookies)
        .expect(200);
    expect(completed.body.data).toMatchObject([
        {
            id: c.trip.id,
            effectiveAssignment: { id: assignment.id },
        },
    ]);
    await prisma.tripAssignment.update({
        where: { id: assignment.id },
        data: { effectiveFrom: new Date(from.getTime() + 1) },
    });
    await get(c.trip.id, "", other.cookies).expect(403);
    const page = await request(app)
        .get("/api/bus-trips?serviceDate=2026-09-08")
        .set("Cookie", other.cookies)
        .expect(200);
    expect(page.body.data).toEqual([]);
});

function earlyResponse(label: string, response: request.Response) {
    return new Error(
        label +
            " returned before rendezvous: HTTP " +
            response.status +
            " " +
            response.text,
    );
}
async function waitForRendezvous(
    rendezvous: Promise<void>,
    response: Promise<request.Response>,
    label: string,
) {
    await Promise.race([
        rendezvous,
        response.then((result) => {
            throw earlyResponse(label, result);
        }),
    ]);
}

// Release the first locked transaction only after its competitor attempts the lock.
async function overlapping(
    id: string,
    competitor: () => PromiseLike<request.Response>,
) {
    const original = manifestRepository.lock.bind(manifestRepository);
    let attempts = 0,
        entered!: () => void,
        attempted!: () => void,
        release!: () => void;
    const locked = new Promise<void>((resolve) => {
        entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    const secondAttempt = new Promise<void>((resolve) => {
        attempted = resolve;
    });
    vi.spyOn(manifestRepository, "lock").mockImplementation(async (...args) => {
        const number = args[2] === id ? ++attempts : 0;
        if (number === 2) {
            attempted();
        }
        const rows = await original(...args);
        if (number === 1) {
            entered();
            await gate;
        }
        return rows;
    });
    const first = start(id).then((value) => value);
    let second: Promise<request.Response> | undefined;
    try {
        await waitForRendezvous(locked, first, "Start");
        second = Promise.resolve(competitor());
        await waitForRendezvous(secondAttempt, second, "Competitor");
        release();
        return await Promise.all([first, second]);
    } finally {
        release();
        await Promise.allSettled(second ? [first, second] : [first]);
    }
}
it("reports a start response before the first lock instead of hanging", async () => {
    const c = await build({ count: 0 });
    vi.spyOn(driverTripService, "start").mockRejectedValueOnce(
        new ValidationError("Start rejected before lock"),
    );
    const competitor = vi.fn(() => start(c.trip.id));
    await expect(overlapping(c.trip.id, competitor)).rejects.toThrow(
        /Start returned before rendezvous: HTTP 400/,
    );
    expect(competitor).not.toHaveBeenCalled();
});

it("reports a competitor response before its lock and releases the paused start", async () => {
    const c = await build({ count: 0 });
    await expect(
        overlapping(c.trip.id, () => start(c.trip.id, 1, parent)),
    ).rejects.toThrow(/Competitor returned before rendezvous: HTTP 403/);
    expect((await state(c.trip.id)).trip.status).toBe("OPEN");
});

it.each(["start", "edit", "cancel", "regenerate"] as const)(
    "serializes start against %s on the same trip",
    async (command) => {
        const c = await build();
        const results = await overlapping(c.trip.id, () =>
            command === "start"
                ? start(c.trip.id)
                : command === "edit"
                  ? request(app)
                        .patch("/api/bus-trips/" + c.trip.id)
                        .set("Cookie", admin)
                        .send({
                            expectedDataVersion: 1,
                            plannedStartTime: "06:50",
                        })
                  : request(app)
                        .post(
                            "/api/bus-trips/" +
                                c.trip.id +
                                (command === "cancel"
                                    ? "/cancel"
                                    : "/passengers/regenerate"),
                        )
                        .set("Cookie", admin)
                        .send({ expectedDataVersion: 1, reason: "Race" }),
        );
        expect(results.map((result) => result.status)).toEqual([200, 409]);
        expect(results[1]!.body.code).toBe("TRIP_NOT_PLANNED");
        const saved = await state(c.trip.id);
        expect(saved.assignments).toHaveLength(1);
        expect(saved.sessions).toHaveLength(1);
        expect(saved.trip.dataVersion).toBe(2);
    },
);

it.each(["vehicle", "driver", "adjacent", "invalid-open"] as const)(
    "rechecks %s occupancy at start without partial history",
    async (kind) => {
        const c = await build();
        const other = await secondDriver();
        const alternate = await prisma.vehicle.create({
            data: {
                schoolId: fx.schoolA.id,
                code: "ALT017",
                plateNumber: "ALT017",
                studentCapacity: 29,
                status: "AVAILABLE",
            },
        });
        const basis = await prisma.recurringSchedule.findUniqueOrThrow({
            where: { id: c.schedule.id },
        });
        const key = crypto.randomUUID();
        const schedule = await prisma.recurringSchedule.create({
            data: {
                ...basis,
                id: crypto.randomUUID(),
                scheduleKey: key,
                previousScheduleId: null,
            },
        });
        const saved = await state(c.trip.id);
        const shift =
            kind === "adjacent"
                ? Math.max(
                      ...saved.stops.map((stop) => stop.plannedAt.getTime()),
                  ) - saved.trip.plannedStartAt.getTime()
                : 0;
        const competing = await prisma.trip.create({
            data: {
                ...saved.trip,
                id: crypto.randomUUID(),
                scheduleId: schedule.id,
                scheduleKey: key,
                plannedStartAt: new Date(
                    saved.trip.plannedStartAt.getTime() + shift,
                ),
                initialVehicleId: kind === "driver" ? alternate.id : fx.busA.id,
                initialDriverId:
                    kind === "vehicle"
                        ? other.profile.id
                        : fx.resourcesA.driver.id,
                status: kind === "invalid-open" ? "OPEN" : "PLANNED",
                startedAt: kind === "invalid-open" ? new Date() : null,
            },
        });
        for (const stop of saved.stops) {
            await prisma.tripStop.create({
                data: {
                    ...stop,
                    id: crypto.randomUUID(),
                    logicalStopKey: crypto.randomUUID(),
                    tripId: competing.id,
                    plannedAt: new Date(stop.plannedAt.getTime() + shift),
                },
            });
        }
        const before = await state(c.trip.id);
        const response = await start(c.trip.id).expect(
            kind === "adjacent" ? 200 : 409,
        );
        if (kind !== "adjacent") {
            expect(response.body.code).toBe(
                kind === "vehicle"
                    ? "TRIP_VEHICLE_TIME_CONFLICT"
                    : kind === "driver"
                      ? "TRIP_DRIVER_TIME_CONFLICT"
                      : "TRIP_ASSIGNMENT_WINDOW_INVALID",
            );
            expect(await state(c.trip.id)).toEqual(before);
        }
    },
);

async function planningRace(
    change: "remove" | "add" | "move",
    beforePlanning?: () => void,
) {
    const c = await build({ siblingRoute: change === "move" });
    if (change === "add") {
        await unassign(c).then((r) => expect(r.status).toBe(200));
    }
    const availability =
        await import("../../src/modules/operations/trips/assignment-availability.repository");
    const planning =
        await import("../../src/modules/planning/route-plans/assignment.repository");
    const candidates =
        availability.assignmentAvailabilityRepository.candidates.bind(
            availability.assignmentAvailabilityRepository,
        );
    const trips = planning.assignmentRepository.trips.bind(
        planning.assignmentRepository,
    );
    let entered!: () => void,
        release!: () => void,
        paused = false,
        planningRead = false;
    const ready = new Promise<void>((resolve) => {
        entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    vi.spyOn(
        availability.assignmentAvailabilityRepository,
        "candidates",
    ).mockImplementation(async (...args) => {
        const result = await candidates(...args);
        if (!paused) {
            paused = true;
            entered();
            await gate;
        }
        return result;
    });
    vi.spyOn(planning.assignmentRepository, "trips").mockImplementation(
        async (...args) => {
            const result = await trips(...args);
            planningRead = true;
            release();
            return result;
        },
    );
    const starting = start(c.trip.id).then((result) => result);
    let planningRequest: Promise<request.Response> | undefined;
    try {
        await waitForRendezvous(ready, starting, "Start");
        beforePlanning?.();
        const targetRoute = change === "move" ? c.plan.routes[1]! : c.route;
        planningRequest = request(app)
            .put(c.assignmentPath + "/" + c.demands[0]!.dayId)
            .set("Cookie", admin)
            .send({
                expectedAssignmentId:
                    change === "add" ? null : c.demands[0]!.assignmentId,
                target:
                    change === "remove"
                        ? null
                        : {
                              routeId: targetRoute.id,
                              plannedStopId: targetRoute.stops.find(
                                  (stop) => stop.stopId === fx.stopA.id,
                              )!.id,
                          },
                reason: "Coordinated start race",
            })
            .then((result) => result);
        const planningResult = await planningRequest;
        if (!planningRead) {
            throw earlyResponse("Planning PUT", planningResult);
        }
        const started = await starting;
        expect(started.status).toBe(200);
        expect([200, 409]).toContain(planningResult.status);
        if (planningResult.status === 409) {
            expect(planningResult.body.code).toBe("ASSIGNMENT_TRIP_STARTED");
        }
        const source = await prisma.plannedPassenger.findMany({
            where: {
                schoolId: fx.schoolA.id,
                routeId: c.route.id,
                serviceDate: new Date("2026-09-08Z"),
                endedAt: null,
            },
        });
        const saved = await state(c.trip.id);
        expect(
            saved.passengers
                .filter((row) => !row.effectiveTo)
                .map((row) => row.plannedPassengerId)
                .sort(),
        ).toEqual(source.map((row) => row.id).sort());
        expect(saved.assignments).toHaveLength(1);
        expect(saved.sessions).toHaveLength(1);
    } finally {
        release();
        await Promise.allSettled(
            planningRequest ? [starting, planningRequest] : [starting],
        );
    }
}
it.each(["remove", "add", "move"] as const)(
    "serializes start against a planning assignment %s",
    (change) => planningRace(change),
);

it("reports an early planning response and releases the paused start", async () => {
    const planning =
        await import("../../src/modules/planning/route-plans/assignment.repository");
    await expect(
        planningRace("remove", () => {
            vi.spyOn(
                planning.assignmentRepository,
                "current",
            ).mockRejectedValueOnce(
                new ValidationError("Planning rejected before trip read"),
            );
        }),
    ).rejects.toThrow(/Planning PUT returned before rendezvous: HTTP 400/);
    expect(
        await prisma.trip.count({
            where: { schoolId: fx.schoolA.id, status: "OPEN" },
        }),
    ).toBe(1);
});
