import { useRef, useState } from 'react';
import {
  AccessibilityInfo,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '@/components/app-text';
import { BottomActionBar } from '@/components/bottom-action-bar';
import { Stack } from '@/components/stack';
import { Alert, Button, TextField } from '@/components/ui';
import { MaterialIcon } from '@/components/ui/material-icon';
import { colors, radius, spacing, theme } from '@/constants/theme';

import type { AttendanceKind, DriverTripDetail } from './contracts';
import { displayHour } from './trip-schedule';

type AttendanceFormProps = {
  studentName: string;
  eventKind: AttendanceKind;
  lateAbsence?: boolean;
  occurredAt: string;
  vehicle: string;
  timezone: string;
  stops: DriverTripDetail['stops'];
  busy: boolean;
  canConfirm: boolean;
  error?: string;
  onClose: () => void;
  onConfirm: (reason: string, stopId?: string) => void;
};

export function AttendanceForm({
  studentName,
  eventKind,
  lateAbsence = false,
  occurredAt,
  vehicle,
  timezone,
  stops,
  busy,
  canConfirm,
  error,
  onClose,
  onConfirm,
}: AttendanceFormProps) {
  const [reason, setReason] = useState('');
  const [showReasonError, setShowReasonError] = useState(false);
  const [showStops, setShowStops] = useState(false);
  const [stopId, setStopId] = useState<string>();
  const heading = useRef<Text>(null);
  const stopToggle = useRef<View>(null);
  const selectedStop = stops.find((stop) => stop.id === stopId);
  const action =
    eventKind === 'BOARD'
      ? lateAbsence
        ? 'Ghi nhận lên xe thực tế'
        : 'Lên xe'
      : 'Xuống xe';

  function chooseStop(id?: string) {
    setStopId(id);
    setShowStops(false);
    stopToggle.current?.focus();
  }

  function confirm() {
    const trimmed = reason.trim();
    if (trimmed.length === 0 || trimmed.length > 1000) {
      setShowReasonError(true);
      return;
    }
    onConfirm(trimmed, stopId);
  }

  return (
    <Modal
      transparent
      animationType="none"
      onRequestClose={() => {
        if (!busy) onClose();
      }}
      onShow={() => {
        if (Platform.OS === 'web') heading.current?.focus();
        else if (heading.current) {
          AccessibilityInfo.sendAccessibilityEvent(heading.current, 'focus');
        }
      }}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.overlay}
      >
        <SafeAreaView
          edges={['left', 'right']}
          style={styles.sheet}
          accessibilityViewIsModal
          aria-modal
        >
          <View style={styles.header}>
            <Text
              ref={heading}
              accessibilityRole="header"
              tabIndex={-1}
              style={[styles.title, theme.typography.sectionTitle]}
            >
              {action}
            </Text>
            <Button
              variant="secondary"
              size="compact"
              disabled={busy}
              leftIcon={
                <MaterialIcon
                  name="close"
                  color={busy ? colors.textDisabled : colors.primary}
                  size={16}
                />
              }
              onPress={onClose}
            >
              Hủy
            </Button>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled">
            <Stack gap="lg" style={styles.content}>
              <Stack gap="xs">
                <AppText variant="componentTitle">{studentName}</AppText>
                <Stack direction="row" gap="sm" align="center">
                  <MaterialIcon name="directions_bus" size={16} />
                  <AppText tone="muted" variant="compact">
                    Xe {vehicle}
                  </AppText>
                </Stack>
                <Stack direction="row" gap="sm" align="center">
                  <MaterialIcon name="schedule" size={16} />
                  <AppText tone="muted" variant="compact">
                    Giờ ghi nhận {displayHour(occurredAt, timezone)}
                  </AppText>
                </Stack>
              </Stack>
              {lateAbsence && eventKind === 'BOARD' && (
                <Alert severity="warning" title="Học sinh đã duyệt nghỉ muộn">
                  Không khôi phục lịch đón dự kiến. Chỉ ghi nhận nếu học sinh
                  thực tế đã lên xe để đưa vào đối soát chuyến.
                </Alert>
              )}
              <TextField
                label="Lý do"
                multiline
                maxLength={1000}
                editable={!busy}
                style={styles.reason}
                value={reason}
                onChangeText={(next) => {
                  setReason(next);
                  setShowReasonError(false);
                }}
                error={showReasonError ? 'Nhập lý do ghi nhận.' : undefined}
              />
              <Stack gap="xs">
                <AppText variant="compact">
                  Điểm thực tế (không bắt buộc)
                </AppText>
                <View ref={stopToggle} tabIndex={-1}>
                  <Button
                    variant="secondary"
                    disabled={busy}
                    aria-expanded={showStops}
                    leftIcon={
                      <MaterialIcon
                        name="location_on"
                        color={busy ? colors.textDisabled : colors.primary}
                      />
                    }
                    accessibilityLabel={
                      selectedStop
                        ? 'Đổi điểm thực tế, hiện là ' + selectedStop.name
                        : 'Chọn điểm thực tế'
                    }
                    onPress={() => setShowStops((current) => !current)}
                  >
                    {selectedStop
                      ? selectedStop.name
                      : showStops
                        ? 'Ẩn danh sách điểm'
                        : 'Chọn điểm'}
                  </Button>
                </View>
                {showStops && (
                  <View style={styles.stopList}>
                    <StopOption
                      label="Không ghi điểm"
                      checked={!selectedStop}
                      disabled={busy}
                      onPress={() => chooseStop()}
                    />
                    {stops.map((stop) => (
                      <StopOption
                        key={stop.id}
                        label={stop.name}
                        time={displayHour(stop.plannedAt, timezone)}
                        checked={stop.id === stopId}
                        disabled={busy}
                        onPress={() => chooseStop(stop.id)}
                      />
                    ))}
                  </View>
                )}
              </Stack>
              {error && (
                <AppText
                  accessibilityRole="alert"
                  tone="danger"
                  variant="compact"
                >
                  {error}
                </AppText>
              )}
            </Stack>
          </ScrollView>
          <BottomActionBar>
            <Button
              loading={busy}
              disabled={!canConfirm}
              fullWidth
              leftIcon={
                <MaterialIcon
                  name="check"
                  color={canConfirm ? colors.onPrimary : colors.textDisabled}
                />
              }
              onPress={confirm}
            >
              {busy ? 'Đang ghi nhận…' : 'Ghi nhận'}
            </Button>
          </BottomActionBar>
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function StopOption({
  label,
  time,
  checked,
  disabled,
  onPress,
}: {
  label: string;
  time?: string;
  checked: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={time ? label + ', ' + time : label}
      aria-checked={checked}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.option,
        (pressed || checked) && styles.selected,
      ]}
    >
      <AppText style={styles.optionLabel}>{label}</AppText>
      {time && (
        <AppText tone="muted" variant="compact">
          {time}
        </AppText>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
    alignItems: 'center',
    backgroundColor: colors.overlay,
  },
  sheet: {
    width: '100%',
    maxWidth: 520,
    maxHeight: '94%',
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    overflow: 'hidden',
  },
  header: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: spacing.md,
    padding: spacing.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  title: { flex: 1, color: colors.text },
  content: { padding: spacing.lg },
  reason: { minHeight: 80, textAlignVertical: 'top' },
  stopList: {
    marginTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  option: {
    minHeight: theme.controlHeight,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomColor: colors.border,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  optionLabel: { flex: 1 },
  selected: { backgroundColor: colors.surfaceSelected },
});
