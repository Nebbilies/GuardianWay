import express from "express";
import request from "supertest";
import { expect, it, vi } from "vitest";
import { loadApp } from "./helpers/login";

it("publishes mounted operations and groups transport fixtures by module", async () => {
    const spy = vi.spyOn(express.application, "use");
    const app = await loadApp();
    const mounts = spy.mock.calls.slice();
    spy.mockRestore();
    const result = await request(app).get("/api/openapi.json").expect(200);
    const spec = result.body;
    expect(spec.openapi).toBe("3.1.0");
    const mounted = [];
    for (const args of mounts) {
        const prefix = args[0];
        if (typeof prefix !== "string" || !prefix.startsWith("/api/")) {
            continue;
        }
        const router = args.at(-1) as unknown as {
            stack?: {
                route?: { path: string; methods: Record<string, boolean> };
            }[];
        };
        for (const layer of router.stack ?? []) {
            if (!layer.route) {
                continue;
            }
            const path = (prefix + layer.route.path)
                .replace(/\/$/, "")
                .replace(/:(\w+)/g, "{$1}");
            for (const method of Object.keys(layer.route.methods)) {
                mounted.push(method + " " + path);
            }
        }
    }
    expect(mounted).toContain("post /api/auth/token/login");
    expect(mounted).toContain("get /api/absence-requests");
    const parentAbsences = spec.paths["/api/absence-requests"].get;
    expect(parentAbsences.description).toContain("Access: PARENT.");
    expect(
        parentAbsences.parameters.map((item: { name: string }) => item.name),
    ).toEqual(["page", "limit"]);
    expect(mounted).toContain("post /api/bus-trips/{id}/start");
    const preview = spec.paths["/api/bus-trips/{id}/reconciliation"].get;
    expect(preview.description).toContain("SCHOOL_ADMIN");
    expect(preview.description).toContain("assigned DRIVER");
    const completion = spec.paths["/api/bus-trips/{id}/complete"].post;
    expect(completion.description).toContain("Access: assigned DRIVER.");
    expect(
        completion.requestBody.content["application/json"].schema.required,
    ).toEqual([
        "expectedDataVersion",
        "expectedAssignmentId",
        "vehicleCheckConfirmed",
    ]);
    expect(
        completion.responses["200"].content["application/json"].schema
            .properties,
    ).toHaveProperty("reconciliation");
    const manual = spec.paths["/api/bus-trips/{id}/attendance/manual"].post;
    expect(manual.description).toContain("Access: assigned DRIVER.");
    expect(
        manual.requestBody.content["application/json"].schema.required,
    ).toEqual(
        expect.arrayContaining([
            "operationKey",
            "tripPassengerId",
            "expectedAssignmentId",
            "eventKind",
            "occurredAt",
            "reason",
        ]),
    );
    expect(
        manual.responses["200"].content["application/json"].schema.properties,
    ).toHaveProperty("attendanceStatus");
    const gpsIngest = spec.paths["/api/bus-trips/{id}/gps-positions"].post;
    expect(gpsIngest.description).toContain("Access: assigned DRIVER.");
    expect(
        gpsIngest.requestBody.content["application/json"].schema.required,
    ).toEqual(
        expect.arrayContaining([
            "measurementId",
            "trackingSessionId",
            "sourceDeviceKey",
            "measuredAt",
            "latitude",
            "longitude",
        ]),
    );
    expect(
        gpsIngest.responses["201"].content["application/json"].schema
            .properties,
    ).toHaveProperty("position");
    expect(
        gpsIngest.responses["200"].content["application/json"].schema
            .properties,
    ).toHaveProperty("replayed");
    expect(mounted).toContain("get /api/trip-tracking");
    expect(mounted).toContain("get /api/trip-tracking/{tripId}");
    const trackingList = spec.paths["/api/trip-tracking"].get;
    expect(trackingList.description).toContain(
        "Access: SCHOOL_ADMIN or PARENT.",
    );
    expect(
        trackingList.parameters.map((item: { name: string }) => item.name),
    ).toEqual(
        expect.arrayContaining([
            "page",
            "limit",
            "serviceDate",
            "direction",
            "status",
            "tripId",
            "studentId",
        ]),
    );
    const trackingDetail = spec.paths["/api/trip-tracking/{tripId}"].get;
    expect(trackingDetail.description).toContain(
        "Access: SCHOOL_ADMIN or PARENT.",
    );
    expect(
        trackingDetail.responses["200"].content["application/json"].schema
            .properties,
    ).toHaveProperty("plannedStops");
    expect(
        trackingDetail.responses["200"].content["application/json"].schema
            .properties,
    ).toHaveProperty("freshness");
    expect(spec.paths["/api/bus-trips/{id}/start"].post.description).toContain(
        "Access: assigned DRIVER.",
    );
    expect(spec.paths["/api/bus-trips"].get.description).toContain(
        "assigned DRIVER",
    );
    expect(
        spec.paths["/api/bus-trips"].get.parameters.map(
            (parameter: { name: string }) => parameter.name,
        ),
    ).not.toContain("deleted");
    const manifestRead = spec.paths["/api/bus-trips/{id}/passengers"].get;
    const passenger =
        manifestRead.responses["200"].content["application/json"].schema
            .properties.passengers.items;
    expect(passenger.required).toContain("attendanceStatus");
    expect(manifestRead["x-fixture-only"]).not.toBe(true);
    expect(manifestRead.tags).toEqual(["Trips"]);
    expect(manifestRead.description).toContain(
        "Access: SCHOOL_ADMIN or assigned DRIVER.",
    );
    expect(
        spec.paths["/api/bus-trips/{id}/passengers/regenerate"].post
            .description,
    ).toContain("Access: SCHOOL_ADMIN.");
    const documented = [];
    expect(
        spec.paths["/api/notifications/push-endpoints/{id}"].delete.requestBody
            .content["application/json"].schema.required,
    ).toEqual(["installationVersion"]);
    for (const [path, item] of Object.entries(spec.paths)) {
        if (!path.startsWith("/api/")) {
            continue;
        }
        for (const method of Object.keys(item as Record<string, unknown>)) {
            documented.push(method + " " + path);
        }
    }
    expect(documented.sort()).toEqual(mounted.sort());
    await request(app)
        .get("/api/docs/")
        .expect(200)
        .expect(/\/api\/docs\/init\.js/);
    await request(app)
        .get("/api/docs/init.js")
        .expect(200)
        .expect(/SwaggerUIBundle/);
    await request(app).get("/api/docs/swagger-ui-bundle.js").expect(200);
    await request(app).get("/healthz").expect(200, { status: "ok" });
});
