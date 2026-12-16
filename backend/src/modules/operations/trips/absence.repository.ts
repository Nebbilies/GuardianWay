import type { Database } from "../../../config/database";

export const absenceRepository = {
    candidates(
        db: Database,
        schoolId: string,
        studentId: string,
        date: Date,
        direction: string,
    ) {
        return db.tripPassenger.findMany({
            where: {
                schoolId,
                studentId,
                effectiveTo: null,
                tripIdRef: { serviceDate: date, direction },
            },
        });
    },
    history(db: Database, schoolId: string, tripId: string) {
        return db.tripPassenger.findMany({ where: { schoolId, tripId } });
    },
    request(db: Database, schoolId: string, id: string) {
        return db.absenceRequest.findFirst({ where: { schoolId, id } });
    },
    createRequest(
        db: Database,
        data: {
            schoolId: string;
            registrationDayId: string;
            tripId: string;
            submittedById: string;
            submittedAt: Date;
            appliedAt: Date;
            reason?: string;
            status: string;
        },
    ) {
        return db.absenceRequest.create({ data });
    },
    close(db: Database, id: string, at: Date) {
        return db.tripPassenger.update({
            where: { id },
            data: { effectiveTo: at },
        });
    },
    createPassenger(
        db: Database,
        data: import("@prisma/client").Prisma.TripPassengerUncheckedCreateInput,
    ) {
        return db.tripPassenger.create({ data });
    },
    bump(db: Database, id: string) {
        return db.trip.update({
            where: { id },
            data: { dataVersion: { increment: 1 } },
        });
    },
};
