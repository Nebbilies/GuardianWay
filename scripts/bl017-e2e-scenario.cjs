"use strict";

// Live HTTP and recorded Swagger operations on the shared disposable-services harness.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

module.exports = async function run({
    api,
    post,
    token,
    db,
    school,
    driver,
    driverUser,
    driverToken,
    parentUser,
    parentToken,
    foreignToken,
    account,
    login,
    day,
    passed,
    navigate,
    swagger,
    apiOrigin,
    capture,
    output,
    startBrowser,
    browserLogin,
    smokeOnly,
}) {
    const spec = await api("/api/openapi.json");
    assert.match(
        spec.paths["/api/bus-trips/{id}/start"].post.description,
        /assigned DRIVER/,
    );
    passed(
        "smoke",
        "Live start contract and driver-only command are published",
    );
    const policy = await post("/api/school-policies", {
        effectiveFrom: "2026-01-01T00:00:00Z",
        pickupArrivalTime: "08:30",
        dropoffDepartureTime: "15:00",
        approvalBasis: "BL-017 verification",
    });
    const point = await post("/api/bus-stops", {
        code: "POINT017",
        name: "BL017 Service Point",
        address: "Synthetic address",
        latitude: 10.77,
        longitude: 106.69,
        kind: "SERVICE_POINT",
        allowsPickup: true,
        allowsDropoff: true,
        status: "ACTIVE",
    });
    const terminal = await post("/api/bus-stops", {
        code: "SCHOOL017",
        name: "BL017 School",
        address: "Synthetic address",
        latitude: 10.8,
        longitude: 106.7,
        kind: "SCHOOL",
        allowsPickup: true,
        allowsDropoff: true,
        status: "ACTIVE",
    });
    const vehicle = await post("/api/buses", {
        code: "BUS017",
        plateNumber: "BL017",
        studentCapacity: 29,
        status: "AVAILABLE",
    });
    const draft = await post("/api/route-plans", {
        referenceDate: day,
        direction: "PICKUP",
        policyVersionId: policy.id,
        effectiveFrom: "2026-12-01",
        effectiveTo: "2026-12-31",
        routes: [
            {
                routeCode: "BL017",
                label: "BL017 verification route",
                vehicleId: vehicle.id,
                distanceMetres: 10000,
                durationSeconds: 3600,
                stops: [
                    { stopId: point.id, plannedTime: "07:00" },
                    { stopId: terminal.id, plannedTime: "07:30" },
                ],
            },
        ],
    });
    const plan = await post(
        "/api/route-plans/" + draft.id + "/approve",
        { approvalToken: draft.approvalToken },
        200,
    );
    const route = plan.routes[0],
        routePoint = route.stops.find((stop) => stop.stopId === point.id);
    const student = await post("/api/students", {
        studentCode: "HS017",
        fullName: "Synthetic BL017 Pupil",
        status: "ACTIVE",
    });
    await post("/api/students/" + student.id + "/guardians", {
        guardianAccountId: parentUser.id,
        relationshipLabel: "Parent",
        canTrack: true,
        canRequest: true,
    });
    const submitted = await api("/api/service-registrations", {
        method: "POST",
        token: parentToken,
        status: 201,
        body: {
            studentId: student.id,
            days: [
                {
                    serviceDate: day,
                    direction: "PICKUP",
                    requestedStopId: point.id,
                },
            ],
        },
    });
    const dayId = submitted.days[0].id;
    await post(
        "/api/service-registrations/" + submitted.id + "/approve",
        {
            assignments: [
                { registrationDayId: dayId, approvedStopId: point.id },
            ],
        },
        200,
    );
    const assignmentPath =
        "/api/route-plans/" + plan.id + "/passenger-assignments/" + dayId;
    const allocated = await api(assignmentPath, {
        method: "PUT",
        token,
        body: {
            expectedAssignmentId: null,
            target: { routeId: route.id, plannedStopId: routePoint.id },
        },
    });
    const schedule = await post("/api/recurring-schedules", {
        routeId: route.id,
        effectiveFrom: "2026-12-01",
        effectiveTo: "2026-12-31",
        weekdays: [1, 2, 3, 4, 5, 6, 7],
        plannedStartTime: "06:45",
        defaultVehicleId: vehicle.id,
        defaultDriverId: driver.id,
    });
    await post(
        "/api/recurring-schedules/" + schedule.id + "/activate",
        {},
        200,
    );
    const trip = await post("/api/bus-trips", {
        scheduleId: schedule.id,
        serviceDate: day,
    });
    const cancelled = await post("/api/bus-trips", {
        scheduleId: schedule.id,
        serviceDate: "2026-12-16",
    });
    await post(
        "/api/bus-trips/" + cancelled.id + "/cancel",
        { expectedDataVersion: 1, reason: "BL017 cancelled fixture" },
        200,
    );
    const secondUser = await account(school.id, "DRIVER", "bl017-other-driver");
    await db.driverProfile.create({
        data: {
            schoolId: school.id,
            accountId: secondUser.id,
            code: "OTHER017",
            fullName: "Other synthetic driver",
            phone: "0900000017",
            status: "AVAILABLE",
        },
    });
    const otherToken = await login(secondUser),
        base = "/api/bus-trips/" + trip.id;
    const input = {
        expectedDataVersion: 1,
        sourceDeviceKey: "synthetic-bl017-phone",
    };
    const list = await api("/api/bus-trips?serviceDate=" + day, {
        token: driverToken,
    });
    assert.deepEqual(
        list.data.map((row) => row.id),
        [trip.id],
    );
    assert.equal(
        (await api(base, { token: driverToken })).schedule.routeId,
        route.id,
    );
    assert.equal(
        (await api(base + "/passengers", { token: driverToken })).passengers
            .length,
        1,
    );
    passed(
        "smoke",
        "Assigned driver list/detail/passengers use real approved registration data",
    );
    assert.equal(
        (
            await api(base + "/start", {
                method: "POST",
                token: otherToken,
                body: input,
                status: 403,
            })
        ).code,
        "AUTHORIZATION_ERROR",
    );
    await api(base, { token: foreignToken, status: 404 });
    await api(base + "/start", {
        method: "POST",
        token: parentToken,
        body: input,
        status: 403,
    });
    await api(base + "/start", { method: "POST", body: input, status: 401 });
    assert.equal(
        (
            await api("/api/bus-trips/" + cancelled.id + "/start", {
                method: "POST",
                token: driverToken,
                body: input,
                status: 409,
            })
        ).code,
        "TRIP_NOT_PLANNED",
    );
    passed(
        "smoke",
        "Other drivers, forbidden roles, anonymous and cancelled starts are rejected",
    );

    // Replace the exact-day allocation after preparation; start must refresh its source ID.
    await api(assignmentPath, {
        method: "PUT",
        token,
        body: {
            expectedAssignmentId: allocated.assignment.id,
            target: null,
            reason: "BL017 source refresh",
        },
    });
    const latest = await api(assignmentPath, {
        method: "PUT",
        token,
        body: {
            expectedAssignmentId: null,
            target: { routeId: route.id, plannedStopId: routePoint.id },
        },
    });
    let opened, recovery, repeated;
    if (smokeOnly) {
        opened = await api(base + "/start", {
            method: "POST",
            token: driverToken,
            body: input,
        });
        recovery = await api(base, { token: driverToken });
        repeated = await api(base + "/start", {
            method: "POST",
            token: driverToken,
            body: input,
            status: 409,
        });
    } else {
        const browser = await startBrowser();
        await navigate(
            apiOrigin + "/api/docs/",
            "!!document.querySelector('.opblock')",
        );
        await browserLogin(driverUser);
        const browserList = await swagger("GET", "/api/bus-trips");
        assert(browserList.data.some((row) => row.id === trip.id));
        await swagger("GET", "/api/bus-trips/{id}", {
            params: { id: trip.id },
        });
        passed(
            "e2e",
            "Authenticated driver reads the assigned list and pinned trip detail in Swagger",
        );
        const stale = await swagger("POST", "/api/bus-trips/{id}/start", {
            params: { id: trip.id },
            body: { ...input, expectedDataVersion: 2 },
            status: 409,
        });
        assert.equal(stale.code, "TRIP_VERSION_CONFLICT");
        opened = await swagger("POST", "/api/bus-trips/{id}/start", {
            params: { id: trip.id },
            body: input,
        });
        assert.equal(opened.trip.dataVersion, 3);
        passed(
            "e2e",
            "Stale start is rejected; current start refreshes the manifest and opens atomically",
        );
        recovery = await swagger("GET", "/api/bus-trips/{id}", {
            params: { id: trip.id },
        });
        repeated = await swagger("POST", "/api/bus-trips/{id}/start", {
            params: { id: trip.id },
            body: { ...input, sourceDeviceKey: "another-phone" },
            status: 409,
        });
        assert.equal(repeated.code, "TRIP_NOT_PLANNED");
        await swagger("POST", "/api/bus-trips/{id}/start", {
            params: { id: cancelled.id },
            body: input,
            status: 409,
        });
        passed(
            "e2e",
            "Detail recovers confirmed start; repeat/device replacement and cancelled starts stay rejected",
        );
        await browserLogin(secondUser);
        await swagger("GET", "/api/bus-trips/{id}/passengers", {
            params: { id: trip.id },
            status: 403,
        });
        await swagger("POST", "/api/bus-trips/{id}/start", {
            params: { id: trip.id },
            body: input,
            status: 403,
        });
        passed("e2e", "Another driver cannot read pupils or start the trip");
        await browserLogin(driverUser);
        await swagger("GET", "/api/bus-trips/{id}/passengers", {
            params: { id: trip.id },
        });
        await capture();
        assert.equal(
            browser.errors.length,
            0,
            "Unexpected browser runtime error",
        );
        const screenshot = await browser.send("Page.captureScreenshot", {
            format: "png",
        });
        fs.writeFileSync(
            path.join(output, "e2e-final.png"),
            Buffer.from(screenshot.data, "base64"),
        );
    }
    assert.equal(opened.trip.status, "OPEN");
    assert.equal(opened.trip.dataVersion, 3);
    assert.equal(recovery.trackingSession.id, opened.trackingSession.id);
    assert.equal(opened.assignment.driverId, driver.id);
    assert.equal(opened.trackingSession.assignmentId, opened.assignment.id);
    assert.equal(repeated.code, "TRIP_NOT_PLANNED");
    assert.equal(
        await db.tripAssignment.count({ where: { tripId: trip.id } }),
        1,
    );
    assert.equal(
        await db.trackingSession.count({
            where: { assignmentId: opened.assignment.id },
        }),
        1,
    );
    assert.equal(
        await db.auditLog.count({
            where: { subjectReference: trip.id, action: "trip.started" },
        }),
        1,
    );
    const manifest = await api(base + "/passengers", { token: driverToken });
    assert.equal(
        manifest.passengers[0].plannedPassengerId,
        latest.assignment.id,
    );
    assert.equal(
        (await db.trip.findUniqueOrThrow({ where: { id: trip.id } }))
            .schoolDepartedAt,
        null,
    );
    passed(
        "smoke",
        "Start refreshes exact-day source; repeat leaves one assignment/session/audit and no departure",
    );
    fs.writeFileSync(
        path.join(output, "verified-http-cases.json"),
        JSON.stringify({ list, opened, recovery, repeated, manifest }, null, 2),
    );
};
