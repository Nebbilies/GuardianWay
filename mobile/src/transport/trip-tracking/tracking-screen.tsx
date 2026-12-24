import { router } from 'expo-router';
import { useCallback, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { apiRequest } from '@/auth/api-client';
import { useAuthStore } from '@/auth/auth-store';
import { AppHeader } from '@/components/app-header';
import { AppText } from '@/components/app-text';
import { Screen } from '@/components/screen';
import { Stack } from '@/components/stack';
import { Alert, Button, StatusBadge } from '@/components/ui';
import { MaterialIcon } from '@/components/ui/material-icon';
import { colors, radius, spacing } from '@/constants/theme';
import type { LinkedStudent } from '../registrations/contracts';
import { formatCivilDate } from '../registrations/draft';
import { OptionSheet, SingleDateSheet } from '../registrations/picker-sheet';
import { SelectField } from '../registrations/registration-ui';
import { loadStudents } from '../trip-results/client';
import { createTrackingApi, lostTrackingAccess } from './api';
import type { TrackingTrip } from './contracts';
import {
  directionLabel,
  gpsLabels,
  plannedTime,
  schoolDay,
  selectChildPlan,
  trackingTime,
  tripLabel,
} from './presentation';
import TrackingMap from './tracking-map';
import { useTrackingRequest } from './use-tracking-request';

const api = createTrackingApi(apiRequest);
const pollTrips = () => true;
const pollPosition = (trip: TrackingTrip) => trip.freshness.status !== 'ENDED';

export default function TrackingScreen() {
  const generation = useAuthStore((state) => state.sessionGeneration);
  return <TrackingContent key={generation} />;
}

function TrackingContent() {
  const children = useTrackingRequest(loadStudents);
  const eligible = children.data?.filter((child) => child.canTrack) ?? [];

  return (
    <View style={styles.screen}>
      <AppHeader
        title="Theo dõi xe"
        onBack={() =>
          router.canGoBack() ? router.back() : router.replace('/')
        }
      />
      <Screen scroll edges={['left', 'right', 'bottom']}>
        <Stack gap="lg">
          {Boolean(children.error) && (
            <LoadError error={children.error} retry={children.reload} />
          )}
          {!children.data && children.loading && (
            <AppText accessibilityLiveRegion="polite">
              Đang tải danh sách con…
            </AppText>
          )}
          {children.data && !eligible.length && (
            <AppText>Hiện chưa có con được cấp quyền theo dõi xe.</AppText>
          )}
          {eligible.length > 0 && <ChildSelection eligible={eligible} />}
        </Stack>
      </Screen>
    </View>
  );
}

function ChildSelection({ eligible }: { eligible: LinkedStudent[] }) {
  const [chosenChild, setChosenChild] = useState('');
  const [choosingChild, setChoosingChild] = useState(false);
  const child =
    eligible.find((item) => item.id === chosenChild) ??
    (eligible.length === 1 ? eligible[0] : undefined);
  const childPicker = (
    <SelectField
      label="Học sinh"
      value={child?.name}
      placeholder="Chọn con"
      onPress={() => setChoosingChild(true)}
    />
  );

  return (
    <>
      {child ? (
        <ChildTracking
          key={child.id}
          studentId={child.id}
          childPicker={childPicker}
        />
      ) : (
        childPicker
      )}
      {choosingChild && (
        <OptionSheet
          title="Chọn con để theo dõi"
          selectedId={child?.id ?? ''}
          options={eligible.map((item) => ({
            id: item.id,
            title: item.name,
            description: item.classLabel ?? undefined,
          }))}
          onSelect={(id) => {
            setChosenChild(id);
            setChoosingChild(false);
          }}
          onClose={() => setChoosingChild(false)}
        />
      )}
    </>
  );
}

function ChildTracking({
  studentId,
  childPicker,
}: {
  studentId: string;
  childPicker: ReactNode;
}) {
  const [date, setDate] = useState('');
  const [choosingDate, setChoosingDate] = useState(false);
  const readContext = useCallback(
    (signal: AbortSignal) => api.list(studentId, '', 1, signal),
    [studentId],
  );
  const context = useTrackingRequest(readContext);
  const timezone = context.data?.metadata.schoolTimezone;
  const serviceDate = date || (timezone ? schoolDay(timezone) : '');
  return (
    <Stack gap="lg">
      <Stack direction="row" gap="sm" wrap>
        <View style={styles.picker}>{childPicker}</View>
        {serviceDate && (
          <View style={styles.picker}>
            <SelectField
              label="Ngày đi xe"
              value={formatCivilDate(serviceDate)}
              placeholder="Chọn ngày"
              onPress={() => setChoosingDate(true)}
            />
          </View>
        )}
      </Stack>
      {Boolean(context.error) && (
        <LoadError error={context.error} retry={context.reload} />
      )}
      {!timezone && context.loading && (
        <AppText tone="muted">Đang xác định ngày theo giờ trường…</AppText>
      )}
      {serviceDate && (
        <DailyTrips
          key={serviceDate}
          studentId={studentId}
          date={serviceDate}
        />
      )}
      {choosingDate && (
        <SingleDateSheet
          title="Chọn ngày đi xe"
          value={serviceDate}
          onSelect={(next) => {
            setDate(next);
            setChoosingDate(false);
          }}
          onClose={() => setChoosingDate(false)}
        />
      )}
    </Stack>
  );
}

function DailyTrips({ studentId, date }: { studentId: string; date: string }) {
  const [page, setPage] = useState(1);
  const [tripId, setTripId] = useState('');
  return (
    <TripChoices
      key={page}
      studentId={studentId}
      date={date}
      page={page}
      tripId={tripId}
      chooseTrip={setTripId}
      changePage={(next) => {
        setTripId('');
        setPage(next);
      }}
    />
  );
}

function TripChoices({
  studentId,
  date,
  page,
  tripId,
  chooseTrip,
  changePage,
}: {
  studentId: string;
  date: string;
  page: number;
  tripId: string;
  chooseTrip: (id: string) => void;
  changePage: (page: number) => void;
}) {
  const read = useCallback(
    (signal: AbortSignal) => api.list(studentId, date, page, signal),
    [studentId, date, page],
  );
  const list = useTrackingRequest(read, pollTrips);
  const metadata = list.data?.metadata;
  const selected = list.data?.data.find((item) => item.trip.id === tripId);
  return (
    <Stack gap="sm">
      <AppText variant="label" tone="muted" accessibilityRole="header">
        Chuyến
      </AppText>
      {Boolean(list.error) && (
        <LoadError
          error={list.error}
          retry={list.reload}
          hadData={Boolean(list.data)}
        />
      )}
      {list.loading && !list.data && (
        <AppText tone="muted">Đang tải chuyến…</AppText>
      )}
      {list.data?.data.length === 0 && (
        <AppText tone="muted">Chưa có chuyến cho ngày này.</AppText>
      )}
      <Stack direction="row" gap="sm" wrap>
        {list.data?.data.map((entry) => (
          <Button
            key={entry.trip.id}
            variant="secondary"
            style={tripId === entry.trip.id && styles.selectedTrip}
            onPress={() => chooseTrip(entry.trip.id)}
            accessibilityState={{ selected: tripId === entry.trip.id }}
            leftIcon={
              tripId === entry.trip.id ? (
                <MaterialIcon name="check" color={colors.accent} />
              ) : undefined
            }
          >
            {`Chuyến ${directionLabel[entry.trip.direction].toLowerCase()}${entry.vehicle ? ' xe ' + entry.vehicle.code : ' (' + tripLabel[entry.trip.status].toLowerCase() + ')'}`}
          </Button>
        ))}
      </Stack>
      {metadata && (metadata.previousPage || metadata.nextPage) ? (
        <Stack direction="row" gap="sm">
          <Button
            variant="secondary"
            disabled={!metadata.previousPage}
            onPress={() =>
              metadata.previousPage && changePage(metadata.previousPage)
            }
          >
            Trước
          </Button>
          <Button
            variant="secondary"
            disabled={!metadata.nextPage}
            onPress={() => metadata.nextPage && changePage(metadata.nextPage)}
          >
            Sau
          </Button>
        </Stack>
      ) : null}
      {selected && (
        <TripPosition key={tripId} tripId={tripId} studentId={studentId} />
      )}
    </Stack>
  );
}

function TripPosition({
  tripId,
  studentId,
}: {
  tripId: string;
  studentId: string;
}) {
  const read = useCallback(
    (signal: AbortSignal) => api.detail(tripId, studentId, signal),
    [tripId, studentId],
  );
  const resource = useTrackingRequest(read, pollPosition);
  const detail = resource.data;
  const plan = detail && selectChildPlan(detail, studentId);
  const position = detail?.latestPosition;
  const measuredTime =
    detail && position
      ? trackingTime(position.measuredAt, detail.schoolTimezone)
      : undefined;
  const stop = plan?.plannedTripStopId
    ? detail?.plannedStops.find(
        (candidate) => candidate.tripStopId === plan.plannedTripStopId,
      )
    : undefined;
  const renderedStop =
    stop?.latitude != null && stop.longitude != null
      ? {
          latitude: stop.latitude,
          longitude: stop.longitude,
          label: plan?.plannedStopName ?? 'Điểm theo kế hoạch',
        }
      : null;

  if (detail && !plan)
    return <AppText>Chuyến này hiện không có học sinh đã chọn.</AppText>;
  const badge =
    detail?.freshness.status === 'FRESH' && resource.error
      ? { label: 'Chưa xác nhận độ mới', tone: 'warning' as const }
      : detail && gpsLabels[detail.freshness.status];
  return (
    <Stack gap="lg" style={styles.detail}>
      <Stack direction="row" align="center" justify="space-between" wrap>
        <Stack direction="row" align="center" gap="sm" wrap>
          <AppText variant="componentTitle" accessibilityRole="header">
            Vị trí xe
          </AppText>
          {badge && <StatusBadge label={badge.label} status={badge.tone} />}
        </Stack>
        {detail && !resource.error && (
          <Button
            variant="secondary"
            size="compact"
            hitSlop={2}
            disabled={resource.loading}
            onPress={resource.reload}
            accessibilityLabel="Tải lại vị trí"
            leftIcon={<MaterialIcon name="refresh" color={colors.primary} />}
          >
            Tải lại
          </Button>
        )}
      </Stack>
      {resource.loading && !detail && (
        <AppText tone="muted">Đang tải vị trí…</AppText>
      )}
      {Boolean(resource.error) && (
        <LoadError
          error={resource.error}
          retry={resource.reload}
          hadData={Boolean(detail)}
        />
      )}
      {detail && (
        <>
          <TrackingMap
            vehicle={
              position
                ? {
                    ...position,
                    label: position.vehicleCode ?? 'Vị trí xe gần nhất',
                  }
                : null
            }
            stop={renderedStop}
          />
          {position && (
            <Stack gap="xs">
              {position.vehicleId !== detail.vehicle?.id && (
                <AppText variant="compact">
                  Xe gửi vị trí {position.vehicleCode ?? 'chưa có mã'}
                </AppText>
              )}
              <Stack direction="row" align="center" gap="xs">
                <MaterialIcon name="schedule" size={16} />
                <AppText
                  variant="compact"
                  accessibilityLabel={`Xe ghi vị trí lúc ${measuredTime}`}
                >
                  {measuredTime}
                </AppText>
              </Stack>
            </Stack>
          )}
          {!position && detail.freshness.status === 'ENDED' && (
            <AppText tone="muted">
              Chuyến chưa có vị trí GPS được ghi nhận.
            </AppText>
          )}
          <Stack direction="row" gap="sm" style={styles.schedule}>
            <MaterialIcon name="schedule" size={20} color={colors.accent} />
            <Stack gap="xs" style={styles.scheduleCopy}>
              <AppText variant="label" tone="muted" accessibilityRole="header">
                Giờ {detail.trip.direction === 'PICKUP' ? 'đón' : 'trả'} kế
                hoạch
              </AppText>
              <AppText variant="componentTitle">
                {plan?.plannedAt
                  ? plannedTime(
                      plan.plannedAt,
                      detail.schoolTimezone,
                      detail.trip.serviceDate,
                    )
                  : 'Chưa có giờ kế hoạch'}
              </AppText>
              <AppText tone="muted">
                {plan?.plannedStopName ?? 'Chưa có điểm kế hoạch'}
              </AppText>
              {detail.trip.status === 'CANCELLED' && (
                <AppText tone="warning">Chuyến đã hủy.</AppText>
              )}
            </Stack>
          </Stack>
        </>
      )}
    </Stack>
  );
}

function LoadError({
  error,
  retry,
  hadData,
}: {
  error: unknown;
  retry: () => void;
  hadData?: boolean;
}) {
  return (
    <Alert
      severity="warning"
      title={
        lostTrackingAccess(error)
          ? 'Dữ liệu này hiện không xem được'
          : 'Chưa tải được dữ liệu'
      }
      action={
        <Button variant="secondary" onPress={retry}>
          Thử lại
        </Button>
      }
    >
      {hadData
        ? 'Đang hiển thị thông tin đã nhận.'
        : 'Kiểm tra kết nối hoặc quyền theo dõi rồi thử lại.'}
    </Alert>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  picker: { flexBasis: 134, flexGrow: 1, minWidth: 0 },
  selectedTrip: {
    backgroundColor: colors.surfaceSelected,
  },
  detail: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    marginTop: spacing.sm,
    paddingTop: spacing.sm,
  },
  schedule: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderLeftWidth: 3,
    borderLeftColor: colors.accent,
    padding: spacing.md,
  },
  scheduleCopy: { flex: 1 },
});
