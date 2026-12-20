import { beforeAll, beforeEach, afterEach, expect, it, vi } from "vitest";
import request from "supertest";
import bcrypt from "bcrypt";
import { randomUUID } from "node:crypto";
import type { Express } from "express";
import prisma from "../../src/config/prisma";
import redis from "../../src/config/redis";
import { resetAndSeed, TEST_PASSWORD, type Fixture } from "./fixtures";
import { loadApp, loginAs } from "./helpers/login";
import { buildDriverTrip } from "./helpers/driver-trip";
import {
    dispatchNotifications,
    type PushTransport,
} from "../../src/modules/system/notifications/notification.worker";
import { notificationRepository } from "../../src/modules/system/notifications/notification.repository";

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
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete process.env.NOTIFICATION_TOKEN_KEY;
});

it("sends the Expo wire payload and consumes receipts without exposing child data in pushes", async () => {
    await build();
    await request(app)
        .post("/api/notifications/push-endpoints")
        .set("Cookie", parent)
        .send({
            deviceKey: "phone",
            installationVersion: 1,
            installationSecret: "34".repeat(32),
            token: "ExpoPushToken[test-token]",
        })
        .expect(201);
    await submit().expect(201);
    const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({ data: { status: "ok", id: "expo-ticket" } }),
                { status: 200 },
            ),
        )
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify({ data: { "expo-ticket": { status: "ok" } } }),
                { status: 200 },
            ),
        );
    vi.stubGlobal("fetch", fetchMock);
    await dispatchNotifications();
    expect(fetchMock.mock.calls[0]![0]).toBe(
        "https://exp.host/--/api/v2/push/send",
    );
    const payload = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(payload).toEqual({
        to: "ExpoPushToken[test-token]",
        title: "GuardianWay",
        body: "You have a transport update. Open your notifications.",
        data: { screen: "notifications" },
        sound: "default",
    });
    expect(JSON.stringify(payload)).not.toContain(fx.studentA.id);
    expect(JSON.stringify(payload)).not.toContain("Sick");
    const accepted = await prisma.pushDelivery.findFirstOrThrow();
    await prisma.pushDelivery.update({
        where: { id: accepted.id },
        data: {
            attemptedAt: new Date(Date.now() - 16 * 60000),
            respondedAt: new Date(Date.now() - 16 * 60000),
        },
    });
    await dispatchNotifications();
    expect(fetchMock.mock.calls[1]![0]).toBe(
        "https://exp.host/--/api/v2/push/getReceipts",
    );
    expect(
        (
            await prisma.pushDelivery.findUniqueOrThrow({
                where: { id: accepted.id },
            })
        ).status,
    ).toBe("DELIVERED");
    await prisma.pushDelivery.update({
        where: { id: accepted.id },
        data: {
            status: "ACCEPTED",
            attemptNo: 5,
            attemptedAt: new Date(Date.now() - 16 * 60000),
            respondedAt: new Date(Date.now() - 16 * 60000),
        },
    });
    fetchMock.mockResolvedValueOnce(
        new Response(
            JSON.stringify({
                data: {
                    "expo-ticket": {
                        status: "error",
                        details: { error: "MessageTooBig" },
                    },
                },
            }),
            { status: 200 },
        ),
    );
    await dispatchNotifications();
    expect(
        (
            await prisma.pushDelivery.findUniqueOrThrow({
                where: { id: accepted.id },
            })
        ).status,
    ).toBe("FAILED");
});
const build = () => buildDriverTrip(app, fx, admin, parent);
const submit = () =>
    request(app).post("/api/absence-requests").set("Cookie", parent).send({
        studentId: fx.studentA.id,
        serviceDate: "2026-09-08",
        direction: "PICKUP",
        reason: "Sick",
    });
const inbox = (cookies = parent) =>
    request(app).get("/api/notifications").set("Cookie", cookies).expect(200);
const start = (id: string) =>
    request(app)
        .post(`/api/bus-trips/${id}/start`)
        .set("Cookie", driver)
        .send({ expectedDataVersion: 1, sourceDeviceKey: "phone" });

it("lists only the parent's own requests for currently linked students before paginating", async () => {
    const c = await buildDriverTrip(app, fx, admin, parent, { count: 2 });
    const path = "/api/absence-requests";
    const list = (cookies = parent, page = 1) =>
        request(app).get(`${path}?page=${page}&limit=1`).set("Cookie", cookies);
    const first = (await submit().expect(201)).body;
    const secondBody = {
        studentId: c.demands[1]!.studentId,
        serviceDate: "2026-09-08",
        direction: "PICKUP",
    };
    const second = (
        await request(app)
            .post(path)
            .set("Cookie", parent)
            .send(secondBody)
            .expect(201)
    ).body;
    const submittedAt = new Date("2026-09-08T00:00:00Z");
    await prisma.absenceRequest.updateMany({ data: { submittedAt } });
    const newest = [first.id, second.id].sort().reverse();
    const pageOne = await list().expect(200);
    expect(pageOne.headers["cache-control"]).toBe("no-store");
    expect(pageOne.body.metadata).toMatchObject({ totalCount: 2, nextPage: 2 });
    expect(pageOne.body.data[0]).toMatchObject({
        id: newest[0],
        status: "APPLIED",
        submittedAt: submittedAt.toISOString(),
        relatedTrip: {
            id: c.trip.id,
            status: "PLANNED",
            plannedStartAt: expect.any(String),
        },
    });
    expect(pageOne.body.data[0]).not.toHaveProperty("reason");
    expect((await list(parent, 2).expect(200)).body.data[0].id).toBe(newest[1]);
    await list(admin).expect(403);
    await request(app).get(path).expect(401);
    await list(parent, 0).expect(400);

    const passwordHash = await bcrypt.hash(TEST_PASSWORD, 10);
    const otherParent = await prisma.userAccount.create({
        data: {
            schoolId: fx.schoolA.id,
            role: "PARENT",
            status: "ACTIVE",
            email: "second-guardian@gw.test",
            displayName: "Second guardian",
            passwordHash,
            activatedAt: new Date(),
        },
    });
    await request(app)
        .post(`/api/students/${fx.studentA.id}/guardians`)
        .set("Cookie", admin)
        .send({
            guardianAccountId: otherParent.id,
            relationshipLabel: "Guardian",
            canRequest: true,
            canTrack: true,
        })
        .expect(201);
    const otherSession = await loginAs(app, otherParent.email);
    expect(
        (await list(otherSession).expect(200)).body.metadata.totalCount,
    ).toBe(0);
    const foreignParent = await prisma.userAccount.create({
        data: {
            schoolId: fx.schoolB.id,
            role: "PARENT",
            status: "ACTIVE",
            email: "foreign-guardian@gw.test",
            displayName: "Other school guardian",
            passwordHash,
            activatedAt: new Date(),
        },
    });
    await request(app)
        .post(`/api/students/${fx.studentB.id}/guardians`)
        .set("Cookie", foreign)
        .send({
            guardianAccountId: foreignParent.id,
            relationshipLabel: "Guardian",
            canRequest: true,
            canTrack: true,
        })
        .expect(201);
    const foreignSession = await loginAs(app, foreignParent.email);
    expect((await list(foreignSession).expect(200)).body.data).toEqual([]);
    await request(app)
        .get(`${path}/${first.id}`)
        .set("Cookie", foreignSession)
        .expect(404);

    await prisma.guardianLink.updateMany({
        where: {
            guardianAccountId: fx.parentA.id,
            studentId: secondBody.studentId,
        },
        data: { effectiveTo: new Date() },
    });
    await prisma.guardianLink.updateMany({
        where: { guardianAccountId: fx.parentA.id, studentId: fx.studentA.id },
        data: { canRequest: false },
    });
    await submit().expect(403);
    vi.stubEnv("ABSENCE_SUBMISSIONS_ENABLED", "false");
    try {
        const filtered = await list().expect(200);
        expect(filtered.body.metadata).toMatchObject({
            totalCount: 1,
            nextPage: null,
        });
        expect(filtered.body.data.map((row: { id: string }) => row.id)).toEqual(
            [first.id],
        );
    } finally {
        vi.unstubAllEnvs();
    }
});

it("routes a late request for a boarded child to the coordinator without changing operational history", async () => {
    const c = await build();
    const opened = await start(c.trip.id).expect(200);
    const passenger = (
        await prisma.tripPassenger.findMany({
            where: { tripId: c.trip.id, effectiveTo: null },
        })
    )[0]!;
    await request(app)
        .post(`/api/bus-trips/${c.trip.id}/attendance/manual`)
        .set("Cookie", driver)
        .send({
            operationKey: randomUUID(),
            tripPassengerId: passenger.id,
            expectedAssignmentId: opened.body.assignment.id,
            eventKind: "BOARD",
            occurredAt: new Date().toISOString(),
            reason: "Verified boarding",
        })
        .expect(200);
    const before = await prisma.tripPassenger.findMany({
        where: { tripId: c.trip.id },
    });
    const attendance = await prisma.attendanceEvent.findMany({
        where: { tripId: c.trip.id },
    });
    const trip = await prisma.trip.findUnique({ where: { id: c.trip.id } });
    const pending = await submit().expect(201);
    expect(pending.body).toMatchObject({
        status: "PENDING_COORDINATOR",
        appliedAt: null,
    });
    expect((await submit().expect(201)).body.id).toBe(pending.body.id);
    const saved = await request(app)
        .get("/api/absence-requests")
        .set("Cookie", parent)
        .expect(200);
    expect(saved.body.data).toEqual([
        expect.objectContaining({
            id: pending.body.id,
            status: "PENDING_COORDINATOR",
            appliedAt: null,
            submittedAt: expect.any(String),
            relatedTrip: expect.objectContaining({ status: "OPEN" }),
        }),
    ]);
    expect(
        await prisma.tripPassenger.findMany({ where: { tripId: c.trip.id } }),
    ).toEqual(before);
    expect(
        await prisma.attendanceEvent.findMany({ where: { tripId: c.trip.id } }),
    ).toEqual(attendance);
    expect(await prisma.trip.findUnique({ where: { id: c.trip.id } })).toEqual(
        trip,
    );
    const queue = await request(app)
        .get("/api/absence-requests/pending")
        .set("Cookie", admin)
        .expect(200);
    expect(queue.body.data).toEqual([
        expect.objectContaining({
            id: pending.body.id,
            reason: "Sick",
            studentId: fx.studentA.id,
        }),
    ]);
    await request(app)
        .get("/api/absence-requests/pending")
        .set("Cookie", parent)
        .expect(403);
    expect(
        (
            await request(app)
                .get("/api/absence-requests/pending")
                .set("Cookie", foreign)
                .expect(200)
        ).body.data,
    ).toEqual([]);
    await request(app)
        .get(`/api/absence-requests/${pending.body.id}`)
        .set("Cookie", foreign)
        .expect(404);
    expect(
        (
            await request(app)
                .get(`/api/absence-requests/${pending.body.id}`)
                .set("Cookie", parent)
                .expect(200)
        ).body.status,
    ).toBe("PENDING_COORDINATOR");
    for (const cookies of [parent, driver, admin]) {
        expect((await inbox(cookies)).body.data[0].eventKind).toBe(
            "ABSENCE_PENDING_COORDINATOR",
        );
    }
    expect(await prisma.notification.count()).toBe(1);
});

it("delivers one inbox item per authorized recipient and reading never processes the request", async () => {
    await build();
    const result = await submit().expect(201);
    await submit().expect(201);
    for (const cookies of [parent, driver, admin]) {
        expect((await inbox(cookies)).body.data[0]).toMatchObject({
            eventKind: "ABSENCE_APPLIED",
            requestId: result.body.id,
            readAt: null,
        });
    }
    expect((await inbox(foreign)).body.data).toEqual([]);
    const item = (await inbox()).body.data[0];
    await request(app)
        .post(`/api/notifications/${item.id}/read`)
        .set("Cookie", driver)
        .expect(404);
    const first = await request(app)
        .post(`/api/notifications/${item.id}/read`)
        .set("Cookie", parent)
        .send({})
        .expect(200);
    expect(first.body.readAt).not.toBeNull();
    expect(typeof first.body.readAt).toBe("string");
    expect(
        (await inbox()).body.data.find(
            (row: { id: string }) => row.id === item.id,
        ).readAt,
    ).toBe(first.body.readAt);
    expect(
        (
            await request(app)
                .post(`/api/notifications/${item.id}/read`)
                .set("Cookie", parent)
                .send({})
                .expect(200)
        ).body.readAt,
    ).toBe(first.body.readAt);
    expect(
        (
            await prisma.absenceRequest.findUniqueOrThrow({
                where: { id: result.body.id },
            })
        ).processedAt,
    ).toBeNull();
    await prisma.guardianLink.updateMany({
        where: { guardianAccountId: fx.parentA.id },
        data: { effectiveTo: new Date() },
    });
    expect((await inbox()).body.data).toEqual([]);
    await submit().expect(403);
    await request(app)
        .get(`/api/absence-requests/${result.body.id}`)
        .set("Cookie", parent)
        .expect(403);
});

it("encrypts device tokens, retries push failures and confirms provider receipts separately from read state", async () => {
    await build();
    const endpoint = await request(app)
        .post("/api/notifications/push-endpoints")
        .set("Cookie", parent)
        .send({
            deviceKey: "phone",
            installationVersion: 1,
            installationSecret: "34".repeat(32),
            token: "ExpoPushToken[test-token]",
        })
        .expect(201);
    expect(endpoint.body).toEqual({ id: expect.any(String) });
    expect(
        (
            await prisma.pushEndpoint.findUniqueOrThrow({
                where: { id: endpoint.body.id },
            })
        ).tokenProtected,
    ).not.toContain("test-token");
    await submit().expect(201);
    const send = vi
        .fn()
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValue({ status: "ok", id: "ticket-1" });
    const provider: PushTransport = {
        send,
        receipt: vi.fn().mockResolvedValue({ status: "ok" }),
    };
    await dispatchNotifications(provider);
    expect(send).toHaveBeenCalledWith("ExpoPushToken[test-token]");
    expect((await prisma.pushDelivery.findFirstOrThrow()).status).toBe("RETRY");
    await prisma.pushDelivery.updateMany({
        data: { attemptedAt: new Date(Date.now() - 120000) },
    });
    await dispatchNotifications(provider);
    const accepted = await prisma.pushDelivery.findFirstOrThrow({
        where: { status: "ACCEPTED" },
    });
    expect(accepted.attemptNo).toBe(2);
    await prisma.pushDelivery.update({
        where: { id: accepted.id },
        data: {
            attemptedAt: new Date(Date.now() - 16 * 60000),
            respondedAt: new Date(Date.now() - 16 * 60000),
        },
    });
    await dispatchNotifications(provider);
    expect(
        (
            await prisma.pushDelivery.findUniqueOrThrow({
                where: { id: accepted.id },
            })
        ).status,
    ).toBe("DELIVERED");
    expect((await inbox()).body.data[0].readAt).toBeNull();
    await request(app)
        .delete(`/api/notifications/push-endpoints/${endpoint.body.id}`)
        .set("Cookie", foreign)
        .send({ installationVersion: 2 })
        .expect(404);
    await request(app)
        .delete(`/api/notifications/push-endpoints/${endpoint.body.id}`)
        .set("Cookie", parent)
        .send({ installationVersion: 2 })
        .expect(200);
});

it("revokes an unregistered device and does not send to guardians who lost access", async () => {
    await build();
    const endpoint = await request(app)
        .post("/api/notifications/push-endpoints")
        .set("Cookie", parent)
        .send({
            deviceKey: "phone",
            installationVersion: 1,
            installationSecret: "34".repeat(32),
            token: "ExpoPushToken[test-token]",
        })
        .expect(201);
    await submit().expect(201);
    const provider: PushTransport = {
        send: vi.fn().mockResolvedValue({
            status: "error",
            details: { error: "DeviceNotRegistered" },
        }),
        receipt: vi.fn(),
    };
    await prisma.guardianLink.updateMany({
        where: { guardianAccountId: fx.parentA.id },
        data: { canTrack: false, canRequest: false },
    });
    await dispatchNotifications(provider);
    expect(provider.send).not.toHaveBeenCalled();
    await prisma.guardianLink.updateMany({
        where: { guardianAccountId: fx.parentA.id },
        data: { canTrack: true },
    });
    await dispatchNotifications(provider);
    expect(
        (
            await prisma.pushEndpoint.findUniqueOrThrow({
                where: { id: endpoint.body.id },
            })
        ).effectiveTo,
    ).not.toBeNull();
    expect((await prisma.pushDelivery.findFirstOrThrow()).status).toBe(
        "FAILED",
    );
});

it("rolls back the absence and manifest if saving the notification fails", async () => {
    const c = await build();
    const before = await prisma.tripPassenger.findMany({
        where: { tripId: c.trip.id },
        orderBy: { id: "asc" },
    });
    vi.spyOn(notificationRepository, "publish").mockRejectedValueOnce(
        new Error("database failure"),
    );
    await submit().expect(500);
    expect(await prisma.absenceRequest.count()).toBe(0);
    expect(await prisma.notification.count()).toBe(0);
    expect(
        (await prisma.trip.findUniqueOrThrow({ where: { id: c.trip.id } }))
            .dataVersion,
    ).toBe(1);
    const after = await prisma.tripPassenger.findMany({
        where: { tripId: c.trip.id },
        orderBy: { id: "asc" },
    });
    expect(after).toEqual(before);
    expect(after).toHaveLength(1);
    expect(after[0]!.effectiveTo).toBeNull();
});

it("serializes concurrent late submissions into one pending request and notification", async () => {
    const c = await build();
    await start(c.trip.id).expect(200);
    const results = await Promise.all([submit(), submit()]);
    expect(results.map((r) => r.status)).toEqual([201, 201]);
    expect(results[0]!.body.id).toBe(results[1]!.body.id);
    expect(await prisma.absenceRequest.count()).toBe(1);
    expect(await prisma.notification.count()).toBe(1);
});

it("serializes absence submission against start using actual trip state", async () => {
    const c = await build();
    const [absence, opened] = await Promise.all([submit(), start(c.trip.id)]);
    expect(absence.status).toBe(201);
    const passenger = await prisma.tripPassenger.findFirstOrThrow({
        where: { tripId: c.trip.id, effectiveTo: null },
    });
    if (opened.status === 200) {
        expect(absence.body.status).toBe("PENDING_COORDINATOR");
        expect(passenger.disposition).toBe("EXPECTED");
    } else {
        expect(opened.status).toBe(409);
        expect(absence.body.status).toBe("APPLIED");
        expect(passenger.disposition).toBe("ABSENT_APPROVED");
    }
    expect(await prisma.notification.count()).toBe(1);
});
