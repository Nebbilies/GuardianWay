import type { AttendanceEvent } from "@prisma/client";
import { ConflictError } from "../../../errors/http-errors";
import type { ManualAttendance, MovementKind } from "./attendance.contracts";
import type { AttendanceStatus } from "./attendance.responses";

export type AttendanceFact = {
    studentId: string;
    kind: string | null;
    occurredAt: Date;
    vehicleId: string | null;
};

// Only real movements carry event IDs. Synthetic review markers must block
// closure even when the affected student has no movement or current passenger.
export type AttendanceEvidence = AttendanceFact & {
    attendanceEventId: string | null;
    tripPassengerId: string | null;
    assignmentId: string | null;
};

export function sameOperation(
    event: AttendanceEvent,
    tripId: string,
    accountId: string,
    input: ManualAttendance,
) {
    return (
        event.tripId === tripId &&
        event.recordedById === accountId &&
        event.tripPassengerId === input.tripPassengerId &&
        event.assignmentId === input.expectedAssignmentId &&
        event.eventKind === input.eventKind &&
        event.method === "MANUAL_ONLINE" &&
        !event.outsideManifest &&
        event.occurredAt.getTime() === input.occurredAt.getTime() &&
        event.reason === input.reason &&
        event.tripStopId === (input.tripStopId ?? null)
    );
}

function transition(
    status: AttendanceStatus,
    kind: MovementKind,
): AttendanceStatus {
    if (status === "NOT_BOARDED" && kind === "BOARD") {
        return "ON_BOARD";
    }
    if (status === "ON_BOARD" && kind === "ALIGHT") {
        return "ALIGHTED";
    }
    return "REVIEW_REQUIRED";
}

// Facts arrive in occurrence/ID order. Keep the original movements visible
// even when a revision, transfer or broken sequence needs human review.
export function projectAttendance(facts: AttendanceFact[]) {
    const attendance: { kind: MovementKind; occurredAt: Date }[] = [];
    let status: AttendanceStatus = "NOT_BOARDED";
    let vehicleId: string | null = null;
    let last: Date | undefined;
    for (const fact of facts) {
        const { kind, occurredAt } = fact;
        if (kind !== "BOARD" && kind !== "ALIGHT") {
            status = "REVIEW_REQUIRED";
            continue;
        }
        attendance.push({ kind, occurredAt });
        if (
            !fact.vehicleId ||
            (vehicleId && fact.vehicleId !== vehicleId) ||
            (last && occurredAt <= last)
        ) {
            status = "REVIEW_REQUIRED";
        }
        status = transition(status, kind);
        vehicleId = fact.vehicleId;
        last = occurredAt;
    }
    return { attendance, status, vehicleId, last };
}

export function requireMovement(
    prior: ReturnType<typeof projectAttendance>,
    input: ManualAttendance,
    vehicleId: string,
) {
    const status = transition(prior.status, input.eventKind);
    if (
        status === "REVIEW_REQUIRED" ||
        (prior.vehicleId && prior.vehicleId !== vehicleId)
    ) {
        throw new ConflictError(
            "Check the saved attendance and actual vehicle before continuing",
            "ATTENDANCE_TRANSITION_INVALID",
        );
    }
    if (prior.last && input.occurredAt <= prior.last) {
        throw new ConflictError(
            "The movement must follow the preceding observation",
            "ATTENDANCE_TIME_INVALID",
        );
    }
    return status;
}
