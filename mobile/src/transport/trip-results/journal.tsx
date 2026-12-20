import type { ComponentProps } from 'react';
import { StyleSheet, View } from 'react-native';

import { AppText } from '@/components/app-text';
import { Stack } from '@/components/stack';
import { MaterialIcon } from '@/components/ui/material-icon';
import { useTheme } from '@/hooks/use-theme';
import type { Pupil } from './contracts';
import { eventKind, journalEntries } from './presentation';

export function JournalField({
  icon,
  label,
  value,
  variant,
}: {
  icon: ComponentProps<typeof MaterialIcon>['name'];
  label: string;
  value: string;
  variant?: 'label';
}) {
  const { colors, spacing } = useTheme();
  return (
    <View style={[styles.field, { gap: spacing.xs }]}>
      <MaterialIcon name={icon} size={16} color={colors.textMuted} />
      <AppText
        accessibilityLabel={`${label} ${value}`}
        tone="muted"
        variant={variant}
        style={icon === 'schedule' ? styles.timeValue : undefined}
      >
        {value}
      </AppText>
    </View>
  );
}

export function PupilJournal({
  evidence,
  zone,
}: {
  evidence: Pupil['evidence'];
  zone: string;
}) {
  const { colors, spacing } = useTheme();
  const entries = journalEntries(evidence);
  const date = new Intl.DateTimeFormat('vi-VN', {
    timeZone: zone,
    dateStyle: 'short',
  });
  const clock = new Intl.DateTimeFormat('vi-VN', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
  });
  return (
    <Stack gap="sm">
      <AppText variant="componentTitle" accessibilityRole="header">
        Nhật ký
      </AppText>
      {entries.length === 0 && (
        <AppText tone="muted">Chưa có mốc lên hoặc xuống xe.</AppText>
      )}
      {entries.map((entry, index) => {
        const day = date.format(new Date(entry.occurredAt));
        const previous = entries[index - 1];
        return (
          <View key={entry.id}>
            {(!previous ||
              date.format(new Date(previous.occurredAt)) !== day) && (
              <AppText
                variant="label"
                tone="muted"
                style={{ marginBottom: spacing.sm }}
              >
                {day}
              </AppText>
            )}
            <View style={styles.row}>
              <View style={[styles.clock, { paddingTop: spacing.xs }]}>
                <JournalField
                  icon="schedule"
                  label="Giờ"
                  value={clock.format(new Date(entry.occurredAt))}
                  variant="label"
                />
              </View>
              <Stack
                gap="xs"
                style={{
                  ...styles.event,
                  borderColor: colors.border,
                  paddingLeft: spacing.md,
                  paddingBottom: spacing.md,
                }}
              >
                <View
                  accessible={false}
                  style={[styles.marker, { backgroundColor: colors.primary }]}
                />
                <AppText variant="componentTitle">
                  {eventKind[entry.kind]}
                </AppText>
                <JournalField
                  icon="directions_bus"
                  label="Xe"
                  value={entry.vehicleCode ?? 'Chưa rõ'}
                />
                <JournalField
                  icon="location_on"
                  label="Điểm"
                  value={entry.stopName ?? 'Chưa rõ'}
                />
              </Stack>
            </View>
          </View>
        );
      })}
    </Stack>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start' },
  field: { flexDirection: 'row', alignItems: 'center', flexShrink: 1 },
  clock: { minWidth: 62 },
  timeValue: { fontVariant: ['tabular-nums'] },
  event: { flex: 1, minWidth: 0, borderLeftWidth: 1 },
  marker: {
    position: 'absolute',
    left: -4,
    top: 9,
    width: 7,
    height: 7,
    borderRadius: 4,
  },
});
