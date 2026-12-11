"use strict";

// BL-091 scenario uses the shared disposable HTTP/CDP/recording harness.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

module.exports = async function run({
    api,
    post,
    token,
    db,
    school,
    adminUser,
    driver,
    account,
    parentToken,
    foreignToken,
    day,
    passed,
    navigate,
    swagger,
    apiOrigin,
    webOrigin,
    fillExpression,
    capture,
    delay,
    output,
    startBrowser,
    browserLogin,
}) {
    const spec = await api("/api/openapi.json");
    assert.match(
        spec.paths["/api/bus-trips"].post.description,
        /TRIP_VEHICLE_TIME_CONFLICT/,
    );
    passed("smoke", "Published assignment interval policy and conflict codes");
    const policy = await post("/api/school-policies", {
        effectiveFrom: "2026-01-01T00:00:00Z",
        pickupArrivalTime: "08:30",
        dropoffDepartureTime: "15:00",
        approvalBasis: "BL-091 approved plan verification",
    });
    const point = await post("/api/bus-stops", {
        code: "POINT",
        name: "BL091 Service Point",
        address: "Synthetic address",
        latitude: 10.77,
        longitude: 106.69,
        kind: "SERVICE_POINT",
        allowsPickup: true,
        allowsDropoff: true,
        status: "ACTIVE",
    });
    const terminal = await post("/api/bus-stops", {
        code: "SCHOOL",
        name: "BL091 School",
        address: "Synthetic address",
        latitude: 10.8,
        longitude: 106.7,
        kind: "SCHOOL",
        allowsPickup: true,
        allowsDropoff: true,
        status: "ACTIVE",
    });
    const vehicle = await post("/api/buses", {
        code: "BUS091",
        plateNumber: "BL091",
        studentCapacity: 29,
        status: "AVAILABLE",
    });
    const alternate = await post("/api/buses", {
        code: "OTHER091",
        plateNumber: "OTHER091",
        studentCapacity: 29,
        status: "AVAILABLE",
    });
    const secondUser = await account(school.id, "DRIVER", "second-driver");
    const secondDriver = await db.driverProfile.create({
        data: {
            schoolId: school.id,
            accountId: secondUser.id,
            code: "DRV002",
            fullName: "Second E2E Driver",
            phone: "0900000001",
            status: "AVAILABLE",
        },
    });
    async function schedule(label, start, end) {
        const draft = await post("/api/route-plans", {
            referenceDate: day,
            direction: "PICKUP",
            policyVersionId: policy.id,
            effectiveFrom: "2026-12-01",
            effectiveTo: "2026-12-31",
            routes: [
                {
                    routeCode: label,
                    label,
                    vehicleId: vehicle.id,
                    distanceMetres: 10000,
                    durationSeconds: 3600,
                    stops: [
                        { stopId: point.id, plannedTime: start },
                        { stopId: terminal.id, plannedTime: end },
                    ],
                },
            ],
        });
        const plan = await post(
            `/api/route-plans/${draft.id}/approve`,
            { approvalToken: draft.approvalToken },
            200,
        );
        const row = await post("/api/recurring-schedules", {
            routeId: plan.routes[0].id,
            effectiveFrom: "2026-12-01",
            effectiveTo: "2026-12-31",
            weekdays: [1, 2, 3, 4, 5, 6, 7],
            plannedStartTime: start,
            defaultVehicleId: vehicle.id,
            defaultDriverId: driver.id,
        });
        await post(`/api/recurring-schedules/${row.id}/activate`, {}, 200);
        return row.id;
    }
    const base = await schedule("BASE091", "06:45", "07:30");
    const overlap = await schedule("OVERLAP091", "07:00", "07:45");
    const adjacent = await schedule("ADJACENT091", "07:30", "08:00");
    const released = await schedule("RELEASED091", "07:00", "07:45");
    const body = (id) => ({ scheduleId: id, serviceDate: day });
    const trip = await post("/api/bus-trips", body(base));
    const beforeCount = await db.trip.count();
    const vehicleError = await post("/api/bus-trips", body(overlap), 409);
    assert.equal(vehicleError.code, "TRIP_VEHICLE_TIME_CONFLICT");
    const driverError = await post(
        "/api/bus-trips",
        { ...body(overlap), vehicleId: alternate.id },
        409,
    );
    assert.equal(driverError.code, "TRIP_DRIVER_TIME_CONFLICT");
    assert.equal(await db.trip.count(), beforeCount);
    const duplicate = await post("/api/bus-trips", body(base), 409);
    assert.equal(duplicate.code, "TRIP_ALREADY_EXISTS");
    passed(
        "smoke",
        "Vehicle/driver conflicts, duplicate precedence and atomic rejected creation",
    );
    const next = await post("/api/bus-trips", body(adjacent));
    const saved = await api(`/api/bus-trips/${next.id}`, { token });
    const rejected = await api(`/api/bus-trips/${next.id}`, {
        method: "PATCH",
        token,
        body: { expectedDataVersion: 1, plannedStartTime: "07:20" },
        status: 409,
    });
    assert.equal(rejected.code, "TRIP_VEHICLE_TIME_CONFLICT");
    assert.deepEqual(await api(`/api/bus-trips/${next.id}`, { token }), saved);
    passed(
        "smoke",
        "Exact adjacency accepted and rejected time edit preserves version and stop history",
    );
    await api(`/api/bus-trips/${next.id}`, {
        method: "PATCH",
        token: parentToken,
        body: { expectedDataVersion: 1, plannedStartTime: "07:20" },
        status: 403,
    });
    await api(`/api/bus-trips/${next.id}`, {
        method: "PATCH",
        token: foreignToken,
        body: { expectedDataVersion: 1, plannedStartTime: "07:20" },
        status: 404,
    });
    passed(
        "smoke",
        "Parent and foreign-school mutations remain forbidden/scoped",
    );

    const browser = await startBrowser();
    await navigate(webOrigin + "/login", "!!document.querySelector('#email')");
    await browser.evaluate(fillExpression("#email", adminUser.email));
    // Browser session login uses the generated per-run credential internally.
    await browserLogin(adminUser);
    await navigate(
        apiOrigin + "/api/docs/",
        "!!document.querySelector('.opblock')",
    );
    let result = await swagger("post", "/api/bus-trips", {
        body: body(overlap),
        status: 409,
    });
    assert.equal(result.code, "TRIP_VEHICLE_TIME_CONFLICT");
    result = await swagger("post", "/api/bus-trips", {
        body: { ...body(overlap), vehicleId: alternate.id },
        status: 409,
    });
    assert.equal(result.code, "TRIP_DRIVER_TIME_CONFLICT");
    result = await swagger("post", "/api/bus-trips", {
        body: {
            ...body(overlap),
            vehicleId: alternate.id,
            driverId: secondDriver.id,
        },
        status: 201,
    });
    assert.equal(result.dataVersion, 1);
    passed(
        "e2e",
        "Recorded live Swagger vehicle conflict, driver conflict, and successful resource correction",
    );

    // Exercise the actual web edit form: conflict keeps the dialog and values;
    // correcting the time succeeds and closes it, with exactly one version bump.
    await navigate(
        webOrigin + "/admin/trips",
        "document.body.innerText.includes('Chuẩn bị chuyến') && !!document.querySelector('tbody tr')",
    );
    await browser.wait(
        "Array.from(document.querySelectorAll('tbody tr')).some(row => row.innerText.includes('07:30'))",
    );
    await browser.evaluate(
        "Array.from(document.querySelectorAll('tbody tr')).find(row => row.innerText.includes('07:30')).querySelectorAll('button')[1].click()",
    );
    await browser.wait(
        "!!document.querySelector('[role=dialog] input[type=time]')",
    );
    await browser.evaluate(
        fillExpression("[role=dialog] input[type=time]", "07:20:00"),
    );
    await browser.evaluate(
        "document.querySelector('[role=dialog] button[type=submit]').click()",
    );
    await browser.wait(
        "document.body.innerText.includes('Xe đã được phân công cho chuyến trùng giờ')",
    );
    assert(
        await browser.evaluate(
            "!!document.querySelector('[role=dialog]') && document.querySelector('[role=dialog] input[type=time]').value.startsWith('07:20')",
        ),
    );
    await delay(1600);
    await capture();
    passed(
        "e2e",
        "Existing trip form displays Vietnamese conflict and retains entered time and dialog",
    );
    await browser.evaluate(
        fillExpression("[role=dialog] input[type=time]", "07:40:00"),
    );
    await browser.evaluate(
        "document.querySelector('[role=dialog] button[type=submit]').click()",
    );
    await browser.wait(
        "!document.querySelector('[role=dialog]') && document.body.innerText.includes('Đã lưu chuyến chuẩn bị')",
    );
    const updated = await api(`/api/bus-trips/${next.id}`, { token });
    assert.equal(updated.dataVersion, 2);
    assert.equal(updated.stops[0].versionNo, 2);
    assert.equal(
        updated.stopHistory.length,
        saved.stopHistory.length + saved.stops.length,
    );
    passed(
        "e2e",
        "Corrected form save succeeds with one version bump and preserved stop history",
    );

    await navigate(
        apiOrigin + "/api/docs/",
        "!!document.querySelector('.opblock')",
    );
    const stillReserved = await swagger("post", "/api/bus-trips", {
        body: body(released),
        status: 409,
    });
    assert.equal(stillReserved.code, "TRIP_VEHICLE_TIME_CONFLICT");
    await swagger("post", "/api/bus-trips/{id}/cancel", {
        params: { id: trip.id },
        body: { expectedDataVersion: 1, reason: "BL091 cancellation release" },
    });
    await swagger("post", "/api/bus-trips/{id}/cancel", {
        params: { id: next.id },
        body: {
            expectedDataVersion: 2,
            reason: "BL091 release adjacent reservation",
        },
    });
    result = await swagger("post", "/api/bus-trips", {
        body: body(released),
        status: 201,
    });
    assert.equal(result.dataVersion, 1);
    passed(
        "e2e",
        "Cancellation releases the reservation and a formerly conflicting trip can be created",
    );
    assert.equal(browser.errors.length, 0, "Unexpected browser runtime error");
    const screenshot = await browser.send("Page.captureScreenshot", {
        format: "png",
    });
    fs.writeFileSync(
        path.join(output, "e2e-final.png"),
        Buffer.from(screenshot.data, "base64"),
    );
    fs.writeFileSync(
        path.join(output, "verified-http-cases.json"),
        JSON.stringify(
            {
                vehicleError,
                driverError,
                adjacent: saved,
                rejectedEdit: rejected,
                correctedEdit: updated,
            },
            null,
            2,
        ),
    );
};
