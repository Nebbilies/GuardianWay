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
import { dispatchNotifications } from "../../src/modules/system/notifications/notification.worker";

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

it("approves Path C (cross-trip move via targetTripId), enforces capacity, preserves move on both trip starts, and notifies both drivers", async () => {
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

    const approved = await post(
        `/api/stop-change-requests/${created.body.id}/approve`,
        { reviewNote: "Moved to Route 2", targetTripId: trip2.id },
        admin,
    ).expect(200);
    expect(approved.body.tripId).toBe(trip2.id);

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

    // Cancel receiving trip2 -> releases takeover so source trip1 recovers studentA via regenerate
    await post(
        `/api/bus-trips/${trip2.id}/cancel`,
        { expectedDataVersion: 3, reason: "Bus 2 mechanical issue" },
        admin,
    ).expect(200);
    const recovered = await post(
        `/api/bus-trips/${trip1.id}/passengers/regenerate`,
        { expectedDataVersion: 2 },
        admin,
    ).expect(200);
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
