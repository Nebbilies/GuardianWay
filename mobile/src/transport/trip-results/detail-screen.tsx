import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { useAuthStore } from '@/auth/auth-store';
import { AppHeader } from '@/components/app-header';
import { AppText } from '@/components/app-text';
import { Screen } from '@/components/screen';
import { Stack } from '@/components/stack';
import { Alert, Button } from '@/components/ui';
import { MaterialIcon } from '@/components/ui/material-icon';
import { useTheme } from '@/hooks/use-theme';
import { formatCivilDate, parseCivilDate } from '../registrations/draft';
import { accessDenied, tripResultMessage } from './api';
import { tripResultsApi } from './client';
import { isId, type Pupil, type Trip } from './contracts';
import { JournalField, PupilJournal } from './journal';
import {
  attendanceLabel,
  directionLabel,
  dispositionLabel,
  time,
} from './presentation';

export default function TripResultScreen() {
  const generation = useAuthStore((state) => state.sessionGeneration);
  const { tripId, studentId, date } = useLocalSearchParams<{
    tripId: string;
    studentId?: string;
    date?: string;
  }>();
  const trip = typeof tripId === 'string' ? tripId : '';
  const student = typeof studentId === 'string' ? studentId : '';
  const day = typeof date === 'string' && parseCivilDate(date) ? date : '';
  return (
    <Detail
      key={generation + ':' + trip + ':' + student + ':' + day}
      tripId={trip}
      studentId={student}
      date={day}
    />
  );
}

function Detail({
  tripId,
  studentId,
  date,
}: {
  tripId: string;
  studentId: string;
  date: string;
}) {
  const [result, setResult] =
    useState<Awaited<ReturnType<typeof tripResultsApi.detail>>>();
  const [error, setError] = useState<{ message: string; denied: boolean }>();
  const [retryingSummary, setRetryingSummary] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const valid = isId(tripId) && isId(studentId);
  const showError = useCallback((error: unknown) => {
    setResult(undefined);
    setError({
      message: tripResultMessage(error),
      denied: accessDenied(error),
    });
  }, []);

  const load = useCallback(async () => {
    if (!valid) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setResult(undefined);
    setError(undefined);
    setRetryingSummary(false);
    try {
      const detail = await tripResultsApi.detail(
        tripId,
        studentId,
        date,
        controller.signal,
      );
      if (!controller.signal.aborted) setResult(detail);
    } catch (error) {
      if (!controller.signal.aborted) showError(error);
    }
  }, [date, showError, studentId, tripId, valid]);

  async function retrySummary() {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setRetryingSummary(true);
    try {
      const summary = await tripResultsApi.summary(
        tripId,
        studentId,
        date,
        controller.signal,
      );
      if (!controller.signal.aborted) {
        setResult((previous) => previous && { ...previous, ...summary });
      }
    } catch (error) {
      if (!controller.signal.aborted) showError(error);
    } finally {
      if (!controller.signal.aborted) setRetryingSummary(false);
    }
  }

  useFocusEffect(
    useCallback(() => {
      void load();
      return () => pending.current?.abort();
    }, [load]),
  );

  return (
    <View style={styles.flex}>
      <AppHeader
        title="Kết quả chuyến"
        action={
          valid && result ? (
            <Button
              variant="secondary"
              size="compact"
              accessibilityLabel="Tải lại kết quả chuyến"
              leftIcon={<MaterialIcon name="refresh" size={16} />}
              onPress={load}
            >
              Tải lại
            </Button>
          ) : undefined
        }
        onBack={() =>
          router.canGoBack() ? router.back() : router.replace('/trip-results')
        }
      />
      <Screen scroll edges={['left', 'right', 'bottom']}>
        {!valid ? (
          <Button onPress={() => router.replace('/trip-results')}>
            Chọn học sinh và chuyến
          </Button>
        ) : error ? (
          <Alert
            severity="warning"
            title={
              error.denied
                ? 'Kết quả không còn khả dụng'
                : 'Chưa tải được kết quả'
            }
            action={
              error.denied ? (
                <Button
                  size="compact"
                  onPress={() => router.replace('/trip-results')}
                >
                  Về lịch sử
                </Button>
              ) : (
                <Button variant="secondary" size="compact" onPress={load}>
                  Tải lại
                </Button>
              )
            }
          >
            {error.message}
          </Alert>
        ) : !result ? (
          <AppText accessibilityLiveRegion="polite">Đang tải kết quả…</AppText>
        ) : !result.pupil ? (
          <AppText>Không có kết quả của học sinh này.</AppText>
        ) : (
          <Stack gap="md">
            {result.summaryFailed && (
              <Alert
                severity="warning"
                title="Chưa tải được tóm tắt chuyến"
                action={
                  <Button
                    variant="secondary"
                    size="compact"
                    loading={retryingSummary}
                    onPress={() => void retrySummary()}
                  >
                    Tải lại tóm tắt
                  </Button>
                }
              >
                {null}
              </Alert>
            )}
            <PupilDetail
              pupil={result.pupil}
              trip={result.trip}
              zone={result.zone}
            />
          </Stack>
        )}
      </Screen>
    </View>
  );
}
function PupilDetail({
  pupil,
  trip,
  zone,
}: {
  pupil: Pupil;
  trip?: Trip;
  zone: string;
}) {
  const { colors, spacing } = useTheme();
  const division = {
    borderBottomColor: colors.border,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingBottom: spacing.md,
  };
  return (
    <Stack gap="lg">
      <Stack gap="xs" style={division}>
        <AppText variant="sectionTitle" accessibilityRole="header">
          {pupil.student.name}
        </AppText>
        {trip && (
          <AppText variant="label" tone="muted">
            Chuyến {directionLabel[trip.direction].toLowerCase()} ngày{' '}
            {formatCivilDate(trip.serviceDate)}
          </AppText>
        )}
        <AppText variant="componentTitle">
          {attendanceLabel[pupil.attendanceStatus]}
        </AppText>
        {pupil.disposition !== 'NONE' && (
          <AppText>{dispositionLabel[pupil.disposition]}</AppText>
        )}
        {pupil.hasOutsideManifestObservation && (
          <AppText tone="muted">Từng có ghi nhận ngoài danh sách</AppText>
        )}
      </Stack>
      <Stack gap="xs" style={division}>
        <AppText variant="componentTitle" accessibilityRole="header">
          Dự kiến
        </AppText>
        {trip && (
          <>
            <JournalField
              icon="schedule"
              label="Giờ"
              value={time(trip.plannedStartAt, zone)}
            />
            {trip.plannedVehicleCode && (
              <JournalField
                icon="directions_bus"
                label="Xe"
                value={trip.plannedVehicleCode}
              />
            )}
          </>
        )}
        {pupil.plan ? (
          <View style={[styles.stopRow, { gap: spacing.sm }]}>
            <JournalField
              icon="location_on"
              label="Điểm"
              value={pupil.plan.stop.name ?? 'Chưa rõ'}
            />
            <View>
              <JournalField
                icon="schedule"
                label="Giờ tại điểm"
                value={time(pupil.plan.stop.plannedAt, zone)}
              />
            </View>
          </View>
        ) : (
          <AppText tone="muted">Không có phân bổ hiện hành.</AppText>
        )}
      </Stack>
      <PupilJournal evidence={pupil.evidence} zone={zone} />
    </Stack>
  );
}
const styles = StyleSheet.create({
  flex: { flex: 1 },
  stopRow: { flexDirection: 'row', alignItems: 'flex-start' },
});
