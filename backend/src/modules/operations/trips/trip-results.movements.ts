import type { ResultStudent } from "./trip-results.contracts";
import { projectAttendance, type AttendanceFact } from "./attendance.policy";
import type {
    ResultTripRecord,
    StudentEvidence,
} from "./trip-results.repository";

type Evidence = NonNullable<ResultStudent["evidence"]>;
type Movement = Evidence["movements"][number];
type Revision = Movement["revisions"][number];
type Passenger = StudentEvidence["passengers"][number];
type Stop = Passenger["tripStopIdRef"];
type Assignment = StudentEvidence["assignments"][number];
type Event = StudentEvidence["events"][number];

export function displayStop(stop: Stop) {
    const snapshot = stop.stopSnapshot;
    const name =
        snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)
            ? snapshot.name
            : null;
    return {
        tripStopId: stop.id,
        name: typeof name === "string" ? name : null,
        plannedAt: stop.plannedAt.toISOString(),
        version: stop.versionNo,
    };
}

export function passengerPlan(passenger: Passenger) {
    return {
        passengerId: passenger.id,
        version: passenger.versionNo,
        stop: displayStop(passenger.tripStopIdRef),
    };
}

export function assignmentSegment(
    assignment: Assignment,
    includeDriver: boolean,
) {
    return {
        id: assignment.id,
        vehicleId: assignment.vehicleId,
        driverId: includeDriver ? assignment.driverId : null,
        vehicleCode: assignment.vehicleIdRef.code,
        driverName: includeDriver ? assignment.driverIdRef.fullName : null,
        effectiveFrom: assignment.effectiveFrom.toISOString(),
        effectiveTo: assignment.effectiveTo?.toISOString() ?? null,
    };
}

export function evidenceAssignmentSegment(
    assignment: Assignment,
    includeDriver: boolean,
) {
    return {
        ...assignmentSegment(assignment, includeDriver),
        tripId: assignment.tripId,
    };
}

function contains(
    interval: { effectiveFrom: Date; effectiveTo: Date | null },
    at: Date,
) {
    return (
        interval.effectiveFrom <= at &&
        (!interval.effectiveTo || at < interval.effectiveTo)
    );
}

function observation(
    trip: ResultTripRecord,
    assignments: Assignment[],
    studentId: string,
    kind: string | null,
    at: Date,
    assignmentId: string | null,
    stop: Stop | null,
) {
    const assignment = assignments.find(
        (a) => a.id === assignmentId && contains(a, at),
    );
    const validStop = stop?.tripId === trip.id && contains(stop, at);
    const recorded = {
        kind: kind === "BOARD" || kind === "ALIGHT" ? kind : null,
        occurredAt: at.toISOString(),
        assignmentId: assignment?.id ?? null,
        stop: validStop ? displayStop(stop) : null,
    } satisfies NonNullable<Movement["original"]>;
    const inTrip =
        trip.startedAt &&
        at >= trip.startedAt &&
        (!trip.completedAt || at <= trip.completedAt) &&
        (!trip.cancelledAt || at <= trip.cancelledAt);
    const fact: AttendanceFact = {
        studentId,
        kind: recorded.kind,
        occurredAt: at,
        vehicleId:
            inTrip && (!stop || validStop)
                ? (assignment?.vehicleId ?? null)
                : null,
    };
    return { recorded, fact };
}

// Each pupil sees only observations attributed to them. A reassignment can remove
// an original observation without disclosing the replacement pupil or their stop.
function studentMovement(
    trip: ResultTripRecord,
    event: Event,
    studentId: string,
    passengers: Passenger[],
    assignments: Assignment[],
) {
    const originalOwner = event.studentId === studentId;
    const revisions = event.AttendanceRevisionByAttendanceEventId;
    if (
        !originalOwner &&
        !revisions.some((r) => r.effectiveStudentId === studentId)
    ) {
        return null;
    }
    const original = observation(
        trip,
        assignments,
        event.studentId,
        event.eventKind,
        event.occurredAt,
        event.assignmentId,
        event.tripStopIdRef,
    );
    const passenger = passengers.find(
        (p) => p.id === event.tripPassengerId && contains(p, event.occurredAt),
    );
    let fact: AttendanceFact | null = original.fact;
    if (event.tripPassengerId && !passenger && originalOwner) {
        fact = { ...fact, vehicleId: null };
    }
    const movement: Movement = {
        eventId: originalOwner ? event.id : null,
        original: originalOwner ? original.recorded : null,
        originalMethod: originalOwner ? event.method : null,
        recordedAt: originalOwner ? event.createdAt.toISOString() : null,
        outsideManifest: originalOwner ? event.outsideManifest : null,
        passenger: originalOwner && passenger ? passengerPlan(passenger) : null,
        revisions: [],
        effect: "RECORDED",
    };
    let previousId: string | null = null;
    let owner: string | null = event.studentId;
    let everOwned = originalOwner;
    let changedAt = movement.recordedAt;
    let chainValid = true;
    for (const [index, revision] of revisions.entries()) {
        chainValid &&=
            revision.revisionNo === index + 1 &&
            revision.previousRevisionId === previousId;
        previousId = revision.id;
        const previousOwner: string | null = owner;
        const action: Revision["action"] =
            revision.action === "REPLACE" || revision.action === "VOID"
                ? revision.action
                : "UNKNOWN";
        const target = revision.effectiveStudentId;
        const replacement =
            action === "REPLACE" && target && revision.effectiveOccurredAt
                ? observation(
                      trip,
                      assignments,
                      target,
                      revision.effectiveEventKind,
                      revision.effectiveOccurredAt,
                      revision.effectiveAssignmentId,
                      revision.effectiveTripStopIdRef,
                  )
                : null;
        if (action === "REPLACE") {
            chainValid &&=
                !!replacement?.recorded.kind && !!replacement.fact.vehicleId;
            owner = target;
            if (owner === studentId) {
                everOwned = true;
            }
        } else if (action === "VOID") {
            chainValid &&=
                previousOwner !== null &&
                (!target || target === previousOwner) &&
                !revision.effectiveEventKind &&
                !revision.effectiveOccurredAt &&
                !revision.effectiveAssignmentId &&
                !revision.effectiveTripStopIdRef;
            owner = null;
        } else {
            chainValid = false;
        }
        fact = replacement?.fact ?? null;
        const recordedAt = revision.createdAt.toISOString();
        if (target === studentId || (previousOwner === studentId && !target)) {
            movement.revisions.push({
                id: revision.id,
                action,
                revisionNo: revision.revisionNo,
                recordedAt,
                replacement: replacement?.recorded ?? null,
            });
        }
        if (target === studentId || previousOwner === studentId) {
            changedAt = recordedAt;
        }
    }
    if (revisions.length) {
        movement.effect = !chainValid
            ? "REVIEW_REQUIRED"
            : owner !== studentId
              ? "REMOVED"
              : "REPLACED";
    }
    return {
        movement,
        changedAt,
        fact: owner === studentId ? fact : null,
        scopedEventId:
            originalOwner || (everOwned && chainValid) ? event.id : null,
    };
}

export function movementHistory(
    trip: ResultTripRecord,
    studentId: string,
    passengers: Passenger[],
    data: StudentEvidence,
) {
    const movements: Movement[] = [];
    const facts: AttendanceFact[] = [];
    const updates: string[] = [];
    const eventIds = new Set<string>();
    let review = false;
    for (const event of data.events) {
        if (
            event.studentId !== studentId &&
            passengers.some((p) => p.id === event.tripPassengerId)
        ) {
            review = true;
        }
        const result = studentMovement(
            trip,
            event,
            studentId,
            passengers,
            data.assignments,
        );
        if (!result) {
            continue;
        }
        movements.push(result.movement);
        if (result.scopedEventId) {
            eventIds.add(result.scopedEventId);
        }
        review ||= result.movement.effect === "REVIEW_REQUIRED";
        if (result.changedAt) {
            updates.push(result.changedAt);
        }
        if (result.fact) {
            facts.push(result.fact);
        }
    }
    // A correction may change the ordering or hide the original occurrence time.
    const visibleTime = (m: Movement) =>
        m.original?.occurredAt ??
        m.revisions[0]?.replacement?.occurredAt ??
        m.revisions[0]?.recordedAt ??
        "";
    movements.sort(
        (a, b) =>
            visibleTime(a).localeCompare(visibleTime(b)) ||
            (a.eventId ?? a.revisions[0]?.id ?? "").localeCompare(
                b.eventId ?? b.revisions[0]?.id ?? "",
            ),
    );
    facts.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
    const attendanceStatus = review
        ? "REVIEW_REQUIRED"
        : projectAttendance(facts).status;
    return { movements, eventIds, attendanceStatus, updates };
}
