import { useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { AppText } from '@/components/app-text';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppHeader } from '@/components/app-header';
import { BottomActionBar } from '@/components/bottom-action-bar';
import { Stack } from '@/components/stack';
import { Alert, Button, StatusBadge } from '@/components/ui';
import { MaterialIcon } from '@/components/ui/material-icon';
import { colors, radius, spacing, theme } from '@/constants/theme';

import type { Registration } from './contracts';
import { directionLabels, formatCivilDate, serviceDirections } from './draft';

type RegistrationPageContent =
  | { children: ReactNode; renderList?: never }
  | {
      children?: never;
      renderList: (contentStyle: StyleProp<ViewStyle>) => ReactNode;
    };

export function RegistrationPage({
  title,
  schoolName,
  onBack,
  footer,
  tabbed = false,
  children,
  renderList,
}: {
  title: string;
  schoolName?: string | null;
  onBack?: () => void;
  footer?: ReactNode;
  tabbed?: boolean;
} & RegistrationPageContent) {
  const contentStyle = [
    styles.body,
    tabbed && Platform.OS === 'web' && styles.webTabInset,
  ];

  return (
    <KeyboardAvoidingView
      behavior={footer && Platform.OS === 'ios' ? 'padding' : undefined}
      style={styles.page}
    >
      <AppHeader title={title} subtitle={schoolName} onBack={onBack} />
      <SafeAreaView
        style={styles.flex}
        edges={footer ? ['left', 'right'] : ['left', 'right', 'bottom']}
      >
        {renderList ? (
          renderList(contentStyle)
        ) : (
          <ScrollView
            contentContainerStyle={contentStyle}
            keyboardShouldPersistTaps="handled"
          >
            <Stack gap="lg">{children}</Stack>
          </ScrollView>
        )}
      </SafeAreaView>
      {footer ? (
        <BottomActionBar testID="registration-actions">
          {footer}
        </BottomActionBar>
      ) : null}
    </KeyboardAvoidingView>
  );
}

export function RegistrationLoadState({
  error,
  onRetry,
}: {
  error?: string;
  onRetry?: () => void;
}) {
  return error ? (
    <Stack gap="sm">
      <Alert severity="danger" title="Chưa tải được dữ liệu">
        {error}
      </Alert>
      {onRetry ? (
        <Button variant="secondary" onPress={onRetry}>
          Thử lại
        </Button>
      ) : null}
    </Stack>
  ) : (
    <Stack direction="row" gap="sm" align="center">
      <ActivityIndicator color={colors.primary} />
      <AppText tone="muted">Đang tải đăng ký xe…</AppText>
    </Stack>
  );
}

export const registrationStatuses = {
  PENDING: { status: 'warning', label: 'Chờ duyệt' },
  APPROVED: { status: 'success', label: 'Đã duyệt' },
  REJECTED: { status: 'danger', label: 'Từ chối' },
} as const;

export function RegistrationStatus({
  status,
}: {
  status: Registration['status'];
}) {
  return <StatusBadge {...registrationStatuses[status]} />;
}

export function summarizeRegistration(registration: Registration) {
  const dates = [
    ...new Set(registration.days.map((day) => day.serviceDate)),
  ].sort();
  const first = dates[0];
  const last = dates.at(-1);
  const directions = serviceDirections.filter((direction) =>
    registration.days.some((day) => day.direction === direction),
  );
  const period =
    first && last
      ? [first, ...(last === first ? [] : [last])]
          .map(formatCivilDate)
          .join(' – ')
      : '';
  const direction =
    directions.length === 2
      ? 'Cả hai chiều'
      : directions[0]
        ? directionLabels[directions[0]]
        : '';
  return { dates, period, direction };
}

export function FieldError({ message }: { message?: string }) {
  return message ? (
    <AppText variant="label" tone="danger" accessibilityLiveRegion="polite">
      {message}
    </AppText>
  ) : null;
}

export function SelectField({
  label,
  value,
  placeholder,
  error,
  disabled = false,
  onPress,
}: {
  label: string;
  value?: string;
  placeholder: string;
  error?: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  const [focused, setFocused] = useState(false);

  return (
    <Stack gap="xs" style={styles.flex}>
      <AppText variant="label" tone="muted">
        {label}
      </AppText>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityValue={{ text: value || placeholder }}
        accessibilityState={{ disabled }}
        disabled={disabled}
        hitSlop={2}
        onPress={onPress}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={({ pressed }) => [
          styles.control,
          disabled && { backgroundColor: colors.surfaceMuted },
          pressed && styles.controlPressed,
          error && styles.controlError,
          focused && styles.focused,
        ]}
      >
        <AppText
          variant="compact"
          tone={value ? 'default' : 'muted'}
          style={styles.flex}
        >
          {value || placeholder}
        </AppText>
        <MaterialIcon name="chevron_right" size={16} />
      </Pressable>
      <FieldError message={error} />
    </Stack>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  page: { flex: 1, backgroundColor: colors.surface },
  body: {
    width: '100%',
    maxWidth: theme.maxContentWidth,
    alignSelf: 'center',
    padding: spacing.lg,
  },
  webTabInset: { paddingBottom: spacing.layout + spacing.xxl },
  control: {
    minHeight: theme.compactControlHeight,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    flexDirection: 'row',
    gap: spacing.sm,
    alignItems: 'center',
  },
  controlError: { borderColor: colors.danger },
  focused: { borderColor: colors.focus },
  controlPressed: { backgroundColor: colors.surfaceSelected },
});
