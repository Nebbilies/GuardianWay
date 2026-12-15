import { z } from "zod";
import { instant } from "../../../http/contracts/values";
import { movementKind } from "./attendance.contracts";

export const attendanceStatus = z.enum([
    "NOT_BOARDED",
    "ON_BOARD",
    "ALIGHTED",
    "REVIEW_REQUIRED",
]);

export const manualAttendanceResponse = z.object({
    event: z.object({
        id: z.uuid(),
        tripId: z.uuid(),
        tripPassengerId: z.uuid(),
        studentId: z.uuid(),
        assignmentId: z.uuid(),
        vehicleId: z.uuid(),
        tripStopId: z.uuid().nullable(),
        eventKind: movementKind,
        method: z.literal("MANUAL_ONLINE"),
        occurredAt: instant,
        createdAt: instant,
    }),
    attendanceStatus,
    dataVersion: z.number().int().positive(),
    replayed: z.boolean(),
});

export type AttendanceStatus = z.infer<typeof attendanceStatus>;
