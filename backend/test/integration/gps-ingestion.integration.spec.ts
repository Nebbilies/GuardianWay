import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import request from "supertest";
import { randomUUID } from "node:crypto";
import type { Express } from "express";
import prisma from "../../src/config/prisma";
import redis from "../../src/config/redis";
import { resetAndSeed, TEST_PASSWORD, type Fixture } from "./fixtures";
import bcrypt from "bcrypt";
import { loadApp, loginAs } from "./helpers/login";
import { buildDriverTrip, replacementDriver } from "./helpers/driver-trip";
import { latch } from "./helpers/trip-race";
import { gpsPositionReceiptSchema } from "../../src/modules/operations/trips";
import { gpsRepository } from "../../src/modules/operations/trips/gps.repository";

let app: Express,
    fx: Fixture,
    admin: string[],
    parent: string[],
    driver: string[],
    superAdmin: string[];

beforeAll(async () => {
    app = await loadApp();
});

beforeEach(async () => {
    fx = await resetAndSeed();
    await redis.flushDb();
    [admin, parent, driver, superAdmin] = await Promise.all([
        loginAs(app, fx.adminA.email),
        loginAs(app, fx.parentA.email),
        loginAs(app, fx.driverA.email),
        loginAs(app, fx.superAdmin.email),
    ]);
});

afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.GPS_MAX_FUTURE_SKEW_MS;
    delete process.env.GPS_MAX_ACCURACY_METRES;
    delete process.env.GPS_MAX_DELAY_SECONDS;
});

const post = (url: string, body: object, cookies: string[]) =>
    request(app).post(url).set("Cookie", cookies).send(body);

async function startOpenTrip(deviceKey = "driver-phone-gps-1") {
    const built = await buildDriverTrip(app, fx, admin, parent, { count: 0 });
    const started = await post(
        `/api/bus-trips/${built.trip.id}/start`,
        {
            expectedDataVersion: built.trip.dataVersion,
            sourceDeviceKey: deviceKey,
        },
        driver,
    ).expect(200);
    return {
        schedule: built.schedule,
        trip: started.body.trip as {
            id: string;
            dataVersion: number;
            startedAt: string;
        },
        assignment: started.body.assignment as {
            id: string;
            vehicleId: string;
            effectiveFrom: string;
        },
        session: started.body.trackingSession as {
            id: string;
            sourceDeviceKey: string;
            effectiveFrom: string;
        },
        deviceKey,
    };
}

it("ingests GPS samples into TimescaleDB with PostGIS geography without bumping dataVersion or AuditLog", async () => {
    const { trip, assignment, session, deviceKey } = await startOpenTrip();
    const auditBefore = await prisma.auditLog.count();
    const measurementId = randomUUID();
    const measuredAt = new Date(
        Math.max(Date.now() - 500, Date.parse(session.effectiveFrom)),
    ).toISOString();

    const created = await post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        {
            measurementId,
            trackingSessionId: session.id,
            sourceDeviceKey: deviceKey,
            measuredAt,
            latitude: 10.776889,
            longitude: 106.700806,
            accuracyMetres: 8.5,
        },
        driver,
    ).expect(201);

    expect(created.headers["cache-control"]).toBe("no-store");
    const parsed = gpsPositionReceiptSchema.parse(created.body);
    expect(parsed.replayed).toBe(false);
    expect(parsed.position).toMatchObject({
        id: measurementId,
        tripId: trip.id,
        assignmentId: assignment.id,
        vehicleId: assignment.vehicleId,
        trackingSessionId: session.id,
        measuredAt,
        latitude: 10.776889,
        longitude: 106.700806,
        accuracyMetres: 8.5,
        qualityStatus: "ACCEPTED",
        qualityReason: null,
    });

    const saved = await prisma.gpsPosition.findUniqueOrThrow({
        where: {
            measuredAt_id: {
                measuredAt: new Date(measuredAt),
                id: measurementId,
            },
        },
    });
    expect(saved.sourceMessageKey).toBe(measurementId);

    const geo = await prisma.$queryRaw<{ lon: number; lat: number }[]>`
        SELECT ST_X(location::geometry) AS lon, ST_Y(location::geometry) AS lat
        FROM gps_position
        WHERE id = ${measurementId}::uuid AND measured_at = ${new Date(measuredAt)}
    `;
    expect(geo[0]).toEqual({ lon: 106.700806, lat: 10.776889 });

    const tripAfter = await prisma.trip.findUniqueOrThrow({
        where: { id: trip.id },
        select: { dataVersion: true },
    });
    expect(tripAfter.dataVersion).toBe(trip.dataVersion);
    expect(await prisma.auditLog.count()).toBe(auditBefore);
});

it("replays identical retries idempotently and rejects conflicting payloads on the same key including different measuredAt", async () => {
    const { trip, session, deviceKey } = await startOpenTrip();
    const measurementId = randomUUID();
    const baseMs = Math.max(
        Date.now() - 2_000,
        Date.parse(session.effectiveFrom),
    );
    const measuredAt = new Date(baseMs).toISOString();
    const payload = {
        measurementId,
        trackingSessionId: session.id,
        sourceDeviceKey: deviceKey,
        measuredAt,
        latitude: 10.78,
        longitude: 106.69,
        accuracyMetres: 10,
    };

    const first = await post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        payload,
        driver,
    ).expect(201);
    const replay = await post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        payload,
        driver,
    ).expect(200);
    expect(replay.body.replayed).toBe(true);
    expect(replay.body.position).toEqual(first.body.position);

    // Different coordinate with same measurementId & measuredAt -> 409 GPS_MEASUREMENT_CONFLICT
    const diffCoord = await post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        { ...payload, latitude: 10.79 },
        driver,
    ).expect(409);
    expect(diffCoord.body.code).toBe("GPS_MEASUREMENT_CONFLICT");

    // Different accuracy with same measurementId -> 409 GPS_MEASUREMENT_CONFLICT
    const diffAcc = await post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        { ...payload, accuracyMetres: 25 },
        driver,
    ).expect(409);
    expect(diffAcc.body.code).toBe("GPS_MEASUREMENT_CONFLICT");

    // Different measuredAt with same measurementId (TimescaleDB composite PK trap) -> 409 GPS_MEASUREMENT_CONFLICT
    await new Promise((resolve) => setTimeout(resolve, 15));
    const diffTime = await post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        { ...payload, measuredAt: new Date(Date.now()).toISOString() },
        driver,
    ).expect(409);
    expect(diffTime.body.code).toBe("GPS_MEASUREMENT_CONFLICT");

    const rows = await prisma.gpsPosition.findMany({
        where: { schoolId: fx.schoolA.id, trackingSessionId: session.id },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.latitude).toBe(10.78);
    expect(rows[0]!.measuredAt.toISOString()).toBe(measuredAt);
});

it("blocks non-OPEN trips, closed/mismatched tracking sources, and expired assignments while allowing receipt recovery after completion", async () => {
    // 1) PLANNED trip -> 409 TRIP_NOT_OPEN
    const built = await buildDriverTrip(app, fx, admin, parent, { count: 0 });
    const plannedRes = await post(
        `/api/bus-trips/${built.trip.id}/gps-positions`,
        {
            measurementId: randomUUID(),
            trackingSessionId: randomUUID(),
            sourceDeviceKey: "drv-planned",
            measuredAt: new Date().toISOString(),
            latitude: 10.78,
            longitude: 106.69,
        },
        driver,
    ).expect(409);
    expect(plannedRes.body.code).toBe("TRIP_NOT_OPEN");

    // 2) Start trip, save one valid reading, test mismatched device/session
    const started = await post(
        `/api/bus-trips/${built.trip.id}/start`,
        {
            expectedDataVersion: built.trip.dataVersion,
            sourceDeviceKey: "drv-active-1",
        },
        driver,
    ).expect(200);
    const trip = started.body.trip;
    const assignment = started.body.assignment;
    const session = started.body.trackingSession;

    const wrongDevice = await post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        {
            measurementId: randomUUID(),
            trackingSessionId: session.id,
            sourceDeviceKey: "other-phone",
            measuredAt: new Date(
                Math.max(Date.now(), Date.parse(session.effectiveFrom)),
            ).toISOString(),
            latitude: 10.78,
            longitude: 106.69,
        },
        driver,
    ).expect(409);
    expect(wrongDevice.body.code).toBe("GPS_TRACKING_SOURCE_INVALID");

    const wrongSession = await post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        {
            measurementId: randomUUID(),
            trackingSessionId: randomUUID(),
            sourceDeviceKey: "drv-active-1",
            measuredAt: new Date(
                Math.max(Date.now(), Date.parse(session.effectiveFrom)),
            ).toISOString(),
            latitude: 10.78,
            longitude: 106.69,
        },
        driver,
    ).expect(409);
    expect(wrongSession.body.code).toBe("GPS_TRACKING_SOURCE_INVALID");

    const savedPayload = {
        measurementId: randomUUID(),
        trackingSessionId: session.id,
        sourceDeviceKey: "drv-active-1",
        measuredAt: new Date(
            Math.max(Date.now(), Date.parse(session.effectiveFrom)),
        ).toISOString(),
        latitude: 10.78,
        longitude: 106.69,
        accuracyMetres: null,
    };
    const saved = await post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        savedPayload,
        driver,
    ).expect(201);

    // 3) Complete trip via real BL-027 endpoint
    await post(
        `/api/bus-trips/${trip.id}/complete`,
        {
            expectedDataVersion: trip.dataVersion,
            expectedAssignmentId: assignment.id,
            vehicleCheckConfirmed: true,
        },
        driver,
    ).expect(200);

    // New reading after completion -> 409 TRIP_NOT_OPEN
    const afterComplete = await post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        {
            ...savedPayload,
            measurementId: randomUUID(),
            measuredAt: new Date().toISOString(),
        },
        driver,
    ).expect(409);
    expect(afterComplete.body.code).toBe("TRIP_NOT_OPEN");

    // Exact retry of already-saved reading recovers receipt cleanly (200 replayed: true)
    const recovered = await post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        savedPayload,
        driver,
    ).expect(200);
    expect(recovered.body.replayed).toBe(true);
    expect(recovered.body.position).toEqual(saved.body.position);

    // 4) Explicitly closed trackingSession while trip is OPEN -> 409 GPS_TRACKING_SOURCE_INVALID
    const trip2 = (
        await post(
            "/api/bus-trips",
            { scheduleId: built.schedule.id, serviceDate: "2026-09-09" },
            admin,
        ).expect(201)
    ).body;
    const started2 = await post(
        `/api/bus-trips/${trip2.id}/start`,
        {
            expectedDataVersion: trip2.dataVersion,
            sourceDeviceKey: "drv-expired-session",
        },
        driver,
    ).expect(200);
    const endedAt = new Date(
        Date.parse(started2.body.trackingSession.effectiveFrom) + 1000,
    );
    await prisma.trackingSession.update({
        where: { id: started2.body.trackingSession.id },
        data: { effectiveTo: endedAt, endedAt },
    });
    const expiredSessionRes = await post(
        `/api/bus-trips/${trip2.id}/gps-positions`,
        {
            measurementId: randomUUID(),
            trackingSessionId: started2.body.trackingSession.id,
            sourceDeviceKey: "drv-expired-session",
            measuredAt: new Date(endedAt.getTime() + 500).toISOString(),
            latitude: 10.78,
            longitude: 106.69,
        },
        driver,
    ).expect(409);
    expect(expiredSessionRes.body.code).toBe("GPS_TRACKING_SOURCE_INVALID");
});

it("accepts GPS only within the current bounded assignment", async () => {
    const { trip, assignment, session, deviceKey } = await startOpenTrip();
    const now = Date.now();
    const end = now + 1_000;
    await prisma.tripAssignment.update({
        where: { id: assignment.id },
        data: { effectiveTo: new Date(end) },
    });
    process.env.GPS_MAX_FUTURE_SKEW_MS = "5000";
    const url = `/api/bus-trips/${trip.id}/gps-positions`;
    const sample = {
        measurementId: randomUUID(),
        trackingSessionId: session.id,
        sourceDeviceKey: deviceKey,
        measuredAt: new Date(end - 1).toISOString(),
        latitude: 10.78,
        longitude: 106.69,
        accuracyMetres: 10,
    };
    try {
        vi.setSystemTime(end - 1);
        const created = await post(url, sample, driver).expect(201);
        expect(created.body.position.assignmentId).toBe(assignment.id);
        const retry = await post(url, sample, driver).expect(200);
        expect(retry.body).toEqual({ ...created.body, replayed: true });

        for (const measuredAt of [end, end + 1]) {
            const rejected = await post(
                url,
                {
                    ...sample,
                    measurementId: randomUUID(),
                    measuredAt: new Date(measuredAt).toISOString(),
                },
                driver,
            ).expect(409);
            expect(rejected.body.code).toBe("GPS_TIME_INVALID");
        }

        vi.setSystemTime(end);
        await post(
            url,
            { ...sample, measurementId: randomUUID() },
            driver,
        ).expect(403);
        expect(
            await prisma.gpsPosition.count({
                where: { trackingSessionId: session.id },
            }),
        ).toBe(1);
    } finally {
        vi.useRealTimers();
    }
});

it("enforces time bounds, preserves out-of-order delayed samples, and classifies qualityStatus", async () => {
    process.env.GPS_MAX_FUTURE_SKEW_MS = "5000";
    process.env.GPS_MAX_ACCURACY_METRES = "50";
    process.env.GPS_MAX_DELAY_SECONDS = "1";

    const { trip, session, deviceKey } = await startOpenTrip();
    const startMs = Date.parse(session.effectiveFrom);

    // Before session.effectiveFrom -> 409 GPS_TIME_INVALID
    const tooEarly = await post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        {
            measurementId: randomUUID(),
            trackingSessionId: session.id,
            sourceDeviceKey: deviceKey,
            measuredAt: new Date(startMs - 1000).toISOString(),
            latitude: 10.78,
            longitude: 106.69,
        },
        driver,
    ).expect(409);
    expect(tooEarly.body.code).toBe("GPS_TIME_INVALID");

    // Far in the future -> 409 GPS_TIME_INVALID
    const tooFuture = await post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        {
            measurementId: randomUUID(),
            trackingSessionId: session.id,
            sourceDeviceKey: deviceKey,
            measuredAt: new Date(Date.now() + 60_000).toISOString(),
            latitude: 10.78,
            longitude: 106.69,
        },
        driver,
    ).expect(409);
    expect(tooFuture.body.code).toBe("GPS_TIME_INVALID");

    // Low-accuracy sample -> persists with LOW_ACCURACY
    const lowAcc = await post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        {
            measurementId: randomUUID(),
            trackingSessionId: session.id,
            sourceDeviceKey: deviceKey,
            measuredAt: new Date(Math.max(Date.now(), startMs)).toISOString(),
            latitude: 10.78,
            longitude: 106.69,
            accuracyMetres: 75,
        },
        driver,
    ).expect(201);
    expect(lowAcc.body.position.qualityStatus).toBe("LOW_ACCURACY");
    expect(lowAcc.body.position.qualityReason).toBe("ACCURACY_EXCEEDED");

    // Wait > 1.1s so a sample timestamped at startMs is delayed while a newer sample is ACCEPTED
    await new Promise((resolve) => setTimeout(resolve, 1150));

    const newerId = randomUUID();
    const newerTime = new Date(Date.now()).toISOString();
    const newer = await post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        {
            measurementId: newerId,
            trackingSessionId: session.id,
            sourceDeviceKey: deviceKey,
            measuredAt: newerTime,
            latitude: 10.79,
            longitude: 106.7,
            accuracyMetres: 10,
        },
        driver,
    ).expect(201);
    expect(newer.body.position.qualityStatus).toBe("ACCEPTED");

    // Out-of-order delayed sample (measuredAt === session.effectiveFrom) persists as DELAYED
    const olderId = randomUUID();
    const delayed = await post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        {
            measurementId: olderId,
            trackingSessionId: session.id,
            sourceDeviceKey: deviceKey,
            measuredAt: session.effectiveFrom,
            latitude: 10.77,
            longitude: 106.68,
            accuracyMetres: 10,
        },
        driver,
    ).expect(201);
    expect(delayed.body.position.qualityStatus).toBe("DELAYED");
    expect(delayed.body.position.qualityReason).toBe("DELAY_EXCEEDED");

    // Latest reading ordered by (measured_at DESC, id DESC) remains the newer fix
    const latest = await prisma.gpsPosition.findFirstOrThrow({
        where: { schoolId: fx.schoolA.id, trackingSessionId: session.id },
        orderBy: [{ measuredAt: "desc" }, { id: "desc" }],
    });
    expect(latest.id).toBe(newerId);
});

it("enforces RBAC, driver ownership, tenant isolation, and strict input validation", async () => {
    const { trip, session, deviceKey } = await startOpenTrip();
    const otherDriver = await replacementDriver(app, fx.schoolA.id);
    const foreignUser = await prisma.userAccount.create({
        data: {
            schoolId: fx.schoolB.id,
            email: "foreign-driver-b@gw.test",
            displayName: "Foreign driver B",
            role: "DRIVER",
            status: "ACTIVE",
            activatedAt: new Date(),
            passwordHash: await bcrypt.hash(TEST_PASSWORD, 4),
        },
    });
    await prisma.driverProfile.create({
        data: {
            schoolId: fx.schoolB.id,
            accountId: foreignUser.id,
            code: "DRV-FOREIGN-B",
            fullName: "Foreign driver B",
            phone: "0900000099",
            status: "AVAILABLE",
        },
    });
    const foreignDriver = { cookies: await loginAs(app, foreignUser.email) };
    const validPayload = {
        measurementId: randomUUID(),
        trackingSessionId: session.id,
        sourceDeviceKey: deviceKey,
        measuredAt: new Date(
            Math.max(Date.now(), Date.parse(session.effectiveFrom)),
        ).toISOString(),
        latitude: 10.78,
        longitude: 106.69,
    };

    // Unauthenticated -> 401
    await request(app)
        .post(`/api/bus-trips/${trip.id}/gps-positions`)
        .send(validPayload)
        .expect(401);

    // Wrong roles -> 403
    for (const cookies of [admin, parent, superAdmin]) {
        await post(
            `/api/bus-trips/${trip.id}/gps-positions`,
            validPayload,
            cookies,
        ).expect(403);
    }

    // Same-school unassigned driver -> 403
    await post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        validPayload,
        otherDriver.cookies,
    ).expect(403);

    // Foreign-school driver -> 404 (no cross-tenant existence leak)
    await post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        validPayload,
        foreignDriver.cookies,
    ).expect(404);

    // Invalid coordinates & unknown fields -> 400
    await post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        { ...validPayload, latitude: 95 },
        driver,
    ).expect(400);
    await post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        { ...validPayload, receivedAt: validPayload.measuredAt },
        driver,
    ).expect(400);

    // Deactivated driver account -> 403
    await prisma.userAccount.update({
        where: { id: fx.driverA.id },
        data: { status: "INACTIVE" },
    });
    await post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        validPayload,
        driver,
    ).expect(403);
});

it("serializes concurrent duplicate/conflicting GPS pings and races cleanly against POST /complete without deadlocks", async () => {
    const { trip, assignment, session, deviceKey } = await startOpenTrip();
    const sessionStartMs = Date.parse(session.effectiveFrom);
    await new Promise((resolve) => setTimeout(resolve, 25));

    // 1) Concurrent identical pings -> one 201 and one 200 (replayed: true), 1 row stored
    const dupId = randomUUID();
    const dupPayload = {
        measurementId: dupId,
        trackingSessionId: session.id,
        sourceDeviceKey: deviceKey,
        measuredAt: new Date(sessionStartMs).toISOString(),
        latitude: 10.781,
        longitude: 106.691,
        accuracyMetres: 12,
    };
    const [r1, r2] = await Promise.all([
        post(`/api/bus-trips/${trip.id}/gps-positions`, dupPayload, driver),
        post(`/api/bus-trips/${trip.id}/gps-positions`, dupPayload, driver),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 201]);
    expect([r1.body.replayed, r2.body.replayed].sort()).toEqual([false, true]);

    // 2) Concurrent conflicting pings (same measurementId, different measuredAt) -> one 201, one 409
    const conflictId = randomUUID();
    const [c1, c2] = await Promise.all([
        post(
            `/api/bus-trips/${trip.id}/gps-positions`,
            {
                ...dupPayload,
                measurementId: conflictId,
                measuredAt: new Date(sessionStartMs + 5).toISOString(),
            },
            driver,
        ),
        post(
            `/api/bus-trips/${trip.id}/gps-positions`,
            {
                ...dupPayload,
                measurementId: conflictId,
                measuredAt: new Date(sessionStartMs + 10).toISOString(),
            },
            driver,
        ),
    ]);
    expect([c1.status, c2.status].sort()).toEqual([201, 409]);
    const conflictRes = c1.status === 409 ? c1 : c2;
    expect(conflictRes.body.code).toBe("GPS_MEASUREMENT_CONFLICT");

    // 3) Race POST /gps-positions against POST /complete using deterministic latch
    const locked = latch("gps locked trip FOR SHARE");
    const resume = latch("resume gps after complete starts");
    const originalLockSession = gpsRepository.lockSession;
    vi.spyOn(gpsRepository, "lockSession").mockImplementationOnce(
        async (...args) => {
            locked.release();
            await resume.wait();
            return originalLockSession(...args);
        },
    );

    const racePingId = randomUUID();
    const pingPromise = post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        {
            ...dupPayload,
            measurementId: racePingId,
            measuredAt: new Date(
                Math.max(Date.now(), sessionStartMs + 15),
            ).toISOString(),
        },
        driver,
    );
    await locked.wait(pingPromise);
    const completePromise = post(
        `/api/bus-trips/${trip.id}/complete`,
        {
            expectedDataVersion: trip.dataVersion,
            expectedAssignmentId: assignment.id,
            vehicleCheckConfirmed: true,
        },
        driver,
    );
    resume.release();
    const [pingRes, completeRes] = await Promise.all([
        pingPromise,
        completePromise,
    ]);
    expect(completeRes.status).toBe(200);
    expect([201, 409]).toContain(pingRes.status);

    const closedSession = await prisma.trackingSession.findUniqueOrThrow({
        where: { id: session.id },
    });
    expect(closedSession.endedAt).not.toBeNull();
    if (pingRes.status === 201) {
        expect(
            Date.parse(pingRes.body.position.receivedAt),
        ).toBeLessThanOrEqual(closedSession.endedAt!.getTime());
    }
});

it("rejects cross-trip reuse of the same (measuredAt, measurementId) key without leaking other trip data", async () => {
    const firstTrip = await startOpenTrip("drv-cross-1");
    const secondTrip = (
        await post(
            "/api/bus-trips",
            { scheduleId: firstTrip.schedule.id, serviceDate: "2026-09-09" },
            admin,
        ).expect(201)
    ).body;
    const secondStart = await post(
        `/api/bus-trips/${secondTrip.id}/start`,
        {
            expectedDataVersion: secondTrip.dataVersion,
            sourceDeviceKey: "drv-cross-2",
        },
        driver,
    ).expect(200);

    const latestStartMs = Math.max(
        Date.parse(firstTrip.session.effectiveFrom),
        Date.parse(secondStart.body.trackingSession.effectiveFrom),
    );
    await new Promise((resolve) => setTimeout(resolve, 25));

    const sharedId = randomUUID();
    const sharedMeasuredAt = new Date(latestStartMs).toISOString();

    await post(
        `/api/bus-trips/${firstTrip.trip.id}/gps-positions`,
        {
            measurementId: sharedId,
            trackingSessionId: firstTrip.session.id,
            sourceDeviceKey: "drv-cross-1",
            measuredAt: sharedMeasuredAt,
            latitude: 10.78,
            longitude: 106.69,
        },
        driver,
    ).expect(201);

    const collision = await post(
        `/api/bus-trips/${secondTrip.id}/gps-positions`,
        {
            measurementId: sharedId,
            trackingSessionId: secondStart.body.trackingSession.id,
            sourceDeviceKey: "drv-cross-2",
            measuredAt: sharedMeasuredAt,
            latitude: 10.78,
            longitude: 106.69,
        },
        driver,
    ).expect(409);
    expect(collision.body.code).toBe("GPS_MEASUREMENT_CONFLICT");

    // Reusing the same measurementId across trips with a DIFFERENT measuredAt must also reject
    const diffTimeCollision = await post(
        `/api/bus-trips/${secondTrip.id}/gps-positions`,
        {
            measurementId: sharedId,
            trackingSessionId: secondStart.body.trackingSession.id,
            sourceDeviceKey: "drv-cross-2",
            measuredAt: new Date(latestStartMs + 5).toISOString(),
            latitude: 10.78,
            longitude: 106.69,
        },
        driver,
    ).expect(409);
    expect(diffTimeCollision.body.code).toBe("GPS_MEASUREMENT_CONFLICT");

    // Concurrent competing cross-trip uses of the same measurementId with different measuredAt serialize so only one succeeds
    const racedId = randomUUID();
    const [raceA, raceB] = await Promise.all([
        post(
            `/api/bus-trips/${firstTrip.trip.id}/gps-positions`,
            {
                measurementId: racedId,
                trackingSessionId: firstTrip.session.id,
                sourceDeviceKey: "drv-cross-1",
                measuredAt: new Date(latestStartMs + 10).toISOString(),
                latitude: 10.781,
                longitude: 106.691,
            },
            driver,
        ),
        post(
            `/api/bus-trips/${secondTrip.id}/gps-positions`,
            {
                measurementId: racedId,
                trackingSessionId: secondStart.body.trackingSession.id,
                sourceDeviceKey: "drv-cross-2",
                measuredAt: new Date(latestStartMs + 15).toISOString(),
                latitude: 10.782,
                longitude: 106.692,
            },
            driver,
        ),
    ]);
    expect([raceA.status, raceB.status].sort()).toEqual([201, 409]);
    const racedConflict = raceA.status === 409 ? raceA : raceB;
    expect(racedConflict.body.code).toBe("GPS_MEASUREMENT_CONFLICT");
    expect(
        await prisma.gpsPosition.count({
            where: {
                OR: [{ id: racedId }, { sourceMessageKey: racedId }],
            },
        }),
    ).toBe(1);

    // Completing secondTrip must not disclose whether a foreign measurementId exists elsewhere
    await post(
        `/api/bus-trips/${secondTrip.id}/complete`,
        {
            expectedDataVersion: secondStart.body.trip.dataVersion,
            expectedAssignmentId: secondStart.body.assignment.id,
            vehicleCheckConfirmed: true,
        },
        driver,
    ).expect(200);
    const closedWithKnownKey = await post(
        `/api/bus-trips/${secondTrip.id}/gps-positions`,
        {
            measurementId: sharedId,
            trackingSessionId: secondStart.body.trackingSession.id,
            sourceDeviceKey: "drv-cross-2",
            measuredAt: sharedMeasuredAt,
            latitude: 10.78,
            longitude: 106.69,
        },
        driver,
    ).expect(409);
    expect(closedWithKnownKey.body.code).toBe("TRIP_NOT_OPEN");
});

it("excludes accuracy-less GPS reports from public landing-proof metrics while counting accuracy-bearing ACCEPTED reports", async () => {
    const { trip, session, deviceKey } = await startOpenTrip("drv-pub-1");
    const sessionStartMs = Date.parse(session.effectiveFrom);

    // ACCEPTED report with null accuracy must NOT appear in public landing-proof tracking metrics
    await post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        {
            measurementId: randomUUID(),
            trackingSessionId: session.id,
            sourceDeviceKey: deviceKey,
            measuredAt: new Date(sessionStartMs).toISOString(),
            latitude: 10.78,
            longitude: 106.69,
            accuracyMetres: null,
        },
        driver,
    ).expect(201);

    const beforeAccurate = await request(app)
        .get("/api/public/landing-proof")
        .expect(200);
    expect(beforeAccurate.body.metrics.trackingLogsLast24Hours).toBe(0);
    expect(beforeAccurate.body.metrics.latestTrackingAt).toBeNull();

    // ACCEPTED report with finite accuracy IS counted in public landing-proof metrics
    const measuredAccurate = new Date(
        Math.max(sessionStartMs, Date.now()),
    ).toISOString();
    await post(
        `/api/bus-trips/${trip.id}/gps-positions`,
        {
            measurementId: randomUUID(),
            trackingSessionId: session.id,
            sourceDeviceKey: deviceKey,
            measuredAt: measuredAccurate,
            latitude: 10.781,
            longitude: 106.691,
            accuracyMetres: 12,
        },
        driver,
    ).expect(201);

    const afterAccurate = await request(app)
        .get("/api/public/landing-proof")
        .expect(200);
    expect(afterAccurate.body.metrics.trackingLogsLast24Hours).toBe(1);
    expect(afterAccurate.body.metrics.latestTrackingAt).toBe(measuredAccurate);
});

it("rejects future-dated measurements by default and excludes post-session-end measurements from public landing-proof even with skew override", async () => {
    const { trip, assignment, session, deviceKey } =
        await startOpenTrip("drv-skew-1");
    const now = Date.now();
    const url = `/api/bus-trips/${trip.id}/gps-positions`;
    const inSessionMeasuredAt = new Date(now).toISOString();
    const skewedMeasuredAt = new Date(now + 2_000).toISOString();
    const sample = {
        measurementId: randomUUID(),
        trackingSessionId: session.id,
        sourceDeviceKey: deviceKey,
        measuredAt: skewedMeasuredAt,
        latitude: 10.78,
        longitude: 106.69,
        accuracyMetres: 10,
    };
    try {
        vi.setSystemTime(now);
        // Default skew = 0ms -> future measuredAt rejected with 409 GPS_TIME_INVALID
        const futureDefault = await post(url, sample, driver).expect(409);
        expect(futureDefault.body.code).toBe("GPS_TIME_INVALID");
        await post(
            url,
            {
                ...sample,
                measurementId: randomUUID(),
                measuredAt: inSessionMeasuredAt,
            },
            driver,
        ).expect(201);

        // With explicit skew override, a future-dated measurement that outlives session closure
        // must still be excluded from /api/public/landing-proof once its timestamp arrives
        process.env.GPS_MAX_FUTURE_SKEW_MS = "5000";
        await post(url, sample, driver).expect(201);

        vi.setSystemTime(now + 1_000);
        await post(
            `/api/bus-trips/${trip.id}/complete`,
            {
                expectedDataVersion: trip.dataVersion,
                expectedAssignmentId: assignment.id,
                vehicleCheckConfirmed: true,
            },
            driver,
        ).expect(200);
        const closedSession = await prisma.trackingSession.findUniqueOrThrow({
            where: { id: session.id },
            select: { endedAt: true },
        });
        expect(closedSession.endedAt).toEqual(new Date(now + 1_000));

        vi.setSystemTime(now + 3_000);
        const landing = await request(app)
            .get("/api/public/landing-proof")
            .expect(200);
        expect(landing.body.metrics.trackingLogsLast24Hours).toBe(1);
        expect(landing.body.metrics.latestTrackingAt).toBe(inSessionMeasuredAt);
    } finally {
        vi.useRealTimers();
    }
});
