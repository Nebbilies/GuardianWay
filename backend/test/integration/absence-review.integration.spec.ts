import { beforeAll, beforeEach, afterEach, it, expect, vi } from "vitest";
import request from "supertest";
import type { Express } from "express";
import prisma from "../../src/config/prisma";
import redis from "../../src/config/redis";
import { transaction } from "../../src/config/database";
import { resetAndSeed, type Fixture } from "./fixtures";
import { loadApp, loginAs } from "./helpers/login";
import { buildDriverTrip, replacementDriver } from "./helpers/driver-trip";
import { latch } from "./helpers/trip-race";
import { notificationRepository as repository } from "../../src/modules/system/notifications/notification.repository";
import {
    dispatchNotifications,
    type PushTransport,
} from "../../src/modules/system/notifications/notification.worker";

let app: Express,
    fx: Fixture,
    admin: string[],
    parent: string[],
    driver: string[],
    foreign: string[];
beforeAll(async () => {
    app = await loadApp();
});
beforeEach(async () => {
    fx = await resetAndSeed();
    await redis.flushDb();
    [admin, parent, driver, foreign] = await Promise.all([
        loginAs(app, fx.adminA.email),
        loginAs(app, fx.parentA.email),
        loginAs(app, fx.driverA.email),
        loginAs(app, fx.adminB.email),
    ]);
    process.env.NOTIFICATION_TOKEN_KEY = "12".repeat(32);
    process.env.ABSENCE_SUBMISSIONS_ENABLED = "true";
});
afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.NOTIFICATION_TOKEN_KEY;
    process.env.ABSENCE_SUBMISSIONS_ENABLED = "true";
});
const post = (path: string, body: unknown, cookies = admin) =>
    request(app).post(path).set("Cookie", cookies).send(body);
const build = (count = 1) => buildDriverTrip(app, fx, admin, parent, { count });
const submit = (tripId?: string) =>
    post(
        "/api/absence-requests",
        {
            studentId: fx.studentA.id,
            tripId,
            serviceDate: "2026-09-08",
            direction: "PICKUP",
        },
        parent,
    );
const token = "ExpoPushToken[review-test]";
const installationSecret = "34".repeat(32);
const register = (
    cookies = parent,
    deviceToken = token,
    installationVersion = 1,
    secret = installationSecret,
) =>
    post(
        "/api/notifications/push-endpoints",
        {
            deviceKey: "phone",
            token: deviceToken,
            installationVersion,
            installationSecret: secret,
        },
        cookies,
    );
const provider = (): PushTransport => ({
    send: vi.fn().mockResolvedValue({ status: "ok", id: "ticket" }),
    receipt: vi.fn().mockResolvedValue({ status: "ok" }),
});
async function queuedPush() {
    await build();
    const endpoint = await register().expect(201);
    await submit().expect(201);
    const recipient = await prisma.notificationRecipient.findFirstOrThrow({
        where: { accountId: fx.parentA.id },
    });
    return { endpointId: endpoint.body.id as string, recipient };
}
async function acceptedPush() {
    const queued = await queuedPush();
    await dispatchNotifications(provider());
    const delivery = await prisma.pushDelivery.findFirstOrThrow();
    await prisma.pushDelivery.update({
        where: { id: delivery.id },
        data: {
            attemptedAt: new Date(Date.now() - 16 * 60000),
            respondedAt: new Date(Date.now() - 16 * 60000),
        },
    });
    return { ...queued, delivery };
}

it("recovers a lost absence response after cancellation and requires an explicit replacement trip", async () => {
    const c = await build();
    const first = await submit().expect(201);
    // Operational timestamps can be later than the replacement's save time.
    await prisma.absenceRequest.update({
        where: { id: first.body.id },
        data: { submittedAt: new Date(Date.now() + 3600000) },
    });
    await post(`/api/bus-trips/${c.trip.id}/cancel`, {
        expectedDataVersion: 2,
        reason: "Replacement schedule",
    }).expect(200);
    const history = await prisma.tripPassenger.findMany({
        where: { tripId: c.trip.id },
        orderBy: { id: "asc" },
    });
    expect((await submit().expect(201)).body).toEqual(first.body);
    const schedule = await post("/api/recurring-schedules", {
        routeId: c.route.id,
        effectiveFrom: "2026-09-01",
        effectiveTo: "2026-12-31",
        weekdays: [1, 2, 3, 4, 5, 6, 7],
        plannedStartTime: "06:45",
        defaultVehicleId: fx.busA.id,
        defaultDriverId: fx.resourcesA.driver.id,
    }).expect(201);
    await post(
        `/api/recurring-schedules/${schedule.body.id}/activate`,
        {},
    ).expect(200);
    const replacement = await post("/api/bus-trips", {
        scheduleId: schedule.body.id,
        serviceDate: "2026-09-08",
    }).expect(201);
    const before = await prisma.tripPassenger.findMany({
        where: { tripId: replacement.body.id },
        orderBy: { id: "asc" },
    });
    const notificationCount = await prisma.notification.count();
    expect((await submit().expect(201)).body).toEqual(first.body);
    expect((await submit(c.trip.id).expect(201)).body).toEqual(first.body);
    expect(await prisma.absenceRequest.count()).toBe(1);
    expect(await prisma.notification.count()).toBe(notificationCount);
    expect(
        await prisma.tripPassenger.findMany({
            where: { tripId: replacement.body.id },
            orderBy: { id: "asc" },
        }),
    ).toEqual(before);
    const next = await submit(replacement.body.id).expect(201);
    expect(next.body.tripId).toBe(replacement.body.id);
    expect(next.body.id).not.toBe(first.body.id);
    expect((await submit().expect(201)).body).toEqual(first.body);
    expect((await submit(replacement.body.id).expect(201)).body).toEqual(
        next.body,
    );
    expect(await prisma.absenceRequest.count()).toBe(2);
    expect(await prisma.notification.count()).toBe(notificationCount + 1);
    const stored = await request(app)
        .get("/api/absence-requests")
        .set("Cookie", parent)
        .expect(200);
    expect(stored.body.data).toEqual([
        expect.objectContaining({
            id: first.body.id,
            relatedTrip: expect.objectContaining({
                id: c.trip.id,
                status: "CANCELLED",
            }),
        }),
        expect.objectContaining({
            id: next.body.id,
            relatedTrip: expect.objectContaining({
                id: replacement.body.id,
                status: "PLANNED",
            }),
        }),
    ]);
    expect(
        await prisma.tripPassenger.findMany({
            where: { tripId: c.trip.id },
            orderBy: { id: "asc" },
        }),
    ).toEqual(history);
});

it("reports an absence only against the current prepared route after reassignment", async () => {
    const c = await buildDriverTrip(app, fx, admin, parent, {
        siblingRoute: true,
    });
    const demand = c.demands[0]!;
    const route = c.plan.routes[1]!;
    const point = route.stops.find((stop) => stop.stopId === fx.stopA.id)!;
    await request(app)
        .put(`${c.assignmentPath}/${demand.dayId}`)
        .set("Cookie", admin)
        .send({
            expectedAssignmentId: demand.assignmentId,
            target: { routeId: route.id, plannedStopId: point.id },
        })
        .expect(200);

    const originalTripId: string = c.trip.id;
    const originalRoster = () =>
        prisma.tripPassenger.findMany({ where: { tripId: originalTripId } });
    const original = await originalRoster();
    expect(original).toMatchObject([
        { plannedPassengerId: demand.assignmentId, disposition: "EXPECTED" },
    ]);
    for (const tripId of [undefined, originalTripId]) {
        expect((await submit(tripId).expect(409)).body.code).toBe(
            "ABSENCE_TRIP_NOT_FOUND",
        );
    }
    expect(await prisma.absenceRequest.count()).toBe(0);
    expect(await originalRoster()).toEqual(original);

    const replacement = await replacementDriver(app, fx.schoolA.id);
    const schedule = await post("/api/recurring-schedules", {
        routeId: route.id,
        effectiveFrom: "2026-09-01",
        effectiveTo: "2026-12-31",
        weekdays: [1, 2, 3, 4, 5, 6, 7],
        plannedStartTime: "06:45",
        defaultVehicleId: route.vehicleId,
        defaultDriverId: replacement.profile.id,
    }).expect(201);
    await post(
        `/api/recurring-schedules/${schedule.body.id}/activate`,
        {},
    ).expect(200);
    const trip = await post("/api/bus-trips", {
        scheduleId: schedule.body.id,
        serviceDate: "2026-09-08",
    }).expect(201);

    const absence = await submit().expect(201);
    expect(absence.body).toMatchObject({
        tripId: trip.body.id,
        status: "APPLIED",
    });
    const manifest = await request(app)
        .get(`/api/bus-trips/${trip.body.id}/passengers`)
        .set("Cookie", replacement.cookies)
        .expect(200);
    expect(manifest.body.passengers).toMatchObject([
        { student: { id: demand.studentId }, disposition: "ABSENT_APPROVED" },
    ]);
    expect(await prisma.absenceRequest.count()).toBe(1);
    expect(await originalRoster()).toEqual(original);
});

it("retimes and explicitly reconciles dispatch changes while retaining the absence decision", async () => {
    const c = await build(2);
    const absence = await submit().expect(201);
    await request(app)
        .patch(`/api/bus-trips/${c.trip.id}`)
        .set("Cookie", admin)
        .send({ expectedDataVersion: 2, plannedStartTime: "06:50" })
        .expect(200);
    const saved = await prisma.tripPassenger.findFirstOrThrow({
        where: {
            tripId: c.trip.id,
            studentId: fx.studentA.id,
            effectiveTo: null,
        },
    });
    expect(saved.absenceRequestId).toBe(absence.body.id);
    expect(saved.disposition).toBe("ABSENT_APPROVED");
    expect(saved.versionNo).toBe(3);
    const other = c.demands[1]!;
    await request(app)
        .put(`${c.assignmentPath}/${other.dayId}`)
        .set("Cookie", admin)
        .send({ expectedAssignmentId: other.assignmentId, target: null })
        .expect(200);
    await post(
        `/api/bus-trips/${c.trip.id}/start`,
        { expectedDataVersion: 3, sourceDeviceKey: "phone" },
        driver,
    ).expect(409);
    await post(`/api/bus-trips/${c.trip.id}/passengers/regenerate`, {
        expectedDataVersion: 3,
    }).expect(409);
    const fixed = await post(
        `/api/bus-trips/${c.trip.id}/passengers/regenerate`,
        {
            expectedDataVersion: 3,
            preserveAppliedAbsences: true,
            reason: "Dispatch reconciles assignments",
        },
    ).expect(200);
    expect(fixed.body.passengers).toHaveLength(1);
    expect(fixed.body.passengers[0].disposition).toBe("ABSENT_APPROVED");
    expect(
        await prisma.tripPassenger.findUnique({ where: { id: saved.id } }),
    ).toEqual(saved);
    await post(
        `/api/bus-trips/${c.trip.id}/start`,
        { expectedDataVersion: 4, sourceDeviceKey: "phone" },
        driver,
    ).expect(200);
});

it("restores the saved absence when an allocation leaves and returns", async () => {
    const c = await build();
    const absence = await submit().expect(201);
    const demand = c.demands[0]!;
    await request(app)
        .put(`${c.assignmentPath}/${demand.dayId}`)
        .set("Cookie", admin)
        .send({ expectedAssignmentId: demand.assignmentId, target: null })
        .expect(200);
    const empty = await post(
        `/api/bus-trips/${c.trip.id}/passengers/regenerate`,
        { expectedDataVersion: 2, preserveAppliedAbsences: true },
    ).expect(200);
    expect(empty.body.passengers).toEqual([]);
    await request(app)
        .put(`${c.assignmentPath}/${demand.dayId}`)
        .set("Cookie", admin)
        .send({
            expectedAssignmentId: null,
            target: { routeId: c.route.id, plannedStopId: c.point.id },
        })
        .expect(200);
    const restored = await post(
        `/api/bus-trips/${c.trip.id}/passengers/regenerate`,
        { expectedDataVersion: 3, preserveAppliedAbsences: true },
    ).expect(200);
    expect(restored.body.passengers[0].disposition).toBe("ABSENT_APPROVED");
    expect(
        (
            await prisma.tripPassenger.findFirstOrThrow({
                where: { tripId: c.trip.id, effectiveTo: null },
            })
        ).absenceRequestId,
    ).toBe(absence.body.id);
});

it("keeps new submissions disabled unless compatible start handling has been enabled", async () => {
    await build();
    delete process.env.ABSENCE_SUBMISSIONS_ENABLED;
    await submit().expect(503);
    expect(await prisma.absenceRequest.count()).toBe(0);
});

it("reuses the original endpoint for the same token and excludes genuinely new devices", async () => {
    const { endpointId, recipient } = await queuedPush();
    const original = await prisma.pushEndpoint.findUniqueOrThrow({
        where: { id: endpointId },
    });
    // Exercise the upgrade path for tokens encrypted before fingerprints were introduced.
    await prisma.pushEndpoint.update({
        where: { id: endpointId },
        data: {
            tokenFingerprint: null,
            installationVersion: 0,
            installationSecretHash: null,
        },
    });
    expect((await register().expect(201)).body.id).toBe(endpointId);
    expect(
        (
            await prisma.pushEndpoint.findUniqueOrThrow({
                where: { id: endpointId },
            })
        ).effectiveFrom,
    ).toEqual(original.effectiveFrom);
    const send = provider();
    await dispatchNotifications(send);
    expect(send.send).toHaveBeenCalledTimes(1);
    const replacement = await register(
        parent,
        "ExpoPushToken[changed-token]",
        2,
    ).expect(201);
    expect(replacement.body.id).not.toBe(endpointId);
    expect(
        (
            await prisma.pushEndpoint.findUniqueOrThrow({
                where: { id: endpointId },
            })
        ).effectiveTo,
    ).not.toBeNull();
    await dispatchNotifications(send);
    expect(send.send).toHaveBeenCalledTimes(1);
    expect(
        await transaction((db) =>
            repository.claim(db, recipient.id, replacement.body.id),
        ),
    ).toBeNull();
});

it("transfers a reused push token to the new account without transferring the inbox", async () => {
    const { endpointId } = await queuedPush();
    const next = await register(foreign, token, 2).expect(201);
    expect(next.body.id).not.toBe(endpointId);
    expect(
        (
            await prisma.pushEndpoint.findUniqueOrThrow({
                where: { id: endpointId },
            })
        ).effectiveTo,
    ).not.toBeNull();
    const send = provider();
    await dispatchNotifications(send);
    expect(send.send).not.toHaveBeenCalled();
    expect(
        (
            await request(app)
                .get("/api/notifications")
                .set("Cookie", foreign)
                .expect(200)
        ).body.data,
    ).toEqual([]);
});

it.each(["owner", "same school", "other school"])(
    "rejects device-key-only takeover by %s without disrupting delivery",
    async (caller) => {
        const { endpointId } = await queuedPush();
        const original = await prisma.pushEndpoint.findUniqueOrThrow({
            where: { id: endpointId },
        });
        expect(original.installationSecretHash).toMatch(/^[0-9a-f]{64}$/);
        expect(original.installationSecretHash).not.toBe(installationSecret);
        const cookies =
            caller === "owner"
                ? parent
                : caller === "same school"
                  ? admin
                  : foreign;
        const rejected = await register(
            cookies,
            "ExpoPushToken[attacker]",
            100,
            "56".repeat(32),
        ).expect(409);
        expect(rejected.body.code).toBe("PUSH_INSTALLATION_STALE");
        expect(await prisma.pushEndpoint.findMany()).toEqual([original]);
        const send = provider();
        await dispatchNotifications(send);
        expect(send.send).toHaveBeenCalledExactlyOnceWith(token);
    },
);

it.each([0, 3])(
    "bootstraps an endpoint at version %i only with its original account, key and token",
    async (installationVersion) => {
        const original = await register().expect(201);
        await prisma.pushEndpoint.update({
            where: { id: original.body.id },
            data: {
                tokenFingerprint: null,
                installationVersion,
                installationSecretHash: null,
            },
        });
        const before = await prisma.pushEndpoint.findUniqueOrThrow({
            where: { id: original.body.id },
        });
        for (const cookies of [parent, foreign]) {
            const rejected = await post(
                "/api/notifications/push-endpoints",
                {
                    deviceKey: "different-installation",
                    token,
                    installationVersion: 4,
                    installationSecret,
                },
                cookies,
            ).expect(409);
            expect(rejected.body.code).toBe("PUSH_INSTALLATION_STALE");
        }
        await register(foreign, token, 4).expect(409);
        await register(
            parent,
            "ExpoPushToken[rotated-before-bootstrap]",
            4,
        ).expect(409);
        expect(await prisma.pushEndpoint.findMany()).toEqual([before]);
        expect((await register(parent, token, 4).expect(201)).body).toEqual(
            original.body,
        );
        const adopted = await prisma.pushEndpoint.findUniqueOrThrow({
            where: { id: original.body.id },
        });
        expect(adopted.effectiveFrom).toEqual(before.effectiveFrom);
        expect(adopted.installationSecretHash).toMatch(/^[0-9a-f]{64}$/);
        // After bootstrap, rotation and account handoff do not need the old token.
        await register(
            foreign,
            "ExpoPushToken[rotated-after-bootstrap]",
            5,
        ).expect(201);
    },
);

it.each(["same account", "other school"])(
    "bootstraps the active legacy endpoint despite retired token history from %s",
    async (owner) => {
        const oldToken = "ExpoPushToken[retired-legacy]";
        const retired = await register(
            owner === "same account" ? parent : foreign,
            oldToken,
        ).expect(201);
        const active = await register(parent, token, 2).expect(201);
        // Both additive migrations preserve historical rows with version zero
        // and no installation secret or token fingerprint.
        await prisma.pushEndpoint.updateMany({
            data: {
                installationVersion: 0,
                installationSecretHash: null,
                tokenFingerprint: null,
            },
        });
        const history = await prisma.pushEndpoint.findUniqueOrThrow({
            where: { id: retired.body.id },
        });
        const original = await prisma.pushEndpoint.findUniqueOrThrow({
            where: { id: active.body.id },
        });
        await register(foreign, token).expect(409);
        await register(parent, oldToken).expect(409);
        await post(
            "/api/notifications/push-endpoints",
            {
                deviceKey: "different-installation",
                token,
                installationVersion: 1,
                installationSecret,
            },
            parent,
        ).expect(409);
        expect((await register().expect(201)).body.id).toBe(active.body.id);
        expect(
            await prisma.pushEndpoint.findUniqueOrThrow({
                where: { id: active.body.id },
            }),
        ).toMatchObject({
            effectiveFrom: original.effectiveFrom,
            installationVersion: 1,
            installationSecretHash: expect.stringMatching(/^[0-9a-f]{64}$/),
        });
        expect(
            await prisma.pushEndpoint.findUniqueOrThrow({
                where: { id: retired.body.id },
            }),
        ).toEqual(history);
        await register(foreign, "ExpoPushToken[after-bootstrap]", 2).expect(
            201,
        );
    },
);

it("requires an installation secret and retains it through revocation and rotation", async () => {
    await post(
        "/api/notifications/push-endpoints",
        {
            deviceKey: "phone",
            token,
            installationVersion: 1,
        },
        parent,
    ).expect(400);
    await register(parent, token, 1, "short").expect(400);
    const original = await register().expect(201);
    await request(app)
        .delete(`/api/notifications/push-endpoints/${original.body.id}`)
        .set("Cookie", parent)
        .send({ installationVersion: 2 })
        .expect(200);
    await register(
        foreign,
        "ExpoPushToken[rotated]",
        3,
        "56".repeat(32),
    ).expect(409);
    const rotated = await register(foreign, "ExpoPushToken[rotated]", 3).expect(
        201,
    );
    await register(parent, token, 4, "56".repeat(32)).expect(409);
    expect(
        await prisma.pushEndpoint.findMany({ where: { effectiveTo: null } }),
    ).toEqual([
        expect.objectContaining({
            id: rotated.body.id,
            accountId: fx.adminB.id,
        }),
    ]);
});

it.each(["revoke", "invalidate"])(
    "can %s a successor whose start is ahead of the handling clock",
    async (action) => {
        const first = await register().expect(201);
        await prisma.pushEndpoint.update({
            where: { id: first.body.id },
            data: { effectiveFrom: new Date(Date.now() + 3600000) },
        });
        const successor = await register(
            foreign,
            "ExpoPushToken[successor]",
            2,
        ).expect(201);
        const before = await prisma.pushEndpoint.findUniqueOrThrow({
            where: { id: successor.body.id },
        });
        expect(before.effectiveFrom.getTime()).toBeGreaterThan(Date.now());
        if (action === "revoke") {
            await request(app)
                .delete(
                    `/api/notifications/push-endpoints/${successor.body.id}`,
                )
                .set("Cookie", parent)
                .send({ installationVersion: 3 })
                .expect(404);
            await request(app)
                .delete(
                    `/api/notifications/push-endpoints/${successor.body.id}`,
                )
                .set("Cookie", foreign)
                .send({ installationVersion: 3 })
                .expect(200);
        } else {
            await transaction((db) =>
                repository.invalidateEndpoint(db, successor.body.id),
            );
        }
        const closed = await prisma.pushEndpoint.findUniqueOrThrow({
            where: { id: successor.body.id },
        });
        expect(closed.effectiveTo!.getTime()).toBe(
            before.effectiveFrom.getTime() + 1,
        );
        expect(closed.revocationReason).toBe(
            action === "revoke" ? "USER_REVOKED" : "DEVICE_NOT_REGISTERED",
        );
        expect(
            await prisma.pushEndpoint.count({ where: { effectiveTo: null } }),
        ).toBe(0);
    },
);

it("rejects an older installation registration that reaches the lock after an account handoff", async () => {
    const { endpointId } = await queuedPush();
    let release!: () => void;
    let reached!: () => void;
    const blocked = new Promise<void>((resolve) => {
        release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
        reached = resolve;
    });
    const lock = repository.lockInstallation;
    vi.spyOn(repository, "lockInstallation").mockImplementationOnce(
        async (...args) => {
            reached();
            await blocked;
            return lock(...args);
        },
    );
    const stale = register().then((response) => response);
    await entered;
    let successorId: string;
    try {
        const successor = await register(foreign, token, 2).expect(201);
        successorId = successor.body.id;
    } finally {
        release();
    }
    const rejected = await stale;
    expect([rejected.status, rejected.body.code]).toEqual([
        409,
        "PUSH_INSTALLATION_STALE",
    ]);
    expect(
        await prisma.pushEndpoint.findMany({ where: { effectiveTo: null } }),
    ).toEqual([
        expect.objectContaining({
            id: successorId,
            accountId: fx.adminB.id,
            installationVersion: 2,
        }),
    ]);
    expect(
        (
            await prisma.pushEndpoint.findUniqueOrThrow({
                where: { id: endpointId },
            })
        ).revocationReason,
    ).toBe("OWNERSHIP_TRANSFERRED");
    const send = provider();
    await dispatchNotifications(send);
    expect(send.send).not.toHaveBeenCalled();
    await request(app)
        .delete(`/api/notifications/push-endpoints/${successorId}`)
        .set("Cookie", foreign)
        .send({ installationVersion: 3 })
        .expect(200);
    await register().expect(409);
    await register(foreign, token, 2).expect(409);
    await register(parent, token, 4).expect(201);
});

it("fences all older registration intents when revoke wins the installation lock", async () => {
    const { endpointId } = await queuedPush();
    const paused = latch("pending rotations before installation lock");
    const resume = latch("release old registration intents");
    const lock = repository.lockInstallation;
    let waiting = 0;
    vi.spyOn(repository, "lockInstallation").mockImplementation(
        async (...args) => {
            if (++waiting <= 2) {
                if (waiting === 2) {
                    paused.release();
                }
                await resume.wait();
            }
            return lock(...args);
        },
    );
    const rotations = Promise.all([
        register(parent, "ExpoPushToken[pending-two]", 2).then((r) => r),
        register(parent, "ExpoPushToken[pending-four]", 4).then((r) => r),
    ]);
    try {
        await paused.wait(rotations);
        await request(app)
            .delete(`/api/notifications/push-endpoints/${endpointId}`)
            .set("Cookie", parent)
            .send({ installationVersion: 5 })
            .expect(200);
    } finally {
        resume.release();
        await rotations;
    }
    for (const rejected of await rotations) {
        expect([rejected.status, rejected.body.code]).toEqual([
            409,
            "PUSH_INSTALLATION_STALE",
        ]);
    }
    expect(await prisma.pushEndpoint.findMany()).toEqual([
        expect.objectContaining({
            id: endpointId,
            installationVersion: 5,
            revocationReason: "USER_REVOKED",
            effectiveTo: expect.any(Date),
        }),
    ]);
    const transport = provider();
    await dispatchNotifications(transport);
    expect(transport.send).not.toHaveBeenCalled();
    // A deliberate login/handoff after the revocation uses a new intent.
    await register(foreign, token, 6).expect(201);
});

it("revokes the current same-account rotation even when logout names its retired predecessor", async () => {
    const original = await register().expect(201);
    const rotated = await register(
        parent,
        "ExpoPushToken[rotation-won]",
        2,
    ).expect(201);
    await request(app)
        .delete(`/api/notifications/push-endpoints/${original.body.id}`)
        .set("Cookie", parent)
        .send({ installationVersion: 5 })
        .expect(200);
    expect(
        await prisma.pushEndpoint.count({ where: { effectiveTo: null } }),
    ).toBe(0);
    expect(
        await prisma.pushEndpoint.findUniqueOrThrow({
            where: { id: rotated.body.id },
        }),
    ).toMatchObject({
        installationVersion: 5,
        revocationReason: "USER_REVOKED",
    });
    await register(parent, "ExpoPushToken[rotation-won]", 4).expect(409);
    await register(parent, "ExpoPushToken[rotation-won]", 5).expect(409);
});

it("requires a newer revoke intent, retries it safely, and protects a successor account", async () => {
    const original = await register().expect(201);
    const revoke = (installationVersion?: number) =>
        request(app)
            .delete(`/api/notifications/push-endpoints/${original.body.id}`)
            .set("Cookie", parent)
            .send(
                installationVersion === undefined
                    ? {}
                    : { installationVersion },
            );
    await revoke().expect(400);
    await revoke(0).expect(400);
    await revoke(1).expect(409);
    expect(
        await prisma.pushEndpoint.count({ where: { effectiveTo: null } }),
    ).toBe(1);
    await revoke(2).expect(200);
    const revoked = await prisma.pushEndpoint.findMany();
    await revoke(2).expect(200);
    expect(await prisma.pushEndpoint.findMany()).toEqual(revoked);
    await register(parent, token, 2).expect(409);
    await register(parent, token, 3).expect(201);
    const successor = await register(foreign, token, 4).expect(201);
    const before = await prisma.pushEndpoint.findMany();
    await revoke(5).expect(404);
    expect(await prisma.pushEndpoint.findMany()).toEqual(before);
    expect(
        await prisma.pushEndpoint.findMany({ where: { effectiveTo: null } }),
    ).toEqual([
        expect.objectContaining({
            id: successor.body.id,
            accountId: fx.adminB.id,
        }),
    ]);
});

it("keeps installation ordering through token rotation and permits only identical version retries", async () => {
    const original = await register().expect(201);
    expect((await register(parent, token, 2).expect(201)).body).toEqual(
        original.body,
    );
    await register().expect(409);
    await register(parent, "ExpoPushToken[other]", 2).expect(409);
    const rotated = await register(foreign, "ExpoPushToken[other]", 3).expect(
        201,
    );
    await register(parent, token, 2).expect(409);
    expect(
        (await register(foreign, "ExpoPushToken[other]", 3).expect(201)).body,
    ).toEqual(rotated.body);
    expect(
        await prisma.pushEndpoint.findMany({ where: { effectiveTo: null } }),
    ).toEqual([
        expect.objectContaining({
            id: rotated.body.id,
            accountId: fx.adminB.id,
        }),
    ]);
    await post(
        "/api/notifications/push-endpoints",
        {
            deviceKey: "different-installation",
            token: "ExpoPushToken[other]",
            installationVersion: 4,
            installationSecret,
        },
        parent,
    ).expect(409);
    await post(
        "/api/notifications/push-endpoints",
        { deviceKey: "phone", token },
        parent,
    ).expect(400);
});

it("rechecks the recipient send deadline after acquiring the claim lock", async () => {
    const { endpointId, recipient } = await queuedPush();
    await prisma.pushEndpoint.update({
        where: { id: endpointId },
        data: { effectiveFrom: new Date(Date.now() - 48 * 3600000) },
    });
    await prisma.notificationRecipient.update({
        where: { id: recipient.id },
        data: { createdAt: new Date(Date.now() - 25 * 3600000) },
    });
    expect(
        await transaction((db) =>
            repository.claim(db, recipient.id, endpointId),
        ),
    ).toBeNull();
    expect(await prisma.pushDelivery.count()).toBe(0);
    await prisma.notificationRecipient.update({
        where: { id: recipient.id },
        data: { createdAt: new Date(Date.now() - 23 * 3600000) },
    });
    expect(
        await transaction((db) =>
            repository.claim(db, recipient.id, endpointId),
        ),
    ).not.toBeNull();
});

it("returns 404 and rolls back a read if the recipient becomes inaccessible", async () => {
    const { recipient } = await queuedPush();
    const original = repository.recipient;
    vi.spyOn(repository, "recipient")
        .mockImplementationOnce(original)
        .mockResolvedValueOnce(null);
    await post(`/api/notifications/${recipient.id}/read`, {}, parent).expect(
        404,
    );
    expect(
        (
            await prisma.notificationRecipient.findUniqueOrThrow({
                where: { id: recipient.id },
            })
        ).readAt,
    ).toBeNull();
});

it("expires receipt lookup failures but propagates database write failures", async () => {
    const { delivery } = await acceptedPush();
    const transport = provider();
    vi.mocked(transport.receipt).mockRejectedValue(
        new Error("provider offline"),
    );
    await dispatchNotifications(transport);
    expect(
        (
            await prisma.pushDelivery.findUniqueOrThrow({
                where: { id: delivery.id },
            })
        ).status,
    ).toBe("ACCEPTED");
    await prisma.pushDelivery.update({
        where: { id: delivery.id },
        data: {
            attemptedAt: new Date(Date.now() - 25 * 3600000),
            respondedAt: new Date(Date.now() - 16 * 60000),
        },
    });
    await dispatchNotifications(transport);
    expect(
        await prisma.pushDelivery.findUniqueOrThrow({
            where: { id: delivery.id },
        }),
    ).toMatchObject({ status: "FAILED", errorCode: "RECEIPT_EXPIRED" });
    await prisma.pushDelivery.update({
        where: { id: delivery.id },
        data: {
            status: "ACCEPTED",
            respondedAt: new Date(Date.now() - 16 * 60000),
        },
    });
    vi.mocked(transport.receipt).mockResolvedValue({ status: "ok" });
    vi.spyOn(repository, "updateReceipt").mockRejectedValueOnce(
        new Error("database unavailable"),
    );
    await expect(dispatchNotifications(transport)).rejects.toThrow(
        "database unavailable",
    );
    expect(
        (
            await prisma.pushDelivery.findUniqueOrThrow({
                where: { id: delivery.id },
            })
        ).status,
    ).toBe("ACCEPTED");
});

it("does not overwrite a terminal receipt or invalidate an endpoint from a stale response", async () => {
    const { endpointId, delivery } = await acceptedPush();
    const transport = provider();
    vi.mocked(transport.receipt).mockImplementation(async () => {
        await prisma.pushDelivery.update({
            where: { id: delivery.id },
            data: { status: "DELIVERED" },
        });
        return { status: "error", details: { error: "DeviceNotRegistered" } };
    });
    await dispatchNotifications(transport);
    expect(
        (
            await prisma.pushDelivery.findUniqueOrThrow({
                where: { id: delivery.id },
            })
        ).status,
    ).toBe("DELIVERED");
    expect(
        (
            await prisma.pushEndpoint.findUniqueOrThrow({
                where: { id: endpointId },
            })
        ).effectiveTo,
    ).toBeNull();
});

it.each(["revoke", "handoff", "expire"])(
    "does not start a claimed send after %s wins the installation lock",
    async (action) => {
        const { endpointId } = await queuedPush();
        const paused = latch("worker before send lock");
        const resume = latch("resume send check");
        const lock = repository.lockInstallation;
        vi.spyOn(repository, "lockInstallation").mockImplementationOnce(
            async (...args) => {
                paused.release();
                await resume.wait();
                return lock(...args);
            },
        );
        const transport = provider();
        const running = dispatchNotifications(transport);
        try {
            await paused.wait(running);
            if (action === "revoke") {
                await request(app)
                    .delete(`/api/notifications/push-endpoints/${endpointId}`)
                    .set("Cookie", parent)
                    .send({ installationVersion: 2 })
                    .expect(200);
            } else if (action === "handoff") {
                await register(foreign, token, 2).expect(201);
            } else {
                await prisma.pushDelivery.updateMany({
                    data: { status: "FAILED", errorCode: "CLAIM_EXPIRED" },
                });
            }
        } finally {
            resume.release();
            await running;
        }
        expect(transport.send).not.toHaveBeenCalled();
        expect(transport.receipt).not.toHaveBeenCalled();
        expect(await prisma.pushDelivery.count()).toBe(1);
    },
);

it.each(["revoke", "handoff"])(
    "orders a checked send before a competing %s can succeed",
    async (action) => {
        const { endpointId } = await queuedPush();
        const checked = latch("send ownership checked");
        const resume = latch("start checked send");
        const competing = latch("competing installation lock");
        const lookup = repository.sendingEndpoint;
        vi.spyOn(repository, "sendingEndpoint").mockImplementationOnce(
            async (...args) => {
                const endpoint = await lookup(...args);
                checked.release();
                await resume.wait();
                return endpoint;
            },
        );
        const lock = repository.lockInstallation;
        let locks = 0;
        vi.spyOn(repository, "lockInstallation").mockImplementation(
            async (...args) => {
                if (++locks === 2) {
                    competing.release();
                }
                return lock(...args);
            },
        );
        const order: string[] = [];
        const transport = provider();
        vi.mocked(transport.send).mockImplementation(async () => {
            order.push("send");
            return { status: "ok", id: "ticket" };
        });
        const running = dispatchNotifications(transport);
        let change: Promise<unknown> | undefined;
        try {
            await checked.wait(running);
            change = (
                action === "revoke"
                    ? request(app)
                          .delete(
                              `/api/notifications/push-endpoints/${endpointId}`,
                          )
                          .set("Cookie", parent)
                          .send({ installationVersion: 2 })
                          .expect(200)
                    : register(foreign, token, 2).expect(201)
            ).then(() => {
                order.push(action);
            });
            await competing.wait(running, change);
        } finally {
            resume.release();
            await Promise.all([running, change]);
        }
        expect(order).toEqual(["send", action]);
    },
);

it.each(["accepted", "unregistered", "unavailable"])(
    "discards a late %s send result after recovery expires the final claim",
    async (result) => {
        const { endpointId, recipient } = await queuedPush();
        await prisma.pushDelivery.create({
            data: {
                schoolId: recipient.schoolId,
                recipientId: recipient.id,
                endpointId,
                attemptNo: 4,
                attemptedAt: new Date(Date.now() - 20 * 60000),
                status: "RETRY",
            },
        });
        const transport = provider();
        vi.mocked(transport.send).mockImplementation(async () => {
            const claim = await prisma.pushDelivery.findFirstOrThrow({
                where: { attemptNo: 5 },
            });
            await prisma.pushDelivery.update({
                where: { id: claim.id },
                data: {
                    attemptedAt: new Date(Date.now() - 61000),
                },
            });
            // A second worker recovers the final claim while the first is paused.
            await dispatchNotifications(provider());
            if (result === "unavailable") {
                throw new Error("provider offline");
            }
            return result === "accepted"
                ? { status: "ok", id: "late-ticket" }
                : {
                      status: "error",
                      details: { error: "DeviceNotRegistered" },
                  };
        });
        await dispatchNotifications(transport);
        expect(
            await prisma.pushDelivery.findFirstOrThrow({
                where: { attemptNo: 5 },
            }),
        ).toMatchObject({
            status: "FAILED",
            errorCode: "CLAIM_EXPIRED",
            providerMessageId: null,
        });
        expect(
            (
                await prisma.pushEndpoint.findUniqueOrThrow({
                    where: { id: endpointId },
                })
            ).effectiveTo,
        ).toBeNull();
        expect(transport.send).toHaveBeenCalledTimes(1);
        expect(transport.receipt).not.toHaveBeenCalled();
        expect(
            await prisma.notificationRecipient.count({
                where: { id: recipient.id },
            }),
        ).toBe(1);
    },
);
