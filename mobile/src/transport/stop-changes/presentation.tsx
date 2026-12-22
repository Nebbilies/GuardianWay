import { router } from 'expo-router';
import { ActivityIndicator, View } from 'react-native';

import { AppText } from '@/components/app-text';
import { Stack } from '@/components/stack';
import { Alert, Button, type StatusKind } from '@/components/ui';
import { MaterialIcon } from '@/components/ui/material-icon';
import { useTheme } from '@/hooks/use-theme';
import { directionLabels, formatCivilDate } from '../registrations/draft';
import type { StopChange } from './api';

export function backToRequests() {
  if (router.canGoBack()) router.back();
  else router.replace('/stop-changes');
}

const statusData = {
  PENDING: ['warning', 'schedule', 'Chờ duyệt'],
  APPROVED: ['success', 'check', 'Đã duyệt'],
  REJECTED: ['danger', 'close', 'Từ chối'],
} as const satisfies Record<StopChange['status'], [StatusKind, string, string]>;

export function RequestStatus({ status }: { status: StopChange['status'] }) {
  const [tone, icon, label] = statusData[status];
  const { colors, radius, spacing } = useTheme();
  return (
    <View
      style={{
        alignSelf: 'flex-start',
        backgroundColor: colors[`${tone}Surface`],
        borderRadius: radius.sm,
        paddingHorizontal: spacing.sm,
        paddingVertical: spacing.xs,
      }}
    >
      <Stack direction="row" align="center" gap="xs">
        <MaterialIcon name={icon} color={colors[tone]} size={16} />
        <AppText variant="label" tone={tone}>
          {label}
        </AppText>
      </Stack>
    </View>
  );
}

export function Point({
  label,
  point,
}: {
  label: string;
  point: { name: string; address: string };
}) {
  const { colors } = useTheme();
  return (
    <Stack direction="row" gap="sm">
      <MaterialIcon name="location_on" color={colors.textMuted} />
      <Stack gap="xs" style={{ flex: 1 }}>
        <AppText variant="label" tone="muted">
          {label}
        </AppText>
        <AppText variant="compact">{point.name}</AppText>
        {point.address ? (
          <AppText tone="muted" variant="compact">
            {point.address}
          </AppText>
        ) : null}
      </Stack>
    </Stack>
  );
}

export function RequestSummary({
  request,
  full = false,
}: {
  request: StopChange;
  full?: boolean;
}) {
  return (
    <Stack gap="md">
      <Stack gap="xs">
        <AppText
          variant="componentTitle"
          accessibilityRole={full ? 'header' : undefined}
        >
          {request.student.name}
        </AppText>
        <AppText variant="compact" tone="muted">
          {formatCivilDate(request.serviceDate)},{' '}
          {directionLabels[request.direction]}
        </AppText>
      </Stack>
      <RequestStatus status={request.status} />
      {full ? (
        <>
          <Point label="Điểm lúc gửi" point={request.fromStop} />
          <Point label="Điểm xin đổi" point={request.requestedStop} />
          {request.reviewNote && (
            <Stack gap="xs">
              <AppText variant="label" tone="muted">
                Phản hồi của điều phối
              </AppText>
              <AppText>{request.reviewNote}</AppText>
            </Stack>
          )}
          <AppText variant="compact" tone="muted">
            Đã gửi {new Date(request.submittedAt).toLocaleString('vi-VN')}
          </AppText>
          {request.reviewedAt && (
            <AppText variant="compact" tone="muted">
              Đã xử lý {new Date(request.reviewedAt).toLocaleString('vi-VN')}
            </AppText>
          )}
        </>
      ) : (
        <AppText variant="compact">{request.requestedStop.name}</AppText>
      )}
    </Stack>
  );
}

export function LoadState({
  error,
  onRetry,
}: {
  error?: string;
  onRetry: () => void;
}) {
  const { colors } = useTheme();
  if (!error)
    return (
      <ActivityIndicator
        color={colors.primary}
        accessibilityLabel="Đang tải dữ liệu đổi điểm"
      />
    );
  return (
    <Alert
      severity="warning"
      title="Chưa tải được dữ liệu"
      action={
        <Button variant="secondary" onPress={onRetry}>
          Thử lại
        </Button>
      }
    >
      {error}
    </Alert>
  );
}
