import { z } from "zod";
import { direction } from "../../../http/normalization";
import { localDateSchema } from "../../../utils/school-time";
import {
    requireParent,
    requireSchoolAdmin,
    requireSchoolRoles,
    type Principal,
} from "../../../http/principal";
import {
    ConflictError,
    NotFoundError,
    ServiceUnavailableError,
} from "../../../errors/http-errors";
import { transaction } from "../../../config/database";
import { pageResult } from "../../../http/contracts/pagination";
import { dateText } from "../../../utils/school-time";
import { publishAbsenceNotification } from "../../system/notifications";
import {
    listLinkedStudentsForParent,
    requireGuardianAccess,
} from "../../records/students";
import { recordAudit, type RequestMetadata } from "../../system/audit";
import {
    manifestTransaction,
    lockManifestTrip,
    manifestChangeInstant,
} from "./manifest.service";
import { absenceRepository as repository } from "./absence.repository";
import { requireTripReader } from "./trip-access.service";

export const absenceBody = z
    .object({
        studentId: z.uuid(),
        tripId: z.uuid().optional(),
        serviceDate: localDateSchema,
        direction,
        reason: z.string().trim().max(1000).optional(),
    })
    .strict();
export const absenceResponse = z.object({
    id: z.uuid(),
    tripId: z.uuid(),
    studentId: z.uuid(),
    serviceDate: localDateSchema,
    direction,
    status: z.enum(["APPLIED", "PENDING_COORDINATOR"]),
    appliedAt: z.date().nullable(),
});
const relatedTripResponse = z.object({
    id: z.uuid(),
    status: z.enum(["PLANNED", "OPEN", "COMPLETED", "CANCELLED"]),
    plannedStartAt: z.date(),
    timezone: z.string(),
});
export const absenceQueueRowResponse = absenceResponse.extend({
    reason: z.string().nullable(),
    submittedAt: z.date(),
});
export const absenceDetailResponse = absenceQueueRowResponse.extend({
    relatedTrip: relatedTripResponse.nullable(),
});
export const parentAbsenceRowResponse = absenceResponse.extend({
    tripId: z.uuid().nullable(),
    studentName: z.string(),
    submittedAt: z.date(),
    relatedTrip: relatedTripResponse.nullable(),
});
export const absencePageQuery = z
    .object({
        page: z.coerce.number().int().min(1).max(100000).default(1),
        limit: z.coerce.number().int().min(1).max(100).default(10),
    })
    .strict();

function presentRelatedTrip(
    row: {
        id: string;
        status: string;
        plannedStartAt: Date;
        schoolIdRef: { timezone: string };
    } | null,
) {
    if (!row) {
        return null;
    }
    return {
        id: row.id,
        status: row.status,
        plannedStartAt: row.plannedStartAt,
        timezone: row.schoolIdRef.timezone,
    };
}

export async function parentAbsences(actor: Principal, query: unknown) {
    const scoped = requireParent(actor);
    const page = absencePageQuery.parse(query);
    return transaction(async (db) => {
        await requireTripReader(db, scoped);
        const students = await listLinkedStudentsForParent(
            scoped.schoolId,
            scoped.accountId,
            new Date(),
            db,
        );
        if (!students.length) {
            return pageResult([], 0, page);
        }
        const names = new Map(students.map(({ id, name }) => [id, name]));
        const { rows, total } = await repository.forParent(
            db,
            scoped.schoolId,
            scoped.accountId,
            [...names.keys()],
            page.page,
            page.limit,
        );
        return pageResult(
            rows.map((row) => {
                const day = row.registrationDayIdRef;
                const { studentId } = day.registrationIdRef;
                return {
                    id: row.id,
                    tripId: row.tripId,
                    studentId,
                    studentName: names.get(studentId)!,
                    serviceDate: dateText(day.serviceDate),
                    direction: day.direction,
                    status: row.status,
                    submittedAt: row.submittedAt,
                    appliedAt: row.appliedAt,
                    relatedTrip: presentRelatedTrip(row.tripIdRef),
                };
            }),
            total,
            page,
        );
    }, "RepeatableRead");
}

export async function absenceQueue(actor: Principal, query: unknown) {
    const scoped = requireSchoolAdmin(actor);
    const { schoolId } = scoped;
    const data = absencePageQuery.parse(query);
    return transaction(async (db) => {
        await requireTripReader(db, scoped);
        const { rows, total } = await repository.queue(
            db,
            schoolId,
            data.page,
            data.limit,
        );
        return pageResult(
            rows.map((row) => ({
                id: row.id,
                tripId: row.tripId,
                studentId: row.registrationDayIdRef.registrationIdRef.studentId,
                serviceDate: dateText(row.registrationDayIdRef.serviceDate),
                direction: row.registrationDayIdRef.direction,
                status: row.status,
                reason: row.reason,
                submittedAt: row.submittedAt,
                appliedAt: row.appliedAt,
            })),
            total,
            data,
        );
    }, "RepeatableRead");
}

export async function readAbsence(actor: Principal, id: string) {
    const scoped = requireSchoolRoles(actor, ["SCHOOL_ADMIN", "PARENT"]);
    const { schoolId } = scoped;
    return transaction(async (db) => {
        await requireTripReader(db, scoped);
        const row = await repository.detail(db, schoolId, id);
        if (!row) {
            throw new NotFoundError("Absence request not found");
        }
        const studentId = row.registrationDayIdRef.registrationIdRef.studentId;
        if (actor.role === "PARENT") {
            await requireGuardianAccess(
                schoolId,
                studentId,
                actor.accountId,
                {},
                db,
            );
        }
        return {
            id: row.id,
            tripId: row.tripId,
            studentId,
            serviceDate: dateText(row.registrationDayIdRef.serviceDate),
            direction: row.registrationDayIdRef.direction,
            status: row.status,
            reason: row.reason,
            submittedAt: row.submittedAt,
            appliedAt: row.appliedAt,
            relatedTrip: presentRelatedTrip(row.tripIdRef),
        };
    }, "RepeatableRead");
}

export async function submitAbsence(
    actor: Principal,
    input: unknown,
    metadata: RequestMetadata = {},
) {
    const parent = requireParent(actor);
    if (process.env.ABSENCE_SUBMISSIONS_ENABLED !== "true") {
        throw new ServiceUnavailableError(
            "Absence submissions are not enabled during this deployment",
        );
    }
    const data = absenceBody.parse(input);
    const date = new Date(data.serviceDate + "T00:00:00Z");
    return manifestTransaction(async (db) => {
        await requireTripReader(db, parent);
        await requireGuardianAccess(
            parent.schoolId,
            data.studentId,
            parent.accountId,
            { requireRequestPermission: true },
            db,
        );
        // Recover a lost response before resolving replacement service. A fresh
        // report for another trip must explicitly name that trip.
        const submitted = await repository.submittedRequest(
            db,
            parent.schoolId,
            data.studentId,
            date,
            data.direction,
            data.tripId,
        );
        if (submitted?.tripId) {
            return {
                id: submitted.id,
                tripId: submitted.tripId,
                studentId: data.studentId,
                serviceDate: data.serviceDate,
                direction: data.direction,
                status: submitted.status,
                appliedAt: submitted.appliedAt,
            };
        }
        const matches = await repository.candidates(
            db,
            parent.schoolId,
            data.studentId,
            date,
            data.direction,
            data.tripId,
        );
        if (matches.length !== 1) {
            throw new ConflictError(
                "No unique prepared trip exists for this student, date and direction",
                "ABSENCE_TRIP_NOT_FOUND",
            );
        }
        const trip = await lockManifestTrip(
            db,
            parent.schoolId,
            matches[0]!.tripId,
        );
        await requireGuardianAccess(
            parent.schoolId,
            data.studentId,
            parent.accountId,
            { requireRequestPermission: true },
            db,
        );
        const current = (
            await repository.candidates(
                db,
                parent.schoolId,
                data.studentId,
                date,
                data.direction,
                data.tripId,
            )
        ).filter((p) => p.tripId === trip.id);
        if (current.length !== 1 || !trip.passengerManifestPreparedAt) {
            throw new ConflictError(
                "Passenger manifest changed",
                "MANIFEST_CONCURRENT_CHANGE",
            );
        }
        const passenger = current[0]!;
        const prior = await repository.activeRequest(
            db,
            parent.schoolId,
            trip.id,
            passenger.registrationDayId,
        );
        if (prior) {
            return {
                id: prior.id,
                tripId: trip.id,
                studentId: data.studentId,
                serviceDate: data.serviceDate,
                direction: data.direction,
                status: prior.status,
                appliedAt: prior.appliedAt,
            };
        }
        if (
            passenger.absenceRequestId &&
            passenger.disposition === "ABSENT_APPROVED"
        ) {
            const existing = await repository.request(
                db,
                parent.schoolId,
                passenger.absenceRequestId,
            );
            if (existing) {
                return {
                    id: existing.id,
                    tripId: trip.id,
                    studentId: data.studentId,
                    serviceDate: data.serviceDate,
                    direction: data.direction,
                    status: existing.status,
                    appliedAt: existing.appliedAt,
                };
            }
        }
        const late = trip.status === "OPEN" && trip.startedAt !== null;
        if (!late && (trip.status !== "PLANNED" || trip.startedAt !== null)) {
            throw new ConflictError(
                "Trip is unavailable for absence reporting",
                "ABSENCE_TRIP_NOT_PLANNED",
            );
        }
        if (
            !late &&
            (passenger.disposition !== "EXPECTED" ||
                passenger.absenceRequestId ||
                passenger.stopChangeRequestId)
        ) {
            throw new ConflictError(
                "Passenger has operational changes",
                "MANIFEST_HAS_OPERATIONAL_CHANGES",
            );
        }
        const at = manifestChangeInstant(
            await repository.history(db, parent.schoolId, trip.id),
        );
        const request = await repository.createRequest(db, {
            schoolId: parent.schoolId,
            registrationDayId: passenger.registrationDayId,
            tripId: trip.id,
            submittedById: parent.accountId,
            submittedAt: at,
            appliedAt: late ? null : at,
            status: late ? "PENDING_COORDINATOR" : "APPLIED",
            reason: data.reason,
        });
        if (!late) {
            await repository.close(db, passenger.id, at);
            await repository.createPassenger(db, {
                schoolId: parent.schoolId,
                tripId: trip.id,
                studentId: passenger.studentId,
                registrationDayId: passenger.registrationDayId,
                plannedPassengerId: passenger.plannedPassengerId,
                tripStopId: passenger.tripStopId,
                versionNo: passenger.versionNo + 1,
                previousPassengerId: passenger.id,
                disposition: "ABSENT_APPROVED",
                absenceRequestId: request.id,
                effectiveFrom: at,
                changedById: parent.accountId,
                changeReason: data.reason,
            });
            await repository.bump(db, trip.id);
        }
        const recipients = await repository.notificationRecipients(
            db,
            parent.schoolId,
            trip.id,
            data.studentId,
            trip.initialDriverId,
            late,
            at,
        );
        await publishAbsenceNotification(db, {
            schoolId: parent.schoolId,
            requestId: request.id,
            tripId: trip.id,
            studentId: data.studentId,
            actorId: parent.accountId,
            at,
            status: late ? "PENDING_COORDINATOR" : "APPLIED",
            accountIds: recipients.map((r) => r.id),
        });
        await recordAudit(
            db,
            actor,
            {
                action: late
                    ? "absence.pending_coordinator"
                    : "absence.applied",
                subjectKind: "ABSENCE_REQUEST",
                subjectReference: request.id,
                after: { tripId: trip.id, studentId: data.studentId },
            },
            metadata,
        );
        return {
            id: request.id,
            tripId: trip.id,
            studentId: data.studentId,
            serviceDate: data.serviceDate,
            direction: data.direction,
            status: request.status,
            appliedAt: request.appliedAt,
        };
    });
}
