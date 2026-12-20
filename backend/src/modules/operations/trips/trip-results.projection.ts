import type { ResultStudent } from "./trip-results.contracts";
import type {
    ResultTripRecord,
    StudentEvidence,
} from "./trip-results.repository";
import {
    movementHistory,
    evidenceAssignmentSegment,
    passengerPlan,
} from "./trip-results.movements";
import { vehicleCheckScope } from "./reconciliation.contracts";

type Evidence = NonNullable<ResultStudent["evidence"]>;
type Disposition = ResultStudent["disposition"];
type Passenger = StudentEvidence["passengers"][number];
type Resolution = StudentEvidence["resolutions"][number];

export function savedClose(trip: ResultTripRecord) {
    const check = trip.closedReconciliationIdRef;
    if (
        trip.status === "COMPLETED" &&
        trip.startedAt &&
        trip.completedAt &&
        !trip.cancelledAt &&
        check?.purpose === "CLOSE_CHECK" &&
        check.result === "ELIGIBLE" &&
        check.vehicleCheckConfirmedAt &&
        check.vehicleCheckById === check.performedById &&
        check.evaluatedDataVersion <= trip.dataVersion &&
        check.vehicleCheckConfirmedAt >= trip.startedAt &&
        check.vehicleCheckConfirmedAt <= trip.completedAt &&
        check.evaluatedAt >= trip.startedAt &&
        check.evaluatedAt <= trip.completedAt &&
        vehicleCheckScope.safeParse(check.vehicleCheckScope).success
    ) {
        return {
            evaluatedAt: check.evaluatedAt.toISOString(),
            vehicleCheckedAt: check.vehicleCheckConfirmedAt.toISOString(),
        };
    }
    return null;
}

function appliedAbsence(trip: ResultTripRecord, passenger?: Passenger) {
    const request = passenger?.absenceRequestIdRef;
    const day = passenger?.registrationDayIdRef;
    if (
        passenger?.disposition === "ABSENT_APPROVED" &&
        request?.status === "APPLIED" &&
        request.appliedAt &&
        request.tripId === trip.id &&
        request.registrationDayId === passenger.registrationDayId &&
        day?.registrationIdRef.studentId === passenger.studentId &&
        day.direction === trip.direction &&
        day.serviceDate.getTime() === trip.serviceDate.getTime()
    ) {
        return { id: request.id, appliedAt: request.appliedAt.toISOString() };
    }
    return null;
}

function resolutionStatus(row: Resolution, direction: string): Disposition {
    const pickup = direction === "PICKUP" && row.kind === "PICKUP_NO_SHOW";
    const dropoff =
        direction === "DROPOFF" && row.kind === "DROPOFF_VERIFICATION";
    if (
        (pickup || dropoff) &&
        row.outcome === "ABSENT_CONFIRMED" &&
        row.resolvedById &&
        row.resolvedAt &&
        row.resolvedAt >= row.openedAt
    ) {
        return "ABSENT_CONFIRMED";
    }
    if (
        dropoff &&
        row.outcome === "PENDING" &&
        !row.resolvedAt &&
        !row.resolvedById
    ) {
        return "VERIFICATION_PENDING";
    }
    return "REVIEW_REQUIRED";
}

function dispositions(
    trip: ResultTripRecord,
    passengers: Passenger[],
    current: Passenger | undefined,
    rows: Resolution[],
    eventIds: ReadonlySet<string>,
    attendanceStatus: ResultStudent["attendanceStatus"],
) {
    const currentAbsence = appliedAbsence(trip, current);
    const absenceIds = new Set<string>();
    let latestAbsence: ReturnType<typeof appliedAbsence> = null;
    // Passengers are ordered by version, so a later snapshot replaces an older
    // reference without reviving its roster entry.
    for (const passenger of passengers) {
        const saved = appliedAbsence(trip, passenger);
        if (saved) {
            absenceIds.add(saved.id);
            latestAbsence = saved;
        }
    }
    const absence = currentAbsence ?? latestAbsence;
    const resolutions: Evidence["resolutions"] = [];
    const cases = new Map<
        string,
        { latest: Resolution; status: Disposition; validChain: boolean }
    >();
    for (const row of rows) {
        const previous = cases.get(row.caseKey);
        const validChain =
            (previous?.validChain ?? true) &&
            row.revisionNo === (previous?.latest.revisionNo ?? 0) + 1 &&
            row.previousResolutionId === (previous?.latest.id ?? null);
        const scoped =
            (!row.tripPassengerId ||
                passengers.some((p) => p.id === row.tripPassengerId)) &&
            (!row.attendanceEventId || eventIds.has(row.attendanceEventId)) &&
            (!row.absenceRequestId || absenceIds.has(row.absenceRequestId));
        const status =
            validChain && scoped
                ? resolutionStatus(row, trip.direction)
                : "REVIEW_REQUIRED";
        cases.set(row.caseKey, { latest: row, status, validChain });
        resolutions.push({
            id: row.id,
            status,
            openedAt: row.openedAt.toISOString(),
            resolvedAt: row.resolvedAt?.toISOString() ?? null,
        });
    }
    const outcomes = new Set<Disposition>(
        Array.from(cases.values(), (c) => c.status),
    );
    if (currentAbsence || (!current && absence)) {
        outcomes.add("ABSENT_APPROVED");
    } else if (
        current &&
        (current.disposition !== "EXPECTED" || current.absenceRequestId)
    ) {
        outcomes.add("REVIEW_REQUIRED");
    }
    const disposition: Disposition =
        outcomes.size > 1 ||
        (outcomes.size > 0 && attendanceStatus !== "NOT_BOARDED")
            ? "REVIEW_REQUIRED"
            : (outcomes.values().next().value ?? "NONE");
    return { disposition, absence, resolutions };
}

function closeItem(
    item: StudentEvidence["items"][number] | undefined,
    check: ReturnType<typeof savedClose>,
    movements: Evidence["movements"],
    transfers: Evidence["transfers"],
    passengers: Passenger[],
): Evidence["closeItem"] {
    if (!item || !check) {
        return null;
    }
    const eventIds = new Set(movements.map((m) => m.eventId));
    const revisions = new Set(
        movements.flatMap((m) => m.revisions.map((r) => r.id)),
    );
    const transferIds = new Set(transfers.map((t) => t.id));
    const evidence = item.ReconciliationEvidenceByItemId;
    const savedMovements = movements.filter(
        (m) =>
            m.eventId &&
            evidence.some((e) => e.attendanceEventId === m.eventId),
    );
    // Judge the decision against the links saved at close, independently of
    // later revisions and the current attendance projection.
    const savedPair =
        savedMovements.length === 2 &&
        savedMovements.some(
            (m) =>
                m.original?.kind === "BOARD" &&
                (m.passenger?.passengerId ?? null) === item.tripPassengerId,
        ) &&
        savedMovements.some((m) => m.original?.kind === "ALIGHT");
    const valid =
        (!item.tripPassengerId ||
            passengers.some((p) => p.id === item.tripPassengerId)) &&
        (savedPair ||
            evidence.some((e) => e.attendanceRevisionId || e.transferId)) &&
        evidence.every(
            (e) =>
                (e.attendanceEventId ||
                    e.attendanceRevisionId ||
                    e.transferId) &&
                (!e.attendanceEventId || eventIds.has(e.attendanceEventId)) &&
                (!e.attendanceRevisionId ||
                    revisions.has(e.attendanceRevisionId)) &&
                (!e.transferId || transferIds.has(e.transferId)),
        );
    return {
        result:
            valid && item.result === "RECONCILED"
                ? "RECONCILED"
                : "REVIEW_REQUIRED",
        evaluatedAt: check.evaluatedAt,
        eventIds: evidence.flatMap((e) =>
            e.attendanceEventId && eventIds.has(e.attendanceEventId)
                ? [e.attendanceEventId]
                : [],
        ),
        revisionIds: evidence.flatMap((e) =>
            e.attendanceRevisionId && revisions.has(e.attendanceRevisionId)
                ? [e.attendanceRevisionId]
                : [],
        ),
        transferIds: evidence.flatMap((e) =>
            e.transferId && transferIds.has(e.transferId) ? [e.transferId] : [],
        ),
    };
}

export function studentResult(
    trip: ResultTripRecord,
    student: StudentEvidence["students"][number],
    data: StudentEvidence,
    details: boolean,
    coordinator: boolean,
): ResultStudent {
    const studentId = student.id;
    const passengers = data.passengers.filter((p) => p.studentId === studentId);
    const current = passengers.find((p) => !p.effectiveTo);
    const history = movementHistory(trip, studentId, passengers, data);
    const ownTransfers = data.transfers.filter(
        (t) => t.studentId === studentId,
    );
    const attendanceStatus = ownTransfers.length
        ? "REVIEW_REQUIRED"
        : history.attendanceStatus;
    const rows = data.resolutions.filter((r) => r.studentId === studentId);
    const { disposition, absence, resolutions } = dispositions(
        trip,
        passengers,
        current,
        rows,
        history.eventIds,
        attendanceStatus,
    );
    const relevant = new Set<string>();
    for (const movement of history.movements) {
        for (const observation of [
            movement.original,
            ...movement.revisions.map((r) => r.replacement),
        ]) {
            if (observation?.assignmentId) {
                relevant.add(observation.assignmentId);
            }
        }
    }
    const transferSide = (id: string, at: Date, outgoing: boolean) => {
        // Handovers may occur at the closing boundary of the outgoing segment.
        const active = (a: StudentEvidence["assignments"][number]) =>
            a.id === id &&
            a.effectiveFrom <= at &&
            (!a.effectiveTo ||
                a.effectiveTo > at ||
                (outgoing && a.effectiveTo.getTime() === at.getTime()));
        if (
            data.assignments.some(active) ||
            data.transferAssignments.some(
                (a) =>
                    active(a) && data.canReadTransferTrip(studentId, a.tripId),
            )
        ) {
            relevant.add(id);
            return id;
        }
        return null;
    };
    const transfers = ownTransfers.map((t) => ({
        id: t.id,
        occurredAt: t.occurredAt.toISOString(),
        fromAssignmentId: transferSide(t.fromAssignmentId, t.occurredAt, true),
        toAssignmentId: transferSide(t.toAssignmentId, t.occurredAt, false),
    }));
    const segments = [
        ...data.assignments.filter((a) => coordinator || relevant.has(a.id)),
        ...data.transferAssignments.filter(
            (a) =>
                relevant.has(a.id) &&
                data.canReadTransferTrip(studentId, a.tripId),
        ),
    ].sort(
        (a, b) =>
            a.effectiveFrom.getTime() - b.effectiveFrom.getTime() ||
            a.id.localeCompare(b.id),
    );
    const closing = closeItem(
        data.items.find((i) => i.studentId === studentId),
        savedClose(trip),
        history.movements,
        transfers,
        passengers,
    );
    const updates = [
        ...history.updates,
        current?.updatedAt.toISOString(),
        ...passengers.map((p) => p.effectiveTo?.toISOString()),
        absence?.appliedAt,
        closing?.evaluatedAt,
        ...ownTransfers.map((t) => t.createdAt.toISOString()),
        ...rows.flatMap((r) => [
            r.createdAt.toISOString(),
            r.resolvedAt?.toISOString(),
        ]),
        ...segments
            .filter((a) => relevant.has(a.id))
            .map((a) => a.updatedAt.toISOString()),
    ];
    const updatedAt = updates.reduce<string | null>(
        (latest, value) =>
            value && (!latest || value > latest) ? value : latest,
        null,
    );
    return {
        student: {
            id: studentId,
            name: student.fullName,
            code: student.studentCode,
        },
        plan: current ? passengerPlan(current) : null,
        hasOutsideManifestObservation: history.movements.some(
            (movement) => movement.outsideManifest === true,
        ),
        attendanceStatus,
        disposition,
        updatedAt,
        evidence: details
            ? {
                  movements: history.movements,
                  assignments: segments.map((a) =>
                      evidenceAssignmentSegment(a, coordinator),
                  ),
                  transfers,
                  absence,
                  resolutions,
                  closeItem: closing,
              }
            : null,
    };
}
