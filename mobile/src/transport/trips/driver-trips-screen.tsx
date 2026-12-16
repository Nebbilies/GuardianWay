import { router, useFocusEffect } from 'expo-router';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/app-text';
import { Screen } from '@/components/screen';
import { Stack } from '@/components/stack';
import { Alert, Button, EmptyState, StatusBadge } from '@/components/ui';
import { MaterialIcon } from '@/components/ui/material-icon';
import { AccountHeader } from '@/components/account-header';
import { colors, radius, spacing, theme } from '@/constants/theme';

import type { DriverTrip } from './contracts';
import {
  tripDirection,
  tripStates,
  useDriverApi,
  useSchoolContext,
  useTripClock,
} from './driver-context';
import {
  allOpenTrips,
  appendTrips,
  displayDay,
  displayHour,
  moveDay,
  schoolDate,
} from './trip-schedule';

type Api = ReturnType<typeof useDriverApi>;

const TripCard = memo(function TripCard({
  trip,
  timezone,
  due = false,
  showDay = false,
}: {
  trip: DriverTrip;
  timezone: string;
  due?: boolean;
  showDay?: boolean;
}) {
  const { id, status, direction, plannedStartAt, serviceDate, vehicle } = trip;
  const active = status === 'OPEN';
  const state = tripStates[status];
  const [focused, setFocused] = useState(false);
  const openTrip = useCallback(() => {
    router.push({ pathname: '/driver-trips/[id]', params: { id } });
  }, [id]);

  return (
    <Pressable
      accessibilityRole="link"
      onPress={openTrip}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={({ pressed }) => [
        styles.tripCard,
        active && styles.activeTrip,
        pressed && styles.tripPressed,
        focused && styles.focused,
      ]}
    >
      <View style={styles.clock}>
        <AppText
          variant="sectionTitle"
          tone={active ? 'success' : 'default'}
          style={styles.time}
        >
          {displayHour(plannedStartAt, timezone)}
        </AppText>
        <AppText variant="label" tone="muted">
          Dự kiến
        </AppText>
      </View>
      <Stack gap="xs" style={styles.tripInfo}>
        <AppText variant="componentTitle">{tripDirection(direction)}</AppText>
        {showDay ? (
          <AppText variant="compact" tone="muted">
            {displayDay(serviceDate)}
          </AppText>
        ) : null}
        <View style={styles.vehicle}>
          <MaterialIcon name="directions_bus" />
          <AppText variant="compact" tone="muted">
            {vehicle ? 'Biển số ' + vehicle.plateNumber : 'Chưa phân xe'}
          </AppText>
        </View>
        <View style={styles.tripStatus}>
          <StatusBadge label={state.label} status={state.tone} />
          {due ? (
            <AppText tone="warning" variant="compact">
              Đến giờ dự kiến
            </AppText>
          ) : null}
        </View>
      </Stack>
      <MaterialIcon name="chevron_right" />
    </Pressable>
  );
});

function DayArrow({
  label,
  icon,
  onPress,
}: {
  label: string;
  icon: 'chevron_left' | 'chevron_right';
  onPress: () => void;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={({ pressed }) => [
        styles.dayArrow,
        pressed && styles.dayArrowPressed,
        focused && styles.focused,
      ]}
    >
      <MaterialIcon name={icon} color={colors.primary} size={24} />
    </Pressable>
  );
}

function DailyTrips({
  api,
  day,
  timezone,
  now,
  pinned,
}: {
  api: Api;
  day: string;
  timezone: string;
  now: number;
  pinned: ReadonlySet<string>;
}) {
  const [trips, setTrips] = useState<DriverTrip[]>([]);
  const [page, setPage] = useState(1);
  const [nextPage, setNextPage] = useState<number | null>(null);
  const [state, setState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [request, setRequest] = useState(0);

  useEffect(() => {
    let active = true;
    api
      .list({ serviceDate: day, sort: 'plannedStartAt', page, limit: 20 })
      .then(
        (result) => {
          if (!active) return;
          setTrips((current) =>
            page === 1 ? result.data : appendTrips(current, result.data),
          );
          setNextPage(result.metadata.nextPage);
          setState('loaded');
        },
        () => {
          if (active) setState('error');
        },
      );
    return () => {
      active = false;
    };
  }, [api, day, page, request]);

  const visible = trips.filter((trip) => !pinned.has(trip.id));
  return (
    <Stack gap="sm">
      {visible.map((trip) => (
        <TripCard
          key={trip.id}
          trip={trip}
          timezone={timezone}
          due={
            trip.status === 'PLANNED' && Date.parse(trip.plannedStartAt) <= now
          }
        />
      ))}
      {state === 'loading' && (
        <AppText accessibilityLiveRegion="polite" tone="muted">
          Đang tải lịch…
        </AppText>
      )}
      {state === 'error' && (
        <Alert
          severity="danger"
          title="Chưa tải được lịch"
          action={
            <Button
              variant="secondary"
              size="compact"
              onPress={() => {
                setState('loading');
                setRequest((value) => value + 1);
              }}
            >
              Thử lại
            </Button>
          }
        >
          Kiểm tra kết nối rồi thử lại.
        </Alert>
      )}
      {state === 'loaded' &&
        visible.length === 0 &&
        !nextPage &&
        (trips.length ? (
          <AppText tone="muted">
            Chuyến của ngày này nằm trong mục Đang hoạt động.
          </AppText>
        ) : (
          <EmptyState
            title="Không có chuyến"
            description="Không có chuyến được giao vào ngày này."
          />
        ))}
      {state === 'loaded' && nextPage && (
        <Button
          variant="secondary"
          onPress={() => {
            setState('loading');
            setPage(nextPage);
          }}
        >
          Tải thêm
        </Button>
      )}
    </Stack>
  );
}

export default function DriverTripsScreen() {
  const api = useDriverApi();
  const school = useSchoolContext(api);
  const now = useTripClock();
  const [selected, setSelected] = useState<string | null>(null);
  const [pinned, setPinned] = useState<DriverTrip[] | 'error' | null>(null);
  const [refresh, setRefresh] = useState(0);
  const timezone =
    school.result && school.result !== 'error' ? school.result.timezone : null;
  const today = timezone ? schoolDate(now, timezone) : '';
  const day = selected ?? today;
  const pinnedIds = useMemo(
    () => new Set(Array.isArray(pinned) ? pinned.map((trip) => trip.id) : []),
    [pinned],
  );

  useEffect(() => {
    if (!timezone || refresh === 0) return;
    let active = true;
    allOpenTrips(api).then(
      (result) => {
        if (active) setPinned(result);
      },
      () => {
        if (active) setPinned('error');
      },
    );
    return () => {
      active = false;
    };
  }, [api, timezone, refresh]);

  useFocusEffect(
    useCallback(() => {
      setRefresh((value) => value + 1);
    }, []),
  );

  return (
    <View style={styles.page} testID="driver-trips">
      <AccountHeader title="Chuyến của tôi" testID="driver-trips-header" />
      <Screen
        scroll
        edges={['left', 'right', 'bottom']}
        style={styles.scheduleSurface}
        contentContainerStyle={styles.screenContent}
      >
        <Stack gap="xl">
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
              Cần múi giờ của trường để hiển thị đúng lịch.
            </Alert>
          )}
          {school.result === null && (
            <AppText accessibilityLiveRegion="polite" tone="muted">
              Đang tải lịch của trường…
            </AppText>
          )}
          {timezone && (
            <>
              {pinned === null ? (
                <AppText accessibilityLiveRegion="polite" tone="muted">
                  Đang tải danh sách chuyến hoạt động…
                </AppText>
              ) : pinned === 'error' ? (
                <Alert
                  severity="danger"
                  title="Chưa tải được chuyến đang hoạt động"
                  action={
                    <Button
                      variant="secondary"
                      size="compact"
                      onPress={() => {
                        setPinned(null);
                        setRefresh((value) => value + 1);
                      }}
                    >
                      Thử lại
                    </Button>
                  }
                >
                  Kiểm tra kết nối rồi thử lại.
                </Alert>
              ) : pinned.length > 0 ? (
                <Stack gap="sm">
                  <AppText variant="sectionTitle" accessibilityRole="header">
                    Đang hoạt động
                  </AppText>
                  {pinned.map((trip) => (
                    <TripCard
                      key={trip.id}
                      trip={trip}
                      timezone={timezone}
                      showDay={trip.serviceDate !== day}
                    />
                  ))}
                </Stack>
              ) : null}
              <Stack gap="md">
                <View style={styles.datePicker}>
                  <Stack gap="xs" style={styles.dateLabel}>
                    <AppText
                      variant="label"
                      tone="muted"
                      accessibilityRole="header"
                    >
                      Lịch theo ngày
                    </AppText>
                    <AppText
                      accessibilityLiveRegion="polite"
                      variant="componentTitle"
                    >
                      {displayDay(day)}
                    </AppText>
                    {selected === null ? (
                      <AppText variant="compact" tone="muted">
                        Hôm nay
                      </AppText>
                    ) : (
                      <Button
                        variant="secondary"
                        size="compact"
                        style={styles.todayAction}
                        onPress={() => setSelected(null)}
                      >
                        Hôm nay
                      </Button>
                    )}
                  </Stack>
                  <View style={styles.dayActions}>
                    <DayArrow
                      label="Ngày trước"
                      icon="chevron_left"
                      onPress={() => setSelected(moveDay(day, -1))}
                    />
                    <DayArrow
                      label="Ngày sau"
                      icon="chevron_right"
                      onPress={() => setSelected(moveDay(day, 1))}
                    />
                  </View>
                </View>
                <DailyTrips
                  key={day + ':' + refresh}
                  api={api}
                  day={day}
                  timezone={timezone}
                  now={now}
                  pinned={pinnedIds}
                />
              </Stack>
              {Array.isArray(pinned) && pinned.length === 0 ? (
                <AppText variant="compact" tone="muted">
                  Không có chuyến đang hoạt động.
                </AppText>
              ) : null}
            </>
          )}
        </Stack>
      </Screen>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.surface },
  scheduleSurface: { backgroundColor: colors.surface },
  screenContent: { paddingBottom: spacing.layout + spacing.xl },
  datePicker: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.md,
    backgroundColor: colors.surfaceMuted,
    borderRadius: radius.lg,
    borderCurve: 'continuous',
  },
  dateLabel: { flex: 1 },
  dayActions: { flexDirection: 'row', gap: spacing.xs },
  todayAction: { borderColor: 'transparent', paddingHorizontal: spacing.sm },
  dayArrow: {
    minHeight: theme.compactControlHeight,
    minWidth: theme.compactControlHeight,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
    borderRadius: radius.md,
    borderCurve: 'continuous',
    borderColor: 'transparent',
    borderWidth: 2,
    backgroundColor: colors.surface,
  },
  dayArrowPressed: { backgroundColor: colors.surfaceSelected },
  tripCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: radius.lg,
    borderCurve: 'continuous',
    borderWidth: 1,
    padding: spacing.lg,
    gap: spacing.md,
  },
  activeTrip: { borderLeftWidth: 4, borderLeftColor: colors.success },
  tripPressed: { backgroundColor: colors.surfaceSelected },
  focused: { borderColor: colors.focus },
  clock: { alignSelf: 'flex-start', gap: spacing.xs, minWidth: 66 },
  time: { fontVariant: ['tabular-nums'] },
  tripInfo: {
    flex: 1,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: colors.border,
    paddingLeft: spacing.md,
  },
  vehicle: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  tripStatus: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.xs,
  },
});
