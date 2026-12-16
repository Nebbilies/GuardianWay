import type { Prisma } from "@prisma/client";
import type { Database } from "../../../config/database";

export const reconciliationRepository = {
    assignments(db: Database, schoolId: string, tripId: string) {
        return db.tripAssignment.findMany({
            where: { schoolId, tripId },
            orderBy: [{ effectiveFrom: "asc" }, { id: "asc" }],
            select: {
                id: true,
                driverId: true,
                vehicleId: true,
                effectiveFrom: true,
                effectiveTo: true,
                driverIdRef: { select: { accountId: true } },
                vehicleIdRef: {
                    select: { id: true, code: true, plateNumber: true },
                },
                TrackingSessionByAssignmentId: {
                    where: { schoolId },
                    select: {
                        id: true,
                        assignmentId: true,
                        sourceAccountId: true,
                        effectiveFrom: true,
                        effectiveTo: true,
                        startedAt: true,
                        endedAt: true,
                    },
                },
            },
        });
    },
    students(db: Database, schoolId: string, ids: string[]) {
        return db.student.findMany({
            where: { schoolId, id: { in: ids } },
            select: { id: true, studentCode: true, fullName: true },
            orderBy: [{ studentCode: "asc" }, { id: "asc" }],
        });
    },
    saved(db: Database, schoolId: string, tripId: string, id: string) {
        return db.tripReconciliation.findFirst({
            where: {
                schoolId,
                tripId,
                id,
                purpose: "CLOSE_CHECK",
                result: "ELIGIBLE",
            },
            select: {
                id: true,
                evaluatedDataVersion: true,
                evaluatedAt: true,
                performedById: true,
                vehicleCheckById: true,
                vehicleCheckConfirmedAt: true,
                vehicleCheckScope: true,
                ReconciliationItemByReconciliationId: {
                    where: { schoolId },
                    select: {
                        studentId: true,
                        result: true,
                        tripPassengerId: true,
                        ReconciliationEvidenceByItemId: {
                            where: { schoolId },
                            select: {
                                attendanceEventIdRef: {
                                    select: {
                                        tripId: true,
                                        studentId: true,
                                        eventKind: true,
                                        tripPassengerId: true,
                                    },
                                },
                            },
                        },
                    },
                },
            },
        });
    },
    createCheck(
        db: Database,
        data: Prisma.TripReconciliationUncheckedCreateInput,
    ) {
        return db.tripReconciliation.create({ data, select: { id: true } });
    },
    createItems(
        db: Database,
        data: Prisma.ReconciliationItemCreateManyInput[],
    ) {
        return db.reconciliationItem.createMany({ data });
    },
    createEvidence(
        db: Database,
        data: Prisma.ReconciliationEvidenceCreateManyInput[],
    ) {
        return db.reconciliationEvidence.createMany({ data });
    },
    endSession(
        db: Database,
        schoolId: string,
        session: {
            id: string;
            assignmentId: string;
            effectiveFrom: Date;
            startedAt: Date;
            sourceAccountId: string;
        },
        at: Date,
    ) {
        return db.trackingSession.updateMany({
            where: {
                schoolId,
                id: session.id,
                assignmentId: session.assignmentId,
                sourceAccountId: session.sourceAccountId,
                effectiveFrom: session.effectiveFrom,
                startedAt: session.startedAt,
                effectiveTo: null,
                endedAt: null,
            },
            data: { effectiveTo: at, endedAt: at },
        });
    },
    endAssignment(
        db: Database,
        schoolId: string,
        tripId: string,
        assignment: {
            id: string;
            effectiveFrom: Date;
            effectiveTo: Date | null;
        },
        at: Date,
    ) {
        return db.tripAssignment.updateMany({
            where: {
                schoolId,
                tripId,
                id: assignment.id,
                effectiveFrom: assignment.effectiveFrom,
                effectiveTo: assignment.effectiveTo,
            },
            data: { effectiveTo: at },
        });
    },
    complete(
        db: Database,
        trip: { id: string; schoolId: string; dataVersion: number },
        startedAt: Date,
        closedReconciliationId: string,
        completedAt: Date,
    ) {
        return db.trip.updateMany({
            where: {
                schoolId: trip.schoolId,
                id: trip.id,
                dataVersion: trip.dataVersion,
                status: "OPEN",
                startedAt,
                completedAt: null,
                closedReconciliationId: null,
                cancelledAt: null,
                cancelledById: null,
                cancellationReason: null,
            },
            data: {
                status: "COMPLETED",
                completedAt,
                closedReconciliationId,
                dataVersion: { increment: 1 },
            },
        });
    },
};
