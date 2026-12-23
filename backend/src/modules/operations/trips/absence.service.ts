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
import { transaction, type Database } from "../../../config/database";
import { pageResult } from "../../../http/contracts/pagination";
import { dateText } from "../../../utils/school-time";
import { publishAbsenceNotification } from "../../system/notifications";
import {
    listLinkedStudentsForParent,
    requireGuardianAccess,
} from "../../records/students";
import { recordAudit, type RequestMetadata } from "../../system/audit";
import { attendanceRepository } from "./attendance.repository";
import { projectAttendance } from "./attendance.policy";
import {
    manifestTransaction,
    lockManifestTrip,
    manifestChangeInstant,
} from "./manifest.service";
import {
    absenceApproveBody,
    absenceBody,
    absenceClarifyBody,
    absenceDecisionBody,
    absencePageQuery,
    absenceQueueQuery,
} from "./absence.contracts";
import { absenceRepository as repository } from "./absence.repository";
import { requireTripReader } from "./trip-access.service";

export {
    absenceApproveBody,
    absenceBody,
    absenceClarifyBody,
    absenceCoordinatorDetailResponse,
    absenceDecisionBody,
    absenceDetailResponse,
    absenceDetailViewResponse,
    absencePageQuery,
    absenceQueueQuery,
    absenceResponse,
    parentAbsenceRowResponse,
} from "./absence.contracts";

type DetailRow = NonNullable<Awaited<ReturnType<typeof repository.detail>>>;

function stopName(snapshot: unknown) {
    return snapshot &&
        typeof snapshot === "object" &&
        !Array.isArray(snapshot) &&
        typeof (snapshot as Record<string, unknown>).name === "string"
        ? ((snapshot as Record<string, unknown>).name as string)
        : null;
}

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

function evaluateApprovalEligibility(input: {
    status: string;
    trip: {
        status: string;
        startedAt: Date | null;
        completedAt: Date | null;
        cancelledAt: Date | null;
    } | null;
    registrationDayId: string;
    passenger: {
        registrationDayId: string;
        disposition: string;
        absenceRequestId: string | null;
        stopChangeRequestId: string | null;
    } | null;
    attendanceStatus: string;
    otherTripIds: string[];
    hasResolution: boolean;
}) {
    if (
        input.status !== "PENDING_COORDINATOR" &&
        input.status !== "NEEDS_CLARIFICATION"
    ) {
        return "ABSENCE_ALREADY_DECIDED" as const;
    }
    if (
        !input.trip ||
        input.trip.status !== "OPEN" ||
        !input.trip.startedAt ||
        input.trip.completedAt ||
        input.trip.cancelledAt
    ) {
        return "ABSENCE_TRIP_NOT_OPEN" as const;
    }
    if (
        input.attendanceStatus !== "NOT_BOARDED" ||
        input.otherTripIds.length > 0
    ) {
        return "ABSENCE_STUDENT_HAS_ATTENDANCE" as const;
    }
    if (
        !input.passenger ||
        input.passenger.registrationDayId !== input.registrationDayId ||
        input.passenger.disposition !== "EXPECTED" ||
        input.passenger.absenceRequestId !== null ||
        input.passenger.stopChangeRequestId !== null ||
        input.hasResolution
    ) {
        return "MANIFEST_HAS_OPERATIONAL_CHANGES" as const;
    }
    return null;
}

function baseDetail(row: DetailRow) {
    const day = row.registrationDayIdRef;
    const student = day.registrationIdRef.studentIdRef;
    return {
        id: row.id,
        tripId: row.tripId,
        studentId: student.id,
        serviceDate: dateText(day.serviceDate),
        direction: day.direction,
        status: row.status,
        reason: row.reason,
        submittedAt: row.submittedAt,
        appliedAt: row.appliedAt,
        processedAt: row.processedAt,
        resolutionNote: row.resolutionNote,
        relatedTrip: presentRelatedTrip(row.tripIdRef),
    };
}

async function loadDecisionEvidence(
    db: Database,
    schoolId: string,
    row: DetailRow,
) {
    const day = row.registrationDayIdRef;
    const studentId = day.registrationIdRef.studentIdRef.id;
    const tripId = row.tripId;
    if (!tripId) {
        return {
            passenger: null,
            projected: projectAttendance([]),
            otherTripIds: [] as string[],
            hasResolution: false,
        };
    }
    const [passenger, facts, otherTripIds, resolutionCount] = await Promise.all(
        [
            repository.currentPassenger(db, schoolId, tripId, studentId),
            attendanceRepository.history(db, schoolId, tripId, studentId),
            repository.otherTripAttendanceIds(
                db,
                schoolId,
                studentId,
                day.serviceDate,
                day.direction,
                tripId,
            ),
            repository.resolutionCount(db, schoolId, tripId, studentId),
        ],
    );
    return {
        passenger,
        projected: projectAttendance(facts),
        otherTripIds,
        hasResolution: resolutionCount > 0,
    };
}

function requiredServiceMilestone(direction: string) {
    return direction === "PICKUP"
        ? "BEFORE_PICKUP_STOP"
        : "BEFORE_SCHOOL_DEPARTURE";
}

async function approvalBlockingReason(
    db: Database,
    schoolId: string,
    row: DetailRow,
    trip: DetailRow["tripIdRef"],
    evidence: Awaited<ReturnType<typeof loadDecisionEvidence>>,
) {
    const { passenger, projected, otherTripIds, hasResolution } = evidence;
    const blocker = evaluateApprovalEligibility({
        status: row.status,
        trip,
        registrationDayId: row.registrationDayId,
        passenger,
        attendanceStatus: projected.status,
        otherTripIds,
        hasResolution,
    });
    if (blocker || !trip?.startedAt || !passenger) {
        return blocker;
    }

    const pickup = trip.direction === "PICKUP";
    const passed =
        (!pickup && trip.schoolDepartedAt !== null) ||
        (await attendanceRepository.hasAttendanceBeyondMilestone(
            db,
            schoolId,
            trip.id,
            trip.startedAt,
            pickup ? passenger.tripStopIdRef.logicalStopKey : null,
        ));
    return passed ? "ABSENCE_SERVICE_MILESTONE_PASSED" : null;
}

async function buildCoordinatorDetail(
    db: Database,
    schoolId: string,
    row: DetailRow,
) {
    const day = row.registrationDayIdRef;
    const student = day.registrationIdRef.studentIdRef;
    const trip = row.tripIdRef;
    const evidence = await loadDecisionEvidence(db, schoolId, row);
    const { passenger, projected, otherTripIds, hasResolution } = evidence;
    const blockingReason = await approvalBlockingReason(
        db,
        schoolId,
        row,
        trip,
        evidence,
    );
    return {
        ...baseDetail(row),
        processedBy: row.processedByIdRef
            ? {
                  id: row.processedByIdRef.id,
                  displayName: row.processedByIdRef.displayName,
              }
            : null,
        context: {
            student: {
                id: student.id,
                code: student.studentCode,
                fullName: student.fullName,
            },
            trip: trip
                ? {
                      id: trip.id,
                      status: trip.status,
                      direction: trip.direction,
                      serviceDate: dateText(trip.serviceDate),
                      plannedStartAt: trip.plannedStartAt,
                      startedAt: trip.startedAt,
                      completedAt: trip.completedAt,
                      cancelledAt: trip.cancelledAt,
                      dataVersion: trip.dataVersion,
                  }
                : null,
            passenger: passenger
                ? {
                      id: passenger.id,
                      versionNo: passenger.versionNo,
                      disposition: passenger.disposition,
                      stopName: stopName(passenger.tripStopIdRef.stopSnapshot),
                      absenceRequestId: passenger.absenceRequestId,
                      stopChangeRequestId: passenger.stopChangeRequestId,
                  }
                : null,
            attendance: {
                status: projected.status,
                movements: projected.attendance,
                hasOtherTripAttendance: otherTripIds.length > 0,
                otherTripIds,
            },
            hasResolution,
            canApprove: blockingReason === null,
            requiredServiceMilestone:
                blockingReason === null && trip
                    ? requiredServiceMilestone(trip.direction)
                    : null,
            blockingReason,
        },
    };
}

function assertPendingForDecision(status: string) {
    if (status !== "PENDING_COORDINATOR" && status !== "NEEDS_CLARIFICATION") {
        throw new ConflictError(
            "Absence request has already been decided",
            "ABSENCE_ALREADY_DECIDED",
        );
    }
}

function requireDecisionsEnabled() {
    if (process.env.ABSENCE_DECISIONS_ENABLED !== "true") {
        throw new ServiceUnavailableError(
            "Late absence decisions are not enabled during this deployment",
        );
    }
}

function parseExpectedProcessedAt(expected: string | null): Date | null {
    return expected === null ? null : new Date(expected);
}

function assertExpectedProcessedAt(actual: Date | null, expected: Date | null) {
    const same =
        actual === null && expected === null
            ? true
            : actual !== null &&
              expected !== null &&
              actual.getTime() === expected.getTime();
    if (!same) {
        throw new ConflictError(
            "Absence request was updated by another action; reload before retrying",
            "ABSENCE_VERSION_CONFLICT",
        );
    }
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
                    processedAt: row.processedAt,
                    resolutionNote: row.resolutionNote,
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
    const data = absenceQueueQuery.parse(query);
    return transaction(async (db) => {
        await requireTripReader(db, scoped);
        const { rows, total } = await repository.queue(db, schoolId, data);
        const enriched = [];
        for (const row of rows) {
            enriched.push(await buildCoordinatorDetail(db, schoolId, row));
        }
        return pageResult(enriched, total, data);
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
            return baseDetail(row);
        }
        return buildCoordinatorDetail(db, schoolId, row);
    }, "RepeatableRead");
}

export async function approveLateAbsence(
    actor: Principal,
    id: string,
    input: unknown,
    metadata: RequestMetadata = {},
) {
    const admin = requireSchoolAdmin(actor);
    requireDecisionsEnabled();
    const data = absenceApproveBody.parse(input);
    const expectedProcessedAt = parseExpectedProcessedAt(
        data.expectedProcessedAt,
    );
    return manifestTransaction(async (db) => {
        await requireTripReader(db, admin);
        const initial = await repository.detail(db, admin.schoolId, id);
        if (!initial) {
            throw new NotFoundError("Absence request not found");
        }
        if (!initial.tripId) {
            throw new ConflictError(
                "Late absence can only be approved while the trip is open",
                "ABSENCE_TRIP_NOT_OPEN",
            );
        }
        const trip = await lockManifestTrip(db, admin.schoolId, initial.tripId);
        const row = await repository.detail(db, admin.schoolId, id);
        if (!row) {
            throw new NotFoundError("Absence request not found");
        }
        assertPendingForDecision(row.status);
        assertExpectedProcessedAt(row.processedAt, expectedProcessedAt);
        if (
            trip.status !== "OPEN" ||
            !trip.startedAt ||
            trip.completedAt ||
            trip.cancelledAt
        ) {
            throw new ConflictError(
                "Late absence can only be approved while the trip is open",
                "ABSENCE_TRIP_NOT_OPEN",
            );
        }
        if (trip.dataVersion !== data.expectedTripDataVersion) {
            throw new ConflictError(
                "Trip changed; reload before deciding",
                "TRIP_VERSION_CONFLICT",
            );
        }
        if (
            data.verification.serviceMilestone !==
            requiredServiceMilestone(trip.direction)
        ) {
            throw new ConflictError(
                "Verification does not match the trip direction",
                "ABSENCE_VERIFICATION_MISMATCH",
            );
        }
        const evidence = await loadDecisionEvidence(db, admin.schoolId, row);
        const { passenger, projected } = evidence;
        const blockingReason = await approvalBlockingReason(
            db,
            admin.schoolId,
            row,
            row.tripIdRef,
            evidence,
        );
        if (blockingReason === "ABSENCE_STUDENT_HAS_ATTENDANCE") {
            throw new ConflictError(
                "Student already has attendance evidence and cannot be marked absent",
                blockingReason,
            );
        }
        if (blockingReason === "ABSENCE_SERVICE_MILESTONE_PASSED") {
            throw new ConflictError(
                "The vehicle has already passed the service milestone",
                blockingReason,
            );
        }
        if (blockingReason || !passenger) {
            throw new ConflictError(
                "Passenger has operational changes",
                blockingReason ?? "MANIFEST_HAS_OPERATIONAL_CHANGES",
            );
        }
        const base = manifestChangeInstant(
            await repository.history(db, admin.schoolId, trip.id),
        );
        const at = new Date(
            Math.max(
                base.getTime(),
                trip.startedAt.getTime() + 1,
                row.processedAt ? row.processedAt.getTime() + 1 : 0,
                row.submittedAt.getTime() + 1,
            ),
        );
        await repository.close(db, passenger.id, at);
        const nextPassenger = await repository.createPassenger(db, {
            schoolId: admin.schoolId,
            tripId: trip.id,
            studentId: passenger.studentId,
            registrationDayId: passenger.registrationDayId,
            plannedPassengerId: passenger.plannedPassengerId,
            tripStopId: passenger.tripStopId,
            versionNo: passenger.versionNo + 1,
            previousPassengerId: passenger.id,
            disposition: "ABSENT_APPROVED",
            absenceRequestId: row.id,
            effectiveFrom: at,
            changedById: admin.accountId,
            changeReason: data.resolutionNote,
        });
        const updated = await repository.updateDecision(
            db,
            admin.schoolId,
            row.id,
            {
                status: "APPLIED",
                processedById: admin.accountId,
                processedAt: at,
                appliedAt: at,
                resolutionNote: data.resolutionNote,
            },
            expectedProcessedAt,
        );
        if (updated.count !== 1) {
            throw new ConflictError(
                "Absence request was updated by another action; reload before retrying",
                "ABSENCE_VERSION_CONFLICT",
            );
        }
        await repository.bump(db, trip.id);
        const studentId = row.registrationDayIdRef.registrationIdRef.studentId;
        const recipients = await repository.notificationRecipients(
            db,
            admin.schoolId,
            trip.id,
            studentId,
            trip.initialDriverId,
            true,
            at,
            true,
        );
        await publishAbsenceNotification(db, {
            schoolId: admin.schoolId,
            requestId: row.id,
            tripId: trip.id,
            studentId,
            actorId: admin.accountId,
            at,
            status: "APPLIED",
            lateDecision: true,
            accountIds: recipients.map((r) => r.id),
        });
        await recordAudit(
            db,
            actor,
            {
                action: "absence.approved_late",
                subjectKind: "ABSENCE_REQUEST",
                subjectReference: row.id,
                before: {
                    status: row.status,
                    tripStatus: trip.status,
                    attendanceStatus: projected.status,
                    passengerId: passenger.id,
                    passengerVersion: passenger.versionNo,
                    tripDataVersion: trip.dataVersion,
                },
                after: {
                    status: "APPLIED",
                    tripId: trip.id,
                    studentId,
                    verification: data.verification,
                    passengerId: nextPassenger.id,
                    passengerVersion: nextPassenger.versionNo,
                    tripDataVersion: trip.dataVersion + 1,
                },
            },
            metadata,
        );
        const saved = (await repository.detail(db, admin.schoolId, row.id))!;
        return buildCoordinatorDetail(db, admin.schoolId, saved);
    });
}

export async function rejectLateAbsence(
    actor: Principal,
    id: string,
    input: unknown,
    metadata: RequestMetadata = {},
) {
    const admin = requireSchoolAdmin(actor);
    requireDecisionsEnabled();
    const data = absenceDecisionBody.parse(input);
    const expectedProcessedAt = parseExpectedProcessedAt(
        data.expectedProcessedAt,
    );
    return manifestTransaction(async (db) => {
        await requireTripReader(db, admin);
        const initial = await repository.detail(db, admin.schoolId, id);
        if (!initial) {
            throw new NotFoundError("Absence request not found");
        }
        const trip = initial.tripId
            ? await lockManifestTrip(db, admin.schoolId, initial.tripId)
            : null;
        const row = await repository.detail(db, admin.schoolId, id);
        if (!row) {
            throw new NotFoundError("Absence request not found");
        }
        assertPendingForDecision(row.status);
        assertExpectedProcessedAt(row.processedAt, expectedProcessedAt);
        const { projected, otherTripIds } = await loadDecisionEvidence(
            db,
            admin.schoolId,
            row,
        );
        const at = new Date(
            Math.max(
                Date.now(),
                row.submittedAt.getTime() + 1,
                row.processedAt ? row.processedAt.getTime() + 1 : 0,
            ),
        );
        const updated = await repository.updateDecision(
            db,
            admin.schoolId,
            row.id,
            {
                status: "REJECTED",
                processedById: admin.accountId,
                processedAt: at,
                appliedAt: null,
                resolutionNote: data.resolutionNote,
            },
            expectedProcessedAt,
        );
        if (updated.count !== 1) {
            throw new ConflictError(
                "Absence request was updated by another action; reload before retrying",
                "ABSENCE_VERSION_CONFLICT",
            );
        }
        const studentId = row.registrationDayIdRef.registrationIdRef.studentId;
        const openTrip =
            trip !== null && trip.status === "OPEN" && trip.startedAt !== null;
        const recipients = await repository.notificationRecipients(
            db,
            admin.schoolId,
            row.tripId,
            studentId,
            trip?.initialDriverId ?? null,
            true,
            at,
            openTrip,
        );
        await publishAbsenceNotification(db, {
            schoolId: admin.schoolId,
            requestId: row.id,
            tripId: row.tripId,
            studentId,
            actorId: admin.accountId,
            at,
            status: "REJECTED",
            accountIds: recipients.map((r) => r.id),
        });
        await recordAudit(
            db,
            actor,
            {
                action: "absence.rejected_late",
                subjectKind: "ABSENCE_REQUEST",
                subjectReference: row.id,
                before: {
                    status: row.status,
                    tripStatus: trip?.status ?? null,
                    attendanceStatus: projected.status,
                    hasOtherTripAttendance: otherTripIds.length > 0,
                },
                after: {
                    status: "REJECTED",
                    tripId: row.tripId,
                    studentId,
                },
            },
            metadata,
        );
        const saved = (await repository.detail(db, admin.schoolId, row.id))!;
        return buildCoordinatorDetail(db, admin.schoolId, saved);
    });
}

export async function clarifyLateAbsence(
    actor: Principal,
    id: string,
    input: unknown,
    metadata: RequestMetadata = {},
) {
    const admin = requireSchoolAdmin(actor);
    requireDecisionsEnabled();
    const data = absenceClarifyBody.parse(input);
    const expectedProcessedAt = parseExpectedProcessedAt(
        data.expectedProcessedAt,
    );
    return manifestTransaction(async (db) => {
        await requireTripReader(db, admin);
        const initial = await repository.detail(db, admin.schoolId, id);
        if (!initial) {
            throw new NotFoundError("Absence request not found");
        }
        if (!initial.tripId) {
            throw new ConflictError(
                "Clarification is only allowed while the trip is open",
                "ABSENCE_TRIP_NOT_OPEN",
            );
        }
        const trip = await lockManifestTrip(db, admin.schoolId, initial.tripId);
        const row = await repository.detail(db, admin.schoolId, id);
        if (!row) {
            throw new NotFoundError("Absence request not found");
        }
        assertPendingForDecision(row.status);
        assertExpectedProcessedAt(row.processedAt, expectedProcessedAt);
        if (
            trip.status !== "OPEN" ||
            !trip.startedAt ||
            trip.completedAt ||
            trip.cancelledAt
        ) {
            throw new ConflictError(
                "Clarification is only allowed while the trip is open",
                "ABSENCE_TRIP_NOT_OPEN",
            );
        }
        const at = new Date(
            Math.max(
                Date.now(),
                row.submittedAt.getTime() + 1,
                row.processedAt ? row.processedAt.getTime() + 1 : 0,
            ),
        );
        const updated = await repository.updateDecision(
            db,
            admin.schoolId,
            row.id,
            {
                status: "NEEDS_CLARIFICATION",
                processedById: admin.accountId,
                processedAt: at,
                appliedAt: null,
                resolutionNote: data.resolutionNote,
            },
            expectedProcessedAt,
        );
        if (updated.count !== 1) {
            throw new ConflictError(
                "Absence request was updated by another action; reload before retrying",
                "ABSENCE_VERSION_CONFLICT",
            );
        }
        const studentId = row.registrationDayIdRef.registrationIdRef.studentId;
        const recipients = await repository.notificationRecipients(
            db,
            admin.schoolId,
            trip.id,
            studentId,
            trip.initialDriverId,
            true,
            at,
            false,
        );
        await publishAbsenceNotification(db, {
            schoolId: admin.schoolId,
            requestId: row.id,
            tripId: trip.id,
            studentId,
            actorId: admin.accountId,
            at,
            status: "NEEDS_CLARIFICATION",
            accountIds: recipients.map((r) => r.id),
        });
        await recordAudit(
            db,
            actor,
            {
                action: "absence.clarification_requested",
                subjectKind: "ABSENCE_REQUEST",
                subjectReference: row.id,
                before: {
                    status: row.status,
                    processedAt: row.processedAt?.toISOString() ?? null,
                    processedById: row.processedById,
                    tripStatus: trip.status,
                },
                after: {
                    status: "NEEDS_CLARIFICATION",
                    processedAt: at.toISOString(),
                    processedById: admin.accountId,
                    tripId: trip.id,
                    studentId,
                },
            },
            metadata,
        );
        const saved = (await repository.detail(db, admin.schoolId, row.id))!;
        return buildCoordinatorDetail(db, admin.schoolId, saved);
    });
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
            (passenger.disposition !== "EXPECTED" || passenger.absenceRequestId)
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
                stopChangeRequestId: passenger.stopChangeRequestId,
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
