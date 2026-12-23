import { Linking, StyleSheet, View } from 'react-native';
import { useStore } from 'zustand';
import { AppText } from '@/components/app-text';
import { Stack } from '@/components/stack';
import { Alert, Button, StatusBadge } from '@/components/ui';
import { MaterialIcon } from '@/components/ui/material-icon';
import { colors, spacing } from '@/constants/theme';
import { useDriverGps } from './gps-runtime';
import { displayHour } from './trip-schedule';

const copy = {
  checking: { label: 'Đang kiểm tra GPS', tone: 'info', icon: 'schedule' },
  waiting: { label: 'Đang chờ vị trí', tone: 'info', icon: 'location_on' },
  sent: { label: 'Đã gửi vị trí', tone: 'success', icon: 'check' },
  offline: {
    label: 'GPS mất kết nối',
    tone: 'warning',
    icon: 'location_on',
    detail: 'Vị trí mới sẽ được gửi khi có mạng.',
  },
  permission: {
    label: 'GPS chưa hoạt động',
    tone: 'danger',
    icon: 'location_on',
    detail: 'Cấp quyền vị trí để gửi GPS cho chuyến.',
    action: 'Cấp quyền vị trí',
  },
  settings: {
    label: 'GPS chưa hoạt động',
    tone: 'danger',
    icon: 'location_on',
    detail: 'Cho phép GuardianWay dùng vị trí khi mở ứng dụng.',
    action: 'Mở cài đặt',
  },
  services: {
    label: 'GPS chưa hoạt động',
    tone: 'danger',
    icon: 'location_on',
    detail: 'Bật dịch vụ vị trí trên điện thoại, rồi thử lại.',
    action: 'Thử lại GPS',
  },
  paused: { label: 'GPS tạm dừng', tone: 'warning', icon: 'schedule' },
  unconfirmed: {
    label: 'Chưa xác nhận gửi',
    tone: 'warning',
    icon: 'schedule',
    detail: 'Đang chờ lần gửi vị trí tiếp theo.',
  },
  unavailable: {
    label: 'GPS đã dừng',
    tone: 'warning',
    icon: 'smartphone',
    detail: 'Tải lại chuyến để kiểm tra phiên GPS.',
    action: 'Kiểm tra lại GPS',
  },
  unsupported: {
    label: 'GPS chưa hoạt động',
    tone: 'info',
    icon: 'smartphone',
    detail:
      'Mở chuyến trong ứng dụng GuardianWay trên điện thoại để gửi vị trí.',
  },
  stopped: { label: 'Đang kiểm tra GPS', tone: 'info', icon: 'schedule' },
} as const;

export function GpsStatus({
  tripId,
  timezone,
}: {
  tripId: string;
  timezone: string | null;
}) {
  const tracking = useDriverGps();
  const state = useStore(tracking.store);
  const status = state.tripId === tripId ? state.status : 'checking';
  const quality = state.tripId === tripId ? state.quality : null;
  const last = state.tripId === tripId ? state.lastSentAt : null;
  const message =
    status === 'sent' && quality && quality !== 'ACCEPTED'
      ? ({
          tone: 'warning',
          icon: 'location_on',
          label:
            quality === 'LOW_ACCURACY'
              ? 'Đã gửi, độ chính xác thấp'
              : 'Đã gửi, điểm đến trễ',
        } as const)
      : copy[status];
  const needsPermission = status === 'permission' || status === 'settings';
  const action = 'action' in message && (
    <Button
      variant={needsPermission ? 'primary' : 'secondary'}
      size="compact"
      onPress={() => {
        if (status === 'settings')
          void Linking.openSettings().catch(() => undefined);
        else tracking.retryAccess();
      }}
    >
      {message.action}
    </Button>
  );
  const lastSent = last && timezone && (
    <AppText variant="compact" tone="muted" style={styles.time}>
      Lần gửi gần nhất lúc {displayHour(last, timezone)}
    </AppText>
  );

  if ((needsPermission || status === 'services') && 'detail' in message) {
    return (
      <Alert
        severity="warning"
        title={message.label}
        action={action}
        accentBorder={false}
      >
        <Stack gap="xs">
          <AppText variant="compact">{message.detail}</AppText>
          {lastSent}
        </Stack>
      </Alert>
    );
  }

  return (
    <Stack gap="xs" style={styles.status}>
      <View style={styles.label} accessibilityLiveRegion="polite">
        <MaterialIcon name={message.icon} color={colors[message.tone]} />
        <StatusBadge status={message.tone} label={message.label} />
      </View>
      {'detail' in message && (
        <AppText variant="compact" tone="muted">
          {message.detail}
        </AppText>
      )}
      {lastSent}
      {action}
    </Stack>
  );
}

const styles = StyleSheet.create({
  status: { gap: spacing.xs },
  label: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  time: { fontVariant: ['tabular-nums'] },
});
