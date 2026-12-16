import { ConflictError } from "../../../errors/http-errors";
import {
    projectAttendance,
    type AttendanceEvidence,
} from "./attendance.policy";

export function invalidCompletionContext(): never {
    throw new ConflictError(
        "Check the actual assignment, tracking session and trip records with dispatch",
        "TRIP_COMPLETION_CONTEXT_INVALID",
    );
}

export function reconcile(
    facts: AttendanceEvidence[],
    startedAt: Date,
    at: Date,
) {
    const groups = new Map<string, AttendanceEvidence[]>();
    for (const fact of facts) {
        const group = groups.get(fact.studentId) ?? [];
        group.push(fact);
        groups.set(fact.studentId, group);
    }
    let onBoardCount = 0,
        reviewRequiredCount = 0,
        reconciledCount = 0;
    const students = Array.from(groups, ([studentId, rows]) => {
        const { status, attendance } = projectAttendance(rows);
        const invalid = rows.some(
            (row) =>
                !row.attendanceEventId ||
                !row.assignmentId ||
                row.occurredAt < startedAt ||
                row.occurredAt > at,
        );
        const attendanceStatus = invalid ? "REVIEW_REQUIRED" : status;
        let blockingCode = null;
        if (attendanceStatus === "ON_BOARD") {
            onBoardCount++;
            blockingCode = "TRIP_STUDENTS_ON_BOARD";
        } else if (attendanceStatus === "ALIGHTED") {
            reconciledCount++;
        } else {
            reviewRequiredCount++;
            blockingCode = "TRIP_RECONCILIATION_REQUIRED";
        }
        return {
            studentId,
            // A review marker can mean the event points to a different
            // passenger or trip. Never expose that unverified reference.
            tripPassengerId:
                attendanceStatus === "REVIEW_REQUIRED"
                    ? null
                    : rows[0]!.tripPassengerId,
            attendanceStatus,
            blockingCode,
            movements: attendance,
            evidence: rows,
        };
    });
    return {
        students,
        summary: {
            reconciledCount,
            onBoardCount,
            reviewRequiredCount,
            readyForVehicleCheck:
                onBoardCount === 0 && reviewRequiredCount === 0,
            vehicleCheckConfirmed: false,
        },
    };
}

export type Evaluation = ReturnType<typeof reconcile>;

export function requireReconciled({ summary }: Evaluation) {
    if (summary.onBoardCount) {
        throw new ConflictError(
            "Students are still on board. Check each outstanding boarding",
            "TRIP_STUDENTS_ON_BOARD",
        );
    }
    if (summary.reviewRequiredCount) {
        throw new ConflictError(
            "Resolve the attendance discrepancies with dispatch before completing",
            "TRIP_RECONCILIATION_REQUIRED",
        );
    }
}

// BL-068 interprets assignments as [effectiveFrom, effectiveTo). Closing in
// the final movement's millisecond would invalidate that movement on replay.
export function requireClosingInstant(
    at: Date,
    assignment: { id: string; effectiveFrom: Date },
    session: { effectiveFrom: Date },
    facts: AttendanceEvidence[],
) {
    if (
        at <= assignment.effectiveFrom ||
        at <= session.effectiveFrom ||
        facts.some(
            (row) => row.assignmentId === assignment.id && row.occurredAt >= at,
        )
    ) {
        throw new ConflictError(
            "Reload and retry after the last trip movement",
            "MANIFEST_CONCURRENT_CHANGE",
        );
    }
}
