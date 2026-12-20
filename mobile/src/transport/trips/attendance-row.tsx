import { useRef } from 'react';
import { AccessibilityInfo, Platform, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/app-text';
import { Stack } from '@/components/stack';
import { Button, StatusBadge } from '@/components/ui';
import { MaterialIcon } from '@/components/ui/material-icon';
import { colors, spacing } from '@/constants/theme';

import {
  resolveAttendanceRowAction,
  type AttendancePassenger,
} from './attendance-action';
import type { DriverTripApiError } from './api';
import type {
  AttendanceEntry,
  AttendanceOperation,
} from './attendance-session';
import type { AttendanceKind, AttendanceStatus } from './contracts';

export type { AttendancePassenger };

const labels: Record<AttendanceStatus, string> = {
  NOT_BOARDED: 'Chưa lên xe',
  ON_BOARD: 'Đang trên xe',
  ALIGHTED: 'Đã xuống xe',
  REVIEW_REQUIRED: 'Cần kiểm tra',
};

export function attendanceError(error: DriverTripApiError) {
  switch (error.code) {
    case 'ATTENDANCE_TIME_INVALID':
      return 'Kiểm tra đồng hồ thiết bị. Nếu ghi nhận muộn, liên hệ điều phối.';
    case 'ATTENDANCE_TRANSITION_INVALID':
      return 'Lượt lên hoặc xuống không phù hợp. Kiểm tra danh sách vừa tải.';
    case 'ATTENDANCE_OPERATION_CONFLICT':
      return 'Không xác minh được lượt gửi này. Liên hệ điều phối.';
    case 'TRIP_NOT_OPEN':
      return 'Chuyến đã đổi trạng thái. Kiểm tra lại thông tin chuyến.';
    case 'ATTENDANCE_CONTEXT_INVALID':
    case 'NOT_FOUND':
      return 'Danh sách hoặc phân công đã thay đổi. Kiểm tra thông tin vừa tải.';
    case 'VALIDATION_ERROR':
      return 'Kiểm tra lý do và điểm thực tế đã chọn.';
    default:
      return 'Chưa ghi nhận được. Tải lại danh sách trước khi tiếp tục.';
  }
}

export function AttendanceRow({
  passenger,
  entry,
  rosterVersion,
  canRecord,
  refreshPending,
  onChoose,
  onRetry,
}: {
  passenger: AttendancePassenger;
  entry?: AttendanceEntry;
  rosterVersion: number;
  canRecord: boolean;
  refreshPending: boolean;
  onChoose: (event: AttendanceKind, returnFocus: () => void) => void;
  onRetry: (operation: AttendanceOperation) => void;
}) {
  const row = useRef<View>(null);
  const { status, action, isAbsent, lateAbsenceBoard } =
    resolveAttendanceRowAction(passenger, entry, rosterVersion);
  const label =
    action === 'BOARD'
      ? lateAbsenceBoard
        ? 'Vẫn lên xe'
        : 'Lên xe'
      : 'Xuống xe';
  const tone =
    action === 'BOARD' ? (lateAbsenceBoard ? 'warning' : 'info') : 'success';
  const statusText =
    status === 'NOT_BOARDED' && passenger.disposition !== 'EXPECTED'
      ? 'Không còn trong lịch đón trả'
      : labels[status];

  return (
    <View ref={row} tabIndex={-1} style={styles.studentRow}>
      <Stack gap="xs" style={styles.studentText}>
        <AppText variant="compact">{passenger.studentName}</AppText>
        {isAbsent ? (
          <Stack gap="xs" accessibilityLiveRegion="polite">
            <StatusBadge status="danger" label="Nghỉ" />
            {lateAbsenceBoard && (
              <AppText variant="label" tone="muted">
                Duyệt nghỉ sau khi mở chuyến
              </AppText>
            )}
          </Stack>
        ) : (
          <AppText
            variant="label"
            accessibilityLiveRegion="polite"
            tone={
              status === 'REVIEW_REQUIRED'
                ? 'warning'
                : status === 'ON_BOARD' || status === 'ALIGHTED'
                  ? 'success'
                  : 'muted'
            }
          >
            {statusText}
          </AppText>
        )}
        {status === 'REVIEW_REQUIRED' && (
          <AppText variant="label" tone="muted">
            Liên hệ điều phối.
          </AppText>
        )}
        {entry?.kind === 'unconfirmed' && (
          <AppText
            accessibilityLiveRegion="polite"
            variant="compact"
            tone="warning"
          >
            Chưa xác nhận
          </AppText>
        )}
        {entry?.kind === 'sending' && (
          <AppText
            accessibilityLiveRegion="polite"
            variant="compact"
            tone="muted"
          >
            Đang ghi nhận…
          </AppText>
        )}
        {entry?.kind === 'rejected' && (
          <AppText accessibilityRole="alert" variant="compact" tone="danger">
            {attendanceError(entry.error)}
          </AppText>
        )}
      </Stack>
      {entry?.kind === 'unconfirmed' ? (
        <Button
          variant="secondary"
          size="compact"
          style={styles.action}
          tone="warning"
          disabled={refreshPending}
          accessibilityLabel={'Gửi lại cho ' + passenger.studentName}
          leftIcon={
            <MaterialIcon
              name="refresh"
              color={refreshPending ? colors.textDisabled : colors.warning}
              size={16}
            />
          }
          onPress={() => onRetry(entry.operation)}
        >
          Gửi lại
        </Button>
      ) : entry?.kind !== 'sending' && canRecord && action ? (
        <Button
          variant="secondary"
          size="compact"
          style={styles.action}
          tone={tone}
          disabled={refreshPending}
          accessibilityLabel={
            lateAbsenceBoard
              ? 'Ghi nhận lên xe thực tế cho ' + passenger.studentName
              : label + ' cho ' + passenger.studentName
          }
          leftIcon={
            <MaterialIcon
              name={action === 'BOARD' ? 'login' : 'logout'}
              color={refreshPending ? colors.textDisabled : colors[tone]}
              size={16}
            />
          }
          onPress={() =>
            onChoose(action, () => {
              if (Platform.OS === 'web') row.current?.focus();
              else if (row.current) {
                // Keep screen-reader focus in the itinerary at the selected row.
                AccessibilityInfo.sendAccessibilityEvent(row.current, 'focus');
              }
            })
          }
        >
          {label}
        </Button>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  studentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    gap: spacing.sm,
  },
  studentText: { flex: 1, minWidth: 0 },
  action: { borderWidth: 1, minWidth: 72, paddingHorizontal: spacing.sm },
});
