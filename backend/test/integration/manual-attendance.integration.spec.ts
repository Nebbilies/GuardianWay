import { randomUUID } from "node:crypto";
import bcrypt from "bcrypt";
import { Prisma } from "@prisma/client";
import { beforeAll, beforeEach, afterEach, expect, it, vi } from "vitest";
import type { Express } from "express";
import request from "supertest";
import prisma from "../../src/config/prisma";
import redis from "../../src/config/redis";
import { resetAndSeed, TEST_PASSWORD, type Fixture } from "./fixtures";
import { buildDriverTrip } from "./helpers/driver-trip";
import { loadApp, loginAs } from "./helpers/login";
import {
    manualAttendanceResponse,
    manifestSchema,
    tripStartResponseSchema,
} from "../../src/modules/operations/trips";
import { attendanceRepository } from "../../src/modules/operations/trips/attendance.repository";
import { manifestRepository } from "../../src/modules/operations/trips/manifest.repository";
import { auditRepository } from "../../src/modules/system/audit/audit.repository";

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
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const post = (id: string, body: object, cookies = driver) =>
    request(app)
        .post("/api/bus-trips/" + id + "/attendance/manual")
        .set("Cookie", cookies)
        .send(body);
async function read(id: string, cookies = driver) {
    const result = await request(app)
        .get("/api/bus-trips/" + id + "/passengers")
        .set("Cookie", cookies)
        .expect(200);
    const manifest = manifestSchema.parse(result.body);
    // Parsing alone would strip unexpected fields, including private evidence.
    expect(result.body).toEqual(manifest);
    return manifest;
}
async function open(count = 1, direction: "PICKUP" | "DROPOFF" = "PICKUP") {
    const built = await buildDriverTrip(app, fx, admin, parent, {
        count,
        direction,
    });
    const id: string = built.trip.id;
    const started = await request(app)
        .post("/api/bus-trips/" + id + "/start")
        .set("Cookie", driver)
        .send({
            expectedDataVersion: built.trip.dataVersion,
            sourceDeviceKey: "attendance-phone",
        })
        .expect(200);
    const { assignment, trip } = tripStartResponseSchema.parse(started.body);
    const { passengers } = await read(id);
    const board = {
        operationKey: randomUUID(),
        tripPassengerId: passengers[0]?.id ?? randomUUID(),
        expectedAssignmentId: assignment.id,
        eventKind: "BOARD",
        occurredAt: assignment.effectiveFrom,
        reason: "Thẻ không đọc được.",
    };
    return { id, board, passengers, assignment, trip };
}
const next = (body: object) => ({ ...body, operationKey: randomUUID() });
const alight = (body: object) => ({
    ...next(body),
    eventKind: "ALIGHT",
    occurredAt: new Date().toISOString(),
});
const audits = () =>
    prisma.auditLog.findMany({ where: { action: "trip.attendance.recorded" } });
const events = (id: string) =>
    prisma.attendanceEvent.findMany({
        where: { tripId: id },
        orderBy: { occurredAt: "asc" },
    });

it.each(["PICKUP", "DROPOFF"] as const)(
    "confirms one %s ride and recovers the original receipt after alighting",
    async (direction) => {
        const { id, board, passengers, trip, assignment } = await open(
            2,
            direction,
        );
        const [first, second] = passengers;
        expect(first!.tripStopId).toBe(second!.tripStopId);
        const input = { ...board, tripStopId: trip.stops[0]!.id };
        const recorded = (await post(id, input).expect(200)).body;
        expect(manualAttendanceResponse.parse(recorded)).toEqual(recorded);
        expect(recorded).toMatchObject({
            attendanceStatus: "ON_BOARD",
            dataVersion: trip.dataVersion + 1,
            replayed: false,
            event: {
                tripId: id,
                studentId: first!.student.id,
                tripPassengerId: first!.id,
                assignmentId: assignment.id,
                vehicleId: assignment.vehicleId,
                tripStopId: input.tripStopId,
                method: "MANUAL_ONLINE",
                eventKind: "BOARD",
                occurredAt: input.occurredAt,
            },
        });
        expect(JSON.stringify(recorded)).not.toContain(input.reason);
        expect(JSON.stringify(recorded)).not.toContain(input.operationKey);
        const retry = {
            ...input,
            operationKey: input.operationKey.toUpperCase(),
            reason: " " + input.reason + " ",
            occurredAt: input.occurredAt.replace("Z", "+00:00"),
        };
        expect((await post(id, retry).expect(200)).body).toEqual({
            ...recorded,
            replayed: true,
        });
        const aboard = await read(id);
        expect(aboard.passengers[0]).toMatchObject({
            attendanceStatus: "ON_BOARD",
            disposition: "EXPECTED",
            attendance: [{ kind: "BOARD", occurredAt: input.occurredAt }],
        });
        expect(aboard.passengers[1]).toEqual(second);
        expect(await read(id, admin)).toEqual(aboard);

        const exit = { ...alight(board), tripStopId: trip.stops[1]!.id };
        const rawExit = (await post(id, exit).expect(200)).body;
        const done = manualAttendanceResponse.parse(rawExit);
        expect(rawExit).toEqual(done);
        expect(done).toMatchObject({
            attendanceStatus: "ALIGHTED",
            dataVersion: trip.dataVersion + 2,
            replayed: false,
            event: { tripStopId: exit.tripStopId, eventKind: "ALIGHT" },
        });
        expect((await post(id, input).expect(200)).body).toEqual({
            ...recorded,
            attendanceStatus: "ALIGHTED",
            dataVersion: done.dataVersion,
            replayed: true,
        });
        expect((await post(id, exit).expect(200)).body).toEqual({
            ...done,
            replayed: true,
        });
        const final = await read(id, admin);
        expect(final).toEqual(await read(id));
        expect(final.passengers[0]).toEqual({
            ...first,
            attendanceStatus: "ALIGHTED",
            attendance: [
                { kind: "BOARD", occurredAt: board.occurredAt },
                { kind: "ALIGHT", occurredAt: exit.occurredAt },
            ],
        });
        expect(final.passengers[1]).toEqual(second);
        expect(final.trip.dataVersion).toBe(done.dataVersion);
        const saved = await events(id);
        expect(saved).toHaveLength(2);
        const log = await audits();
        expect(log).toHaveLength(2);
        for (const [i, event] of saved.entries()) {
            expect(event).toMatchObject({
                recordedById: fx.driverA.id,
                schoolId: fx.schoolA.id,
                reason: board.reason,
                assignmentId: assignment.id,
                method: "MANUAL_ONLINE",
                outsideManifest: false,
                cardAssignmentId: null,
                sourceReference: null,
                relatedEventId: null,
                operationKey: i === 0 ? board.operationKey : exit.operationKey,
            });
            expect(event.createdAt.getTime()).toBeGreaterThanOrEqual(
                event.occurredAt.getTime(),
            );
            expect(
                log.find((a) => a.subjectReference === event.id),
            ).toMatchObject({
                actorId: fx.driverA.id,
                schoolId: fx.schoolA.id,
                subjectKind: "ATTENDANCE_EVENT",
                reason: board.reason,
                changeSummary: {
                    before: { dataVersion: trip.dataVersion + i },
                    after: {
                        dataVersion: trip.dataVersion + i + 1,
                        eventKind: event.eventKind,
                    },
                },
            });
        }
        expect(
            await prisma.trip.findUniqueOrThrow({ where: { id } }),
        ).toMatchObject({
            status: "OPEN",
            schoolDepartedAt: null,
            dataVersion: done.dataVersion,
        });
        expect(
            await prisma.trackingSession.count({
                where: { assignmentId: assignment.id },
            }),
        ).toBe(1);
    },
);

it("rejects every changed operation field and never toggles a student's status", async () => {
    const { id, board, trip, passengers } = await open(2);
    const input = { ...board, tripStopId: trip.stops[0]!.id };
    await post(id, alight(board))
        .expect(409)
        .expect(({ body }) =>
            expect(body.code).toBe("ATTENDANCE_TRANSITION_INVALID"),
        );
    await post(id, input).expect(200);
    for (const patch of [
        { tripPassengerId: passengers[1]!.id },
        { expectedAssignmentId: randomUUID() },
        { tripStopId: undefined },
        { reason: "Different" },
        { eventKind: "ALIGHT" },
        {
            occurredAt: new Date(
                Date.parse(board.occurredAt) + 1,
            ).toISOString(),
        },
    ]) {
        const response = await post(id, { ...input, ...patch }).expect(409);
        expect(response.body.code).toBe("ATTENDANCE_OPERATION_CONFLICT");
        expect(response.text).not.toContain(input.reason);
        expect(response.text).not.toContain(input.operationKey);
    }
    expect((await post(id, next(board)).expect(409)).body.code).toBe(
        "ATTENDANCE_TRANSITION_INVALID",
    );
    expect(
        (
            await post(id, {
                ...alight(board),
                occurredAt: board.occurredAt,
            }).expect(409)
        ).body.code,
    ).toBe("ATTENDANCE_TIME_INVALID");
    const exit = alight(board);
    const response = await post(id, exit).expect(200);
    expect(response.body.event.tripStopId).toBeNull();
    for (const attempt of [next(exit), next(board)]) {
        expect((await post(id, attempt).expect(409)).body.code).toBe(
            "ATTENDANCE_TRANSITION_INVALID",
        );
    }
    expect(await events(id)).toHaveLength(2);
    expect(await audits()).toHaveLength(2);
});

it("enforces endpoint roles, scoped lookups, strict input and the live account even on replay", async () => {
    const { id, board } = await open();
    await request(app)
        .post("/api/bus-trips/" + id + "/attendance/manual")
        .send(board)
        .expect(401);
    for (const cookies of [
        admin,
        parent,
        await loginAs(app, fx.superAdmin.email),
    ]) {
        await post(id, board, cookies).expect(403);
    }
    const foreign = await prisma.userAccount.findUniqueOrThrow({
        where: { id: fx.resourcesB.driver.accountId! },
    });
    await post(id, board, await loginAs(app, foreign.email)).expect(404);
    for (const other of [fx.tripB.id, randomUUID()]) {
        await post(other, board).expect(404);
    }
    for (const extra of [
        { reason: " " },
        { driverId: fx.driverA.id },
        { occurredAt: "2026-12-15" },
        { eventKind: "OTHER" },
    ]) {
        await post(id, { ...board, ...extra }).expect(400);
    }
    await post("bad-id", board).expect(400);
    await post(id, { ...board, tripPassengerId: randomUUID() }).expect(404);
    expect(await events(id)).toHaveLength(0);
    await post(id, board).expect(200);
    await prisma.driverProfile.update({
        where: { id: fx.resourcesA.driver.id },
        data: { deletedAt: new Date() },
    });
    await post(id, board).expect(403);
    await prisma.driverProfile.update({
        where: { id: fx.resourcesA.driver.id },
        data: { deletedAt: null },
    });
    await prisma.school.update({
        where: { id: fx.schoolA.id },
        data: { status: "INACTIVE" },
    });
    await post(id, board).expect(403);
    await prisma.school.update({
        where: { id: fx.schoolA.id },
        data: { status: "ACTIVE" },
    });
    await prisma.userAccount.update({
        where: { id: fx.driverA.id },
        data: { status: "LOCKED" },
    });
    await post(id, board).expect(403);
    await post(id, alight(board)).expect(403);
    expect(await events(id)).toHaveLength(1);
    expect(await audits()).toHaveLength(1);
});

it("rejects planned, cancelled, unprepared and closed writes but recovers an authorized receipt after completion", async () => {
    const { id, board } = await open();
    const invalid = async (
        tripId: string,
        body: object,
        code = "TRIP_NOT_OPEN",
    ) => {
        expect((await post(tripId, body).expect(409)).body.code).toBe(code);
    };
    await invalid(fx.tripA.id, board);
    await prisma.trip.update({
        where: { id: fx.tripA.id },
        data: { status: "CANCELLED", cancelledAt: new Date() },
    });
    await invalid(fx.tripA.id, board);
    const trip = await prisma.trip.findUniqueOrThrow({ where: { id } });
    await prisma.trip.update({
        where: { id },
        data: { passengerManifestPreparedAt: null },
    });
    await invalid(id, board, "ATTENDANCE_CONTEXT_INVALID");
    await prisma.trip.update({
        where: { id },
        data: { passengerManifestPreparedAt: trip.passengerManifestPreparedAt },
    });
    const original = (await post(id, board).expect(200)).body;
    await post(id, alight(board)).expect(200);
    await prisma.trip.update({
        where: { id },
        data: { status: "COMPLETED", completedAt: new Date() },
    });
    await invalid(id, next(board));
    expect((await post(id, board).expect(200)).body).toMatchObject({
        event: original.event,
        attendanceStatus: "ALIGHTED",
        replayed: true,
    });
    expect(await events(id)).toHaveLength(2);
    expect(await audits()).toHaveLength(2);
});

it("checks the effective stop, passenger, assignment, timestamps and disposition before writing", async () => {
    const { id, board } = await open();
    const start = Date.parse(board.occurredAt);
    const foreignStop = await prisma.tripStop.findFirstOrThrow({
        where: { tripId: fx.tripB.id },
    });
    for (const data of [
        { expectedAssignmentId: randomUUID() },
        { tripStopId: foreignStop.id },
    ]) {
        expect(
            (await post(id, { ...board, ...data }).expect(409)).body.code,
        ).toBe("ATTENDANCE_CONTEXT_INVALID");
    }
    for (const time of [new Date(start - 1), new Date(start + 86400000)]) {
        expect(
            (
                await post(id, {
                    ...board,
                    occurredAt: time.toISOString(),
                }).expect(409)
            ).body.code,
        ).toBe("ATTENDANCE_TIME_INVALID");
    }
    const where = { id: board.tripPassengerId };
    await prisma.tripPassenger.update({
        where,
        data: { effectiveTo: new Date(start + 1) },
    });
    await post(id, board).expect(409);
    await prisma.tripPassenger.update({
        where,
        data: { effectiveTo: null, disposition: "ABSENT_APPROVED" },
    });
    await post(id, board).expect(409);
    expect(await events(id)).toHaveLength(0);
    await prisma.tripPassenger.update({
        where,
        data: { disposition: "EXPECTED" },
    });
    const end = new Date(start + 60000);
    await prisma.tripAssignment.update({
        where: { id: board.expectedAssignmentId },
        data: { effectiveTo: end },
    });
    vi.setSystemTime(new Date(start + 50));
    const confirmed = (await post(id, board).expect(200)).body;
    expect(confirmed.event.createdAt).toBe(new Date(start + 50).toISOString());
    await prisma.tripPassenger.update({
        where,
        data: { disposition: "ABSENT_APPROVED" },
    });
    expect(
        (await post(id, alight(board)).expect(200)).body.attendanceStatus,
    ).toBe("ALIGHTED");
    vi.setSystemTime(end);
    await post(id, board).expect(403);
});

it("keeps an empty roster empty", async () => {
    const { id, board } = await open(0);
    await post(id, board).expect(404);
    expect((await read(id)).passengers).toEqual([]);
    expect(await events(id)).toHaveLength(0);
});

async function replacementDriver() {
    const schoolId = fx.schoolA.id;
    const user = await prisma.userAccount.create({
        data: {
            schoolId,
            email: "replacement@gw.test",
            displayName: "Replacement driver",
            role: "DRIVER",
            status: "ACTIVE",
            activatedAt: new Date(),
            passwordHash: await bcrypt.hash(TEST_PASSWORD, 10),
        },
    });
    const profile = await prisma.driverProfile.create({
        data: {
            schoolId,
            accountId: user.id,
            code: "REPLACEMENT",
            fullName: "Replacement driver",
            phone: "0900000001",
            status: "AVAILABLE",
        },
    });
    return { user, profile, cookies: await loginAs(app, user.email) };
}

it("uses the current driver, accepts an alight on the same vehicle and denies the former driver even on retry", async () => {
    const { id, board, assignment } = await open();
    const other = await replacementDriver();
    await post(id, board, other.cookies).expect(403);
    await post(id, board).expect(200);
    const switchAt = new Date();
    const replacement = await prisma.tripAssignment.create({
        data: {
            schoolId: fx.schoolA.id,
            tripId: id,
            vehicleId: assignment.vehicleId,
            driverId: other.profile.id,
            previousAssignmentId: assignment.id,
            effectiveFrom: switchAt,
            effectiveTo: new Date(+switchAt + 60000),
            assignedById: fx.adminA.id,
        },
    });
    await post(id, board).expect(403);
    await post(id, board, other.cookies).expect(403);
    await prisma.tripAssignment.update({
        where: { id: assignment.id },
        data: { effectiveTo: switchAt },
    });
    await post(id, board).expect(403);
    expect((await post(id, board, other.cookies).expect(409)).body.code).toBe(
        "ATTENDANCE_OPERATION_CONFLICT",
    );
    const stale = alight(board);
    expect((await post(id, stale, other.cookies).expect(409)).body.code).toBe(
        "ATTENDANCE_CONTEXT_INVALID",
    );
    expect((await read(id, other.cookies)).passengers[0]).toMatchObject({
        attendanceStatus: "ON_BOARD",
        attendance: [{ kind: "BOARD", occurredAt: board.occurredAt }],
    });
    const exit = { ...stale, expectedAssignmentId: replacement.id };
    expect(
        (await post(id, exit, other.cookies).expect(200)).body.event,
    ).toMatchObject({
        assignmentId: replacement.id,
        vehicleId: assignment.vehicleId,
    });
    expect((await events(id)).map((e) => e.recordedById)).toEqual([
        fx.driverA.id,
        other.user.id,
    ]);
});

it("keeps card history across passenger versions and flags revision evidence only for affected pupils", async () => {
    const { id, board, passengers } = await open(3);
    const schoolId = fx.schoolA.id;
    const passenger = await prisma.tripPassenger.findUniqueOrThrow({
        where: { id: board.tripPassengerId },
    });
    const card = await prisma.attendanceEvent.create({
        data: {
            schoolId,
            tripId: id,
            studentId: passenger.studentId,
            tripPassengerId: passenger.id,
            assignmentId: board.expectedAssignmentId,
            eventKind: "BOARD",
            method: "CARD",
            occurredAt: new Date(board.occurredAt),
            recordedById: fx.driverA.id,
            outsideManifest: false,
            operationKey: randomUUID(),
        },
    });
    const at = new Date();
    await prisma.tripPassenger.update({
        where: { id: passenger.id },
        data: { effectiveTo: at },
    });
    const revised = await prisma.tripPassenger.create({
        data: {
            schoolId,
            tripId: id,
            studentId: passenger.studentId,
            previousPassengerId: passenger.id,
            versionNo: 2,
            registrationDayId: passenger.registrationDayId,
            tripStopId: passenger.tripStopId,
            disposition: "EXPECTED",
            effectiveFrom: at,
        },
    });
    expect((await read(id)).passengers[0]).toMatchObject({
        id: revised.id,
        attendanceStatus: "ON_BOARD",
    });
    expect(
        (
            await post(id, {
                ...alight(board),
                tripPassengerId: revised.id,
            }).expect(200)
        ).body.attendanceStatus,
    ).toBe("ALIGHTED");
    await prisma.attendanceRevision.create({
        data: {
            schoolId,
            attendanceEventId: card.id,
            revisionNo: 1,
            action: "REPLACE",
            effectiveStudentId: passengers[1]!.student.id,
            correctedById: fx.adminA.id,
            reason: "Correction",
            operationKey: randomUUID(),
        },
    });
    const view = await read(id);
    expect(view.passengers.map((p) => p.attendanceStatus)).toEqual([
        "REVIEW_REQUIRED",
        "REVIEW_REQUIRED",
        "NOT_BOARDED",
    ]);
    expect(view.passengers[0]!.attendance.map((e) => e.kind)).toEqual([
        "BOARD",
        "ALIGHT",
    ]);
    await post(id, { ...board, tripPassengerId: passengers[1]!.id }).expect(
        409,
    );
});

// Seed inconsistent links that pass the school's foreign keys but cannot
// be produced by the manual attendance endpoint.
function seedBoarding(
    tripId: string,
    studentId: string,
    input: Awaited<ReturnType<typeof open>>["board"] & { tripStopId?: string },
) {
    return prisma.attendanceEvent.create({
        data: {
            schoolId: fx.schoolA.id,
            tripId,
            studentId,
            tripPassengerId: input.tripPassengerId,
            assignmentId: input.expectedAssignmentId,
            tripStopId: input.tripStopId,
            eventKind: input.eventKind,
            method: "MANUAL_ONLINE",
            occurredAt: new Date(input.occurredAt),
            recordedById: fx.driverA.id,
            reason: input.reason,
            outsideManifest: false,
            operationKey: input.operationKey,
        },
    });
}

it.each(["before the start", "at the end"] as const)(
    "flags a boarding %s of its assignment window without changing history",
    async (boundary) => {
        const { id, board, assignment, passengers, trip } = await open(2);
        const effectiveFrom = new Date(assignment.effectiveFrom).getTime();
        const switchAt = new Date(effectiveFrom + 1);
        await prisma.tripAssignment.update({
            where: { id: assignment.id },
            data: { effectiveTo: switchAt },
        });
        const replacement = await prisma.tripAssignment.create({
            data: {
                schoolId: fx.schoolA.id,
                tripId: id,
                driverId: assignment.driverId,
                vehicleId: assignment.vehicleId,
                previousAssignmentId: assignment.id,
                effectiveFrom: switchAt,
                assignedById: fx.adminA.id,
            },
        });
        const occurredAt =
            boundary === "before the start"
                ? new Date(effectiveFrom - 1).toISOString()
                : switchAt.toISOString();
        const input = { ...board, occurredAt };
        const original = await seedBoarding(
            id,
            passengers[0]!.student.id,
            input,
        );

        const manifest = await read(id);
        const retry = await post(id, input);
        const exit = await post(id, {
            ...alight(board),
            expectedAssignmentId: replacement.id,
        });
        expect({
            status: manifest.passengers[0]!.attendanceStatus,
            retry: [retry.status, retry.body.code],
            exit: [exit.status, exit.body.code],
        }).toEqual({
            status: "REVIEW_REQUIRED",
            retry: [409, "ATTENDANCE_CONTEXT_INVALID"],
            exit: [409, "ATTENDANCE_TRANSITION_INVALID"],
        });
        expect(manifest.passengers[0]!.attendance).toEqual([
            { kind: "BOARD", occurredAt },
        ]);
        expect(manifest.passengers[1]).toEqual(passengers[1]);
        expect(manifest.trip.dataVersion).toBe(trip.dataVersion);
        expect(await read(id)).toEqual(manifest);
        expect(await events(id)).toEqual([original]);
        expect(await audits()).toHaveLength(0);
    },
);

it("blocks a contradictory student and passenger link without moving its boarding to another student", async () => {
    const { id, board, passengers, trip } = await open(3);
    const [, second, third] = passengers;
    await seedBoarding(id, second!.student.id, board);
    const view = await read(id);
    expect(view.passengers.map((p) => p.attendanceStatus)).toEqual([
        "REVIEW_REQUIRED",
        "REVIEW_REQUIRED",
        "NOT_BOARDED",
    ]);
    expect(view.passengers[0]!.attendance).toEqual([]);
    expect(view.passengers[1]!.attendance).toEqual([
        { kind: "BOARD", occurredAt: board.occurredAt },
    ]);
    expect(view.passengers[2]).toEqual(third);
    const retry = await post(id, board).expect(409);
    expect(retry.body.code).toBe("ATTENDANCE_CONTEXT_INVALID");
    expect(retry.text).not.toContain(second!.student.id);
    for (const input of [
        next(board),
        { ...alight(board), tripPassengerId: second!.id },
    ]) {
        expect((await post(id, input).expect(409)).body.code).toBe(
            "ATTENDANCE_TRANSITION_INVALID",
        );
    }
    expect((await read(id, admin)).trip.dataVersion).toBe(trip.dataVersion);
    expect(await events(id)).toHaveLength(1);
    expect(await audits()).toHaveLength(0);
});

it("refuses to replay or extend a boarding linked to a different trip's stop", async () => {
    const { id, board, passengers, trip } = await open(2);
    const stop = await prisma.tripStop.findFirstOrThrow({
        where: { schoolId: fx.schoolA.id, tripId: fx.tripA.id },
    });
    const input = { ...board, tripStopId: stop.id };
    await seedBoarding(id, passengers[0]!.student.id, input);
    const view = await read(id);
    expect(view.passengers[0]!.attendanceStatus).toBe("REVIEW_REQUIRED");
    expect(view.passengers[1]).toEqual(passengers[1]);
    expect((await post(id, input).expect(409)).body.code).toBe(
        "ATTENDANCE_CONTEXT_INVALID",
    );
    expect((await post(id, alight(board)).expect(409)).body.code).toBe(
        "ATTENDANCE_TRANSITION_INVALID",
    );
    expect((await read(id)).trip.dataVersion).toBe(trip.dataVersion);
    expect(await events(id)).toHaveLength(1);
    expect(await audits()).toHaveLength(0);
});

it("never clears a boarding just because the actual vehicle changes", async () => {
    const { id, board, assignment, passengers } = await open(2);
    await post(id, board).expect(200);
    const schoolId = fx.schoolA.id;
    const vehicle = await prisma.vehicle.create({
        data: {
            schoolId,
            code: "SECOND",
            plateNumber: "SECOND",
            studentCapacity: 29,
            status: "AVAILABLE",
        },
    });
    const at = new Date();
    await prisma.tripAssignment.update({
        where: { id: assignment.id },
        data: { effectiveTo: at },
    });
    const replacement = await prisma.tripAssignment.create({
        data: {
            schoolId,
            tripId: id,
            previousAssignmentId: assignment.id,
            driverId: assignment.driverId,
            vehicleId: vehicle.id,
            effectiveFrom: at,
            assignedById: fx.adminA.id,
        },
    });
    const exit = { ...alight(board), expectedAssignmentId: replacement.id };
    expect((await post(id, exit).expect(409)).body.code).toBe(
        "ATTENDANCE_TRANSITION_INVALID",
    );
    expect((await post(id, board).expect(200)).body).toMatchObject({
        replayed: true,
        attendanceStatus: "ON_BOARD",
        event: { vehicleId: assignment.vehicleId },
    });
    await prisma.studentTransfer.create({
        data: {
            schoolId,
            studentId: passengers[0]!.student.id,
            fromAssignmentId: assignment.id,
            toAssignmentId: replacement.id,
            occurredAt: at,
            confirmedById: fx.driverA.id,
            reason: "Transfer",
            operationKey: randomUUID(),
        },
    });
    expect((await read(id)).passengers.map((p) => p.attendanceStatus)).toEqual([
        "REVIEW_REQUIRED",
        "NOT_BOARDED",
    ]);
    await post(id, exit).expect(409);
    const newBoard = {
        ...next(board),
        tripPassengerId: passengers[1]!.id,
        expectedAssignmentId: replacement.id,
        occurredAt: at.toISOString(),
    };
    expect((await post(id, newBoard).expect(200)).body.event.vehicleId).toBe(
        vehicle.id,
    );
    expect((await events(id)).map((e) => e.eventKind)).toEqual([
        "BOARD",
        "BOARD",
    ]);
});

it("scopes keys to the school, including when another school used the same key for the same action", async () => {
    const { id, board } = await open();
    const schoolId = fx.schoolB.id;
    const assignment = await prisma.tripAssignment.create({
        data: {
            schoolId,
            tripId: fx.tripB.id,
            vehicleId: fx.busB.id,
            driverId: fx.resourcesB.driver.id,
            effectiveFrom: new Date(),
            assignedById: fx.adminB.id,
        },
    });
    await prisma.attendanceEvent.create({
        data: {
            schoolId,
            tripId: fx.tripB.id,
            studentId: fx.studentB.id,
            assignmentId: assignment.id,
            eventKind: "BOARD",
            method: "MANUAL_ONLINE",
            occurredAt: new Date(),
            recordedById: fx.resourcesB.driver.accountId!,
            outsideManifest: false,
            operationKey: board.operationKey,
        },
    });
    await post(id, board).expect(200);
    expect(await events(id)).toHaveLength(1);
    expect(await events(fx.tripB.id)).toHaveLength(1);
});

const timedPost = (...args: Parameters<typeof post>) =>
    Promise.resolve(post(...args).timeout({ deadline: 15_000 }));

function latch(label: string) {
    let release!: () => void;
    const ready = new Promise<void>((resolve) => {
        release = resolve;
    });
    async function wait(...participants: Promise<unknown>[]) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            await Promise.race([
                ready,
                ...participants.map((participant) =>
                    participant.then(() => {
                        throw new Error(`Participant finished before ${label}`);
                    }),
                ),
                new Promise<never>((_, reject) => {
                    timer = setTimeout(
                        () =>
                            reject(new Error(`Timed out waiting for ${label}`)),
                        4_000,
                    );
                }),
            ]);
        } finally {
            clearTimeout(timer);
        }
    }
    return { wait, release };
}

// Both requests must enter the lock path before either may finish.
async function overlap(id: string, first: object, second: object) {
    const locked = latch("the first attendance insert"),
        attempted = latch("the second trip lock attempt");
    const lock = manifestRepository.lock.bind(manifestRepository);
    const insert = attendanceRepository.insert.bind(attendanceRepository);
    const hold = vi
        .spyOn(attendanceRepository, "insert")
        .mockImplementationOnce(async (...args) => {
            locked.release();
            await attempted.wait();
            return insert(...args);
        });
    const spy = vi.spyOn(manifestRepository, "lock");
    const a = timedPost(id, first);
    let b: Promise<request.Response> | undefined;
    try {
        await locked.wait(a);
        spy.mockImplementationOnce((...args) => {
            attempted.release();
            return lock(...args);
        });
        b = timedPost(id, second);
        await attempted.wait(a, b);
        return await Promise.all([a, b]);
    } finally {
        attempted.release();
        await Promise.allSettled([a, b]);
        spy.mockRestore();
        hold.mockRestore();
    }
}

it("serializes repeated and competing keys without losing another passenger's update", async () => {
    const { id, board, passengers, trip } = await open(2);
    const [first, second] = await overlap(id, board, board);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ ...first.body, replayed: true });
    const other = { ...next(board), tripPassengerId: passengers[1]!.id };
    const [winner, loser] = await overlap(id, other, next(other));
    expect(winner.status).toBe(200);
    expect(loser.body.code).toBe("ATTENDANCE_TRANSITION_INVALID");
    const exits = await overlap(id, alight(board), alight(other));
    expect(exits.map((r) => r.status)).toEqual([200, 200]);
    const view = await read(id);
    expect(view.trip.dataVersion).toBe(trip.dataVersion + 4);
    expect(view.passengers.map((p) => p.attendanceStatus)).toEqual([
        "ALIGHTED",
        "ALIGHTED",
    ]);
    expect(await events(id)).toHaveLength(4);
    expect(await audits()).toHaveLength(4);
});

it("cannot add a boarding across a concurrent trip closure", async () => {
    const { id, board, trip } = await open();
    const attempted = latch("the attendance lock attempt"),
        closing = latch("the closure lock");
    const lock = manifestRepository.lock.bind(manifestRepository);
    const spy = vi.spyOn(manifestRepository, "lock");
    const close = prisma.$transaction(async (db) => {
        await lock(db, fx.schoolA.id, id);
        closing.release();
        await attempted.wait();
        await db.trip.update({
            where: { id },
            data: {
                status: "COMPLETED",
                completedAt: new Date(),
                dataVersion: { increment: 1 },
            },
        });
    });
    let pending: Promise<request.Response> | undefined;
    try {
        await closing.wait(close);
        spy.mockImplementationOnce((...args) => {
            attempted.release();
            return lock(...args);
        });
        pending = timedPost(id, board);
        await attempted.wait(close, pending);
        const [, response] = await Promise.all([close, pending]);
        expect(response.body.code).toBe("TRIP_NOT_OPEN");
    } finally {
        attempted.release();
        await Promise.allSettled([close, pending]);
        spy.mockRestore();
    }
    expect((await read(id)).trip.dataVersion).toBe(trip.dataVersion + 1);
    expect(await events(id)).toHaveLength(0);
    expect(await audits()).toHaveLength(0);
});

it("isolates the school-wide key when different drivers submit it on two trips concurrently", async () => {
    const { id, board, passengers } = await open();
    const other = await replacementDriver();
    const tripId = fx.tripA.id,
        schoolId = fx.schoolA.id;
    const stop = await prisma.tripStop.findFirstOrThrow({ where: { tripId } });
    const now = new Date();
    await prisma.trip.update({
        where: { id: tripId },
        data: {
            status: "OPEN",
            startedAt: now,
            startedById: other.user.id,
            passengerManifestPreparedAt: now,
        },
    });
    const assignment = await prisma.tripAssignment.create({
        data: {
            schoolId,
            tripId,
            driverId: other.profile.id,
            vehicleId: fx.busA.id,
            assignedById: other.user.id,
            effectiveFrom: now,
        },
    });
    const passenger = await prisma.tripPassenger.create({
        data: {
            schoolId,
            tripId,
            studentId: passengers[0]!.student.id,
            registrationDayId: passengers[0]!.registrationDayId,
            tripStopId: stop.id,
            versionNo: 1,
            disposition: "EXPECTED",
            effectiveFrom: now,
        },
    });
    const otherBody = {
        ...board,
        tripPassengerId: passenger.id,
        expectedAssignmentId: assignment.id,
        occurredAt: now.toISOString(),
    };
    await post(id, { ...board, tripPassengerId: passenger.id }).expect(404);
    await post(id, { ...board, tripStopId: stop.id }).expect(409);

    const gate = latch("both cross-trip inserts");
    const insert = attendanceRepository.insert.bind(attendanceRepository);
    let arrived = 0;
    const spy = vi
        .spyOn(attendanceRepository, "insert")
        .mockImplementation(async (...args) => {
            if (++arrived === 2) {
                gate.release();
            }
            await gate.wait();
            return insert(...args);
        });
    const pending = [
        timedPost(id, board),
        timedPost(tripId, otherBody, other.cookies),
    ];
    let responses: request.Response[];
    try {
        await gate.wait(...pending);
        responses = await Promise.all(pending);
    } finally {
        gate.release();
        await Promise.allSettled(pending);
        spy.mockRestore();
    }
    expect(arrived).toBe(2);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(responses.find((r) => r.status === 409)?.body.code).toBe(
        "ATTENDANCE_OPERATION_CONFLICT",
    );
    expect(
        await prisma.attendanceEvent.count({
            where: { operationKey: board.operationKey },
        }),
    ).toBe(1);
    expect(await audits()).toHaveLength(1);
});

it("rolls back the entire operation on a missed version, failed audit, unrelated uniqueness error or exhausted retries", async () => {
    const { id, board, trip } = await open();
    const before = await read(id);
    const unchanged = async () => {
        expect(await read(id)).toEqual(before);
        expect(await events(id)).toHaveLength(0);
        expect(await audits()).toHaveLength(0);
    };
    vi.spyOn(attendanceRepository, "advanceVersion").mockResolvedValueOnce({
        count: 0,
    });
    expect((await post(id, board).expect(409)).body.code).toBe(
        "TRIP_VERSION_CONFLICT",
    );
    await unchanged();
    const audit = vi.spyOn(auditRepository, "create");
    audit.mockRejectedValueOnce(new Error("Synthetic audit failure"));
    await post(id, board).expect(500);
    await unchanged();
    const failure = (code: string) =>
        new Prisma.PrismaClientKnownRequestError("test", {
            code,
            clientVersion: "7",
            meta: { target: ["id"] },
        });
    // Force a real primary key collision inside the transaction, with distinct
    // operation keys. Only the initial lookup should run.
    const byKey = vi.spyOn(attendanceRepository, "byKey");
    const insert = attendanceRepository.insert.bind(attendanceRepository);
    vi.spyOn(attendanceRepository, "insert").mockImplementationOnce(
        async (db, data) => {
            const existing = await insert(db, {
                ...data,
                operationKey: randomUUID(),
            });
            return insert(db, { ...data, id: existing.id });
        },
    );
    expect((await post(id, board).expect(409)).body.code).toBe("CONFLICT");
    expect(byKey).toHaveBeenCalledTimes(1);
    await unchanged();
    audit.mockClear().mockRejectedValue(failure("P2034"));
    expect((await post(id, board).expect(409)).body.code).toBe(
        "MANIFEST_CONCURRENT_CHANGE",
    );
    expect(audit).toHaveBeenCalledTimes(3);
    audit.mockRestore();
    await unchanged();
    const first = (await post(id, board).expect(200)).body;
    expect(first).toMatchObject({
        dataVersion: trip.dataVersion + 1,
        replayed: false,
    });
    // Force a lookup miss to exercise the adapter's actual unique-index error
    // and the separate authorized read after the insert has rolled back.
    byKey.mockClear().mockResolvedValueOnce(null);
    vi.spyOn(attendanceRepository, "history").mockResolvedValueOnce([]);
    const retry = await post(id, board).expect(200);
    expect(retry.body).toEqual({ ...first, replayed: true });
    expect(byKey).toHaveBeenCalledTimes(2);
    expect(await audits()).toHaveLength(1);
});
