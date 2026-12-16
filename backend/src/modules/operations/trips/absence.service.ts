import { z } from "zod";
import { direction } from "../../../http/normalization";
import { localDateSchema } from "../../../utils/school-time";
import { requireParent, type Principal } from "../../../http/principal";
import { ConflictError } from "../../../errors/http-errors";
import { requireGuardianAccess } from "../../records/students";
import { recordAudit, type RequestMetadata } from "../../system/audit";
import {
    manifestTransaction,
    lockManifestTrip,
    manifestChangeInstant,
} from "./manifest.service";
import { absenceRepository as repository } from "./absence.repository";

export const absenceBody = z
    .object({
        studentId: z.uuid(),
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
    status: z.string(),
    appliedAt: z.date().nullable(),
});

export async function submitAbsence(
    actor: Principal,
    input: unknown,
    metadata: RequestMetadata = {},
) {
    const parent = requireParent(actor);
    const data = absenceBody.parse(input);
    const date = new Date(data.serviceDate + "T00:00:00Z");
    return manifestTransaction(async (db) => {
        await requireGuardianAccess(
            parent.schoolId,
            data.studentId,
            parent.accountId,
            { requireRequestPermission: true },
            db,
        );
        const matches = await repository.candidates(
            db,
            parent.schoolId,
            data.studentId,
            date,
            data.direction,
        );
        if (matches.length !== 1)
            throw new ConflictError(
                "No unique prepared trip exists for this student, date and direction",
                "ABSENCE_TRIP_NOT_FOUND",
            );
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
            )
        ).filter((p) => p.tripId === trip.id);
        if (current.length !== 1 || !trip.passengerManifestPreparedAt)
            throw new ConflictError(
                "Passenger manifest changed",
                "MANIFEST_CONCURRENT_CHANGE",
            );
        const passenger = current[0]!;
        if (
            passenger.absenceRequestId &&
            passenger.disposition === "ABSENT_APPROVED"
        ) {
            const existing = await repository.request(
                db,
                parent.schoolId,
                passenger.absenceRequestId,
            );
            if (existing)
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
        if (trip.status !== "PLANNED" || trip.startedAt !== null)
            throw new ConflictError(
                "Trip has started or is unavailable; coordinator handling is required",
                "ABSENCE_TRIP_NOT_PLANNED",
            );
        if (
            passenger.disposition !== "EXPECTED" ||
            passenger.absenceRequestId ||
            passenger.stopChangeRequestId
        )
            throw new ConflictError(
                "Passenger has operational changes",
                "MANIFEST_HAS_OPERATIONAL_CHANGES",
            );
        const at = manifestChangeInstant(
            await repository.history(db, parent.schoolId, trip.id),
        );
        const request = await repository.createRequest(db, {
            schoolId: parent.schoolId,
            registrationDayId: passenger.registrationDayId,
            tripId: trip.id,
            submittedById: parent.accountId,
            submittedAt: at,
            appliedAt: at,
            status: "APPLIED",
            reason: data.reason,
        });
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
        await recordAudit(
            db,
            actor,
            {
                action: "absence.applied",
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
