import { randomUUID } from "node:crypto";
import type { Express } from "express";
import { beforeAll, beforeEach, expect, it } from "vitest";
import request from "supertest";
import prisma from "../../src/config/prisma";
import redis from "../../src/config/redis";
import {
    resultStudentsResponse,
    tripResultsResponse,
} from "../../src/modules/operations/trips";
import { resetAndSeed, type Fixture } from "./fixtures";
import { buildDriverTrip, replacementDriver } from "./helpers/driver-trip";
import { loadApp, loginAs } from "./helpers/login";

let app: Express,
    fx: Fixture,
    admin: string[],
    parent: string[],
    driver: string[];
const base = "/api/trip-results";
const date = { dateFrom: "2026-09-08", dateTo: "2026-09-08" };
const search = (cookies: string[], query: object = date) =>
    request(app).get(base).set("Cookie", cookies).query(query);
const roster = (cookies: string[], tripId: string, query: object = {}) =>
    request(app)
        .get(base + "/" + tripId + "/students")
        .set("Cookie", cookies)
        .query(query);
async function child(tripId: string, studentId: string, cookies = parent) {
    const response = await roster(cookies, tripId, { studentId })
        .expect(200)
        .expect("Cache-Control", "no-store");
    const page = resultStudentsResponse.parse(response.body);
    expect(page.metadata.totalCount).toBe(1);
    return page.data[0]!;
}
async function build(
    count: number,
    direction: "PICKUP" | "DROPOFF" = "PICKUP",
) {
    const result = await buildDriverTrip(app, fx, admin, parent, {
        count,
        direction,
    });
    await prisma.guardianLink.updateMany({
        where: { guardianAccountId: fx.parentA.id },
        data: { effectiveFrom: new Date("2000-01-01Z") },
    });
    return result;
}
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

it("validates the range and roles, distinguishes empty and unprepared manifests, and paginates tied trips", async () => {
    const day = { dateFrom: "2026-09-01", dateTo: "2026-09-01" };
    await request(app).get(base).query(day).expect(401);
    await search(driver, day).expect(403);
    await search(await loginAs(app, fx.superAdmin.email), day).expect(403);
    for (const query of [
        {},
        { ...day, dateFrom: "2026-09-02" },
        { ...day, dateTo: "2026-10-02" },
        { ...day, dateFrom: "2026-02-30" },
        { ...day, schoolId: fx.schoolB.id },
        { ...day, limit: 101 },
    ]) {
        await search(admin, query).expect(400);
    }
    await roster(admin, "invalid").expect(400);
    await roster(admin, fx.tripA.id, { direction: "PICKUP" }).expect(400);
    const first = await search(admin, day)
        .expect(200)
        .expect("Cache-Control", "no-store");
    const { timezone } = await prisma.school.findUniqueOrThrow({
        where: { id: fx.schoolA.id },
        select: { timezone: true },
    });
    expect(first.body.metadata.schoolTimezone).toBe(timezone);
    expect(tripResultsResponse.parse(first.body).data).toMatchObject([
        { id: fx.tripA.id, manifestPreparedAt: null },
    ]);
    expect(
        (await search(parent, day).expect(200)).body.metadata.totalCount,
    ).toBe(0);
    await roster(parent, fx.tripA.id).expect(404);
    const other = await loginAs(app, fx.adminB.email);
    const unknown = await roster(other, randomUUID()).expect(404);
    expect((await roster(other, fx.tripA.id).expect(404)).body.detail).toBe(
        unknown.body.detail,
    );
    await search(admin, { ...day, studentId: fx.studentB.id }).expect(404);
    const built = await build(0, "DROPOFF");
    const tie = await prisma.trip.update({
        where: { id: built.trip.id },
        data: {
            serviceDate: fx.tripA.serviceDate,
            plannedStartAt: fx.tripA.plannedStartAt,
        },
    });
    await request(app)
        .post("/api/bus-trips/" + tie.id + "/cancel")
        .set("Cookie", admin)
        .send({
            reason: "Schedule changed",
            expectedDataVersion: tie.dataVersion,
        })
        .expect(200);
    const ids = [tie.id, fx.tripA.id].sort();
    for (const [index, id] of ids.entries()) {
        const { body } = await search(admin, {
            ...day,
            dateTo: "2026-10-01",
            page: index + 1,
            limit: 1,
        }).expect(200);
        expect(body.data.map((t: { id: string }) => t.id)).toEqual([id]);
        expect(body.metadata.totalCount).toBe(2);
    }
    const filtered = await search(admin, {
        ...day,
        direction: "DROPOFF",
    }).expect(200);
    expect(filtered.body.data).toMatchObject([
        {
            id: tie.id,
            status: "CANCELLED",
            manifestPreparedAt: expect.any(String),
        },
    ]);
    expect((await roster(admin, tie.id).expect(200)).body).toMatchObject({
        data: [],
        metadata: { schoolTimezone: timezone },
    });
    expect(
        (await search(admin, date).expect(200)).body.metadata.totalCount,
    ).toBe(0);
});

it("scopes counts and bookmarked evidence to the same current and historical tracking grant", async () => {
    const { trip, demands } = await build(2);
    const [first, second] = demands;
    const where = {
        guardianAccountId: fx.parentA.id,
        studentId: first!.studentId,
    };
    await prisma.guardianLink.updateMany({
        where,
        data: { canRequest: false },
    });
    expect(
        (await roster(parent, trip.id, { limit: 1 }).expect(200)).body.metadata,
    ).toMatchObject({ totalCount: 2, nextPage: 2 });
    await prisma.guardianLink.updateMany({
        where: { studentId: second!.studentId },
        data: { canTrack: false },
    });
    const future = new Date(Date.now() + 86_400_000);
    // An overlapping, time-limited grant must not duplicate the child.
    await prisma.guardianLink.create({
        data: {
            ...where,
            schoolId: fx.schoolA.id,
            canTrack: true,
            canRequest: false,
            confirmedById: fx.adminA.id,
            effectiveFrom: new Date("2000-01-02Z"),
            effectiveTo: future,
        },
    });
    const page = await roster(parent, trip.id, { limit: 1 }).expect(200);
    expect(page.body.metadata).toMatchObject({ totalCount: 1, nextPage: null });
    expect(page.text).not.toContain(second!.studentId);
    expect(page.body.data[0].evidence).toBeNull();
    expect(
        (await roster(admin, trip.id).expect(200)).body.metadata.totalCount,
    ).toBe(2);
    await roster(parent, trip.id, { studentId: second!.studentId }).expect(404);
    await search(parent, { ...date, studentId: second!.studentId }).expect(404);
    expect((await search(parent).expect(200)).body.data).toMatchObject([
        { id: trip.id, assignments: null },
    ]);
    await child(trip.id, first!.studentId);
    await prisma.guardianLink.updateMany({
        where,
        data: { effectiveTo: new Date() },
    });
    await roster(parent, trip.id, { studentId: first!.studentId }).expect(404);
    expect((await search(parent).expect(200)).body.metadata.totalCount).toBe(0);
    await prisma.guardianLink.create({
        data: {
            ...where,
            schoolId: fx.schoolA.id,
            canTrack: true,
            canRequest: false,
            confirmedById: fx.adminA.id,
            effectiveFrom: new Date(
                Math.max(Date.now(), Date.parse(trip.plannedStartAt) + 1),
            ),
        },
    });
    await search(parent, { ...date, tripId: trip.id }).expect(404);
    await roster(parent, trip.id).expect(404);
    await prisma.userAccount.update({
        where: { id: fx.parentA.id },
        data: { status: "INACTIVE" },
    });
    await search(parent).expect(403);
    await prisma.school.update({
        where: { id: fx.schoolA.id },
        data: { status: "INACTIVE" },
    });
    await roster(admin, trip.id).expect(403);
});

it("keeps original and corrected identities scoped and preserves the decision recorded at close", async () => {
    const { trip, demands } = await build(2);
    const original = demands[0]!.studentId,
        sibling = demands[1]!.studentId;
    const path = "/api/bus-trips/" + trip.id;
    const start = await request(app)
        .post(path + "/start")
        .set("Cookie", driver)
        .send({
            expectedDataVersion: trip.dataVersion,
            sourceDeviceKey: "results-phone",
        })
        .expect(200);
    const passenger = await prisma.tripPassenger.findFirstOrThrow({
        where: { tripId: trip.id, studentId: original, effectiveTo: null },
    });
    const observedStop = await prisma.tripStop.findFirstOrThrow({
        where: { tripId: trip.id, id: { not: passenger.tripStopId } },
    });
    const assignmentId = start.body.assignment.id;
    const move = (eventKind: string) =>
        request(app)
            .post(path + "/attendance/manual")
            .set("Cookie", driver)
            .send({
                eventKind,
                occurredAt: new Date().toISOString(),
                expectedAssignmentId: assignmentId,
                tripPassengerId: passenger.id,
                tripStopId: observedStop.id,
                operationKey: randomUUID(),
                reason: "Observed at stop",
            });
    const board = (await move("BOARD").expect(200)).body.event;
    expect((await child(trip.id, original)).attendanceStatus).toBe("ON_BOARD");
    const alight = (await move("ALIGHT").expect(200)).body;
    const receipt = await request(app)
        .post(path + "/complete")
        .set("Cookie", driver)
        .send({
            expectedDataVersion: alight.dataVersion,
            expectedAssignmentId: assignmentId,
            vehicleCheckConfirmed: true,
        })
        .expect(200);
    const before = await child(trip.id, original);
    expect(before).toMatchObject({
        attendanceStatus: "ALIGHTED",
        disposition: "NONE",
        evidence: { closeItem: { result: "RECONCILED" } },
    });
    expect(await child(trip.id, sibling)).toMatchObject({
        attendanceStatus: "NOT_BOARDED",
        disposition: "NONE",
        evidence: { assignments: [], movements: [], closeItem: null },
    });
    const corrected = await prisma.attendanceRevision.create({
        data: {
            schoolId: fx.schoolA.id,
            attendanceEventId: board.id,
            revisionNo: 1,
            action: "REPLACE",
            effectiveStudentId: sibling,
            effectiveAssignmentId: assignmentId,
            effectiveEventKind: "BOARD",
            effectiveOccurredAt: new Date(board.occurredAt),
            correctedById: fx.adminA.id,
            reason: "Private coordinator note",
            operationKey: randomUUID(),
        },
    });
    const state = await prisma.trip.findUniqueOrThrow({
        where: { id: trip.id },
    });
    await prisma.guardianLink.updateMany({
        where: { studentId: sibling },
        data: { canTrack: false },
    });
    const after = await child(trip.id, original);
    expect(after.attendanceStatus).toBe("REVIEW_REQUIRED");
    expect(after.evidence?.movements[0]).toMatchObject({
        eventId: board.id,
        effect: "REMOVED",
        revisions: [],
    });
    expect(after.evidence?.closeItem).toEqual(before.evidence?.closeItem);
    expect(JSON.stringify(after)).not.toContain(corrected.id);
    await prisma.guardianLink.updateMany({
        where: { studentId: original },
        data: { canTrack: false },
    });
    await prisma.guardianLink.updateMany({
        where: { studentId: sibling },
        data: { canTrack: true },
    });
    const recipient = await child(trip.id, sibling);
    expect(recipient).toMatchObject({
        attendanceStatus: "ON_BOARD",
        evidence: {
            movements: [
                {
                    eventId: null,
                    original: null,
                    originalMethod: null,
                    passenger: null,
                    effect: "REPLACED",
                    revisions: [
                        { id: corrected.id, replacement: { assignmentId } },
                    ],
                },
            ],
        },
    });
    for (const privateValue of [
        original,
        board.id,
        passenger.id,
        observedStop.id,
        corrected.reason,
    ]) {
        expect(JSON.stringify(recipient)).not.toContain(privateValue);
    }
    const { body } = await search(admin, { ...date, tripId: trip.id }).expect(
        200,
    );
    expect(body.data[0]).toMatchObject({
        status: "COMPLETED",
        completedAt: receipt.body.trip.completedAt,
        closeCheck: {
            vehicleCheckedAt:
                receipt.body.reconciliation.vehicleCheckConfirmedAt,
        },
        assignments: [{ id: assignmentId, vehicleId: fx.busA.id }],
    });
    expect(
        await prisma.trip.findUniqueOrThrow({ where: { id: trip.id } }),
    ).toEqual(state);
    expect(
        await prisma.attendanceEvent.count({ where: { tripId: trip.id } }),
    ).toBe(2);
    await prisma.attendanceRevision.create({
        data: {
            schoolId: fx.schoolA.id,
            attendanceEventId: board.id,
            revisionNo: 2,
            previousRevisionId: corrected.id,
            action: "VOID",
            correctedById: fx.adminA.id,
            reason: "Void corrected boarding",
            operationKey: randomUUID(),
        },
    });
    const resolvedAt = new Date();
    const validResolution = await prisma.studentTripResolution.create({
        data: {
            schoolId: fx.schoolA.id,
            tripId: trip.id,
            studentId: sibling,
            kind: "PICKUP_NO_SHOW",
            outcome: "ABSENT_CONFIRMED",
            attendanceEventId: board.id,
            caseKey: randomUUID(),
            revisionNo: 1,
            openedAt: resolvedAt,
            resolvedAt,
            resolvedById: fx.adminA.id,
        },
    });
    const resolvedSibling = await child(trip.id, sibling);
    expect(resolvedSibling).toMatchObject({
        attendanceStatus: "NOT_BOARDED",
        disposition: "ABSENT_CONFIRMED",
        evidence: {
            movements: [{ eventId: null, effect: "REMOVED" }],
            resolutions: [
                { id: validResolution.id, status: "ABSENT_CONFIRMED" },
            ],
        },
    });
    expect(JSON.stringify(resolvedSibling)).not.toContain(board.id);
    const foreignResolution = await prisma.studentTripResolution.create({
        data: {
            schoolId: fx.schoolA.id,
            tripId: trip.id,
            studentId: sibling,
            kind: "PICKUP_NO_SHOW",
            outcome: "ABSENT_CONFIRMED",
            attendanceEventId: alight.event.id,
            caseKey: randomUUID(),
            revisionNo: 1,
            openedAt: resolvedAt,
            resolvedAt,
            resolvedById: fx.adminA.id,
        },
    });
    expect(await child(trip.id, sibling)).toMatchObject({
        disposition: "REVIEW_REQUIRED",
        evidence: {
            resolutions: expect.arrayContaining([
                expect.objectContaining({
                    id: validResolution.id,
                    status: "ABSENT_CONFIRMED",
                }),
                expect.objectContaining({
                    id: foreignResolution.id,
                    status: "REVIEW_REQUIRED",
                }),
            ]),
        },
    });
});

it("distinguishes applied absences, explicit resolutions, contradictory evidence and a missing boarding", async () => {
    const { trip, demands } = await build(3, "DROPOFF");
    const [absent, pending, expected] = demands;
    const applied = await request(app)
        .post("/api/absence-requests")
        .set("Cookie", parent)
        .send({
            studentId: absent!.studentId,
            serviceDate: date.dateFrom,
            direction: "DROPOFF",
            reason: "Private note",
        })
        .expect(201);
    expect(await child(trip.id, absent!.studentId)).toMatchObject({
        disposition: "ABSENT_APPROVED",
        attendanceStatus: "NOT_BOARDED",
        evidence: { absence: { id: applied.body.id } },
    });
    const verification = {
        schoolId: fx.schoolA.id,
        tripId: trip.id,
        studentId: pending!.studentId,
        kind: "DROPOFF_VERIFICATION",
        outcome: "PENDING",
        openedAt: new Date(),
        caseKey: randomUUID(),
        revisionNo: 1,
    };
    const open = await prisma.studentTripResolution.create({
        data: verification,
    });
    expect((await child(trip.id, pending!.studentId)).disposition).toBe(
        "VERIFICATION_PENDING",
    );
    const confirm = {
        ...verification,
        revisionNo: 2,
        previousResolutionId: open.id,
        outcome: "ABSENT_CONFIRMED",
        resolvedAt: new Date(),
        resolvedById: fx.adminA.id,
    };
    await prisma.studentTripResolution.create({ data: confirm });
    expect((await child(trip.id, pending!.studentId)).disposition).toBe(
        "ABSENT_CONFIRMED",
    );
    expect(await child(trip.id, expected!.studentId)).toMatchObject({
        plan: { version: 1 },
        attendanceStatus: "NOT_BOARDED",
        disposition: "NONE",
    });
    await prisma.studentTripResolution.create({
        data: { ...verification, caseKey: randomUUID() },
    });
    expect((await child(trip.id, pending!.studentId)).disposition).toBe(
        "REVIEW_REQUIRED",
    );
    await prisma.studentTripResolution.create({
        data: {
            ...confirm,
            revisionNo: 1,
            caseKey: randomUUID(),
            previousResolutionId: null,
            studentId: expected!.studentId,
            resolvedById: null,
        },
    });
    expect((await child(trip.id, expected!.studentId)).disposition).toBe(
        "REVIEW_REQUIRED",
    );
});

it("reads retired passenger and stop versions, outside-manifest movements and a change of actual vehicle", async () => {
    const { trip } = await build(1);
    const start = await request(app)
        .post("/api/bus-trips/" + trip.id + "/start")
        .set("Cookie", driver)
        .send({
            expectedDataVersion: trip.dataVersion,
            sourceDeviceKey: "history-phone",
        })
        .expect(200);
    const schoolId = fx.schoolA.id,
        tripId: string = trip.id,
        studentId = fx.studentA.id;
    const assignmentId: string = start.body.assignment.id;
    const old = await prisma.tripPassenger.findFirstOrThrow({
        where: { tripId, studentId, effectiveTo: null },
        include: { tripStopIdRef: true },
    });
    const event = await request(app)
        .post("/api/bus-trips/" + tripId + "/attendance/manual")
        .set("Cookie", driver)
        .send({
            eventKind: "BOARD",
            occurredAt: new Date().toISOString(),
            expectedAssignmentId: assignmentId,
            tripPassengerId: old.id,
            tripStopId: old.tripStopId,
            operationKey: randomUUID(),
            reason: "Observed boarding",
        })
        .expect(200);
    const other = await prisma.student.create({
        data: {
            schoolId,
            studentCode: "OUTSIDE",
            fullName: "Outside student",
            status: "ACTIVE",
        },
    });
    const observedAt = new Date(event.body.event.occurredAt);
    const boundary = new Date(observedAt.getTime() + 1);
    const outsider = await prisma.attendanceEvent.create({
        data: {
            schoolId,
            tripId,
            studentId: other.id,
            assignmentId,
            eventKind: "BOARD",
            occurredAt: observedAt,
            method: "MANUAL_ONLINE",
            recordedById: fx.driverA.id,
            outsideManifest: true,
            operationKey: randomUUID(),
        },
    });
    const replacement = await prisma.vehicle.create({
        data: {
            schoolId,
            code: "REPLACEMENT",
            plateNumber: "REPLACE",
            studentCapacity: 20,
            status: "AVAILABLE",
        },
    });
    await prisma.tripAssignment.update({
        where: { id: assignmentId },
        data: { effectiveTo: boundary },
    });
    const next = await prisma.tripAssignment.create({
        data: {
            schoolId,
            tripId,
            previousAssignmentId: assignmentId,
            vehicleId: replacement.id,
            driverId: fx.resourcesA.driver.id,
            assignedById: fx.adminA.id,
            effectiveFrom: boundary,
        },
    });
    await prisma.studentTransfer.create({
        data: {
            schoolId,
            studentId,
            fromAssignmentId: assignmentId,
            toAssignmentId: next.id,
            occurredAt: boundary,
            confirmedById: fx.driverA.id,
            reason: "Observed handover",
            operationKey: randomUUID(),
        },
    });
    const stop = old.tripStopIdRef;
    await prisma.tripStop.update({
        where: { id: stop.id },
        data: { effectiveTo: boundary },
    });
    const newStop = await prisma.tripStop.create({
        data: {
            schoolId,
            tripId,
            logicalStopKey: stop.logicalStopKey,
            versionNo: 2,
            previousStopId: stop.id,
            stopId: stop.stopId,
            sequenceNo: stop.sequenceNo,
            plannedAt: stop.plannedAt,
            stopSnapshot: { name: "Updated stop" },
            effectiveFrom: boundary,
            changedById: fx.adminA.id,
        },
    });
    await prisma.tripPassenger.update({
        where: { id: old.id },
        data: { effectiveTo: boundary },
    });
    const latestPassenger = await prisma.tripPassenger.create({
        data: {
            schoolId,
            tripId,
            studentId,
            versionNo: 2,
            previousPassengerId: old.id,
            registrationDayId: old.registrationDayId,
            disposition: "EXPECTED",
            tripStopId: newStop.id,
            effectiveFrom: boundary,
        },
    });
    expect(
        (await roster(admin, tripId).expect(200)).body.metadata.totalCount,
    ).toBe(2);
    expect(
        (await roster(parent, tripId).expect(200)).body.metadata.totalCount,
    ).toBe(1);
    expect(await child(tripId, studentId)).toMatchObject({
        attendanceStatus: "REVIEW_REQUIRED",
        plan: { version: 2, stop: { name: "Updated stop" } },
        evidence: {
            movements: [
                {
                    passenger: {
                        passengerId: old.id,
                        version: 1,
                        stop: { tripStopId: stop.id, version: 1 },
                    },
                },
            ],
            assignments: [
                { vehicleId: fx.busA.id },
                { vehicleId: replacement.id },
            ],
            transfers: [
                { fromAssignmentId: assignmentId, toAssignmentId: next.id },
            ],
        },
    });
    await prisma.guardianLink.create({
        data: {
            schoolId,
            studentId: other.id,
            guardianAccountId: fx.parentA.id,
            canTrack: true,
            canRequest: false,
            confirmedById: fx.adminA.id,
            effectiveFrom: new Date("2000-01-01Z"),
        },
    });
    expect(
        (await search(parent, { ...date, studentId: other.id }).expect(200))
            .body.metadata.totalCount,
    ).toBe(1);
    expect(await child(tripId, other.id)).toMatchObject({
        plan: null,
        hasOutsideManifestObservation: true,
        attendanceStatus: "ON_BOARD",
        evidence: {
            movements: [
                {
                    eventId: outsider.id,
                    outsideManifest: true,
                    passenger: null,
                },
            ],
            assignments: [{ vehicleId: fx.busA.id }],
            transfers: [],
        },
    });
    const revision = {
        schoolId,
        attendanceEventId: outsider.id,
        correctedById: fx.adminA.id,
        reason: "Duplicate",
    };
    const corrected = await prisma.attendanceRevision.create({
        data: {
            ...revision,
            action: "REPLACE",
            revisionNo: 1,
            effectiveStudentId: studentId,
            effectiveEventKind: "BOARD",
            effectiveOccurredAt: observedAt,
            effectiveAssignmentId: assignmentId,
            operationKey: randomUUID(),
        },
    });
    expect(await child(tripId, studentId)).toMatchObject({
        hasOutsideManifestObservation: false,
        evidence: {
            movements: expect.arrayContaining([
                expect.objectContaining({
                    eventId: null,
                    outsideManifest: null,
                    revisions: [expect.objectContaining({ id: corrected.id })],
                }),
            ]),
        },
    });
    await prisma.attendanceRevision.create({
        data: {
            ...revision,
            action: "VOID",
            revisionNo: 2,
            previousRevisionId: corrected.id,
            operationKey: randomUUID(),
        },
    });
    expect((await roster(admin, tripId).expect(200)).body.data).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                student: expect.objectContaining({ id: other.id }),
                hasOutsideManifestObservation: true,
                evidence: null,
            }),
            expect.objectContaining({
                student: expect.objectContaining({ id: studentId }),
                hasOutsideManifestObservation: false,
                evidence: null,
            }),
        ]),
    );
    expect(await child(tripId, other.id)).toMatchObject({
        attendanceStatus: "NOT_BOARDED",
        hasOutsideManifestObservation: true,
        evidence: { movements: [{ effect: "REMOVED" }] },
    });
    await prisma.attendanceRevision.create({
        data: {
            ...revision,
            action: "VOID",
            revisionNo: 4,
            operationKey: randomUUID(),
        },
    });
    expect((await child(tripId, other.id)).attendanceStatus).toBe(
        "REVIEW_REQUIRED",
    );
    const retiredAt = new Date(Date.now() + 60_000);
    await prisma.tripPassenger.update({
        where: { id: latestPassenger.id },
        data: { effectiveTo: retiredAt },
    });
    expect(await child(tripId, studentId)).toMatchObject({
        plan: null,
        hasOutsideManifestObservation: false,
        updatedAt: retiredAt.toISOString(),
    });
});

it("resolves cross-trip transfer segments only when the caller is authorized on both trips", async () => {
    const { trip, schedule } = await build(1);
    const start = await request(app)
        .post("/api/bus-trips/" + trip.id + "/start")
        .set("Cookie", driver)
        .send({
            expectedDataVersion: trip.dataVersion,
            sourceDeviceKey: "cross-trip-phone",
        })
        .expect(200);
    const schoolId = fx.schoolA.id;
    const studentId = fx.studentA.id;
    const fromAssignmentId: string = start.body.assignment.id;
    const otherVehicle = await prisma.vehicle.create({
        data: {
            schoolId,
            code: "CROSS-BUS",
            plateNumber: "CROSS-01",
            studentCapacity: 20,
            status: "AVAILABLE",
        },
    });
    const trip1 = await prisma.trip.findUniqueOrThrow({
        where: { id: trip.id },
    });
    const earlierStart = new Date(trip1.plannedStartAt.getTime() - 86_400_000);
    const otherTrip = await prisma.trip.create({
        data: {
            schoolId,
            scheduleId: schedule.id,
            scheduleKey: schedule.scheduleKey,
            serviceDate: new Date("2026-09-07Z"),
            direction: "PICKUP",
            plannedStartAt: earlierStart,
            initialVehicleId: otherVehicle.id,
            initialDriverId: fx.resourcesA.driver.id,
            operatingPolicyId: trip1.operatingPolicyId,
            status: "OPEN",
            startedAt: earlierStart,
            startedById: fx.driverA.id,
            dataVersion: 1,
        },
    });
    const handoverAt = new Date();
    const otherAssignment = await prisma.tripAssignment.create({
        data: {
            schoolId,
            tripId: otherTrip.id,
            vehicleId: otherVehicle.id,
            driverId: fx.resourcesA.driver.id,
            assignedById: fx.adminA.id,
            effectiveFrom: earlierStart,
        },
    });
    const transfer = await prisma.studentTransfer.create({
        data: {
            schoolId,
            studentId,
            fromAssignmentId,
            toAssignmentId: otherAssignment.id,
            occurredAt: handoverAt,
            confirmedById: fx.driverA.id,
            reason: "Cross-trip vehicle handoff",
            operationKey: randomUUID(),
        },
    });

    // 1. Coordinator is authorized on both trips: sees full handoff and both segments with tripId
    expect(await child(trip.id, studentId, admin)).toMatchObject({
        attendanceStatus: "REVIEW_REQUIRED",
        evidence: {
            transfers: [
                {
                    id: transfer.id,
                    fromAssignmentId,
                    toAssignmentId: otherAssignment.id,
                },
            ],
            assignments: expect.arrayContaining([
                expect.objectContaining({
                    id: fromAssignmentId,
                    tripId: trip.id,
                    vehicleId: fx.busA.id,
                }),
                expect.objectContaining({
                    id: otherAssignment.id,
                    tripId: otherTrip.id,
                    vehicleId: otherVehicle.id,
                }),
            ]),
        },
    });

    // 2. Parent whose tracking grant covers both planned start times sees both sides
    await prisma.guardianLink.updateMany({
        where: { schoolId, studentId, guardianAccountId: fx.parentA.id },
        data: { effectiveFrom: new Date("2000-01-01Z") },
    });
    expect(await child(trip.id, studentId, parent)).toMatchObject({
        evidence: {
            transfers: [
                {
                    id: transfer.id,
                    fromAssignmentId,
                    toAssignmentId: otherAssignment.id,
                },
            ],
            assignments: expect.arrayContaining([
                expect.objectContaining({
                    id: fromAssignmentId,
                    tripId: trip.id,
                    vehicleId: fx.busA.id,
                }),
                expect.objectContaining({
                    id: otherAssignment.id,
                    tripId: otherTrip.id,
                    vehicleId: otherVehicle.id,
                }),
            ]),
        },
    });

    // 3. Parent whose tracking grant starts after otherTrip.plannedStartAt must not see otherTrip evidence
    await prisma.guardianLink.updateMany({
        where: { schoolId, studentId, guardianAccountId: fx.parentA.id },
        data: {
            effectiveFrom: new Date(earlierStart.getTime() + 60_000),
        },
    });
    const scopedParent = await child(trip.id, studentId, parent);
    expect(scopedParent).toMatchObject({
        evidence: {
            transfers: [
                {
                    id: transfer.id,
                    fromAssignmentId,
                    toAssignmentId: null,
                },
            ],
            assignments: [
                expect.objectContaining({
                    id: fromAssignmentId,
                    tripId: trip.id,
                    vehicleId: fx.busA.id,
                }),
            ],
        },
    });
    for (const restricted of [
        otherTrip.id,
        otherAssignment.id,
        otherVehicle.id,
    ]) {
        expect(JSON.stringify(scopedParent)).not.toContain(restricted);
    }
});

it("QD-036 exposes the actual drivers before and after a same-vehicle handover", async () => {
    const { trip } = await build(1);
    const start = await request(app)
        .post("/api/bus-trips/" + trip.id + "/start")
        .set("Cookie", driver)
        .send({
            expectedDataVersion: trip.dataVersion,
            sourceDeviceKey: "review-phone",
        })
        .expect(200);
    const old = await prisma.tripAssignment.findUniqueOrThrow({
        where: { id: start.body.assignment.id },
    });
    const { profile } = await replacementDriver(app, fx.schoolA.id);
    const passenger = await prisma.tripPassenger.findFirstOrThrow({
        where: {
            tripId: trip.id,
            studentId: fx.studentA.id,
            effectiveTo: null,
        },
    });
    const boarded = await request(app)
        .post("/api/bus-trips/" + trip.id + "/attendance/manual")
        .set("Cookie", driver)
        .send({
            eventKind: "BOARD",
            occurredAt: new Date().toISOString(),
            expectedAssignmentId: old.id,
            tripPassengerId: passenger.id,
            tripStopId: passenger.tripStopId,
            operationKey: randomUUID(),
            reason: "Observed boarding before driver handover",
        })
        .expect(200);
    const boundary = new Date(Date.parse(boarded.body.event.occurredAt) + 1);
    await prisma.tripAssignment.update({
        where: { id: old.id },
        data: { effectiveTo: boundary },
    });
    await prisma.tripAssignment.create({
        data: {
            schoolId: old.schoolId,
            tripId: old.tripId,
            previousAssignmentId: old.id,
            vehicleId: old.vehicleId,
            driverId: profile.id,
            assignedById: fx.adminA.id,
            effectiveFrom: boundary,
        },
    });
    const response = await search(admin, { ...date, tripId: trip.id }).expect(
        200,
    );
    const segments = tripResultsResponse.parse(response.body).data[0]!
        .assignments;
    expect(response.body.data[0].plannedVehicleCode).toBe(fx.busA.code);
    expect(response.body.data[0].assignments).toMatchObject([
        {
            vehicleCode: fx.busA.code,
            driverName: fx.resourcesA.driver.fullName,
        },
        { vehicleCode: fx.busA.code, driverName: profile.fullName },
    ]);
    expect(segments?.map((a) => a.vehicleId)).toEqual([
        old.vehicleId,
        old.vehicleId,
    ]);
    expect(segments?.map((a) => a.driverId)).toEqual([
        old.driverId,
        profile.id,
    ]);
    expect(
        (await child(trip.id, fx.studentA.id, admin)).evidence?.assignments.map(
            (segment) => segment.driverId,
        ),
    ).toEqual([old.driverId, profile.id]);
    expect(await child(trip.id, fx.studentA.id)).toMatchObject({
        evidence: {
            assignments: [
                {
                    id: old.id,
                    driverId: null,
                    driverName: null,
                    vehicleCode: fx.busA.code,
                },
            ],
            movements: [{ originalMethod: "MANUAL_ONLINE" }],
        },
    });
});

it("UC-GST-005 preserves a saved absence after dispatch retires the roster entry", async () => {
    const { trip, demands, assignmentPath, route, point } = await build(1);
    const demand = demands[0]!;
    const applied = await request(app)
        .post("/api/absence-requests")
        .set("Cookie", parent)
        .send({
            studentId: demand.studentId,
            serviceDate: date.dateFrom,
            direction: "PICKUP",
        })
        .expect(201);
    expect(await child(trip.id, demand.studentId)).toMatchObject({
        disposition: "ABSENT_APPROVED",
        evidence: { absence: { id: applied.body.id } },
    });
    await request(app)
        .put(assignmentPath + "/" + demand.dayId)
        .set("Cookie", admin)
        .send({ expectedAssignmentId: demand.assignmentId, target: null })
        .expect(200);
    const regenerated = await request(app)
        .post("/api/bus-trips/" + trip.id + "/passengers/regenerate")
        .set("Cookie", admin)
        .send({ expectedDataVersion: 2, preserveAppliedAbsences: true })
        .expect(200);
    expect(regenerated.body.passengers).toEqual([]);
    const saved = await prisma.absenceRequest.findUniqueOrThrow({
        where: { id: applied.body.id },
    });
    expect(saved).toMatchObject({ status: "APPLIED", tripId: trip.id });
    const response = await roster(admin, trip.id).expect(200);
    const page = resultStudentsResponse.parse(response.body);
    const parentPage = tripResultsResponse.parse(
        (await search(parent).expect(200)).body,
    );
    expect({
        coordinatorStudents: page.data.map((row) => row.student.id),
        parentTrips: parentPage.data.map((row) => row.id),
    }).toEqual({
        coordinatorStudents: [demand.studentId],
        parentTrips: [trip.id],
    });
    expect(await child(trip.id, demand.studentId)).toMatchObject({
        plan: null,
        disposition: "ABSENT_APPROVED",
        attendanceStatus: "NOT_BOARDED",
        evidence: {
            absence: {
                id: applied.body.id,
                appliedAt: saved.appliedAt?.toISOString(),
            },
        },
    });
    const grant = {
        studentId: demand.studentId,
        guardianAccountId: fx.parentA.id,
    };
    await prisma.guardianLink.updateMany({
        where: grant,
        data: { canTrack: false },
    });
    expect((await search(parent).expect(200)).body.metadata.totalCount).toBe(0);
    await roster(parent, trip.id, { studentId: demand.studentId }).expect(404);
    await prisma.guardianLink.updateMany({
        where: grant,
        data: { canTrack: true },
    });

    await request(app)
        .put(assignmentPath + "/" + demand.dayId)
        .set("Cookie", admin)
        .send({
            expectedAssignmentId: null,
            target: { routeId: route.id, plannedStopId: point.id },
        })
        .expect(200);
    await request(app)
        .post("/api/bus-trips/" + trip.id + "/passengers/regenerate")
        .set("Cookie", admin)
        .send({ expectedDataVersion: 3, preserveAppliedAbsences: true })
        .expect(200);
    expect(await child(trip.id, demand.studentId)).toMatchObject({
        plan: { version: 3 },
        disposition: "ABSENT_APPROVED",
        evidence: { absence: { id: applied.body.id } },
    });
    const current = await prisma.tripPassenger.findFirstOrThrow({
        where: {
            tripId: trip.id,
            studentId: demand.studentId,
            effectiveTo: null,
        },
    });
    await prisma.tripPassenger.update({
        where: { id: current.id },
        data: { disposition: "EXPECTED", absenceRequestId: null },
    });
    expect(await child(trip.id, demand.studentId)).toMatchObject({
        plan: { passengerId: current.id },
        disposition: "NONE",
        evidence: { absence: { id: applied.body.id } },
    });
});

it("rejects the already-ended receiving assignment at the handover boundary", async () => {
    const { trip } = await build(1);
    const start = await request(app)
        .post("/api/bus-trips/" + trip.id + "/start")
        .set("Cookie", driver)
        .send({
            expectedDataVersion: trip.dataVersion,
            sourceDeviceKey: "review-phone",
        })
        .expect(200);
    const old = await prisma.tripAssignment.findUniqueOrThrow({
        where: { id: start.body.assignment.id },
    });
    const vehicle = await prisma.vehicle.create({
        data: {
            schoolId: old.schoolId,
            code: "REVIEW-OTHER",
            plateNumber: "REVIEW-OTHER",
            studentCapacity: 10,
            status: "AVAILABLE",
        },
    });
    const from = new Date(old.effectiveFrom.getTime() + 1000);
    const to = new Date(from.getTime() + 1000);
    await prisma.tripAssignment.update({
        where: { id: old.id },
        data: { effectiveTo: from },
    });
    const next = await prisma.tripAssignment.create({
        data: {
            schoolId: old.schoolId,
            tripId: old.tripId,
            previousAssignmentId: old.id,
            vehicleId: vehicle.id,
            driverId: old.driverId,
            assignedById: fx.adminA.id,
            effectiveFrom: from,
            effectiveTo: to,
        },
    });
    const moved = await prisma.tripAssignment.create({
        data: {
            schoolId: old.schoolId,
            tripId: old.tripId,
            previousAssignmentId: next.id,
            vehicleId: old.vehicleId,
            driverId: old.driverId,
            assignedById: fx.adminA.id,
            effectiveFrom: to,
        },
    });
    await prisma.studentTransfer.create({
        data: {
            schoolId: old.schoolId,
            studentId: fx.studentA.id,
            fromAssignmentId: moved.id,
            toAssignmentId: next.id,
            occurredAt: to,
            confirmedById: fx.driverA.id,
            reason: "Review cutover fixture",
            operationKey: randomUUID(),
        },
    });
    const detail = await child(trip.id, fx.studentA.id, admin);
    expect(detail.attendanceStatus).toBe("REVIEW_REQUIRED");
    expect(detail.evidence?.transfers[0]).toMatchObject({
        fromAssignmentId: moved.id,
        toAssignmentId: null,
    });
});
