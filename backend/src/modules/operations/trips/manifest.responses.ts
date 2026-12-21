import { z } from "zod";
import { instant, localDate } from "../../../http/contracts/values";
import { attendanceStatus } from "./attendance.responses";
import { movementKind } from "./attendance.contracts";

const reference = z.object({
    id: z.uuid(),
    code: z.string(),
    name: z.string(),
});
export const manifestSchema = z.object({
    trip: z.object({
        id: z.uuid(),
        serviceDate: localDate,
        direction: z.enum(["PICKUP", "DROPOFF"]),
        status: z.enum(["PLANNED", "OPEN", "COMPLETED", "CANCELLED"]),
        completedAt: instant.nullable(),
        cancellationReason: z.string().nullable(),
        dataVersion: z.number().int().positive(),
        passengerManifestPrepared: z.boolean(),
        passengerManifestPreparedAt: instant.nullable(),
    }),
    passengers: z.array(
        z.object({
            id: z.uuid(),
            student: reference,
            stop: reference,
            registrationDayId: z.uuid(),
            plannedPassengerId: z.uuid().nullable(),
            tripStopId: z.uuid(),
            versionNo: z.number().int().positive(),
            disposition: z.string().min(1),
            lateAbsenceApproved: z.boolean(),
            sequenceNo: z.number().int().positive(),
            plannedAt: instant,
            attendanceStatus,
            attendance: z.array(
                z.object({
                    kind: movementKind,
                    occurredAt: instant,
                }),
            ),
        }),
    ),
});
