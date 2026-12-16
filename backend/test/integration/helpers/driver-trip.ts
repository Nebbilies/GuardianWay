import request from "supertest";
import prisma from "../../../src/config/prisma";
import type { Express } from "express";
import { type Fixture, TEST_PASSWORD } from "../fixtures";
import bcrypt from "bcrypt";
import { loginAs } from "./login";
import { planSchema } from "../../../src/modules/planning/route-plans";
import { scheduleSchema } from "../../../src/modules/planning/schedules";
import { registrationSchema } from "../../../src/modules/planning/service-registrations";

// Build approved demand, dated assignment, schedule and manifest through real APIs.
export async function buildDriverTrip(
    app: Express,
    fx: Fixture,
    admin: string[],
    parent: string[],
    options: {
        direction?: "PICKUP" | "DROPOFF";
        count?: number;
        create?: boolean;
        siblingRoute?: boolean;
    } = {},
) {
    const serviceDate = "2026-09-08";
    const post = (url: string, body: object, status = 201) =>
        request(app).post(url).set("Cookie", admin).send(body).expect(status);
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
                        {
                            serviceDate,
                            direction,
                            requestedStopId: fx.stopA.id,
                        },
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
                                    registrationDayId:
                                        submitted.body.days[0].id,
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
                    plannedStartTime:
                        direction === "PICKUP" ? "06:45" : "15:00",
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
    return build(options);
}

export async function replacementDriver(app: Express, schoolId: string) {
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
