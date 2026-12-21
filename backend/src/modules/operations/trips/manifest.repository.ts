import type { Prisma } from "@prisma/client";
import type { Database } from "../../../config/database";

export const manifestRepository = {
    lock(db: Database, schoolId: string, tripId: string) {
        return db.$queryRaw`SELECT id FROM trip WHERE school_id = ${schoolId}::uuid AND id = ${tripId}::uuid FOR UPDATE`;
    },
    basis(db: Database, schoolId: string, scheduleId: string) {
        return db.recurringSchedule.findFirst({
            where: { schoolId, id: scheduleId },
            select: { routeId: true, direction: true },
        });
    },
    history(db: Database, schoolId: string, tripId: string) {
        return db.tripPassenger.findMany({
            where: { schoolId, tripId },
            orderBy: [{ versionNo: "desc" }, { id: "asc" }],
        });
    },
    passengers(
        db: Database,
        schoolId: string,
        tripId: string,
        cancelledAt?: Date | null,
    ) {
        return db.tripPassenger.findMany({
            where: {
                schoolId,
                tripId,
                OR: [
                    { effectiveTo: null },
                    ...(cancelledAt ? [{ effectiveTo: cancelledAt }] : []),
                ],
            },
            include: {
                studentIdRef: {
                    select: { id: true, studentCode: true, fullName: true },
                },
                tripStopIdRef: true,
            },
        });
    },
    drivers(db: Database, schoolId: string, accountId: string) {
        return db.driverProfile.findMany({
            where: {
                schoolId,
                accountId,
                deletedAt: null,
            },
            select: { id: true },
        });
    },
    assignments(db: Database, schoolId: string, tripId: string) {
        return db.tripAssignment.findMany({
            where: { schoolId, tripId },
            orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }],
        });
    },
    async operationalChanges(db: Database, schoolId: string, tripId: string) {
        const where = { schoolId, tripId };
        const counts = await Promise.all([
            db.attendanceEvent.count({ where }),
            db.studentTripResolution.count({ where }),
            db.tripReconciliation.count({ where }),
            db.tripPassenger.count({
                where: {
                    ...where,
                    OR: [
                        { absenceRequestId: { not: null } },
                        { stopChangeRequestId: { not: null } },
                        { disposition: { not: "EXPECTED" } },
                    ],
                },
            }),
            db.tripStop.count({
                where: { ...where, changeRequestId: { not: null } },
            }),
        ]);
        return counts.some(Boolean);
    },
    async onlyAppliedAbsences(db: Database, schoolId: string, tripId: string) {
        const where = { schoolId, tripId };
        const [attendance, resolutions, reconciliations, stops, passengers] =
            await Promise.all([
                db.attendanceEvent.count({ where }),
                db.studentTripResolution.count({ where }),
                db.tripReconciliation.count({ where }),
                db.tripStop.count({
                    where: { ...where, changeRequestId: { not: null } },
                }),
                db.tripPassenger.findMany({
                    where,
                }),
            ]);
        return (
            !attendance &&
            !resolutions &&
            !reconciliations &&
            !stops &&
            passengers.some(
                (p) =>
                    p.disposition === "ABSENT_APPROVED" && p.absenceRequestId,
            ) &&
            passengers.every(
                (p) =>
                    !p.stopChangeRequestId &&
                    ((p.disposition === "EXPECTED" && !p.absenceRequestId) ||
                        (p.disposition === "ABSENT_APPROVED" &&
                            !!p.absenceRequestId)),
            )
        );
    },
    async onlyPreTripOverlays(db: Database, schoolId: string, tripId: string) {
        const where = { schoolId, tripId };
        const [attendance, resolutions, reconciliations, stops, passengers] =
            await Promise.all([
                db.attendanceEvent.count({ where }),
                db.studentTripResolution.count({ where }),
                db.tripReconciliation.count({ where }),
                db.tripStop.count({
                    where: { ...where, changeRequestId: { not: null } },
                }),
                db.tripPassenger.findMany({ where }),
            ]);
        const hasOverlay =
            stops > 0 ||
            passengers.some(
                (p) =>
                    (p.disposition === "ABSENT_APPROVED" &&
                        !!p.absenceRequestId) ||
                    !!p.stopChangeRequestId,
            );
        return (
            !attendance &&
            !resolutions &&
            !reconciliations &&
            hasOverlay &&
            passengers.every(
                (p) =>
                    (p.disposition === "EXPECTED" && !p.absenceRequestId) ||
                    (p.disposition === "ABSENT_APPROVED" &&
                        !!p.absenceRequestId),
            )
        );
    },
    async movedOutRegistrationDayIds(
        db: Database,
        schoolId: string,
        tripId: string,
        registrationDayIds: string[],
    ) {
        if (!registrationDayIds.length) {
            return new Set<string>();
        }
        const rows = await db.tripPassenger.findMany({
            where: {
                schoolId,
                tripId: { not: tripId },
                registrationDayId: { in: registrationDayIds },
                effectiveTo: null,
                tripIdRef: { status: { not: "CANCELLED" } },
                OR: [
                    {
                        stopChangeRequestId: { not: null },
                        stopChangeRequestIdRef: {
                            is: {
                                status: "APPROVED",
                                appliedAt: { not: null },
                            },
                        },
                    },
                    { tripIdRef: { status: { not: "PLANNED" } } },
                    { plannedPassengerIdRef: { is: { endedAt: null } } },
                ],
            },
            select: { registrationDayId: true },
        });
        const activeMovedOut = new Set(rows.map((r) => r.registrationDayId));
        const remaining = registrationDayIds.filter(
            (dayId) => !activeMovedOut.has(dayId),
        );
        const superseded =
            await manifestRepository.supersededCancelledRecoveryDayIds(
                db,
                schoolId,
                tripId,
                remaining,
            );
        for (const dayId of superseded) {
            activeMovedOut.add(dayId);
        }
        return activeMovedOut;
    },
    incomingStopChanges(db: Database, schoolId: string, tripId: string) {
        return db.tripPassenger.findMany({
            where: {
                schoolId,
                tripId,
                effectiveTo: null,
                plannedPassengerId: null,
                stopChangeRequestIdRef: {
                    is: { status: "APPROVED", appliedAt: { not: null } },
                },
            },
            select: { registrationDayId: true },
        });
    },
    recoveryPassengerHistory(
        db: Database,
        schoolId: string,
        tripId: string | undefined,
        registrationDayIds: string[],
    ) {
        return db.tripPassenger.findMany({
            where: {
                schoolId,
                ...(tripId ? { tripId: { not: tripId } } : {}),
                registrationDayId: { in: registrationDayIds },
                effectiveTo: { not: null },
                disposition: "EXPECTED",
                studentIdRef: { status: "ACTIVE", deletedAt: null },
                tripIdRef: {
                    status: "PLANNED",
                    startedAt: null,
                    passengerManifestPreparedAt: { not: null },
                },
                OR: [
                    {
                        stopChangeRequestIdRef: {
                            is: {
                                status: "APPROVED",
                                appliedAt: { not: null },
                            },
                        },
                    },
                    { plannedPassengerIdRef: { is: { endedAt: null } } },
                ],
            },
            orderBy: [
                { effectiveTo: "desc" },
                { effectiveFrom: "desc" },
                { versionNo: "desc" },
                { id: "desc" },
            ],
        });
    },
    async supersededCancelledRecoveryDayIds(
        db: Database,
        schoolId: string,
        tripId: string,
        registrationDayIds: string[],
    ) {
        if (!registrationDayIds.length) {
            return new Set<string>();
        }
        const [activeOnAnyNonCancelled, cancelledDays, formerPassengers] =
            await Promise.all([
                db.tripPassenger.findMany({
                    where: {
                        schoolId,
                        registrationDayId: { in: registrationDayIds },
                        effectiveTo: null,
                        tripIdRef: { status: { not: "CANCELLED" } },
                    },
                    select: { registrationDayId: true },
                }),
                manifestRepository.cancelledMoveOutRegistrationDayIds(
                    db,
                    schoolId,
                    tripId,
                    registrationDayIds,
                ),
                db.tripPassenger.findMany({
                    where: {
                        schoolId,
                        tripId,
                        registrationDayId: { in: registrationDayIds },
                        effectiveTo: { not: null },
                        disposition: "EXPECTED",
                    },
                    select: { registrationDayId: true },
                }),
            ]);
        const activeDays = new Set(
            activeOnAnyNonCancelled.map((r) => r.registrationDayId),
        );
        const formerDays = new Set(
            formerPassengers.map((row) => row.registrationDayId),
        );
        const pendingRecoveryDays = [...cancelledDays].filter(
            (dayId) => formerDays.has(dayId) && !activeDays.has(dayId),
        );
        if (!pendingRecoveryDays.length) {
            return new Set<string>();
        }
        const closedRecoverable =
            await manifestRepository.recoveryPassengerHistory(
                db,
                schoolId,
                undefined,
                pendingRecoveryDays,
            );
        const latestOwnerByDay = new Map<string, string>();
        for (const row of closedRecoverable) {
            if (!latestOwnerByDay.has(row.registrationDayId)) {
                latestOwnerByDay.set(row.registrationDayId, row.tripId);
            }
        }
        const superseded = new Set<string>();
        for (const [dayId, ownerTripId] of latestOwnerByDay) {
            if (ownerTripId !== tripId) {
                superseded.add(dayId);
            }
        }
        return superseded;
    },
    async cancelledMoveOutRegistrationDayIds(
        db: Database,
        schoolId: string,
        tripId: string,
        registrationDayIds: string[],
    ) {
        if (!registrationDayIds.length) {
            return new Set<string>();
        }
        const rows = await db.tripPassenger.findMany({
            where: {
                schoolId,
                tripId: { not: tripId },
                registrationDayId: { in: registrationDayIds },
                effectiveTo: null,
                stopChangeRequestId: { not: null },
                stopChangeRequestIdRef: {
                    is: {
                        status: "APPROVED",
                        appliedAt: { not: null },
                    },
                },
                tripIdRef: { status: "CANCELLED" },
            },
            select: { registrationDayId: true },
        });
        return new Set(rows.map((r) => r.registrationDayId));
    },
    async activeRegistrationDayIdsOnOtherTrips(
        db: Database,
        schoolId: string,
        tripId: string,
        registrationDayIds: string[],
    ) {
        if (!registrationDayIds.length) {
            return new Set<string>();
        }
        const rows = await db.tripPassenger.findMany({
            where: {
                schoolId,
                tripId: { not: tripId },
                registrationDayId: { in: registrationDayIds },
                effectiveTo: null,
                tripIdRef: { status: { not: "CANCELLED" } },
            },
            select: { registrationDayId: true },
        });
        return new Set(rows.map((r) => r.registrationDayId));
    },
    close(
        db: Database,
        schoolId: string,
        tripId: string,
        id: string,
        at: Date,
    ) {
        return db.tripPassenger.updateMany({
            where: { schoolId, tripId, id, effectiveTo: null },
            data: { effectiveTo: at },
        });
    },
    create(db: Database, data: Prisma.TripPassengerUncheckedCreateInput) {
        return db.tripPassenger.create({ data });
    },
    mark(
        db: Database,
        schoolId: string,
        id: string,
        version: number,
        at: Date,
        initial: boolean,
    ) {
        return db.trip.updateMany({
            where: {
                schoolId,
                id,
                status: "PLANNED",
                startedAt: null,
                dataVersion: version,
            },
            data: {
                passengerManifestPreparedAt: at,
                ...(initial ? {} : { dataVersion: { increment: 1 } }),
            },
        });
    },
};
