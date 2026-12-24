import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";
import { z } from "zod";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import redisClient from "../../src/config/redis";
import prisma from "../../src/config/prisma";
import {
    manifestSchema,
    driverTripSchema,
    driverTripDetailSchema,
    gpsPositionReceiptSchema,
    manualAttendanceResponse,
    tripStartResponseSchema,
    absenceResponse,
    absenceDetailResponse,
    parentAbsenceRowResponse,
    tripResultsResponse,
    resultStudentsResponse,
} from "../../src/modules/operations/trips";
import { resetAndSeed, TEST_PASSWORD, type Fixture } from "./fixtures";
import {
    tripTrackingDetailSchema,
    tripTrackingListResponse,
} from "../../src/modules/operations/trips/trip-tracking.contracts";
import { loadApp, loginAs } from "./helpers/login";
import { buildDriverTrip } from "./helpers/driver-trip";
import { pageResponseSchema } from "../../src/http/contracts/pagination";
import { problemSchema } from "../../src/http/contracts/problem";
import {
    sessionResponseSchema,
    webResponseSchema,
    authUserSchema,
} from "../../src/modules/system/auth/auth.contracts";
import {
    schoolViewSchema,
    schoolContextSchema,
} from "../../src/modules/system/schools/school.contracts";
import { invitationResponseSchema } from "../../src/modules/system/accounts/account.contracts";
import { vehicleSchema } from "../../src/modules/records/vehicles/vehicle.responses";
import { stopSchema } from "../../src/modules/planning/stops/stop.responses";
import {
    studentSchema,
    studentDetailSchema,
    guardianSchema,
    cardSchema,
} from "../../src/modules/records/students/student.responses";
import { driverSchema } from "../../src/modules/records/drivers/driver.responses";
import { policySchema } from "../../src/modules/system/school-policies/policy.responses";
import { planSchema } from "../../src/modules/planning/route-plans/plan.responses";
import {
    assignmentListResponse,
    assignmentResponse,
} from "../../src/modules/planning/route-plans";
import { scheduleSchema } from "../../src/modules/planning/schedules/schedule.responses";
import { tripDetailSchema } from "../../src/modules/operations/trips/trip.responses";
import {
    stopChangeBaseResponse,
    stopChangeContextResponse,
    stopChangeDetailResponse,
} from "../../src/modules/operations/trips/stop-change.contracts";
import { auditSchema } from "../../src/modules/system/audit/audit.responses";
import { landingProofSchema } from "../../src/modules/public-reporting/public.contracts";
import {
    registrationSchema,
    linkedStudentsResponseSchema,
    servicePointsResponseSchema,
} from "../../src/modules/planning/service-registrations";
const {
    fingerprint,
    requiredCases,
} = require("../../../scripts/contract-cases.cjs");
type Case = {
    id: string;
    request: { path: string; method: string; body?: unknown };
    response: { status: number; body: unknown; cookieIssued: boolean };
};
function sanitized(value: unknown, key = ""): unknown {
    if (
        [
            "password",
            "accessToken",
            "refreshToken",
            "token",
            "passwordHash",
        ].includes(key)
    ) {
        return "<" + key + ">";
    }
    if (key === "inviteLink" && typeof value === "string") {
        const url = new URL(value);
        url.searchParams.set("token", "contract-placeholder");
        return url.toString();
    }
    if (Array.isArray(value)) {
        return value.map((item) => sanitized(item));
    }
    if (value && typeof value === "object") {
        return Object.fromEntries(
            Object.entries(value).map(([name, item]) => [
                name,
                sanitized(item, name),
            ]),
        );
    }
    return value;
}
let app: Express, fx: Fixture;
beforeAll(async () => {
    app = await loadApp();
});
beforeEach(async () => {
    fx = await resetAndSeed();
    await redisClient.flushDb();
});
it("publishes fresh sanitized HTTP cases for the independently owned web and mobile contracts", async () => {
    const cases: Case[] = [],
        admin = await loginAs(app, fx.adminA.email),
        platform = await loginAs(app, fx.superAdmin.email);
    async function capture<T extends z.ZodType>(
        id: string,
        method: "get" | "post" | "patch" | "put",
        path: string,
        body: unknown,
        schema: T,
        status = 201,
        cookies: string[] | null = admin,
        bearer?: string,
    ) {
        const operation = request(app)[method](path);
        if (cookies) {
            operation.set("Cookie", cookies);
        }
        if (bearer) {
            operation.set("Authorization", "Bearer " + bearer);
        }
        if (body !== undefined) {
            operation.send(body);
        }
        const response = await operation;
        expect(response.status, id + ": " + response.text).toBe(status);
        const parsed = schema.parse(response.body);
        cases.push({
            id,
            request: {
                method: method.toUpperCase(),
                path,
                ...(body !== undefined ? { body: sanitized(body) } : {}),
            },
            response: {
                status: response.status,
                body: sanitized(response.body),
                cookieIssued: Boolean(response.headers["set-cookie"]),
            },
        });
        return { body: parsed, response };
    }
    const web = await capture(
        "auth.web.login",
        "post",
        "/api/auth/login",
        { email: fx.adminA.email, password: TEST_PASSWORD },
        webResponseSchema,
        200,
        null,
    );
    await capture(
        "auth.web.refresh",
        "post",
        "/api/auth/refresh",
        undefined,
        webResponseSchema,
        200,
        web.response.headers["set-cookie"],
    );
    const mobile = await capture(
        "auth.mobile.login",
        "post",
        "/api/auth/token/login",
        { email: fx.driverA.email, password: TEST_PASSWORD },
        sessionResponseSchema,
        200,
        null,
    );
    await capture(
        "auth.me",
        "get",
        "/api/auth/me",
        undefined,
        z.object({ user: authUserSchema }),
        200,
        null,
        mobile.body.session.accessToken,
    );
    const refreshed = await capture(
        "auth.mobile.refresh",
        "post",
        "/api/auth/token/refresh",
        { refreshToken: mobile.body.session.refreshToken },
        sessionResponseSchema,
        200,
        null,
    );
    await capture(
        "auth.mobile.logout",
        "post",
        "/api/auth/token/logout",
        { refreshToken: refreshed.body.session.refreshToken },
        z.object({ message: z.string() }),
        200,
        null,
    );
    const invalid = await capture(
        "problem.credentials",
        "post",
        "/api/auth/login",
        { email: fx.driverA.email, password: "incorrect" },
        problemSchema,
        401,
        null,
    );
    expect(invalid.body.code).toBe("INVALID_CREDENTIALS");
    expect(invalid.body.detail).toBe("Invalid email or password");
    await capture(
        "schools.create",
        "post",
        "/api/schools",
        {
            code: "CONTRACT",
            name: "Contract school",
            address: "Fictional address",
            timezone: "Asia/Ho_Chi_Minh",
            status: "ACTIVE",
        },
        schoolViewSchema,
        201,
        platform,
    );
    await capture(
        "school.context",
        "get",
        "/api/school-context",
        undefined,
        schoolContextSchema,
        200,
    );
    const account = await capture(
        "accounts.create",
        "post",
        "/api/users",
        {
            displayName: "Contract parent",
            email: "contract-parent@gw.test",
            phone: "0901000000",
            role: "PARENT",
        },
        invitationResponseSchema,
    );
    await capture(
        "accounts.activate",
        "post",
        "/api/auth/setup-password",
        {
            token: new URL(account.body.inviteLink).searchParams.get("token"),
            password: TEST_PASSWORD,
        },
        z.object({ message: z.string() }),
        200,
        null,
    );
    const vehicle = await capture(
        "vehicles.create",
        "post",
        "/api/buses",
        {
            code: "BUS002",
            plateNumber: "51A99999",
            studentCapacity: 20,
            status: "AVAILABLE",
            description: "Contract vehicle",
        },
        vehicleSchema,
    );
    const point = await capture(
        "stops.create",
        "post",
        "/api/bus-stops",
        {
            code: "POINT002",
            name: "Contract point",
            address: "Fictional pickup address",
            latitude: 10.78,
            longitude: 106.69,
            kind: "SERVICE_POINT",
            allowsPickup: true,
            allowsDropoff: true,
            status: "ACTIVE",
            accessNote: null,
        },
        stopSchema,
    );
    const terminal = await capture(
        "stops.terminal.create",
        "post",
        "/api/bus-stops",
        {
            code: "SCHOOL",
            name: "School terminal",
            address: "Fictional school address",
            latitude: 10.8,
            longitude: 106.7,
            kind: "SCHOOL",
            allowsPickup: true,
            allowsDropoff: true,
            status: "ACTIVE",
            accessNote: null,
        },
        stopSchema,
    );
    const student = await capture(
        "students.create",
        "post",
        "/api/students",
        {
            studentCode: "HS002",
            fullName: "Contract student",
            classLabel: "5B",
            status: "ACTIVE",
        },
        studentSchema,
    );
    await capture(
        "guardians.create",
        "post",
        "/api/students/" + student.body.id + "/guardians",
        {
            guardianAccountId: account.body.account.id,
            relationshipLabel: "Mother",
            canTrack: true,
            canRequest: true,
        },
        guardianSchema,
    );
    await capture(
        "cards.assign",
        "post",
        "/api/students/" + student.body.id + "/cards",
        { cardUid: "000abc", technology: "NFC" },
        cardSchema,
    );
    await capture(
        "students.detail",
        "get",
        "/api/students/" + student.body.id,
        undefined,
        studentDetailSchema,
        200,
    );
    const parentLogin = await request(app)
        .post("/api/auth/token/login")
        .send({ email: account.body.account.email, password: TEST_PASSWORD })
        .expect(200);
    const parentAccessToken = sessionResponseSchema.parse(parentLogin.body)
        .session.accessToken;
    const parentCapture = <T extends z.ZodType>(
        id: string,
        method: "get" | "post",
        path: string,
        body: unknown,
        schema: T,
        status = 200,
    ) =>
        capture(
            id,
            method,
            path,
            body,
            schema,
            status,
            null,
            parentAccessToken,
        );
    await parentCapture(
        "registrations.parent.students",
        "get",
        "/api/service-registrations/students",
        undefined,
        linkedStudentsResponseSchema,
    );
    await parentCapture(
        "registrations.parent.points",
        "get",
        "/api/service-registrations/service-points",
        undefined,
        servicePointsResponseSchema,
    );
    const registration = await parentCapture(
        "registrations.parent.submit",
        "post",
        "/api/service-registrations",
        {
            studentId: student.body.id,
            days: [
                { serviceDate: "2026-12-20", direction: "PICKUP" },
                { serviceDate: "2026-12-20", direction: "DROPOFF" },
                { serviceDate: "2026-09-04", direction: "PICKUP" },
            ].map((day) => ({
                ...day,
                requestedStopId: point.body.id,
                requestedAddress: null,
            })),
        },
        registrationSchema,
        201,
    );
    await capture(
        "registrations.list",
        "get",
        "/api/service-registrations?page=1&limit=100",
        undefined,
        pageResponseSchema(registrationSchema),
        200,
    );
    await parentCapture(
        "registrations.detail",
        "get",
        "/api/service-registrations/" + registration.body.id,
        undefined,
        registrationSchema,
    );
    const approval = {
        assignments: registration.body.days.map((day) => ({
            registrationDayId: day.id,
            approvedStopId: point.body.id,
        })),
    };
    await capture(
        "registrations.approve",
        "post",
        "/api/service-registrations/" + registration.body.id + "/approve",
        approval,
        registrationSchema,
        200,
    );
    await parentCapture(
        "registrations.parent.reviewed",
        "get",
        "/api/service-registrations/" + registration.body.id,
        undefined,
        registrationSchema,
    );
    await capture(
        "problem.registrations.reviewed",
        "post",
        "/api/service-registrations/" + registration.body.id + "/approve",
        approval,
        problemSchema,
        409,
    );
    const addressRegistration = await parentCapture(
        "registrations.parent.address-submit",
        "post",
        "/api/service-registrations",
        {
            studentId: student.body.id,
            days: [
                {
                    serviceDate: "2026-12-21",
                    direction: "PICKUP",
                    requestedStopId: null,
                    requestedAddress: "Fictional address for review",
                },
            ],
        },
        registrationSchema,
        201,
    );
    await capture(
        "registrations.reject",
        "post",
        "/api/service-registrations/" + addressRegistration.body.id + "/reject",
        { reviewNote: "Outside service area" },
        registrationSchema,
        200,
    );
    await parentCapture(
        "registrations.parent.forbidden",
        "post",
        "/api/service-registrations",
        {
            studentId: fx.studentB.id,
            days: [
                {
                    serviceDate: "2026-12-21",
                    direction: "PICKUP",
                    requestedStopId: null,
                    requestedAddress: "Fictional address",
                },
            ],
        },
        problemSchema,
        403,
    );
    const driver = await capture(
        "drivers.onboard",
        "post",
        "/api/drivers/onboarding",
        {
            account: {
                displayName: "Contract driver",
                email: "contract-driver@gw.test",
                phone: "0902000000",
            },
            driver: {
                code: "DRV002",
                fullName: "Contract driver profile",
                phone: "0902000000",
                status: "AVAILABLE",
                notes: null,
            },
        },
        invitationResponseSchema.extend({ driver: driverSchema }),
    );
    const policy = await capture(
        "policies.create",
        "post",
        "/api/school-policies",
        {
            effectiveFrom: "2026-09-02T00:00:00.000Z",
            pickupArrivalTime: "08:00",
            dropoffDepartureTime: "16:00",
            approvalBasis: "Contract fixture approval",
        },
        policySchema,
    );
    const plan = await capture(
        "plans.create",
        "post",
        "/api/route-plans",
        {
            referenceDate: "2026-09-03",
            direction: "PICKUP",
            policyVersionId: policy.body.id,
            effectiveFrom: "2026-09-03",
            effectiveTo: "2026-12-31",
            routes: [
                {
                    routeCode: "CONTRACT",
                    label: "Manual contract route",
                    vehicleId: vehicle.body.id,
                    distanceMetres: 12000,
                    durationSeconds: 3600,
                    stops: [
                        { stopId: point.body.id, plannedTime: "07:00" },
                        { stopId: terminal.body.id, plannedTime: "07:30" },
                    ],
                },
            ],
        },
        planSchema,
    );
    const approved = await capture(
        "plans.approve",
        "post",
        "/api/route-plans/" + plan.body.id + "/approve",
        { approvalToken: plan.body.approvalToken },
        planSchema,
        200,
    );
    const assignments = `/api/route-plans/${approved.body.id}/passenger-assignments`;
    await capture(
        "assignments.list",
        "get",
        `${assignments}?serviceDate=2026-12-20&page=1`,
        undefined,
        assignmentListResponse,
        200,
    );
    const savedAssignment = await capture(
        "assignments.save",
        "put",
        `${assignments}/${registration.body.days.find((day) => day.direction === "PICKUP" && day.serviceDate === "2026-12-20")!.id}`,
        {
            expectedAssignmentId: null,
            target: {
                routeId: approved.body.routes[0]!.id,
                plannedStopId: approved.body.routes[0]!.stops[0]!.id,
            },
        },
        assignmentResponse,
        200,
    );
    const schedule = await capture(
        "schedules.create",
        "post",
        "/api/recurring-schedules",
        {
            routeId: approved.body.routes[0]!.id,
            effectiveFrom: "2026-09-03",
            effectiveTo: "2026-12-31",
            weekdays: [1, 2, 3, 4, 5, 7],
            plannedStartTime: "06:45",
            defaultVehicleId: vehicle.body.id,
            defaultDriverId: driver.body.driver.id,
        },
        scheduleSchema,
    );
    await capture(
        "schedules.activate",
        "post",
        "/api/recurring-schedules/" + schedule.body.id + "/activate",
        {},
        scheduleSchema,
        200,
    );
    const tripBody = {
        scheduleId: schedule.body.id,
        serviceDate: "2026-09-03",
    };
    const trip = await capture(
        "trips.create",
        "post",
        "/api/bus-trips",
        tripBody,
        tripDetailSchema,
    );
    const changed = await capture(
        "trips.update",
        "patch",
        "/api/bus-trips/" + trip.body.id,
        { expectedDataVersion: 1, plannedStartTime: "06:50" },
        tripDetailSchema,
        200,
    );
    await capture(
        "manifests.empty",
        "get",
        `/api/bus-trips/${trip.body.id}/passengers`,
        undefined,
        manifestSchema,
        200,
    );
    await request(app)
        .put(
            `${assignments}/${registration.body.days.find((day) => day.serviceDate === "2026-09-04")!.id}`,
        )
        .set("Cookie", admin)
        .send({
            expectedAssignmentId: null,
            target: {
                routeId: approved.body.routes[0]!.id,
                plannedStopId: approved.body.routes[0]!.stops[0]!.id,
            },
        })
        .expect(200);
    const driverTrip = await request(app)
        .post("/api/bus-trips")
        .set("Cookie", admin)
        .send({
            scheduleId: schedule.body.id,
            serviceDate: "2026-09-04",
            driverId: fx.resourcesA.driver.id,
        })
        .expect(201);
    const driverCookies = await loginAs(app, fx.driverA.email);
    const driverPath = "/api/bus-trips/" + driverTrip.body.id;
    const startInput = {
        expectedDataVersion: 1,
        sourceDeviceKey: "contract-phone",
    };
    await capture(
        "driver-trips.school",
        "get",
        "/api/school-context",
        undefined,
        schoolContextSchema,
        200,
        driverCookies,
    );
    await capture(
        "driver-trips.list",
        "get",
        "/api/bus-trips?serviceDate=2026-09-04&page=1&limit=10",
        undefined,
        pageResponseSchema(driverTripSchema),
        200,
        driverCookies,
    );
    await capture(
        "driver-trips.detail",
        "get",
        driverPath,
        undefined,
        driverTripDetailSchema,
        200,
        driverCookies,
    );
    await capture(
        "problem.driver-trips.forbidden",
        "post",
        driverPath + "/start",
        startInput,
        problemSchema,
        403,
        admin,
    );
    await capture(
        "problem.driver-trips.version",
        "post",
        driverPath + "/start",
        { ...startInput, expectedDataVersion: 2 },
        problemSchema,
        409,
        driverCookies,
    );
    const driverStarted = await capture(
        "driver-trips.start",
        "post",
        driverPath + "/start",
        startInput,
        tripStartResponseSchema,
        200,
        driverCookies,
    );
    const gpsSample = {
        measurementId: randomUUID(),
        trackingSessionId: driverStarted.body.trackingSession.id,
        sourceDeviceKey: startInput.sourceDeviceKey,
        measuredAt: new Date().toISOString(),
        latitude: 10.78,
        longitude: 106.69,
        accuracyMetres: 12,
    };
    const firstPosition = await capture(
        "driver-trips.gps.record",
        "post",
        driverPath + "/gps-positions",
        gpsSample,
        gpsPositionReceiptSchema,
        201,
        driverCookies,
    );
    const replayedPosition = await capture(
        "driver-trips.gps.replay",
        "post",
        driverPath + "/gps-positions",
        gpsSample,
        gpsPositionReceiptSchema,
        200,
        driverCookies,
    );
    expect(firstPosition.body.replayed).toBe(false);
    expect(replayedPosition.body).toEqual({
        ...firstPosition.body,
        replayed: true,
    });
    expect(
        await prisma.gpsPosition.count({
            where: { id: gpsSample.measurementId },
        }),
    ).toBe(1);
    await capture(
        "driver-trips.open",
        "get",
        "/api/bus-trips?status=OPEN&page=1&limit=10",
        undefined,
        pageResponseSchema(driverTripSchema),
        200,
        driverCookies,
    );
    const driverManifest = await capture(
        "driver-trips.passengers",
        "get",
        driverPath + "/passengers",
        undefined,
        manifestSchema,
        200,
        driverCookies,
    );
    const attendanceBody = {
        operationKey: randomUUID(),
        tripPassengerId: driverManifest.body.passengers[0]!.id,
        expectedAssignmentId: driverStarted.body.assignment.id,
        eventKind: "BOARD",
        occurredAt: driverStarted.body.assignment.effectiveFrom,
        reason: "Synthetic unreadable card",
        tripStopId: driverManifest.body.passengers[0]!.tripStopId,
    };
    const attendancePath = driverPath + "/attendance/manual";
    const recorded = await capture(
        "driver-trips.attendance.record",
        "post",
        attendancePath,
        attendanceBody,
        manualAttendanceResponse,
        200,
        driverCookies,
    );
    expect(recorded.body).toMatchObject({
        attendanceStatus: "ON_BOARD",
        replayed: false,
    });
    const resultStudentId = recorded.body.event.studentId;
    await prisma.guardianLink.updateMany({
        where: { studentId: resultStudentId, effectiveTo: null },
        data: { effectiveFrom: new Date("2000-01-01Z") },
    });
    const resultsPath = "/api/trip-results";
    const trackingPath = "/api/trip-tracking";
    const trackedTripPath = trackingPath + "/" + driverTrip.body.id;
    const trackedStudent = "studentId=" + resultStudentId;
    const webTracked = await capture(
        "trip-tracking.web.list",
        "get",
        trackingPath + "?status=OPEN&page=1",
        undefined,
        tripTrackingListResponse,
        200,
        admin,
    );
    expect(webTracked.body.data).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                trip: expect.objectContaining({ id: driverTrip.body.id }),
                latestPosition: expect.objectContaining({
                    latitude: gpsSample.latitude,
                }),
            }),
        ]),
    );
    await capture(
        "trip-tracking.web.detail",
        "get",
        trackedTripPath,
        undefined,
        tripTrackingDetailSchema,
        200,
        admin,
    );
    await parentCapture(
        "trip-tracking.parent.list",
        "get",
        trackingPath + "?" + trackedStudent + "&serviceDate=2026-09-04",
        undefined,
        tripTrackingListResponse,
    );
    const parentTracked = await parentCapture(
        "trip-tracking.parent.detail",
        "get",
        trackedTripPath + "?" + trackedStudent,
        undefined,
        tripTrackingDetailSchema,
    );
    expect(parentTracked.body.students?.map((row) => row.studentId)).toEqual([
        resultStudentId,
    ]);
    const detailPath =
        resultsPath +
        "/" +
        driverTrip.body.id +
        "/students?studentId=" +
        resultStudentId;
    const resultDate = "dateFrom=2026-09-04&dateTo=2026-09-04";
    const emptyDate = "dateFrom=2026-01-01&dateTo=2026-01-01";
    await capture(
        "trip-results.web.list",
        "get",
        resultsPath + "?" + resultDate,
        undefined,
        tripResultsResponse,
        200,
    );
    await capture(
        "trip-results.web.detail",
        "get",
        detailPath,
        undefined,
        resultStudentsResponse,
        200,
    );
    await capture(
        "trip-results.web.empty",
        "get",
        resultsPath + "?" + emptyDate,
        undefined,
        tripResultsResponse,
        200,
    );
    const parentResults = resultsPath + "?studentId=" + resultStudentId + "&";
    const parentList = await parentCapture(
        "trip-results.parent.list",
        "get",
        parentResults + resultDate,
        undefined,
        tripResultsResponse,
    );
    expect(parentList.body.data).toMatchObject([
        { id: driverTrip.body.id, assignments: null },
    ]);
    const parentResult = await parentCapture(
        "trip-results.parent.detail",
        "get",
        detailPath,
        undefined,
        resultStudentsResponse,
    );
    expect(parentResult.body.data).toMatchObject([
        {
            student: { id: resultStudentId },
            evidence: {
                assignments: [{ driverId: null, driverName: null }],
                movements: [{ originalMethod: "MANUAL_ONLINE" }],
            },
        },
    ]);
    await parentCapture(
        "trip-results.parent.empty",
        "get",
        parentResults + emptyDate,
        undefined,
        tripResultsResponse,
    );
    await parentCapture(
        "trip-results.parent.denied",
        "get",
        resultsPath +
            "/" +
            randomUUID() +
            "/students?studentId=" +
            resultStudentId,
        undefined,
        problemSchema,
        404,
    );
    const replay = await capture(
        "driver-trips.attendance.replay",
        "post",
        attendancePath,
        attendanceBody,
        manualAttendanceResponse,
        200,
        driverCookies,
    );
    expect(replay.body).toEqual({ ...recorded.body, replayed: true });
    const updatedManifest = await capture(
        "driver-trips.attendance.manifest",
        "get",
        driverPath + "/passengers",
        undefined,
        manifestSchema,
        200,
        driverCookies,
    );
    expect(updatedManifest.body.passengers[0]?.attendanceStatus).toBe(
        "ON_BOARD",
    );
    await capture(
        "driver-trips.recovery",
        "get",
        driverPath,
        undefined,
        driverTripDetailSchema,
        200,
        driverCookies,
    );
    await capture(
        "problem.driver-trips.state",
        "post",
        driverPath + "/start",
        startInput,
        problemSchema,
        409,
        driverCookies,
    );
    const populatedTrip = await request(app)
        .post("/api/bus-trips")
        .set("Cookie", admin)
        .send({ scheduleId: schedule.body.id, serviceDate: "2026-12-20" })
        .expect(201);
    const manifestPath = `/api/bus-trips/${populatedTrip.body.id}/passengers`;
    const populated = await capture(
        "manifests.populated",
        "get",
        manifestPath,
        undefined,
        manifestSchema,
        200,
    );
    expect(populated.body.passengers).toHaveLength(1);
    await capture(
        "manifests.noop",
        "post",
        manifestPath + "/regenerate",
        { expectedDataVersion: 1 },
        manifestSchema,
        200,
    );
    await request(app)
        .put(
            `${assignments}/${registration.body.days.find((day) => day.direction === "PICKUP" && day.serviceDate === "2026-12-20")!.id}`,
        )
        .set("Cookie", admin)
        .send({
            expectedAssignmentId: savedAssignment.body.assignment!.id,
            target: null,
            reason: "Released for contract verification",
        })
        .expect(200);
    await capture(
        "manifests.changed",
        "post",
        manifestPath + "/regenerate",
        { expectedDataVersion: 1 },
        manifestSchema,
        200,
    );
    await capture(
        "problem.manifests.version",
        "post",
        manifestPath + "/regenerate",
        { expectedDataVersion: 1 },
        problemSchema,
        409,
    );
    await capture(
        "problem.manifests.forbidden",
        "get",
        manifestPath,
        undefined,
        problemSchema,
        403,
        null,
        parentAccessToken,
    );
    await prisma.trip.update({
        where: { id: populatedTrip.body.id },
        data: { status: "OPEN", startedAt: new Date() },
    });
    await capture(
        "problem.manifests.started",
        "post",
        manifestPath + "/regenerate",
        { expectedDataVersion: 2 },
        problemSchema,
        409,
    );
    await capture(
        "trips.cancel",
        "post",
        "/api/bus-trips/" + trip.body.id + "/cancel",
        {
            expectedDataVersion: changed.body.dataVersion,
            reason: "School closed",
        },
        tripDetailSchema,
        200,
    );
    const duplicate = await capture(
        "problem.trip.duplicate",
        "post",
        "/api/bus-trips",
        tripBody,
        problemSchema,
        409,
    );
    expect(duplicate.body.code).toBe("TRIP_ALREADY_EXISTS");
    await capture(
        "audit.list",
        "get",
        "/api/audit-logs",
        undefined,
        pageResponseSchema(auditSchema),
        200,
    );
    await capture(
        "public.landing",
        "get",
        "/api/public/landing-proof",
        undefined,
        landingProofSchema,
        200,
        null,
    );
    // A fresh manifest isolates both absence outcomes from the mutation cases above.
    const absenceFixture = await resetAndSeed();
    await redisClient.flushDb();
    const absenceAdmin = await loginAs(app, absenceFixture.adminA.email);
    const absenceParent = await loginAs(app, absenceFixture.parentA.email);
    const absenceDriver = await loginAs(app, absenceFixture.driverA.email);
    const absenceTrip = await buildDriverTrip(
        app,
        absenceFixture,
        absenceAdmin,
        absenceParent,
        { count: 2 },
    );
    const absencePath = "/api/absence-requests";
    const absenceInput = { serviceDate: "2026-09-08", direction: "PICKUP" };
    const receiptWire = absenceResponse.extend({
        appliedAt: z.iso.datetime().nullable(),
    });
    const tripWire = absenceDetailResponse.shape.relatedTrip
        .unwrap()
        .extend({ plannedStartAt: z.iso.datetime() })
        .nullable();
    const detailWire = absenceDetailResponse.extend({
        appliedAt: receiptWire.shape.appliedAt,
        submittedAt: z.iso.datetime(),
        processedAt: z.iso.datetime().nullable(),
        relatedTrip: tripWire,
    });
    const historyWire = parentAbsenceRowResponse.extend({
        appliedAt: receiptWire.shape.appliedAt,
        submittedAt: z.iso.datetime(),
        processedAt: z.iso.datetime().nullable(),
        relatedTrip: tripWire,
    });
    const applied = await capture(
        "absences.applied",
        "post",
        absencePath,
        { ...absenceInput, studentId: absenceTrip.demands[0]!.studentId },
        receiptWire,
        201,
        absenceParent,
    );
    expect(applied.body.status).toBe("APPLIED");
    await request(app)
        .post(`/api/bus-trips/${absenceTrip.trip.id}/start`)
        .set("Cookie", absenceDriver)
        .send({
            expectedDataVersion: 2,
            sourceDeviceKey: "contract-absence-phone",
        })
        .expect(200);
    const pending = await capture(
        "absences.pending",
        "post",
        absencePath,
        { ...absenceInput, studentId: absenceTrip.demands[1]!.studentId },
        receiptWire,
        201,
        absenceParent,
    );
    expect(pending.body.status).toBe("PENDING_COORDINATOR");
    await capture(
        "absences.detail",
        "get",
        `${absencePath}/${pending.body.id}`,
        undefined,
        detailWire,
        200,
        absenceParent,
    );
    const history = await capture(
        "absences.history",
        "get",
        `${absencePath}?page=1&limit=10`,
        undefined,
        pageResponseSchema(historyWire),
        200,
        absenceParent,
    );
    expect(history.body.data.map(({ id }) => id)).toEqual([
        pending.body.id,
        applied.body.id,
    ]);

    const stopFixture = await resetAndSeed();
    await redisClient.flushDb();
    const stopAdmin = await loginAs(app, stopFixture.adminA.email);
    const stopParent = await loginAs(app, stopFixture.parentA.email);
    const prepared = await buildDriverTrip(
        app,
        stopFixture,
        stopAdmin,
        stopParent,
        { count: 2 },
    );
    const newPoint = await request(app)
        .post("/api/bus-stops")
        .set("Cookie", stopAdmin)
        .send({
            code: "STOP-CONTRACT",
            name: "Điểm thử nghiệm",
            address: "Địa chỉ mẫu",
            latitude: 10.8,
            longitude: 106.7,
            kind: "SERVICE_POINT",
            allowsPickup: true,
            allowsDropoff: true,
            status: "ACTIVE",
        })
        .expect(201);
    const stopPath = "/api/stop-change-requests";
    const selection = {
        studentId: prepared.demands[0]!.studentId,
        serviceDate: "2026-09-08",
        direction: "PICKUP",
    };
    const context = await capture(
        "stop-changes.parent.context",
        "get",
        stopPath + "/context?" + new URLSearchParams(selection),
        undefined,
        stopChangeContextResponse,
        200,
        stopParent,
    );
    expect(context.body.currentStop.id).toBe(stopFixture.stopA.id);
    const stopInput = {
        ...selection,
        requestId: randomUUID(),
        requestedStopId: newPoint.body.id,
        reason: "Điểm đón gần nhà",
    };
    const submittedStop = await capture(
        "stop-changes.parent.submit",
        "post",
        stopPath,
        stopInput,
        stopChangeBaseResponse,
        201,
        stopParent,
    );
    const stopReplay = await capture(
        "stop-changes.parent.replay",
        "post",
        stopPath,
        stopInput,
        stopChangeBaseResponse,
        200,
        stopParent,
    );
    expect(submittedStop.body.id).toBe(stopInput.requestId);
    expect(stopReplay.body.id).toBe(submittedStop.body.id);
    const stopDetailPath = stopPath + "/" + submittedStop.body.id;
    const second = await request(app)
        .post(stopPath)
        .set("Cookie", stopParent)
        .send({
            ...stopInput,
            requestId: randomUUID(),
            studentId: prepared.demands[1]!.studentId,
        })
        .expect(201);
    await capture(
        "stop-changes.web.queue",
        "get",
        stopPath + "?page=1&limit=10&status=PENDING",
        undefined,
        pageResponseSchema(stopChangeDetailResponse),
        200,
        stopAdmin,
    );
    await capture(
        "stop-changes.web.detail",
        "get",
        stopDetailPath,
        undefined,
        stopChangeDetailResponse,
        200,
        stopAdmin,
    );
    const priorApprovals = process.env.STOP_CHANGE_APPROVALS_ENABLED;
    process.env.STOP_CHANGE_APPROVALS_ENABLED = "true";
    try {
        await capture(
            "stop-changes.web.approve",
            "post",
            stopDetailPath + "/approve",
            {
                reviewNote: "Đã kiểm tra chuyến",
                expectedTripDataVersion: prepared.trip.dataVersion,
                newTripStop: {
                    sequenceNo: 2,
                    plannedAt: "2026-09-08T00:15:00.000Z",
                },
            },
            stopChangeDetailResponse,
            200,
            stopAdmin,
        );
    } finally {
        if (priorApprovals === undefined) {
            delete process.env.STOP_CHANGE_APPROVALS_ENABLED;
        } else {
            process.env.STOP_CHANGE_APPROVALS_ENABLED = priorApprovals;
        }
    }
    await capture(
        "stop-changes.web.reject",
        "post",
        stopPath + "/" + second.body.id + "/reject",
        { reviewNote: "Giữ điểm cũ cho lượt này" },
        stopChangeDetailResponse,
        200,
        stopAdmin,
    );
    await capture(
        "stop-changes.parent.history",
        "get",
        stopPath + "?page=1&limit=10",
        undefined,
        pageResponseSchema(stopChangeBaseResponse),
        200,
        stopParent,
    );
    await capture(
        "stop-changes.parent.detail",
        "get",
        stopDetailPath,
        undefined,
        stopChangeBaseResponse,
        200,
        stopParent,
    );

    expect(new Set(cases.map((item) => item.id))).toEqual(
        new Set(requiredCases),
    );
    if (process.env.CONTRACT_CASES_DIR) {
        if (!process.env.CONTRACT_RUN_ID) {
            throw new Error("Missing contract run ID");
        }
        const serialized = JSON.stringify({
            formatVersion: 1,
            runId: process.env.CONTRACT_RUN_ID,
            providerFingerprint: fingerprint(),
            generatedAt: new Date().toISOString(),
            cases,
        });
        for (const secret of [
            TEST_PASSWORD,
            parentAccessToken,
            mobile.body.session.accessToken,
            mobile.body.session.refreshToken,
            refreshed.body.session.refreshToken,
            new URL(account.body.inviteLink).searchParams.get("token")!,
        ]) {
            expect(serialized).not.toContain(secret);
        }
        writeFileSync(
            join(process.env.CONTRACT_CASES_DIR, "provider.json"),
            serialized,
        );
    }
});
