import type { Pupil } from './contracts';

export const directionLabel = { PICKUP: 'Đón', DROPOFF: 'Trả' };
export const tripStatus = {
  PLANNED: 'Dự kiến',
  OPEN: 'Đang chạy',
  COMPLETED: 'Đã kết thúc',
  CANCELLED: 'Đã hủy',
};
export const attendanceLabel = {
  NOT_BOARDED: 'Chưa ghi nhận lên xe',
  ON_BOARD: 'Đã lên xe',
  ALIGHTED: 'Đã xuống xe',
  REVIEW_REQUIRED: 'Cần đối soát',
};
export const dispositionLabel = {
  NONE: 'Chưa có quyết định',
  ABSENT_APPROVED: 'Nghỉ',
  ABSENT_CONFIRMED: 'Đã xác nhận vắng',
  VERIFICATION_PENDING: 'Đang xác minh',
  REVIEW_REQUIRED: 'Cần đối soát',
};
export const eventKind = { BOARD: 'Lên xe', ALIGHT: 'Xuống xe' };
export function time(value: string | null, timeZone: string, date = false) {
  return value
    ? new Intl.DateTimeFormat('vi-VN', {
        timeZone,
        ...(date ? { day: '2-digit', month: '2-digit', year: 'numeric' } : {}),
        hour: '2-digit',
        minute: '2-digit',
        second: date ? '2-digit' : undefined,
      }).format(new Date(value))
    : 'Chưa ghi nhận';
}

type JournalEvidence = Pick<
  NonNullable<Pupil['evidence']>,
  'assignments' | 'movements'
>;

export function journalEntries(evidence: JournalEvidence | null) {
  if (!evidence) return [];
  const vehicles = new Map(
    evidence.assignments.map((segment) => [segment.id, segment.vehicleCode]),
  );
  return evidence.movements
    .flatMap((movement) => {
      const revision =
        movement.effect === 'REPLACED' ? movement.revisions.at(-1) : undefined;
      const event =
        movement.effect === 'RECORDED'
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
