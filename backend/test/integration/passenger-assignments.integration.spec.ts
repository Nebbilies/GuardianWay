import { beforeAll, beforeEach, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";
import prisma from "../../src/config/prisma";
import redis from "../../src/config/redis";
import { resetAndSeed, TEST_PASSWORD } from "./fixtures";
import { loadApp, loginAs } from "./helpers/login";

const { seedDemo } = require("../../prisma/seed-demo.cjs");
const { recordId } = require("../../prisma/demo-record-id.cjs");
const demo = {
    BOOTSTRAP_PLATFORM_EMAIL: "assignment-platform@gw.test",
    BOOTSTRAP_PLATFORM_PASSWORD: TEST_PASSWORD,
    DEMO_ADMIN_EMAIL: "assignment-admin@gw.test",
    DEMO_ADMIN_PASSWORD: TEST_PASSWORD,
    DEMO_SCHOOL_CODE: "ASSIGNMENTS",
};

let app: Express;
let cookies: string[];
let schoolId: string;
let foreignAdmin: string;
let parent: string;
const id = (key: string): string => recordId(schoolId, key);
const path = () => `/api/route-plans/${id("plan-am")}/passenger-assignments`;
const list = (date = "2026-11-23") =>
    request(app).get(`${path()}?serviceDate=${date}`).set("Cookie", cookies);

beforeAll(async () => {
    app = await loadApp();
});

beforeEach(async () => {
    const fixture = await resetAndSeed();
    foreignAdmin = fixture.adminA.email;
    parent = fixture.parentA.email;
    await redis.flushDb();
    await seedDemo(prisma, demo);
    schoolId = (
        await prisma.school.findUniqueOrThrow({
            where: { code: demo.DEMO_SCHOOL_CODE },
        })
    ).id;
    cookies = await loginAs(app, demo.DEMO_ADMIN_EMAIL);
});

it("assigns the same student separately on the dropoff direction", async () => {
    const morning = (await list()).body.data.find(
        (row: { registrationDayId: string }) =>
            row.registrationDayId === id("day-1-23-PICKUP"),
    );
    const day = await prisma.registrationDay.create({
        data: {
            schoolId,
            registrationId: id("registration-1"),
            serviceDate: new Date("2026-11-23"),
            direction: "DROPOFF",
            requestedStopId: id("stop-0"),
            approvedStopId: id("stop-0"),
            approvalStopSnapshot: { code: "BEN" },
        },
    });
    const path = `/api/route-plans/${id("plan-pm")}/passenger-assignments`;
    const saved = await request(app)
        .put(`${path}/${day.id}`)
        .set("Cookie", cookies)
        .send({
            expectedAssignmentId: null,
            target: {
                routeId: id("route-pm"),
                plannedStopId: id("route-pm-0"),
            },
        })
        .expect(200);
    expect(saved.body.assignment.estimatedRideSeconds).toBe(1500);
    const afternoon = await request(app)
        .get(`${path}?serviceDate=2026-11-23`)
        .set("Cookie", cookies)
        .expect(200);
    expect(afternoon.body.plan.direction).toBe("DROPOFF");
    expect(afternoon.body.data[0].assignment.id).toBe(saved.body.assignment.id);
    expect(
        (await list()).body.data.find(
            (row: { registrationDayId: string }) =>
                row.registrationDayId === morning.registrationDayId,
        ).assignment,
    ).toEqual(morning.assignment);
});

it("reads approved demand, saves an eligible student and returns the new route load", async () => {
    const initial = await list();
    expect(initial.status).toBe(200);
    expect(initial.body.data).toHaveLength(4);
    const route = initial.body.routes[0];
    const point = route.stops.find(
        (stop: { stopId: string }) => stop.stopId === id("stop-0"),
    );
    expect(route.assignedCount).toBe(4);
    const day = id("day-5-23-PICKUP");
    const approval = await request(app)
        .post(`/api/service-registrations/${id("registration-5")}/approve`)
        .set("Cookie", cookies)
        .send({
            assignments: [
                { registrationDayId: day, approvedStopId: id("stop-0") },
            ],
        });
    expect(approval.status).toBe(200);

    const save = () =>
        request(app)
            .put(`${path()}/${day}`)
            .set("Cookie", cookies)
            .send({
                expectedAssignmentId: null,
                target: { routeId: route.id, plannedStopId: point.id },
            });
    const result = await save();
    expect(result.status).toBe(200);
    expect(result.body.assignment).toMatchObject({
        routeId: route.id,
        plannedStopId: point.id,
    });
    expect((await save()).body).toEqual(result.body);
    const after = await list();
    expect(after.body.routes[0].assignedCount).toBe(5);
    expect(
        after.body.data.find(
            (row: { registrationDayId: string }) =>
                row.registrationDayId === day,
        ).assignment,
    ).toEqual(result.body.assignment);
});

it("restricts access to the school's administrators and locks completed trips", async () => {
    const url = `${path()}?serviceDate=2026-11-16`;
    expect(
        (
            await request(app)
                .get(url)
                .set("Cookie", await loginAs(app, foreignAdmin))
        ).status,
    ).toBe(404);
    expect(
        (
            await request(app)
                .get(url)
                .set("Cookie", await loginAs(app, parent))
        ).status,
    ).toBe(403);
    const view = await list("2026-11-16");
    expect(view.status).toBe(200);
    const [row] = view.body.data;
    const removal = await request(app)
        .put(`${path()}/${row.registrationDayId}`)
        .set("Cookie", cookies)
        .send({ expectedAssignmentId: row.assignment.id, target: null });
    expect(removal.status).toBe(409);
    expect(removal.body.code).toBe("ASSIGNMENT_TRIP_STARTED");
});

it("rejects wrong points and serializes concurrent writes for the last seat", async () => {
    const view = await list();
    const [first, second] = view.body.data;
    const route = view.body.routes[0];
    const put = (registrationDayId: string, body: unknown) =>
        request(app)
            .put(`${path()}/${registrationDayId}`)
            .set("Cookie", cookies)
            .send(body);
    for (const row of [first, second]) {
        expect(
            (
                await put(row.registrationDayId, {
                    expectedAssignmentId: row.assignment.id,
                    target: null,
                })
            ).status,
        ).toBe(200);
    }
    await prisma.plannedRoute.update({
        where: { id: route.id },
        data: { capacitySnapshot: 3 },
    });
    const wrong = await put(first.registrationDayId, {
        expectedAssignmentId: null,
        target: { routeId: route.id, plannedStopId: id("route-am-1") },
    });
    expect(wrong.status).toBe(400);
    expect(wrong.body.code).toBe("ASSIGNMENT_STOP_MISMATCH");
    const results = await Promise.all(
        [first, second].map((row) =>
            put(row.registrationDayId, {
                expectedAssignmentId: null,
                target: { routeId: route.id, plannedStopId: id("route-am-0") },
            }),
        ),
    );
    expect(results.map((response) => response.status).sort()).toEqual([
        200, 409,
    ]);
    expect(results.find((response) => response.status === 409)?.body.code).toBe(
        "ASSIGNMENT_ROUTE_FULL",
    );
    expect((await list()).body.routes[0].assignedCount).toBe(3);
    await seedDemo(prisma, demo);
    expect((await list()).body.routes[0].assignedCount).toBe(3);
});

it("locks a registration day with a completed trip when its legacy assignment has no dated row", async () => {
    const date = "2026-11-16";
    const [student] = (await list(date)).body.data;
    // Model a legacy assignment that the backfill could not date.
    await prisma.plannedPassenger.delete({
        where: { id: student.assignment.id, schoolId },
    });
    const revision = await request(app)
        .post(`/api/route-plans/${id("plan-am")}/versions`)
        .set("Cookie", cookies)
        .send({
            referenceDate: date,
            effectiveFrom: date,
            direction: "PICKUP",
            policyVersionId: id("policy"),
            routes: [
                {
                    routeCode: "DON01",
                    label: "Đón sáng",
                    vehicleId: id("bus-1"),
                    distanceMetres: 5200,
                    durationSeconds: 1500,
                    stops: [
                        { stopId: id("stop-0"), plannedTime: "07:00" },
                        { stopId: id("stop-1"), plannedTime: "07:25" },
                    ],
                },
            ],
        })
        .expect(201);
    const planPath = `/api/route-plans/${revision.body.id}`;
    const approved = await request(app)
        .post(`${planPath}/approve`)
        .set("Cookie", cookies)
        .send({ approvalToken: revision.body.approvalToken })
        .expect(200);
    const [route] = approved.body.routes;
    const assignments = `${planPath}/passenger-assignments`;
    const saved = await request(app)
        .put(`${assignments}/${student.registrationDayId}`)
        .set("Cookie", cookies)
        .send({
            expectedAssignmentId: null,
            target: { routeId: route.id, plannedStopId: route.stops[0].id },
        })
        .expect(409);
    expect(saved.body.code).toBe("ASSIGNMENT_TRIP_STARTED");
    const view = await request(app)
        .get(`${assignments}?serviceDate=${date}`)
        .set("Cookie", cookies)
        .expect(200);
    expect(
        view.body.data.find(
            (row: { registrationDayId: string }) =>
                row.registrationDayId === student.registrationDayId,
        ),
    ).toMatchObject({
        assignment: null,
        trips: [{ id: id("trip-am-16"), started: true, status: "COMPLETED" }],
    });
});

it("keeps the original assignment through approval and requires an explicit move", async () => {
    const view = await list();
    const [student] = view.body.data;
    const original = await request(app)
        .get(`/api/route-plans/${id("plan-am")}`)
        .set("Cookie", cookies)
        .expect(200);
    const {
        referenceDate,
        direction,
        policyVersionId,
        effectiveFrom,
        effectiveTo,
        routes,
    } = original.body;
    const revision = await request(app)
        .post(`/api/route-plans/${id("plan-am")}/versions`)
        .set("Cookie", cookies)
        .send({
            referenceDate,
            direction,
            policyVersionId,
            effectiveFrom,
            effectiveTo,
            routes: routes.map(
                ({
                    routeCode,
                    label,
                    vehicleId,
                    distanceMetres,
                    durationSeconds,
                    stops,
                }: (typeof routes)[number]) => ({
                    routeCode,
                    label,
                    vehicleId,
                    distanceMetres,
                    durationSeconds,
                    stops: stops.map(
                        ({
                            stopId,
                            plannedTime,
                        }: {
                            stopId: string;
                            plannedTime: string;
                        }) => ({ stopId, plannedTime }),
                    ),
                }),
            ),
        })
        .expect(201);
    const revisionPath = `/api/route-plans/${revision.body.id}`;
    const draft = await request(app)
        .get(revisionPath + "/passenger-assignments?serviceDate=2026-11-23")
        .set("Cookie", cookies);
    expect(draft.body.code).toBe("ASSIGNMENT_PLAN_NOT_APPLICABLE");
    await request(app)
        .post(revisionPath + "/approve")
        .set("Cookie", cookies)
        .send({ approvalToken: revision.body.approvalToken })
        .expect(200);
    const assignments = revisionPath + "/passenger-assignments";
    const revised = await request(app)
        .get(assignments + "?serviceDate=2026-11-23")
        .set("Cookie", cookies)
        .expect(200);
    expect(
        revised.body.data.find(
            (row: { registrationDayId: string }) =>
                row.registrationDayId === student.registrationDayId,
        ).assignment,
    ).toEqual(student.assignment);
    const [route] = revised.body.routes;
    const target = { routeId: route.id, plannedStopId: route.stops[0].id };
    const move = (expectedAssignmentId: string | null) =>
        request(app)
            .put(`${assignments}/${student.registrationDayId}`)
            .set("Cookie", cookies)
            .send({ expectedAssignmentId, target });
    expect((await move(null)).body.code).toBe("ASSIGNMENT_CHANGED");
    const moved = await move(student.assignment.id);
    expect(moved.status).toBe(200);
    expect(moved.body.assignment.planVersionId).toBe(revision.body.id);
    expect((await list()).body.routes[0].assignedCount).toBe(3);
    expect((await list("2026-11-16")).body.routes[0].assignedCount).toBe(2);
    const otherDirection = await request(app)
        .put(
            `/api/route-plans/${id("plan-pm")}/passenger-assignments/${student.registrationDayId}`,
        )
        .set("Cookie", cookies)
        .send({ expectedAssignmentId: moved.body.assignment.id, target: null });
    expect(otherDirection.body.code).toBe("ASSIGNMENT_PLAN_NOT_APPLICABLE");
});
