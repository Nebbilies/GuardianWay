import { randomUUID } from "node:crypto";
import bcrypt from "bcrypt";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import request from "supertest";
import type { Express } from "express";
import prisma from "../../src/config/prisma";
import redis from "../../src/config/redis";
import { transaction } from "../../src/config/database";
import { resetAndSeed, TEST_PASSWORD, type Fixture } from "./fixtures";
import { loadApp, loginAs } from "./helpers/login";
import {
    manifestSchema,
    prepareTripManifest,
} from "../../src/modules/operations/trips";
import {
    listEffectiveRouteAssignments,
    planSchema,
} from "../../src/modules/planning/route-plans";
import { scheduleSchema } from "../../src/modules/planning/schedules";
import { registrationSchema } from "../../src/modules/planning/service-registrations";
import { manifestTransaction } from "../../src/modules/operations/trips/manifest.service";
import { Prisma } from "@prisma/client";

let app: Express, fx: Fixture, admin: string[], parent: string[];
const serviceDate = "2026-09-08";
const actor = () =>
    ({
        kind: "school",
        schoolId: fx.schoolA.id,
        accountId: fx.adminA.id,
        role: "SCHOOL_ADMIN",
    }) as const;
const post = (url: string, body: unknown, status = 201) =>
    request(app).post(url).set("Cookie", admin).send(body).expect(status);
const read = (id: string, cookies = admin) =>
    request(app).get(`/api/bus-trips/${id}/passengers`).set("Cookie", cookies);
const regenerate = (id: string, version = 1) =>
    post(
        `/api/bus-trips/${id}/passengers/regenerate`,
        { expectedDataVersion: version },
        200,
    );

beforeAll(async () => {
    app = await loadApp();
});
beforeEach(async () => {
    fx = await resetAndSeed();
    await redis.flushDb();
    admin = await loginAs(app, fx.adminA.email);
    parent = await loginAs(app, fx.parentA.email);
});

async function build(
    options: {
        direction?: "PICKUP" | "DROPOFF";
        count?: number;
        create?: boolean;
        siblingRoute?: boolean;
    } = {},
) {
    const direction = options.direction ?? "PICKUP";
    await prisma.schoolPolicyVersion.update({
        where: { id: fx.resourcesA.policy.id },
        data: { dropoffDepartureTime: new Date("1970-01-01T15:00Z") },
    });
    const terminal = await post("/api/bus-stops", {
        code: "SCHOOL",
        name: "School",
        address: "School address",
        latitude: 10.8,
        longitude: 106.7,
        kind: "SCHOOL",
        allowsPickup: true,
        allowsDropoff: true,
        status: "ACTIVE",
    });
    const stops =
        direction === "PICKUP"
            ? [
                  { stopId: fx.stopA.id, plannedTime: "07:00" },
                  { stopId: terminal.body.id, plannedTime: "07:30" },
              ]
            : [
                  { stopId: terminal.body.id, plannedTime: "15:00" },
                  { stopId: fx.stopA.id, plannedTime: "15:30" },
              ];
    const siblingVehicle = options.siblingRoute
        ? await post("/api/buses", {
              code: "SIBLING",
              plateNumber: "SIBLING",
              studentCapacity: 29,
              status: "AVAILABLE",
          })
        : null;
    const draft = await post("/api/route-plans", {
        referenceDate: serviceDate,
        direction,
        policyVersionId: fx.resourcesA.policy.id,
        effectiveFrom: "2026-09-01",
        effectiveTo: "2026-12-31",
        routes: [
            {
                routeCode: "MANIFEST",
                label: "Manifest route",
                vehicleId: fx.busA.id,
                distanceMetres: 10000,
                durationSeconds: 3600,
                stops,
            },
            ...(siblingVehicle
                ? [
                      {
                          routeCode: "SIBLING",
                          label: "Sibling route",
                          vehicleId: siblingVehicle.body.id,
                          distanceMetres: 10000,
                          durationSeconds: 3600,
                          stops,
                      },
                  ]
                : []),
        ],
    });
    const plan = planSchema.parse(
        (
            await post(
                `/api/route-plans/${draft.body.id}/approve`,
                { approvalToken: draft.body.approvalToken },
                200,
            )
        ).body,
    );
    const route = plan.routes[0]!;
    const point = route.stops.find((stop) => stop.stopId === fx.stopA.id)!;
    const assignmentPath = `/api/route-plans/${plan.id}/passenger-assignments`;
    const demands: {
        studentId: string;
        dayId: string;
        registrationId: string;
        assignmentId: string | null;
    }[] = [];
    for (let index = 0; index < (options.count ?? 1); index++) {
        const studentId: string =
            index === 0
                ? fx.studentA.id
                : (
                      await post("/api/students", {
                          studentCode: `HS${index + 1}`,
                          fullName: `Student ${index + 1}`,
                          status: "ACTIVE",
                      })
                  ).body.id;
        await post(`/api/students/${studentId}/guardians`, {
            guardianAccountId: fx.parentA.id,
            relationshipLabel: "Parent",
            canTrack: true,
            canRequest: true,
        });
        const submitted = await request(app)
            .post("/api/service-registrations")
            .set("Cookie", parent)
            .send({
                studentId,
                days: [
                    { serviceDate, direction, requestedStopId: fx.stopA.id },
                ],
            })
            .expect(201);
        const registration = registrationSchema.parse(
            (
                await post(
                    `/api/service-registrations/${submitted.body.id}/approve`,
                    {
                        assignments: [
                            {
                                registrationDayId: submitted.body.days[0].id,
                                approvedStopId: fx.stopA.id,
                            },
                        ],
                    },
                    200,
                )
            ).body,
        );
        const dayId = registration.days[0]!.id;
        const assignmentRoute =
            options.siblingRoute && index === 1 ? plan.routes[1]! : route;
        const assignmentPoint = assignmentRoute.stops.find(
            (stop) => stop.stopId === fx.stopA.id,
        )!;
        const assigned = await request(app)
            .put(`${assignmentPath}/${dayId}`)
            .set("Cookie", admin)
            .send({
                expectedAssignmentId: null,
                target: {
                    routeId: assignmentRoute.id,
                    plannedStopId: assignmentPoint.id,
                },
            })
            .expect(200);
        demands.push({
            studentId,
            dayId,
            registrationId: registration.id,
            assignmentId: assigned.body.assignment.id,
        });
    }
    const schedule = scheduleSchema.parse(
        (
            await post("/api/recurring-schedules", {
                routeId: route.id,
                effectiveFrom: "2026-09-01",
                effectiveTo: "2026-12-31",
                weekdays: [1, 2, 3, 4, 5, 6, 7],
                plannedStartTime: direction === "PICKUP" ? "06:45" : "15:00",
                defaultVehicleId: fx.busA.id,
                defaultDriverId: fx.resourcesA.driver.id,
            })
        ).body,
    );
    await post(`/api/recurring-schedules/${schedule.id}/activate`, {}, 200);
    const trip =
        options.create === false
            ? null
            : (
                  await post("/api/bus-trips", {
                      scheduleId: schedule.id,
                      serviceDate,
                  })
              ).body;
    return {
        plan,
        route,
        point,
        demands,
        schedule,
        trip,
        assignmentPath,
        direction,
    };
}
type Context = Awaited<ReturnType<typeof build>>;

it("applies a parent's absence to only the matching passenger and preserves history", async () => {
    const c = await build({ count: 2 });
    const before = await read(c.trip.id).expect(200);
    const body = {
        studentId: c.demands[0]!.studentId,
        serviceDate,
        direction: "PICKUP",
        reason: "Ill",
    };
    const response = await request(app)
        .post("/api/absence-requests")
        .set("Cookie", parent)
        .send(body)
        .expect(201);
    expect(response.body.status).toBe("APPLIED");
    const repeated = await request(app)
        .post("/api/absence-requests")
        .set("Cookie", parent)
        .send(body)
        .expect(201);
    expect(repeated.body.id).toBe(response.body.id);
    const after = await read(c.trip.id).expect(200);
    const passenger = after.body.passengers.find(
        (p: { student: { id: string } }) => p.student.id === body.studentId,
    );
    expect(passenger.disposition).toBe("ABSENT_APPROVED");
    expect(
        after.body.passengers.find(
            (p: { student: { id: string } }) => p.student.id !== body.studentId,
        ),
    ).toEqual(
        before.body.passengers.find(
            (p: { student: { id: string } }) => p.student.id !== body.studentId,
        ),
    );
    expect(
        await prisma.tripPassenger.count({
            where: { tripId: c.trip.id, studentId: body.studentId },
        }),
    ).toBe(2);
    await post(
        `/api/bus-trips/${c.trip.id}/passengers/regenerate`,
        { expectedDataVersion: after.body.trip.dataVersion },
        409,
    );
});
async function allocation(context: Context, assign: boolean, index = 0) {
    const demand = context.demands[index]!;
    const response = await request(app)
        .put(`${context.assignmentPath}/${demand.dayId}`)
        .set("Cookie", admin)
        .send({
            expectedAssignmentId: demand.assignmentId,
            target: assign
                ? { routeId: context.route.id, plannedStopId: context.point.id }
                : null,
            reason: "Manifest verification change",
        })
        .expect(200);
    demand.assignmentId = response.body.assignment?.id ?? null;
}
async function state(id: string) {
    return {
        trip: await prisma.trip.findUniqueOrThrow({ where: { id } }),
        passengers: await prisma.tripPassenger.findMany({
            where: { tripId: id },
            orderBy: { id: "asc" },
        }),
        stops: await prisma.tripStop.findMany({
            where: { tripId: id },
            orderBy: { id: "asc" },
        }),
        audits: await prisma.auditLog.count({
            where: { subjectReference: id },
        }),
    };
}

it.each(["PICKUP", "DROPOFF"] as const)(
    "creates the exact-day %s manifest from a real approval and assignment",
    async (direction) => {
        const c = await build({ direction, count: 2 });
        expect(c.trip).toMatchObject({
            dataVersion: 1,
            passengerManifestPrepared: true,
        });
        const manifest = manifestSchema.parse(
            (await read(c.trip.id).expect(200)).body,
        );
        expect(manifest.trip).toMatchObject({
            serviceDate,
            direction,
            dataVersion: 1,
            passengerManifestPrepared: true,
        });
        expect(manifest.passengers).toHaveLength(2);
        for (const demand of c.demands) {
            const passenger = manifest.passengers.find(
                (row) => row.student.id === demand.studentId,
            )!;
            expect(passenger).toMatchObject({
                registrationDayId: demand.dayId,
                plannedPassengerId: demand.assignmentId,
                versionNo: 1,
                disposition: "EXPECTED",
                stop: { id: fx.stopA.id },
                attendance: [],
            });
            expect(
                c.trip.stops.find(
                    (stop: { id: string }) => stop.id === passenger.tripStopId,
                ),
            ).toMatchObject({ stopId: fx.stopA.id });
        }
    },
);

it("distinguishes prepared empty and older unprepared manifests without writes on GET", async () => {
    const c = await build({ count: 0 });
    expect((await read(c.trip.id).expect(200)).body).toMatchObject({
        trip: { passengerManifestPrepared: true },
        passengers: [],
    });
    const before = await state(fx.tripA.id);
    expect((await read(fx.tripA.id).expect(200)).body).toMatchObject({
        trip: {
            passengerManifestPrepared: false,
            passengerManifestPreparedAt: null,
        },
        passengers: [],
    });
    expect(await state(fx.tripA.id)).toEqual(before);
    expect((await regenerate(fx.tripA.id)).body.trip).toMatchObject({
        passengerManifestPrepared: true,
        dataVersion: 2,
    });
    await read(randomUUID()).expect(404);
});

it("leaves unchanged rows, timestamps, versions and audit history intact", async () => {
    const c = await build();
    const before = await state(c.trip.id);
    const result = await regenerate(c.trip.id);
    expect(result.body.passengers[0].id).toBe(before.passengers[0]!.id);
    expect(await state(c.trip.id)).toEqual(before);
});

it("requires explicit regeneration and continues history when a removed student returns", async () => {
    const c = await build();
    const first = (await read(c.trip.id)).body.passengers[0];
    await allocation(c, false);
    expect((await read(c.trip.id)).body.passengers[0].id).toBe(first.id);
    expect((await regenerate(c.trip.id)).body).toMatchObject({
        trip: { dataVersion: 2 },
        passengers: [],
    });
    const closedAt = new Date(Date.now() + 60_000);
    await prisma.tripPassenger.update({
        where: { id: first.id },
        data: { effectiveTo: closedAt },
    });
    await allocation(c, true);
    const returned = await regenerate(c.trip.id, 2);
    expect(returned.body.passengers[0]).toMatchObject({
        versionNo: 2,
        plannedPassengerId: c.demands[0]!.assignmentId,
    });
    const rows = await prisma.tripPassenger.findMany({
        where: { tripId: c.trip.id },
        orderBy: { versionNo: "asc" },
    });
    expect(rows[1]!.previousPassengerId).toBe(first.id);
    expect(rows[0]!.effectiveTo!.getTime()).toBeGreaterThan(
        rows[0]!.effectiveFrom.getTime(),
    );
    expect(rows[1]!.effectiveFrom.getTime()).toBeGreaterThan(
        closedAt.getTime(),
    );
    expect(rows[1]!.effectiveTo).toBeNull();
});

it("rejects stale versions before reconciliation and rolls back the full mutation", async () => {
    const c = await build();
    await allocation(c, false);
    const before = await state(c.trip.id);
    const response = await request(app)
        .post(`/api/bus-trips/${c.trip.id}/passengers/regenerate`)
        .set("Cookie", admin)
        .send({ expectedDataVersion: 9 })
        .expect(409);
    expect(response.body.code).toBe("TRIP_VERSION_CONFLICT");
    expect(await state(c.trip.id)).toEqual(before);
});

it("excludes other dates, directions, routes, ended allocations and undated legacy rosters", async () => {
    const c = await build({ count: 2, siblingRoute: true });
    const other = await post("/api/bus-trips", {
        scheduleId: c.schedule.id,
        serviceDate: "2026-09-09",
    });
    expect((await read(other.body.id)).body.passengers).toEqual([]);
    await prisma.plannedPassenger.create({
        data: {
            schoolId: fx.schoolA.id,
            planVersionId: c.plan.id,
            routeId: c.route.id,
            studentId: fx.studentA.id,
            plannedStopId: c.point.id,
            estimatedRideSeconds: 1,
        },
    });
    const current = await prisma.plannedPassenger.findUniqueOrThrow({
        where: { id: c.demands[0]!.assignmentId! },
    });
    const {
        id: ignoredId,
        createdAt: ignoredCreatedAt,
        updatedAt: ignoredUpdatedAt,
        ...data
    } = current;
    void ignoredId;
    void ignoredCreatedAt;
    void ignoredUpdatedAt;
    await prisma.plannedPassenger.create({
        data: { ...data, endedAt: new Date() },
    });
    await prisma.plannedPassenger.create({
        data: { ...data, direction: "DROPOFF" },
    });
    const manifest = manifestSchema.parse((await regenerate(c.trip.id)).body);
    expect(
        manifest.passengers.map((row) => ({
            studentId: row.student.id,
            plannedPassengerId: row.plannedPassengerId,
        })),
    ).toEqual([
        {
            studentId: c.demands[0]!.studentId,
            plannedPassengerId: c.demands[0]!.assignmentId,
        },
    ]);
});

it.each([
    "approval",
    "student",
    "deleted-student",
    "stop",
    "stop-direction",
    "source-day",
    "plan",
    "vehicle",
])(
    "rejects stale %s evidence atomically and retains the saved read",
    async (kind) => {
        const c = await build();
        if (kind === "plan") {
            await prisma.planVersion.update({
                where: { id: c.plan.id },
                data: { status: "DRAFT" },
            });
        }
        if (kind === "vehicle") {
            await prisma.vehicle.update({
                where: { id: fx.busA.id },
                data: { status: "UNAVAILABLE" },
            });
        }
        if (kind === "approval") {
            await prisma.serviceRegistration.update({
                where: { id: c.demands[0]!.registrationId },
                data: { status: "PENDING" },
            });
        }
        if (kind === "student") {
            await prisma.student.update({
                where: { id: fx.studentA.id },
                data: { status: "INACTIVE" },
            });
        }
        if (kind === "deleted-student") {
            await prisma.student.update({
                where: { id: fx.studentA.id },
                data: { deletedAt: new Date() },
            });
        }
        if (kind === "stop") {
            await prisma.stop.update({
                where: { id: fx.stopA.id },
                data: { status: "INACTIVE" },
            });
        }
        if (kind === "stop-direction") {
            await prisma.stop.update({
                where: { id: fx.stopA.id },
                data: { allowsPickup: false },
            });
        }
        if (kind === "source-day") {
            await prisma.registrationDay.update({
                where: { id: c.demands[0]!.dayId },
                data: { serviceDate: new Date("2026-09-09") },
            });
        }
        const before = await state(c.trip.id);
        const response = await request(app)
            .post(`/api/bus-trips/${c.trip.id}/passengers/regenerate`)
            .set("Cookie", admin)
            .send({ expectedDataVersion: 1 })
            .expect(409);
        expect(response.body.code).toBe("MANIFEST_SOURCE_INVALID");
        expect(await state(c.trip.id)).toEqual(before);
        expect((await read(c.trip.id)).body.passengers).toHaveLength(1);
    },
);

it("rolls back trip creation and stops when source validation fails", async () => {
    const c = await build({ create: false });
    await prisma.student.update({
        where: { id: fx.studentA.id },
        data: { status: "INACTIVE" },
    });
    const result = await post(
        "/api/bus-trips",
        { scheduleId: c.schedule.id, serviceDate },
        409,
    );
    expect(result.body.code).toBe("MANIFEST_SOURCE_INVALID");
    expect(
        await prisma.trip.count({ where: { scheduleId: c.schedule.id } }),
    ).toBe(0);
});

it.each([false, true])(
    "rejects missing or ambiguous current trip-stop mappings (duplicate=%s)",
    async (duplicate) => {
        const c = await build();
        const stop = await prisma.tripStop.findFirstOrThrow({
            where: { tripId: c.trip.id, plannedStopId: c.point.id },
        });
        if (duplicate) {
            const {
                id: ignoredId,
                createdAt: ignoredCreatedAt,
                updatedAt: ignoredUpdatedAt,
                ...data
            } = stop;
            void ignoredId;
            void ignoredCreatedAt;
            void ignoredUpdatedAt;
            await prisma.tripStop.create({
                data: {
                    ...data,
                    stopSnapshot: stop.stopSnapshot!,
                    logicalStopKey: randomUUID(),
                },
            });
        } else {
            await prisma.tripStop.update({
                where: { id: stop.id },
                data: { plannedStopId: null },
            });
        }
        const before = await state(c.trip.id);
        const result = await post(
            `/api/bus-trips/${c.trip.id}/passengers/regenerate`,
            { expectedDataVersion: 1 },
            409,
        );
        expect(result.body.code).toBe("MANIFEST_STOP_MISMATCH");
        expect(await state(c.trip.id)).toEqual(before);
    },
);

it("enforces the selected vehicle on create/edit and the route snapshot on regeneration", async () => {
    const c = await build({ count: 2, create: false });
    const small = await post("/api/buses", {
        code: "SMALL",
        plateNumber: "SMALL001",
        studentCapacity: 1,
        status: "AVAILABLE",
    });
    expect(
        (
            await post(
                "/api/bus-trips",
                {
                    scheduleId: c.schedule.id,
                    serviceDate,
                    vehicleId: small.body.id,
                },
                409,
            )
        ).body.code,
    ).toBe("MANIFEST_CAPACITY_EXCEEDED");
    const trip = (
        await post("/api/bus-trips", { scheduleId: c.schedule.id, serviceDate })
    ).body;
    const before = await state(trip.id);
    await request(app)
        .patch(`/api/bus-trips/${trip.id}`)
        .set("Cookie", admin)
        .send({ expectedDataVersion: 1, vehicleId: small.body.id })
        .expect(409);
    expect(await state(trip.id)).toEqual(before);
    await prisma.plannedRoute.update({
        where: { id: c.route.id },
        data: { capacitySnapshot: 1 },
    });
    expect(
        (
            await post(
                `/api/bus-trips/${trip.id}/passengers/regenerate`,
                { expectedDataVersion: 1 },
                409,
            )
        ).body.code,
    ).toBe("MANIFEST_CAPACITY_EXCEEDED");
    expect(await state(trip.id)).toEqual(before);
});

it("versions stop-time changes and rebinds passengers atomically with one trip increment", async () => {
    const c = await build();
    const before = await state(c.trip.id);
    await request(app)
        .patch(`/api/bus-trips/${c.trip.id}`)
        .set("Cookie", admin)
        .send({ expectedDataVersion: 1, plannedStartTime: "06:50" })
        .expect(200);
    const after = await state(c.trip.id);
    expect(after.trip.dataVersion).toBe(2);
    const current = after.passengers.find((row) => !row.effectiveTo)!;
    expect(current).toMatchObject({
        previousPassengerId: before.passengers[0]!.id,
        versionNo: 2,
    });
    expect(current.tripStopId).not.toBe(before.passengers[0]!.tripStopId);
    expect(
        after.passengers.find((row) => row.id === before.passengers[0]!.id)!
            .tripStopId,
    ).toBe(before.passengers[0]!.tripStopId);
    const rebound = after.stops.find((stop) => stop.id === current.tripStopId)!;
    expect(rebound.effectiveFrom).toEqual(current.effectiveFrom);
    await request(app)
        .patch(`/api/bus-trips/${c.trip.id}`)
        .set("Cookie", admin)
        .send({ expectedDataVersion: 2, driverId: fx.resourcesA.driver.id })
        .expect(200);
    expect((await state(c.trip.id)).passengers).toEqual(after.passengers);
    await post(
        `/api/bus-trips/${c.trip.id}/cancel`,
        { expectedDataVersion: 3, reason: "School closed" },
        200,
    );
    expect((await state(c.trip.id)).passengers).toEqual(after.passengers);
    expect(
        (
            await post(
                `/api/bus-trips/${c.trip.id}/passengers/regenerate`,
                { expectedDataVersion: 4 },
                409,
            )
        ).body.code,
    ).toBe("TRIP_NOT_PLANNED");
});

it.each(["OPEN", "COMPLETED", "CANCELLED", "inconsistent-start"])(
    "freezes the saved manifest for %s",
    async (status) => {
        const c = await build();
        await prisma.trip.update({
            where: { id: c.trip.id },
            data: {
                status: status === "inconsistent-start" ? "PLANNED" : status,
                startedAt: status === "CANCELLED" ? null : new Date(),
            },
        });
        const before = await state(c.trip.id);
        expect(
            (
                await post(
                    `/api/bus-trips/${c.trip.id}/passengers/regenerate`,
                    { expectedDataVersion: 1 },
                    409,
                )
            ).body.code,
        ).toBe("TRIP_NOT_PLANNED");
        await request(app)
            .patch(`/api/bus-trips/${c.trip.id}`)
            .set("Cookie", admin)
            .send({ expectedDataVersion: 1, driverId: fx.resourcesA.driver.id })
            .expect(409);
        expect(await state(c.trip.id)).toEqual(before);
        await read(c.trip.id).expect(200);
    },
);

it("keeps operational dispositions instead of overwriting them", async () => {
    const c = await build();
    await prisma.tripPassenger.updateMany({
        where: { tripId: c.trip.id },
        data: { disposition: "ABSENT_APPROVED" },
    });
    const before = await state(c.trip.id);
    expect(
        (
            await post(
                `/api/bus-trips/${c.trip.id}/passengers/regenerate`,
                { expectedDataVersion: 1 },
                409,
            )
        ).body.code,
    ).toBe("MANIFEST_HAS_OPERATIONAL_CHANGES");
    expect(await state(c.trip.id)).toEqual(before);
    expect((await read(c.trip.id)).body.passengers[0].disposition).toBe(
        "ABSENT_APPROVED",
    );
});

it("enforces tenant and role permissions while keeping trip mutations admin-only", async () => {
    const c = await build();
    const driver = await loginAs(app, fx.driverA.email);
    await read(c.trip.id, driver).expect(200);
    await prisma.driverProfile.update({
        where: { id: fx.resourcesA.driver.id },
        data: { status: "UNAVAILABLE" },
    });
    await read(c.trip.id, driver).expect(200);
    await post(
        "/api/bus-trips",
        { scheduleId: c.schedule.id, serviceDate: "2026-09-09" },
        400,
    );
    await request(app)
        .get(`/api/bus-trips/${c.trip.id}/passengers`)
        .expect(401);
    await read(c.trip.id, parent).expect(403);
    await read(c.trip.id, await loginAs(app, fx.superAdmin.email)).expect(403);
    await read(c.trip.id, await loginAs(app, fx.adminB.email)).expect(404);
    await read(fx.tripB.id).expect(404);
    for (const url of ["/api/bus-trips", `/api/bus-trips/${c.trip.id}`]) {
        await request(app).get(url).set("Cookie", driver).expect(200);
    }
    await request(app)
        .post(`/api/bus-trips/${c.trip.id}/passengers/regenerate`)
        .set("Cookie", driver)
        .send({ expectedDataVersion: 1 })
        .expect(403);
    await prisma.trip.update({
        where: { id: c.trip.id },
        data: { initialDriverId: null },
    });
    await read(c.trip.id, driver).expect(403);
    await prisma.trip.update({
        where: { id: c.trip.id },
        data: { initialDriverId: fx.resourcesA.driver.id },
    });
    await prisma.driverProfile.update({
        where: { id: fx.resourcesA.driver.id },
        data: { deletedAt: new Date() },
    });
    await read(c.trip.id, driver).expect(403);
});

it("authorizes the actual reassigned driver and reads stored attendance and historical stop labels", async () => {
    const c = await build();
    const first = (await state(c.trip.id)).passengers[0]!;
    await request(app)
        .patch(`/api/bus-trips/${c.trip.id}`)
        .set("Cookie", admin)
        .send({ expectedDataVersion: 1, plannedStartTime: "06:50" })
        .expect(200);
    const newAccount = await prisma.userAccount.create({
        data: {
            schoolId: fx.schoolA.id,
            email: "second-driver@gw.test",
            displayName: "Second driver",
            role: "DRIVER",
            status: "ACTIVE",
            activatedAt: new Date(),
            passwordHash: await bcrypt.hash(TEST_PASSWORD, 10),
        },
    });
    const newDriver = await prisma.driverProfile.create({
        data: {
            schoolId: fx.schoolA.id,
            accountId: newAccount.id,
            code: "DRV002",
            fullName: "Second driver",
            phone: "0900000001",
            status: "AVAILABLE",
        },
    });
    const start = new Date(Date.now() - 10000),
        switched = new Date(Date.now() - 5000);
    const oldAssignment = await prisma.tripAssignment.create({
        data: {
            schoolId: fx.schoolA.id,
            tripId: c.trip.id,
            vehicleId: fx.busA.id,
            driverId: fx.resourcesA.driver.id,
            effectiveFrom: start,
            effectiveTo: switched,
            assignedById: fx.adminA.id,
        },
    });
    const assignment = await prisma.tripAssignment.create({
        data: {
            schoolId: fx.schoolA.id,
            tripId: c.trip.id,
            vehicleId: fx.busA.id,
            driverId: newDriver.id,
            previousAssignmentId: oldAssignment.id,
            effectiveFrom: switched,
            assignedById: fx.adminA.id,
        },
    });
    await prisma.trip.update({
        where: { id: c.trip.id },
        data: { status: "OPEN", startedAt: start },
    });
    for (const [eventKind, occurredAt] of [
        ["ALIGHT", switched],
        ["BOARD", start],
    ] as const) {
        await prisma.attendanceEvent.create({
            data: {
                schoolId: fx.schoolA.id,
                tripId: c.trip.id,
                studentId: fx.studentA.id,
                assignmentId: assignment.id,
                tripPassengerId: first.id,
                tripStopId: first.tripStopId,
                eventKind,
                occurredAt,
                method: "MANUAL",
                outsideManifest: false,
                operationKey: randomUUID(),
                recordedById: newAccount.id,
            },
        });
    }
    await prisma.stop.update({
        where: { id: fx.stopA.id },
        data: { name: "Renamed live point" },
    });
    await prisma.student.update({
        where: { id: fx.studentA.id },
        data: { deletedAt: new Date() },
    });
    await prisma.driverProfile.update({
        where: { id: newDriver.id },
        data: { status: "UNAVAILABLE" },
    });
    const currentDriver = await loginAs(app, newAccount.email);
    const saved = await read(c.trip.id, currentDriver).expect(200);
    expect(saved.body.passengers[0].stop.name).toBe(fx.stopA.name);
    expect(
        saved.body.passengers[0].attendance.map(
            (event: { kind: string }) => event.kind,
        ),
    ).toEqual(["BOARD", "ALIGHT"]);
    await read(c.trip.id, await loginAs(app, fx.driverA.email)).expect(403);
    await prisma.trip.update({
        where: { id: c.trip.id },
        data: { status: "COMPLETED", completedAt: new Date() },
    });
    await prisma.tripAssignment.update({
        where: { id: assignment.id },
        data: { effectiveTo: new Date() },
    });
    await read(c.trip.id, currentDriver).expect(200);
});

it("requires Serializable supplied transactions and allows the future start helper to roll back with its caller", async () => {
    const c = await build();
    await expect(
        transaction(
            (db) =>
                listEffectiveRouteAssignments(
                    fx.schoolA.id,
                    { routeId: c.route.id, serviceDate, direction: "PICKUP" },
                    db,
                ),
            "RepeatableRead",
        ),
    ).rejects.toThrow("Serializable");
    await allocation(c, false);
    const before = await state(c.trip.id);
    await expect(
        transaction(async (db) => {
            await prepareTripManifest(db, actor(), c.trip.id, {
                expectedDataVersion: 1,
            });
            throw new Error("Start validation failed");
        }, "Serializable"),
    ).rejects.toThrow("Start validation failed");
    expect(await state(c.trip.id)).toEqual(before);
});

it.each(["P2034", "40001", "40P01"])(
    "retries serialization/deadlock failure %s three times then returns an actionable conflict",
    async (code) => {
        const work = vi.fn(async () => {
            throw new Prisma.PrismaClientKnownRequestError(
                "Serialization failure",
                {
                    code: code === "P2034" ? code : "P2010",
                    meta: code === "P2034" ? undefined : { code },
                    clientVersion: Prisma.prismaVersion.client,
                },
            );
        });
        await expect(manifestTransaction(work)).rejects.toMatchObject({
            code: "MANIFEST_CONCURRENT_CHANGE",
        });
        expect(work).toHaveBeenCalledTimes(3);
    },
);

it("serializes overlapping regeneration requests to one change and one stale-version rejection", async () => {
    const c = await build();
    await allocation(c, false);
    let release!: () => void;
    let locked!: () => void;
    const acquired = new Promise<void>((resolve) => {
        locked = resolve;
    });
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    const holder = prisma.$transaction(
        async (db) => {
            await db.$queryRaw`SELECT id FROM trip WHERE id = ${c.trip.id}::uuid FOR UPDATE`;
            locked();
            await gate;
        },
        { timeout: 20000 },
    );
    const pending: Promise<unknown>[] = [holder];
    try {
        await Promise.race([acquired, holder]);
        const send = () =>
            request(app)
                .post(`/api/bus-trips/${c.trip.id}/passengers/regenerate`)
                .set("Cookie", admin)
                .send({ expectedDataVersion: 1 })
                .then((response) => response);
        const first = send();
        pending.push(first);
        const second = send();
        pending.push(second);
        void Promise.allSettled(pending);
        await vi.waitFor(
            async () => {
                const [row] = await prisma.$queryRaw<
                    { count: number }[]
                >`SELECT count(*)::int AS count FROM pg_stat_activity
                WHERE wait_event_type = 'Lock' AND query LIKE '%FROM trip WHERE school_id%'`;
                expect(row!.count).toBeGreaterThanOrEqual(2);
            },
            { timeout: 10000, interval: 25 },
        );
        release();
        await holder;
        const responses = await Promise.all([first, second]);
        expect(responses.map((response) => response.status).sort()).toEqual([
            200, 409,
        ]);
        expect(
            responses.find((response) => response.status === 409)!.body.code,
        ).toBe("TRIP_VERSION_CONFLICT");
        expect((await read(c.trip.id)).body).toMatchObject({
            trip: { dataVersion: 2 },
            passengers: [],
        });
        expect(
            await prisma.tripPassenger.count({
                where: { tripId: c.trip.id, effectiveTo: null },
            }),
        ).toBe(0);
    } finally {
        release();
        await Promise.allSettled(pending);
    }
});

it.each(["edit", "cancel"])(
    "serializes regeneration with a concurrent preparation %s",
    async (operation) => {
        const c = await build();
        await allocation(c, false);
        let release!: () => void;
        let locked!: () => void;
        const acquired = new Promise<void>((resolve) => {
            locked = resolve;
        });
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const holder = prisma.$transaction(
            async (db) => {
                await db.$queryRaw`SELECT id FROM trip WHERE id = ${c.trip.id}::uuid FOR UPDATE`;
                locked();
                await gate;
            },
            { timeout: 20000 },
        );
        const pending: Promise<unknown>[] = [holder];
        try {
            await Promise.race([acquired, holder]);
            const regeneration = request(app)
                .post(`/api/bus-trips/${c.trip.id}/passengers/regenerate`)
                .set("Cookie", admin)
                .send({ expectedDataVersion: 1 })
                .then((response) => response);
            pending.push(regeneration);
            const preparation = (
                operation === "edit"
                    ? request(app)
                          .patch(`/api/bus-trips/${c.trip.id}`)
                          .set("Cookie", admin)
                          .send({
                              expectedDataVersion: 1,
                              plannedStartTime: "06:50",
                          })
                    : request(app)
                          .post(`/api/bus-trips/${c.trip.id}/cancel`)
                          .set("Cookie", admin)
                          .send({
                              expectedDataVersion: 1,
                              reason: "Concurrent cancellation",
                          })
            ).then((response) => response);
            pending.push(preparation);
            void Promise.allSettled(pending);
            await vi.waitFor(
                async () => {
                    const [row] = await prisma.$queryRaw<
                        { count: number }[]
                    >`SELECT count(*)::int AS count FROM pg_stat_activity
                WHERE wait_event_type = 'Lock' AND query LIKE '%FROM trip WHERE school_id%'`;
                    expect(row!.count).toBeGreaterThanOrEqual(2);
                },
                { timeout: 10000, interval: 25 },
            );
            release();
            await holder;
            const responses = await Promise.all([regeneration, preparation]);
            expect(responses.map((response) => response.status).sort()).toEqual(
                [200, 409],
            );
            const saved = await state(c.trip.id);
            expect(saved.trip.dataVersion).toBe(2);
            const current = saved.passengers.filter((row) => !row.effectiveTo);
            expect(current).toHaveLength(responses[0]!.status === 200 ? 0 : 1);
            expect(
                current.every((row) =>
                    saved.stops.some(
                        (stop) =>
                            stop.id === row.tripStopId && !stop.effectiveTo,
                    ),
                ),
            ).toBe(true);
        } finally {
            release();
            await Promise.allSettled(pending);
        }
    },
);

it("keeps a complete serial snapshot when an allocation changes while generation is reading", async () => {
    const c = await build();
    let release!: () => void;
    let locked!: () => void;
    const acquired = new Promise<void>((resolve) => {
        locked = resolve;
    });
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    const holder = prisma.$transaction(
        async (db) => {
            await db.$queryRaw`SELECT id FROM student WHERE id = ${fx.studentA.id}::uuid FOR UPDATE`;
            locked();
            await gate;
        },
        { timeout: 20000 },
    );
    const pending: Promise<unknown>[] = [holder];
    try {
        await Promise.race([acquired, holder]);
        const regeneration = request(app)
            .post(`/api/bus-trips/${c.trip.id}/passengers/regenerate`)
            .set("Cookie", admin)
            .send({ expectedDataVersion: 1 })
            .then((response) => response);
        pending.push(regeneration);
        void Promise.allSettled(pending);
        await vi.waitFor(
            async () => {
                const [row] = await prisma.$queryRaw<
                    { count: number }[]
                >`SELECT count(*)::int AS count FROM pg_stat_activity
                WHERE wait_event_type = 'Lock' AND query LIKE '%FROM student WHERE school_id%'`;
                expect(row!.count).toBeGreaterThanOrEqual(1);
            },
            { timeout: 10000, interval: 25 },
        );
        await allocation(c, false);
        release();
        await holder;
        const result = await regeneration;
        expect(result.status).toBe(200);
        expect([0, 1]).toContain(result.body.passengers.length);
        const currentVersion = result.body.trip.dataVersion;
        expect(
            (await regenerate(c.trip.id, currentVersion)).body.passengers,
        ).toEqual([]);
        const history = await prisma.tripPassenger.findMany({
            where: { tripId: c.trip.id },
        });
        expect(history).toHaveLength(1);
        expect(history[0]!.effectiveTo).not.toBeNull();
    } finally {
        release();
        await Promise.allSettled(pending);
    }
});

it.each(["start", "end"])(
    "uses the pinned plan after schedule deactivation and includes the validity %s date",
    async (boundary) => {
        const c = await build();
        const bounds =
            boundary === "start"
                ? { effectiveFrom: serviceDate, effectiveTo: "2026-09-09" }
                : { effectiveFrom: "2026-09-07", effectiveTo: serviceDate };
        await prisma.planVersion.update({
            where: { id: c.plan.id },
            data: {
                effectiveFrom: new Date(bounds.effectiveFrom),
                effectiveTo: new Date(bounds.effectiveTo),
            },
        });
        await post(
            `/api/recurring-schedules/${c.schedule.id}/deactivate`,
            {},
            200,
        );
        const revision = await post(
            `/api/route-plans/${c.plan.id}/versions`,
            {
                referenceDate: serviceDate,
                direction: "PICKUP",
                policyVersionId: fx.resourcesA.policy.id,
                ...bounds,
                routes: [
                    {
                        routeCode: c.route.routeCode,
                        label: c.route.label,
                        vehicleId: fx.busA.id,
                        distanceMetres: c.route.distanceMetres,
                        durationSeconds: c.route.durationSeconds,
                        stops: c.route.stops.map((stop) => ({
                            stopId: stop.stopId,
                            plannedTime: stop.plannedTime,
                        })),
                    },
                ],
            },
            201,
        );
        await post(
            `/api/route-plans/${revision.body.id}/approve`,
            { approvalToken: revision.body.approvalToken },
            200,
        );
        expect(revision.body.id).not.toBe(c.plan.id);
        const result = await regenerate(c.trip.id);
        expect(result.body.passengers[0].plannedPassengerId).toBe(
            c.demands[0]!.assignmentId,
        );
        expect(result.body.trip.dataVersion).toBe(1);
    },
);
