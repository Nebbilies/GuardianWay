import { beforeAll, beforeEach, afterEach, expect, it, vi } from "vitest";
import request from "supertest";
import { randomUUID } from "node:crypto";
import type { Express } from "express";
import prisma from "../../src/config/prisma";
import redis from "../../src/config/redis";
import { resetAndSeed, type Fixture } from "./fixtures";
import { loadApp, loginAs } from "./helpers/login";
import { buildDriverTrip, replacementDriver } from "./helpers/driver-trip";
import { planSchema } from "../../src/modules/planning/route-plans";
import { scheduleSchema } from "../../src/modules/planning/schedules";
import { registrationSchema } from "../../src/modules/planning/service-registrations";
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

const serviceDate = "2026-09-08";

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
    process.env.STOP_CHANGE_APPROVALS_ENABLED = "true";
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete process.env.NOTIFICATION_TOKEN_KEY;
    delete process.env.ABSENCE_SUBMISSIONS_ENABLED;
    delete process.env.STOP_CHANGE_APPROVALS_ENABLED;
    delete process.env.STOP_CHANGE_CUTOFF_MINUTES;
});

const post = (url: string, body: object, cookies: string[]) =>
    request(app).post(url).set("Cookie", cookies).send(body);

const get = (url: string, cookies: string[]) =>
    request(app).get(url).set("Cookie", cookies);

async function createStop(
    code: string,
    overrides: Partial<{
        name: string;
        kind: "SERVICE_POINT" | "SCHOOL";
        allowsPickup: boolean;
        allowsDropoff: boolean;
        status: "ACTIVE" | "INACTIVE";
    }> = {},
) {
    const res = await post(
        "/api/bus-stops",
        {
            code,
            name: overrides.name ?? `Stop ${code}`,
            address: `Address ${code}`,
            latitude: 10.78,
            longitude: 106.71,
            kind: overrides.kind ?? "SERVICE_POINT",
            allowsPickup: overrides.allowsPickup ?? true,
            allowsDropoff: overrides.allowsDropoff ?? true,
            status: overrides.status ?? "ACTIVE",
        },
        admin,
    ).expect(201);
    return res.body as { id: string; code: string; name: string };
}

async function buildTwoStopTrip() {
    await prisma.schoolPolicyVersion.update({
        where: { id: fx.resourcesA.policy.id },
        data: { dropoffDepartureTime: new Date("1970-01-01T15:00Z") },
    });
    const stopB = await createStop("STOP_B", { name: "Stop B" });
    const terminal = await createStop("SCHOOL_TERM", {
        name: "School Terminal",
        kind: "SCHOOL",
    });
    const draft = await post(
        "/api/route-plans",
        {
            referenceDate: serviceDate,
            direction: "PICKUP",
            policyVersionId: fx.resourcesA.policy.id,
            effectiveFrom: "2026-09-01",
            effectiveTo: "2026-12-31",
            routes: [
                {
                    routeCode: "R-TWO",
                    label: "Two-stop route",
                    vehicleId: fx.busA.id,
                    distanceMetres: 12000,
                    durationSeconds: 3600,
                    stops: [
                        { stopId: fx.stopA.id, plannedTime: "06:55" },
                        { stopId: stopB.id, plannedTime: "07:10" },
                        { stopId: terminal.id, plannedTime: "07:30" },
                    ],
                },
            ],
        },
        admin,
    ).expect(201);
    const plan = planSchema.parse(
        (
            await post(
                `/api/route-plans/${draft.body.id}/approve`,
                { approvalToken: draft.body.approvalToken },
                admin,
            ).expect(200)
        ).body,
    );
    const route = plan.routes[0]!;
    const stopAPlanned = route.stops.find((s) => s.stopId === fx.stopA.id)!;

    // Two students on Stop A so we can prove sibling passenger stays unchanged
    const student2 = (
        await post(
            "/api/students",
            {
                studentCode: "HS-SIBLING",
                fullName: "Sibling Student",
                status: "ACTIVE",
            },
            admin,
        ).expect(201)
    ).body;
    for (const studentId of [fx.studentA.id, student2.id]) {
        await post(
            `/api/students/${studentId}/guardians`,
            {
                guardianAccountId: fx.parentA.id,
                relationshipLabel: "Parent",
                canTrack: true,
                canRequest: true,
            },
            admin,
        ).expect(201);
        const reg = await post(
            "/api/service-registrations",
            {
                studentId,
                days: [
                    {
                        serviceDate,
                        direction: "PICKUP",
                        requestedStopId: fx.stopA.id,
                    },
                ],
            },
            parent,
        ).expect(201);
        const approved = registrationSchema.parse(
            (
                await post(
                    `/api/service-registrations/${reg.body.id}/approve`,
                    {
                        assignments: [
                            {
                                registrationDayId: reg.body.days[0].id,
                                approvedStopId: fx.stopA.id,
                            },
                        ],
                    },
                    admin,
                ).expect(200)
            ).body,
        );
        await request(app)
            .put(
                `/api/route-plans/${plan.id}/passenger-assignments/${approved.days[0]!.id}`,
            )
            .set("Cookie", admin)
            .send({
                expectedAssignmentId: null,
                target: {
                    routeId: route.id,
                    plannedStopId: stopAPlanned.id,
                },
            })
            .expect(200);
    }

    const schedule = scheduleSchema.parse(
        (
            await post(
                "/api/recurring-schedules",
                {
                    routeId: route.id,
                    effectiveFrom: "2026-09-01",
                    effectiveTo: "2026-12-31",
                    weekdays: [1, 2, 3, 4, 5, 6, 7],
                    plannedStartTime: "06:45",
                    defaultVehicleId: fx.busA.id,
                    defaultDriverId: fx.resourcesA.driver.id,
                },
                admin,
            ).expect(201)
        ).body,
    );
    await post(
        `/api/recurring-schedules/${schedule.id}/activate`,
        {},
        admin,
    ).expect(200);
    const trip = (
        await post(
            "/api/bus-trips",
            { scheduleId: schedule.id, serviceDate },
            admin,
        ).expect(201)
    ).body;
    return { trip, stopB, terminal, student2 };
}

it("previews the live passenger stop without changing the trip or creating a request", async () => {
    const { trip, stopB } = await buildTwoStopTrip();
    const url = "/api/stop-change-requests/context";
    const query = {
        studentId: fx.studentA.id,
        serviceDate,
        direction: "PICKUP",
    };
    const manifestUrl = `/api/bus-trips/${trip.id}/passengers`;
    const manifest = (await get(manifestUrl, driver).expect(200)).body;
    const auditCount = await prisma.auditLog.count();
    const requestCount = await prisma.stopChangeRequest.count();

    const context = await get(url, parent).query(query).expect(200);
    expect(context.headers["cache-control"]).toBe("no-store");
    expect(context.body).toMatchObject({
        tripId: trip.id,
        plannedStartAt: trip.plannedStartAt,
        currentStop: { id: fx.stopA.id },
    });
    expect((await get(manifestUrl, driver).expect(200)).body).toEqual(manifest);
    expect(await prisma.auditLog.count()).toBe(auditCount);
    expect(await prisma.stopChangeRequest.count()).toBe(requestCount);
    await get(url, parent)
        .query({ ...query, serviceDate: "2026-02-30" })
        .expect(400);
    await get(url, parent)
        .query({ ...query, direction: "DROPOFF" })
        .expect(409);
    await get(url, admin).query(query).expect(403);

    const created = await post(
        "/api/stop-change-requests",
        { ...query, requestedStopId: stopB.id },
        parent,
    ).expect(201);
    await post(
        `/api/stop-change-requests/${created.body.id}/approve`,
        {
            reviewNote: "Applies to the pickup trip",
            expectedTripDataVersion: 1,
        },
        admin,
    ).expect(200);
    expect(
        (await get(url, parent).query(query).expect(200)).body.currentStop.id,
    ).toBe(stopB.id);

    process.env.STOP_CHANGE_CUTOFF_MINUTES = "15";
    await get(url, parent)
        .query(query)
        .expect(409)
        .expect(({ body }) => {
            expect(body.code).toBe("STOP_CHANGE_TRIP_NOT_PLANNED");
        });
    await prisma.guardianLink.updateMany({
        where: { studentId: fx.studentA.id, guardianAccountId: fx.parentA.id },
        data: { canRequest: false },
    });
    await get(url, parent).query(query).expect(403);
});

it("submits PENDING stop-change without mutating manifest, handles retries/conflicts/reject, and enforces scoping", async () => {
    const { trip, stopB, terminal } = await buildTwoStopTrip();
    const stopC = await createStop("STOP_C", { name: "Stop C" });
    const dropoffOnly = await createStop("DROP_ONLY", {
        allowsPickup: false,
        allowsDropoff: true,
    });
    const inactive = await createStop("INACT", { status: "INACTIVE" });

    // Validation & eligibility guards
    await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: fx.stopA.id,
        },
        parent,
    ).expect(409); // STOP_CHANGE_SAME_STOP
    await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: terminal.id,
        },
        parent,
    ).expect(400); // SCHOOL terminal rejected
    await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: dropoffOnly.id,
        },
        parent,
    ).expect(400); // allowsPickup=false
    await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: inactive.id,
        },
        parent,
    ).expect(400); // INACTIVE
    await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopB.id,
        },
        admin,
    ).expect(403); // Only PARENT submits

    // Valid submission creates PENDING without mutating trip or manifest
    const created = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopB.id,
            reason: "Grandmother waiting at Stop B",
        },
        parent,
    ).expect(201);
    expect(created.body).toMatchObject({
        tripId: trip.id,
        status: "PENDING",
        fromStop: { id: fx.stopA.id },
        requestedStop: { id: stopB.id },
        reason: "Grandmother waiting at Stop B",
        appliedAt: null,
        reviewedAt: null,
    });
    expect(created.body.coordinator).toBeUndefined();

    // Manifest is still untouched while PENDING
    const manifestBefore = await get(
        `/api/bus-trips/${trip.id}/passengers`,
        driver,
    ).expect(200);
    expect(manifestBefore.body.trip.dataVersion).toBe(1);
    expect(
        manifestBefore.body.passengers.find(
            (p: { student: { id: string } }) => p.student.id === fx.studentA.id,
        ).stop.id,
    ).toBe(fx.stopA.id);

    // Exact retry while PENDING (same stop and reason) returns 200 idempotently with same ID
    const replay = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopB.id,
            reason: "Grandmother waiting at Stop B",
        },
        parent,
    ).expect(200);
    expect(replay.body.id).toBe(created.body.id);

    // Same stop with a changed/omitted reason returns 409 STOP_CHANGE_ALREADY_PENDING
    const reasonConflict = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopB.id,
            reason: "Updated reason should not be silently dropped",
        },
        parent,
    ).expect(409);
    expect(reasonConflict.body.code).toBe("STOP_CHANGE_ALREADY_PENDING");

    // Conflicting stop while PENDING returns 409 STOP_CHANGE_ALREADY_PENDING
    const conflict = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopC.id,
        },
        parent,
    ).expect(409);
    expect(conflict.body.code).toBe("STOP_CHANGE_ALREADY_PENDING");

    // Parent detail omits coordinator internals; coordinator sees serviceability; foreign school gets 404
    const parentDetail = await get(
        `/api/stop-change-requests/${created.body.id}`,
        parent,
    ).expect(200);
    expect(parentDetail.headers["cache-control"]).toBe("no-store");
    expect(parentDetail.body.coordinator).toBeUndefined();

    const adminDetail = await get(
        `/api/stop-change-requests/${created.body.id}`,
        admin,
    ).expect(200);
    expect(adminDetail.body.coordinator).toMatchObject({
        stopAlreadyOnTrip: true,
        canApprove: true,
        blockingReason: null,
        currentStop: { id: fx.stopA.id },
    });

    await get(`/api/stop-change-requests/${created.body.id}`, foreign).expect(
        404,
    );
    await post(
        `/api/stop-change-requests/${created.body.id}/reject`,
        { reviewNote: "Not allowed" },
        parent,
    ).expect(403);

    // Coordinator rejects -> keeps original stop and trip dataVersion unchanged
    const rejected = await post(
        `/api/stop-change-requests/${created.body.id}/reject`,
        { reviewNote: "Please use original pickup stop today" },
        admin,
    ).expect(200);
    expect(rejected.body).toMatchObject({
        status: "REJECTED",
        appliedAt: null,
        reviewNote: "Please use original pickup stop today",
    });
    expect(rejected.body.reviewedAt).toBeTruthy();

    // Repeat decision rejected with 409 STOP_CHANGE_ALREADY_REVIEWED
    const doubleReview = await post(
        `/api/stop-change-requests/${created.body.id}/approve`,
        { reviewNote: "Cannot approve rejected" },
        admin,
    ).expect(409);
    expect(doubleReview.body.code).toBe("STOP_CHANGE_ALREADY_REVIEWED");

    const manifestAfterReject = await get(
        `/api/bus-trips/${trip.id}/passengers`,
        driver,
    ).expect(200);
    expect(manifestAfterReject.body.trip.dataVersion).toBe(1);
    expect(
        manifestAfterReject.body.passengers.find(
            (p: { student: { id: string } }) => p.student.id === fx.studentA.id,
        ).stop.id,
    ).toBe(fx.stopA.id);

    // After REJECTED, parent can submit a new request for Stop B
    const resubmitted = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopB.id,
        },
        parent,
    ).expect(201);
    expect(resubmitted.body.id).not.toBe(created.body.id);
});

it("approves Path A (existing stop on same trip), updates only target student, starts trip, completes attendance, and sends PII-free push notifications", async () => {
    const { trip, stopB, student2 } = await buildTwoStopTrip();

    // Register parent Expo push endpoint to verify push outbox for origin_stop_change_request_id
    await post(
        "/api/notifications/push-endpoints",
        {
            deviceKey: "parent-phone",
            installationVersion: 1,
            installationSecret: "34".repeat(32),
            token: "ExpoPushToken[stop-change-token]",
        },
        parent,
    ).expect(201);

    const created = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopB.id,
            reason: "Closer stop",
        },
        parent,
    ).expect(201);

    // Version conflict guard works
    const stale = await post(
        `/api/stop-change-requests/${created.body.id}/approve`,
        { reviewNote: "Approved", expectedTripDataVersion: 99 },
        admin,
    ).expect(409);
    expect(stale.body.code).toBe("TRIP_VERSION_CONFLICT");

    // Approve Path A
    const approved = await post(
        `/api/stop-change-requests/${created.body.id}/approve`,
        { reviewNote: "Approved for Stop B", expectedTripDataVersion: 1 },
        admin,
    ).expect(200);
    expect(approved.body).toMatchObject({
        status: "APPROVED",
        reviewNote: "Approved for Stop B",
        tripId: trip.id,
    });
    expect(approved.body.appliedAt).toBeTruthy();

    // Driver manifest immediately shows studentA at Stop B and sibling still at Stop A
    const manifest = await get(
        `/api/bus-trips/${trip.id}/passengers`,
        driver,
    ).expect(200);
    expect(manifest.body.trip.dataVersion).toBe(2);
    const passengerA = manifest.body.passengers.find(
        (p: { student: { id: string } }) => p.student.id === fx.studentA.id,
    );
    const passengerSibling = manifest.body.passengers.find(
        (p: { student: { id: string } }) => p.student.id === student2.id,
    );
    expect(passengerA.stop.id).toBe(stopB.id);
    expect(passengerA.versionNo).toBe(2);
    expect(passengerSibling.stop.id).toBe(fx.stopA.id);
    expect(passengerSibling.versionNo).toBe(1);

    // Driver starts the PLANNED trip with applied stop change -> succeeds and preserves Stop B!
    const started = await post(
        `/api/bus-trips/${trip.id}/start`,
        { expectedDataVersion: 2, sourceDeviceKey: "driver-phone-1" },
        driver,
    ).expect(200);
    expect(started.body.trip.status).toBe("OPEN");

    const openManifest = await get(
        `/api/bus-trips/${trip.id}/passengers`,
        driver,
    ).expect(200);
    const openA = openManifest.body.passengers.find(
        (p: { student: { id: string } }) => p.student.id === fx.studentA.id,
    );
    expect(openA.stop.id).toBe(stopB.id);

    // Driver sees the STOP_CHANGE_APPROVED notification while actively assigned to the trip
    const driverInbox = await get("/api/notifications", driver).expect(200);
    expect(
        driverInbox.body.data.some(
            (n: { eventKind: string; requestId: string }) =>
                n.eventKind === "STOP_CHANGE_APPROVED" &&
                n.requestId === created.body.id,
        ),
    ).toBe(true);

    // Driver can BOARD and ALIGHT studentA at Stop B and complete the trip
    const board = await post(
        `/api/bus-trips/${trip.id}/attendance/manual`,
        {
            operationKey: randomUUID(),
            tripPassengerId: openA.id,
            expectedAssignmentId: started.body.assignment.id,
            eventKind: "BOARD",
            occurredAt: new Date().toISOString(),
            reason: "Boarded at approved Stop B",
            tripStopId: openA.tripStopId,
        },
        driver,
    ).expect(200);
    expect(board.body.attendanceStatus).toBe("ON_BOARD");

    await new Promise((resolve) => setTimeout(resolve, 10));
    const alight = await post(
        `/api/bus-trips/${trip.id}/attendance/manual`,
        {
            operationKey: randomUUID(),
            tripPassengerId: openA.id,
            expectedAssignmentId: started.body.assignment.id,
            eventKind: "ALIGHT",
            occurredAt: new Date().toISOString(),
            reason: "Alighted at school",
        },
        driver,
    ).expect(200);
    expect(alight.body.attendanceStatus).toBe("ALIGHTED");

    await post(
        `/api/bus-trips/${trip.id}/complete`,
        {
            expectedDataVersion: alight.body.dataVersion,
            expectedAssignmentId: started.body.assignment.id,
            vehicleCheckConfirmed: true,
        },
        driver,
    ).expect(200);

    // Verify in-app notifications include requestId for parent
    const parentInbox = await get("/api/notifications", parent).expect(200);
    expect(
        parentInbox.body.data.some(
            (n: { eventKind: string; requestId: string }) =>
                n.eventKind === "STOP_CHANGE_APPROVED" &&
                n.requestId === created.body.id,
        ),
    ).toBe(true);

    // Verify Expo push worker dispatches PII-free payload for stop-change notifications
    const fetchMock = vi.fn().mockResolvedValue(
        new Response(
            JSON.stringify({
                data: { status: "ok", id: "expo-sc-ticket" },
            }),
            { status: 200 },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    await dispatchNotifications();
    expect(fetchMock).toHaveBeenCalled();
    const pushPayload = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(pushPayload).toEqual({
        to: "ExpoPushToken[stop-change-token]",
        title: "GuardianWay",
        body: "You have a transport update. Open your notifications.",
        data: { screen: "notifications" },
        sound: "default",
    });
    expect(JSON.stringify(pushPayload)).not.toContain("Closer stop");

    // Verify PII-minimized AuditLog entries
    const audits = await prisma.auditLog.findMany({
        where: { subjectReference: created.body.id },
        orderBy: { createdAt: "asc" },
    });
    expect(audits.map((a) => a.action)).toEqual([
        "stop_change.submitted",
        "stop_change.approved",
    ]);
    expect(JSON.stringify(audits)).not.toContain("Closer stop");
    expect(JSON.stringify(audits)).not.toContain("Approved for Stop B");
});

it("approves Path B (inserting an ad-hoc TripStop), enforces policy/ordering, preserves through time shift and trip start", async () => {
    const built = await buildDriverTrip(app, fx, admin, parent, { count: 2 });
    const stopC = await createStop("STOP_ADHOC", { name: "Ad-hoc Stop C" });

    const created = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopC.id,
        },
        parent,
    ).expect(201);

    // Approving without newTripStop or targetTripId fails with 409 STOP_CHANGE_STOP_NOT_ON_TRIP
    const missingOption = await post(
        `/api/stop-change-requests/${created.body.id}/approve`,
        { reviewNote: "Forgot stop details" },
        admin,
    ).expect(409);
    expect(missingOption.body.code).toBe("STOP_CHANGE_STOP_NOT_ON_TRIP");

    // Out-of-order plannedAt rejected with 400
    await post(
        `/api/stop-change-requests/${created.body.id}/approve`,
        {
            reviewNote: "Bad time",
            newTripStop: {
                sequenceNo: 2,
                plannedAt: "2026-09-08T06:50:00+07:00",
            },
        },
        admin,
    ).expect(400);

    // Valid Path B approval inserts Stop C at sequenceNo 2 (07:15+07:00) before School Terminal (07:30+07:00)
    await post(
        `/api/stop-change-requests/${created.body.id}/approve`,
        {
            reviewNote: "Added Stop C before school",
            newTripStop: {
                sequenceNo: 2,
                plannedAt: "2026-09-08T07:15:00+07:00",
            },
        },
        admin,
    ).expect(200);

    const tripDetail = await get(
        `/api/bus-trips/${built.trip.id}`,
        admin,
    ).expect(200);
    expect(tripDetail.body.dataVersion).toBe(2);
    expect(
        tripDetail.body.stops.map(
            (s: { stopId: string; sequenceNo: number }) => ({
                stopId: s.stopId,
                sequenceNo: s.sequenceNo,
            }),
        ),
    ).toEqual([
        { stopId: fx.stopA.id, sequenceNo: 1 },
        { stopId: stopC.id, sequenceNo: 2 },
        {
            stopId: built.trip.stops[1].stopId,
            sequenceNo: 3,
        },
    ]);

    // Shift plannedStartTime by 5 minutes (06:45 -> 06:40) -> preserves stopChangeRequestId & changeRequestId
    const shifted = await request(app)
        .patch(`/api/bus-trips/${built.trip.id}`)
        .set("Cookie", admin)
        .send({ expectedDataVersion: 2, plannedStartTime: "06:40" })
        .expect(200);
    expect(shifted.body.dataVersion).toBe(3);

    // Trip starts cleanly preserving Stop C for studentA
    await post(
        `/api/bus-trips/${built.trip.id}/start`,
        { expectedDataVersion: 3, sourceDeviceKey: "driver-phone-b" },
        driver,
    ).expect(200);
    const openManifest = await get(
        `/api/bus-trips/${built.trip.id}/passengers`,
        driver,
    ).expect(200);
    expect(
        openManifest.body.passengers.find(
            (p: { student: { id: string } }) => p.student.id === fx.studentA.id,
        ).stop.id,
    ).toBe(stopC.id);
});

async function approveCrossTripMove(rescheduleBeforeApproval = false) {
    await prisma.schoolPolicyVersion.update({
        where: { id: fx.resourcesA.policy.id },
        data: { dropoffDepartureTime: new Date("1970-01-01T15:00Z") },
    });
    const stopB = await createStop("STOP_R2", { name: "Route 2 Stop" });
    const terminal = await createStop("TERM_R2", {
        name: "School Terminal",
        kind: "SCHOOL",
    });
    const bus2 = (
        await post(
            "/api/buses",
            {
                code: "BUS-R2",
                plateNumber: "51B-22222",
                studentCapacity: 1,
                status: "AVAILABLE",
            },
            admin,
        ).expect(201)
    ).body;
    const driver2 = await replacementDriver(app, fx.schoolA.id);

    const draft = await post(
        "/api/route-plans",
        {
            referenceDate: serviceDate,
            direction: "PICKUP",
            policyVersionId: fx.resourcesA.policy.id,
            effectiveFrom: "2026-09-01",
            effectiveTo: "2026-12-31",
            routes: [
                {
                    routeCode: "R1",
                    label: "Route 1",
                    vehicleId: fx.busA.id,
                    distanceMetres: 10000,
                    durationSeconds: 3600,
                    stops: [
                        { stopId: fx.stopA.id, plannedTime: "07:00" },
                        { stopId: terminal.id, plannedTime: "07:30" },
                    ],
                },
                {
                    routeCode: "R2",
                    label: "Route 2",
                    vehicleId: bus2.id,
                    distanceMetres: 10000,
                    durationSeconds: 3600,
                    stops: [
                        { stopId: stopB.id, plannedTime: "07:00" },
                        { stopId: terminal.id, plannedTime: "07:30" },
                    ],
                },
            ],
        },
        admin,
    ).expect(201);
    const plan = planSchema.parse(
        (
            await post(
                `/api/route-plans/${draft.body.id}/approve`,
                { approvalToken: draft.body.approvalToken },
                admin,
            ).expect(200)
        ).body,
    );
    const [route1, route2] = plan.routes;

    // Assign studentA to Route 1 (Stop A) and student2 to Route 2 (Stop B, filling capacity 1)
    const student2 = (
        await post(
            "/api/students",
            { studentCode: "HS-R2", fullName: "Student R2", status: "ACTIVE" },
            admin,
        ).expect(201)
    ).body;
    for (const [sid, stopId, route] of [
        [fx.studentA.id, fx.stopA.id, route1!],
        [student2.id, stopB.id, route2!],
    ] as const) {
        await post(
            `/api/students/${sid}/guardians`,
            {
                guardianAccountId: fx.parentA.id,
                relationshipLabel: "Parent",
                canTrack: true,
                canRequest: true,
            },
            admin,
        ).expect(201);
        const reg = await post(
            "/api/service-registrations",
            {
                studentId: sid,
                days: [
                    {
                        serviceDate,
                        direction: "PICKUP",
                        requestedStopId: stopId,
                    },
                ],
            },
            parent,
        ).expect(201);
        const approved = registrationSchema.parse(
            (
                await post(
                    `/api/service-registrations/${reg.body.id}/approve`,
                    {
                        assignments: [
                            {
                                registrationDayId: reg.body.days[0].id,
                                approvedStopId: stopId,
                            },
                        ],
                    },
                    admin,
                ).expect(200)
            ).body,
        );
        const plannedStop = route.stops.find((s) => s.stopId === stopId)!;
        await request(app)
            .put(
                `/api/route-plans/${plan.id}/passenger-assignments/${approved.days[0]!.id}`,
            )
            .set("Cookie", admin)
            .send({
                expectedAssignmentId: null,
                target: { routeId: route.id, plannedStopId: plannedStop.id },
            })
            .expect(200);
    }

    const sched1 = scheduleSchema.parse(
        (
            await post(
                "/api/recurring-schedules",
                {
                    routeId: route1!.id,
                    effectiveFrom: "2026-09-01",
                    effectiveTo: "2026-12-31",
                    weekdays: [1, 2, 3, 4, 5, 6, 7],
                    plannedStartTime: "06:45",
                    defaultVehicleId: fx.busA.id,
                    defaultDriverId: fx.resourcesA.driver.id,
                },
                admin,
            ).expect(201)
        ).body,
    );
    const sched2 = scheduleSchema.parse(
        (
            await post(
                "/api/recurring-schedules",
                {
                    routeId: route2!.id,
                    effectiveFrom: "2026-09-01",
                    effectiveTo: "2026-12-31",
                    weekdays: [1, 2, 3, 4, 5, 6, 7],
                    plannedStartTime: "06:45",
                    defaultVehicleId: bus2.id,
                    defaultDriverId: driver2.profile.id,
                },
                admin,
            ).expect(201)
        ).body,
    );
    await post(
        `/api/recurring-schedules/${sched1.id}/activate`,
        {},
        admin,
    ).expect(200);
    await post(
        `/api/recurring-schedules/${sched2.id}/activate`,
        {},
        admin,
    ).expect(200);
    const trip1 = (
        await post(
            "/api/bus-trips",
            { scheduleId: sched1.id, serviceDate },
            admin,
        ).expect(201)
    ).body;
    const trip2 = (
        await post(
            "/api/bus-trips",
            { scheduleId: sched2.id, serviceDate },
            admin,
        ).expect(201)
    ).body;

    const created = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopB.id,
        },
        parent,
    ).expect(201);

    // Coordinator detail lists trip2 as candidateTrip with hasCapacity: false
    const detailFull = await get(
        `/api/stop-change-requests/${created.body.id}`,
        admin,
    ).expect(200);
    expect(detailFull.body.coordinator.candidateTrips).toEqual([
        expect.objectContaining({
            id: trip2.id,
            currentPassengerCount: 1,
            effectiveCapacity: 1,
            hasCapacity: false,
        }),
    ]);

    // Attempting cross-trip move onto full bus2 returns 409 MANIFEST_CAPACITY_EXCEEDED
    const fullErr = await post(
        `/api/stop-change-requests/${created.body.id}/approve`,
        { reviewNote: "Try moving", targetTripId: trip2.id },
        admin,
    ).expect(409);
    expect(fullErr.body.code).toBe("MANIFEST_CAPACITY_EXCEEDED");

    // Upgrade bus2 capacity (and route2 snapshot) so cross-trip move fits
    await prisma.vehicle.update({
        where: { id: bus2.id },
        data: { studentCapacity: 10 },
    });
    await prisma.plannedRoute.update({
        where: { id: route2!.id },
        data: { capacitySnapshot: 10 },
    });

    const approval = {
        reviewNote: "Moved to Route 2",
        targetTripId: trip2.id,
        expectedTripDataVersion: trip1.dataVersion,
        expectedTargetTripDataVersion: trip2.dataVersion,
    };
    if (rescheduleBeforeApproval) {
        const shifted = await request(app)
            .patch(`/api/bus-trips/${trip2.id}`)
            .set("Cookie", admin)
            .send({
                expectedDataVersion: trip2.dataVersion,
                plannedStartTime: "06:40",
            })
            .expect(200);
        const blocked = await post(
            `/api/stop-change-requests/${created.body.id}/approve`,
            approval,
            admin,
        ).expect(409);
        expect(blocked.body.code).toBe("TRIP_VERSION_CONFLICT");
        const refreshed = await get(
            `/api/stop-change-requests/${created.body.id}`,
            admin,
        ).expect(200);
        expect(refreshed.body.status).toBe("PENDING");
        expect(refreshed.body.tripId).toBe(trip1.id);
        expect(refreshed.body.coordinator.trip.dataVersion).toBe(
            trip1.dataVersion,
        );
        expect(refreshed.body.coordinator.candidateTrips[0]).toMatchObject({
            id: trip2.id,
            dataVersion: shifted.body.dataVersion,
        });
        expect(refreshed.body.coordinator.candidateTrips[0].plannedAt).not.toBe(
            detailFull.body.coordinator.candidateTrips[0].plannedAt,
        );
        approval.expectedTargetTripDataVersion = shifted.body.dataVersion;
    }
    const approved = await post(
        `/api/stop-change-requests/${created.body.id}/approve`,
        approval,
        admin,
    ).expect(200);
    expect(approved.body.tripId).toBe(trip2.id);

    return {
        trip1,
        trip2,
        stopB,
        driver2,
        route1: route1!,
        student2,
        requestId: created.body.id,
    };
}

it("requires renewed review when the receiving trip schedule changes", async () => {
    await approveCrossTripMove(true);
});

it("approves Path C (cross-trip move via targetTripId), enforces capacity, preserves move on both trip starts, and notifies both drivers", async () => {
    const { trip1, trip2, stopB, driver2 } = await approveCrossTripMove();
    // Both trips start cleanly: trip1 no longer has studentA, trip2 has studentA at stopB
    await post(
        `/api/bus-trips/${trip1.id}/start`,
        { expectedDataVersion: 2, sourceDeviceKey: "driver-1-dev" },
        driver,
    ).expect(200);
    await post(
        `/api/bus-trips/${trip2.id}/start`,
        { expectedDataVersion: 2, sourceDeviceKey: "driver-2-dev" },
        driver2.cookies,
    ).expect(200);

    const m1 = await get(
        `/api/bus-trips/${trip1.id}/passengers`,
        driver,
    ).expect(200);
    const m2 = await get(
        `/api/bus-trips/${trip2.id}/passengers`,
        driver2.cookies,
    ).expect(200);
    expect(m1.body.passengers).toHaveLength(0);
    expect(
        m2.body.passengers.find(
            (p: { student: { id: string } }) => p.student.id === fx.studentA.id,
        ).stop.id,
    ).toBe(stopB.id);

    // Both drivers received their respective trip-scoped notifications
    const driver1Inbox = await get("/api/notifications", driver).expect(200);
    const driver2Inbox = await get(
        "/api/notifications",
        driver2.cookies,
    ).expect(200);
    expect(
        driver1Inbox.body.data.some(
            (n: { eventKind: string; tripId: string }) =>
                n.eventKind === "STOP_CHANGE_APPROVED" && n.tripId === trip1.id,
        ),
    ).toBe(true);
    expect(
        driver2Inbox.body.data.some(
            (n: { eventKind: string; tripId: string }) =>
                n.eventKind === "STOP_CHANGE_APPROVED" && n.tripId === trip2.id,
        ),
    ).toBe(true);
});

it("handles concurrent coordinator review and post-start stale rejection", async () => {
    const { trip, stopB, student2 } = await buildTwoStopTrip();

    const created = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopB.id,
        },
        parent,
    ).expect(201);

    // Race two concurrent coordinator decisions on the same PENDING request
    const [r1, r2] = await Promise.all([
        post(
            `/api/stop-change-requests/${created.body.id}/approve`,
            { reviewNote: "Coordinator 1 approves" },
            admin,
        ),
        post(
            `/api/stop-change-requests/${created.body.id}/reject`,
            { reviewNote: "Coordinator 2 rejects" },
            admin,
        ),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);

    // Submit a PENDING stop change for student2, then start the trip
    const pending2 = await post(
        "/api/stop-change-requests",
        {
            studentId: student2.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopB.id,
        },
        parent,
    ).expect(201);
    const currentTrip = (
        await get(`/api/bus-trips/${trip.id}`, admin).expect(200)
    ).body;
    await post(
        `/api/bus-trips/${trip.id}/start`,
        {
            expectedDataVersion: currentTrip.dataVersion,
            sourceDeviceKey: "driver-phone-stale",
        },
        driver,
    ).expect(200);

    // Approving after trip start returns 409 STOP_CHANGE_TRIP_NOT_PLANNED
    const lateApprove = await post(
        `/api/stop-change-requests/${pending2.body.id}/approve`,
        { reviewNote: "Too late" },
        admin,
    ).expect(409);
    expect(lateApprove.body.code).toBe("STOP_CHANGE_TRIP_NOT_PLANNED");

    // Rejecting the stale PENDING request after trip start succeeds cleanly
    const lateReject = await post(
        `/api/stop-change-requests/${pending2.body.id}/reject`,
        { reviewNote: "Trip already departed" },
        admin,
    ).expect(200);
    expect(lateReject.body.status).toBe("REJECTED");
});

it("allows pre-trip absence after an approved stop change and blocks subsequent stop changes for absent students", async () => {
    const { stopB } = await buildTwoStopTrip();

    const created = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopB.id,
        },
        parent,
    ).expect(201);

    await post(
        `/api/stop-change-requests/${created.body.id}/approve`,
        { reviewNote: "Approved for Stop B" },
        admin,
    ).expect(200);

    const absence = await post(
        "/api/absence-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            reason: "Child woke up sick",
        },
        parent,
    ).expect(201);
    expect(absence.body.status).toBe("APPLIED");

    // Now studentA is ABSENT_APPROVED, so another stop-change request is blocked with 409 STOP_CHANGE_STUDENT_ABSENT
    const blocked = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: fx.stopA.id,
        },
        parent,
    ).expect(409);
    expect(blocked.body.code).toBe("STOP_CHANGE_STUDENT_ABSENT");
});

it("recovers identical pending retries after trip start or cutoff, gates approvals via STOP_CHANGE_APPROVALS_ENABLED, and documents 200+201 in OpenAPI", async () => {
    const { trip, stopB } = await buildTwoStopTrip();

    // OpenAPI documents both 200 and 201 for POST /api/stop-change-requests
    const spec = (await get("/api/openapi.json", admin).expect(200)).body;
    const responses = spec.paths["/api/stop-change-requests"].post.responses;
    expect(responses["200"].content["application/json"].schema).toEqual(
        responses["201"].content["application/json"].schema,
    );

    const created = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopB.id,
        },
        parent,
    ).expect(201);

    // Disabled rollout flag returns 503 on approve while reads and reject remain available
    process.env.STOP_CHANGE_APPROVALS_ENABLED = "false";
    await post(
        `/api/stop-change-requests/${created.body.id}/approve`,
        { reviewNote: "Should be gated" },
        admin,
    ).expect(503);
    process.env.STOP_CHANGE_APPROVALS_ENABLED = "true";

    // Identical retry still recovers 200 even after cutoff passes AND after trip starts
    process.env.STOP_CHANGE_CUTOFF_MINUTES = "999999";
    const cutoffRetry = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopB.id,
        },
        parent,
    ).expect(200);
    expect(cutoffRetry.body.id).toBe(created.body.id);
    delete process.env.STOP_CHANGE_CUTOFF_MINUTES;

    await post(
        `/api/bus-trips/${trip.id}/start`,
        { expectedDataVersion: 1, sourceDeviceKey: "driver-retry-test" },
        driver,
    ).expect(200);
    const postStartRetry = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopB.id,
        },
        parent,
    ).expect(200);
    expect(postStartRetry.body.id).toBe(created.body.id);
});

it("enforces school endpoint position and vehicle/driver availability on Path B insertions", async () => {
    // PICKUP: reject insertion after SCHOOL stop
    await buildDriverTrip(app, fx, admin, parent, {
        direction: "PICKUP",
    });
    const extraPickupStop = await createStop("PICK_AFTER_SCHOOL");
    const pickupReq = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: extraPickupStop.id,
        },
        parent,
    ).expect(201);
    await post(
        `/api/stop-change-requests/${pickupReq.body.id}/approve`,
        {
            reviewNote: "Try after school",
            newTripStop: {
                sequenceNo: 3,
                plannedAt: "2026-09-08T07:40:00+07:00",
            },
        },
        admin,
    ).expect(400);

    // DROPOFF: reject insertion before SCHOOL stop AND reject append overlapping another trip
    fx = await resetAndSeed();
    [admin, parent, driver] = await Promise.all([
        loginAs(app, fx.adminA.email),
        loginAs(app, fx.parentA.email),
        loginAs(app, fx.driverA.email),
    ]);
    const dropBuilt = await buildDriverTrip(app, fx, admin, parent, {
        direction: "DROPOFF",
    });
    const extraDropStop = await createStop("DROP_EXTRA");
    const dropReq = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "DROPOFF",
            requestedStopId: extraDropStop.id,
        },
        parent,
    ).expect(201);

    // Inserting at sequenceNo=1 (before SCHOOL stop on DROPOFF) -> 400
    await post(
        `/api/stop-change-requests/${dropReq.body.id}/approve`,
        {
            reviewNote: "Before school invalid",
            newTripStop: {
                sequenceNo: 1,
                plannedAt: "2026-09-08T15:00:00+07:00",
            },
        },
        admin,
    ).expect(400);

    // Create a second non-overlapping trip for the same vehicle/driver at 16:00-16:30
    const terminal2 = await createStop("SCHOOL_D2", { kind: "SCHOOL" });
    const draft2 = await post(
        "/api/route-plans",
        {
            referenceDate: serviceDate,
            direction: "DROPOFF",
            policyVersionId: fx.resourcesA.policy.id,
            effectiveFrom: "2026-09-01",
            effectiveTo: "2026-12-31",
            routes: [
                {
                    routeCode: "R-LATE",
                    label: "Late dropoff route",
                    vehicleId: fx.busA.id,
                    distanceMetres: 8000,
                    durationSeconds: 1800,
                    stops: [
                        { stopId: terminal2.id, plannedTime: "16:00" },
                        { stopId: fx.stopA.id, plannedTime: "16:30" },
                    ],
                },
            ],
        },
        admin,
    ).expect(201);
    const plan2 = planSchema.parse(
        (
            await post(
                `/api/route-plans/${draft2.body.id}/approve`,
                { approvalToken: draft2.body.approvalToken },
                admin,
            ).expect(200)
        ).body,
    );
    const sched2 = scheduleSchema.parse(
        (
            await post(
                "/api/recurring-schedules",
                {
                    routeId: plan2.routes[0]!.id,
                    effectiveFrom: "2026-09-01",
                    effectiveTo: "2026-12-31",
                    weekdays: [1, 2, 3, 4, 5, 6, 7],
                    plannedStartTime: "16:00",
                    defaultVehicleId: fx.busA.id,
                    defaultDriverId: fx.resourcesA.driver.id,
                },
                admin,
            ).expect(201)
        ).body,
    );
    await post(
        `/api/recurring-schedules/${sched2.id}/activate`,
        {},
        admin,
    ).expect(200);
    await post(
        "/api/bus-trips",
        { scheduleId: sched2.id, serviceDate },
        admin,
    ).expect(201);

    // Appending a stop at 16:10 overlaps the 16:00 trip -> 409 availability conflict
    await post(
        `/api/stop-change-requests/${dropReq.body.id}/approve`,
        {
            reviewNote: "Overlaps next trip",
            newTripStop: {
                sequenceNo: 3,
                plannedAt: "2026-09-08T16:10:00+07:00",
            },
        },
        admin,
    ).expect(409);

    // Appending at 15:45 (no overlap) succeeds
    await post(
        `/api/stop-change-requests/${dropReq.body.id}/approve`,
        {
            reviewNote: "Valid dropoff append",
            newTripStop: {
                sequenceNo: 3,
                plannedAt: "2026-09-08T15:45:00+07:00",
            },
        },
        admin,
    ).expect(200);
    expect(dropBuilt.trip.id).toBeTruthy();
});

it("honors cross-trip move during explicit regeneration, accepts pre-trip absence on receiving trip, and releases takeover when receiving trip is cancelled", async () => {
    await prisma.schoolPolicyVersion.update({
        where: { id: fx.resourcesA.policy.id },
        data: { dropoffDepartureTime: new Date("1970-01-01T15:00Z") },
    });
    const stopB = await createStop("STOP_X2", { name: "Cross Route Stop" });
    const terminal = await createStop("TERM_X2", { kind: "SCHOOL" });
    const bus2 = (
        await post(
            "/api/buses",
            {
                code: "BUS-X2",
                plateNumber: "51B-33333",
                studentCapacity: 10,
                status: "AVAILABLE",
            },
            admin,
        ).expect(201)
    ).body;
    const driver2 = await replacementDriver(app, fx.schoolA.id);

    const draft = await post(
        "/api/route-plans",
        {
            referenceDate: serviceDate,
            direction: "PICKUP",
            policyVersionId: fx.resourcesA.policy.id,
            effectiveFrom: "2026-09-01",
            effectiveTo: "2026-12-31",
            routes: [
                {
                    routeCode: "RX1",
                    label: "Cross Source",
                    vehicleId: fx.busA.id,
                    distanceMetres: 10000,
                    durationSeconds: 3600,
                    stops: [
                        { stopId: fx.stopA.id, plannedTime: "07:00" },
                        { stopId: terminal.id, plannedTime: "07:30" },
                    ],
                },
                {
                    routeCode: "RX2",
                    label: "Cross Target",
                    vehicleId: bus2.id,
                    distanceMetres: 10000,
                    durationSeconds: 3600,
                    stops: [
                        { stopId: stopB.id, plannedTime: "07:00" },
                        { stopId: terminal.id, plannedTime: "07:30" },
                    ],
                },
            ],
        },
        admin,
    ).expect(201);
    const plan = planSchema.parse(
        (
            await post(
                `/api/route-plans/${draft.body.id}/approve`,
                { approvalToken: draft.body.approvalToken },
                admin,
            ).expect(200)
        ).body,
    );
    const [route1, route2] = plan.routes;

    await post(
        `/api/students/${fx.studentA.id}/guardians`,
        {
            guardianAccountId: fx.parentA.id,
            relationshipLabel: "Parent",
            canTrack: true,
            canRequest: true,
        },
        admin,
    ).expect(201);
    const reg = await post(
        "/api/service-registrations",
        {
            studentId: fx.studentA.id,
            days: [
                {
                    serviceDate,
                    direction: "PICKUP",
                    requestedStopId: fx.stopA.id,
                },
            ],
        },
        parent,
    ).expect(201);
    const approvedReg = registrationSchema.parse(
        (
            await post(
                `/api/service-registrations/${reg.body.id}/approve`,
                {
                    assignments: [
                        {
                            registrationDayId: reg.body.days[0].id,
                            approvedStopId: fx.stopA.id,
                        },
                    ],
                },
                admin,
            ).expect(200)
        ).body,
    );
    const plannedStop1 = route1!.stops.find((s) => s.stopId === fx.stopA.id)!;
    await request(app)
        .put(
            `/api/route-plans/${plan.id}/passenger-assignments/${approvedReg.days[0]!.id}`,
        )
        .set("Cookie", admin)
        .send({
            expectedAssignmentId: null,
            target: { routeId: route1!.id, plannedStopId: plannedStop1.id },
        })
        .expect(200);

    const sched1 = scheduleSchema.parse(
        (
            await post(
                "/api/recurring-schedules",
                {
                    routeId: route1!.id,
                    effectiveFrom: "2026-09-01",
                    effectiveTo: "2026-12-31",
                    weekdays: [1, 2, 3, 4, 5, 6, 7],
                    plannedStartTime: "06:45",
                    defaultVehicleId: fx.busA.id,
                    defaultDriverId: fx.resourcesA.driver.id,
                },
                admin,
            ).expect(201)
        ).body,
    );
    const sched2 = scheduleSchema.parse(
        (
            await post(
                "/api/recurring-schedules",
                {
                    routeId: route2!.id,
                    effectiveFrom: "2026-09-01",
                    effectiveTo: "2026-12-31",
                    weekdays: [1, 2, 3, 4, 5, 6, 7],
                    plannedStartTime: "06:45",
                    defaultVehicleId: bus2.id,
                    defaultDriverId: driver2.profile.id,
                },
                admin,
            ).expect(201)
        ).body,
    );
    await post(
        `/api/recurring-schedules/${sched1.id}/activate`,
        {},
        admin,
    ).expect(200);
    await post(
        `/api/recurring-schedules/${sched2.id}/activate`,
        {},
        admin,
    ).expect(200);
    const trip1 = (
        await post(
            "/api/bus-trips",
            { scheduleId: sched1.id, serviceDate },
            admin,
        ).expect(201)
    ).body;
    const trip2 = (
        await post(
            "/api/bus-trips",
            { scheduleId: sched2.id, serviceDate },
            admin,
        ).expect(201)
    ).body;

    // Move studentA from trip1 to trip2
    const moveReq = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopB.id,
        },
        parent,
    ).expect(201);
    await post(
        `/api/stop-change-requests/${moveReq.body.id}/approve`,
        { reviewNote: "Move to RX2", targetTripId: trip2.id },
        admin,
    ).expect(200);

    // Explicit regeneration on source trip1 must NOT restore studentA while trip2 is active
    const regenWhileActive = await post(
        `/api/bus-trips/${trip1.id}/passengers/regenerate`,
        { expectedDataVersion: 2 },
        admin,
    ).expect(200);
    expect(regenWhileActive.body.passengers).toHaveLength(0);

    // Pre-trip absence on receiving trip2 succeeds even though plannedPassengerId is null
    const absenceOnTarget = await post(
        "/api/absence-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            tripId: trip2.id,
            reason: "Sick after cross-trip move",
        },
        parent,
    ).expect(201);
    expect(absenceOnTarget.body).toMatchObject({
        tripId: trip2.id,
        status: "APPLIED",
    });

    // Cancellation restores the student in the same transaction.
    await post(
        `/api/bus-trips/${trip2.id}/cancel`,
        { expectedDataVersion: 3, reason: "Bus 2 mechanical issue" },
        admin,
    ).expect(200);
    const recovered = await get(
        `/api/bus-trips/${trip1.id}/passengers`,
        admin,
    ).expect(200);
    expect(recovered.body.trip.dataVersion).toBe(3);
    const cancelledManifest = await get(
        `/api/bus-trips/${trip2.id}/passengers`,
        admin,
    ).expect(200);
    expect(cancelledManifest.body.passengers[0]).toMatchObject({
        student: { id: fx.studentA.id },
        disposition: "ABSENT_APPROVED",
    });
    expect(recovered.body.passengers).toHaveLength(1);
    expect(recovered.body.passengers[0]).toMatchObject({
        student: { id: fx.studentA.id },
        stop: { id: fx.stopA.id },
        disposition: "EXPECTED",
    });

    // After restoring onto source trip1, arranging a new absence with explicit source tripId succeeds pre-trip
    const replacementAbsence = await post(
        "/api/absence-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            tripId: trip1.id,
            reason: "Still sick after Route 2 cancelled",
        },
        parent,
    ).expect(201);
    expect(replacementAbsence.body).toMatchObject({
        tripId: trip1.id,
        status: "APPLIED",
    });
});

it("restores a cancelled cross-trip move on driver start even when another pre-trip overlay exists, and refreshes stale same-trip overlay allocation IDs", async () => {
    await prisma.schoolPolicyVersion.update({
        where: { id: fx.resourcesA.policy.id },
        data: { dropoffDepartureTime: new Date("1970-01-01T15:00Z") },
    });
    const stopB = await createStop("STOP_REC2", { name: "Recovery Stop B" });
    const terminal = await createStop("TERM_REC2", { kind: "SCHOOL" });
    const bus2 = (
        await post(
            "/api/buses",
            {
                code: "BUS-REC2",
                plateNumber: "51B-44444",
                studentCapacity: 10,
                status: "AVAILABLE",
            },
            admin,
        ).expect(201)
    ).body;
    const driver2 = await replacementDriver(app, fx.schoolA.id);

    const draft = await post(
        "/api/route-plans",
        {
            referenceDate: serviceDate,
            direction: "PICKUP",
            policyVersionId: fx.resourcesA.policy.id,
            effectiveFrom: "2026-09-01",
            effectiveTo: "2026-12-31",
            routes: [
                {
                    routeCode: "RREC1",
                    label: "Recovery Source",
                    vehicleId: fx.busA.id,
                    distanceMetres: 10000,
                    durationSeconds: 3600,
                    stops: [
                        { stopId: fx.stopA.id, plannedTime: "06:55" },
                        { stopId: stopB.id, plannedTime: "07:05" },
                        { stopId: terminal.id, plannedTime: "07:30" },
                    ],
                },
                {
                    routeCode: "RREC2",
                    label: "Recovery Target",
                    vehicleId: bus2.id,
                    distanceMetres: 10000,
                    durationSeconds: 3600,
                    stops: [
                        { stopId: stopB.id, plannedTime: "07:00" },
                        { stopId: terminal.id, plannedTime: "07:30" },
                    ],
                },
            ],
        },
        admin,
    ).expect(201);
    const plan = planSchema.parse(
        (
            await post(
                `/api/route-plans/${draft.body.id}/approve`,
                { approvalToken: draft.body.approvalToken },
                admin,
            ).expect(200)
        ).body,
    );
    const [route1, route2] = plan.routes;
    const student2 = (
        await post(
            "/api/students",
            {
                studentCode: "HS-REC2",
                fullName: "Student Rec 2",
                status: "ACTIVE",
            },
            admin,
        ).expect(201)
    ).body;
    const dayIds: Record<string, { dayId: string; assignmentId: string }> = {};
    const plannedStopA = route1!.stops.find((s) => s.stopId === fx.stopA.id)!;
    for (const sid of [fx.studentA.id, student2.id]) {
        await post(
            `/api/students/${sid}/guardians`,
            {
                guardianAccountId: fx.parentA.id,
                relationshipLabel: "Parent",
                canTrack: true,
                canRequest: true,
            },
            admin,
        ).expect(201);
        const reg = await post(
            "/api/service-registrations",
            {
                studentId: sid,
                days: [
                    {
                        serviceDate,
                        direction: "PICKUP",
                        requestedStopId: fx.stopA.id,
                    },
                ],
            },
            parent,
        ).expect(201);
        const approvedReg = registrationSchema.parse(
            (
                await post(
                    `/api/service-registrations/${reg.body.id}/approve`,
                    {
                        assignments: [
                            {
                                registrationDayId: reg.body.days[0].id,
                                approvedStopId: fx.stopA.id,
                            },
                        ],
                    },
                    admin,
                ).expect(200)
            ).body,
        );
        const assigned = await request(app)
            .put(
                `/api/route-plans/${plan.id}/passenger-assignments/${approvedReg.days[0]!.id}`,
            )
            .set("Cookie", admin)
            .send({
                expectedAssignmentId: null,
                target: { routeId: route1!.id, plannedStopId: plannedStopA.id },
            })
            .expect(200);
        dayIds[sid] = {
            dayId: approvedReg.days[0]!.id,
            assignmentId: assigned.body.assignment.id,
        };
    }

    const sched1 = scheduleSchema.parse(
        (
            await post(
                "/api/recurring-schedules",
                {
                    routeId: route1!.id,
                    effectiveFrom: "2026-09-01",
                    effectiveTo: "2026-12-31",
                    weekdays: [1, 2, 3, 4, 5, 6, 7],
                    plannedStartTime: "06:45",
                    defaultVehicleId: fx.busA.id,
                    defaultDriverId: fx.resourcesA.driver.id,
                },
                admin,
            ).expect(201)
        ).body,
    );
    const sched2 = scheduleSchema.parse(
        (
            await post(
                "/api/recurring-schedules",
                {
                    routeId: route2!.id,
                    effectiveFrom: "2026-09-01",
                    effectiveTo: "2026-12-31",
                    weekdays: [1, 2, 3, 4, 5, 6, 7],
                    plannedStartTime: "06:45",
                    defaultVehicleId: bus2.id,
                    defaultDriverId: driver2.profile.id,
                },
                admin,
            ).expect(201)
        ).body,
    );
    await post(
        `/api/recurring-schedules/${sched1.id}/activate`,
        {},
        admin,
    ).expect(200);
    await post(
        `/api/recurring-schedules/${sched2.id}/activate`,
        {},
        admin,
    ).expect(200);
    const trip1 = (
        await post(
            "/api/bus-trips",
            { scheduleId: sched1.id, serviceDate },
            admin,
        ).expect(201)
    ).body;
    const trip2 = (
        await post(
            "/api/bus-trips",
            { scheduleId: sched2.id, serviceDate },
            admin,
        ).expect(201)
    ).body;

    // Apply a same-trip stop change for student2 on trip1 (so trip1 has a pre-trip overlay)
    const sameTripReq = await post(
        "/api/stop-change-requests",
        {
            studentId: student2.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopB.id,
        },
        parent,
    ).expect(201);
    await post(
        `/api/stop-change-requests/${sameTripReq.body.id}/approve`,
        { reviewNote: "Same-trip Stop B" },
        admin,
    ).expect(200);

    // End and re-add student2's daily allocation while trip1 is PLANNED -> stale plannedPassengerId
    const s2Day = dayIds[student2.id]!;
    await request(app)
        .put(`/api/route-plans/${plan.id}/passenger-assignments/${s2Day.dayId}`)
        .set("Cookie", admin)
        .send({ expectedAssignmentId: s2Day.assignmentId, target: null })
        .expect(200);
    const readded = await request(app)
        .put(`/api/route-plans/${plan.id}/passenger-assignments/${s2Day.dayId}`)
        .set("Cookie", admin)
        .send({
            expectedAssignmentId: null,
            target: { routeId: route1!.id, plannedStopId: plannedStopA.id },
        })
        .expect(200);
    const freshAssignmentId = readded.body.assignment.id;

    // Driver start rejects starting with a stale allocation reference on student2's overlay
    const staleStart = await post(
        `/api/bus-trips/${trip1.id}/start`,
        { expectedDataVersion: 2, sourceDeviceKey: "drv-stale-overlay" },
        driver,
    ).expect(409);
    expect(staleStart.body.code).toBe("MANIFEST_HAS_OPERATIONAL_CHANGES");

    // Coordinator reconciles with preserveAppliedAbsences: true -> refreshes plannedPassengerId while keeping Stop B!
    const refreshed = await post(
        `/api/bus-trips/${trip1.id}/passengers/regenerate`,
        { expectedDataVersion: 2, preserveAppliedAbsences: true },
        admin,
    ).expect(200);
    const refreshedS2 = refreshed.body.passengers.find(
        (p: { student: { id: string } }) => p.student.id === student2.id,
    );
    expect(refreshedS2.plannedPassengerId).toBe(freshAssignmentId);
    expect(refreshedS2.stop.id).toBe(stopB.id);

    // Pre-trip absence for student2 now succeeds because plannedPassengerId points to the live allocation
    await post(
        "/api/absence-requests",
        {
            studentId: student2.id,
            serviceDate,
            direction: "PICKUP",
            reason: "Sick after allocation refresh",
        },
        parent,
    ).expect(201);

    // Now move studentA cross-trip to trip2, then cancel trip2 while trip1 has student2's pre-trip overlays
    const moveA = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopB.id,
        },
        parent,
    ).expect(201);
    await post(
        `/api/stop-change-requests/${moveA.body.id}/approve`,
        { reviewNote: "Move A to trip2", targetTripId: trip2.id },
        admin,
    ).expect(200);
    await post(
        `/api/bus-trips/${trip2.id}/cancel`,
        { expectedDataVersion: 2, reason: "Trip 2 cancelled" },
        admin,
    ).expect(200);

    // Driver starts trip1 (which still has student2's overlays) -> restores studentA automatically without 409!
    const currentT1 = (
        await get(`/api/bus-trips/${trip1.id}`, admin).expect(200)
    ).body;
    await post(
        `/api/bus-trips/${trip1.id}/start`,
        {
            expectedDataVersion: currentT1.dataVersion,
            sourceDeviceKey: "drv-recover-overlay",
        },
        driver,
    ).expect(200);
    const startedManifest = await get(
        `/api/bus-trips/${trip1.id}/passengers`,
        driver,
    ).expect(200);
    expect(startedManifest.body.passengers).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                student: expect.objectContaining({ id: fx.studentA.id }),
                stop: expect.objectContaining({ id: fx.stopA.id }),
                disposition: "EXPECTED",
            }),
            expect.objectContaining({
                student: expect.objectContaining({ id: student2.id }),
                stop: expect.objectContaining({ id: stopB.id }),
                disposition: "ABSENT_APPROVED",
            }),
        ]),
    );
});

it("preserves both ad-hoc stops and original stopChangeRequestId bindings when a second Path B stop is inserted before the first", async () => {
    const built = await buildDriverTrip(app, fx, admin, parent, { count: 2 });
    const student2Id = built.demands[1]!.studentId;
    const stopC = await createStop("STOP_B1", { name: "Inserted First (C)" });
    const stopD = await createStop("STOP_B2", {
        name: "Inserted Before C (D)",
    });

    const req1 = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopC.id,
        },
        parent,
    ).expect(201);
    await post(
        `/api/stop-change-requests/${req1.body.id}/approve`,
        {
            reviewNote: "Insert C at seq 2",
            newTripStop: {
                sequenceNo: 2,
                plannedAt: "2026-09-08T07:15:00+07:00",
            },
        },
        admin,
    ).expect(200);

    const req2 = await post(
        "/api/stop-change-requests",
        {
            studentId: student2Id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopD.id,
        },
        parent,
    ).expect(201);
    await post(
        `/api/stop-change-requests/${req2.body.id}/approve`,
        {
            reviewNote: "Insert D at seq 2 before C",
            newTripStop: {
                sequenceNo: 2,
                plannedAt: "2026-09-08T07:08:00+07:00",
            },
        },
        admin,
    ).expect(200);

    // Active stops preserve originating changeRequestIds (C retains req1, D has req2)
    const activeStops = await prisma.tripStop.findMany({
        where: { tripId: built.trip.id, effectiveTo: null },
        orderBy: { sequenceNo: "asc" },
    });
    expect(activeStops.map((s) => s.stopId)).toEqual([
        fx.stopA.id,
        stopD.id,
        stopC.id,
        built.trip.stops[1].stopId,
    ]);
    expect(activeStops[1]!.changeRequestId).toBe(req2.body.id);
    expect(activeStops[2]!.changeRequestId).toBe(req1.body.id);

    // Regenerate (preserveAppliedAbsences) and start both succeed and preserve each passenger's original binding
    const tripNow = (
        await get(`/api/bus-trips/${built.trip.id}`, admin).expect(200)
    ).body;
    await post(
        `/api/bus-trips/${built.trip.id}/passengers/regenerate`,
        {
            expectedDataVersion: tripNow.dataVersion,
            preserveAppliedAbsences: true,
        },
        admin,
    ).expect(200);
    await post(
        `/api/bus-trips/${built.trip.id}/start`,
        {
            expectedDataVersion: tripNow.dataVersion,
            sourceDeviceKey: "drv-two-adhoc",
        },
        driver,
    ).expect(200);

    const activePassengers = await prisma.tripPassenger.findMany({
        where: { tripId: built.trip.id, effectiveTo: null },
    });
    expect(
        activePassengers.find((p) => p.studentId === fx.studentA.id),
    ).toMatchObject({
        tripStopId: activeStops[2]!.id,
        stopChangeRequestId: req1.body.id,
    });
    expect(
        activePassengers.find((p) => p.studentId === student2Id),
    ).toMatchObject({
        tripStopId: activeStops[1]!.id,
        stopChangeRequestId: req2.body.id,
    });
});

it("restores a chained cross-trip move onto the intermediate trip when the final receiving trip is cancelled after the original trip has started", async () => {
    await prisma.schoolPolicyVersion.update({
        where: { id: fx.resourcesA.policy.id },
        data: { dropoffDepartureTime: new Date("1970-01-01T15:00Z") },
    });
    const stopB = await createStop("STOP_CH2", { name: "Chain Stop B" });
    const stopC = await createStop("STOP_CH3", { name: "Chain Stop C" });
    const terminal = await createStop("TERM_CH", { kind: "SCHOOL" });
    const bus2 = (
        await post(
            "/api/buses",
            {
                code: "BUS-CH2",
                plateNumber: "51B-55552",
                studentCapacity: 10,
                status: "AVAILABLE",
            },
            admin,
        ).expect(201)
    ).body;
    const bus3 = (
        await post(
            "/api/buses",
            {
                code: "BUS-CH3",
                plateNumber: "51B-55553",
                studentCapacity: 10,
                status: "AVAILABLE",
            },
            admin,
        ).expect(201)
    ).body;
    const driver2 = await replacementDriver(app, fx.schoolA.id);
    const driver3User = await prisma.userAccount.create({
        data: {
            schoolId: fx.schoolA.id,
            email: "driver3@gw.test",
            displayName: "Driver 3",
            role: "DRIVER",
            status: "ACTIVE",
            activatedAt: new Date(),
            passwordHash: fx.driverA.passwordHash,
        },
    });
    const driver3Profile = await prisma.driverProfile.create({
        data: {
            schoolId: fx.schoolA.id,
            accountId: driver3User.id,
            code: "DRV-CH3",
            fullName: "Driver 3",
            phone: "0900000003",
            status: "AVAILABLE",
        },
    });

    const draft = await post(
        "/api/route-plans",
        {
            referenceDate: serviceDate,
            direction: "PICKUP",
            policyVersionId: fx.resourcesA.policy.id,
            effectiveFrom: "2026-09-01",
            effectiveTo: "2026-12-31",
            routes: [
                {
                    routeCode: "RCH1",
                    label: "Chain Route 1",
                    vehicleId: fx.busA.id,
                    distanceMetres: 10000,
                    durationSeconds: 3600,
                    stops: [
                        { stopId: fx.stopA.id, plannedTime: "07:00" },
                        { stopId: terminal.id, plannedTime: "07:30" },
                    ],
                },
                {
                    routeCode: "RCH2",
                    label: "Chain Route 2",
                    vehicleId: bus2.id,
                    distanceMetres: 10000,
                    durationSeconds: 3600,
                    stops: [
                        { stopId: stopB.id, plannedTime: "07:00" },
                        { stopId: terminal.id, plannedTime: "07:30" },
                    ],
                },
                {
                    routeCode: "RCH3",
                    label: "Chain Route 3",
                    vehicleId: bus3.id,
                    distanceMetres: 10000,
                    durationSeconds: 3600,
                    stops: [
                        { stopId: stopC.id, plannedTime: "07:00" },
                        { stopId: terminal.id, plannedTime: "07:30" },
                    ],
                },
            ],
        },
        admin,
    ).expect(201);
    const plan = planSchema.parse(
        (
            await post(
                `/api/route-plans/${draft.body.id}/approve`,
                { approvalToken: draft.body.approvalToken },
                admin,
            ).expect(200)
        ).body,
    );
    const [r1, r2, r3] = plan.routes;

    await post(
        `/api/students/${fx.studentA.id}/guardians`,
        {
            guardianAccountId: fx.parentA.id,
            relationshipLabel: "Parent",
            canTrack: true,
            canRequest: true,
        },
        admin,
    ).expect(201);
    const reg = await post(
        "/api/service-registrations",
        {
            studentId: fx.studentA.id,
            days: [
                {
                    serviceDate,
                    direction: "PICKUP",
                    requestedStopId: fx.stopA.id,
                },
            ],
        },
        parent,
    ).expect(201);
    const approvedReg = registrationSchema.parse(
        (
            await post(
                `/api/service-registrations/${reg.body.id}/approve`,
                {
                    assignments: [
                        {
                            registrationDayId: reg.body.days[0].id,
                            approvedStopId: fx.stopA.id,
                        },
                    ],
                },
                admin,
            ).expect(200)
        ).body,
    );
    const stopAPlanned = r1!.stops.find((s) => s.stopId === fx.stopA.id)!;
    await request(app)
        .put(
            `/api/route-plans/${plan.id}/passenger-assignments/${approvedReg.days[0]!.id}`,
        )
        .set("Cookie", admin)
        .send({
            expectedAssignmentId: null,
            target: { routeId: r1!.id, plannedStopId: stopAPlanned.id },
        })
        .expect(200);

    const makeTrip = async (
        routeId: string,
        vehicleId: string,
        driverId: string,
    ) => {
        const sched = scheduleSchema.parse(
            (
                await post(
                    "/api/recurring-schedules",
                    {
                        routeId,
                        effectiveFrom: "2026-09-01",
                        effectiveTo: "2026-12-31",
                        weekdays: [1, 2, 3, 4, 5, 6, 7],
                        plannedStartTime: "06:45",
                        defaultVehicleId: vehicleId,
                        defaultDriverId: driverId,
                    },
                    admin,
                ).expect(201)
            ).body,
        );
        await post(
            `/api/recurring-schedules/${sched.id}/activate`,
            {},
            admin,
        ).expect(200);
        return (
            await post(
                "/api/bus-trips",
                { scheduleId: sched.id, serviceDate },
                admin,
            ).expect(201)
        ).body;
    };
    const trip1 = await makeTrip(r1!.id, fx.busA.id, fx.resourcesA.driver.id);
    const trip2 = await makeTrip(r2!.id, bus2.id, driver2.profile.id);
    const trip3 = await makeTrip(r3!.id, bus3.id, driver3Profile.id);

    // Chained move: T1 -> T2 (req1), then T1 starts, then T2 -> T3 (req2), then T3 cancelled
    const req1 = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopB.id,
        },
        parent,
    ).expect(201);
    await post(
        `/api/stop-change-requests/${req1.body.id}/approve`,
        { reviewNote: "Move to T2", targetTripId: trip2.id },
        admin,
    ).expect(200);

    await post(
        `/api/bus-trips/${trip1.id}/start`,
        { expectedDataVersion: 2, sourceDeviceKey: "drv-chain-1" },
        driver,
    ).expect(200);

    const req2 = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopC.id,
        },
        parent,
    ).expect(201);
    await post(
        `/api/stop-change-requests/${req2.body.id}/approve`,
        { reviewNote: "Move to T3", targetTripId: trip3.id },
        admin,
    ).expect(200);

    await prisma.student.update({
        where: { id: fx.studentA.id },
        data: { status: "INACTIVE" },
    });
    const blocked = await post(
        `/api/bus-trips/${trip3.id}/cancel`,
        { expectedDataVersion: 2, reason: "T3 cancelled" },
        admin,
    ).expect(409);
    expect(blocked.body.code).toBe("STOP_CHANGE_RECOVERY_UNAVAILABLE");

    await prisma.student.update({
        where: { id: fx.studentA.id },
        data: { status: "ACTIVE" },
    });
    await post(
        `/api/bus-trips/${trip3.id}/cancel`,
        { expectedDataVersion: 2, reason: "T3 cancelled" },
        admin,
    ).expect(200);
    const restoredT2 = await get(
        `/api/bus-trips/${trip2.id}/passengers`,
        admin,
    ).expect(200);
    expect(restoredT2.body.trip.dataVersion).toBe(4);
    expect(restoredT2.body.passengers).toEqual([
        expect.objectContaining({
            student: expect.objectContaining({ id: fx.studentA.id }),
            stop: expect.objectContaining({ id: stopB.id }),
            plannedPassengerId: null,
            disposition: "EXPECTED",
        }),
    ]);

    // If an active cross-trip passenger becomes inactive, both unchanged-manifest
    // regeneration and driver start must reject with 409 MANIFEST_SOURCE_INVALID.
    await prisma.student.update({
        where: { id: fx.studentA.id },
        data: { status: "INACTIVE" },
    });
    const inactiveRegenActive = await post(
        `/api/bus-trips/${trip2.id}/passengers/regenerate`,
        { expectedDataVersion: 4, preserveAppliedAbsences: true },
        admin,
    ).expect(409);
    expect(inactiveRegenActive.body.code).toBe("MANIFEST_SOURCE_INVALID");

    const inactiveStartActive = await post(
        `/api/bus-trips/${trip2.id}/start`,
        { expectedDataVersion: 4, sourceDeviceKey: "drv-chain-2" },
        driver2.cookies,
    ).expect(409);
    expect(inactiveStartActive.body.code).toBe("MANIFEST_SOURCE_INVALID");

    // Once active again, regeneration preserves the eligible overlay unchanged
    // and T2 starts cleanly with studentA restored!
    await prisma.student.update({
        where: { id: fx.studentA.id },
        data: { status: "ACTIVE" },
    });
    const unchangedT2 = await post(
        `/api/bus-trips/${trip2.id}/passengers/regenerate`,
        { expectedDataVersion: 4, preserveAppliedAbsences: true },
        admin,
    ).expect(200);
    expect(unchangedT2.body.trip.dataVersion).toBe(4);
    expect(unchangedT2.body.passengers).toEqual(restoredT2.body.passengers);

    await post(
        `/api/bus-trips/${trip2.id}/start`,
        { expectedDataVersion: 4, sourceDeviceKey: "drv-chain-2" },
        driver2.cookies,
    ).expect(200);
});

it("restores an earlier same-trip stop change on T1 after a later cross-trip move to T2 is cancelled, and skips restoring if a non-cancelled T3 already holds the day", async () => {
    await prisma.schoolPolicyVersion.update({
        where: { id: fx.resourcesA.policy.id },
        data: { dropoffDepartureTime: new Date("1970-01-01T15:00Z") },
    });
    const stopB = await createStop("STOP_SB1", { name: "Same-trip Stop B" });
    const stopC = await createStop("STOP_SC2", { name: "Target Trip Stop C" });
    const terminal = await createStop("TERM_SB", { kind: "SCHOOL" });
    const bus2 = (
        await post(
            "/api/buses",
            {
                code: "BUS-SB2",
                plateNumber: "51B-66662",
                studentCapacity: 10,
                status: "AVAILABLE",
            },
            admin,
        ).expect(201)
    ).body;
    const bus3 = (
        await post(
            "/api/buses",
            {
                code: "BUS-SB3",
                plateNumber: "51B-66663",
                studentCapacity: 10,
                status: "AVAILABLE",
            },
            admin,
        ).expect(201)
    ).body;
    const driver2 = await replacementDriver(app, fx.schoolA.id);
    const driver3User = await prisma.userAccount.create({
        data: {
            schoolId: fx.schoolA.id,
            email: "driver3sb@gw.test",
            displayName: "Driver 3 SB",
            role: "DRIVER",
            status: "ACTIVE",
            activatedAt: new Date(),
            passwordHash: fx.driverA.passwordHash,
        },
    });
    const driver3Profile = await prisma.driverProfile.create({
        data: {
            schoolId: fx.schoolA.id,
            accountId: driver3User.id,
            code: "DRV-SB3",
            fullName: "Driver 3 SB",
            phone: "0900000013",
            status: "AVAILABLE",
        },
    });

    const draft = await post(
        "/api/route-plans",
        {
            referenceDate: serviceDate,
            direction: "PICKUP",
            policyVersionId: fx.resourcesA.policy.id,
            effectiveFrom: "2026-09-01",
            effectiveTo: "2026-12-31",
            routes: [
                {
                    routeCode: "RSB1",
                    label: "Route 1 with A and B",
                    vehicleId: fx.busA.id,
                    distanceMetres: 10000,
                    durationSeconds: 3600,
                    stops: [
                        { stopId: fx.stopA.id, plannedTime: "06:55" },
                        { stopId: stopB.id, plannedTime: "07:05" },
                        { stopId: terminal.id, plannedTime: "07:30" },
                    ],
                },
                {
                    routeCode: "RSB2",
                    label: "Route 2 with C",
                    vehicleId: bus2.id,
                    distanceMetres: 10000,
                    durationSeconds: 3600,
                    stops: [
                        { stopId: stopC.id, plannedTime: "07:00" },
                        { stopId: terminal.id, plannedTime: "07:30" },
                    ],
                },
            ],
        },
        admin,
    ).expect(201);
    const plan = planSchema.parse(
        (
            await post(
                `/api/route-plans/${draft.body.id}/approve`,
                { approvalToken: draft.body.approvalToken },
                admin,
            ).expect(200)
        ).body,
    );
    const [r1, r2] = plan.routes;

    await post(
        `/api/students/${fx.studentA.id}/guardians`,
        {
            guardianAccountId: fx.parentA.id,
            relationshipLabel: "Parent",
            canTrack: true,
            canRequest: true,
        },
        admin,
    ).expect(201);
    const reg = await post(
        "/api/service-registrations",
        {
            studentId: fx.studentA.id,
            days: [
                {
                    serviceDate,
                    direction: "PICKUP",
                    requestedStopId: fx.stopA.id,
                },
            ],
        },
        parent,
    ).expect(201);
    const approvedReg = registrationSchema.parse(
        (
            await post(
                `/api/service-registrations/${reg.body.id}/approve`,
                {
                    assignments: [
                        {
                            registrationDayId: reg.body.days[0].id,
                            approvedStopId: fx.stopA.id,
                        },
                    ],
                },
                admin,
            ).expect(200)
        ).body,
    );
    const stopAPlanned = r1!.stops.find((s) => s.stopId === fx.stopA.id)!;
    await request(app)
        .put(
            `/api/route-plans/${plan.id}/passenger-assignments/${approvedReg.days[0]!.id}`,
        )
        .set("Cookie", admin)
        .send({
            expectedAssignmentId: null,
            target: { routeId: r1!.id, plannedStopId: stopAPlanned.id },
        })
        .expect(200);

    const makeTrip = async (
        routeId: string,
        vehicleId: string,
        driverId: string,
    ) => {
        const sched = scheduleSchema.parse(
            (
                await post(
                    "/api/recurring-schedules",
                    {
                        routeId,
                        effectiveFrom: "2026-09-01",
                        effectiveTo: "2026-12-31",
                        weekdays: [1, 2, 3, 4, 5, 6, 7],
                        plannedStartTime: "06:45",
                        defaultVehicleId: vehicleId,
                        defaultDriverId: driverId,
                    },
                    admin,
                ).expect(201)
            ).body,
        );
        await post(
            `/api/recurring-schedules/${sched.id}/activate`,
            {},
            admin,
        ).expect(200);
        return (
            await post(
                "/api/bus-trips",
                { scheduleId: sched.id, serviceDate },
                admin,
            ).expect(201)
        ).body;
    };
    const trip1 = await makeTrip(r1!.id, fx.busA.id, fx.resourcesA.driver.id);
    const trip2 = await makeTrip(r2!.id, bus2.id, driver2.profile.id);

    // 1) Same-trip stop change A -> B on T1 (req1)
    const req1 = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopB.id,
        },
        parent,
    ).expect(201);
    await post(
        `/api/stop-change-requests/${req1.body.id}/approve`,
        { reviewNote: "Change A to B on T1" },
        admin,
    ).expect(200);

    // 2) Cross-trip move B (T1) -> C (T2) (req2), then cancel T2
    const req2 = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopC.id,
        },
        parent,
    ).expect(201);
    await post(
        `/api/stop-change-requests/${req2.body.id}/approve`,
        { reviewNote: "Move to T2 Stop C", targetTripId: trip2.id },
        admin,
    ).expect(200);
    await prisma.trip.update({
        where: { id: trip2.id },
        data: { status: "CANCELLED", cancelledAt: new Date() },
    });

    // 3) If a replacement trip T3 on R1 is created first and holds the day without a stop-change binding,
    // regenerating T1 must NOT duplicate studentA onto T1
    const trip3 = await makeTrip(r1!.id, bus3.id, driver3Profile.id);
    const replacement = await get(
        "/api/bus-trips/" + trip3.id + "/passengers",
        admin,
    ).expect(200);
    expect(replacement.body.passengers).toHaveLength(1);
    expect(replacement.body.passengers[0].student.id).toBe(fx.studentA.id);
    const regenWhileT3Active = await post(
        `/api/bus-trips/${trip1.id}/passengers/regenerate`,
        { expectedDataVersion: 3, preserveAppliedAbsences: true },
        admin,
    ).expect(200);
    expect(regenWhileT3Active.body.passengers).toHaveLength(0);

    // 4) Once T3 is cancelled too, T1 restores studentA at Stop B with req1's stopChangeRequestId (not Stop A with null)
    await post(
        `/api/bus-trips/${trip3.id}/cancel`,
        { expectedDataVersion: 1, reason: "T3 cancelled" },
        admin,
    ).expect(200);
    const restored = await post(
        `/api/bus-trips/${trip1.id}/passengers/regenerate`,
        { expectedDataVersion: 3, preserveAppliedAbsences: true },
        admin,
    ).expect(200);
    expect(restored.body.passengers).toHaveLength(1);
    await post(
        `/api/bus-trips/${trip1.id}/start`,
        {
            expectedDataVersion: restored.body.trip.dataVersion,
            sourceDeviceKey: "drv-sb1-restore",
        },
        driver,
    ).expect(200);
    const activeOnT1 = await prisma.tripPassenger.findFirstOrThrow({
        where: {
            tripId: trip1.id,
            studentId: fx.studentA.id,
            effectiveTo: null,
        },
        include: { tripStopIdRef: true },
    });
    expect(activeOnT1.tripStopIdRef.stopId).toBe(stopB.id);
    expect(activeOnT1.stopChangeRequestId).toBe(req1.body.id);
    expect(activeOnT1.changeReason).toBe(
        "Restored after receiving trip cancellation",
    );
});

it("keeps cancellation recovery on the latest surviving PLANNED trip even when an earlier trip with a prior stop-change overlay regenerates or starts first", async () => {
    await prisma.schoolPolicyVersion.update({
        where: { id: fx.resourcesA.policy.id },
        data: { dropoffDepartureTime: new Date("1970-01-01T15:00Z") },
    });
    const stopB = await createStop("STOP_ORD_B", {
        name: "Same-trip Stop B on T1",
    });
    const stopC = await createStop("STOP_ORD_C", {
        name: "Intermediate Stop C on T2",
    });
    const stopD = await createStop("STOP_ORD_D", {
        name: "Final Stop D on T3",
    });
    const terminal = await createStop("TERM_ORD", { kind: "SCHOOL" });
    const bus2 = (
        await post(
            "/api/buses",
            {
                code: "BUS-ORD2",
                plateNumber: "51B-77772",
                studentCapacity: 10,
                status: "AVAILABLE",
            },
            admin,
        ).expect(201)
    ).body;
    const bus3 = (
        await post(
            "/api/buses",
            {
                code: "BUS-ORD3",
                plateNumber: "51B-77773",
                studentCapacity: 10,
                status: "AVAILABLE",
            },
            admin,
        ).expect(201)
    ).body;
    const driver2 = await replacementDriver(app, fx.schoolA.id);
    const driver3User = await prisma.userAccount.create({
        data: {
            schoolId: fx.schoolA.id,
            email: "driver3ord@gw.test",
            displayName: "Driver 3 ORD",
            role: "DRIVER",
            status: "ACTIVE",
            passwordHash: fx.driverA.passwordHash,
        },
    });
    const driver3Profile = await prisma.driverProfile.create({
        data: {
            schoolId: fx.schoolA.id,
            accountId: driver3User.id,
            code: "DRV-ORD-3",
            fullName: "Driver 3 ORD",
            phone: "+84901234588",
            status: "AVAILABLE",
        },
    });

    const draft = await post(
        "/api/route-plans",
        {
            referenceDate: serviceDate,
            policyVersionId: fx.resourcesA.policy.id,
            effectiveFrom: "2026-09-01",
            effectiveTo: "2026-12-31",
            direction: "PICKUP",
            routes: [
                {
                    routeCode: "RO1",
                    vehicleId: fx.busA.id,
                    stops: [fx.stopA.id, stopB.id, terminal.id],
                },
                {
                    routeCode: "RO2",
                    vehicleId: bus2.id,
                    stops: [stopC.id, terminal.id],
                },
                {
                    routeCode: "RO3",
                    vehicleId: bus3.id,
                    stops: [stopD.id, terminal.id],
                },
            ].map(({ stops, ...route }) => ({
                ...route,
                label: route.routeCode,
                distanceMetres: 10000,
                durationSeconds: 3600,
                stops: stops.map((stopId, index) => ({
                    stopId,
                    plannedTime: ["07:00", "07:08", "07:20"][index],
                })),
            })),
        },
        admin,
    ).expect(201);
    const plan = planSchema.parse(
        (
            await post(
                "/api/route-plans/" + draft.body.id + "/approve",
                {
                    approvalToken: draft.body.approvalToken,
                },
                admin,
            ).expect(200)
        ).body,
    );
    const r1 = plan.routes.find((r) => r.routeCode === "RO1");
    const r2 = plan.routes.find((r) => r.routeCode === "RO2");
    const r3 = plan.routes.find((r) => r.routeCode === "RO3");
    const stopAPlanned = r1!.stops.find((s) => s.stopId === fx.stopA.id)!;

    await post(
        "/api/students/" + fx.studentA.id + "/guardians",
        {
            guardianAccountId: fx.parentA.id,
            relationshipLabel: "Parent",
            canTrack: true,
            canRequest: true,
        },
        admin,
    ).expect(201);
    const reg = registrationSchema.parse(
        (
            await post(
                "/api/service-registrations",
                {
                    studentId: fx.studentA.id,
                    days: [
                        {
                            serviceDate,
                            direction: "PICKUP",
                            requestedStopId: fx.stopA.id,
                        },
                    ],
                },
                parent,
            ).expect(201)
        ).body,
    );
    const approvedReg = registrationSchema.parse(
        (
            await post(
                `/api/service-registrations/${reg.id}/approve`,
                {
                    assignments: [
                        {
                            registrationDayId: reg.days[0]!.id,
                            approvedStopId: fx.stopA.id,
                        },
                    ],
                },
                admin,
            ).expect(200)
        ).body,
    );
    await request(app)
        .put(
            `/api/route-plans/${plan.id}/passenger-assignments/${approvedReg.days[0]!.id}`,
        )
        .set("Cookie", admin)
        .send({
            expectedAssignmentId: null,
            target: { routeId: r1!.id, plannedStopId: stopAPlanned.id },
        })
        .expect(200);

    const makeTrip = async (
        routeId: string,
        vehicleId: string,
        driverId: string,
    ) => {
        const sched = scheduleSchema.parse(
            (
                await post(
                    "/api/recurring-schedules",
                    {
                        routeId,
                        effectiveFrom: "2026-09-01",
                        effectiveTo: "2026-12-31",
                        weekdays: [1, 2, 3, 4, 5, 6, 7],
                        plannedStartTime: "06:45",
                        defaultVehicleId: vehicleId,
                        defaultDriverId: driverId,
                    },
                    admin,
                ).expect(201)
            ).body,
        );
        await post(
            `/api/recurring-schedules/${sched.id}/activate`,
            {},
            admin,
        ).expect(200);
        return (
            await post(
                "/api/bus-trips",
                { scheduleId: sched.id, serviceDate },
                admin,
            ).expect(201)
        ).body;
    };
    const trip1 = await makeTrip(r1!.id, fx.busA.id, fx.resourcesA.driver.id);
    const trip2 = await makeTrip(r2!.id, bus2.id, driver2.profile.id);
    const trip3 = await makeTrip(r3!.id, bus3.id, driver3Profile.id);

    // 1) Same-trip stop change A -> B on T1 (req0)
    const req0 = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopB.id,
        },
        parent,
    ).expect(201);
    await post(
        `/api/stop-change-requests/${req0.body.id}/approve`,
        { reviewNote: "Same-trip change to B on T1" },
        admin,
    ).expect(200);

    // 2) Cross-trip move T1 -> T2 (Stop C, req1), leaving T1 PLANNED
    const req1 = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopC.id,
        },
        parent,
    ).expect(201);
    await post(
        `/api/stop-change-requests/${req1.body.id}/approve`,
        { reviewNote: "Move to T2 Stop C", targetTripId: trip2.id },
        admin,
    ).expect(200);

    // 3) Cross-trip move T2 -> T3 (Stop D, req2), leaving both T1 and T2 PLANNED
    const req2 = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopD.id,
        },
        parent,
    ).expect(201);
    await post(
        `/api/stop-change-requests/${req2.body.id}/approve`,
        { reviewNote: "Move to T3 Stop D", targetTripId: trip3.id },
        admin,
    ).expect(200);

    // 4) Cancel T3 while BOTH T1 and T2 are still PLANNED
    await post(
        `/api/bus-trips/${trip3.id}/cancel`,
        { expectedDataVersion: 2, reason: "T3 cancelled" },
        admin,
    ).expect(200);

    // 5) Regenerating AND starting T1 FIRST must NOT displace T2's recovery
    const regenT1 = await post(
        `/api/bus-trips/${trip1.id}/passengers/regenerate`,
        { expectedDataVersion: 3, preserveAppliedAbsences: true },
        admin,
    ).expect(200);
    expect(regenT1.body.passengers).toHaveLength(0);

    await post(
        `/api/bus-trips/${trip1.id}/start`,
        { expectedDataVersion: 3, sourceDeviceKey: "drv-ord-t1" },
        driver,
    ).expect(200);
    const activeOnT1 = await prisma.tripPassenger.findMany({
        where: { tripId: trip1.id, effectiveTo: null },
    });
    expect(activeOnT1).toHaveLength(0);

    // 6) T2 (the latest surviving PLANNED trip) restores studentA at Stop C with req1
    await post(
        `/api/bus-trips/${trip2.id}/start`,
        { expectedDataVersion: 4, sourceDeviceKey: "drv-ord-t2" },
        driver2.cookies,
    ).expect(200);
    const activeOnT2 = await prisma.tripPassenger.findFirstOrThrow({
        where: {
            tripId: trip2.id,
            studentId: fx.studentA.id,
            effectiveTo: null,
        },
        include: { tripStopIdRef: true },
    });
    expect(activeOnT2.tripStopIdRef.stopId).toBe(stopC.id);
    expect(activeOnT2.stopChangeRequestId).toBe(req1.body.id);
});

it("suppresses deferred stop-change push delivery when guardian access is revoked after claim", async () => {
    const { stopB } = await buildTwoStopTrip();
    await post(
        "/api/notifications/push-endpoints",
        {
            deviceKey: "parent-revoked-phone",
            installationVersion: 1,
            installationSecret: "56".repeat(32),
            token: "ExpoPushToken[revoked-after-claim]",
        },
        parent,
    ).expect(201);

    const created = await post(
        "/api/stop-change-requests",
        {
            studentId: fx.studentA.id,
            serviceDate,
            direction: "PICKUP",
            requestedStopId: stopB.id,
        },
        parent,
    ).expect(201);
    await post(
        `/api/stop-change-requests/${created.body.id}/approve`,
        { reviewNote: "Approved before revocation" },
        admin,
    ).expect(200);

    await prisma.guardianLink.updateMany({
        where: {
            schoolId: fx.schoolA.id,
            guardianAccountId: fx.parentA.id,
            studentId: fx.studentA.id,
            effectiveTo: null,
        },
        data: { effectiveFrom: new Date(Date.now() - 60_000) },
    });
    // Revoke parent's guardian link right after claim and before sendingEndpoint runs
    const originalClaim = notificationRepository.claim;
    vi.spyOn(notificationRepository, "claim").mockImplementationOnce(
        async (...args) => {
            const claimed = await originalClaim.apply(
                notificationRepository,
                args,
            );
            if (claimed) {
                await prisma.guardianLink.updateMany({
                    where: {
                        schoolId: fx.schoolA.id,
                        guardianAccountId: fx.parentA.id,
                        studentId: fx.studentA.id,
                    },
                    data: { effectiveTo: new Date() },
                });
            }
            return claimed;
        },
    );

    const transport: PushTransport = {
        send: vi.fn(async () => ({ status: "ok", id: "should-not-send" })),
        receipt: vi.fn(async () => undefined),
    };
    await dispatchNotifications(transport);
    expect(transport.send).not.toHaveBeenCalled();
});

it.each(["OPEN", "FULL"] as const)(
    "rejects cancellation if the only recovery trip is %s",
    async (problem) => {
        const { trip1, trip2, route1, student2, requestId } =
            await approveCrossTripMove();
        if (problem === "OPEN") {
            await post(
                `/api/bus-trips/${trip1.id}/start`,
                { expectedDataVersion: 2, sourceDeviceKey: "driver-1-dev" },
                driver,
            ).expect(200);
        } else {
            await prisma.plannedRoute.update({
                where: { id: route1.id },
                data: { capacitySnapshot: 1 },
            });
            const reverse = await post(
                "/api/stop-change-requests",
                {
                    studentId: student2.id,
                    serviceDate,
                    direction: "PICKUP",
                    requestedStopId: fx.stopA.id,
                },
                parent,
            ).expect(201);
            await post(
                "/api/stop-change-requests/" + reverse.body.id + "/approve",
                {
                    reviewNote: "Use the last seat on Route 1",
                    targetTripId: trip1.id,
                },
                admin,
            ).expect(200);
        }
        const current = await get("/api/bus-trips/" + trip2.id, admin).expect(
            200,
        );
        const snapshot = () =>
            Promise.all([
                prisma.trip.findMany({
                    where: { id: { in: [trip1.id, trip2.id] } },
                    orderBy: { id: "asc" },
                }),
                prisma.tripPassenger.findMany({
                    where: { tripId: { in: [trip1.id, trip2.id] } },
                    orderBy: { id: "asc" },
                }),
                prisma.stopChangeRequest.findUnique({
                    where: { id: requestId },
                }),
                prisma.auditLog.count(),
                prisma.notification.count(),
            ]);
        const before = await snapshot();
        const blocked = await post(
            `/api/bus-trips/${trip2.id}/cancel`,
            {
                expectedDataVersion: current.body.dataVersion,
                reason: "Receiving vehicle unavailable",
            },
            admin,
        ).expect(409);
        expect(blocked.body.code).toBe("STOP_CHANGE_RECOVERY_UNAVAILABLE");
        expect(await snapshot()).toEqual(before);
    },
);

it("normalizes an equivalent stop ID on retries and fails closed on invalid cutoff settings", async () => {
    const { trip, stopB } = await buildTwoStopTrip();
    const body = {
        studentId: fx.studentA.id.toUpperCase(),
        serviceDate,
        direction: "PICKUP",
        requestedStopId: stopB.id.toUpperCase(),
    };
    const url = "/api/stop-change-requests";
    process.env.STOP_CHANGE_CUTOFF_MINUTES = "0";
    await post(url, body, parent).expect(503);
    expect(await prisma.stopChangeRequest.count()).toBe(0);
    delete process.env.STOP_CHANGE_CUTOFF_MINUTES;
    const submitted = await post(url, body, parent).expect(201);
    const replay = await post(
        url,
        { ...body, requestedStopId: stopB.id },
        parent,
    ).expect(200);
    expect(replay.body).toEqual(submitted.body);
    await post(
        url + "/" + submitted.body.id + "/approve",
        {
            reviewNote: "Use the existing stop",
            targetTripId: trip.id.toUpperCase(),
        },
        admin,
    ).expect(200);
});

it("returns the original reviewed request when the parent retries the same submission ID", async () => {
    const { stopB } = await buildTwoStopTrip();
    const body = {
        requestId: randomUUID(),
        studentId: fx.studentA.id,
        serviceDate,
        direction: "PICKUP",
        requestedStopId: stopB.id,
    };
    const url = "/api/stop-change-requests";
    const submitted = await post(url, body, parent).expect(201);
    expect(submitted.body.id).toBe(body.requestId);
    const rejected = await post(
        `${url}/${body.requestId}/reject`,
        { reviewNote: "Keep the current stop" },
        admin,
    ).expect(200);
    const notificationCount = await prisma.notification.count();

    const replay = await post(url, body, parent).expect(200);
    expect(replay.body).toMatchObject({
        id: body.requestId,
        status: "REJECTED",
        reviewNote: rejected.body.reviewNote,
    });
    const conflict = await post(
        url,
        { ...body, reason: "Changed input" },
        parent,
    ).expect(409);
    expect(conflict.body.code).toBe("STOP_CHANGE_REQUEST_ID_CONFLICT");
    expect(await prisma.stopChangeRequest.count()).toBe(1);
    expect(await prisma.notification.count()).toBe(notificationCount);

    const next = { ...body, requestId: randomUUID() };
    const concurrent = await Promise.all([
        post(url, next, parent),
        post(url, next, parent),
    ]);
    expect(concurrent.map((response) => response.status).sort()).toEqual([
        200, 201,
    ]);
    expect(concurrent.map((response) => response.body.id)).toEqual([
        next.requestId,
        next.requestId,
    ]);
    expect(await prisma.stopChangeRequest.count()).toBe(2);
});
