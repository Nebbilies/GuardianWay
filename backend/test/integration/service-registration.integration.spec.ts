import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";
import prisma from "../../src/config/prisma";
import redisClient from "../../src/config/redis";
import { listApprovedDemands } from "../../src/modules/planning/service-registrations";
import { resetAndSeed, type Fixture } from "./fixtures";
import { loadApp, loginAs } from "./helpers/login";

describe("BL-061: Parent linked children & service registration submission", () => {
    let app: Express;
    let fx: Fixture;
    let parentCookie: string[];
    let adminACookie: string[];
    let adminBCookie: string[];
    let driverCookie: string[];

    beforeAll(async () => {
        app = await loadApp();
    });

    beforeEach(async () => {
        fx = await resetAndSeed();
        await redisClient.flushDb();
        parentCookie = await loginAs(app, fx.parentA.email);
        adminACookie = await loginAs(app, fx.adminA.email);
        adminBCookie = await loginAs(app, fx.adminB.email);
        driverCookie = await loginAs(app, fx.driverA.email);
    });

    async function linkParent(
        studentId: string,
        opts: {
            canTrack?: boolean;
            canRequest?: boolean;
            effectiveTo?: Date | null;
        } = {},
    ) {
        return prisma.guardianLink.create({
            data: {
                schoolId: fx.schoolA.id,
                studentId,
                guardianAccountId: fx.parentA.id,
                relationshipLabel: "Mother",
                canTrack: opts.canTrack ?? true,
                canRequest: opts.canRequest ?? true,
                confirmedById: fx.adminA.id,
                effectiveFrom: new Date(Date.now() - 60_000),
                effectiveTo: opts.effectiveTo ?? null,
            },
        });
    }

    it("lists only active linked students and active service points in the parent's school", async () => {
        const activeStudent2 = await prisma.student.create({
            data: {
                schoolId: fx.schoolA.id,
                studentCode: "HS002",
                fullName: "Hoc sinh 2",
                classLabel: "4B",
                status: "ACTIVE",
            },
        });
        const deletedStudent = await prisma.student.create({
            data: {
                schoolId: fx.schoolA.id,
                studentCode: "HS003",
                fullName: "Hoc sinh da xoa",
                classLabel: "3A",
                status: "INACTIVE",
                deletedAt: new Date(),
            },
        });
        const revokedStudent = await prisma.student.create({
            data: {
                schoolId: fx.schoolA.id,
                studentCode: "HS004",
                fullName: "Hoc sinh thu hoi",
                classLabel: "2A",
                status: "ACTIVE",
            },
        });

        await linkParent(fx.studentA.id, { canTrack: true, canRequest: true });
        await linkParent(activeStudent2.id, {
            canTrack: true,
            canRequest: false,
        });
        await linkParent(deletedStudent.id, {
            canTrack: true,
            canRequest: true,
        });
        await linkParent(revokedStudent.id, {
            canTrack: true,
            canRequest: true,
            effectiveTo: new Date(Date.now() - 1000),
        });

        await prisma.stop.createMany({
            data: [
                {
                    schoolId: fx.schoolA.id,
                    code: "SCHOOL01",
                    name: "Truong A",
                    address: "1 Truong A",
                    latitude: 10.78,
                    longitude: 106.7,
                    kind: "SCHOOL",
                    allowsPickup: true,
                    allowsDropoff: true,
                    status: "ACTIVE",
                },
                {
                    schoolId: fx.schoolA.id,
                    code: "INACTIVE01",
                    name: "Diem ngung",
                    address: "2 Duong",
                    latitude: 10.79,
                    longitude: 106.71,
                    kind: "SERVICE_POINT",
                    allowsPickup: true,
                    allowsDropoff: true,
                    status: "INACTIVE",
                },
                {
                    schoolId: fx.schoolA.id,
                    code: "DROP01",
                    name: "Diem tra",
                    address: "3 Duong",
                    latitude: 10.76,
                    longitude: 106.68,
                    kind: "SERVICE_POINT",
                    allowsPickup: false,
                    allowsDropoff: true,
                    status: "ACTIVE",
                },
            ],
        });

        const studentsRes = await request(app)
            .get("/api/service-registrations/students")
            .set("Cookie", parentCookie)
            .expect(200);

        expect(studentsRes.body.data).toEqual([
            {
                id: fx.studentA.id,
                code: fx.studentA.studentCode,
                name: fx.studentA.fullName,
                classLabel: fx.studentA.classLabel,
                status: "ACTIVE",
                canTrack: true,
                canRequest: true,
            },
            {
                id: activeStudent2.id,
                code: activeStudent2.studentCode,
                name: activeStudent2.fullName,
                classLabel: activeStudent2.classLabel,
                status: "ACTIVE",
                canTrack: true,
                canRequest: false,
            },
        ]);

        const pointsRes = await request(app)
            .get("/api/service-registrations/service-points")
            .set("Cookie", parentCookie)
            .expect(200);

        expect(
            pointsRes.body.data.map((p: { code: string }) => p.code),
        ).toEqual(["DROP01", "STOP001"]);
    });

    it("allows a parent with canRequest to submit, list, and read a registration and records audit", async () => {
        await linkParent(fx.studentA.id, { canTrack: true, canRequest: true });

        const createRes = await request(app)
            .post("/api/service-registrations")
            .set("Cookie", parentCookie)
            .send({
                studentId: fx.studentA.id,
                days: [
                    {
                        serviceDate: "2026-12-10",
                        direction: "PICKUP",
                        requestedStopId: fx.stopA.id,
                    },
                    {
                        serviceDate: "2026-12-10",
                        direction: "DROPOFF",
                        requestedStopId: fx.stopA.id,
                        requestedAddress: "12 Duong Ben An",
                    },
                ],
            })
            .expect(201);

        expect(createRes.body.status).toBe("PENDING");
        expect(createRes.body.student).toEqual({
            id: fx.studentA.id,
            code: fx.studentA.studentCode,
            name: fx.studentA.fullName,
        });
        expect(createRes.body.submittedBy).toBe(fx.parentA.displayName);
        expect(createRes.body.review).toBeNull();
        expect(createRes.body.days).toHaveLength(2);
        expect(createRes.body.days[0].approvedStop).toBeNull();

        const regId = createRes.body.id as string;

        const listRes = await request(app)
            .get("/api/service-registrations?page=1&limit=10")
            .set("Cookie", parentCookie)
            .expect(200);
        expect(listRes.body.metadata.totalCount).toBe(1);
        expect(listRes.body.data[0].id).toBe(regId);

        const detailRes = await request(app)
            .get(`/api/service-registrations/${regId}`)
            .set("Cookie", parentCookie)
            .expect(200);
        expect(detailRes.body.id).toBe(regId);

        const adminARes = await request(app)
            .get("/api/service-registrations")
            .set("Cookie", adminACookie)
            .expect(200);
        expect(adminARes.body.metadata.totalCount).toBe(1);

        const adminBRes = await request(app)
            .get("/api/service-registrations")
            .set("Cookie", adminBCookie)
            .expect(200);
        expect(adminBRes.body.metadata.totalCount).toBe(0);

        await request(app)
            .get(`/api/service-registrations/${regId}`)
            .set("Cookie", adminBCookie)
            .expect(404);

        const audit = await prisma.auditLog.findFirst({
            where: {
                schoolId: fx.schoolA.id,
                action: "service_registration.submitted",
                subjectReference: regId,
            },
        });
        expect(audit).not.toBeNull();
        expect(
            (audit!.changeSummary as { after: Record<string, unknown> }).after,
        ).toEqual({
            id: regId,
            studentId: fx.studentA.id,
            status: "PENDING",
            dayCount: 2,
        });
    });

    it("enforces canRequest permission, cross-student isolation, and immediate revocation", async () => {
        const link = await linkParent(fx.studentA.id, {
            canTrack: true,
            canRequest: false,
        });

        await request(app)
            .post("/api/service-registrations")
            .set("Cookie", parentCookie)
            .send({
                studentId: fx.studentA.id,
                days: [
                    {
                        serviceDate: "2026-12-11",
                        direction: "PICKUP",
                        requestedStopId: fx.stopA.id,
                    },
                ],
            })
            .expect(403);

        await request(app)
            .post("/api/service-registrations")
            .set("Cookie", parentCookie)
            .send({
                studentId: fx.studentB.id,
                days: [
                    {
                        serviceDate: "2026-12-11",
                        direction: "PICKUP",
                        requestedStopId: fx.stopA.id,
                    },
                ],
            })
            .expect(403);

        await request(app)
            .get(`/api/service-registrations?studentId=${fx.studentB.id}`)
            .set("Cookie", parentCookie)
            .expect(403);

        await prisma.guardianLink.update({
            where: { id: link.id },
            data: { canRequest: true },
        });

        const created = await request(app)
            .post("/api/service-registrations")
            .set("Cookie", parentCookie)
            .send({
                studentId: fx.studentA.id,
                days: [
                    {
                        serviceDate: "2026-12-12",
                        direction: "PICKUP",
                        requestedStopId: fx.stopA.id,
                    },
                ],
            })
            .expect(201);

        await prisma.guardianLink.update({
            where: { id: link.id },
            data: { effectiveTo: new Date(Date.now() - 1000) },
        });

        const afterRevokeList = await request(app)
            .get("/api/service-registrations")
            .set("Cookie", parentCookie)
            .expect(200);
        expect(afterRevokeList.body.data).toEqual([]);

        await request(app)
            .get(`/api/service-registrations/${created.body.id}`)
            .set("Cookie", parentCookie)
            .expect(403);

        await request(app)
            .get("/api/service-registrations")
            .set("Cookie", driverCookie)
            .expect(403);
    });

    it("rejects duplicate day/direction pairs and invalid, inactive, cross-school, or wrong-direction stops", async () => {
        await linkParent(fx.studentA.id, { canTrack: true, canRequest: true });

        const dropoffOnlyStop = await prisma.stop.create({
            data: {
                schoolId: fx.schoolA.id,
                code: "CV01",
                name: "Cong vien",
                address: "Cong vien",
                latitude: 10.76,
                longitude: 106.68,
                kind: "SERVICE_POINT",
                allowsPickup: false,
                allowsDropoff: true,
                status: "ACTIVE",
            },
        });
        const schoolStop = await prisma.stop.create({
            data: {
                schoolId: fx.schoolA.id,
                code: "SCH01",
                name: "Truong A",
                address: "Truong A",
                latitude: 10.77,
                longitude: 106.69,
                kind: "SCHOOL",
                allowsPickup: true,
                allowsDropoff: true,
                status: "ACTIVE",
            },
        });

        // Duplicate (serviceDate, direction)
        await request(app)
            .post("/api/service-registrations")
            .set("Cookie", parentCookie)
            .send({
                studentId: fx.studentA.id,
                days: [
                    {
                        serviceDate: "2026-12-15",
                        direction: "PICKUP",
                        requestedStopId: fx.stopA.id,
                    },
                    {
                        serviceDate: "2026-12-15",
                        direction: "PICKUP",
                        requestedStopId: fx.stopA.id,
                    },
                ],
            })
            .expect(400);

        // Wrong direction (dropoff-only stop requested for PICKUP)
        await request(app)
            .post("/api/service-registrations")
            .set("Cookie", parentCookie)
            .send({
                studentId: fx.studentA.id,
                days: [
                    {
                        serviceDate: "2026-12-15",
                        direction: "PICKUP",
                        requestedStopId: dropoffOnlyStop.id,
                    },
                ],
            })
            .expect(400);

        // SCHOOL stop cannot be requested as a service point
        await request(app)
            .post("/api/service-registrations")
            .set("Cookie", parentCookie)
            .send({
                studentId: fx.studentA.id,
                days: [
                    {
                        serviceDate: "2026-12-15",
                        direction: "PICKUP",
                        requestedStopId: schoolStop.id,
                    },
                ],
            })
            .expect(400);

        // Cross-school stop
        await request(app)
            .post("/api/service-registrations")
            .set("Cookie", parentCookie)
            .send({
                studentId: fx.studentA.id,
                days: [
                    {
                        serviceDate: "2026-12-15",
                        direction: "PICKUP",
                        requestedStopId: fx.stopB.id,
                    },
                ],
            })
            .expect(400);

        // Missing both requestedStopId and requestedAddress
        await request(app)
            .post("/api/service-registrations")
            .set("Cookie", parentCookie)
            .send({
                studentId: fx.studentA.id,
                days: [
                    {
                        serviceDate: "2026-12-15",
                        direction: "PICKUP",
                    },
                ],
            })
            .expect(400);
    });

    it("BL-062: approves a pending registration with stop override, records minimal audit, and exposes approved demands", async () => {
        await linkParent(fx.studentA.id, { canTrack: true, canRequest: true });

        const dropoffStop = await prisma.stop.create({
            data: {
                schoolId: fx.schoolA.id,
                code: "CV02",
                name: "Cong vien",
                address: "Cong vien",
                latitude: 10.76,
                longitude: 106.68,
                kind: "SERVICE_POINT",
                allowsPickup: false,
                allowsDropoff: true,
                status: "ACTIVE",
            },
        });
        const deactivatedStop = await prisma.stop.create({
            data: {
                schoolId: fx.schoolA.id,
                code: "OLD01",
                name: "Diem cu",
                address: "Duong cu",
                latitude: 10.75,
                longitude: 106.67,
                kind: "SERVICE_POINT",
                allowsPickup: true,
                allowsDropoff: true,
                status: "ACTIVE",
            },
        });

        const submitted = await request(app)
            .post("/api/service-registrations")
            .set("Cookie", parentCookie)
            .send({
                studentId: fx.studentA.id,
                days: [
                    {
                        serviceDate: "2026-12-20",
                        direction: "PICKUP",
                        requestedStopId: deactivatedStop.id,
                    },
                    {
                        serviceDate: "2026-12-20",
                        direction: "DROPOFF",
                        requestedStopId: dropoffStop.id,
                    },
                ],
            })
            .expect(201);

        // Deactivate requested stop before review so coordinator must override to an active stop
        await prisma.stop.update({
            where: { id: deactivatedStop.id },
            data: { status: "INACTIVE" },
        });

        const pickupDay = submitted.body.days.find(
            (d: { direction: string }) => d.direction === "PICKUP",
        );
        const dropoffDay = submitted.body.days.find(
            (d: { direction: string }) => d.direction === "DROPOFF",
        );

        // Attempting to approve with the now-inactive stop fails
        await request(app)
            .post(`/api/service-registrations/${submitted.body.id}/approve`)
            .set("Cookie", adminACookie)
            .send({
                assignments: [
                    {
                        registrationDayId: pickupDay.id,
                        approvedStopId: deactivatedStop.id,
                    },
                    {
                        registrationDayId: dropoffDay.id,
                        approvedStopId: dropoffStop.id,
                    },
                ],
            })
            .expect(400);

        // Cross-school admin cannot approve
        await request(app)
            .post(`/api/service-registrations/${submitted.body.id}/approve`)
            .set("Cookie", adminBCookie)
            .send({
                assignments: [
                    {
                        registrationDayId: pickupDay.id,
                        approvedStopId: fx.stopA.id,
                    },
                    {
                        registrationDayId: dropoffDay.id,
                        approvedStopId: dropoffStop.id,
                    },
                ],
            })
            .expect(404);

        // Inactive student cannot be approved -> 409 STUDENT_NOT_ACTIVE
        await prisma.student.update({
            where: { id: fx.studentA.id },
            data: { status: "INACTIVE" },
        });
        const inactiveRes = await request(app)
            .post(`/api/service-registrations/${submitted.body.id}/approve`)
            .set("Cookie", adminACookie)
            .send({
                assignments: [
                    {
                        registrationDayId: pickupDay.id,
                        approvedStopId: fx.stopA.id,
                    },
                    {
                        registrationDayId: dropoffDay.id,
                        approvedStopId: dropoffStop.id,
                    },
                ],
            })
            .expect(409);
        expect(inactiveRes.body.code).toBe("STUDENT_NOT_ACTIVE");
        await prisma.student.update({
            where: { id: fx.studentA.id },
            data: { status: "ACTIVE" },
        });

        // School A admin overrides pickup stop to active stopA and approves
        const approved = await request(app)
            .post(`/api/service-registrations/${submitted.body.id}/approve`)
            .set("Cookie", adminACookie)
            .send({
                assignments: [
                    {
                        registrationDayId: pickupDay.id,
                        approvedStopId: fx.stopA.id,
                    },
                    {
                        registrationDayId: dropoffDay.id,
                        approvedStopId: dropoffStop.id,
                    },
                ],
            })
            .expect(200);

        expect(approved.body.status).toBe("APPROVED");
        expect(approved.body.review.reviewer).toBe(fx.adminA.displayName);
        expect(approved.body.reviewNote).toBeNull();
        expect(
            approved.body.days.find(
                (d: { direction: string }) => d.direction === "PICKUP",
            ).approvedStop,
        ).toEqual({
            id: fx.stopA.id,
            code: fx.stopA.code,
            name: fx.stopA.name,
        });

        const persistedDay = await prisma.registrationDay.findUniqueOrThrow({
            where: { id: pickupDay.id },
        });
        expect(persistedDay.approvedStopId).toBe(fx.stopA.id);
        expect(persistedDay.approvalStopSnapshot).toMatchObject({
            schemaVersion: 1,
            code: fx.stopA.code,
            kind: "SERVICE_POINT",
        });

        const audit = await prisma.auditLog.findFirst({
            where: {
                schoolId: fx.schoolA.id,
                action: "service_registration.approved",
                subjectReference: submitted.body.id,
            },
        });
        expect(audit).not.toBeNull();
        expect(
            (
                audit!.changeSummary as {
                    before: Record<string, unknown>;
                    after: Record<string, unknown>;
                }
            ).after,
        ).toEqual({
            id: submitted.body.id,
            studentId: fx.studentA.id,
            status: "APPROVED",
            dayCount: 2,
        });

        // Downstream planning helper returns approved demands for the matching date & direction
        const pickupDemands = await listApprovedDemands(fx.schoolA.id, {
            serviceDate: "2026-12-20",
            direction: "PICKUP",
        });
        expect(pickupDemands).toHaveLength(1);
        expect(pickupDemands[0]).toMatchObject({
            registrationDayId: pickupDay.id,
            registrationId: submitted.body.id,
            studentId: fx.studentA.id,
            approvedStopId: fx.stopA.id,
        });

        const otherSchoolDemands = await listApprovedDemands(fx.schoolB.id, {
            serviceDate: "2026-12-20",
            direction: "PICKUP",
        });
        expect(otherSchoolDemands).toEqual([]);

        // Re-approving an already approved registration returns 409
        const doubleApprove = await request(app)
            .post(`/api/service-registrations/${submitted.body.id}/approve`)
            .set("Cookie", adminACookie)
            .send({
                assignments: [
                    {
                        registrationDayId: pickupDay.id,
                        approvedStopId: fx.stopA.id,
                    },
                    {
                        registrationDayId: dropoffDay.id,
                        approvedStopId: dropoffStop.id,
                    },
                ],
            })
            .expect(409);
        expect(doubleApprove.body.code).toBe("REGISTRATION_ALREADY_REVIEWED");
    });

    it("BL-062: blocks overlapping approved days, invalid assignments, and supports rejection with mandatory reason", async () => {
        await linkParent(fx.studentA.id, { canTrack: true, canRequest: true });

        const dropoffOnlyStop = await prisma.stop.create({
            data: {
                schoolId: fx.schoolA.id,
                code: "CV03",
                name: "Cong vien 3",
                address: "Cong vien 3",
                latitude: 10.76,
                longitude: 106.68,
                kind: "SERVICE_POINT",
                allowsPickup: false,
                allowsDropoff: true,
                status: "ACTIVE",
            },
        });

        // First registration for Dec 21 PICKUP -> approved
        const first = await request(app)
            .post("/api/service-registrations")
            .set("Cookie", parentCookie)
            .send({
                studentId: fx.studentA.id,
                days: [
                    {
                        serviceDate: "2026-12-21",
                        direction: "PICKUP",
                        requestedStopId: fx.stopA.id,
                    },
                ],
            })
            .expect(201);

        // Wrong direction on approve -> 400
        await request(app)
            .post(`/api/service-registrations/${first.body.id}/approve`)
            .set("Cookie", adminACookie)
            .send({
                assignments: [
                    {
                        registrationDayId: first.body.days[0].id,
                        approvedStopId: dropoffOnlyStop.id,
                    },
                ],
            })
            .expect(400);

        await request(app)
            .post(`/api/service-registrations/${first.body.id}/approve`)
            .set("Cookie", adminACookie)
            .send({
                assignments: [
                    {
                        registrationDayId: first.body.days[0].id,
                        approvedStopId: fx.stopA.id,
                    },
                ],
            })
            .expect(200);

        // Second registration overlaps Dec 21 PICKUP -> 409 REGISTRATION_DAY_CONFLICT
        const overlapping = await request(app)
            .post("/api/service-registrations")
            .set("Cookie", parentCookie)
            .send({
                studentId: fx.studentA.id,
                days: [
                    {
                        serviceDate: "2026-12-21",
                        direction: "PICKUP",
                        requestedStopId: fx.stopA.id,
                    },
                    {
                        serviceDate: "2026-12-22",
                        direction: "PICKUP",
                        requestedStopId: fx.stopA.id,
                    },
                ],
            })
            .expect(201);

        // Missing a day assignment -> 400
        await request(app)
            .post(`/api/service-registrations/${overlapping.body.id}/approve`)
            .set("Cookie", adminACookie)
            .send({
                assignments: [
                    {
                        registrationDayId: overlapping.body.days[0].id,
                        approvedStopId: fx.stopA.id,
                    },
                ],
            })
            .expect(400);

        // Full assignment conflicts with already-approved Dec 21 PICKUP -> 409
        const conflict = await request(app)
            .post(`/api/service-registrations/${overlapping.body.id}/approve`)
            .set("Cookie", adminACookie)
            .send({
                assignments: overlapping.body.days.map((d: { id: string }) => ({
                    registrationDayId: d.id,
                    approvedStopId: fx.stopA.id,
                })),
            })
            .expect(409);
        expect(conflict.body.code).toBe("REGISTRATION_DAY_CONFLICT");

        // Reject without reason -> 400
        await request(app)
            .post(`/api/service-registrations/${overlapping.body.id}/reject`)
            .set("Cookie", adminACookie)
            .send({ reviewNote: "   " })
            .expect(400);

        // Reject with reason -> 200
        const rejected = await request(app)
            .post(`/api/service-registrations/${overlapping.body.id}/reject`)
            .set("Cookie", adminACookie)
            .send({ reviewNote: "Trung ngay da duyet" })
            .expect(200);

        expect(rejected.body.status).toBe("REJECTED");
        expect(rejected.body.reviewNote).toBe("Trung ngay da duyet");
        expect(rejected.body.review.reviewer).toBe(fx.adminA.displayName);
        expect(
            rejected.body.days.every(
                (d: { approvedStop: unknown }) => d.approvedStop === null,
            ),
        ).toBe(true);

        const rejectAudit = await prisma.auditLog.findFirst({
            where: {
                schoolId: fx.schoolA.id,
                action: "service_registration.rejected",
                subjectReference: overlapping.body.id,
            },
        });
        expect(rejectAudit).not.toBeNull();
        expect(rejectAudit!.reason).toBeNull();
        expect(
            (rejectAudit!.changeSummary as { after: Record<string, unknown> })
                .after,
        ).toEqual({
            id: overlapping.body.id,
            studentId: fx.studentA.id,
            status: "REJECTED",
            dayCount: 2,
        });

        // Re-rejecting returns 409
        await request(app)
            .post(`/api/service-registrations/${overlapping.body.id}/reject`)
            .set("Cookie", adminACookie)
            .send({ reviewNote: "Another reason" })
            .expect(409);

        // Rejected registration is not returned as an approved demand
        const dec22Demands = await listApprovedDemands(fx.schoolA.id, {
            serviceDate: "2026-12-22",
            direction: "PICKUP",
        });
        expect(dec22Demands).toEqual([]);
    });
});
