import { router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  SectionList,
  StyleSheet,
  View,
} from 'react-native';

import { AppText } from '@/components/app-text';
import { AppHeader } from '@/components/app-header';
import { BottomActionBar } from '@/components/bottom-action-bar';
import { Screen } from '@/components/screen';
import { Stack } from '@/components/stack';
import { Alert, Button, StatusBadge } from '@/components/ui';
import { MaterialIcon } from '@/components/ui/material-icon';
import { colors, radius, spacing } from '@/constants/theme';
import { useAuthStore } from '@/auth/auth-store';

import { DriverTripApiError } from './api';
import type {
  DriverTripDetail,
  ReconciliationPreview,
  TripReconciliation,
} from './contracts';
import {
  tripCompletionSession,
  tripDirection,
  tripStates,
  useDriverApi,
  useSchoolContext,
  useTripAttendance,
  useTripCompletion,
} from './driver-context';
import { withTripRequestTimeout } from './request-timeout';
import { displayDay, displayHour, schoolDate } from './trip-schedule';
import { canInspectTrip, completionReviewKey } from './trip-completion-session';

type Pupil = ReconciliationPreview['students'][number];
type Group = Pupil['attendanceStatus'];

const groups = {
  ON_BOARD: {
    title: 'Còn trên xe',
    tone: 'danger',
    guidance:
      'Kiểm tra thực tế. Về chi tiết chuyến để ghi nhận xuống xe sau khi đã quan sát.',
  },
  REVIEW_REQUIRED: {
    title: 'Cần nhà trường kiểm tra',
    tone: 'warning',
    guidance: 'Liên hệ nhà trường để xác minh các ghi nhận chưa khớp.',
  },
  ALIGHTED: { title: 'Đã đối soát', tone: 'success', guidance: null },
} as const;

const messages: Readonly<Record<string, string>> = {
  TRIP_VERSION_CONFLICT:
    'Dữ liệu chuyến đã thay đổi. Xem lại đối soát rồi xác nhận kiểm tra xe lần nữa.',
  MANIFEST_CONCURRENT_CHANGE:
    'Dữ liệu chuyến vừa thay đổi. Tải lại đối soát trước khi kết thúc.',
  TRIP_STUDENTS_ON_BOARD:
    'Còn học sinh chưa có ghi nhận xuống xe phù hợp. Kiểm tra danh sách rồi xử lý điểm danh.',
  TRIP_RECONCILIATION_REQUIRED:
    'Cần nhà trường xác minh các ghi nhận chưa khớp trước khi kết thúc.',
  TRIP_COMPLETION_CONTEXT_INVALID:
    'Kiểm tra lại xe và phân công. Liên hệ nhà trường nếu vẫn chưa kết thúc được.',
  TRIP_NOT_OPEN: 'Chuyến hiện không mở để đối soát.',
  VALIDATION_ERROR: 'Tải lại đối soát và xác nhận kiểm tra xe trước khi gửi.',
  INVALID_RESPONSE: 'Chưa xác thực được kết quả từ máy chủ. Hãy thử tải lại.',
  AUTHENTICATION_ERROR: 'Đăng nhập lại để tiếp tục.',
  AUTHORIZATION_ERROR: 'Bạn không còn quyền xem chuyến này.',
  NOT_FOUND: 'Không tìm thấy chuyến trong danh sách được giao.',
};

function problem(error: unknown) {
  return error instanceof DriverTripApiError
    ? error
    : new DriverTripApiError(0, 'NETWORK_ERROR');
}

function denied(error: DriverTripApiError) {
  return [401, 403, 404].includes(error.status);
}

function time(instant: string, timezone: string | undefined) {
  return timezone
    ? displayHour(instant, timezone)
    : displayHour(instant, 'UTC') + ' UTC';
}

function PupilRow({ pupil, timezone }: { pupil: Pupil; timezone?: string }) {
  return (
    <Stack gap="xs" style={styles.row}>
      <AppText variant="componentTitle">{pupil.student.name}</AppText>
      {pupil.movements.map((movement, index) => (
        <AppText
          key={movement.kind + ':' + movement.occurredAt + ':' + index}
          tone="muted"
        >
          {movement.kind === 'BOARD' ? 'Lên xe ' : 'Xuống xe '}
          {time(movement.occurredAt, timezone)}
        </AppText>
      ))}
      {pupil.attendanceStatus === 'ON_BOARD' ? (
        <AppText tone="danger">Chưa có ghi nhận xuống phù hợp</AppText>
      ) : null}
    </Stack>
  );
}

export default function DriverTripReconciliationScreen({ id }: { id: string }) {
  const api = useDriverApi();
  const school = useSchoolContext(api);
  const timezone =
    school.result && school.result !== 'error'
      ? school.result.timezone
      : undefined;
  const signOut = useAuthStore((state) => state.signOut);
  const attendance = useTripAttendance(id);
  const entry = useTripCompletion(id);
  const [view, setView] = useState<TripReconciliation | null>(null);
  const [detail, setDetail] = useState<DriverTripDetail | null>(null);
  const [reviewedKey, setReviewedKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState<DriverTripApiError | null>(null);
  const [notice, setNotice] = useState<DriverTripApiError | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [checkboxFocused, setCheckboxFocused] = useState(false);
  const active = useRef(false);
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    if (tripCompletionSession.store.getState()[id]?.kind === 'sending') {
      setLoading(false);
      return;
    }
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setReviewedKey(null);
    setReadError(null);
    try {
      await withTripRequestTimeout(async (signal) => {
        for (let attempt = 0; attempt < 2; attempt++) {
          const result = await api.reconciliation(id, signal);
          const trip = await api.get(id, signal).catch((error: unknown) => {
            if ('summary' in result || denied(problem(error))) throw error;
            return null;
          });
          if (signal.aborted) return;
          if (
            trip &&
            (trip.id !== id || trip.direction !== result.trip.direction)
          ) {
            throw new DriverTripApiError(502, 'INVALID_RESPONSE');
          }
          if (
            'summary' in result &&
            (trip?.status !== 'OPEN' ||
              trip.dataVersion !== result.trip.dataVersion ||
              trip.effectiveAssignment?.id !== result.assignment.id)
          )
            continue;
          const latest = tripCompletionSession.acceptRead(id, result);
          if (latest) {
            setView(latest);
            setDetail(trip);
          }
          return;
        }
        throw new DriverTripApiError(409, 'TRIP_VERSION_CONFLICT');
      }, controller);
    } catch (error) {
      if (request.current !== controller) return;
      const failure = problem(error);
      if (denied(failure) || failure.code === 'TRIP_NOT_OPEN') {
        tripCompletionSession.clearTrip(id);
        setDetail(null);
        setView(null);
        setNotice(null);
      }
      setReadError(failure);
    } finally {
      if (request.current === controller) {
        request.current = null;
        setLoading(false);
      }
    }
  }, [api, id]);

  useFocusEffect(
    useCallback(() => {
      active.current = true;
      void load();
      return () => {
        active.current = false;
        const previous = request.current;
        request.current = null;
        previous?.abort();
      };
    }, [load]),
  );

  const pendingAttendance = Object.values(attendance).some(
    (row) => row?.kind === 'sending' || row?.kind === 'unconfirmed',
  );
  const preview = view && 'summary' in view ? view : null;
  const currentReceipt = view && 'reconciliation' in view ? view : null;
  const waiting = entry?.kind === 'unconfirmed';
  const sending = entry?.kind === 'sending';
  const currentError =
    readError ?? (!view && entry?.kind === 'rejected' ? entry.error : null);
  const deniedRead = currentError && denied(currentError);
  const receipt = deniedRead
    ? null
    : entry?.kind === 'completed'
      ? entry.receipt
      : currentReceipt;
  const inspection = !!preview && canInspectTrip(preview);
  const reviewKey = preview ? completionReviewKey(preview) : null;
  const checked = reviewKey !== null && reviewedKey === reviewKey;
  const mayConfirm =
    inspection && !loading && !readError && !entry && !pendingAttendance;

  function toggleVehicleCheck() {
    if (mayConfirm) setReviewedKey(checked ? null : reviewKey);
  }

  const checkboxKeyboard = Platform.select({
    web: {
      onKeyDown(event: KeyboardEvent) {
        if (event.key !== ' ') return;
        event.preventDefault();
        if (!event.repeat) toggleVehicleCheck();
      },
    },
  });
  const directions = receipt?.trip.direction ?? preview?.trip.direction;
  const sections = preview
    ? (Object.keys(groups) as Group[]).flatMap((kind) => {
        const pupils = preview.students.filter(
          (pupil) => pupil.attendanceStatus === kind,
        );
        return pupils.length
          ? [
              {
                kind,
                count: pupils.length,
                data: kind === 'ALIGHTED' && !expanded ? [] : pupils,
              },
            ]
          : [];
      })
    : [];

  function back() {
    if (router.canGoBack()) router.back();
    else router.replace({ pathname: '/driver-trips/[id]', params: { id } });
  }

  async function finish() {
    if (!preview || !mayConfirm || !checked) return;
    setNotice(null);
    setReviewedKey(null);
    const result = await tripCompletionSession.submit(
      id,
      preview,
      reviewedKey,
      pendingAttendance,
      (signal) => api.complete(id, preview, signal),
    );
    if (!active.current || !result) return;
    if (result.kind === 'rejected') {
      if (denied(result.error)) {
        tripCompletionSession.clearTrip(id);
        setDetail(null);
        setView(null);
        setReadError(result.error);
      } else {
        setNotice(result.error);
        void load();
      }
    }
  }

  const header = (
    <Stack gap="lg">
      {directions ? (
        <Stack gap="xs" style={styles.summary}>
          <StatusBadge
            status={receipt ? 'info' : 'success'}
            label={receipt ? tripStates.COMPLETED.label : tripStates.OPEN.label}
          />
          {detail ? (
            <AppText variant="componentTitle">
              {detail.schedule.routeLabel}
            </AppText>
          ) : null}
          <AppText tone="muted">
            {tripDirection(directions)}
            {detail ? `, ${displayDay(detail.serviceDate)}` : ''}
          </AppText>
          {detail?.driver ? (
            <AppText tone="muted">Tài xế {detail.driver.name}</AppText>
          ) : null}
          {receipt ? (
            <Stack gap="xs" style={styles.receipt}>
              <AppText variant="componentTitle">
                Kết thúc lúc {time(receipt.trip.completedAt, timezone)}
              </AppText>
              <AppText tone="muted">
                {displayDay(
                  schoolDate(
                    Date.parse(receipt.trip.completedAt),
                    timezone ?? 'UTC',
                  ),
                )}
              </AppText>
              <AppText>
                Đã đối soát {receipt.reconciliation.reconciledCount} học sinh
              </AppText>
              <AppText>
                Đã xác nhận kiểm tra {receipt.reconciliation.vehicleIds.length}{' '}
                xe
              </AppText>
            </Stack>
          ) : null}
        </Stack>
      ) : null}
      {loading && !receipt ? (
        <AppText accessibilityLiveRegion="polite" tone="muted">
          Đang tải đối soát…
        </AppText>
      ) : null}
      {sending ? (
        <AppText accessibilityLiveRegion="polite">
          Đang gửi yêu cầu kết thúc chuyến…
        </AppText>
      ) : null}
      {waiting ? (
        <Alert severity="warning" title="Chưa xác nhận kết thúc">
          Kiểm tra lại kết quả từ máy chủ. Khi mất mạng, liên hệ nhà trường qua
          điện thoại.
        </Alert>
      ) : null}
      {currentError || (notice && !receipt) ? (
        <Alert
          severity={deniedRead ? 'danger' : 'warning'}
          title={
            currentError ? 'Chưa tải được đối soát' : 'Chưa thể kết thúc chuyến'
          }
        >
          {messages[(currentError ?? notice)?.code ?? ''] ??
            'Kiểm tra kết nối và tải lại kết quả.'}
        </Alert>
      ) : null}
      {preview && !receipt ? (
        <Stack gap="xs">
          <AppText variant="sectionTitle" accessibilityRole="header">
            Học sinh đã lên xe
          </AppText>
          {preview.students.length === 0 ? (
            <AppText tone="muted">Chưa có học sinh lên xe.</AppText>
          ) : null}
          {pendingAttendance ? (
            <Alert severity="warning" title="Còn điểm danh chưa xác nhận">
              Về chi tiết chuyến để kiểm tra điểm danh trước khi kết thúc.
            </Alert>
          ) : null}
        </Stack>
      ) : null}
    </Stack>
  );

  const footer =
    !receipt && inspection && !waiting && preview ? (
      <Stack gap="sm" style={styles.inspection}>
        <AppText variant="sectionTitle" accessibilityRole="header">
          Kiểm tra xe thực tế
        </AppText>
        {preview.vehiclesToCheck.map((vehicle) => (
          <Stack
            key={vehicle.id}
            direction="row"
            gap="sm"
            style={styles.vehicle}
          >
            <MaterialIcon name="directions_bus" color={colors.primary} />
            <AppText style={styles.flex}>
              {vehicle.plateNumber} ({vehicle.code})
            </AppText>
          </Stack>
        ))}
        <Pressable
          accessibilityRole="checkbox"
          aria-checked={checked}
          accessibilityState={{ disabled: !mayConfirm }}
          disabled={!mayConfirm}
          onPress={toggleVehicleCheck}
          onFocus={() => setCheckboxFocused(true)}
          onBlur={() => setCheckboxFocused(false)}
          style={({ pressed }) => [
            styles.checkbox,
            (pressed || checked) && styles.selected,
            checkboxFocused && styles.focused,
          ]}
          {...checkboxKeyboard}
        >
          <View
            style={[styles.checkMark, checked && styles.checkMarkSelected]}
            aria-hidden
          >
            {checked ? (
              <MaterialIcon name="check" size={16} color={colors.onPrimary} />
            ) : null}
          </View>
          <AppText style={styles.flex}>
            Tôi đã kiểm tra thực tế tất cả xe trong danh sách
          </AppText>
        </Pressable>
      </Stack>
    ) : null;

  return (
    <View style={styles.page}>
      <AppHeader
        title={receipt ? 'Biên nhận kết thúc' : 'Đối soát chuyến'}
        onBack={back}
        backLabel="Về chi tiết chuyến"
      />
      <Screen edges={['left', 'right']} contentContainerStyle={styles.content}>
        <SectionList
          sections={receipt ? [] : sections}
          keyExtractor={(pupil) => pupil.student.id}
          stickySectionHeadersEnabled={false}
          contentContainerStyle={styles.list}
          ListHeaderComponent={header}
          ListFooterComponent={footer}
          renderItem={({ item }) => (
            <PupilRow pupil={item} timezone={timezone} />
          )}
          renderSectionHeader={({ section }) => (
            <Stack gap="xs" style={styles.group}>
              <StatusBadge
                status={groups[section.kind].tone}
                label={`${groups[section.kind].title} (${section.count})`}
              />
              {groups[section.kind].guidance ? (
                <AppText tone="muted">{groups[section.kind].guidance}</AppText>
              ) : null}
              {section.kind === 'ALIGHTED' ? (
                <Button
                  variant="secondary"
                  onPress={() => setExpanded(!expanded)}
                  aria-expanded={expanded}
                >
                  {expanded ? 'Thu gọn danh sách' : 'Xem danh sách đã đối soát'}
                </Button>
              ) : null}
            </Stack>
          )}
        />
      </Screen>
      <BottomActionBar>
        {receipt ? (
          <Button fullWidth onPress={back}>
            Về chi tiết chuyến
          </Button>
        ) : currentError?.status === 401 ? (
          <Button fullWidth onPress={() => void signOut()}>
            Đăng nhập lại
          </Button>
        ) : deniedRead ? (
          <Button fullWidth onPress={back}>
            Về chi tiết chuyến
          </Button>
        ) : waiting ? (
          <Button fullWidth loading={loading} onPress={() => void load()}>
            Kiểm tra lại kết quả
          </Button>
        ) : currentError && currentError.code !== 'TRIP_NOT_OPEN' ? (
          <Button fullWidth onPress={() => void load()}>
            Thử lại
          </Button>
        ) : inspection || sending ? (
          <Button
            fullWidth
            disabled={!mayConfirm || !checked}
            loading={sending}
            onPress={() => void finish()}
          >
            {sending ? 'Đang kết thúc…' : 'Kết thúc chuyến'}
          </Button>
        ) : (
          <Button fullWidth variant="secondary" onPress={back}>
            Về chi tiết chuyến
          </Button>
        )}
      </BottomActionBar>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { flex: 1, padding: 0 },
  list: { padding: spacing.lg, paddingBottom: spacing.xl },
  summary: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
  },
  receipt: {
    marginTop: spacing.sm,
    paddingTop: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  group: { paddingTop: spacing.lg, paddingBottom: spacing.sm },
  row: {
    paddingVertical: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  inspection: {
    marginTop: spacing.lg,
    paddingTop: spacing.lg,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  vehicle: { minHeight: 36, alignItems: 'center' },
  checkbox: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
  },
  selected: { backgroundColor: colors.surfaceMuted },
  focused: { borderColor: colors.focus },
  checkMark: {
    height: 22,
    width: 22,
    borderWidth: 1,
    borderColor: colors.primary,
    borderRadius: radius.xs,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkMarkSelected: { backgroundColor: colors.primary },
  flex: { flex: 1, minWidth: 0 },
});
