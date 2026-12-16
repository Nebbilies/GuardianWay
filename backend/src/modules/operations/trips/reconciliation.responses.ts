import { z } from "zod";
import { instant, localDate } from "../../../http/contracts/values";
import { movementKind } from "./attendance.contracts";
import { attendanceStatus } from "./attendance.responses";

const trip = z.object({
    id: z.uuid(),
    direction: z.enum(["PICKUP", "DROPOFF"]),
    dataVersion: z.number().int().positive(),
});
const count = z.number().int().nonnegative();

export const reconciliationPreview = z.object({
    trip: trip.extend({
        status: z.literal("OPEN"),
        startedAt: instant,
        serviceDate: localDate,
    }),
    assignment: z.object({
        id: z.uuid(),
        driverId: z.uuid(),
        vehicleId: z.uuid(),
    }),
    vehiclesToCheck: z
        .array(
            z.object({
                id: z.uuid(),
                code: z.string(),
                plateNumber: z.string(),
            }),
        )
        .nonempty(),
    students: z.array(
        z.object({
            student: z.object({
                id: z.uuid(),
                code: z.string(),
                name: z.string(),
            }),
            tripPassengerId: z.uuid().nullable(),
            attendanceStatus: attendanceStatus.exclude(["NOT_BOARDED"]),
            movements: z.array(
                z.object({ kind: movementKind, occurredAt: instant }),
            ),
            blockingCode: z
                .enum([
                    "TRIP_STUDENTS_ON_BOARD",
                    "TRIP_RECONCILIATION_REQUIRED",
                ])
                .nullable(),
        }),
    ),
    summary: z.object({
        reconciledCount: count,
        onBoardCount: count,
        reviewRequiredCount: count,
        readyForVehicleCheck: z.boolean(),
        vehicleCheckConfirmed: z.literal(false),
    }),
});

export const tripCompletionReceipt = z.object({
    trip: trip.extend({
        status: z.literal("COMPLETED"),
        completedAt: instant,
    }),
    reconciliation: z.object({
        id: z.uuid(),
        evaluatedDataVersion: count,
        result: z.literal("ELIGIBLE"),
        reconciledCount: count,
        vehicleCheckConfirmedAt: instant,
        vehicleIds: z.array(z.uuid()).nonempty(),
    }),
});

export const reconciliationResponse = z.union([
    reconciliationPreview,
    tripCompletionReceipt,
]);
