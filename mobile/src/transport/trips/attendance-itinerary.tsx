import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/app-text';
import { Stack } from '@/components/stack';
import { Button, TextField } from '@/components/ui';
import { MaterialIcon } from '@/components/ui/material-icon';
import { colors, radius, spacing, theme } from '@/constants/theme';

import { AttendanceRow, type AttendancePassenger } from './attendance-row';
import type { AttendanceOperation, TripAttendance } from './attendance-session';
import type {
  AttendanceKind,
  DriverManifest,
  DriverTripDetail,
} from './contracts';
import { studentNameSearch } from './student-name-search';
import { displayHour } from './trip-schedule';

function groupStops(trip: DriverTripDetail, manifest: DriverManifest | null) {
  const stops = new Map(
    trip.stops.map((stop) => [
      stop.id,
      { ...stop, students: [] as DriverManifest['passengers'] },
    ]),
  );
  for (const pupil of manifest?.passengers ?? []) {
    const stop = stops.get(pupil.tripStopId);
    if (stop) {
      stop.students.push(pupil);
    } else {
      stops.set(pupil.tripStopId, {
        id: pupil.tripStopId,
        stopId: pupil.tripStopId,
        name: pupil.stopName,
        code: '',
        sequenceNo: pupil.sequenceNo,
        plannedAt: pupil.plannedAt,
        students: [pupil],
      });
    }
  }
  return [...stops.values()].sort(
    (left, right) => left.sequenceNo - right.sequenceNo,
  );
}

type AttendanceItineraryProps = {
  trip: DriverTripDetail;
  manifest: DriverManifest | null;
  timezone: string | null;
  attendance: TripAttendance;
  canRecord: boolean;
  busy: boolean;
  onChoose: (
    student: AttendancePassenger,
    kind: AttendanceKind,
    returnFocus: () => void,
  ) => void;
  onRetry: (operation: AttendanceOperation) => void;
};

export function AttendanceItinerary({
  trip,
  manifest,
  timezone,
  attendance,
  canRecord,
  busy,
  onChoose,
  onRetry,
}: AttendanceItineraryProps) {
  const [query, setQuery] = useState('');
  const [expandedStops, setExpandedStops] = useState<
    Record<string, boolean | undefined>
  >({});
  const stops = useMemo(() => groupStops(trip, manifest), [trip, manifest]);
  const firstOccupied = stops.find((stop) => stop.students.length > 0)?.id;
  const match = useMemo(() => studentNameSearch(query), [query]);
  const visibleStops = useMemo(
    () =>
      match
        ? stops.flatMap((stop) => {
            const students = stop.students.filter((student) =>
              match(student.studentName),
            );
            return students.length ? [{ ...stop, students }] : [];
          })
        : stops,
    [match, stops],
  );

  return (
    <>
      {(firstOccupied || query) && (
        <Stack direction="row" align="flex-end" gap="sm">
          <View style={styles.search}>
            <TextField
              label="Tìm học sinh"
              placeholder="Nhập tên"
              value={query}
              onChangeText={setQuery}
              autoCorrect={false}
              inputMode="search"
              returnKeyType="search"
              leadingIcon={<MaterialIcon name="search" />}
            />
          </View>
          {!!query && (
            <Button
              variant="secondary"
              size="compact"
              style={styles.clear}
              accessibilityLabel="Xóa tìm kiếm"
              leftIcon={
                <MaterialIcon name="close" color={colors.primary} size={16} />
              }
              onPress={() => setQuery('')}
            >
              Xóa
            </Button>
          )}
        </Stack>
      )}
      {match && firstOccupied && visibleStops.length === 0 && (
        <AppText accessibilityLiveRegion="polite" tone="muted">
          Không tìm thấy học sinh.
        </AppText>
      )}
      {visibleStops.length > 0 && (
        <View style={styles.itinerary}>
          {visibleStops.map((stop, index) => {
            const studentCount = stop.students.length;
            const expanded =
              expandedStops[stop.id] ?? stop.id === firstOccupied;
            const time = timezone
              ? displayHour(stop.plannedAt, timezone)
              : undefined;
            const canToggle = studentCount > 0 && !match;
            const heading = (
              <>
                <Stack gap="xs" style={styles.stopName}>
                  <AppText variant="componentTitle">{stop.name}</AppText>
                  {studentCount > 0 && (
                    <AppText variant="label" tone="muted">
                      {studentCount} học sinh
                    </AppText>
                  )}
                </Stack>
                {time && (
                  <AppText
                    variant="compact"
                    tone="info"
                    style={styles.stopTime}
                  >
                    {time}
                  </AppText>
                )}
                {canToggle && (
                  <View style={expanded ? styles.expandedChevron : undefined}>
                    <MaterialIcon name="chevron_right" />
                  </View>
                )}
              </>
            );
            return (
              <View key={stop.id} style={styles.stopRow}>
                <View style={styles.rail} aria-hidden>
                  {index < visibleStops.length - 1 && (
                    <View style={styles.railLine} />
                  )}
                  <View style={styles.marker}>
                    <MaterialIcon name="location_on" color={colors.accent} />
                  </View>
                </View>
                <Stack gap="xs" style={styles.stopContent}>
                  {canToggle ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={[
                        stop.name,
                        time,
                        studentCount + ' học sinh',
                      ]
                        .filter(Boolean)
                        .join(', ')}
                      aria-expanded={expanded}
                      onPress={() =>
                        setExpandedStops((previous) => ({
                          ...previous,
                          [stop.id]: !(
                            previous[stop.id] ?? stop.id === firstOccupied
                          ),
                        }))
                      }
                      style={({ pressed }) => [
                        styles.stopHeading,
                        pressed && styles.pressed,
                      ]}
                    >
                      {heading}
                    </Pressable>
                  ) : (
                    <View style={styles.stopHeading}>{heading}</View>
                  )}
                  {studentCount > 0 && (expanded || match) && (
                    <Stack gap="xs">
                      {stop.students.map((student) => (
                        <AttendanceRow
                          key={student.id}
                          passenger={student}
                          entry={attendance[student.studentId]}
                          rosterVersion={manifest?.trip.dataVersion ?? 0}
                          canRecord={canRecord}
                          refreshPending={busy}
                          onChoose={(event, returnFocus) =>
                            onChoose(student, event, returnFocus)
                          }
                          onRetry={onRetry}
                        />
                      ))}
                    </Stack>
                  )}
                </Stack>
              </View>
            );
          })}
        </View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  search: { flex: 1, minWidth: 0 },
  clear: { borderWidth: 1, alignSelf: 'flex-end' },
  pressed: { backgroundColor: colors.surfaceMuted },
  expandedChevron: { transform: [{ rotate: '90deg' }] },
  itinerary: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderCurve: 'continuous',
    borderWidth: 1,
    borderColor: colors.border,
  },
  stopRow: { flexDirection: 'row', gap: spacing.md },
  rail: { width: 20, alignItems: 'center', paddingTop: spacing.lg + 3 },
  railLine: {
    position: 'absolute',
    width: 2,
    top: spacing.lg + 12,
    bottom: -(spacing.lg + 12),
    backgroundColor: colors.border,
  },
  marker: { backgroundColor: colors.surface },
  stopContent: { flex: 1, minWidth: 0, paddingVertical: spacing.sm },
  stopHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: theme.compactControlHeight,
    paddingVertical: spacing.sm,
  },
  stopName: { flex: 1, minWidth: 0 },
  stopTime: {
    fontVariant: ['tabular-nums'],
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    backgroundColor: colors.infoSurface,
    borderRadius: radius.sm,
    borderCurve: 'continuous',
  },
});
