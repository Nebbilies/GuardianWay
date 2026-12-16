import { randomUUID } from "node:crypto";
import type { Express } from "express";
import request from "supertest";
import { Prisma } from "@prisma/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import prisma from "../../src/config/prisma";
import redis from "../../src/config/redis";
import { resetAndSeed, type Fixture } from "./fixtures";
import { buildDriverTrip, replacementDriver } from "./helpers/driver-trip";
import { loadApp, loginAs } from "./helpers/login";
import { latch } from "./helpers/trip-race";
import {
    manifestSchema,
    reconciliationResponse,
    tripCompletionReceipt,
    tripStartResponseSchema,
} from "../../src/modules/operations/trips";
import { reconciliationRepository as repository } from "../../src/modules/operations/trips/reconciliation.repository";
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

const path = (id: string) => "/api/bus-trips/" + id;
const preview = (id: string, cookies = driver) =>
    request(app)
        .get(path(id) + "/reconciliation")
        .set("Cookie", cookies);
const complete = (id: string, body: object, cookies = driver) =>
    request(app)
        .post(path(id) + "/complete")
        .set("Cookie", cookies)
        .send(body);
const movement = (id: string, body: object) =>
    request(app)
        .post(path(id) + "/attendance/manual")
        .set("Cookie", driver)
        .send(body);
async function read(id: string, cookies = driver) {
    const { body } = await preview(id, cookies)
        .expect(200)
        .expect("Cache-Control", "no-store");
    expect(reconciliationResponse.parse(body)).toEqual(body);
    return body;
}
async function manifest(id: string) {
    return manifestSchema.parse(
        (
            await request(app)
                .get(path(id) + "/passengers")
                .set("Cookie", driver)
                .expect(200)
        ).body,
    );
}

async function open(count = 1, direction: "PICKUP" | "DROPOFF" = "PICKUP") {
    const built = await buildDriverTrip(app, fx, admin, parent, {
        count,
        direction,
    });
    const id: string = built.trip.id;
    const started = await request(app)
        .post(path(id) + "/start")
        .set("Cookie", driver)
        .send({
            expectedDataVersion: built.trip.dataVersion,
            sourceDeviceKey: "completion-phone",
        })
        .expect(200);
    const { trip, assignment, trackingSession } = tripStartResponseSchema.parse(
        started.body,
    );
    const { passengers } = await manifest(id);
    const input = {
        expectedDataVersion: trip.dataVersion,
        expectedAssignmentId: assignment.id,
        vehicleCheckConfirmed: true,
    };
    function action(index: number, eventKind: "BOARD" | "ALIGHT") {
        return {
            operationKey: randomUUID(),
            expectedAssignmentId: assignment.id,
            tripPassengerId: passengers[index]!.id,
            eventKind,
            occurredAt:
                eventKind === "BOARD"
                    ? assignment.effectiveFrom
                    : new Date().toISOString(),
            reason: "Observed at the stop",
        };
    }
    return { id, assignment, trackingSession, trip, input, passengers, action };
}

async function state(id: string) {
    const where = { schoolId: fx.schoolA.id };
    return {
        trip: await prisma.trip.findUniqueOrThrow({ where: { id } }),
        assignments: await prisma.tripAssignment.findMany({
            where: { tripId: id },
            orderBy: { id: "asc" },
        }),
        sessions: await prisma.trackingSession.findMany({
            where,
            orderBy: { id: "asc" },
        }),
        passengers: await prisma.tripPassenger.findMany({
            where: { tripId: id },
            orderBy: { id: "asc" },
        }),
        checks: await prisma.tripReconciliation.findMany({
            where: { tripId: id },
        }),
        items: await prisma.reconciliationItem.findMany({ where }),
        links: await prisma.reconciliationEvidence.findMany({ where }),
        events: await prisma.attendanceEvent.findMany({
            where: { tripId: id },
            orderBy: { id: "asc" },
        }),
        audits: await prisma.auditLog.findMany({
            where: { ...where, action: "trip.completed" },
        }),
    };
}

it.each(["PICKUP", "DROPOFF"] as const)(
    "closes a real %s once with a durable per-student decision and ended tracking",
    async (direction) => {
        const {
            id,
            action,
            input,
            assignment,
            trip,
            passengers,
            trackingSession,
        } = await open(2, direction);
        const first = action(0, "BOARD");
        await movement(id, first).expect(200);
        await movement(id, action(1, "BOARD")).expect(200);
        await movement(id, action(0, "ALIGHT")).expect(200);
        const before = await state(id);
        const pending = await read(id);
        expect(await read(id, admin)).toEqual(pending);
        expect(pending).toMatchObject({
            trip: {
                id,
                direction,
                status: "OPEN",
                dataVersion: trip.dataVersion + 3,
            },
            assignment: {
                id: assignment.id,
                vehicleId: assignment.vehicleId,
                driverId: assignment.driverId,
            },
            vehiclesToCheck: [{ id: assignment.vehicleId }],
            summary: {
                onBoardCount: 1,
                reconciledCount: 1,
                reviewRequiredCount: 0,
                readyForVehicleCheck: false,
                vehicleCheckConfirmed: false,
            },
            students: [
                {
                    student: passengers[0]!.student,
                    attendanceStatus: "ALIGHTED",
                    blockingCode: null,
                },
                {
                    student: passengers[1]!.student,
                    attendanceStatus: "ON_BOARD",
                    blockingCode: "TRIP_STUDENTS_ON_BOARD",
                },
            ],
        });
        const stale = {
            ...input,
            expectedDataVersion: pending.trip.dataVersion,
        };
        expect((await complete(id, stale).expect(409)).body.code).toBe(
            "TRIP_STUDENTS_ON_BOARD",
        );
        expect(await state(id)).toEqual(before);
        await movement(id, action(1, "ALIGHT")).expect(200);
        expect((await complete(id, stale).expect(409)).body.code).toBe(
            "TRIP_VERSION_CONFLICT",
        );
        const current = await read(id);
        expect(current.summary).toMatchObject({
            readyForVehicleCheck: true,
            reconciledCount: 2,
        });
        const command = {
            ...input,
            expectedDataVersion: current.trip.dataVersion,
        };
        const result = (await complete(id, command).expect(200)).body;
        expect(tripCompletionReceipt.parse(result)).toEqual(result);
        const { completedAt } = result.trip;
        const at = new Date(completedAt);
        expect(result).toMatchObject({
            trip: {
                id,
                status: "COMPLETED",
                direction,
                dataVersion: trip.dataVersion + 5,
            },
            reconciliation: {
                evaluatedDataVersion: trip.dataVersion + 4,
                result: "ELIGIBLE",
                vehicleCheckConfirmedAt: completedAt,
                reconciledCount: 2,
                vehicleIds: [assignment.vehicleId],
            },
        });
        const after = await state(id);
        expect(after.trip).toMatchObject({
            completedAt: at,
            closedReconciliationId: result.reconciliation.id,
            dataVersion: trip.dataVersion + 5,
            startedAt: before.trip.startedAt,
            schoolDepartedAt: null,
        });
        expect(after.assignments).toMatchObject([
            { id: assignment.id, effectiveTo: at },
        ]);
        expect(after.sessions).toMatchObject([
            {
                id: trackingSession.id,
                effectiveTo: at,
                endedAt: at,
                sourceDeviceKey: "completion-phone",
            },
        ]);
        expect(after.checks).toMatchObject([
            {
                id: result.reconciliation.id,
                evaluatedAt: at,
                purpose: "CLOSE_CHECK",
                result: "ELIGIBLE",
                performedById: fx.driverA.id,
                vehicleCheckById: fx.driverA.id,
                vehicleCheckConfirmedAt: at,
                vehicleCheckScope: {
                    aggregate_confirmation: true,
                    vehicle_ids: [assignment.vehicleId],
                },
            },
        ]);
        expect(after.audits).toMatchObject([
            {
                subjectKind: "TRIP",
                subjectReference: id,
                actorId: fx.driverA.id,
                changeSummary: {
                    after: {
                        reconciliationId: result.reconciliation.id,
                        dataVersion: trip.dataVersion + 5,
                    },
                },
            },
        ]);
        expect(JSON.stringify(after.audits)).not.toContain("completion-phone");
        expect(after.passengers).toEqual(before.passengers);
        expect(after.items).toHaveLength(2);
        expect(after.links).toHaveLength(4);
        expect(after.events).toHaveLength(4);
        for (const item of after.items) {
            const events = after.events.filter(
                (row) => row.studentId === item.studentId,
            );
            expect(item).toMatchObject({
                reconciliationId: after.trip.closedReconciliationId,
                result: "RECONCILED",
                tripPassengerId: events[0]!.tripPassengerId,
            });
            expect(
                after.links
                    .filter((link) => link.itemId === item.id)
                    .map((link) => link.attendanceEventId)
                    .sort(),
            ).toEqual(events.map((row) => row.id).sort());
        }
        expect(await read(id)).toEqual(result);
        expect(await read(id, admin)).toEqual(result);
        expect((await complete(id, command).expect(409)).body.code).toBe(
            "TRIP_NOT_OPEN",
        );
        expect((await movement(id, first).expect(200)).body).toMatchObject({
            replayed: true,
            attendanceStatus: "ALIGHTED",
            dataVersion: result.trip.dataVersion,
        });
        expect(
            (await movement(id, action(0, "BOARD")).expect(409)).body.code,
        ).toBe("TRIP_NOT_OPEN");
        expect(
            (await manifest(id)).passengers.map((row) => row.attendanceStatus),
        ).toEqual(["ALIGHTED", "ALIGHTED"]);
        const detail = (
            await request(app).get(path(id)).set("Cookie", driver).expect(200)
        ).body;
        expect(detail).toMatchObject({
            status: "COMPLETED",
            effectiveAssignment: {
                id: assignment.id,
                effectiveTo: completedAt,
            },
            trackingSession: { endedAt: completedAt },
        });
        const list = await request(app)
            .get("/api/bus-trips?status=OPEN")
            .set("Cookie", driver)
            .expect(200);
        expect(list.body.data).toEqual([]);
        expect(await state(id)).toEqual(after);
    },
);

it("requires inspection, strict context and current rights even on an empty trip", async () => {
    const { id, input, assignment, trip } = await open(0);
    const before = await state(id);
    expect((await read(id)).students).toEqual([]);
    for (const bad of [undefined, null, false, 1, "true"]) {
        expect(
            (
                await complete(id, {
                    ...input,
                    vehicleCheckConfirmed: bad,
                }).expect(400)
            ).body.code,
        ).toBe("VALIDATION_ERROR");
    }
    await complete(id, { ...input, schoolId: fx.schoolB.id }).expect(400);
    await preview(id).query({ driverId: assignment.driverId }).expect(400);
    await request(app)
        .post(path(id) + "/complete")
        .send(input)
        .expect(401);
    await request(app)
        .get(path(id) + "/reconciliation")
        .expect(401);
    await complete(id, input, admin).expect(403);
    for (const cookies of [parent, await loginAs(app, fx.superAdmin.email)]) {
        await preview(id, cookies).expect(403);
        await complete(id, input, cookies).expect(403);
    }
    for (const other of [fx.tripB.id, randomUUID()]) {
        await preview(other).expect(404);
        await complete(other, input).expect(404);
    }
    expect(
        (
            await complete(id, {
                ...input,
                expectedAssignmentId: randomUUID(),
            }).expect(409)
        ).body.code,
    ).toBe("TRIP_COMPLETION_CONTEXT_INVALID");
    expect(await state(id)).toEqual(before);
    const receipt = (await complete(id, input).expect(200)).body;
    expect(receipt.reconciliation.reconciledCount).toBe(0);
    const saved = await state(id);
    expect(saved.checks).toHaveLength(1);
    expect(saved.items).toEqual([]);
    expect(saved.links).toEqual([]);
    expect(saved.audits).toHaveLength(1);
    expect(saved.trip.dataVersion).toBe(trip.dataVersion + 1);
    await prisma.tripReconciliation.update({
        where: { id: saved.checks[0]!.id },
        data: { vehicleCheckConfirmedAt: new Date(+saved.trip.startedAt! - 1) },
    });
    expect((await preview(id).expect(409)).body.code).toBe(
        "TRIP_COMPLETION_CONTEXT_INVALID",
    );
    await prisma.trip.update({
        where: { id },
        data: { closedReconciliationId: null },
    });
    expect((await preview(id).expect(409)).body.code).toBe(
        "TRIP_COMPLETION_CONTEXT_INVALID",
    );
});

it("rejects a planned or cancelled trip without touching preparation", async () => {
    const { trip } = await buildDriverTrip(app, fx, admin, parent);
    const id = trip.id;
    const input = {
        expectedDataVersion: trip.dataVersion,
        expectedAssignmentId: randomUUID(),
        vehicleCheckConfirmed: true,
    };
    for (const status of ["PLANNED", "CANCELLED"]) {
        if (status === "CANCELLED") {
            await request(app)
                .post(path(id) + "/cancel")
                .set("Cookie", admin)
                .send({
                    expectedDataVersion: trip.dataVersion,
                    reason: "Cancelled",
                })
                .expect(200);
        }
        const before = await state(id);
        expect((await preview(id).expect(409)).body.code).toBe("TRIP_NOT_OPEN");
        expect((await complete(id, input).expect(409)).body.code).toBe(
            "TRIP_NOT_OPEN",
        );
        expect(await state(id)).toEqual(before);
    }
});

it("includes old roster entries and out-of-list boardings and refuses equal but mismatched totals", async () => {
    const { id, action, assignment, passengers, input } = await open(2);
    const schoolId = fx.schoolA.id;
    await movement(id, action(0, "BOARD")).expect(200);
    await prisma.tripPassenger.update({
        where: { id: passengers[0]!.id },
        data: { effectiveTo: new Date() },
    });
    const data = {
        schoolId,
        tripId: id,
        assignmentId: assignment.id,
        method: "CARD",
        occurredAt: new Date(),
        recordedById: fx.driverA.id,
        outsideManifest: true,
    };
    const outsider = await prisma.student.create({
        data: {
            schoolId,
            studentCode: "OUTSIDE",
            fullName: "Outside",
            classLabel: "5B",
            status: "ACTIVE",
        },
    });
    const event = await prisma.attendanceEvent.create({
        data: {
            ...data,
            eventKind: "BOARD",
            studentId: outsider.id,
            operationKey: randomUUID(),
        },
    });
    expect((await manifest(id)).passengers).toHaveLength(1);
    const view = await read(id);
    expect(view.summary.onBoardCount).toBe(2);
    expect(view.students).toContainEqual(
        expect.objectContaining({
            student: passengers[0]!.student,
            tripPassengerId: passengers[0]!.id,
        }),
    );
    expect(view.students).toContainEqual(
        expect.objectContaining({
            student: expect.objectContaining({ id: outsider.id }),
            tripPassengerId: null,
        }),
    );
    const command = { ...input, expectedDataVersion: view.trip.dataVersion };
    expect((await complete(id, command).expect(409)).body.code).toBe(
        "TRIP_STUDENTS_ON_BOARD",
    );
    await prisma.attendanceEvent.create({
        data: {
            ...data,
            eventKind: "ALIGHT",
            studentId: passengers[1]!.student.id,
            operationKey: randomUUID(),
        },
    });
    await prisma.attendanceEvent.create({
        data: {
            ...data,
            eventKind: "ALIGHT",
            studentId: outsider.id,
            occurredAt: new Date(),
            operationKey: randomUUID(),
        },
    });
    const mismatch = await read(id);
    expect(mismatch.summary).toMatchObject({
        onBoardCount: 1,
        reviewRequiredCount: 1,
        reconciledCount: 1,
    });
    expect((await complete(id, command).expect(409)).body.code).toBe(
        "TRIP_STUDENTS_ON_BOARD",
    );
    await prisma.attendanceRevision.create({
        data: {
            schoolId,
            attendanceEventId: event.id,
            revisionNo: 1,
            action: "REPLACE",
            effectiveStudentId: passengers[0]!.student.id,
            correctedById: fx.adminA.id,
            reason: "Review",
            operationKey: randomUUID(),
        },
    });
    expect((await read(id)).summary).toMatchObject({
        onBoardCount: 0,
        reviewRequiredCount: 3,
        readyForVehicleCheck: false,
    });
    expect((await complete(id, command).expect(409)).body.code).toBe(
        "TRIP_RECONCILIATION_REQUIRED",
    );
    expect((await state(id)).checks).toEqual([]);
});

it.each(["passenger", "stop"] as const)(
    "blocks completion when a saved alighting is at the end of its %s version",
    async (reference) => {
        const { id, trip, passengers, action, input } = await open();
        const board = action(0, "BOARD");
        await movement(id, board).expect(200);
        const stopId = trip.stops[1]!.id;
        const alight = {
            ...action(0, "ALIGHT"),
            ...(reference === "stop" ? { tripStopId: stopId } : {}),
        };
        await movement(id, alight).expect(200);
        const boardAt = new Date(board.occurredAt);
        const alightAt = new Date(alight.occurredAt);
        const justAfter = new Date(alightAt.getTime() + 1);
        const passengerId = passengers[0]!.id;
        let currentPassengerId = passengerId;

        // An observation at the start and before the end is valid even when
        // the referenced version is no longer the current one.
        if (reference === "passenger") {
            await prisma.tripPassenger.update({
                where: { id: passengerId },
                data: { effectiveFrom: boardAt, effectiveTo: justAfter },
            });
        } else {
            await prisma.tripStop.update({
                where: { id: stopId },
                data: { effectiveFrom: alightAt, effectiveTo: justAfter },
            });
        }
        expect((await read(id)).summary.readyForVehicleCheck).toBe(true);

        // Model a stored observation whose reference expired at its timestamp.
        if (reference === "passenger") {
            const old = await prisma.tripPassenger.update({
                where: { id: passengerId },
                data: { effectiveTo: alightAt },
            });
            const current = await prisma.tripPassenger.create({
                data: {
                    schoolId: old.schoolId,
                    tripId: id,
                    studentId: old.studentId,
                    previousPassengerId: old.id,
                    versionNo: 2,
                    registrationDayId: old.registrationDayId,
                    tripStopId: old.tripStopId,
                    disposition: "EXPECTED",
                    effectiveFrom: alightAt,
                },
            });
            currentPassengerId = current.id;
        } else {
            await prisma.tripStop.update({
                where: { id: stopId },
                data: { effectiveFrom: boardAt, effectiveTo: alightAt },
            });
        }

        const before = await state(id);
        const view = await read(id);
        const response = await complete(id, {
            ...input,
            expectedDataVersion: view.trip.dataVersion,
        });
        expect({
            status: response.status,
            code: response.body.code,
            ready: view.summary.readyForVehicleCheck,
            pupil: view.students[0].attendanceStatus,
        }).toEqual({
            status: 409,
            code: "TRIP_RECONCILIATION_REQUIRED",
            ready: false,
            pupil: "REVIEW_REQUIRED",
        });
        const moves = [
            { kind: "BOARD", occurredAt: board.occurredAt },
            { kind: "ALIGHT", occurredAt: alight.occurredAt },
        ];
        expect(view.students[0]).toMatchObject({
            tripPassengerId: null,
            blockingCode: "TRIP_RECONCILIATION_REQUIRED",
            movements: moves,
        });
        expect((await manifest(id)).passengers[0]).toMatchObject({
            id: currentPassengerId,
            attendanceStatus: "REVIEW_REQUIRED",
            attendance: moves,
        });
        const next = await movement(id, {
            ...action(0, "ALIGHT"),
            tripPassengerId: currentPassengerId,
        }).expect(409);
        expect(next.body.code).toBe("ATTENDANCE_TRANSITION_INVALID");
        expect(await state(id)).toEqual(before);
    },
);

it("withholds conflicting passenger references and blocks both affected students", async () => {
    const { id, passengers, action, input } = await open(2);
    const board = (await movement(id, action(0, "BOARD")).expect(200)).body;
    await prisma.attendanceEvent.update({
        where: { id: board.event.id },
        data: { tripPassengerId: passengers[1]!.id },
    });
    const result = await read(id);
    expect(result.summary.reviewRequiredCount).toBe(2);
    expect(result.students).toMatchObject([
        { tripPassengerId: null, attendanceStatus: "REVIEW_REQUIRED" },
        { tripPassengerId: null, attendanceStatus: "REVIEW_REQUIRED" },
    ]);
    const response = await complete(id, {
        ...input,
        expectedDataVersion: board.dataVersion,
    }).expect(409);
    expect(response.body.code).toBe("TRIP_RECONCILIATION_REQUIRED");
    expect((await state(id)).checks).toHaveLength(0);
});

it("rejects malformed start and tracking evidence, a future successor and stale users", async () => {
    const { id, input, assignment, trackingSession } = await open();
    const invalid = async (code = 409) => {
        await preview(id).expect(code);
        await complete(id, input).expect(code);
        expect((await state(id)).checks).toHaveLength(0);
    };
    const old = await prisma.trip.update({
        where: { id },
        data: { startedById: null },
    });
    await invalid();
    await prisma.trip.update({
        where: { id },
        data: { startedById: fx.driverA.id },
    });
    const session = (sourceAccountId: string) =>
        prisma.trackingSession.update({
            where: { id: trackingSession.id },
            data: { sourceAccountId },
        });
    await session(fx.adminA.id);
    await invalid();
    await session(fx.driverA.id);
    const end = new Date(Date.now() + 60000);
    await prisma.tripAssignment.update({
        where: { id: assignment.id },
        data: { effectiveTo: end },
    });
    expect((await read(id)).summary.readyForVehicleCheck).toBe(true);
    await prisma.tripAssignment.create({
        data: {
            schoolId: old.schoolId,
            tripId: id,
            vehicleId: assignment.vehicleId,
            driverId: assignment.driverId,
            previousAssignmentId: assignment.id,
            effectiveFrom: end,
            assignedById: fx.adminA.id,
        },
    });
    await invalid();
    await prisma.userAccount.update({
        where: { id: fx.driverA.id },
        data: { status: "LOCKED" },
    });
    await invalid(403);
    await prisma.userAccount.update({
        where: { id: fx.driverA.id },
        data: { status: "ACTIVE" },
    });
    await prisma.school.update({
        where: { id: fx.schoolA.id },
        data: { status: "INACTIVE" },
    });
    await invalid(403);
});

it("rolls back partial evidence, tracking, trip and audit writes and allows a fresh attempt", async () => {
    const { id, action, input } = await open();
    await movement(id, action(0, "BOARD")).expect(200);
    await movement(id, action(0, "ALIGHT")).expect(200);
    const before = await state(id);
    const command = { ...input, expectedDataVersion: before.trip.dataVersion };
    for (const key of [
        "createEvidence",
        "endSession",
        "endAssignment",
        "complete",
    ] as const) {
        vi.spyOn(repository, key).mockResolvedValueOnce({ count: 0 });
        await complete(id, command).expect(409);
        expect(await state(id)).toEqual(before);
    }
    vi.spyOn(auditRepository, "create").mockRejectedValueOnce(
        new Error("audit unavailable"),
    );
    await complete(id, command).expect(500);
    expect(await state(id)).toEqual(before);
    const retry = new Prisma.PrismaClientKnownRequestError(
        "serialization failure",
        { code: "P2034", clientVersion: "7" },
    );
    const attempts = vi
        .spyOn(repository, "createCheck")
        .mockRejectedValue(retry);
    expect((await complete(id, command).expect(409)).body.code).toBe(
        "MANIFEST_CONCURRENT_CHANGE",
    );
    expect(attempts).toHaveBeenCalledTimes(3);
    attempts.mockRestore();
    expect(await state(id)).toEqual(before);
    await complete(id, command).expect(200);
});

// Pause after the first PostgreSQL lock until the competitor enters that
// same lock path. Bound both HTTP calls and release all waiters on failure.
async function race(first: request.Test, second: request.Test) {
    const acquired = latch("holding the first lock"),
        attempted = latch("the competing lock attempt");
    const lock = manifestRepository.lock.bind(manifestRepository);
    const spy = vi
        .spyOn(manifestRepository, "lock")
        .mockImplementationOnce(async (...args) => {
            const rows = await lock(...args);
            acquired.release();
            await attempted.wait();
            return rows;
        })
        .mockImplementationOnce((...args) => {
            attempted.release();
            return lock(...args);
        });
    const a = Promise.resolve(first.timeout({ deadline: 15000 }));
    let b: Promise<request.Response> | undefined;
    try {
        await acquired.wait(a);
        b = Promise.resolve(second.timeout({ deadline: 15000 }));
        await attempted.wait(a, b);
        return await Promise.all([a, b]);
    } finally {
        attempted.release();
        await Promise.allSettled([a, b]);
        spy.mockRestore();
    }
}

it("invalidates the reviewed version when either boarding or alighting wins the trip lock", async () => {
    const { id, input, action } = await open();
    for (const kind of ["BOARD", "ALIGHT"] as const) {
        const [saved, stale] = await race(
            movement(id, action(0, kind)),
            complete(id, input),
        );
        expect(saved.status).toBe(200);
        expect(stale.status).toBe(409);
        expect(stale.body.code).toBe("TRIP_VERSION_CONFLICT");
        input.expectedDataVersion++;
        const current = await read(id);
        expect(current.trip.dataVersion).toBe(input.expectedDataVersion);
        expect(current.summary.readyForVehicleCheck).toBe(kind === "ALIGHT");
        expect((await state(id)).checks).toHaveLength(0);
    }
    await complete(id, input).expect(200);
});

it.each(["BOARD", "close", "replay", "rollback"] as const)(
    "serializes a close ahead of %s",
    async (rival) => {
        const { id, input, action } = await open();
        const board = action(0, "BOARD");
        if (rival === "replay") {
            await movement(id, board).expect(200);
            await movement(id, action(0, "ALIGHT")).expect(200);
            input.expectedDataVersion += 2;
        }
        if (rival === "rollback") {
            vi.spyOn(repository, "complete").mockResolvedValueOnce({
                count: 0,
            });
        }
        const [closing, competing] = await race(
            complete(id, input),
            rival === "close" ? complete(id, input) : movement(id, board),
        );
        const saved = await state(id);
        expect(saved.trip.dataVersion).toBe(input.expectedDataVersion + 1);
        if (rival === "rollback") {
            expect(closing.body.code).toBe("TRIP_VERSION_CONFLICT");
            expect(competing.status).toBe(200);
            expect(saved.trip.status).toBe("OPEN");
            expect(saved.sessions[0]!.endedAt).toBeNull();
            expect(saved.events).toHaveLength(1);
            expect(saved.checks).toHaveLength(0);
            return;
        }
        expect(closing.status).toBe(200);
        expect(saved.audits).toHaveLength(1);
        expect(saved.checks).toHaveLength(1);
        expect(saved.trip.status).toBe("COMPLETED");
        if (rival === "replay") {
            expect(competing.status).toBe(200);
            expect(competing.body).toMatchObject({
                replayed: true,
                dataVersion: saved.trip.dataVersion,
            });
            expect(saved.events).toHaveLength(2);
        } else {
            expect(competing.status).toBe(409);
            expect(competing.body.code).toBe("TRIP_NOT_OPEN");
            expect(saved.events).toHaveLength(0);
        }
    },
);

it("closes a bounded replacement assignment only for the current driver and preserves prior evidence", async () => {
    const { id, assignment, action, input, trackingSession, passengers } =
        await open();
    const schoolId = fx.schoolA.id;
    const other = await replacementDriver(app, schoolId);
    await preview(id, other.cookies).expect(403);
    await complete(id, input, other.cookies).expect(403);
    await movement(id, action(0, "BOARD")).expect(200);
    const at = new Date();
    await prisma.trackingSession.update({
        where: { id: trackingSession.id },
        data: { effectiveTo: at, endedAt: at },
    });
    await prisma.tripAssignment.update({
        where: { id: assignment.id },
        data: { effectiveTo: at },
    });
    const current = await prisma.tripAssignment.create({
        data: {
            schoolId,
            tripId: id,
            driverId: other.profile.id,
            vehicleId: assignment.vehicleId,
            previousAssignmentId: assignment.id,
            effectiveFrom: at,
            effectiveTo: new Date(+at + 60000),
            assignedById: fx.adminA.id,
        },
    });
    await complete(id, input).expect(403);
    await preview(id).expect(403);
    expect((await preview(id, other.cookies).expect(409)).body.code).toBe(
        "TRIP_COMPLETION_CONTEXT_INVALID",
    );
    await prisma.trackingSession.create({
        data: {
            schoolId,
            assignmentId: current.id,
            sourceAccountId: other.user.id,
            sourceDeviceKey: "other-phone",
            startedAt: at,
            effectiveFrom: at,
        },
    });
    const old = await prisma.tripPassenger.update({
        where: { id: passengers[0]!.id },
        data: { effectiveTo: at },
    });
    const passenger = await prisma.tripPassenger.create({
        data: {
            schoolId,
            tripId: id,
            studentId: old.studentId,
            previousPassengerId: old.id,
            versionNo: 2,
            registrationDayId: old.registrationDayId,
            tripStopId: old.tripStopId,
            disposition: "EXPECTED",
            effectiveFrom: at,
        },
    });
    const exit = await request(app)
        .post(path(id) + "/attendance/manual")
        .set("Cookie", other.cookies)
        .send({
            ...action(0, "ALIGHT"),
            tripPassengerId: passenger.id,
            expectedAssignmentId: current.id,
        })
        .expect(200);
    const view = await read(id, other.cookies);
    expect(view.vehiclesToCheck).toHaveLength(1);
    expect(view.students[0].tripPassengerId).toBe(old.id);
    const receipt = (
        await complete(
            id,
            {
                ...input,
                expectedDataVersion: exit.body.dataVersion,
                expectedAssignmentId: current.id,
            },
            other.cookies,
        ).expect(200)
    ).body;
    await preview(id).expect(403);
    expect(await read(id, other.cookies)).toEqual(receipt);
    const after = await state(id);
    expect(after.items[0]!.tripPassengerId).toBe(old.id);
    expect(
        after.assignments.find((row) => row.id === assignment.id)!.effectiveTo,
    ).toEqual(at);
    expect(
        after.sessions.find((row) => row.id === trackingSession.id)!.endedAt,
    ).toEqual(at);
    expect(after.checks[0]!.vehicleCheckById).toBe(other.user.id);
    expect(
        after.assignments.find((row) => row.id === current.id)!.effectiveTo,
    ).toEqual(after.trip.completedAt);
});
