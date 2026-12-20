import type { PupilResult } from "./contracts";

export const tripStatus = {
    PLANNED: "Dự kiến",
    OPEN: "Đang chạy",
    COMPLETED: "Đã kết thúc",
    CANCELLED: "Đã hủy",
};
export const attendanceLabel = {
    NOT_BOARDED: "Chưa ghi nhận",
    ON_BOARD: "Đã lên",
    ALIGHTED: "Đã xuống",
    REVIEW_REQUIRED: "Cần đối soát",
};
export const dispositionLabel = {
    NONE: "",
    ABSENT_APPROVED: "Nghỉ",
    ABSENT_CONFIRMED: "Vắng",
    VERIFICATION_PENDING: "Chờ xác minh",
    REVIEW_REQUIRED: "Cần đối soát",
};
export const directionLabel = { PICKUP: "Đón", DROPOFF: "Trả" };
export function displayDate(value: string) {
    return value.split("-").reverse().join("/");
}
export function timestamp(
    value: string | null | undefined,
    timeZone: string,
    date = false,
) {
    return value
        ? new Intl.DateTimeFormat("vi-VN", {
              timeZone,
              ...(date
                  ? { day: "2-digit", month: "2-digit", year: "numeric" }
                  : {}),
              hour: "2-digit",
              minute: "2-digit",
              second: date ? "2-digit" : undefined,
          }).format(new Date(value))
        : "Chưa ghi nhận";
}
export const movementLabel = { BOARD: "Lên xe", ALIGHT: "Xuống xe" };

type JournalEvidence = Pick<
    NonNullable<PupilResult["evidence"]>,
    "assignments" | "movements"
>;

export function journalEntries(evidence: JournalEvidence | null) {
    if (!evidence) return [];
    const vehicles = new Map(
        evidence.assignments.map((segment) => [
            segment.id,
            segment.vehicleCode,
        ]),
    );
    return evidence.movements
        .flatMap((movement) => {
            const revision =
                movement.effect === "REPLACED"
                    ? movement.revisions.at(-1)
                    : undefined;
            const event =
                movement.effect === "RECORDED"
                    ? movement.original
                    : revision?.replacement;
            const id = revision?.id ?? movement.eventId;
            if (!id || !event?.kind) return [];
            return [
                {
                    id,
                    kind: event.kind,
                    occurredAt: event.occurredAt,
                    vehicleCode: event.assignmentId
                        ? (vehicles.get(event.assignmentId) ?? null)
                        : null,
                    stopName: event.stop?.name ?? null,
                },
            ];
        })
        .sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
}
