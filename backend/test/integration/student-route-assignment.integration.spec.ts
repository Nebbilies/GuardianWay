import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "pg";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import request from "supertest";
import type { Express } from "express";
import prisma from "../../src/config/prisma";
import redisClient from "../../src/config/redis";
import { planSchema } from "../../src/modules/planning/route-plans";
import { registrationSchema } from "../../src/modules/planning/service-registrations";
import {
    assignmentSchema,
    assignmentRouteSchema,
    listEffectiveRouteAssignments,
} from "../../src/modules/planning/student-route-assignments";
import { resetAndSeed, type Fixture } from "./fixtures";
import { loadApp, loginAs } from "./helpers/login";

type Direction = "PICKUP" | "DROPOFF";
type Target = {
    routeId: string;
    plannedStopId: string;
    planVersionId: string;
    vehicleId: string;
};
const base = "/api/student-route-assignments";
const date = "2026-09-01";

describe("BL-063: approved daily student route assignments", () => {
    let app: Express,
        fx: Fixture,
        admin: string[],
        parent: string[],
        terminalId: string;
    let counter: number;
    beforeAll(async () => {
        app = await loadApp();
    });
    beforeEach(async () => {
        fx = await resetAndSeed();
        counter = 0;
        await redisClient.flushDb();
        admin = await loginAs(app, fx.adminA.email);
        parent = await loginAs(app, fx.parentA.email);
        const terminal = await prisma.stop.create({
            data: {
                schoolId: fx.schoolA.id,
                code: "SCHOOL",
                name: "School terminal",
                address: "School address",
                latitude: 10.8,
                longitude: 106.7,
                kind: "SCHOOL",
                status: "ACTIVE",
                allowsPickup: true,
                allowsDropoff: true,
            },
        });
        terminalId = terminal.id;
        await prisma.schoolPolicyVersion.update({
            where: { id: fx.resourcesA.policy.id },
            data: { dropoffDepartureTime: new Date("1970-01-01T15:00Z") },
        });
    });

    async function newStudent() {
        return prisma.student.create({
            data: {
                schoolId: fx.schoolA.id,
                studentCode: `HS${++counter}`,
                fullName: `Student ${counter}`,
                status: "ACTIVE",
            },
        });
    }
    async function route(
        options: {
            direction?: Direction;
            from?: string;
            to?: string | null;
            capacity?: number;
            stopId?: string;
            draft?: boolean;
        } = {},
    ): Promise<Target> {
        const number = ++counter;
        const vehicle = await prisma.vehicle.create({
            data: {
                schoolId: fx.schoolA.id,
                code: `V${number}`,
                plateNumber: `TEST${number}`,
                studentCapacity: options.capacity ?? 29,
                status: "AVAILABLE",
            },
        });
        const direction = options.direction ?? "PICKUP";
        const stops =
            direction === "PICKUP"
                ? [
                      {
                          stopId: options.stopId ?? fx.stopA.id,
                          plannedTime: "07:00",
                      },
                      { stopId: terminalId, plannedTime: "07:30" },
                  ]
                : [
                      { stopId: terminalId, plannedTime: "15:00" },
                      {
                          stopId: options.stopId ?? fx.stopA.id,
                          plannedTime: "15:30",
                      },
                  ];
        const created = await request(app)
            .post("/api/route-plans")
            .set("Cookie", admin)
            .send({
                referenceDate: options.from ?? date,
                direction,
                policyVersionId: fx.resourcesA.policy.id,
                effectiveFrom: options.from ?? date,
                effectiveTo:
                    options.to === undefined ? "2026-12-31" : options.to,
                routes: [
                    {
                        routeCode: `R${number}`,
                        label: `Route ${number}`,
                        vehicleId: vehicle.id,
                        distanceMetres: 10000,
                        durationSeconds: 1800,
                        stops,
                    },
                ],
            });
        expect(created.status, created.text).toBe(201);
        let plan = planSchema.parse(created.body);
        if (!options.draft) {
            const approved = await request(app)
                .post(`/api/route-plans/${plan.id}/approve`)
                .set("Cookie", admin)
                .send({ approvalToken: plan.approvalToken });
            expect(approved.status, approved.text).toBe(200);
            plan = planSchema.parse(approved.body);
        }
        const selected = plan.routes[0]!;
        return {
            routeId: selected.id,
            plannedStopId: selected.stops.find(
                (point) => point.stopId === (options.stopId ?? fx.stopA.id),
            )!.id,
            planVersionId: plan.id,
            vehicleId: vehicle.id,
        };
    }
    async function demand(
        options: {
            studentId?: string;
            serviceDate?: string;
            direction?: Direction;
            stopId?: string;
            status?: "PENDING" | "APPROVED" | "REJECTED";
            submit?: boolean;
        } = {},
    ) {
        const studentId = options.studentId ?? fx.studentA.id;
        let registrationId: string, dayId: string;
        if (options.submit) {
            await prisma.guardianLink.create({
                data: {
                    schoolId: fx.schoolA.id,
                    studentId,
                    guardianAccountId: fx.parentA.id,
                    relationshipLabel: "Parent",
                    canTrack: true,
                    canRequest: true,
                    confirmedById: fx.adminA.id,
                    effectiveFrom: new Date(Date.now() - 60000),
                },
            });
            const submitted = await request(app)
                .post("/api/service-registrations")
                .set("Cookie", parent)
                .send({
                    studentId,
                    days: [
                        {
                            serviceDate: options.serviceDate ?? date,
                            direction: options.direction ?? "PICKUP",
                            requestedStopId: options.stopId ?? fx.stopA.id,
                        },
                    ],
                });
            expect(submitted.status, submitted.text).toBe(201);
            const registration = registrationSchema.parse(submitted.body);
            registrationId = registration.id;
            dayId = registration.days[0]!.id;
        } else {
            const registration = await prisma.serviceRegistration.create({
                data: {
                    schoolId: fx.schoolA.id,
                    studentId,
                    status: "PENDING",
                    submittedById: fx.parentA.id,
                    submittedAt: new Date(),
                },
            });
            const day = await prisma.registrationDay.create({
                data: {
                    schoolId: fx.schoolA.id,
                    registrationId: registration.id,
                    serviceDate: new Date(
                        `${options.serviceDate ?? date}T00:00Z`,
                    ),
                    direction: options.direction ?? "PICKUP",
                    requestedStopId: options.stopId ?? fx.stopA.id,
                },
            });
            registrationId = registration.id;
            dayId = day.id;
        }
        if (options.status === "REJECTED") {
            const rejected = await request(app)
                .post(`/api/service-registrations/${registrationId}/reject`)
                .set("Cookie", admin)
                .send({ reviewNote: "Cannot serve this demand" });
            expect(rejected.status, rejected.text).toBe(200);
        } else if (options.status !== "PENDING") {
            const approved = await request(app)
                .post(`/api/service-registrations/${registrationId}/approve`)
                .set("Cookie", admin)
                .send({
                    assignments: [
                        {
                            registrationDayId: dayId,
                            approvedStopId: options.stopId ?? fx.stopA.id,
                        },
                    ],
                });
            expect(approved.status, approved.text).toBe(200);
        }
        return { id: dayId, registrationId, studentId };
    }
    function assign(
        dayId: string,
        target: Target,
        expectedAssignmentVersion = 0,
        extra: Record<string, unknown> = {},
    ) {
        return request(app)
            .put(`${base}/${dayId}`)
            .set("Cookie", admin)
            .send({
                routeId: target.routeId,
                plannedStopId: target.plannedStopId,
                expectedAssignmentVersion,
                ...extra,
            });
    }
    function release(dayId: string, expectedAssignmentVersion = 1) {
        return request(app)
            .post(`${base}/${dayId}/unassign`)
            .set("Cookie", admin)
            .send({
                expectedAssignmentVersion,
                reason: "Coordinator released the allocation",
            });
    }
    function queue(query: Record<string, string | number> = {}) {
        return request(app)
            .get(base)
            .query({ serviceDate: date, direction: "PICKUP", ...query })
            .set("Cookie", admin);
    }
    function effective(
        target: Target,
        serviceDate = date,
        direction: Direction = "PICKUP",
    ) {
        return listEffectiveRouteAssignments(fx.schoolA.id, {
            routeId: target.routeId,
            serviceDate,
            direction,
        });
    }

    async function rawDay(
        studentId: string,
        target: Target | null,
        serviceDate = date,
        direction: Direction = "PICKUP",
    ) {
        return prisma.serviceRegistration.create({
            data: {
                schoolId: fx.schoolA.id,
                studentId,
                status: "APPROVED",
                submittedById: fx.parentA.id,
                submittedAt: new Date(),
                reviewedById: fx.adminA.id,
                reviewedAt: new Date(),
                RegistrationDayByRegistrationId: {
                    create: {
                        serviceDate: new Date(`${serviceDate}T00:00Z`),
                        direction,
                        approvedStopId: fx.stopA.id,
                        assignedRouteId: target?.routeId ?? null,
                        assignedPlannedStopId: target?.plannedStopId ?? null,
                        assignmentVersion: target ? 1 : 0,
                    },
                },
            },
        });
    }

    it("batches route-student conflicts instead of querying each passenger", async () => {
        const target = await route();
        const students = [fx.studentA, await newStudent(), await newStudent()];
        for (const student of students) {
            const day = await demand({ studentId: student.id });
            expect((await assign(day.id, target)).status).toBe(200);
        }
        const observed = new PrismaClient({
            adapter: new PrismaPg({
                connectionString: process.env.DATABASE_URL,
            }),
            log: [{ emit: "event", level: "query" }],
        });
        const reads: string[] = [];
        observed.$on("query", (event) => {
            if (event.query.includes('FROM "public"."registration_day"')) {
                reads.push(event.query);
            }
        });
        try {
            const rows = await observed.$transaction(
                (database) =>
                    listEffectiveRouteAssignments(
                        fx.schoolA.id,
                        {
                            routeId: target.routeId,
                            serviceDate: date,
                            direction: "PICKUP",
                        },
                        database,
                    ),
                { isolationLevel: "RepeatableRead" },
            );
            expect(rows).toHaveLength(students.length);
            expect(
                reads,
                "one route-membership read and one batch conflict read",
            ).toHaveLength(2);
        } finally {
            await observed.$disconnect();
        }
    });

    it.each(["same route", "another route"] as const)(
        "rejects duplicate student allocations (%s) during export",
        async (location) => {
            const target = await route();
            const other = location === "same route" ? target : await route();
            const first = await demand();
            const second = await demand({ studentId: (await newStudent()).id });
            expect((await assign(first.id, target)).status).toBe(200);
            expect((await assign(second.id, target)).status).toBe(200);
            // Deliberately inconsistent historical data bypasses the assignment write guard.
            await rawDay(second.studentId, other);
            await expect(effective(target)).rejects.toMatchObject({
                code: "STALE_ROUTE_ASSIGNMENT",
            });
        },
    );

    it("ignores other dates, directions and unassigned days when detecting export conflicts", async () => {
        const target = await route();
        const dropoff = await route({ direction: "DROPOFF" });
        const day = await demand();
        expect((await assign(day.id, target)).status).toBe(200);
        await rawDay(day.studentId, target, "2026-09-02");
        await rawDay(day.studentId, dropoff, date, "DROPOFF");
        await rawDay(day.studentId, null);
        expect(await effective(target)).toMatchObject([
            { registrationDayId: day.id },
        ]);
    });

    it.each(["ReadUncommitted", "ReadCommitted"] as const)(
        "rejects supplied %s transactions after the caller has already read data",
        async (isolationLevel) => {
            const target = await route();
            await expect(
                prisma.$transaction(
                    async (database) => {
                        await database.student.findUniqueOrThrow({
                            where: { id: fx.studentA.id },
                        });
                        return listEffectiveRouteAssignments(
                            fx.schoolA.id,
                            {
                                routeId: target.routeId,
                                serviceDate: date,
                                direction: "PICKUP",
                            },
                            database,
                        );
                    },
                    { isolationLevel },
                ),
            ).rejects.toThrow("RepeatableRead or Serializable");
        },
    );

    it.each(["RepeatableRead", "Serializable"] as const)(
        "keeps supplied %s reads on one snapshot across a concurrent assignment",
        async (isolationLevel) => {
            const day = await demand();
            const target = await route();
            const filter = {
                routeId: target.routeId,
                serviceDate: date,
                direction: "PICKUP" as const,
            };
            await prisma.$transaction(
                async (database) => {
                    expect(
                        await listEffectiveRouteAssignments(
                            fx.schoolA.id,
                            filter,
                            database,
                        ),
                    ).toEqual([]);
                    const assigned = await assign(day.id, target);
                    expect(assigned.status, assigned.text).toBe(200);
                    expect(
                        await listEffectiveRouteAssignments(
                            fx.schoolA.id,
                            filter,
                            database,
                        ),
                    ).toEqual([]);
                },
                { isolationLevel },
            );
            expect(await effective(target)).toMatchObject([
                { registrationDayId: day.id },
            ]);
        },
    );

    it("submits, approves, assigns and exports a real demand without rewriting its plan or approval", async () => {
        const day = await demand({ submit: true });
        const target = await route();
        const before = await prisma.registrationDay.findUniqueOrThrow({
            where: { id: day.id },
        });
        const planBefore = await prisma.planVersion.findUniqueOrThrow({
            where: { id: target.planVersionId },
        });
        const result = await assign(day.id, target);
        expect(result.status, result.text).toBe(200);
        expect(assignmentSchema.parse(result.body)).toMatchObject({
            registrationDayId: day.id,
            assignmentVersion: 1,
            eligible: true,
            assignment: {
                routeId: target.routeId,
                plannedStopId: target.plannedStopId,
                estimatedRideSeconds: 1800,
                updatedById: fx.adminA.id,
            },
        });
        const stored = await prisma.registrationDay.findUniqueOrThrow({
            where: { id: day.id },
        });
        expect(stored.approvalStopSnapshot).toEqual(
            before.approvalStopSnapshot,
        );
        expect(stored.approvedStopId).toBe(before.approvedStopId);
        expect(stored.assignmentUpdatedAt).toBeInstanceOf(Date);
        expect(
            await prisma.planVersion.findUniqueOrThrow({
                where: { id: target.planVersionId },
            }),
        ).toEqual(planBefore);
        expect(await effective(target)).toMatchObject([
            {
                registrationDayId: day.id,
                studentId: day.studentId,
                plannedStopId: target.plannedStopId,
                assignmentVersion: 1,
            },
        ]);
        const audit = await prisma.auditLog.findFirstOrThrow({
            where: {
                subjectReference: day.id,
                action: "student_route_assignment.assigned",
            },
        });
        const summary = JSON.stringify(audit.changeSummary);
        expect(summary).toContain(target.routeId);
        expect(summary).not.toContain(fx.studentA.fullName);
        expect(summary).not.toContain("requestedAddress");
    });

    it("filters and paginates approved demand before slicing, isolating dates and directions", async () => {
        const first = await demand();
        const second = await demand({ studentId: (await newStudent()).id });
        const nextDay = await demand({ serviceDate: "2026-09-02" });
        await demand({ direction: "DROPOFF" });
        await demand({ studentId: (await newStudent()).id, status: "PENDING" });
        const target = await route();
        expect((await assign(first.id, target)).status).toBe(200);
        const assigned = await queue({
            assignmentStatus: "ASSIGNED",
            limit: 1,
        });
        expect(assigned.body.metadata.totalCount).toBe(1);
        expect(
            assignmentSchema.parse(assigned.body.data[0]).registrationDayId,
        ).toBe(first.id);
        const unassigned = await queue({
            assignmentStatus: "UNASSIGNED",
            limit: 1,
        });
        expect(unassigned.body.metadata.totalCount).toBe(1);
        expect(unassigned.body.data[0].registrationDayId).toBe(second.id);
        expect(
            (await queue({ routeId: target.routeId })).body.metadata.totalCount,
        ).toBe(1);
        expect(
            (await queue({ search: "missing student" })).body.metadata
                .totalCount,
        ).toBe(0);
        const pages = await Promise.all([
            queue({ limit: 1, page: 1 }),
            queue({ limit: 1, page: 2 }),
        ]);
        expect(
            new Set(pages.map((page) => page.body.data[0].registrationDayId)),
        ).toEqual(new Set([first.id, second.id]));
        expect(
            (await queue({ serviceDate: "2026-09-02" })).body.data[0],
        ).toMatchObject({ registrationDayId: nextDay.id, assignment: null });
        expect(await effective(target, "2026-09-02")).toEqual([]);
    });

    it.each(["PICKUP", "DROPOFF"] as const)(
        "uses inclusive plan dates and supports independent %s allocations",
        async (direction) => {
            const target = await route({ direction });
            const start = await demand({ direction });
            const end = await demand({ direction, serviceDate: "2026-12-31" });
            expect((await assign(start.id, target)).status).toBe(200);
            expect((await assign(end.id, target)).status).toBe(200);
            expect(
                await effective(target, "2026-12-31", direction),
            ).toHaveLength(1);
            const open = await route({ direction, to: null });
            const future = await demand({
                direction,
                serviceDate: "2027-01-04",
            });
            expect((await assign(future.id, open)).status).toBe(200);
        },
    );

    it("shows full route options without reserving seats and excludes inapplicable plans", async () => {
        const first = await demand();
        const second = await demand({ studentId: (await newStudent()).id });
        const target = await route({ capacity: 1 });
        await route({ direction: "DROPOFF" });
        await route({ from: "2027-01-01", to: null });
        await route({ draft: true });
        expect((await assign(first.id, target)).status).toBe(200);
        const options = await request(app)
            .get(`${base}/routes`)
            .query({ registrationDayId: second.id, limit: 1 })
            .set("Cookie", admin);
        expect(options.status, options.text).toBe(200);
        expect(options.body.metadata.totalCount).toBe(2); // Includes the existing seeded approved route.
        const all = await request(app)
            .get(`${base}/routes`)
            .query({ registrationDayId: second.id })
            .set("Cookie", admin);
        const full = all.body.data
            .map((row: unknown) => assignmentRouteSchema.parse(row))
            .find((row: { routeId: string }) => row.routeId === target.routeId);
        expect(full).toMatchObject({
            effectiveCapacity: 1,
            assignedCount: 1,
            remainingSeats: 0,
            canAssign: false,
        });
        expect((await assign(second.id, target)).body.code).toBe(
            "ROUTE_CAPACITY_EXCEEDED",
        );
    });

    it("enforces both snapshot and current vehicle capacity without counting another service day", async () => {
        const first = await demand();
        const second = await demand({ studentId: (await newStudent()).id });
        const later = await demand({ serviceDate: "2026-09-02" });
        const target = await route({ capacity: 1 });
        await prisma.vehicle.update({
            where: { id: target.vehicleId },
            data: { studentCapacity: 5 },
        });
        expect((await assign(first.id, target)).status).toBe(200);
        expect((await assign(second.id, target)).body.code).toBe(
            "ROUTE_CAPACITY_EXCEEDED",
        );
        expect((await assign(later.id, target)).status).toBe(200);
        const current = await route({ capacity: 5 });
        await prisma.vehicle.update({
            where: { id: current.vehicleId },
            data: { studentCapacity: 1 },
        });
        expect(
            (
                await assign(first.id, current, 1, {
                    reason: "Move to the other route",
                })
            ).status,
        ).toBe(200);
        expect((await assign(second.id, current)).body.code).toBe(
            "ROUTE_CAPACITY_EXCEEDED",
        );
    });

    it("moves and releases reservations with version checks, no-op protection and atomic failed moves", async () => {
        const first = await demand();
        const second = await demand({ studentId: (await newStudent()).id });
        const old = await route({ capacity: 1 });
        const target = await route({ capacity: 1 });
        expect((await assign(first.id, old)).status).toBe(200);
        expect((await assign(second.id, target)).status).toBe(200);
        expect((await assign(first.id, old, 1)).body.assignmentVersion).toBe(1);
        expect(
            await prisma.auditLog.count({
                where: {
                    subjectReference: first.id,
                    action: { startsWith: "student_route_assignment." },
                },
            }),
        ).toBe(1);
        expect(
            (await assign(first.id, target, 0, { reason: "Move" })).body.code,
        ).toBe("ROUTE_ASSIGNMENT_VERSION_CONFLICT");
        expect(
            (await assign(first.id, target, 1, { reason: "Move" })).body.code,
        ).toBe("ROUTE_CAPACITY_EXCEEDED");
        expect(await effective(old)).toHaveLength(1);
        expect((await release(second.id)).status).toBe(200);
        expect((await assign(first.id, target, 1)).status).toBe(400);
        expect(
            (
                await assign(first.id, target, 1, {
                    reason: "Move to available route",
                })
            ).body.assignmentVersion,
        ).toBe(2);
        expect(await effective(old)).toEqual([]);
        expect((await release(first.id, 2)).body).toMatchObject({
            assignmentVersion: 3,
            assignment: null,
        });
        expect((await release(first.id, 3)).body.assignmentVersion).toBe(3);
        expect((await assign(first.id, old, 3)).body.assignmentVersion).toBe(4);
        expect(
            (
                await prisma.serviceRegistration.findUniqueOrThrow({
                    where: { id: first.registrationId },
                })
            ).status,
        ).toBe("APPROVED");
    });

    it.each(["PICKUP", "DROPOFF"] as const)(
        "requires and preserves an explicit %s ride-warning acceptance",
        async (direction) => {
            await prisma.schoolPolicyVersion.update({
                where: { id: fx.resourcesA.policy.id },
                data: { rideWarningMinutes: 10 },
            });
            const day = await demand({ direction });
            const target = await route({ direction });
            const options = await request(app)
                .get(`${base}/routes`)
                .query({ registrationDayId: day.id })
                .set("Cookie", admin);
            const selected = options.body.data.find(
                (row: { routeId: string }) => row.routeId === target.routeId,
            );
            expect(selected.matchingStops[0]).toMatchObject({
                estimatedRideSeconds: 1800,
                rideWarning: { thresholdSeconds: 600 },
            });
            expect((await assign(day.id, target)).status).toBe(400);
            const accepted = await assign(day.id, target, 0, {
                warningAcceptanceReason: "  Reviewed and accepted  ",
            });
            expect(accepted.status, accepted.text).toBe(200);
            expect(accepted.body.assignment.warningAcceptanceReason).toBe(
                "Reviewed and accepted",
            );
            expect(
                (await assign(day.id, target, 1)).body.assignmentVersion,
            ).toBe(1);
            expect(
                (await effective(target, date, direction))[0]
                    .warningAcceptanceReason,
            ).toBe("Reviewed and accepted");
        },
    );

    it.each(["PENDING", "REJECTED"] as const)(
        "rejects %s demand without changing its allocation",
        async (status) => {
            const day = await demand({ status });
            expect((await assign(day.id, await route())).body.code).toBe(
                "REGISTRATION_NOT_APPROVED",
            );
            expect(
                (
                    await prisma.registrationDay.findUniqueOrThrow({
                        where: { id: day.id },
                    })
                ).assignmentVersion,
            ).toBe(0);
        },
    );

    it.each([
        "missing approval",
        "inactive student",
        "deleted student",
        "inactive stop",
        "wrong stop direction",
        "unavailable vehicle",
    ])("rejects stale source/resources: %s", async (scenario) => {
        const day = await demand();
        const target = await route();
        if (scenario === "missing approval") {
            await prisma.registrationDay.update({
                where: { id: day.id },
                data: { approvedStopId: null },
            });
        }
        if (scenario === "inactive student") {
            await prisma.student.update({
                where: { id: day.studentId },
                data: { status: "INACTIVE" },
            });
        }
        if (scenario === "deleted student") {
            await prisma.student.update({
                where: { id: day.studentId },
                data: { deletedAt: new Date() },
            });
        }
        if (scenario === "inactive stop") {
            await prisma.stop.update({
                where: { id: fx.stopA.id },
                data: { status: "INACTIVE" },
            });
        }
        if (scenario === "wrong stop direction") {
            await prisma.stop.update({
                where: { id: fx.stopA.id },
                data: { allowsPickup: false },
            });
        }
        if (scenario === "unavailable vehicle") {
            await prisma.vehicle.update({
                where: { id: target.vehicleId },
                data: { status: "MAINTENANCE" },
            });
        }
        const result = await assign(day.id, target);
        expect(result.status).toBe(
            [
                "missing approval",
                "inactive student",
                "deleted student",
            ].includes(scenario)
                ? 409
                : 400,
        );
        expect(
            (
                await prisma.registrationDay.findUniqueOrThrow({
                    where: { id: day.id },
                })
            ).assignedRouteId,
        ).toBeNull();
    });

    it("rejects draft plans, wrong dates/directions, unrelated planned stops and a different approved service point", async () => {
        const day = await demand();
        const normal = await route();
        expect(
            (await assign(day.id, await route({ draft: true }))).body.code,
        ).toBe("PLAN_NOT_APPROVED");
        expect(
            (await assign(day.id, await route({ direction: "DROPOFF" })))
                .status,
        ).toBe(400);
        expect(
            (
                await assign(
                    day.id,
                    await route({ from: "2027-01-01", to: null }),
                )
            ).status,
        ).toBe(400);
        const other = await route();
        expect(
            (
                await assign(day.id, {
                    ...normal,
                    plannedStopId: other.plannedStopId,
                })
            ).status,
        ).toBe(400);
        const otherStop = await prisma.stop.create({
            data: {
                schoolId: fx.schoolA.id,
                code: "OTHER",
                name: "Other stop",
                address: "Other address",
                latitude: 10.7,
                longitude: 106.7,
                kind: "SERVICE_POINT",
                status: "ACTIVE",
                allowsPickup: true,
                allowsDropoff: true,
            },
        });
        expect(
            (await assign(day.id, await route({ stopId: otherStop.id })))
                .status,
        ).toBe(400);
    });

    it("retains inactive/deleted reservations in occupancy and allows explicit release", async () => {
        const day = await demand();
        const other = await demand({ studentId: (await newStudent()).id });
        const target = await route({ capacity: 1 });
        expect((await assign(day.id, target)).status).toBe(200);
        await prisma.student.update({
            where: { id: day.studentId },
            data: { status: "INACTIVE", deletedAt: new Date() },
        });
        const queued = await queue({ assignmentStatus: "ASSIGNED" });
        expect(queued.body.data[0]).toMatchObject({
            registrationDayId: day.id,
            eligible: false,
            eligibilityReason: "STUDENT_NOT_ACTIVE",
        });
        expect((await assign(other.id, target)).body.code).toBe(
            "ROUTE_CAPACITY_EXCEEDED",
        );
        await expect(effective(target)).rejects.toMatchObject({
            code: "STALE_ROUTE_ASSIGNMENT",
        });
        expect((await release(day.id)).status).toBe(200);
        expect((await assign(other.id, target)).status).toBe(200);
    });

    it("enforces role and tenant isolation on reads and every mutation", async () => {
        const day = await demand();
        const target = await route();
        const methods = [
            {
                method: "get" as const,
                path: `${base}?serviceDate=${date}&direction=PICKUP`,
                body: {},
            },
            {
                method: "get" as const,
                path: `${base}/routes?registrationDayId=${day.id}`,
                body: {},
            },
            {
                method: "put" as const,
                path: `${base}/${day.id}`,
                body: {
                    routeId: target.routeId,
                    plannedStopId: target.plannedStopId,
                    expectedAssignmentVersion: 0,
                },
            },
            {
                method: "post" as const,
                path: `${base}/${day.id}/unassign`,
                body: { expectedAssignmentVersion: 0, reason: "Release" },
            },
        ];
        const denied = [
            parent,
            await loginAs(app, fx.driverA.email),
            await loginAs(app, fx.superAdmin.email),
        ];
        for (const operation of methods) {
            const anonymous = request(app)[operation.method](operation.path);
            expect((await anonymous.send(operation.body)).status).toBe(401);
            for (const cookie of denied) {
                const guarded = request(app)[operation.method](operation.path);
                expect(
                    (await guarded.set("Cookie", cookie).send(operation.body))
                        .status,
                ).toBe(403);
            }
        }
        const foreignAdmin = await loginAs(app, fx.adminB.email);
        for (const operation of methods.slice(1)) {
            const guarded = request(app)[operation.method](operation.path);
            expect(
                (await guarded.set("Cookie", foreignAdmin).send(operation.body))
                    .status,
            ).toBe(404);
        }
        const foreignQueue = await request(app)
            .get(base)
            .query({ serviceDate: date, direction: "PICKUP" })
            .set("Cookie", foreignAdmin);
        expect(foreignQueue.body.data).toEqual([]);
        const foreignPoint = await prisma.plannedStop.findFirstOrThrow({
            where: { schoolId: fx.schoolB.id },
        });
        expect(
            (
                await assign(day.id, {
                    ...target,
                    routeId: fx.routeB.id,
                    plannedStopId: foreignPoint.id,
                })
            ).status,
        ).toBe(400);
        expect((await assign(randomUUID(), target)).status).toBe(404);
    });

    it("surfaces stale stop/capacity assignments and leaves opened trip snapshots untouched", async () => {
        const day = await demand();
        const target = await route();
        expect((await assign(day.id, target)).status).toBe(200);
        const tripStop = await prisma.tripStop.findFirstOrThrow({
            where: { tripId: fx.tripA.id },
        });
        const passenger = await prisma.tripPassenger.create({
            data: {
                schoolId: fx.schoolA.id,
                tripId: fx.tripA.id,
                studentId: day.studentId,
                registrationDayId: day.id,
                tripStopId: tripStop.id,
                versionNo: 1,
                disposition: "EXPECTED",
                effectiveFrom: new Date(),
                changedById: fx.adminA.id,
            },
        });
        await prisma.trip.update({
            where: { id: fx.tripA.id },
            data: {
                status: "OPEN",
                startedById: fx.adminA.id,
                startedAt: new Date(),
            },
        });
        const history = {
            trip: await prisma.trip.findUniqueOrThrow({
                where: { id: fx.tripA.id },
            }),
            stops: await prisma.tripStop.findMany({
                where: { tripId: fx.tripA.id },
            }),
            passenger,
        };
        await prisma.stop.update({
            where: { id: fx.stopA.id },
            data: { status: "INACTIVE" },
        });
        await expect(effective(target)).rejects.toMatchObject({
            code: "STALE_ROUTE_ASSIGNMENT",
        });
        expect((await release(day.id)).status).toBe(200);
        expect(
            await prisma.tripPassenger.findUniqueOrThrow({
                where: { id: passenger.id },
            }),
        ).toEqual(history.passenger);
        expect(
            await prisma.trip.findUniqueOrThrow({ where: { id: fx.tripA.id } }),
        ).toEqual(history.trip);
        expect(
            await prisma.tripStop.findMany({ where: { tripId: fx.tripA.id } }),
        ).toEqual(history.stops);
    });

    async function overlapping(
        table: "student" | "planned_route" | "service_registration",
        id: string,
        actions: (() => PromiseLike<request.Response>)[],
    ) {
        const gate = new Client({ connectionString: process.env.DATABASE_URL });
        await gate.connect();
        await gate.query("BEGIN");
        await gate.query(`SELECT id FROM ${table} WHERE id=$1 FOR UPDATE`, [
            id,
        ]);
        const completed: { status: number; code?: string }[] = [];
        const pending = actions.map((action) =>
            Promise.resolve(action()).then((response) => {
                completed.push({
                    status: response.status,
                    code: response.body.code,
                });
                return response;
            }),
        );
        try {
            let waiting = 0;
            for (let attempt = 0; attempt < 200; attempt++) {
                // PostgreSQL caches activity snapshots within a transaction; observe new waiters on every poll.
                await gate.query("SELECT pg_stat_clear_snapshot()");
                const result = await gate.query(
                    "SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND wait_event_type='Lock'",
                );
                waiting = result.rows[0].count;
                if (waiting >= 2) {
                    break;
                }
                await new Promise((resolve) => setTimeout(resolve, 10));
            }
            if (waiting < 2) {
                const activity = await gate.query(
                    "SELECT state, wait_event_type, wait_event, left(query, 240) AS query FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()",
                );
                throw new Error(
                    `Requests did not overlap: ${JSON.stringify({ completed, activity: activity.rows })}`,
                );
            }
            await gate.query("COMMIT");
            return await Promise.all(pending);
        } finally {
            await gate.query("ROLLBACK");
            await gate.end();
            await Promise.allSettled(pending);
        }
    }

    it("serializes two students competing for the last seat", async () => {
        const first = await demand();
        const second = await demand({ studentId: (await newStudent()).id });
        const target = await route({ capacity: 1 });
        const results = await overlapping("planned_route", target.routeId, [
            () => assign(first.id, target),
            () => assign(second.id, target),
        ]);
        expect(results.map((result) => result.status).sort()).toEqual([
            200, 409,
        ]);
        expect(results.find((result) => result.status === 409)!.body.code).toBe(
            "ROUTE_CAPACITY_EXCEEDED",
        );
        expect(await effective(target)).toHaveLength(1);
    });

    it("rejects a concurrent edit of the same assignment version", async () => {
        const day = await demand();
        const first = await route(),
            second = await route();
        const results = await overlapping(
            "service_registration",
            day.registrationId,
            [() => assign(day.id, first), () => assign(day.id, second)],
        );
        expect(results.map((result) => result.status).sort()).toEqual([
            200, 409,
        ]);
        expect(results.find((result) => result.status === 409)!.body.code).toBe(
            "ROUTE_ASSIGNMENT_VERSION_CONFLICT",
        );
    });

    it("prevents duplicate student allocations even with inconsistent approved source registrations", async () => {
        const day = await demand();
        const duplicate = await prisma.serviceRegistration.create({
            data: {
                schoolId: fx.schoolA.id,
                studentId: day.studentId,
                status: "APPROVED",
                submittedById: fx.parentA.id,
                submittedAt: new Date(),
                reviewedById: fx.adminA.id,
                reviewedAt: new Date(),
            },
        });
        const otherDay = await prisma.registrationDay.create({
            data: {
                schoolId: fx.schoolA.id,
                registrationId: duplicate.id,
                serviceDate: new Date(`${date}T00:00Z`),
                direction: "PICKUP",
                approvedStopId: fx.stopA.id,
            },
        });
        const first = await route(),
            second = await route();
        const results = await overlapping("student", day.studentId, [
            () => assign(day.id, first),
            () => assign(otherDay.id, second),
        ]);
        expect(results.map((result) => result.status).sort()).toEqual([
            200, 409,
        ]);
        expect(results.find((result) => result.status === 409)!.body.code).toBe(
            "STUDENT_ROUTE_ASSIGNMENT_CONFLICT",
        );
    });

    it("moves students in opposite directions without taking route locks in opposite order", async () => {
        const first = await demand();
        const second = await demand({ studentId: (await newStudent()).id });
        const left = await route({ capacity: 2 }),
            right = await route({ capacity: 2 });
        expect((await assign(first.id, left)).status).toBe(200);
        expect((await assign(second.id, right)).status).toBe(200);
        const gateId = [left.routeId, right.routeId].sort()[0];
        const results = await overlapping("planned_route", gateId, [
            () => assign(first.id, right, 1, { reason: "Move right" }),
            () => assign(second.id, left, 1, { reason: "Move left" }),
        ]);
        expect(results.map((result) => result.status)).toEqual([200, 200]);
        expect((await effective(left))[0].studentId).toBe(second.studentId);
        expect((await effective(right))[0].studentId).toBe(first.studentId);
    });
});
