import { AppText } from '@/components/app-text';
import { Stack } from '@/components/stack';
import { StatusBadge } from '@/components/ui';
import { directionLabels, formatCivilDate } from '../registrations/draft';
import type { AbsenceDetail, AbsenceReceipt } from './contracts';

function formatInstant(value: string, timezone?: string, showDate = false) {
  const options: Intl.DateTimeFormatOptions = {
    hour: '2-digit',
    minute: '2-digit',
    ...(showDate ? { day: '2-digit', month: '2-digit', year: 'numeric' } : {}),
  };
  const date = new Date(value);
  try {
    return new Intl.DateTimeFormat('vi-VN', {
      ...options,
      timeZone: timezone,
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat('vi-VN', options).format(date);
  }
}

export function AbsenceOutcome({
  result,
  detail,
  studentName,
  heading = false,
}: {
  result: AbsenceReceipt;
  detail?: AbsenceDetail;
  studentName: string;
  heading?: boolean;
}) {
  const applied = result.status === 'APPLIED';
  const trip = detail?.relatedTrip;
  return (
    <Stack gap="sm">
      <AppText
        variant="componentTitle"
        accessibilityRole={heading ? 'header' : undefined}
      >
        {studentName}
      </AppText>
      <AppText tone="muted">
        {directionLabels[result.direction]},{' '}
        {formatCivilDate(result.serviceDate)}
      </AppText>
      <StatusBadge
        status={applied ? 'success' : 'warning'}
        label={applied ? 'Đã áp dụng' : 'Chờ điều phối xử lý'}
      />
      {detail && (
        <AppText variant="label" tone="muted">
          Đã gửi lúc {formatInstant(detail.submittedAt, trip?.timezone, true)}
        </AppText>
      )}
      {trip?.status === 'CANCELLED' ? (
        <AppText variant="compact" tone="warning">
          Chuyến liên quan đã hủy. Liên hệ nhà trường nếu cần báo nghỉ cho
          chuyến thay thế.
        </AppText>
      ) : trip ? (
        <AppText variant="label" tone="muted">
          Giờ dự kiến của chuyến{' '}
          {formatInstant(trip.plannedStartAt, trip.timezone)}
        </AppText>
      ) : null}
    </Stack>
  );
}
