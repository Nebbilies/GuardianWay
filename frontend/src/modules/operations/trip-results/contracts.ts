import { z } from "zod";
import { buildQuery } from "@/lib/api-client";
import {
    callApi,
    instant,
    localDate,
    metadataSchema,
} from "@/lib/http/contracts";

const id = z.uuid();
const direction = z.enum(["PICKUP", "DROPOFF"]);
const attendance = z.enum([
    "NOT_BOARDED",
    "ON_BOARD",
    "ALIGHTED",
    "REVIEW_REQUIRED",
]);
const disposition = z.enum([
    "NONE",
    "ABSENT_APPROVED",
    "ABSENT_CONFIRMED",
    "VERIFICATION_PENDING",
    "REVIEW_REQUIRED",
]);
const assignment = z.object({
    id,
    vehicleCode: z.string().nullable(),
    driverName: z.string().nullable(),
    effectiveFrom: instant,
    effectiveTo: instant.nullable(),
});
const trip = z.object({
    id,
    serviceDate: localDate,
    direction,
    status: z.enum(["PLANNED", "OPEN", "COMPLETED", "CANCELLED"]),
    plannedStartAt: instant,
    plannedVehicleCode: z.string().nullable(),
    startedAt: instant.nullable(),
    completedAt: instant.nullable(),
    cancelledAt: instant.nullable(),
    manifestPreparedAt: instant.nullable(),
    closeCheck: z
        .object({ evaluatedAt: instant, vehicleCheckedAt: instant })
        .nullable(),
    assignments: z.array(assignment).nullable(),
});
const stop = z.object({ name: z.string().nullable(), plannedAt: instant });
const plan = z.object({ stop });
const observation = z.object({
    kind: z.enum(["BOARD", "ALIGHT"]).nullable(),
    occurredAt: instant,
    stop: stop.nullable(),
    assignmentId: id.nullable(),
});
const pupil = z.object({
    student: z.object({ id, name: z.string(), code: z.string() }),
    plan: plan.nullable(),
    attendanceStatus: attendance,
    disposition,
    hasOutsideManifestObservation: z.boolean(),
    updatedAt: instant.nullable(),
    evidence: z
        .object({
            movements: z.array(
                z.object({
                    eventId: id.nullable(),
                    original: observation.nullable(),
                    originalMethod: z.string().nullable(),
                    recordedAt: instant.nullable(),
                    effect: z.enum([
                        "RECORDED",
                        "REPLACED",
                        "REMOVED",
                        "REVIEW_REQUIRED",
                    ]),
                    revisions: z.array(
                        z.object({
                            id,
                            action: z.enum(["REPLACE", "VOID", "UNKNOWN"]),
                            recordedAt: instant,
                            replacement: observation.nullable(),
                        }),
                    ),
                }),
            ),
            assignments: z.array(assignment.extend({ tripId: id })),
            transfers: z.array(
                z.object({
                    id,
                    occurredAt: instant,
                    fromAssignmentId: id.nullable(),
                    toAssignmentId: id.nullable(),
                }),
            ),
            absence: z.object({ appliedAt: instant }).nullable(),
            resolutions: z.array(
                z.object({
                    id,
                    status: disposition,
                    openedAt: instant,
                    resolvedAt: instant.nullable(),
                }),
            ),
            closeItem: z
                .object({
                    result: z.enum(["RECONCILED", "REVIEW_REQUIRED"]),
                    evaluatedAt: instant,
                })
                .nullable(),
        })
        .nullable(),
});
const metadata = metadataSchema.extend({ schoolTimezone: z.string().min(1) });
export const tripsPageSchema = z.object({ data: z.array(trip), metadata });
export const pupilsPageSchema = z.object({ data: z.array(pupil), metadata });
export type TripResult = z.infer<typeof trip>;
export type PupilResult = z.infer<typeof pupil>;
export type ResultFilters = {
    dateFrom: string;
    dateTo: string;
    direction?: z.infer<typeof direction>;
    studentId?: string;
    tripId?: string;
    page?: number;
};
export const isDate = (value: string) => localDate.safeParse(value).success;
export const isId = (value: string) => id.safeParse(value).success;
export function validRange(dateFrom: string, dateTo: string) {
    if (!isDate(dateFrom) || !isDate(dateTo)) return false;
    const days = (Date.parse(dateTo) - Date.parse(dateFrom)) / 86_400_000;
    return days >= 0 && days < 31;
}
function path(
    endpoint: string,
    query: Record<string, string | number | undefined>,
) {
    const encoded = buildQuery(query);
    return endpoint + (encoded ? "?" + encoded : "");
}
export const resultApi = {
    list: (query: ResultFilters) =>
        callApi(
            { method: "GET", path: path("/trip-results", query) },
            tripsPageSchema,
        ),
    pupils: (tripId: string, query: { studentId?: string; page?: number }) =>
        callApi(
            {
                method: "GET",
                path: path(
                    "/trip-results/" + encodeURIComponent(tripId) + "/students",
                    query,
                ),
            },
            pupilsPageSchema,
        ),
};
