import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { AppHeader } from '@/components/app-header';
import { BottomActionBar } from '@/components/bottom-action-bar';
import { useAuthStore } from '@/auth/auth-store';
import { AppText } from '@/components/app-text';
import { Screen } from '@/components/screen';
import { Stack } from '@/components/stack';
import { Alert, Button, StatusBadge } from '@/components/ui';
import { MaterialIcon } from '@/components/ui/material-icon';
import { colors, radius, spacing } from '@/constants/theme';

import { DriverTripApiError } from './api';
import type { DriverManifest, DriverTripDetail } from './contracts';
import {
  tripDirection,
  tripStates,
  useDriverApi,
  useSchoolContext,
} from './driver-context';
import { getInstallationKey } from './installation-key';
import { displayDay, displayHour } from './trip-schedule';
import { createTripStartFlow, type TripStartState } from './trip-start';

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

function backToTrips() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

function BackButton() {
  return (
    <Button
      variant="secondary"
      size="compact"
      accessibilityLabel="Về danh sách"
      leftIcon={<MaterialIcon name="chevron_left" color={colors.primary} />}
      onPress={backToTrips}
    >
      Về danh sách
    </Button>
  );
}

export default function DriverTripDetailScreen({ id }: { id: string }) {
  const api = useDriverApi();
  const school = useSchoolContext(api);
  const signOut = useAuthStore((state) => state.signOut);
  const [trip, setTrip] = useState<DriverTripDetail | null>(null);
  const [manifest, setManifest] = useState<DriverManifest | null>(null);
  const [detailError, setDetailError] = useState<number | null>(null);
  const [manifestError, setManifestError] = useState(false);
  const [device, setDevice] = useState<{ key: string } | 'error' | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [outcome, setOutcome] =
    useState<TripStartState<DriverTripDetail> | null>(null);
  const request = useRef(0);
  const flow = useRef<ReturnType<
    typeof createTripStartFlow<DriverTripDetail>
  > | null>(null);
  const timezone =
    school.result && school.result !== 'error' ? school.result.timezone : null;

  useEffect(() => {
    let active = true;
    getInstallationKey().then(
      (key) => {
        if (active) setDevice({ key });
      },
      () => {
        if (active) setDevice('error');
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);

  const deny = useCallback((status: number) => {
    request.current++;
    setTrip(null);
    setManifest(null);
    setDetailError(status);
  }, []);

  const reportError = useCallback(
    (error: unknown, hasTrip = false) => {
      const status = error instanceof DriverTripApiError ? error.status : 0;
      if ([401, 403, 404].includes(status)) deny(status);
      else if (hasTrip) setManifestError(true);
      else setDetailError(status);
    },
    [deny],
  );

  const load = useCallback(
    async (known?: DriverTripDetail) => {
      const revision = ++request.current;
      let current = known;
      for (let round = 0; round < 2; round++) {
        try {
          current = await (current ?? api.get(id));
          if (revision !== request.current) return;
          if (current.id !== id) throw new Error('Unexpected trip');
          setDetailError(null);
          setTrip(current);
          const roster = await api.passengers(id);
          if (revision !== request.current) return;
          if (
            roster.trip.id === id &&
            roster.trip.dataVersion === current.dataVersion
          ) {
            setManifest(roster);
            return;
          }
          if (round === 0) {
            current = undefined;
            continue;
          }
          setManifestError(true);
        } catch (error) {
          if (revision !== request.current) return;
          reportError(error, current?.id === id);
          return;
        }
      }
    },
    [api, id, reportError],
  );

  const reload = useCallback(
    (known?: DriverTripDetail) => {
      setDetailError(null);
      setManifest(null);
      setManifestError(false);
      if (known) setTrip(known);
      void load(known);
    },
    [load],
  );

  const invalidate = useCallback(() => {
    request.current++;
  }, []);
  useEffect(() => {
    let active = true;
    api.get(id).then(
      (result) => {
        if (active) void load(result);
      },
      (error: unknown) => {
        if (active) reportError(error);
      },
    );
    return () => {
      active = false;
      invalidate();
    };
  }, [api, id, invalidate, load, reportError]);

  useEffect(() => {
    let active = true;
    flow.current = createTripStartFlow(api, id, (state) => {
      if (!active) return;
      setOutcome(state);
      if ('trip' in state) reload(state.trip);
      if (state.kind === 'denied') deny(state.status);
    });
    return () => {
      active = false;
      flow.current = null;
    };
  }, [api, deny, id, reload]);

  const checkedDevice = device && device !== 'error' ? device.key : null;
  const deviceAlert =
    trip?.status === 'OPEN' && checkedDevice && trip.trackingSession
      ? trip.trackingSession.sourceDeviceKey === checkedDevice
        ? 'same'
        : 'other'
      : null;
  const checking = outcome?.kind === 'checking';
  const starting = outcome?.kind === 'starting';
  const disabled =
    !checkedDevice ||
    !timezone ||
    !manifest ||
    manifest.trip.dataVersion !== trip?.dataVersion;
  const status = trip ? tripStates[trip.status] : null;
  const stops = useMemo(
    () => (trip ? groupStops(trip, manifest) : []),
    [trip, manifest],
  );

  const showStart =
    trip?.status === 'PLANNED' &&
    detailError === null &&
    !['unconfirmed', 'checking', 'blocked'].includes(outcome?.kind ?? '');

  return (
    <View style={styles.page} testID="driver-trip-detail">
      <AppHeader
        title="Chi tiết chuyến"
        onBack={backToTrips}
        backLabel="Về danh sách"
      />
      <Screen
        scroll
        style={styles.page}
        edges={showStart ? ['left', 'right'] : ['left', 'right', 'bottom']}
      >
        <Stack gap="lg">
          {detailError !== null ? (
            <Alert
              severity="danger"
              title={
                detailError === 401
                  ? 'Phiên đăng nhập đã hết hạn'
                  : detailError === 403
                    ? 'Bạn không có quyền xem chuyến này'
                    : detailError === 404
                      ? 'Không tìm thấy chuyến'
                      : 'Chưa tải được chuyến'
              }
              action={
                detailError === 401 ? (
                  <Button variant="secondary" onPress={() => void signOut()}>
                    Đăng nhập lại
                  </Button>
                ) : [403, 404].includes(detailError) ? (
                  <BackButton />
                ) : (
                  <Button variant="secondary" onPress={() => reload()}>
                    Thử lại
                  </Button>
                )
              }
            >
              {[403, 404].includes(detailError)
                ? 'Quay về danh sách để xem các chuyến được giao.'
                : detailError === 401
                  ? 'Đăng nhập lại để tiếp tục.'
                  : 'Kiểm tra kết nối rồi thử lại.'}
            </Alert>
          ) : trip && status ? (
            <>
              <View style={styles.summary}>
                <View style={styles.routeHeader}>
                  <StatusBadge status={status.tone} label={status.label} />
                  <AppText variant="sectionTitle">
                    {trip.schedule.routeLabel}
                  </AppText>
                  <AppText variant="compact" tone="muted">
                    {tripDirection(trip.direction)}
                  </AppText>
                </View>
                <View style={styles.facts}>
                  <Stack gap="xs" style={styles.fact}>
                    <AppText variant="label" tone="muted">
                      Ngày phục vụ
                    </AppText>
                    <AppText variant="compact">
                      {displayDay(trip.serviceDate)}
                    </AppText>
                  </Stack>
                  {timezone ? (
                    <Stack gap="xs" style={styles.fact}>
                      <View style={styles.iconLabel}>
                        <MaterialIcon name="schedule" />
                        <AppText variant="label" tone="muted">
                          Giờ dự kiến
                        </AppText>
                      </View>
                      <AppText variant="componentTitle" style={styles.time}>
                        {displayHour(trip.plannedStartAt, timezone)}
                      </AppText>
                    </Stack>
                  ) : null}
                  <Stack gap="xs" style={styles.fact}>
                    <View style={styles.iconLabel}>
                      <MaterialIcon name="directions_bus" />
                      <AppText variant="label" tone="muted">
                        Biển số xe
                      </AppText>
                    </View>
                    <AppText variant="compact">
                      {trip.vehicle?.plateNumber ?? 'Chưa phân xe'}
                    </AppText>
                  </Stack>
                </View>
                {trip.cancellationReason ? (
                  <View style={styles.cancellation}>
                    <AppText variant="label" tone="muted">
                      Lý do hủy
                    </AppText>
                    <AppText>{trip.cancellationReason}</AppText>
                  </View>
                ) : null}
              </View>
              {school.result === 'error' && (
                <Alert
                  severity="danger"
                  title="Chưa tải được múi giờ của trường"
                  action={
                    <Button variant="secondary" onPress={school.retry}>
                      Thử lại
                    </Button>
                  }
                >
                  Cần múi giờ của trường để hiển thị đúng giờ chuyến.
                </Alert>
              )}
              {device === 'error' &&
                (trip.status === 'PLANNED' || trip.status === 'OPEN') && (
                  <Alert
                    severity="danger"
                    title="Chưa lưu được mã thiết bị"
                    action={
                      <Button
                        variant="secondary"
                        onPress={() => {
                          setDevice(null);
                          setAttempt((value) => value + 1);
                        }}
                      >
                        Thử lại
                      </Button>
                    }
                  >
                    Cần mã bản cài để xác nhận nguồn vị trí của chuyến.
                  </Alert>
                )}
              {(outcome?.kind === 'unconfirmed' ||
                checking ||
                (trip.status === 'OPEN' &&
                  !deviceAlert &&
                  outcome?.kind !== 'blocked')) && (
                <Alert
                  severity="warning"
                  title="Chưa xác nhận"
                  action={
                    <Button
                      variant="secondary"
                      loading={checking}
                      onPress={() => void flow.current?.check()}
                    >
                      Kiểm tra lại
                    </Button>
                  }
                >
                  {trip.status === 'OPEN'
                    ? 'Chưa xác minh được thiết bị gửi vị trí.'
                    : 'Kiểm tra trạng thái chuyến trước khi thử bắt đầu lại.'}
                </Alert>
              )}
              {deviceAlert === 'other' && (
                <Alert
                  severity="warning"
                  title="Chuyến đã gắn với thiết bị khác"
                >
                  Liên hệ điều phối nếu cần đổi thiết bị giữa chuyến.
                </Alert>
              )}
              {deviceAlert === 'same' && (
                <View
                  style={styles.deviceConfirmed}
                  accessibilityLiveRegion="polite"
                >
                  <MaterialIcon name="smartphone" color={colors.success} />
                  <AppText variant="compact" tone="success">
                    Đã gắn với điện thoại này.
                  </AppText>
                </View>
              )}
              {outcome?.kind === 'ready' && trip.status === 'PLANNED' && (
                <Alert severity="info" title="Chuyến vẫn đang chuẩn bị">
                  Kiểm tra lại xe, điểm dừng và danh sách học sinh trước khi bắt
                  đầu.
                </Alert>
              )}
              {outcome?.kind === 'blocked' && (
                <Alert
                  severity="danger"
                  title="Chưa thể bắt đầu chuyến"
                  action={
                    <Button
                      variant="secondary"
                      onPress={() => void flow.current?.check()}
                    >
                      Kiểm tra lại
                    </Button>
                  }
                >
                  Kiểm tra phân công, xe và danh sách học sinh hoặc liên hệ điều
                  phối.
                </Alert>
              )}
              <Stack gap="sm">
                <AppText variant="sectionTitle" accessibilityRole="header">
                  Điểm dừng và học sinh
                </AppText>
                {manifestError ? (
                  <Alert
                    severity="danger"
                    title="Chưa tải được danh sách học sinh"
                    action={
                      <Button variant="secondary" onPress={() => reload()}>
                        Thử lại
                      </Button>
                    }
                  >
                    Tải lại thông tin chuyến và danh sách.
                  </Alert>
                ) : manifest ? (
                  !manifest.trip.passengerManifestPrepared ? (
                    <AppText tone="muted">Chưa có danh sách học sinh.</AppText>
                  ) : manifest.passengers.length === 0 ? (
                    <AppText tone="muted">Không có học sinh dự kiến.</AppText>
                  ) : null
                ) : (
                  <AppText accessibilityLiveRegion="polite" tone="muted">
                    Đang tải danh sách học sinh…
                  </AppText>
                )}
                {stops.length > 0 ? (
                  <View style={styles.itinerary}>
                    {stops.map((stop, index) => (
                      <View key={stop.id} style={styles.stopRow}>
                        <View style={styles.rail} aria-hidden>
                          {index < stops.length - 1 ? (
                            <View style={styles.railLine} />
                          ) : null}
                          <View style={styles.marker}>
                            <MaterialIcon
                              name="location_on"
                              color={colors.accent}
                            />
                          </View>
                        </View>
                        <Stack gap="sm" style={styles.stopContent}>
                          <View style={styles.stopHeading}>
                            <AppText
                              variant="componentTitle"
                              style={styles.stopName}
                            >
                              {stop.name}
                            </AppText>
                            {timezone ? (
                              <AppText
                                variant="compact"
                                tone="info"
                                style={styles.stopTime}
                              >
                                {displayHour(stop.plannedAt, timezone)}
                              </AppText>
                            ) : null}
                          </View>
                          {stop.students.length > 0 ? (
                            <Stack gap="xs" style={styles.students}>
                              <AppText variant="label" tone="muted">
                                Học sinh
                              </AppText>
                              {stop.students.map((student) => (
                                <AppText key={student.id}>
                                  {student.studentName}
                                </AppText>
                              ))}
                            </Stack>
                          ) : null}
                        </Stack>
                      </View>
                    ))}
                  </View>
                ) : null}
              </Stack>
            </>
          ) : (
            <AppText accessibilityLiveRegion="polite" tone="muted">
              Đang tải chi tiết chuyến…
            </AppText>
          )}
        </Stack>
      </Screen>
      {showStart && trip ? (
        <BottomActionBar testID="driver-trip-actions">
          <Button
            fullWidth
            disabled={disabled}
            loading={starting}
            accessibilityLabel={starting ? 'Đang bắt đầu…' : 'Bắt đầu'}
            leftIcon={
              <MaterialIcon
                name="play_arrow"
                color={disabled ? colors.textDisabled : colors.onPrimary}
                size={24}
              />
            }
            onPress={() => {
              if (!disabled && checkedDevice)
                void flow.current?.start(trip.dataVersion, checkedDevice);
            }}
          >
            {starting ? 'Đang bắt đầu…' : 'Bắt đầu'}
          </Button>
        </BottomActionBar>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.surface },
  summary: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    borderCurve: 'continuous',
    backgroundColor: colors.surface,
    overflow: 'hidden',
  },
  routeHeader: {
    gap: spacing.sm,
    padding: spacing.xl,
    backgroundColor: colors.surface,
  },
  facts: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    gap: spacing.lg,
    padding: spacing.lg,
    backgroundColor: colors.surfaceMuted,
  },
  fact: { flexGrow: 1, flexBasis: 86 },
  time: { fontVariant: ['tabular-nums'] },
  cancellation: {
    padding: spacing.lg,
    gap: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  iconLabel: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  deviceConfirmed: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    borderCurve: 'continuous',
    backgroundColor: colors.successSurface,
  },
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
  stopContent: { flex: 1, paddingVertical: spacing.lg },
  stopHeading: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
    justifyContent: 'space-between',
  },
  stopName: { flexGrow: 1, flexBasis: 120 },
  stopTime: {
    fontVariant: ['tabular-nums'],
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    backgroundColor: colors.infoSurface,
    borderRadius: radius.sm,
    borderCurve: 'continuous',
  },
  students: {
    padding: spacing.md,
    backgroundColor: colors.surfaceMuted,
    borderRadius: radius.md,
    borderCurve: 'continuous',
  },
});
