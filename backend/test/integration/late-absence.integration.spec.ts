import { beforeAll, beforeEach, afterEach, expect, it, vi } from "vitest";
import request from "supertest";
import { randomUUID } from "node:crypto";
import type { Express } from "express";
import bcrypt from "bcrypt";
import prisma from "../../src/config/prisma";
import redis from "../../src/config/redis";
import { resetAndSeed, TEST_PASSWORD, type Fixture } from "./fixtures";
import { loadApp, loginAs } from "./helpers/login";
import { buildDriverTrip, replacementDriver } from "./helpers/driver-trip";
import { dispatchNotifications } from "../../src/modules/system/notifications/notification.worker";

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
    process.env.ABSENCE_DECISIONS_ENABLED = "true";
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete process.env.NOTIFICATION_TOKEN_KEY;
    process.env.ABSENCE_SUBMISSIONS_ENABLED = "true";
    process.env.ABSENCE_DECISIONS_ENABLED = "true";
});

const post = (path: string, body: unknown, cookies = admin) =>
    request(app).post(path).set("Cookie", cookies).send(body);
const get = (path: string, cookies = admin) =>
    request(app).get(path).set("Cookie", cookies);
function approve(
    id: string,
    decision: {
        resolutionNote: string;
        expectedProcessedAt: string | null;
        expectedTripDataVersion: number;
    },
    cookies = admin,
) {
    const path = "/api/absence-requests/" + id;
    return post(
        path + "/approve",
        {
            ...decision,
            verification: {
                notBoarded: true,
                serviceMilestone: "BEFORE_PICKUP_STOP",
            },
        },
        cookies,
    );
}
const inbox = (cookies = parent) =>
    get("/api/notifications", cookies).expect(200);

const startTrip = (tripId: string, expectedDataVersion = 1) =>
    post(
        `/api/bus-trips/${tripId}/start`,
        { expectedDataVersion, sourceDeviceKey: "late-phone" },
        driver,
    );

const submitLate = (
    studentId = fx.studentA.id,
    direction: "PICKUP" | "DROPOFF" = "PICKUP",
    reason = "Fever this morning",
) =>
    post(
        "/api/absence-requests",
        {
            studentId,
            serviceDate: "2026-09-08",
            direction,
            reason,
        },
        parent,
    );

it("clarifies then approves an unboarded late absence, updates driver manifest, notifies without push PII, and scopes parent detail", async () => {
    const built = await buildDriverTrip(app, fx, admin, parent, { count: 2 });
    const started = await startTrip(built.trip.id).expect(200);
    await post(
        "/api/notifications/push-endpoints",
        {
            deviceKey: "parent-phone",
            installationVersion: 1,
            installationSecret: "34".repeat(32),
            token: "ExpoPushToken[late-approve]",
        },
        parent,
    ).expect(201);

    const late = await submitLate().expect(201);
    expect(late.body).toMatchObject({
        status: "PENDING_COORDINATOR",
        appliedAt: null,
    });

    // Coordinator actions must still work even if new parent submissions are paused.
    delete process.env.ABSENCE_SUBMISSIONS_ENABLED;

    const queue = await get(
        `/api/absence-requests/pending?serviceDate=2026-09-08&direction=PICKUP&tripId=${built.trip.id}`,
        admin,
    ).expect(200);
    expect(queue.body.metadata.totalCount).toBe(1);
    expect(queue.body.data[0]).toMatchObject({
        id: late.body.id,
        status: "PENDING_COORDINATOR",
        processedBy: null,
        processedAt: null,
        resolutionNote: null,
        context: {
            student: { id: fx.studentA.id, fullName: fx.studentA.fullName },
            trip: {
                id: built.trip.id,
                status: "OPEN",
                dataVersion: started.body.trip.dataVersion,
            },
            passenger: {
                versionNo: 1,
                disposition: "EXPECTED",
                absenceRequestId: null,
            },
            attendance: {
                status: "NOT_BOARDED",
                movements: [],
                hasOtherTripAttendance: false,
                otherTripIds: [],
            },
            hasResolution: false,
            canApprove: true,
            blockingReason: null,
        },
    });

    // Role & school isolation on coordinator endpoints
    await approve(
        late.body.id,
        {
            resolutionNote: "Not allowed",
            expectedProcessedAt: null,
            expectedTripDataVersion: started.body.trip.dataVersion,
        },
        parent,
    ).expect(403);
    await post(
        `/api/absence-requests/${late.body.id}/reject`,
        { resolutionNote: "Not allowed", expectedProcessedAt: null },
        driver,
    ).expect(403);
    await post(
        `/api/absence-requests/${late.body.id}/clarify`,
        { resolutionNote: "Wrong school", expectedProcessedAt: null },
        foreign,
    ).expect(404);

    // Step 1: Hold for clarification (UC-DKX-004 alt flow 2)
    const driverInboxBeforeClarify = (await inbox(driver)).body.data.length;
    const passengersBefore = await prisma.tripPassenger.findMany({
        where: { tripId: built.trip.id },
        orderBy: { id: "asc" },
    });
    const clarified = await post(
        `/api/absence-requests/${late.body.id}/clarify`,
        {
            resolutionNote: "Called parent to confirm student is still home",
            expectedProcessedAt: null,
        },
        admin,
    ).expect(200);
    expect(clarified.body).toMatchObject({
        id: late.body.id,
        status: "NEEDS_CLARIFICATION",
        appliedAt: null,
        resolutionNote: "Called parent to confirm student is still home",
        processedBy: { id: fx.adminA.id },
        context: { canApprove: true, blockingReason: null },
    });
    expect(clarified.body.processedAt).not.toBeNull();
    expect(
        await prisma.tripPassenger.findMany({
            where: { tripId: built.trip.id },
            orderBy: { id: "asc" },
        }),
    ).toEqual(passengersBefore);
    // Clarification remains in open coordinator queue and does not spam driver
    expect(
        (
            await get(
                "/api/absence-requests/pending?status=NEEDS_CLARIFICATION",
                admin,
            ).expect(200)
        ).body.data,
    ).toHaveLength(1);
    expect((await inbox(driver)).body.data).toHaveLength(
        driverInboxBeforeClarify,
    );
    expect((await inbox(parent)).body.data[0]).toMatchObject({
        eventKind: "ABSENCE_NEEDS_CLARIFICATION",
        requestId: late.body.id,
    });

    // Stale expectedProcessedAt (pre-clarification null) is rejected even when trip dataVersion still matches
    const staleBeforeClarify = await approve(
        late.body.id,
        {
            resolutionNote: "Stale pre-clarification approve",
            expectedProcessedAt: null,
            expectedTripDataVersion: started.body.trip.dataVersion,
        },
        admin,
    ).expect(409);
    expect(staleBeforeClarify.body.code).toBe("ABSENCE_VERSION_CONFLICT");

    // Stale expectedTripDataVersion is rejected without side effects
    await approve(
        late.body.id,
        {
            resolutionNote: "Stale version check",
            expectedProcessedAt: clarified.body.processedAt,
            expectedTripDataVersion: started.body.trip.dataVersion + 99,
        },
        admin,
    ).expect(409);

    // Step 2: Approve late absence
    const approved = await approve(
        late.body.id,
        {
            resolutionNote: "Confirmed with parent and driver before pickup",
            expectedProcessedAt: clarified.body.processedAt,
            expectedTripDataVersion: started.body.trip.dataVersion,
        },
        admin,
    ).expect(200);
    expect(approved.body).toMatchObject({
        id: late.body.id,
        status: "APPLIED",
        resolutionNote: "Confirmed with parent and driver before pickup",
        processedBy: { id: fx.adminA.id },
        context: {
            trip: { dataVersion: started.body.trip.dataVersion + 1 },
            passenger: {
                versionNo: 2,
                disposition: "ABSENT_APPROVED",
                absenceRequestId: late.body.id,
            },
            canApprove: false,
            blockingReason: "ABSENCE_ALREADY_DECIDED",
        },
    });
    expect(approved.body.appliedAt).not.toBeNull();
    expect(approved.body.processedAt).not.toBeNull();

    // Queue is now empty; repeat decision is blocked
    expect(
        (await get("/api/absence-requests/pending", admin).expect(200)).body
            .data,
    ).toEqual([]);
    const repeat = await post(
        `/api/absence-requests/${late.body.id}/reject`,
        {
            resolutionNote: "Too late",
            expectedProcessedAt: approved.body.processedAt,
        },
        admin,
    ).expect(409);
    expect(repeat.body.code).toBe("ABSENCE_ALREADY_DECIDED");

    // Driver manifest reflects ABSENT_APPROVED, retains history, and leaves sibling unchanged
    const manifest = await get(
        `/api/bus-trips/${built.trip.id}/passengers`,
        driver,
    ).expect(200);
    const updatedRow = manifest.body.passengers.find(
        (p: { student: { id: string } }) => p.student.id === fx.studentA.id,
    );
    const untouchedRow = manifest.body.passengers.find(
        (p: { student: { id: string } }) => p.student.id !== fx.studentA.id,
    );
    expect(updatedRow).toMatchObject({
        disposition: "ABSENT_APPROVED",
        versionNo: 2,
    });
    expect(untouchedRow).toMatchObject({
        disposition: "EXPECTED",
        versionNo: 1,
    });
    const history = await prisma.tripPassenger.findMany({
        where: { tripId: built.trip.id, studentId: fx.studentA.id },
        orderBy: { versionNo: "asc" },
    });
    expect(history).toHaveLength(2);
    expect(history[0]!.effectiveTo).not.toBeNull();
    expect(history[1]!.previousPassengerId).toBe(history[0]!.id);

    // Parent detail exposes outcome/note without coordinator-only fields
    const parentView = await get(
        `/api/absence-requests/${late.body.id}`,
        parent,
    ).expect(200);
    expect(parentView.body).toMatchObject({
        id: late.body.id,
        status: "APPLIED",
        resolutionNote: "Confirmed with parent and driver before pickup",
    });
    expect(parentView.body).not.toHaveProperty("processedBy");
    expect(parentView.body).not.toHaveProperty("context");

    // Notifications sent to admin, active driver, and parent; push payload stays PII-free
    for (const cookies of [admin, driver, parent]) {
        expect((await inbox(cookies)).body.data[0]).toMatchObject({
            eventKind: "ABSENCE_APPLIED",
            requestId: late.body.id,
        });
    }
    const fetchMock = vi
        .fn()
        .mockResolvedValue(
            new Response(
                JSON.stringify({ data: { status: "ok", id: "expo-ticket" } }),
                { status: 200 },
            ),
        );
    vi.stubGlobal("fetch", fetchMock);
    await dispatchNotifications();
    expect(fetchMock).toHaveBeenCalled();
    for (const call of fetchMock.mock.calls) {
        const body = String(call[1].body);
        expect(body).not.toContain(fx.studentA.id);
        expect(body).not.toContain("Confirmed with parent");
        expect(body).not.toContain("Fever");
    }

    // BM-022 audit entries exist without leaking free-text note into audit reason
    const audits = await prisma.auditLog.findMany({
        where: {
            subjectKind: "ABSENCE_REQUEST",
            subjectReference: late.body.id,
        },
        orderBy: { occurredAt: "asc" },
    });
    expect(audits.map((a) => a.action)).toEqual([
        "absence.pending_coordinator",
        "absence.clarification_requested",
        "absence.approved_late",
    ]);
    expect(audits[2]!.reason).toBeNull();
});

it("blocks approving boarded students and cross-trip boardings (QD-032), allows rejection, and preserves retry idempotency", async () => {
    const built = await buildDriverTrip(app, fx, admin, parent, {
        count: 3,
        siblingRoute: true,
    });
    const started = await startTrip(built.trip.id).expect(200);
    const passengerA = await prisma.tripPassenger.findFirstOrThrow({
        where: {
            tripId: built.trip.id,
            studentId: fx.studentA.id,
            effectiveTo: null,
        },
    });
    await post(
        `/api/bus-trips/${built.trip.id}/attendance/manual`,
        {
            operationKey: randomUUID(),
            tripPassengerId: passengerA.id,
            expectedAssignmentId: started.body.assignment.id,
            eventKind: "BOARD",
            occurredAt: new Date().toISOString(),
            reason: "Boarded at stop",
        },
        driver,
    ).expect(200);

    const boardedLate = await submitLate(fx.studentA.id).expect(201);
    const detail = await get(
        `/api/absence-requests/${boardedLate.body.id}`,
        admin,
    ).expect(200);
    expect(detail.body.context).toMatchObject({
        attendance: { status: "ON_BOARD" },
        canApprove: false,
        blockingReason: "ABSENCE_STUDENT_HAS_ATTENDANCE",
    });

    const passengersBefore = await prisma.tripPassenger.findMany({
        where: { tripId: built.trip.id },
        orderBy: { id: "asc" },
    });
    const eventsBefore = await prisma.attendanceEvent.findMany({
        where: { tripId: built.trip.id },
        orderBy: { id: "asc" },
    });
    const blocked = await approve(
        boardedLate.body.id,
        {
            resolutionNote: "Should be blocked",
            expectedProcessedAt: null,
            expectedTripDataVersion: started.body.trip.dataVersion + 1,
        },
        admin,
    ).expect(409);
    expect(blocked.body.code).toBe("ABSENCE_STUDENT_HAS_ATTENDANCE");

    const rejected = await post(
        `/api/absence-requests/${boardedLate.body.id}/reject`,
        {
            resolutionNote: "Driver confirmed student already boarded",
            expectedProcessedAt: null,
        },
        admin,
    ).expect(200);
    expect(rejected.body).toMatchObject({
        id: boardedLate.body.id,
        status: "REJECTED",
        appliedAt: null,
        resolutionNote: "Driver confirmed student already boarded",
        processedBy: { id: fx.adminA.id },
    });
    expect(
        await prisma.tripPassenger.findMany({
            where: { tripId: built.trip.id },
            orderBy: { id: "asc" },
        }),
    ).toEqual(passengersBefore);
    expect(
        await prisma.attendanceEvent.findMany({
            where: { tripId: built.trip.id },
            orderBy: { id: "asc" },
        }),
    ).toEqual(eventsBefore);
    for (const cookies of [admin, driver, parent]) {
        expect((await inbox(cookies)).body.data[0]).toMatchObject({
            eventKind: "ABSENCE_REJECTED",
            requestId: boardedLate.body.id,
        });
    }

    // Parent retry after REJECTED recovers the decided request instead of spawning a duplicate
    const retry = await submitLate(fx.studentA.id).expect(201);
    expect(retry.body).toMatchObject({
        id: boardedLate.body.id,
        status: "REJECTED",
        appliedAt: null,
    });
    expect(
        await prisma.absenceRequest.count({
            where: { tripId: built.trip.id },
        }),
    ).toBe(1);

    // QD-032: Student C is planned on Trip 1 (NOT_BOARDED), but boarded Trip 2 (outsideManifest) same date/direction
    const studentB = built.demands[2]!.studentId;
    const siblingRoute = built.plan.routes.find(
        (r: { id: string }) => r.id !== built.route.id,
    )!;
    const otherDriver = await replacementDriver(app, fx.schoolA.id);
    const siblingSchedule = await post("/api/recurring-schedules", {
        routeId: siblingRoute.id,
        effectiveFrom: "2026-09-01",
        effectiveTo: "2026-12-31",
        weekdays: [1, 2, 3, 4, 5, 6, 7],
        plannedStartTime: "06:45",
        defaultVehicleId: siblingRoute.vehicleId,
        defaultDriverId: otherDriver.profile.id,
    }).expect(201);
    await post(
        `/api/recurring-schedules/${siblingSchedule.body.id}/activate`,
        {},
    ).expect(200);
    const siblingTrip = await post("/api/bus-trips", {
        scheduleId: siblingSchedule.body.id,
        serviceDate: "2026-09-08",
    }).expect(201);
    const siblingAssignment = await prisma.tripAssignment.create({
        data: {
            schoolId: fx.schoolA.id,
            tripId: siblingTrip.body.id,
            vehicleId: siblingRoute.vehicleId,
            driverId: otherDriver.profile.id,
            assignedById: fx.adminA.id,
            effectiveFrom: new Date(),
        },
    });
    await prisma.attendanceEvent.create({
        data: {
            schoolId: fx.schoolA.id,
            tripId: siblingTrip.body.id,
            studentId: studentB,
            assignmentId: siblingAssignment.id,
            eventKind: "BOARD",
            occurredAt: new Date(),
            method: "MANUAL_ONLINE",
            recordedById: otherDriver.user.id,
            outsideManifest: true,
            operationKey: randomUUID(),
        },
    });

    const crossTripLate = await submitLate(studentB).expect(201);
    const crossDetail = await get(
        `/api/absence-requests/${crossTripLate.body.id}`,
        admin,
    ).expect(200);
    expect(crossDetail.body.context).toMatchObject({
        attendance: {
            status: "NOT_BOARDED",
            hasOtherTripAttendance: true,
            otherTripIds: [siblingTrip.body.id],
        },
        canApprove: false,
        blockingReason: "ABSENCE_STUDENT_HAS_ATTENDANCE",
    });
    const crossBlocked = await approve(
        crossTripLate.body.id,
        {
            resolutionNote: "Should not approve cross-trip boarded child",
            expectedProcessedAt: null,
            expectedTripDataVersion: (
                await get(
                    "/api/absence-requests/" + crossTripLate.body.id,
                ).expect(200)
            ).body.context.trip.dataVersion,
        },
        admin,
    ).expect(409);
    expect(crossBlocked.body.code).toBe("ABSENCE_STUDENT_HAS_ATTENDANCE");

    await post(
        `/api/absence-requests/${crossTripLate.body.id}/reject`,
        {
            resolutionNote: "Student boarded sibling bus outside manifest",
            expectedProcessedAt: null,
        },
        admin,
    ).expect(200);
});

it("blocks approve/clarify on completed trips and resolution conflicts while allowing coordinator rejection to clear stale queue items", async () => {
    const built = await buildDriverTrip(app, fx, admin, parent, { count: 2 });
    const started = await startTrip(built.trip.id).expect(200);
    const studentB = built.demands[1]!.studentId;

    const lateA = await submitLate(fx.studentA.id).expect(201);
    const lateB = await submitLate(studentB).expect(201);

    // Existing StudentTripResolution blocks approving student B even while trip is OPEN
    await prisma.studentTripResolution.create({
        data: {
            schoolId: fx.schoolA.id,
            tripId: built.trip.id,
            studentId: studentB,
            kind: "PICKUP_NO_SHOW",
            outcome: "ABSENT_CONFIRMED",
            caseKey: randomUUID(),
            revisionNo: 1,
            openedAt: new Date(),
            resolvedAt: new Date(),
            resolvedById: fx.adminA.id,
        },
    });
    const resBlocked = await approve(
        lateB.body.id,
        {
            resolutionNote: "Conflicting resolution",
            expectedProcessedAt: null,
            expectedTripDataVersion: (
                await get("/api/absence-requests/" + lateB.body.id).expect(200)
            ).body.context.trip.dataVersion,
        },
        admin,
    ).expect(409);
    expect(resBlocked.body.code).toBe("MANIFEST_HAS_OPERATIONAL_CHANGES");

    // Complete the trip (no students boarded)
    await post(
        `/api/bus-trips/${built.trip.id}/complete`,
        {
            expectedDataVersion: started.body.trip.dataVersion,
            expectedAssignmentId: started.body.assignment.id,
            vehicleCheckConfirmed: true,
        },
        driver,
    ).expect(200);
    const tripAfterClose = await prisma.trip.findUniqueOrThrow({
        where: { id: built.trip.id },
    });

    const approveClosed = await approve(
        lateA.body.id,
        {
            resolutionNote: "After close",
            expectedProcessedAt: null,
            expectedTripDataVersion: started.body.trip.dataVersion,
        },
        admin,
    ).expect(409);
    expect(approveClosed.body.code).toBe("ABSENCE_TRIP_NOT_OPEN");
    const clarifyClosed = await post(
        `/api/absence-requests/${lateA.body.id}/clarify`,
        { resolutionNote: "After close", expectedProcessedAt: null },
        admin,
    ).expect(409);
    expect(clarifyClosed.body.code).toBe("ABSENCE_TRIP_NOT_OPEN");

    const driverInboxBefore = (await inbox(driver)).body.data.length;
    const rejectedClosed = await post(
        `/api/absence-requests/${lateA.body.id}/reject`,
        {
            resolutionNote: "Trip already completed before review",
            expectedProcessedAt: null,
        },
        admin,
    ).expect(200);
    expect(rejectedClosed.body.status).toBe("REJECTED");
    expect(
        await prisma.trip.findUniqueOrThrow({ where: { id: built.trip.id } }),
    ).toEqual(tripAfterClose);
    // Post-completion rejection notifies parent/admin without pinging driver
    expect((await inbox(driver)).body.data).toHaveLength(driverInboxBefore);
    expect((await inbox(parent)).body.data[0]).toMatchObject({
        eventKind: "ABSENCE_REJECTED",
        requestId: lateA.body.id,
    });
});

it("serializes concurrent coordinator approval against driver boarding and competing decisions", async () => {
    const built = await buildDriverTrip(app, fx, admin, parent, { count: 2 });
    const started = await startTrip(built.trip.id).expect(200);
    const passengerA = await prisma.tripPassenger.findFirstOrThrow({
        where: {
            tripId: built.trip.id,
            studentId: fx.studentA.id,
            effectiveTo: null,
        },
    });
    const lateA = await submitLate(fx.studentA.id).expect(201);

    // Race 1: Coordinator APPROVE vs Driver BOARD observed before the race
    const observedBeforeRace = new Date(
        Math.max(
            new Date(started.body.trip.startedAt).getTime(),
            Date.now() - 50,
        ),
    ).toISOString();
    const [approveRes, boardRes] = await Promise.all([
        approve(
            lateA.body.id,
            {
                resolutionNote: "Concurrent approve",
                expectedProcessedAt: null,
                expectedTripDataVersion: started.body.trip.dataVersion,
            },
            admin,
        ),
        post(
            `/api/bus-trips/${built.trip.id}/attendance/manual`,
            {
                operationKey: randomUUID(),
                tripPassengerId: passengerA.id,
                expectedAssignmentId: started.body.assignment.id,
                eventKind: "BOARD",
                occurredAt: observedBeforeRace,
                reason: "Concurrent board",
            },
            driver,
        ),
    ]);
    // Whether BOARD commits first (blocking APPROVE) or APPROVE commits first (closing v1 at a later instant),
    // the driver's already-observed BOARD is preserved so the student enters reconciliation.
    expect(boardRes.status).toBe(200);
    expect(boardRes.body.attendanceStatus).toBe("ON_BOARD");
    const finalPassengerA = await prisma.tripPassenger.findFirstOrThrow({
        where: {
            tripId: built.trip.id,
            studentId: fx.studentA.id,
            effectiveTo: null,
        },
    });
    const finalEventsA = await prisma.attendanceEvent.count({
        where: { tripId: built.trip.id, studentId: fx.studentA.id },
    });
    expect(finalEventsA).toBe(1);
    if (approveRes.status === 200) {
        expect(finalPassengerA.disposition).toBe("ABSENT_APPROVED");
    } else {
        expect(approveRes.status).toBe(409);
        expect(approveRes.body.code).toBe("TRIP_VERSION_CONFLICT");
        expect(finalPassengerA.disposition).toBe("EXPECTED");
    }

    // Race 2: Two competing coordinator decisions on student B's late request
    const studentB = built.demands[1]!.studentId;
    const lateB = await submitLate(studentB).expect(201);
    const versionAfterBoard = (
        await get("/api/absence-requests/" + lateB.body.id).expect(200)
    ).body.context.trip.dataVersion;
    const [decideApprove, decideReject] = await Promise.all([
        approve(
            lateB.body.id,
            {
                resolutionNote: "Coordinator 1 approves",
                expectedProcessedAt: null,
                expectedTripDataVersion: versionAfterBoard,
            },
            admin,
        ),
        post(
            `/api/absence-requests/${lateB.body.id}/reject`,
            {
                resolutionNote: "Coordinator 2 rejects",
                expectedProcessedAt: null,
            },
            admin,
        ),
    ]);
    expect([decideApprove.status, decideReject.status].sort()).toEqual([
        200, 409,
    ]);
    const loser = decideApprove.status === 409 ? decideApprove : decideReject;
    expect(loser.body.code).toBe("ABSENCE_ALREADY_DECIDED");
});

it("gates late decision writes behind ABSENCE_DECISIONS_ENABLED and enforces unique request identity per trip in Postgres", async () => {
    const built = await buildDriverTrip(app, fx, admin, parent, { count: 1 });
    await startTrip(built.trip.id).expect(200);
    const late = await submitLate(fx.studentA.id).expect(201);

    delete process.env.ABSENCE_DECISIONS_ENABLED;
    await get("/api/absence-requests/pending", admin).expect(200);
    await get(`/api/absence-requests/${late.body.id}`, admin).expect(200);
    await approve(
        late.body.id,
        {
            resolutionNote: "Blocked while disabled",
            expectedProcessedAt: null,
            expectedTripDataVersion: 2,
        },
        admin,
    ).expect(503);
    await post(
        `/api/absence-requests/${late.body.id}/reject`,
        {
            resolutionNote: "Blocked while disabled",
            expectedProcessedAt: null,
        },
        admin,
    ).expect(503);
    await post(
        `/api/absence-requests/${late.body.id}/clarify`,
        { resolutionNote: "Blocked while disabled", expectedProcessedAt: null },
        admin,
    ).expect(503);

    process.env.ABSENCE_DECISIONS_ENABLED = "true";
    await post(
        `/api/absence-requests/${late.body.id}/reject`,
        {
            resolutionNote: "Declined by coordinator",
            expectedProcessedAt: null,
        },
        admin,
    ).expect(200);

    // Even if an older backend instance ignores REJECTED on replay, Postgres blocks inserting a duplicate row for the same trip/day.
    const saved = await prisma.absenceRequest.findUniqueOrThrow({
        where: { id: late.body.id },
    });
    await expect(
        prisma.absenceRequest.create({
            data: {
                schoolId: saved.schoolId,
                registrationDayId: saved.registrationDayId,
                tripId: saved.tripId,
                submittedById: saved.submittedById,
                submittedAt: new Date(),
                appliedAt: null,
                status: "PENDING_COORDINATOR",
            },
        }),
    ).rejects.toMatchObject({ code: "P2002" });
});

it("rejects stale clarification retries so a lost response cannot overwrite a newer coordinator clarification", async () => {
    const built = await buildDriverTrip(app, fx, admin, parent, { count: 1 });
    await startTrip(built.trip.id).expect(200);
    const late = await submitLate(fx.studentA.id).expect(201);

    const secondAdminUser = await prisma.userAccount.create({
        data: {
            schoolId: fx.schoolA.id,
            email: "admin-a-2@gw.test",
            displayName: "Second Coordinator",
            role: "SCHOOL_ADMIN",
            status: "ACTIVE",
            activatedAt: new Date(),
            passwordHash: await bcrypt.hash(TEST_PASSWORD, 10),
        },
    });
    const secondAdmin = await loginAs(app, secondAdminUser.email);

    // Coordinator 1 records the initial clarification
    const first = await post(
        `/api/absence-requests/${late.body.id}/clarify`,
        {
            resolutionNote: "Coordinator 1: waiting for parent callback",
            expectedProcessedAt: null,
        },
        admin,
    ).expect(200);
    const notifAfterFirst = await prisma.notification.count();

    // Coordinator 1 replays the lost initial request -> rejected with ABSENCE_VERSION_CONFLICT, no duplicate notification
    const replayFirst = await post(
        `/api/absence-requests/${late.body.id}/clarify`,
        {
            resolutionNote: "Coordinator 1: waiting for parent callback",
            expectedProcessedAt: null,
        },
        admin,
    ).expect(409);
    expect(replayFirst.body.code).toBe("ABSENCE_VERSION_CONFLICT");
    expect(await prisma.notification.count()).toBe(notifAfterFirst);

    // Coordinator 2 intentionally updates the clarification using the observed processedAt token
    const second = await post(
        `/api/absence-requests/${late.body.id}/clarify`,
        {
            resolutionNote: "Coordinator 2: driver confirmed stop not reached",
            expectedProcessedAt: first.body.processedAt,
        },
        secondAdmin,
    ).expect(200);
    expect(second.body).toMatchObject({
        status: "NEEDS_CLARIFICATION",
        processedBy: { id: secondAdminUser.id },
        resolutionNote: "Coordinator 2: driver confirmed stop not reached",
    });
    const notifAfterSecond = await prisma.notification.count();

    // Stale replay from Coordinator 1 (against null or first.processedAt) cannot overwrite Coordinator 2's note
    for (const staleToken of [null, first.body.processedAt]) {
        const stale = await post(
            `/api/absence-requests/${late.body.id}/clarify`,
            {
                resolutionNote: "Coordinator 1: stale retry",
                expectedProcessedAt: staleToken,
            },
            admin,
        ).expect(409);
        expect(stale.body.code).toBe("ABSENCE_VERSION_CONFLICT");
    }
    expect(await prisma.notification.count()).toBe(notifAfterSecond);

    const saved = await get(
        `/api/absence-requests/${late.body.id}`,
        admin,
    ).expect(200);
    expect(saved.body).toMatchObject({
        status: "NEEDS_CLARIFICATION",
        processedBy: { id: secondAdminUser.id },
        processedAt: second.body.processedAt,
        resolutionNote: "Coordinator 2: driver confirmed stop not reached",
    });

    // Stale expectedProcessedAt on approve and reject is also rejected cleanly
    const staleApprove = await approve(
        late.body.id,
        {
            resolutionNote: "Approving stale state",
            expectedProcessedAt: first.body.processedAt,
            expectedTripDataVersion: 2,
        },
        admin,
    ).expect(409);
    expect(staleApprove.body.code).toBe("ABSENCE_VERSION_CONFLICT");
    const staleReject = await post(
        `/api/absence-requests/${late.body.id}/reject`,
        {
            resolutionNote: "Rejecting stale state",
            expectedProcessedAt: null,
        },
        admin,
    ).expect(409);
    expect(staleReject.body.code).toBe("ABSENCE_VERSION_CONFLICT");

    // Audit trail captures the displaced processedAt and processedById
    const audits = await prisma.auditLog.findMany({
        where: {
            subjectKind: "ABSENCE_REQUEST",
            subjectReference: late.body.id,
            action: "absence.clarification_requested",
        },
        orderBy: { occurredAt: "asc" },
    });
    expect(audits).toHaveLength(2);
    expect(audits[1]!.changeSummary).toMatchObject({
        before: {
            status: "NEEDS_CLARIFICATION",
            processedById: fx.adminA.id,
            processedAt: first.body.processedAt,
        },
        after: {
            status: "NEEDS_CLARIFICATION",
            processedById: secondAdminUser.id,
            processedAt: second.body.processedAt,
        },
    });
});

it("preserves a driver BOARD observed before late approval so the student enters reconciliation and can alight", async () => {
    const built = await buildDriverTrip(app, fx, admin, parent, { count: 1 });
    const started = await startTrip(built.trip.id).expect(200);
    const passengerV1 = await prisma.tripPassenger.findFirstOrThrow({
        where: {
            tripId: built.trip.id,
            studentId: fx.studentA.id,
            effectiveTo: null,
        },
    });
    const observedAt = new Date().toISOString();
    const late = await submitLate(fx.studentA.id).expect(201);
    const approved = await approve(
        late.body.id,
        {
            resolutionNote: "Approved before driver's unsaved BOARD arrived",
            expectedProcessedAt: null,
            expectedTripDataVersion: started.body.trip.dataVersion,
        },
        admin,
    ).expect(200);
    const passengerV2Id = approved.body.context.passenger.id;

    // A BOARD observed BEFORE late approval (against v1, occurredAt < v1.effectiveTo) commits cleanly
    const boardKey = randomUUID();
    const boarded = await post(
        `/api/bus-trips/${built.trip.id}/attendance/manual`,
        {
            operationKey: boardKey,
            tripPassengerId: passengerV1.id,
            expectedAssignmentId: started.body.assignment.id,
            eventKind: "BOARD",
            occurredAt: observedAt,
            reason: "Observed boarding prior to late approval",
        },
        driver,
    ).expect(200);
    expect(boarded.body.attendanceStatus).toBe("ON_BOARD");

    // Student is now ON_BOARD in manifest and blocks trip completion until ALIGHT is recorded
    const manifest = await get(
        `/api/bus-trips/${built.trip.id}/passengers`,
        driver,
    ).expect(200);
    expect(manifest.body.passengers[0]).toMatchObject({
        id: passengerV2Id,
        disposition: "ABSENT_APPROVED",
        attendanceStatus: "ON_BOARD",
    });
    const blockedClose = await post(
        `/api/bus-trips/${built.trip.id}/complete`,
        {
            expectedDataVersion: boarded.body.dataVersion,
            expectedAssignmentId: started.body.assignment.id,
            vehicleCheckConfirmed: true,
        },
        driver,
    ).expect(409);
    expect(blockedClose.body.code).toBe("TRIP_STUDENTS_ON_BOARD");

    // After refresh, driver records ALIGHT against v2 and completes the trip cleanly
    const alighted = await post(
        `/api/bus-trips/${built.trip.id}/attendance/manual`,
        {
            operationKey: randomUUID(),
            tripPassengerId: passengerV2Id,
            expectedAssignmentId: started.body.assignment.id,
            eventKind: "ALIGHT",
            occurredAt: new Date().toISOString(),
            reason: "Alighted at school",
        },
        driver,
    ).expect(200);
    expect(alighted.body.attendanceStatus).toBe("ALIGHTED");
    await post(
        `/api/bus-trips/${built.trip.id}/complete`,
        {
            expectedDataVersion: alighted.body.dataVersion,
            expectedAssignmentId: started.body.assignment.id,
            vehicleCheckConfirmed: true,
        },
        driver,
    ).expect(200);
});

it("preserves both pre-approval BOARD and pre-approval ALIGHT on the superseded EXPECTED passenger version at their true times", async () => {
    const built = await buildDriverTrip(app, fx, admin, parent, { count: 1 });
    const started = await startTrip(built.trip.id).expect(200);
    const passengerV1 = await prisma.tripPassenger.findFirstOrThrow({
        where: {
            tripId: built.trip.id,
            studentId: fx.studentA.id,
            effectiveTo: null,
        },
    });
    const startedMs = new Date(started.body.trip.startedAt).getTime();
    await new Promise((resolve) => setTimeout(resolve, 15));
    const boardAt = new Date(Math.max(startedMs + 1, Date.now() - 10));
    const alightAt = new Date(boardAt.getTime() + 5);
    await new Promise((resolve) => setTimeout(resolve, 15));

    const late = await submitLate(fx.studentA.id).expect(201);
    await approve(
        late.body.id,
        {
            resolutionNote: "Approved after both movements occurred unsaved",
            expectedProcessedAt: null,
            expectedTripDataVersion: started.body.trip.dataVersion,
        },
        admin,
    ).expect(200);

    // ALIGHT without prior BOARD is still rejected
    await post(
        `/api/bus-trips/${built.trip.id}/attendance/manual`,
        {
            operationKey: randomUUID(),
            tripPassengerId: passengerV1.id,
            expectedAssignmentId: started.body.assignment.id,
            eventKind: "ALIGHT",
            occurredAt: alightAt.toISOString(),
            reason: "Out-of-order alight",
        },
        driver,
    ).expect(409);

    // Original BOARD followed by original ALIGHT both commit on v1 at their true pre-approval times
    const boarded = await post(
        `/api/bus-trips/${built.trip.id}/attendance/manual`,
        {
            operationKey: randomUUID(),
            tripPassengerId: passengerV1.id,
            expectedAssignmentId: started.body.assignment.id,
            eventKind: "BOARD",
            occurredAt: boardAt.toISOString(),
            reason: "Pre-approval boarding",
        },
        driver,
    ).expect(200);
    expect(boarded.body.attendanceStatus).toBe("ON_BOARD");

    const alighted = await post(
        `/api/bus-trips/${built.trip.id}/attendance/manual`,
        {
            operationKey: randomUUID(),
            tripPassengerId: passengerV1.id,
            expectedAssignmentId: started.body.assignment.id,
            eventKind: "ALIGHT",
            occurredAt: alightAt.toISOString(),
            reason: "Pre-approval alighting",
        },
        driver,
    ).expect(200);
    expect(alighted.body.attendanceStatus).toBe("ALIGHTED");
    expect(alighted.body.event.occurredAt).toBe(alightAt.toISOString());

    await post(
        `/api/bus-trips/${built.trip.id}/complete`,
        {
            expectedDataVersion: alighted.body.dataVersion,
            expectedAssignmentId: started.body.assignment.id,
            vehicleCheckConfirmed: true,
        },
        driver,
    ).expect(200);
});

it("allows recording a post-cutoff BOARD after late approval on v1 or v2 while still blocking BOARD on pre-trip absences", async () => {
    const built = await buildDriverTrip(app, fx, admin, parent, { count: 3 });
    const [studentA, studentB, studentC] = built.demands.map(
        (d) => d.studentId,
    );

    // Student C gets a PRE-TRIP absence before the trip starts
    await submitLate(studentC!).expect(201);
    const started = await startTrip(built.trip.id, 2).expect(200);

    const preTripPassengerC = await prisma.tripPassenger.findFirstOrThrow({
        where: {
            tripId: built.trip.id,
            studentId: studentC!,
            effectiveTo: null,
        },
    });
    expect(preTripPassengerC.disposition).toBe("ABSENT_APPROVED");
    // Pre-trip ABSENT_APPROVED still blocks manual BOARD
    await post(
        `/api/bus-trips/${built.trip.id}/attendance/manual`,
        {
            operationKey: randomUUID(),
            tripPassengerId: preTripPassengerC.id,
            expectedAssignmentId: started.body.assignment.id,
            eventKind: "BOARD",
            occurredAt: new Date().toISOString(),
            reason: "Pre-trip absent should stay blocked",
        },
        driver,
    ).expect(409);

    // Students A and B get POST-START late absence approvals
    const passengerV1A = await prisma.tripPassenger.findFirstOrThrow({
        where: {
            tripId: built.trip.id,
            studentId: studentA!,
            effectiveTo: null,
        },
    });
    const lateA = await submitLate(studentA!).expect(201);
    const lateB = await submitLate(studentB!).expect(201);
    await approve(
        lateA.body.id,
        {
            resolutionNote: "Late approval A",
            expectedProcessedAt: null,
            expectedTripDataVersion: started.body.trip.dataVersion,
        },
        admin,
    ).expect(200);
    const approvedB = await approve(
        lateB.body.id,
        {
            resolutionNote: "Late approval B",
            expectedProcessedAt: null,
            expectedTripDataVersion: started.body.trip.dataVersion + 1,
        },
        admin,
    ).expect(200);
    const passengerV2BId = approvedB.body.context.passenger.id;

    // Driver manifest distinguishes post-start late approvals from pre-trip absences
    const refreshedManifest = await get(
        `/api/bus-trips/${built.trip.id}/passengers`,
        driver,
    ).expect(200);
    expect(refreshedManifest.body.passengers).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                student: expect.objectContaining({ id: studentA! }),
                disposition: "ABSENT_APPROVED",
                lateAbsenceApproved: true,
            }),
            expect.objectContaining({
                student: expect.objectContaining({ id: studentB! }),
                disposition: "ABSENT_APPROVED",
                lateAbsenceApproved: true,
            }),
            expect.objectContaining({
                student: expect.objectContaining({ id: studentC! }),
                disposition: "ABSENT_APPROVED",
                lateAbsenceApproved: false,
            }),
        ]),
    );

    // Wait briefly so observations are strictly AT/AFTER the late approval cutoff
    await new Promise((resolve) => setTimeout(resolve, 15));

    // Path 1: Driver still operating from previously valid v1 roster records post-cutoff BOARD + ALIGHT
    const boardA = await post(
        `/api/bus-trips/${built.trip.id}/attendance/manual`,
        {
            operationKey: randomUUID(),
            tripPassengerId: passengerV1A.id,
            expectedAssignmentId: started.body.assignment.id,
            eventKind: "BOARD",
            occurredAt: new Date().toISOString(),
            reason: "Student A boarded after late approval before driver refreshed",
        },
        driver,
    ).expect(200);
    expect(boardA.body.attendanceStatus).toBe("ON_BOARD");

    // Path 2: Driver who refreshed to post-start late-approved v2 records post-cutoff BOARD
    const boardB = await post(
        `/api/bus-trips/${built.trip.id}/attendance/manual`,
        {
            operationKey: randomUUID(),
            tripPassengerId: passengerV2BId,
            expectedAssignmentId: started.body.assignment.id,
            eventKind: "BOARD",
            occurredAt: new Date().toISOString(),
            reason: "Student B boarded after late approval on refreshed roster",
        },
        driver,
    ).expect(200);
    expect(boardB.body.attendanceStatus).toBe("ON_BOARD");

    // Reconciliation blocks completion until both boarded students alight
    const blocked = await post(
        `/api/bus-trips/${built.trip.id}/complete`,
        {
            expectedDataVersion: boardB.body.dataVersion,
            expectedAssignmentId: started.body.assignment.id,
            vehicleCheckConfirmed: true,
        },
        driver,
    ).expect(409);
    expect(blocked.body.code).toBe("TRIP_STUDENTS_ON_BOARD");

    await new Promise((resolve) => setTimeout(resolve, 10));
    await post(
        `/api/bus-trips/${built.trip.id}/attendance/manual`,
        {
            operationKey: randomUUID(),
            tripPassengerId: passengerV1A.id,
            expectedAssignmentId: started.body.assignment.id,
            eventKind: "ALIGHT",
            occurredAt: new Date().toISOString(),
            reason: "Student A alighted",
        },
        driver,
    ).expect(200);
    const alightB = await post(
        `/api/bus-trips/${built.trip.id}/attendance/manual`,
        {
            operationKey: randomUUID(),
            tripPassengerId: passengerV2BId,
            expectedAssignmentId: started.body.assignment.id,
            eventKind: "ALIGHT",
            occurredAt: new Date().toISOString(),
            reason: "Student B alighted",
        },
        driver,
    ).expect(200);

    await post(
        `/api/bus-trips/${built.trip.id}/complete`,
        {
            expectedDataVersion: alightB.body.dataVersion,
            expectedAssignmentId: started.body.assignment.id,
            vehicleCheckConfirmed: true,
        },
        driver,
    ).expect(200);
});

it("requires explicit verification and blocks a dropoff approval after school departure", async () => {
    const built = await buildDriverTrip(app, fx, admin, parent, {
        direction: "DROPOFF",
    });
    const started = await startTrip(built.trip.id).expect(200);
    const late = await submitLate(fx.studentA.id, "DROPOFF").expect(201);
    const path = "/api/absence-requests/" + late.body.id;
    const decision = {
        resolutionNote: "Confirmed with the driver",
        expectedProcessedAt: null,
        expectedTripDataVersion: started.body.trip.dataVersion,
    };
    const verification = {
        notBoarded: true,
        serviceMilestone: "BEFORE_SCHOOL_DEPARTURE",
    };
    const snapshot = () =>
        Promise.all([
            prisma.absenceRequest.findUniqueOrThrow({
                where: { id: late.body.id },
            }),
            prisma.trip.findUniqueOrThrow({ where: { id: built.trip.id } }),
            prisma.tripPassenger.findMany({
                where: { tripId: built.trip.id },
                orderBy: { id: "asc" },
            }),
            prisma.attendanceEvent.count({ where: { tripId: built.trip.id } }),
            prisma.auditLog.count(),
            prisma.notification.count(),
        ]);
    const before = await snapshot();
    await post(path + "/approve", decision).expect(400);
    await post(path + "/approve", {
        ...decision,
        verification: {
            ...verification,
            serviceMilestone: "BEFORE_PICKUP_STOP",
        },
    })
        .expect(409)
        .expect(({ body }) =>
            expect(body.code).toBe("ABSENCE_VERIFICATION_MISMATCH"),
        );
    expect(await snapshot()).toEqual(before);

    const clarified = await post(path + "/clarify", {
        resolutionNote: "Still waiting for confirmation",
        expectedProcessedAt: null,
    }).expect(200);
    const detail = await get(path).expect(200);
    expect(detail.body).toMatchObject({
        status: "NEEDS_CLARIFICATION",
        context: {
            canApprove: true,
            requiredServiceMilestone: "BEFORE_SCHOOL_DEPARTURE",
        },
    });
    await prisma.trip.update({
        where: { id: built.trip.id },
        data: { schoolDepartedAt: new Date() },
    });
    const afterDeparture = await snapshot();
    const blocked = await get(path).expect(200);
    expect(blocked.body.context).toMatchObject({
        canApprove: false,
        blockingReason: "ABSENCE_SERVICE_MILESTONE_PASSED",
    });
    const queue = await get("/api/absence-requests/pending").expect(200);
    expect(queue.body.data[0].context).toEqual(blocked.body.context);
    const approval = await post(path + "/approve", {
        ...decision,
        expectedProcessedAt: clarified.body.processedAt,
        verification,
    }).expect(409);
    expect(approval.body.code).toBe("ABSENCE_SERVICE_MILESTONE_PASSED");
    expect(await snapshot()).toEqual(afterDeparture);
});

it.each(["PICKUP", "DROPOFF"] as const)(
    "uses valid %s attendance beyond the milestone, including a late-absence predecessor",
    async (direction) => {
        const built = await buildDriverTrip(app, fx, admin, parent, {
            count: 3,
            direction,
        });
        const started = await startTrip(built.trip.id).expect(200);
        const late = await submitLate(fx.studentA.id, direction).expect(201);
        const path = "/api/absence-requests/" + late.body.id;
        const other = await prisma.tripPassenger.findFirstOrThrow({
            where: {
                tripId: built.trip.id,
                studentId: built.demands[1]!.studentId,
                effectiveTo: null,
            },
        });
        const stops = await prisma.tripStop.findMany({
            where: { tripId: built.trip.id, effectiveTo: null },
            orderBy: { sequenceNo: "asc" },
        });
        const laterStop = stops[1]!;
        const milestone =
            direction === "PICKUP"
                ? "BEFORE_PICKUP_STOP"
                : "BEFORE_SCHOOL_DEPARTURE";
        const at = new Date(started.body.trip.startedAt);
        const event = {
            schoolId: fx.schoolA.id,
            tripId: built.trip.id,
            studentId: other.studentId,
            assignmentId: started.body.assignment.id,
            tripPassengerId: other.id,
            eventKind: "BOARD",
            occurredAt: at,
            method: "MANUAL_ONLINE",
            recordedById: fx.driverA.id,
            outsideManifest: false,
        };
        await prisma.attendanceEvent.create({
            data: {
                ...event,
                tripStopId: stops[0]!.id,
                operationKey: randomUUID(),
            },
        });
        const voided = await prisma.attendanceEvent.create({
            data: {
                ...event,
                tripStopId: laterStop.id,
                operationKey: randomUUID(),
            },
        });
        await prisma.attendanceRevision.create({
            data: {
                schoolId: fx.schoolA.id,
                attendanceEventId: voided.id,
                action: "VOID",
                revisionNo: 1,
                correctedById: fx.adminA.id,
                reason: "Falsely attributed to the later stop",
                operationKey: randomUUID(),
            },
        });
        await prisma.attendanceEvent.create({
            data: {
                ...event,
                occurredAt: new Date(at.getTime() - 1),
                tripStopId: laterStop.id,
                operationKey: randomUUID(),
            },
        });
        expect((await get(path).expect(200)).body.context).toMatchObject({
            canApprove: true,
            requiredServiceMilestone: milestone,
        });
        const witness = await prisma.tripPassenger.findFirstOrThrow({
            where: {
                tripId: built.trip.id,
                studentId: built.demands[2]!.studentId,
                effectiveTo: null,
            },
        });
        const witnessRequest = await submitLate(
            witness.studentId,
            direction,
        ).expect(201);
        const approved = await post(
            "/api/absence-requests/" + witnessRequest.body.id + "/approve",
            {
                resolutionNote: "Confirmed with the driver before departure",
                expectedProcessedAt: null,
                expectedTripDataVersion: started.body.trip.dataVersion,
                verification: { notBoarded: true, serviceMilestone: milestone },
            },
        ).expect(200);
        const recorded = await post(
            "/api/bus-trips/" + built.trip.id + "/attendance/manual",
            {
                operationKey: randomUUID(),
                tripPassengerId: witness.id,
                expectedAssignmentId: started.body.assignment.id,
                eventKind: "BOARD",
                occurredAt: approved.body.appliedAt,
                tripStopId: laterStop.id,
                reason: "Observed boarding at a later service point",
            },
            driver,
        ).expect(200);
        expect((await get(path).expect(200)).body.context).toMatchObject({
            canApprove: false,
            blockingReason: "ABSENCE_SERVICE_MILESTONE_PASSED",
        });
        const response = await post(path + "/approve", {
            resolutionNote: "Verified with the driver",
            expectedProcessedAt: null,
            expectedTripDataVersion: recorded.body.dataVersion,
            verification: {
                notBoarded: true,
                serviceMilestone: milestone,
            },
        }).expect(409);
        expect(response.body.code).toBe("ABSENCE_SERVICE_MILESTONE_PASSED");
        expect((await get(path).expect(200)).body.status).toBe(
            "PENDING_COORDINATOR",
        );
    },
);

it("records a verified dropoff approval after the previous clarification timestamp", async () => {
    const built = await buildDriverTrip(app, fx, admin, parent, {
        direction: "DROPOFF",
    });
    const started = await startTrip(built.trip.id).expect(200);
    const late = await submitLate(fx.studentA.id, "DROPOFF").expect(201);
    const path = "/api/absence-requests/" + late.body.id;
    await post(path + "/clarify", {
        resolutionNote: "Waiting for the driver",
        expectedProcessedAt: null,
    }).expect(200);
    const previous = new Date(Date.now() + 60_000);
    await prisma.absenceRequest.update({
        where: { id: late.body.id },
        data: { processedAt: previous },
    });
    const verification = {
        notBoarded: true,
        serviceMilestone: "BEFORE_SCHOOL_DEPARTURE",
    };
    const approved = await post(path + "/approve", {
        resolutionNote: "Driver confirmed the bus is still at school",
        expectedProcessedAt: previous.toISOString(),
        expectedTripDataVersion: started.body.trip.dataVersion,
        verification,
    }).expect(200);
    expect(approved.body.processedAt).toBe(
        new Date(previous.getTime() + 1).toISOString(),
    );
    expect(approved.body.appliedAt).toBe(approved.body.processedAt);
    const audit = await prisma.auditLog.findFirstOrThrow({
        where: {
            subjectReference: late.body.id,
            action: "absence.approved_late",
        },
    });
    expect(audit.changeSummary).toMatchObject({ after: { verification } });
});
