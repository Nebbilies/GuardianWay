import { z } from "zod";
import {
    listQuerySchema,
    pageResponseSchema,
    pageResult,
    type ListQuery,
} from "../../../http/contracts/pagination";
import { instant, localDate } from "../../../http/contracts/values";
import { direction } from "../../../http/normalization";
import { localDateSchema } from "../../../utils/school-time";
import { attendanceStatus } from "./attendance.responses";

const id = z.uuid();
export const resultStudentsQuery = listQuerySchema
    .pick({ page: true, limit: true })
    .extend({ studentId: id.toLowerCase().optional() })
    .strict();
export const tripResultsQuery = resultStudentsQuery
    .extend({
        tripId: id.toLowerCase().optional(),
        direction: direction.optional(),
        dateFrom: localDateSchema,
        dateTo: localDateSchema,
    })
    .refine(({ dateFrom, dateTo }) => {
        const days = (Date.parse(dateTo) - Date.parse(dateFrom)) / 86_400_000;
        return days >= 0 && days < 31;
    }, "Select between 1 and 31 inclusive service dates");

const closeCheck = z.strictObject({
    evaluatedAt: instant,
    vehicleCheckedAt: instant,
});
const segment = z.strictObject({
    id,
    vehicleId: id,
    vehicleCode: z.string().nullable(),
    driverName: z.string().nullable(),
    driverId: id
        .nullable()
        .describe("Actual driver ID for coordinators. Null for parents."),
    effectiveFrom: instant,
    effectiveTo: instant.nullable(),
});
const evidenceSegment = segment.extend({ tripId: id }).strict();
export const resultTrip = z.strictObject({
    id,
    serviceDate: localDate,
    direction,
    status: z.enum(["PLANNED", "OPEN", "CANCELLED", "COMPLETED"]),
    plannedStartAt: instant,
    plannedVehicleId: id.nullable(),
    plannedVehicleCode: z.string().nullable(),
    startedAt: instant.nullable(),
    completedAt: instant.nullable(),
    cancelledAt: instant.nullable(),
    manifestPreparedAt: instant.nullable(),
    closeCheck: closeCheck.nullable(),
    assignments: z.array(segment).nullable(),
});
const stop = z.strictObject({
    tripStopId: id,
    name: z.string().nullable(),
    plannedAt: instant,
    version: z.number().int(),
});
const plan = z.strictObject({
    passengerId: id,
    version: z.number().int(),
    stop,
});
const observation = z.strictObject({
    kind: z.enum(["BOARD", "ALIGHT"]).nullable(),
    occurredAt: instant,
    assignmentId: id.nullable(),
    stop: stop.nullable(),
});
const revision = z.strictObject({
    id,
    revisionNo: z.number().int(),
    action: z.enum(["REPLACE", "VOID", "UNKNOWN"]),
    recordedAt: instant,
    replacement: observation.nullable(),
});
const movement = z.strictObject({
    eventId: id.nullable(),
    original: observation.nullable(),
    originalMethod: z.string().nullable(),
    recordedAt: instant.nullable(),
    outsideManifest: z.boolean().nullable(),
    passenger: plan.nullable(),
    effect: z.enum(["RECORDED", "REPLACED", "REMOVED", "REVIEW_REQUIRED"]),
    revisions: z.array(revision),
});
export const disposition = z.enum([
    "NONE",
    "ABSENT_APPROVED",
    "ABSENT_CONFIRMED",
    "VERIFICATION_PENDING",
    "REVIEW_REQUIRED",
]);
export const resultStudent = z.strictObject({
    student: z.strictObject({ id, name: z.string(), code: z.string() }),
    plan: plan.nullable(),
    hasOutsideManifestObservation: z
        .boolean()
        .describe(
            "Whether an original observation for this student was outside the roster, including observations later revised or voided.",
        ),
    attendanceStatus,
    disposition,
    updatedAt: instant.nullable(),
    evidence: z
        .strictObject({
            movements: z.array(movement),
            transfers: z.array(
                z.strictObject({
                    id,
                    occurredAt: instant,
                    fromAssignmentId: id.nullable(),
                    toAssignmentId: id.nullable(),
                }),
            ),
            assignments: z.array(evidenceSegment),
            absence: z.strictObject({ id, appliedAt: instant }).nullable(),
            resolutions: z.array(
                z.strictObject({
                    id,
                    status: disposition,
                    openedAt: instant,
                    resolvedAt: instant.nullable(),
                }),
            ),
            closeItem: z
                .strictObject({
                    result: z.enum(["RECONCILED", "REVIEW_REQUIRED"]),
                    evaluatedAt: instant,
                    eventIds: z.array(id),
                    revisionIds: z.array(id),
                    transferIds: z.array(id),
                })
                .nullable(),
        })
        .nullable(),
});
export function resultPage<T>(
    data: T[],
    total: number,
    query: Pick<ListQuery, "page" | "limit">,
    schoolTimezone: string,
) {
    const page = pageResult(data, total, query);
    return { ...page, metadata: { ...page.metadata, schoolTimezone } };
}
function resultPageSchema<T extends z.ZodType>(row: T) {
    const page = pageResponseSchema(row);
    return page
        .extend({
            metadata: page.shape.metadata.extend({
                schoolTimezone: z.string(),
            }),
        })
        .strict();
}
export const tripResultsResponse = resultPageSchema(resultTrip);
export const resultStudentsResponse = resultPageSchema(resultStudent);
export type TripResultsQuery = z.infer<typeof tripResultsQuery>;
export type ResultStudentsQuery = z.infer<typeof resultStudentsQuery>;
export type ResultStudent = z.infer<typeof resultStudent>;
