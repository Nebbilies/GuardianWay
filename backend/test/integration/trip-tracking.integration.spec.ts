import { randomUUID } from "node:crypto";
import bcrypt from "bcrypt";
import type { Express } from "express";
import request from "supertest";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import prisma from "../../src/config/prisma";
import redis from "../../src/config/redis";
import {
    tripTrackingDetailSchema,
    tripTrackingListResponse,
} from "../../src/modules/operations/trips";
import { resetAndSeed, TEST_PASSWORD, type Fixture } from "./fixtures";
import { buildDriverTrip, replacementDriver } from "./helpers/driver-trip";
import { loadApp, loginAs } from "./helpers/login";

let app: Express,
    fx: Fixture,
    admin: string[],
    parent: string[],
    driver: string[],
    superAdmin: string[];

const base = "/api/trip-tracking";

const getList = (cookies: string[], query: object = {}) =>
    request(app).get(base).set("Cookie", cookies).query(query);

const getDetail = (cookies: string[], tripId: string, query: object = {}) =>
    request(app).get(`${base}/${tripId}`).set("Cookie", cookies).query(query);

const post = (url: string, body: object, cookies: string[]) =>
    request(app).post(url).set("Cookie", cookies).send(body);

async function buildTrackableTrip(count = 1) {
    const built = await buildDriverTrip(app, fx, admin, parent, { count });
    await prisma.guardianLink.updateMany({
        where: { guardianAccountId: fx.parentA.id },
        data: { effectiveFrom: new Date("2000-01-01T00:00:00.000Z") },
    });
    return built;
}

async function startTrip(
    trip: { id: string; dataVersion: number },
    deviceKey = "driver-phone-track-1",
) {
    const res = await post(
        `/api/bus-trips/${trip.id}/start`,
        {
            expectedDataVersion: trip.dataVersion,
            sourceDeviceKey: deviceKey,
        },
        driver,
    ).expect(200);
    return {
        trip: res.body.trip as {
            id: string;
            dataVersion: number;
            startedAt: string;
        },
        assignment: res.body.assignment as {
            id: string;
            vehicleId: string;
            effectiveFrom: string;
        },
        session: res.body.trackingSession as {
            id: string;
            sourceDeviceKey: string;
            effectiveFrom: string;
        },
        deviceKey,
    };
}

async function ingestGps(
    tripId: string,
    sessionId: string,
    deviceKey: string,
    sample: {
        measuredAt: Date;
        latitude: number;
        longitude: number;
        accuracyMetres?: number | null;
    },
    cookies = driver,
) {
    const measurementId = randomUUID();
    const res = await post(
        `/api/bus-trips/${tripId}/gps-positions`,
        {
            measurementId,
            trackingSessionId: sessionId,
            sourceDeviceKey: deviceKey,
            measuredAt: sample.measuredAt.toISOString(),
            latitude: sample.latitude,
            longitude: sample.longitude,
            ...(sample.accuracyMetres !== undefined
                ? { accuracyMetres: sample.accuracyMetres }
                : {}),
        },
        cookies,
    ).expect(201);
    return { measurementId, position: res.body.position };
}

async function readTrackingSummaries(tripId: string, cookies = admin) {
    const detail = tripTrackingDetailSchema.parse(
        (await getDetail(cookies, tripId).expect(200)).body,
    );
    const list = tripTrackingListResponse.parse(
        (await getList(cookies, { tripId }).expect(200)).body,
    );
    expect(list.data).toHaveLength(1);
    return [detail, list.data[0]!];
}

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
    vi.useRealTimers();
    delete process.env.GPS_STALE_SECONDS;
});

it("enforces authentication, roles, strict query validation, and Cache-Control: no-store", async () => {
    await request(app).get(base).expect(401);
    await getList(driver).expect(403);
    await getList(superAdmin).expect(403);
    await getDetail(driver, fx.tripA.id).expect(403);
    await getDetail(superAdmin, fx.tripA.id).expect(403);

    for (const bad of [
        { page: 0 },
        { limit: 0 },
        { limit: 101 },
        { serviceDate: "2026-02-30" },
        { direction: "BOTH" },
        { status: "RUNNING" },
        { status: "COMPLETED" },
        { status: "PLANNED" },
        { status: "CANCELLED" },
        { tripId: "not-a-uuid" },
        { studentId: "not-a-uuid" },
        { schoolId: fx.schoolB.id },
    ]) {
        await getList(admin, bad).expect(400);
    }

    await getDetail(admin, "not-a-uuid").expect(400);
    await getDetail(admin, fx.tripA.id, { direction: "PICKUP" }).expect(400);

    // Uppercase UUID path param resolves identically to lowercase
    const upperDetail = tripTrackingDetailSchema.parse(
        (await getDetail(admin, fx.tripA.id.toUpperCase()).expect(200)).body,
    );
    expect(upperDetail.trip.id).toBe(fx.tripA.id);

    const listRes = await getList(admin, { serviceDate: "2026-09-01" })
        .expect(200)
        .expect("Cache-Control", "no-store");
    const parsed = tripTrackingListResponse.parse(listRes.body);
    expect(parsed.metadata.totalCount).toBe(1);
    expect(parsed.data[0]!.trip.id).toBe(fx.tripA.id);
    expect(parsed.data[0]!.trip.status).toBe("PLANNED");
    expect(parsed.data[0]!.trip.trackingActive).toBe(false);
    expect(parsed.data[0]!.latestPosition).toBeNull();
    expect(parsed.data[0]!.freshness.status).toBe("NO_SIGNAL");
    expect(parsed.data[0]!.freshness.ageSeconds).toBeNull();

    // Suspended account loses read access immediately
    await prisma.userAccount.update({
        where: { id: fx.parentA.id },
        data: { status: "SUSPENDED" },
    });
    await getList(parent).expect(403);
});

it("tracks lifecycle from PLANNED to OPEN, preserves newer position over out-of-order pings, detects STALE via school policy vs demo default, and transitions to ENDED", async () => {
    const built = await buildTrackableTrip(1);
    const tripId = built.trip!.id;

    // Default list without serviceDate/tripId returns OPEN trips only -> PLANNED trip omitted
    const openOnlyBefore = tripTrackingListResponse.parse(
        (await getList(admin).expect(200)).body,
    );
    expect(openOnlyBefore.data.some((row) => row.trip.id === tripId)).toBe(
        false,
    );

    // Explicit serviceDate shows PLANNED trip with NO_SIGNAL
    const plannedDetail = tripTrackingDetailSchema.parse(
        (
            await getDetail(admin, tripId)
                .expect(200)
                .expect("Cache-Control", "no-store")
        ).body,
    );
    expect(plannedDetail.trip.status).toBe("PLANNED");
    expect(plannedDetail.trip.trackingActive).toBe(false);
    expect(plannedDetail.latestPosition).toBeNull();
    expect(plannedDetail.freshness.status).toBe("NO_SIGNAL");
    expect(plannedDetail.vehicle).toMatchObject({
        id: fx.busA.id,
        code: fx.busA.code,
    });
    expect(plannedDetail.driver).toMatchObject({
        id: fx.resourcesA.driver.id,
        fullName: fx.resourcesA.driver.fullName,
    });
    expect(plannedDetail.plannedStops).toHaveLength(2);

    // Start trip -> OPEN with NO_SIGNAL until first GPS ping
    const started = await startTrip(built.trip!);
    const auditBefore = await prisma.auditLog.count();
    const versionBefore = started.trip.dataVersion;

    const openNoSignal = tripTrackingDetailSchema.parse(
        (await getDetail(admin, tripId).expect(200)).body,
    );
    expect(openNoSignal.trip.status).toBe("OPEN");
    expect(openNoSignal.trip.trackingActive).toBe(true);
    expect(openNoSignal.latestPosition).toBeNull();
    expect(openNoSignal.freshness.status).toBe("NO_SIGNAL");
    expect(openNoSignal.freshness.thresholdSource).toBe("DEMO_DEFAULT");
    expect(openNoSignal.freshness.staleThresholdSeconds).toBe(120);

    // First ping (t2 = newer) -> FRESH
    const t1 = new Date(Date.parse(started.session.effectiveFrom));
    await new Promise((resolve) => setTimeout(resolve, 150));
    const t2 = new Date();
    const first = await ingestGps(
        tripId,
        started.session.id,
        started.deviceKey,
        {
            measuredAt: t2,
            latitude: 10.7769,
            longitude: 106.7009,
            accuracyMetres: 12.5,
        },
    );

    // Second arrival is an older delayed fix (t1 < t2) -> MUST NOT push back t2!
    await ingestGps(tripId, started.session.id, started.deviceKey, {
        measuredAt: t1,
        latitude: 10.77,
        longitude: 106.69,
        accuracyMetres: 9.0,
    });

    const afterOutOfOrder = tripTrackingDetailSchema.parse(
        (await getDetail(admin, tripId).expect(200)).body,
    );
    expect(afterOutOfOrder.latestPosition).toMatchObject({
        id: first.measurementId,
        measuredAt: t2.toISOString(),
        latitude: 10.7769,
        longitude: 106.7009,
        accuracyMetres: 12.5,
        qualityStatus: "ACCEPTED",
        vehicleId: fx.busA.id,
        vehicleCode: fx.busA.code,
        assignmentId: started.assignment.id,
    });
    expect(afterOutOfOrder.freshness.status).toBe("FRESH");
    expect(afterOutOfOrder.freshness.ageSeconds).toBeGreaterThanOrEqual(0);

    // List endpoint without filters returns OPEN trip with the exact same newest position
    const liveList = tripTrackingListResponse.parse(
        (await getList(admin).expect(200)).body,
    );
    expect(liveList.data).toHaveLength(1);
    expect(liveList.data[0]!.latestPosition?.id).toBe(first.measurementId);

    // Configure demo default stale threshold to 1s and wait > 2s -> ageSeconds >= 2 > 1 -> STALE while keeping last position
    process.env.GPS_STALE_SECONDS = "1";
    await new Promise((resolve) => setTimeout(resolve, 2_100));

    const staleDemo = tripTrackingDetailSchema.parse(
        (await getDetail(admin, tripId).expect(200)).body,
    );
    expect(staleDemo.latestPosition?.id).toBe(first.measurementId);
    expect(staleDemo.freshness.status).toBe("STALE");
    expect(staleDemo.freshness.thresholdSource).toBe("DEMO_DEFAULT");
    expect(staleDemo.freshness.staleThresholdSeconds).toBe(1);
    expect(staleDemo.freshness.ageSeconds).toBeGreaterThanOrEqual(2);

    // Now configure SchoolPolicyVersion.gpsStaleSeconds = 300 -> overrides demo default and returns FRESH
    await prisma.schoolPolicyVersion.update({
        where: { id: fx.resourcesA.policy.id },
        data: { gpsStaleSeconds: 300 },
    });
    const freshPolicy = tripTrackingDetailSchema.parse(
        (await getDetail(admin, tripId).expect(200)).body,
    );
    expect(freshPolicy.freshness.status).toBe("FRESH");
    expect(freshPolicy.freshness.thresholdSource).toBe("SCHOOL_POLICY");
    expect(freshPolicy.freshness.staleThresholdSeconds).toBe(300);

    // Verify reads alone never bump Trip.dataVersion or write AuditLog rows
    expect(await prisma.auditLog.count()).toBe(auditBefore);
    expect(
        (
            await prisma.trip.findUniqueOrThrow({
                where: { id: tripId },
                select: { dataVersion: true },
            })
        ).dataVersion,
    ).toBe(versionBefore);

    // Complete trip (first mark passenger absent or record board+alight so completion succeeds)
    const manifest = await request(app)
        .get(`/api/bus-trips/${tripId}/passengers`)
        .set("Cookie", driver)
        .expect(200);
    const passengerId = manifest.body.passengers[0].id as string;
    const stopId = manifest.body.passengers[0].tripStopId as string;
    const boardAt = new Date(
        Math.max(Date.parse(started.trip.startedAt), Date.now() - 200),
    );
    const alightAt = new Date(boardAt.getTime() + 50);
    await post(
        `/api/bus-trips/${tripId}/attendance/manual`,
        {
            operationKey: randomUUID(),
            tripPassengerId: passengerId,
            expectedAssignmentId: started.assignment.id,
            eventKind: "BOARD",
            occurredAt: boardAt.toISOString(),
            tripStopId: stopId,
            reason: "Boarded",
        },
        driver,
    ).expect(200);
    const alighted = await post(
        `/api/bus-trips/${tripId}/attendance/manual`,
        {
            operationKey: randomUUID(),
            tripPassengerId: passengerId,
            expectedAssignmentId: started.assignment.id,
            eventKind: "ALIGHT",
            occurredAt: alightAt.toISOString(),
            tripStopId: stopId,
            reason: "Alighted",
        },
        driver,
    ).expect(200);
    const latestVersion = (
        await prisma.trip.findUniqueOrThrow({
            where: { id: tripId },
            select: { dataVersion: true },
        })
    ).dataVersion;
    expect(alighted.body.attendanceStatus).toBe("ALIGHTED");
    const completed = await post(
        `/api/bus-trips/${tripId}/complete`,
        {
            expectedDataVersion: latestVersion,
            expectedAssignmentId: started.assignment.id,
            vehicleCheckConfirmed: true,
        },
        driver,
    ).expect(200);

    // Both samples are visible by evaluation time but outside the tracking window.
    const endedAt = new Date(completed.body.trip.completedAt as string);
    const postClosureAt = new Date(endedAt.getTime() + 20);
    await prisma.gpsPosition.createMany({
        data: [endedAt, postClosureAt].map((measuredAt) => ({
            id: randomUUID(),
            schoolId: fx.schoolA.id,
            trackingSessionId: started.session.id,
            measuredAt,
            receivedAt: measuredAt,
            latitude: 10.9,
            longitude: 106.9,
            accuracyMetres: 5.0,
            qualityStatus: "ACCEPTED",
            qualityReason: null,
            sourceMessageKey: randomUUID(),
        })),
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(postClosureAt.getTime() + 1);

    const endedDetail = tripTrackingDetailSchema.parse(
        (await getDetail(admin, tripId).expect(200)).body,
    );
    expect(Date.parse(endedDetail.freshness.evaluatedAt)).toBeGreaterThan(
        postClosureAt.getTime(),
    );
    expect(endedDetail.trip.status).toBe("COMPLETED");
    expect(endedDetail.trip.trackingActive).toBe(false);
    expect(endedDetail.freshness.status).toBe("ENDED");
    expect(endedDetail.vehicle?.id).toBe(started.assignment.vehicleId);
    expect(endedDetail.driver?.id).toBe(fx.resourcesA.driver.id);
    expect(endedDetail.latestPosition?.id).toBe(first.measurementId);
});

it("shows a cancelled trip as ended without GPS and paginates the filtered list", async () => {
    const built = await buildTrackableTrip(1);
    const trip = built.trip!;
    await post(
        `/api/bus-trips/${trip.id}/cancel`,
        { expectedDataVersion: trip.dataVersion, reason: "School closed" },
        admin,
    ).expect(200);
    const summaries = await readTrackingSummaries(trip.id);
    for (const summary of summaries) {
        expect(summary.trip).toMatchObject({
            status: "CANCELLED",
            trackingActive: false,
        });
        expect(summary.vehicle?.id).toBe(fx.busA.id);
        expect(summary.latestPosition).toBeNull();
        expect(summary.freshness).toMatchObject({
            status: "ENDED",
            ageSeconds: null,
        });
    }
    const query = {
        serviceDate: summaries[0]!.trip.serviceDate,
        status: "CANCELLED",
        limit: 1,
    };
    const firstPage = tripTrackingListResponse.parse(
        (await getList(admin, query).expect(200)).body,
    );
    expect(firstPage.data.map((row) => row.trip.id)).toEqual([trip.id]);
    const nextPage = tripTrackingListResponse.parse(
        (await getList(admin, { ...query, page: 2 }).expect(200)).body,
    );
    expect(nextPage.data).toEqual([]);
    expect(nextPage.metadata).toMatchObject({ currentPage: 2, totalCount: 1 });
});

it("enforces parent trackingGrant boundaries, redacts coordinator-only fields, and isolates across schools", async () => {
    // Create a trip with 2 students: studentA (linked to parentA) and student2 (linked ONLY to a second parent)
    const built = await buildTrackableTrip(2);
    const tripId = built.trip!.id;
    const student2Id = built.demands[1]!.studentId;

    // Create a second parent linked only to student2 and remove parentA's link to student2
    const otherParentUser = await prisma.userAccount.create({
        data: {
            schoolId: fx.schoolA.id,
            email: "parent2@gw.test",
            displayName: "Parent Two",
            role: "PARENT",
            status: "ACTIVE",
            activatedAt: new Date(),
            passwordHash: await bcrypt.hash(TEST_PASSWORD, 10),
        },
    });
    await prisma.guardianLink.updateMany({
        where: {
            schoolId: fx.schoolA.id,
            studentId: student2Id,
            guardianAccountId: fx.parentA.id,
        },
        data: { effectiveTo: new Date("2025-01-01T00:00:00.000Z") },
    });
    await prisma.guardianLink.create({
        data: {
            schoolId: fx.schoolA.id,
            studentId: student2Id,
            guardianAccountId: otherParentUser.id,
            relationshipLabel: "Mother",
            canTrack: true,
            canRequest: true,
            confirmedById: fx.adminA.id,
            effectiveFrom: new Date("2000-01-01T00:00:00.000Z"),
        },
    });
    const parent2 = await loginAs(app, otherParentUser.email);

    const started = await startTrip(built.trip!);
    const ping = await ingestGps(
        tripId,
        started.session.id,
        started.deviceKey,
        {
            measuredAt: new Date(
                Math.max(
                    Date.parse(started.session.effectiveFrom),
                    Date.now() - 100,
                ),
            ),
            latitude: 10.7812,
            longitude: 106.7023,
            accuracyMetres: 15,
        },
    );

    // Parent A reads detail -> sees ONLY studentA, receives plannedStops, and NEVER sees driver, assignmentId, sourceDeviceKey, or student2
    const parentDetail = tripTrackingDetailSchema.parse(
        (
            await getDetail(parent, tripId)
                .expect(200)
                .expect("Cache-Control", "no-store")
        ).body,
    );
    expect(parentDetail.driver).toBeNull();
    expect(parentDetail.latestPosition?.id).toBe(ping.measurementId);
    expect(parentDetail.latestPosition?.assignmentId).toBeNull();
    expect(parentDetail.students).toHaveLength(1);
    expect(parentDetail.students![0]).toMatchObject({
        studentId: fx.studentA.id,
        studentCode: fx.studentA.studentCode,
        fullName: fx.studentA.fullName,
        plannedStopName: fx.stopA.name,
        disposition: "EXPECTED",
    });
    expect(parentDetail.plannedStops).toHaveLength(2);
    expect(JSON.stringify(parentDetail)).not.toContain(started.deviceKey);
    expect(JSON.stringify(parentDetail)).not.toContain(student2Id);

    // Parent A cannot query student2 on this trip (404)
    await getDetail(parent, tripId, { studentId: student2Id }).expect(404);
    await getList(parent, { studentId: student2Id }).expect(404);

    // Parent 2 sees only student2
    const parent2List = tripTrackingListResponse.parse(
        (await getList(parent2).expect(200)).body,
    );
    expect(parent2List.data).toHaveLength(1);
    expect(parent2List.data[0]!.students).toHaveLength(1);
    expect(parent2List.data[0]!.students![0]!.studentId).toBe(student2Id);

    // Cross-school isolation: School B admin gets uniform 404 for School A's trip
    const adminB = await loginAs(app, fx.adminB.email);
    const foreignTrip = await getDetail(adminB, tripId).expect(404);
    const missingTrip = await getDetail(adminB, randomUUID()).expect(404);
    expect(foreignTrip.body.detail).toBe(missingTrip.body.detail);

    // Downgrade parentA link to can_track = false (can_request = true) -> immediately denied!
    await prisma.guardianLink.updateMany({
        where: {
            schoolId: fx.schoolA.id,
            studentId: fx.studentA.id,
            guardianAccountId: fx.parentA.id,
        },
        data: { canTrack: false, canRequest: true },
    });
    expect(
        tripTrackingListResponse.parse((await getList(parent).expect(200)).body)
            .metadata.totalCount,
    ).toBe(0);
    await getDetail(parent, tripId).expect(404);

    // Restore can_track = true, then revoke link (effectiveTo in past) -> immediately denied!
    await prisma.guardianLink.updateMany({
        where: {
            schoolId: fx.schoolA.id,
            studentId: fx.studentA.id,
            guardianAccountId: fx.parentA.id,
        },
        data: {
            canTrack: true,
            effectiveTo: new Date(Date.now() - 1_000),
        },
    });
    await getDetail(parent, tripId).expect(404);

    // Re-grant link with effectiveFrom AFTER trip.plannedStartAt -> still denied for earlier trip!
    await prisma.guardianLink.create({
        data: {
            schoolId: fx.schoolA.id,
            studentId: fx.studentA.id,
            guardianAccountId: fx.parentA.id,
            relationshipLabel: "Parent",
            canTrack: true,
            canRequest: true,
            confirmedById: fx.adminA.id,
            effectiveFrom: new Date(
                Date.parse(built.trip!.plannedStartAt) + 60_000,
            ),
        },
    });
    await getDetail(parent, tripId).expect(404);
    expect(
        tripTrackingListResponse.parse((await getList(parent).expect(200)).body)
            .metadata.totalCount,
    ).toBe(0);
});

async function scheduleHandover(
    started: Awaited<ReturnType<typeof startTrip>>,
    handoverAt: Date,
    previousEndsAt = handoverAt,
) {
    const tripId = started.trip.id;
    const nextDriver = await replacementDriver(app, fx.schoolA.id);
    const vehicle2 = await prisma.vehicle.create({
        data: {
            schoolId: fx.schoolA.id,
            code: "BUS-SWAP-2",
            plateNumber: "51B-99999",
            studentCapacity: 29,
            status: "AVAILABLE",
        },
    });

    await prisma.tripAssignment.update({
        where: { id: started.assignment.id },
        data: { effectiveTo: previousEndsAt },
    });
    await prisma.trackingSession.update({
        where: { id: started.session.id },
        data: { effectiveTo: previousEndsAt, endedAt: previousEndsAt },
    });
    const assignment2 = await prisma.tripAssignment.create({
        data: {
            schoolId: fx.schoolA.id,
            tripId,
            vehicleId: vehicle2.id,
            driverId: nextDriver.profile.id,
            previousAssignmentId: started.assignment.id,
            effectiveFrom: handoverAt,
            assignedById: fx.adminA.id,
        },
    });
    const session2 = await prisma.trackingSession.create({
        data: {
            schoolId: fx.schoolA.id,
            assignmentId: assignment2.id,
            sourceAccountId: nextDriver.user.id,
            sourceDeviceKey: "driver-phone-track-2",
            effectiveFrom: handoverAt,
            startedAt: handoverAt,
        },
    });

    return { vehicle2, assignment2, session2, nextDriver };
}

it("reports the actual vehicle and driver before, at, and after a scheduled handover", async () => {
    const built = await buildTrackableTrip(1);
    const started = await startTrip(built.trip!);
    const tripId = started.trip.id;
    const handoverAt = new Date(
        Date.parse(started.session.effectiveFrom) + 1000,
    );
    const previousEndsAt = new Date(handoverAt.getTime() - 1);
    const lastFix = await ingestGps(
        tripId,
        started.session.id,
        started.deviceKey,
        {
            measuredAt: new Date(started.session.effectiveFrom),
            latitude: 10.771,
            longitude: 106.701,
            accuracyMetres: 10,
        },
    );
    const { vehicle2, nextDriver } = await scheduleHandover(
        started,
        handoverAt,
        previousEndsAt,
    );

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(previousEndsAt.getTime() - 1);
    for (const summary of await readTrackingSummaries(tripId)) {
        expect.soft(summary.vehicle?.id).toBe(started.assignment.vehicleId);
        expect.soft(summary.driver?.id).toBe(fx.resourcesA.driver.id);
    }
    vi.setSystemTime(previousEndsAt);
    for (const summary of await readTrackingSummaries(tripId)) {
        expect(summary.vehicle).toBeNull();
        expect(summary.driver).toBeNull();
        expect(summary.latestPosition?.id).toBe(lastFix.measurementId);
    }
    for (const at of [handoverAt.getTime(), handoverAt.getTime() + 1]) {
        vi.setSystemTime(at);
        for (const summary of await readTrackingSummaries(tripId)) {
            expect(summary.vehicle?.id).toBe(vehicle2.id);
            expect(summary.driver?.id).toBe(nextDriver.profile.id);
        }
    }
});

it("keeps the last valid GPS fix at handover and accepts a fix at the next session start", async () => {
    const built = await buildTrackableTrip(1);
    const started = await startTrip(built.trip!);
    const tripId = started.trip.id;
    const t1 = new Date(started.session.effectiveFrom);
    const handoverAt = new Date(t1.getTime() + 1000);
    const sample = { latitude: 10.771, longitude: 106.701, accuracyMetres: 10 };
    const ping1 = await ingestGps(
        tripId,
        started.session.id,
        started.deviceKey,
        {
            ...sample,
            measuredAt: t1,
        },
    );
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(handoverAt);
    // The sample was persisted before the handover recorded its exclusive end.
    await ingestGps(tripId, started.session.id, started.deviceKey, {
        ...sample,
        measuredAt: handoverAt,
    });
    vi.useRealTimers();
    const { vehicle2, assignment2, session2, nextDriver } =
        await scheduleHandover(started, handoverAt);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(handoverAt);
    for (const summary of await readTrackingSummaries(tripId)) {
        expect(summary.vehicle?.id).toBe(vehicle2.id);
        expect.soft(summary.latestPosition).toMatchObject({
            id: ping1.measurementId,
            measuredAt: t1.toISOString(),
            vehicleId: fx.busA.id,
            assignmentId: started.assignment.id,
        });
    }

    const ping2 = await ingestGps(
        tripId,
        session2.id,
        session2.sourceDeviceKey,
        { ...sample, measuredAt: handoverAt, accuracyMetres: 150 },
        nextDriver.cookies,
    );
    for (const summary of await readTrackingSummaries(tripId)) {
        expect(summary.latestPosition).toMatchObject({
            id: ping2.measurementId,
            vehicleId: vehicle2.id,
            assignmentId: assignment2.id,
            qualityStatus: "LOW_ACCURACY",
            qualityReason: "ACCURACY_EXCEEDED",
        });
        expect(summary.freshness.status).toBe("FRESH");
    }
    vi.setSystemTime(handoverAt.getTime() + 1);
    for (const summary of await readTrackingSummaries(tripId, parent)) {
        expect(summary.students).toHaveLength(1);
        expect(summary.latestPosition?.id).toBe(ping2.measurementId);
    }
});
