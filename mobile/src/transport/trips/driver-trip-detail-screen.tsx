import { randomUUID } from 'expo-crypto';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Keyboard, StyleSheet, View } from 'react-native';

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
import {
  canSubmitAttendanceDraft,
  isLateAbsenceDraft,
} from './attendance-action';
import { AttendanceForm } from './attendance-form';
import { AttendanceItinerary } from './attendance-itinerary';
import { attendanceError, type AttendancePassenger } from './attendance-row';
import type { AttendanceOperation } from './attendance-session';
import type {
  AttendanceKind,
  DriverManifest,
  DriverTripDetail,
} from './contracts';
import {
  submitAttendance,
  tripDirection,
  tripStates,
  useDriverApi,
  useSchoolContext,
  useTripAttendance,
} from './driver-context';
import { getInstallationKey } from './installation-key';
import { withTripRequestTimeout } from './request-timeout';
import { displayDay, displayHour } from './trip-schedule';
import { createTripStartFlow, type TripStartState } from './trip-start';

type AttendanceDraft = {
  passenger: AttendancePassenger;
  eventKind: AttendanceKind;
  occurredAt: string;
  assignmentId: string;
  vehicleId: string;
  vehicle: string;
  returnFocus: () => void;
};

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
  const attendance = useTripAttendance(id);
  const [draft, setDraft] = useState<AttendanceDraft | null>(null);
  const [attendanceFormError, setAttendanceFormError] = useState<string>();
  const [loadingTrip, setLoadingTrip] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const request = useRef<AbortController | null>(null);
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

  const invalidate = useCallback(() => {
    request.current?.abort();
    request.current = null;
  }, []);

  const deny = useCallback(
    (status: number) => {
      invalidate();
      setLoadingTrip(false);
      setTrip(null);
      setManifest(null);
      setDetailError(status);
    },
    [invalidate],
  );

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
    async ({
      known,
      keepTripOnError = false,
    }: { known?: DriverTripDetail; keepTripOnError?: boolean } = {}) => {
      invalidate();
      const controller = new AbortController();
      request.current = controller;
      setLoadingTrip(true);
      setManifestError(false);
      let current = known;
      try {
        await withTripRequestTimeout(async (signal) => {
          for (let round = 0; round < 2; round++) {
            current ??= await api.get(id, signal);
            if (signal.aborted) return;
            if (current.id !== id) throw new Error('Unexpected trip');
            keepTripOnError = true;
            setDetailError(null);
            setTrip(current);
            const roster = await api.passengers(id, signal);
            if (signal.aborted) return;
            if (
              roster.trip.id === id &&
              roster.trip.dataVersion === current.dataVersion
            ) {
              setManifest(roster);
              return;
            }
            current = undefined;
          }
          setManifestError(true);
        }, controller);
      } catch (error) {
        if (request.current === controller) reportError(error, keepTripOnError);
      } finally {
        if (request.current === controller) {
          request.current = null;
          setLoadingTrip(false);
        }
      }
    },
    [api, id, invalidate, reportError],
  );

  const reload = useCallback(
    (known?: DriverTripDetail) => {
      setDetailError(null);
      setManifest(null);
      if (known) setTrip(known);
      void load({ known });
    },
    [load],
  );

  useFocusEffect(
    useCallback(() => {
      let active = true;
      void Promise.resolve().then(() => {
        if (active) return load();
      });
      return () => {
        active = false;
        invalidate();
      };
    }, [invalidate, load]),
  );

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

  const showStart =
    trip?.status === 'PLANNED' &&
    detailError === null &&
    !['unconfirmed', 'checking', 'blocked'].includes(outcome?.kind ?? '');

  const currentVersion = manifest?.trip.dataVersion ?? 0;
  const newestReceiptVersion = Object.values(attendance).reduce(
    (version, entry) =>
      entry?.kind === 'confirmed'
        ? Math.max(version, entry.receipt.dataVersion)
        : version,
    0,
  );
  const activeAssignment = trip?.effectiveAssignment;
  const mayRecord = !!(
    trip?.status === 'OPEN' &&
    timezone &&
    trip.vehicle &&
    activeAssignment?.vehicleId === trip.vehicle.id &&
    manifest?.trip.passengerManifestPrepared &&
    currentVersion === trip.dataVersion &&
    !manifestError
  );
  const rosterBehind = currentVersion < newestReceiptVersion;
  const attendanceBusy = loadingTrip || (!manifestError && rosterBehind);
  const draftEntry = draft && attendance[draft.passenger.studentId];
  const draftCurrentPassenger = draft
    ? manifest?.passengers.find(
        (student) => student.studentId === draft.passenger.studentId,
      )
    : undefined;
  const draftCanSubmit = !!(
    draft &&
    mayRecord &&
    !attendanceBusy &&
    draftEntry?.kind !== 'sending' &&
    canSubmitAttendanceDraft(draft, manifest, activeAssignment?.id)
  );
  const draftLateAbsence = !!(
    draft && isLateAbsenceDraft(draft, draftCurrentPassenger)
  );
  const hasUnconfirmed = Object.values(attendance).some(
    (entry) => entry?.kind === 'unconfirmed',
  );

  function closeAttendance() {
    setDraft(null);
    if (draft) requestAnimationFrame(draft.returnFocus);
  }

  function openAttendance(
    passenger: AttendancePassenger,
    eventKind: AttendanceKind,
    returnFocus: () => void,
  ) {
    if (!mayRecord || attendanceBusy || !trip?.vehicle || !activeAssignment)
      return;
    Keyboard.dismiss();
    setAttendanceFormError(undefined);
    setDraft({
      passenger,
      eventKind,
      occurredAt: new Date().toISOString(),
      assignmentId: activeAssignment.id,
      vehicleId: activeAssignment.vehicleId,
      vehicle: trip.vehicle.plateNumber,
      returnFocus,
    });
  }

  async function runAttendance(
    operation: AttendanceOperation,
    fromForm = false,
  ) {
    if (fromForm) setAttendanceFormError(undefined);
    const result = await submitAttendance(id, operation, (saved, signal) =>
      api.manualAttendance(
        id,
        saved.input,
        saved.studentId,
        saved.vehicleId,
        signal,
      ),
    );
    if (!mounted.current || !result) return;
    if (result.kind === 'unconfirmed') {
      if (fromForm) closeAttendance();
      return;
    }
    if (result.kind === 'rejected') {
      const { status } = result.error;
      if (status === 400) {
        if (fromForm) setAttendanceFormError(attendanceError(result.error));
        return;
      }
      if (fromForm) closeAttendance();
      if ([401, 403].includes(status)) {
        deny(status);
        return;
      }
    }
    if (result.kind === 'confirmed' && fromForm) closeAttendance();
    await load({ keepTripOnError: true });
  }

  function confirmAttendance(reason: string, tripStopId?: string) {
    if (!draft || !draftCanSubmit) return;
    void runAttendance(
      {
        studentId: draft.passenger.studentId,
        vehicleId: draft.vehicleId,
        input: {
          operationKey: randomUUID(),
          tripPassengerId: draft.passenger.id,
          expectedAssignmentId: draft.assignmentId,
          eventKind: draft.eventKind,
          occurredAt: draft.occurredAt,
          reason,
          ...(tripStopId ? { tripStopId } : {}),
        },
      },
      true,
    );
  }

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
                  <Button
                    variant="secondary"
                    leftIcon={
                      <MaterialIcon name="refresh" color={colors.primary} />
                    }
                    onPress={() => reload()}
                  >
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
                    <Button
                      variant="secondary"
                      leftIcon={
                        <MaterialIcon name="refresh" color={colors.primary} />
                      }
                      onPress={school.retry}
                    >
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
              {(trip.status === 'OPEN' || trip.status === 'COMPLETED') && (
                <Button
                  variant="secondary"
                  fullWidth
                  onPress={() =>
                    router.push({
                      pathname: '/driver-trips/reconciliation/[id]',
                      params: { id },
                    })
                  }
                >
                  {trip.status === 'OPEN' ? 'Đối soát chuyến' : 'Xem biên nhận'}
                </Button>
              )}
              <Stack gap="sm">
                <AppText variant="sectionTitle" accessibilityRole="header">
                  Điểm dừng và học sinh
                </AppText>
                {(hasUnconfirmed || rosterBehind) && !manifestError && (
                  <Button
                    variant="secondary"
                    size="compact"
                    disabled={loadingTrip}
                    leftIcon={
                      <MaterialIcon
                        name="refresh"
                        color={
                          loadingTrip ? colors.textDisabled : colors.primary
                        }
                        size={16}
                      />
                    }
                    onPress={() => void load({ keepTripOnError: true })}
                  >
                    Tải lại danh sách
                  </Button>
                )}
                {hasUnconfirmed && (
                  <AppText variant="label" tone="muted">
                    Nếu vẫn chưa xác nhận được, liên hệ điều phối để đính chính.
                  </AppText>
                )}
                {manifestError ? (
                  <Alert
                    severity="danger"
                    title="Chưa tải được danh sách học sinh"
                    action={
                      <Button
                        variant="secondary"
                        leftIcon={
                          <MaterialIcon name="refresh" color={colors.primary} />
                        }
                        onPress={() => void load({ keepTripOnError: true })}
                      >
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
                <AttendanceItinerary
                  trip={trip}
                  manifest={manifest}
                  timezone={timezone}
                  attendance={attendance}
                  canRecord={mayRecord}
                  busy={attendanceBusy}
                  onChoose={openAttendance}
                  onRetry={(operation) => void runAttendance(operation)}
                />
              </Stack>
            </>
          ) : (
            <AppText accessibilityLiveRegion="polite" tone="muted">
              Đang tải chi tiết chuyến…
            </AppText>
          )}
        </Stack>
      </Screen>
      {draft && timezone && trip && detailError === null && (
        <AttendanceForm
          key={draft.passenger.id + draft.eventKind}
          studentName={draft.passenger.studentName}
          eventKind={draft.eventKind}
          lateAbsence={draftLateAbsence}
          occurredAt={draft.occurredAt}
          vehicle={draft.vehicle}
          timezone={timezone}
          stops={trip.stops}
          busy={draftEntry?.kind === 'sending'}
          error={attendanceFormError}
          canConfirm={draftCanSubmit}
          onClose={closeAttendance}
          onConfirm={confirmAttendance}
        />
      )}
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
});
