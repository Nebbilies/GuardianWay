import {
    resultPage,
    resultStudentsResponse,
    tripResultsResponse,
} from "./trip-results.contracts";

const page = { page: 1, limit: 10 };
const timezone = "Asia/Ho_Chi_Minh";
const start = "2026-09-08T00:00:00.000Z";
const boarded = "2026-09-08T00:06:00.000Z";
const vehicleId = "137a3a84-217a-4190-952f-b4c142d92f2b";
const segment = {
    id: "97263667-afcc-4608-ba61-c44b94113184",
    vehicleId,
    vehicleCode: "BUS-01",
    driverName: "Minh Nguyen",
    driverId: "668a34a0-4348-4ef4-9cc2-4b6a2370ccb8",
    effectiveFrom: start,
    effectiveTo: null,
};
const trip = {
    id: "5c526a14-35df-47b9-9d29-40677c46de3f",
    serviceDate: "2026-09-08",
    direction: "PICKUP",
    status: "OPEN",
    plannedStartAt: start,
    plannedVehicleId: vehicleId,
    plannedVehicleCode: segment.vehicleCode,
    startedAt: start,
    completedAt: null,
    cancelledAt: null,
    manifestPreparedAt: "2026-09-07T10:00:00.000Z",
    closeCheck: null,
};
const plan = {
    passengerId: "6fc52a8e-b445-4a07-af25-99b0f9550099",
    version: 1,
    stop: {
        tripStopId: "70a7d3dd-8af4-424a-8a61-67d1046a49f2",
        name: "Maple Street",
        plannedAt: "2026-09-08T00:05:00.000Z",
        version: 1,
    },
};
const pupil = {
    student: {
        id: "54aa09c6-e083-4f36-858d-d426b774b201",
        code: "DEMO-1",
        name: "Alex",
    },
    plan,
    hasOutsideManifestObservation: false,
    attendanceStatus: "ON_BOARD",
    disposition: "NONE",
    updatedAt: "2026-09-08T00:07:00.000Z",
};

export const tripResultExamples = {
    coordinator: {
        value: tripResultsResponse.parse(
            resultPage(
                [{ ...trip, assignments: [segment] }],
                1,
                page,
                timezone,
            ),
        ),
    },
    parent: {
        value: tripResultsResponse.parse(
            resultPage([{ ...trip, assignments: null }], 1, page, timezone),
        ),
    },
};
export const studentResultExamples = {
    coordinatorRoster: {
        value: resultStudentsResponse.parse(
            resultPage(
                [
                    { ...pupil, evidence: null },
                    {
                        ...pupil,
                        student: {
                            id: "4052c839-25df-4658-80c4-215d13c04ced",
                            code: "DEMO-2",
                            name: "Sam",
                        },
                        plan: {
                            ...plan,
                            passengerId: "49768046-7f3b-433f-b447-164aa932031e",
                        },
                        attendanceStatus: "NOT_BOARDED",
                        updatedAt: trip.manifestPreparedAt,
                        evidence: null,
                    },
                ],
                2,
                page,
                timezone,
            ),
        ),
    },
    parentStudentDetail: {
        value: resultStudentsResponse.parse(
            resultPage(
                [
                    {
                        ...pupil,
                        evidence: {
                            movements: [
                                {
                                    eventId:
                                        "57f30f61-e4b2-4eed-85f2-1642b260901c",
                                    original: {
                                        kind: "BOARD",
                                        occurredAt: boarded,
                                        assignmentId: segment.id,
                                        stop: plan.stop,
                                    },
                                    recordedAt: pupil.updatedAt,
                                    originalMethod: "MANUAL_ONLINE",
                                    outsideManifest: false,
                                    passenger: plan,
                                    effect: "RECORDED",
                                    revisions: [],
                                },
                            ],
                            assignments: [
                                {
                                    ...segment,
                                    driverId: null,
                                    driverName: null,
                                    tripId: trip.id,
                                },
                            ],
                            transfers: [],
                            absence: null,
                            resolutions: [],
                            closeItem: null,
                        },
                    },
                ],
                1,
                page,
                timezone,
            ),
        ),
    },
};
