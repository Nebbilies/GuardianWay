import {
    ACCESS_COOKIE_NAME,
    REFRESH_COOKIE_NAME,
    loginBody,
    refreshBody,
    logoutBody,
    authUserSchema,
    sessionResponseSchema,
    webResponseSchema,
} from "../modules/system/auth";
import {
    schoolBody,
    schoolPatch,
    schoolViewSchema,
    schoolContextSchema,
} from "../modules/system/schools";
import {
    accountBody,
    accountPatch,
    accountQuery,
    accountViewSchema,
    invitationResponseSchema,
} from "../modules/system/accounts";
import { auditQuery, auditSchema } from "../modules/system/audit";
import { policyBody, policySchema } from "../modules/system/school-policies";
import { landingProofSchema } from "../modules/public-reporting";
import {
    studentBody,
    studentPatch,
    studentQuery,
    studentSchema,
    studentDetailSchema,
    guardianSchema,
    cardSchema,
    guardianBody,
    cardBody,
} from "../modules/records/students";
import {
    vehicleBody,
    vehiclePatch,
    vehicleQuery,
    vehicleSchema,
} from "../modules/records/vehicles";
import {
    driverBody,
    driverPatch,
    driverOnboarding,
    driverQuery,
    driverSchema,
} from "../modules/records/drivers";
import {
    stopBody,
    stopPatch,
    stopQuery,
    stopSchema,
} from "../modules/planning/stops";
import {
    registrationApproveBody,
    registrationCreateBody,
    registrationQuery,
    registrationRejectBody,
    registrationSchema,
    linkedStudentsResponseSchema,
    servicePointsResponseSchema,
} from "../modules/planning/service-registrations";
import {
    planBody,
    planApprovalBody,
    planQuery,
    planSchema,
    assignmentBody,
    assignmentQuery,
    assignmentResponse,
    assignmentListResponse,
} from "../modules/planning/route-plans";
import {
    scheduleBody,
    scheduleQuery,
    scheduleSchema,
} from "../modules/planning/schedules";
import {
    tripBody,
    absenceBody,
    absenceResponse,
    absenceDetailViewResponse,
    absenceCoordinatorDetailResponse,
    absenceDecisionBody,
    absenceClarifyBody,
    absenceApproveBody,
    absencePageQuery,
    absenceQueueQuery,
    parentAbsenceRowResponse,
    stopChangeBody,
    stopChangeListQuery,
    stopChangeApproveBody,
    stopChangeRejectBody,
    stopChangeBaseResponse,
    stopChangeDetailResponse,
    stopChangeContextQuery,
    stopChangeContextResponse,
    tripPatch,
    cancelBody,
    driverTripQuery,
    tripSchema,
    tripDetailSchema,
    manifestSchema,
    manifestRegenerationBody,
    manualAttendanceBody,
    manualAttendanceResponse,
    tripCompletionBody,
    reconciliationResponse,
    tripCompletionReceipt,
    tripResultsQuery,
    tripResultsResponse,
    resultStudentsQuery,
    resultStudentsResponse,
    tripResultExamples,
    studentResultExamples,
    tripStartBody,
    driverTripSchema,
    driverTripDetailSchema,
    tripStartResponseSchema,
    gpsPositionBody,
    gpsPositionReceiptSchema,
    tripTrackingQuery,
    tripTrackingDetailQuery,
    tripTrackingListResponse,
    tripTrackingDetailSchema,
} from "../modules/operations/trips";
import { z } from "zod";
import {
    inboxQuery,
    inboxRow,
    pushEndpointBody,
    pushEndpointResponse,
    pushEndpointRevocationBody,
} from "../modules/system/notifications";
import { activationBody, invitationBody } from "../modules/system/accounts";
import {
    listQuerySchema,
    pageResponseSchema,
} from "../http/contracts/pagination";
import { reasonBody } from "../http/normalization";
import { problemSchema } from "../http/contracts/problem";

type Options = {
    body?: z.ZodType;
    query?: z.ZodType;
    status?: number;
    extraStatuses?: number[];
    optionalBody?: boolean;
    note?: string;
    media?: string;
    refreshCookie?: boolean;
    examples?: Record<string, { value: unknown }>;
    fixtureExamples?: Record<string, { value: unknown }>;
};
function jsonSchema(schema: z.ZodType, io: "input" | "output" = "input") {
    // Input view preserves wire formats for normalized codes, plates and query strings.
    const { $schema: dialect, ...json } = z.toJSONSchema(schema, {
        io,
        unrepresentable: "any",
    });
    void dialect;
    return json;
}
export function buildOpenApi() {
    const paths: Record<string, Record<string, unknown>> = {};
    const problem = {
        description:
            "Request failed. See the machine-readable code and traceId.",
        content: {
            "application/json": {
                schema: { $ref: "#/components/schemas/Problem" },
            },
        },
    };
    function group(tag: string, base: string, roles: string[]) {
        return function operation(
            method: string,
            suffix: string,
            summary: string,
            response: z.ZodType,
            options: Options = {},
        ) {
            const path = base + suffix;
            const parameters: Record<string, unknown>[] = Array.from(
                path.matchAll(/\{(\w+)\}/g),
                ([, name]) => ({
                    name,
                    in: "path",
                    required: true,
                    schema: { type: "string", format: "uuid" },
                }),
            );
            if (options.query) {
                const query = jsonSchema(options.query);
                for (const [name, schema] of Object.entries(
                    query.properties ?? {},
                )) {
                    parameters.push({
                        name,
                        in: "query",
                        required: query.required?.includes(name) ?? false,
                        schema,
                    });
                }
            }
            const description = [
                roles.length
                    ? "Access: " + roles.join(" or ") + "."
                    : "Public endpoint.",
                options.note,
                options.fixtureExamples &&
                    "Fixture preview. This endpoint is not implemented yet.",
            ]
                .filter(Boolean)
                .join(" ");
            const success = {
                description: summary,
                content: {
                    [options.media ?? "application/json"]: {
                        schema: jsonSchema(response, "output"),
                        ...((options.examples || options.fixtureExamples) && {
                            examples:
                                options.examples ?? options.fixtureExamples,
                        }),
                    },
                },
            };
            (paths[path] ??= {})[method] = {
                tags: [tag],
                summary,
                description,
                ...(options.fixtureExamples && { "x-fixture-only": true }),
                security: options.refreshCookie
                    ? [{ refreshCookie: [] }, {}]
                    : roles.length
                      ? [{ bearerAuth: [] }, { sessionCookie: [] }]
                      : [],
                parameters,
                ...(options.body && {
                    requestBody: {
                        required: !options.optionalBody,
                        content: {
                            "application/json": {
                                schema: jsonSchema(options.body),
                            },
                        },
                    },
                }),
                responses: {
                    [options.status ?? 200]: success,
                    ...Object.fromEntries(
                        (options.extraStatuses ?? []).map((code) => [
                            code,
                            success,
                        ]),
                    ),
                    ...(path === "/readyz" && {
                        "503": {
                            ...success,
                            description: "Dependency unavailable",
                        },
                    }),
                    default: problem,
                },
            };
        };
    }
    const school = ["SCHOOL_ADMIN"],
        platform = ["PLATFORM_ADMIN"],
        admins = [...school, ...platform];
    const message = z.object({ message: z.string() });
    const auth = group("Authentication", "/api/auth", []);
    for (const mobile of [false, true]) {
        const prefix = mobile ? "/token" : "";
        const name = mobile ? "mobile" : "web";
        const result = mobile ? sessionResponseSchema : webResponseSchema;
        auth("post", prefix + "/login", "Sign in (" + name + ")", result, {
            body: loginBody,
            note: mobile
                ? "Returns access and refresh tokens."
                : "Sets HttpOnly session cookies used by this browser.",
        });
        auth(
            "post",
            prefix + "/refresh",
            "Refresh session (" + name + ")",
            result,
            {
                body: refreshBody,
                optionalBody: !mobile,
                refreshCookie: !mobile,
                note: mobile
                    ? "Supply the mobile refresh token."
                    : "Use the refresh cookie or supply refreshToken in the body.",
            },
        );
        auth("post", prefix + "/logout", "Sign out (" + name + ")", message, {
            body: logoutBody,
            optionalBody: true,
        });
    }
    auth("post", "/setup-password", "Activate an invited account", message, {
        body: activationBody,
    });
    group("Authentication", "/api/auth", ["any signed-in account"])(
        "get",
        "/me",
        "Read current user",
        z.object({ user: authUserSchema }),
    );
    group("Authentication", "/api/auth", admins)(
        "post",
        "/invites",
        "Resend invitation by email",
        invitationResponseSchema,
        { body: invitationBody },
    );
    group("Public reporting", "/api/public", [])(
        "get",
        "/landing-proof",
        "Read landing page statistics",
        landingProofSchema,
        {
            note: "trackingLogsLast24Hours and latestTrackingAt aggregate driver-reported ACCEPTED GPS observations with reported fix accuracy (accuracyMetres present) measured within each tracking session's active window from active schools within the last 24 hours; they reflect submitted driver reports rather than hardware-attested telemetry.",
        },
    );
    const schools = group("Schools", "/api/schools", platform);
    schools("get", "", "List schools", pageResponseSchema(schoolViewSchema), {
        query: listQuerySchema,
    });
    schools("post", "", "Create school", schoolViewSchema, {
        body: schoolBody,
        status: 201,
    });
    schools("patch", "/{id}", "Update school", schoolViewSchema, {
        body: schoolPatch,
    });
    schools("delete", "/{id}", "Delete school", schoolViewSchema);
    schools("post", "/{id}/restore", "Restore school", schoolViewSchema);
    group("Schools", "/api/school-context", ["SCHOOL_ADMIN", "DRIVER"])(
        "get",
        "",
        "Read school context",
        schoolContextSchema,
    );
    group("Audit", "/api/audit-logs", admins)(
        "get",
        "",
        "List audit entries",
        pageResponseSchema(auditSchema),
        { query: auditQuery },
    );
    const policy = group("School policies", "/api/school-policies", school);
    policy("get", "", "List school policies", z.array(policySchema));
    policy("post", "", "Create policy version", policySchema, {
        body: policyBody,
        status: 201,
    });

    function records(
        tag: string,
        base: string,
        roles: string[],
        row: z.ZodType,
        query: z.ZodType,
        body: z.ZodType,
        patch: z.ZodType,
        detail = row,
        created = row,
    ) {
        const op = group(tag, base, roles);
        const page = pageResponseSchema(row);
        op("get", "", "List " + tag.toLowerCase(), page, { query });
        op("get", "/export", "Export " + tag.toLowerCase(), page, { query });
        op("get", "/{id}", "Read record", detail);
        op("post", "", "Create record", created, { body, status: 201 });
        op("patch", "/{id}", "Update record", row, { body: patch });
        op("delete", "/{id}", "Delete record", row);
        op("post", "/{id}/restore", "Restore record", row);
        return op;
    }
    for (const [path, roles] of [
        ["/api/users", school],
        ["/api/schools/{schoolId}/admins", platform],
    ] as const) {
        const op = records(
            "Accounts",
            path,
            roles,
            accountViewSchema,
            accountQuery,
            accountBody,
            accountPatch,
            accountViewSchema,
            invitationResponseSchema,
        );
        op(
            "post",
            "/{id}/invite",
            "Resend account invitation",
            invitationResponseSchema,
        );
    }
    records(
        "Vehicles",
        "/api/buses",
        school,
        vehicleSchema,
        vehicleQuery,
        vehicleBody,
        vehiclePatch,
    );
    records(
        "Stops",
        "/api/bus-stops",
        school,
        stopSchema,
        stopQuery,
        stopBody,
        stopPatch,
    );
    const drivers = records(
        "Drivers",
        "/api/drivers",
        school,
        driverSchema,
        driverQuery,
        driverBody,
        driverPatch,
    );
    drivers(
        "post",
        "/onboarding",
        "Onboard driver",
        invitationResponseSchema.extend({ driver: driverSchema }),
        { body: driverOnboarding, status: 201 },
    );
    const students = records(
        "Students",
        "/api/students",
        school,
        studentSchema,
        studentQuery,
        studentBody,
        studentPatch,
        studentDetailSchema,
    );
    students("post", "/{id}/guardians", "Link guardian", guardianSchema, {
        body: guardianBody,
        status: 201,
    });
    students(
        "post",
        "/{id}/guardians/{linkId}/close",
        "Close guardian link",
        guardianSchema,
        { body: reasonBody },
    );
    students("post", "/{id}/cards", "Assign card", cardSchema, {
        body: cardBody,
        status: 201,
    });
    students("post", "/{id}/cards/{cardId}/revoke", "Revoke card", cardSchema, {
        body: reasonBody,
    });
    function versioned(
        tag: string,
        path: string,
        row: z.ZodType,
        query: z.ZodType,
        body: z.ZodType,
    ) {
        const op = group(tag, path, school);
        op("get", "", "List " + tag.toLowerCase(), pageResponseSchema(row), {
            query,
        });
        op("get", "/{id}", "Read version", row);
        op("post", "", "Create version", row, { body, status: 201 });
        op("put", "/{id}", "Update version", row, { body });
        op("post", "/{id}/versions", "Create revision", row, {
            body,
            status: 201,
        });
        return op;
    }
    const plans = versioned(
        "Route plans",
        "/api/route-plans",
        planSchema,
        planQuery,
        planBody,
    );
    plans("post", "/{id}/approve", "Approve route plan", planSchema, {
        body: planApprovalBody,
    });
    plans(
        "get",
        "/{id}/passenger-assignments",
        "List approved demand and passenger assignments",
        assignmentListResponse,
        {
            query: assignmentQuery,
        },
    );
    plans(
        "put",
        "/{id}/passenger-assignments/{registrationDayId}",
        "Assign, move or remove a planned passenger",
        assignmentResponse,
        {
            body: assignmentBody,
            note: "Use the current assignment ID to confirm a move or removal. For a move, use the destination plan ID in the URL. For removal, use the assignment's planVersionId in the URL and send a null target.",
        },
    );
    const schedules = versioned(
        "Schedules",
        "/api/recurring-schedules",
        scheduleSchema,
        scheduleQuery,
        scheduleBody,
    );
    schedules("post", "/{id}/activate", "Activate schedule", scheduleSchema);
    schedules(
        "post",
        "/{id}/deactivate",
        "Deactivate schedule",
        scheduleSchema,
    );
    const results = group("Trips", "/api/trip-results", [
        "SCHOOL_ADMIN",
        "PARENT",
    ]);
    results("get", "", "Search trip history", tripResultsResponse, {
        examples: tripResultExamples,
        query: tripResultsQuery,
        note: "Supply 1 to 31 inclusive school-local service dates. A parent needs the same tracking grant at planned start and at read time. Totals count visible trips. School coordinators also receive actual assignment segments.",
    });
    results(
        "get",
        "/{tripId}/students",
        "Compare planned and recorded student results",
        resultStudentsResponse,
        {
            examples: studentResultExamples,
            query: resultStudentsQuery,
            note: "Filter by studentId for original movements, scoped revisions, transfers, related vehicle segments, saved closing evidence and absence decisions. A missing boarding alone cannot establish absence. An inaccessible explicit identifier returns 404.",
        },
    );
    const tracking = group("Trips", "/api/trip-tracking", [
        "SCHOOL_ADMIN",
        "PARENT",
    ]);
    const trackingPositionContext =
        "For OPEN trips, vehicle and driver come from the assignment effective at evaluatedAt and are null when none is effective. The latest position identifies the vehicle that recorded it and can remain from an earlier assignment until a new valid fix arrives. Assignment and tracking-session ends are exclusive. COMPLETED and CANCELLED trips report ENDED. When a trip has no eligible fix, latestPosition and ageSeconds are null, and PLANNED and OPEN trips report NO_SIGNAL.";
    tracking(
        "get",
        "",
        "List latest vehicle positions and signal freshness",
        tripTrackingListResponse,
        {
            query: tripTrackingQuery,
            note: `Returns visible trips with their latest received GPS position (ordered by measuredAt DESC so delayed older fixes never displace newer ones), update timestamps, and freshness status (FRESH, STALE, NO_SIGNAL, or ENDED). ${trackingPositionContext} Uses the trip's pinned SchoolPolicyVersion.gpsStaleSeconds (thresholdSource=SCHOOL_POLICY) when set, falling back to GPS_STALE_SECONDS or 120s (thresholdSource=DEMO_DEFAULT). Defaults to OPEN trips when serviceDate and tripId are omitted; filtering by a non-OPEN status requires serviceDate or tripId to bound historical scans. Parents require an active can_track guardian link covering both trip planned start and read time, see only their linked children, and never receive driver identity or assignment IDs. Freshness measures time since measuredAt of the latest eligible GPS fix (not server receipt time) and is not proof that a student is on board. No ETA or proximity alerts are provided.`,
        },
    );
    tracking(
        "get",
        "/{tripId}",
        "Read latest vehicle position, freshness, and planned stops for a trip",
        tripTrackingDetailSchema,
        {
            query: tripTrackingDetailQuery,
            note: `Returns the latest valid GPS fix within the trip's tracking session windows, freshness classification, trip vehicle, ordered planned stops (without ETA), and role-scoped details (driver summary and assignmentId for SCHOOL_ADMIN; linked children and planned stop context for PARENT). ${trackingPositionContext} Retains the last known position during signal loss without fabricating movement. Returns 404 when the trip or student is inaccessible, unlinked, or revoked.`,
        },
    );
    const trips = group("Trips", "/api/bus-trips", school);
    // Agreed BL-091 policy: saved itinerary, half-open windows, no buffer.
    const assignmentAvailabilityNote =
        "Assignment occupancy is [planned start, last current saved stop), with zero turnaround buffer; adjacent trips are allowed. Same-school PLANNED and OPEN trips block both directions; COMPLETED/CANCELLED trips do not. OPEN uses the current actual assignment and saved planned window, not unlimited live overrun. Serializable create/update checks return 409 TRIP_VEHICLE_TIME_CONFLICT (vehicle takes precedence), TRIP_DRIVER_TIME_CONFLICT, or TRIP_ASSIGNMENT_WINDOW_INVALID for invalid saved evidence. Retry exhaustion retains MANIFEST_CONCURRENT_CHANGE. Future start/reassignment writers must use the same transaction-aware availability rule.";
    const tripReads = group("Trips", "/api/bus-trips", [
        "SCHOOL_ADMIN",
        "assigned DRIVER",
    ]);
    tripReads(
        "get",
        "",
        "List trips",
        z.union([
            pageResponseSchema(tripSchema),
            pageResponseSchema(driverTripSchema),
        ]),
        {
            query: driverTripQuery,
            note: "Drivers receive only their own initial/current/final assigned trips, filtered before pagination. Driver queries accept page, limit, sort, serviceDate, direction, and status; ownership overrides are rejected.",
        },
    );
    tripReads(
        "get",
        "/{id}",
        "Read trip",
        z.union([tripDetailSchema, driverTripDetailSchema]),
        {
            note: "Driver detail includes pinned route/schedule, saved stops, current/final actual resources and the driver's bound tracking session. Reads never refresh passengers.",
        },
    );
    group("Trips", "/api/bus-trips", ["assigned DRIVER"])(
        "post",
        "/{id}/start",
        "Start assigned trip",
        tripStartResponseSchema,
        {
            body: tripStartBody,
            note:
                assignmentAvailabilityNote +
                " Online confirmation only. Atomically refreshes the manifest, creates one actual assignment and phone tracking session, then opens the trip. Requires expectedDataVersion and an opaque sourceDeviceKey (1–200 characters). An unchanged manifest adds one version; a changed or first-prepared manifest adds its preparation version and the start version. Empty prepared lists are valid. Repeated/cancelled starts return TRIP_NOT_PLANNED; stale versions return TRIP_VERSION_CONFLICT. Invalid saved resources/history return TRIP_START_CONTEXT_INVALID. Resolve a lost response through driver detail; repeating start cannot replace the device. No GPS, attendance or school departure is recorded. No additional early/late window is imposed.",
        },
    );
    group("Trips", "/api/bus-trips", ["assigned DRIVER"])(
        "post",
        "/{id}/attendance/manual",
        "Record manual boarding or alighting",
        manualAttendanceResponse,
        {
            body: manualAttendanceBody,
            note: "On an OPEN trip, use the current passenger row, expected assignment, explicit BOARD or ALIGHT, reason and observation time (offset required, millisecond precision or coarser). Optional tripStopId identifies the confirmed trip stop. Generate one UUID operationKey per action. Repeat the identical request after a lost response to recover the original event and current status. Reuse with different inputs returns ATTENDANCE_OPERATION_CONFLICT. A new event advances the trip version once.",
        },
    );
    group("Trips", "/api/bus-trips", ["assigned DRIVER"])(
        "post",
        "/{id}/gps-positions",
        "Ingest an online GPS position sample for an open trip",
        gpsPositionReceiptSchema,
        {
            body: gpsPositionBody,
            status: 201,
            extraStatuses: [200],
            note: "Online single-sample ingestion only (no offline backfill). Requires the assigned driver's active TrackingSession ID and sourceDeviceKey from trip start/detail, a globally unique phone-generated UUID measurementId, finite coordinates, optional non-negative accuracyMetres, and ISO measuredAt with at most millisecond precision. Returns 201 on first persistence and 200 (replayed=true) on exact retry with the same measurementId and payload within the authorized trip. Reusing measurementId with a different payload (including a different measuredAt) or across trips/schools returns 409 GPS_MEASUREMENT_CONFLICT without exposing foreign receipts. Non-OPEN trips return 409 TRIP_NOT_OPEN; closed, expired, or mismatched tracking sources return 409 GPS_TRACKING_SOURCE_INVALID; timestamps outside the active session window or future skew return 409 GPS_TIME_INVALID. Does not increment trip dataVersion.",
        },
    );
    tripReads(
        "get",
        "/{id}/reconciliation",
        "Review boarding and alighting before the vehicle check",
        reconciliationResponse,
        {
            note: "OPEN returns all students with attendance evidence, outstanding boardings, review cases and actual vehicles to inspect. COMPLETED returns the saved receipt. This read never records a check.",
        },
    );
    group("Trips", "/api/bus-trips", ["assigned DRIVER"])(
        "post",
        "/{id}/complete",
        "Confirm vehicle inspection and complete the trip",
        tripCompletionReceipt,
        {
            body: tripCompletionBody,
            note: "Inspect every displayed vehicle, then send the reviewed version, assignment and explicit true confirmation. TRIP_STUDENTS_ON_BOARD or TRIP_RECONCILIATION_REQUIRED keeps the trip open. Refresh on TRIP_VERSION_CONFLICT. A successful close ends tracking. Recover a lost response from reconciliation instead of repeating the command.",
        },
    );
    trips("post", "", "Prepare trip", tripDetailSchema, {
        body: tripBody,
        status: 201,
        note: assignmentAvailabilityNote,
    });
    trips("patch", "/{id}", "Update trip", tripDetailSchema, {
        body: tripPatch,
        note:
            assignmentAvailabilityNote +
            " Omitted resources retain their saved values and are rechecked. State/version guards precede availability checks; duplicate creation retains TRIP_ALREADY_EXISTS.",
    });
    trips("post", "/{id}/cancel", "Cancel trip", tripDetailSchema, {
        body: cancelBody,
        note: "For a trip carrying students moved by BL-012, cancellation restores each student to an eligible prepared trip in the same transaction. Returns 409 STOP_CHANGE_RECOVERY_UNAVAILABLE if any student cannot be restored within capacity.",
    });
    const registrations = group(
        "Service registrations",
        "/api/service-registrations",
        ["SCHOOL_ADMIN", "PARENT"],
    );
    group("Absence requests", "/api/absence-requests", ["PARENT"])(
        "post",
        "",
        "Report pre-trip absence",
        absenceResponse,
        {
            body: absenceBody,
            status: 201,
            note: "Requires an active guardian link with request permission and ABSENCE_SUBMISSIONS_ENABLED=true after compatible trip-start handling is deployed; disabled submissions return 503. Before start applies immediately; an open trip creates PENDING_COORDINATOR without changing passengers or attendance. Retries recover the saved request even after cancellation, without notifying twice. Without tripId, an existing request for this student/date/direction is returned before resolving service. To deliberately report against a replacement, supply its tripId and retain it on retries. Cancelled trips reject new requests.",
        },
    );
    group("Absence requests", "/api/absence-requests", ["PARENT"])(
        "get",
        "",
        "List your absence requests",
        pageResponseSchema(parentAbsenceRowResponse),
        {
            query: absencePageQuery,
            note: "Returns requests submitted by the caller for students they are still linked to, newest first.",
        },
    );
    group("Absence requests", "/api/absence-requests", ["SCHOOL_ADMIN"])(
        "get",
        "/pending",
        "List late absences awaiting coordinator review",
        pageResponseSchema(absenceCoordinatorDetailResponse),
        {
            query: absenceQueueQuery,
            note: "Returns open PENDING_COORDINATOR and NEEDS_CLARIFICATION requests enriched with live trip, passenger, attendance and cross-trip boarding evidence. Never gated by ABSENCE_SUBMISSIONS_ENABLED.",
        },
    );
    group("Absence requests", "/api/absence-requests", [
        "SCHOOL_ADMIN",
        "PARENT",
    ])(
        "get",
        "/{id}",
        "Read absence request outcome",
        absenceDetailViewResponse,
        {
            note: "Parents must retain an active link to the student and receive only their child's request fields. School coordinators also receive processedBy and live decision context. Reading a request never processes it.",
        },
    );
    group("Absence requests", "/api/absence-requests", ["SCHOOL_ADMIN"])(
        "post",
        "/{id}/approve",
        "Approve and apply a late absence request",
        absenceCoordinatorDetailResponse,
        {
            body: absenceApproveBody,
            note: "Requires ABSENCE_DECISIONS_ENABLED=true (503 when disabled). Submit the current expectedTripDataVersion and expectedProcessedAt (null for the first decision), with explicit verification that the student has not boarded and the vehicle has not passed the service cutoff. Use the coordinator context's requiredServiceMilestone: BEFORE_PICKUP_STOP for pickup or BEFORE_SCHOOL_DEPARTURE for dropoff. canApprove means no recorded evidence blocks approval; coordinator verification is still required. If verification is incomplete, use clarify. Wrong-direction verification returns 409 ABSENCE_VERIFICATION_MISMATCH. Recorded passage returns 409 ABSENCE_SERVICE_MILESTONE_PASSED. Stale versions return 409 TRIP_VERSION_CONFLICT or ABSENCE_VERSION_CONFLICT; finalized requests return ABSENCE_ALREADY_DECIDED. The operation preserves recorded attendance and atomically versions the passenger, records verification in audit, and notifies authorized recipients. Driver Manual Attendance can still record actual observations after an approval.",
        },
    );
    group("Absence requests", "/api/absence-requests", ["SCHOOL_ADMIN"])(
        "post",
        "/{id}/reject",
        "Decline a late absence request",
        absenceCoordinatorDetailResponse,
        {
            body: absenceDecisionBody,
            note: "Requires ABSENCE_DECISIONS_ENABLED=true (disabled decisions return 503) and expectedProcessedAt (null for PENDING_COORDINATOR or the current processedAt timestamp for NEEDS_CLARIFICATION). Returns 409 ABSENCE_VERSION_CONFLICT while open if another coordinator updated the request, or 409 ABSENCE_ALREADY_DECIDED once finalized. Records REJECTED with coordinator identity, timestamp, and rationale without mutating TripPassenger, AttendanceEvent, or TripReconciliation. Allowed on OPEN, COMPLETED, and CANCELLED trips (including when the student already boarded).",
        },
    );
    group("Absence requests", "/api/absence-requests", ["SCHOOL_ADMIN"])(
        "post",
        "/{id}/clarify",
        "Hold a late absence request for clarification",
        absenceCoordinatorDetailResponse,
        {
            body: absenceClarifyBody,
            note: "Requires ABSENCE_DECISIONS_ENABLED=true (disabled decisions return 503) and expectedProcessedAt (null for initial clarification or the current processedAt timestamp to replace an existing clarification). While the request remains open for coordinator processing, a stale expectedProcessedAt returns 409 ABSENCE_VERSION_CONFLICT without overwriting a newer clarification or duplicating notifications. Once a coordinator has approved or rejected the request, clarify returns 409 ABSENCE_ALREADY_DECIDED without overwriting the terminal decision. In either 409 case, reload GET /api/absence-requests/{id} to inspect the saved outcome.",
        },
    );
    group("Stop-change requests", "/api/stop-change-requests", ["PARENT"])(
        "get",
        "/context",
        "Read the current stop before requesting a stop change",
        stopChangeContextResponse,
        { query: stopChangeContextQuery },
    );
    group("Stop-change requests", "/api/stop-change-requests", ["PARENT"])(
        "post",
        "",
        "Submit a stop-change request",
        stopChangeBaseResponse,
        {
            body: stopChangeBody,
            status: 201,
            extraStatuses: [200],
            note: "Requires an active guardian link with request permission and an active direction-compatible SERVICE_POINT stop on a prepared PLANNED trip (not yet started and not absent). Stores PENDING without mutating TripPassenger or TripStop until coordinator approval. Send a new requestId UUID for each submission and reuse it with identical input on retries. The original submitter receives the saved request with 200 even after approval or rejection. Reusing an ID with different input returns 409 STOP_CHANGE_REQUEST_ID_CONFLICT. Requests without a requestId retain pending-only replay. Conflicting pending requests return 409 STOP_CHANGE_ALREADY_PENDING. Active service points can be listed via GET /api/service-registrations/service-points.",
        },
    );
    group("Stop-change requests", "/api/stop-change-requests", [
        "SCHOOL_ADMIN",
        "PARENT",
    ])(
        "get",
        "",
        "List stop-change requests",
        pageResponseSchema(stopChangeDetailResponse),
        {
            query: stopChangeListQuery,
            note: "Parents see requests only for students they remain actively linked to (without coordinator internals). School coordinators see the school-wide queue with live serviceability hints and candidate planned trips serving the requested stop.",
        },
    );
    group("Stop-change requests", "/api/stop-change-requests", [
        "SCHOOL_ADMIN",
        "PARENT",
    ])(
        "get",
        "/{id}",
        "Read stop-change request detail",
        stopChangeDetailResponse,
        {
            note: "Cache-Control: no-store. Parents must retain an active guardian link and do not receive internal coordinator serviceability fields. Coordinators receive live trip context, current stop, stopAlreadyOnTrip, canApprove, blockingReason, and candidateTrips.",
        },
    );
    group("Stop-change requests", "/api/stop-change-requests", [
        "SCHOOL_ADMIN",
    ])(
        "post",
        "/{id}/approve",
        "Approve and apply a stop-change request",
        stopChangeDetailResponse,
        {
            body: stopChangeApproveBody,
            note: "Requires STOP_CHANGE_APPROVALS_ENABLED=true after every backend instance serving trip start, manifest regeneration, cancellation, and absence traffic is running BL-012 or later (disabled approvals return 503). Atomically applies a PENDING stop-change request on a prepared PLANNED trip (never mutating other dates, directions, students, or PlannedPassenger rows). Rebinds TripPassenger directly when the requested stop is already an active TripStop on the trip; otherwise requires either targetTripId (moving the student to another PLANNED same-date/direction trip with capacity validation) or newTripStop (inserting an ad-hoc TripStop subject to school endpoint ordering, operating policy, and vehicle/driver availability). Send the reviewed candidate's dataVersion as expectedTargetTripDataVersion with targetTripId. A changed receiving trip version returns 409 TRIP_VERSION_CONFLICT. Cancelling a receiving trip releases its takeover so the source trip can recover the student via regeneration or start. Do not route either source or receiving trips to pre-BL-012 handlers after an approval has committed. Rejects already-reviewed requests with 409 STOP_CHANGE_ALREADY_REVIEWED.",
        },
    );
    group("Stop-change requests", "/api/stop-change-requests", [
        "SCHOOL_ADMIN",
    ])(
        "post",
        "/{id}/reject",
        "Reject a stop-change request",
        stopChangeDetailResponse,
        {
            body: stopChangeRejectBody,
            note: "Declines a PENDING stop-change request with a required reviewNote while preserving the student's existing stop, trip stops, and trip dataVersion unchanged. Allowed even if the trip has since started, completed, or been cancelled so coordinators can clear stale pending items.",
        },
    );
    const notifications = group("Notifications", "/api/notifications", [
        "SCHOOL_ADMIN",
        "DRIVER",
        "PARENT",
    ]);
    notifications(
        "get",
        "",
        "Read your notification inbox",
        pageResponseSchema(inboxRow),
        {
            query: inboxQuery,
            note: "Only the recipient can read the item, subject to current school, student and trip permissions.",
        },
    );
    notifications(
        "post",
        "/{id}/read",
        "Mark your notification as read",
        z.object({ id: z.uuid(), readAt: z.date() }),
        {
            note: "This records reading only; it never processes an absence request.",
        },
    );
    notifications(
        "post",
        "/push-endpoints",
        "Register your Expo push device",
        pushEndpointResponse,
        {
            body: pushEndpointBody,
            status: 201,
            note: "Requires configured token encryption, a stable installation deviceKey, a secret installationSecret (32 cryptographically random bytes encoded as 64 lowercase hex characters) and a persisted installationVersion. Persist all three securely across token changes, revocation and account switches. Increment the version for each new registration intent; retries reuse the same body. An unchanged device/token retains its endpoint ID and registration time. An incorrect secret, older versions, changed inputs at the same version, or a different deviceKey for any active token (including legacy tokens) return PUSH_INSTALLATION_STALE (409); discard stale work. Legacy installations without a secret can bootstrap only under the original account and school with the original key and token, before rotation or account switching. Subsequent rotation and handoff require the installation secret, without the old token. A newer authorized version retires former installation endpoints across accounts and schools. Tokens are encrypted at rest; installation secrets are hashed. Neither is returned.",
        },
    );
    notifications(
        "delete",
        "/push-endpoints/{id}",
        "Revoke your push device",
        z.object({ message: z.string() }),
        {
            body: pushEndpointRevocationBody,
            note: "Before logout, persist an installationVersion greater than every registration or revocation intent already issued, stop issuing registrations for the old account, and submit that version here. The named endpoint may have been replaced by same-account token rotation; this retires its installation's current endpoints for the caller and preserves the revocation version as a barrier. Identical revocation retries succeed. Registrations at or below that version return PUSH_INSTALLATION_STALE (409). A later deliberate login or account handoff must use a still newer persisted version and the installation secret. An endpoint belonging to a former owner cannot revoke the new owner's installation.",
        },
    );
    registrations(
        "get",
        "",
        "List service registrations",
        pageResponseSchema(registrationSchema),
        {
            query: registrationQuery,
            note: "Parents see registrations for their actively linked students.",
        },
    );
    registrations(
        "get",
        "/{id}",
        "Get service registration",
        registrationSchema,
        {
            note: "Parents may only read registrations for their actively linked students.",
        },
    );
    const parentRegistrations = group(
        "Service registrations",
        "/api/service-registrations",
        ["PARENT"],
    );
    parentRegistrations(
        "get",
        "/students",
        "List parent's actively linked students",
        linkedStudentsResponseSchema,
    );
    parentRegistrations(
        "get",
        "/service-points",
        "List active service points for parent's school",
        servicePointsResponseSchema,
    );
    parentRegistrations(
        "post",
        "",
        "Submit a service registration",
        registrationSchema,
        {
            body: registrationCreateBody,
            status: 201,
            note: "Requires an active guardian link with canRequest permission.",
        },
    );
    const adminRegistrations = group(
        "Service registrations",
        "/api/service-registrations",
        ["SCHOOL_ADMIN"],
    );
    adminRegistrations(
        "post",
        "/{id}/approve",
        "Approve a service registration and assign stops",
        registrationSchema,
        {
            body: registrationApproveBody,
            note: "Assigns an active direction-compatible service point to every day and blocks overlaps with already approved days.",
        },
    );
    adminRegistrations(
        "post",
        "/{id}/reject",
        "Reject a service registration",
        registrationSchema,
        {
            body: registrationRejectBody,
            note: "Requires a non-empty rejection reason.",
        },
    );
    group("Trips", "/api/bus-trips", ["SCHOOL_ADMIN", "assigned DRIVER"])(
        "get",
        "/{id}/passengers",
        "Read saved trip passenger manifest",
        manifestSchema,
        {
            note: "Saved snapshot, including prepared empty manifests. Drivers must be assigned to this trip. Reading never regenerates membership. Each passenger has chronological attendance and an attendanceStatus derived from recorded movements. REVIEW_REQUIRED indicates unresolved evidence. Roster disposition is independent of attendance. lateAbsenceApproved is true only for an ABSENT_APPROVED passenger version created after trip.startedAt, letting Driver Mobile offer an explicit actual-boarding action without restoring planned pickup or allowing boarding on pre-trip absences.",
        },
    );
    group("Trips", "/api/bus-trips", ["SCHOOL_ADMIN"])(
        "post",
        "/{id}/passengers/regenerate",
        "Regenerate a planned trip passenger manifest",
        manifestSchema,
        {
            body: manifestRegenerationBody,
            note: "Requires the current expectedDataVersion. Unchanged prepared manifests preserve IDs, timestamps and version. Set preserveAppliedAbsences=true for explicit dispatch reconciliation that retains applied absence decisions and history. Started trips, attendance, stop changes and other operational evidence still block regeneration.",
        },
    );
    const ops = group("Service", "", []);
    ops("get", "/", "Service greeting", z.string(), { media: "text/html" });
    ops(
        "get",
        "/healthz",
        "Check liveness",
        z.object({ status: z.literal("ok") }),
    );
    const check = z.enum(["ok", "fail"]);
    ops(
        "get",
        "/readyz",
        "Check readiness",
        z.object({
            status: check,
            checks: z.object({
                db: check,
                redis: z.enum(["ok", "fail", "disabled"]),
            }),
        }),
    );
    ops("get", "/metrics", "Read internal Prometheus metrics", z.string(), {
        media: "text/plain",
        note: "Direct backend access only.",
    });
    return {
        openapi: "3.1.0",
        info: {
            title: "GuardianWay API",
            version: "1.0.0",
            description:
                "Sign in with web login to use same-origin session cookies, or enter a mobile access token under Authorize.",
        },
        servers: [{ url: "/" }],
        paths,
        components: {
            schemas: { Problem: jsonSchema(problemSchema, "output") },
            securitySchemes: {
                bearerAuth: {
                    type: "http",
                    scheme: "bearer",
                    bearerFormat: "JWT",
                },
                sessionCookie: {
                    type: "apiKey",
                    in: "cookie",
                    name: ACCESS_COOKIE_NAME,
                },
                refreshCookie: {
                    type: "apiKey",
                    in: "cookie",
                    name: REFRESH_COOKIE_NAME,
                },
            },
        },
    };
}
