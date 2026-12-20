import { Link, router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  View,
} from 'react-native';

import { useAuthStore } from '@/auth/auth-store';
import { AppHeader } from '@/components/app-header';
import { AppText } from '@/components/app-text';
import { Screen } from '@/components/screen';
import { Stack } from '@/components/stack';
import { Alert, Button } from '@/components/ui';
import { MaterialIcon } from '@/components/ui/material-icon';
import { useTheme } from '@/hooks/use-theme';
import type { LinkedStudent } from '../registrations/contracts';
import { formatCivilDate } from '../registrations/draft';
import { OptionSheet, SingleDateSheet } from '../registrations/picker-sheet';
import { accessDenied, tripResultMessage } from './api';
import { loadStudents, tripResultsApi } from './client';
import { rangeIsValid, type Query, type Trip } from './contracts';
import { directionLabel, time, tripStatus } from './presentation';

type ResultPage = Awaited<ReturnType<typeof tripResultsApi.list>>;
const blank: Query = { studentId: '', dateFrom: '', dateTo: '' };

export default function TripHistoryScreen() {
  const generation = useAuthStore((state) => state.sessionGeneration);
  return <History key={generation} />;
}

function History() {
  const theme = useTheme();
  const [students, setStudents] = useState<LinkedStudent[]>([]);
  const [ready, setReady] = useState(false);
  const [filters, setFilters] = useState<Query>(blank);
  const [picker, setPicker] = useState<
    'student' | 'from' | 'to' | 'direction'
  >();
  const [results, setResults] = useState<ResultPage | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const currentQuery = useRef<Query | null>(null);
  const request = useRef<AbortController | null>(null);
  const eligibility = useRef<AbortController | null>(null);

  const load = useCallback(async (query: Query, page = 1) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setBusy(true);
    if (page === 1) setResults(null);
    try {
      const next = await tripResultsApi.list(
        { ...query, page },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setResults((previous) =>
        page === 1 || !previous
          ? next
          : {
              ...next,
              data: [
                ...new Map(
                  [...previous.data, ...next.data].map((row) => [row.id, row]),
                ).values(),
              ],
            },
      );
    } catch (error) {
      if (controller.signal.aborted) return;
      if (accessDenied(error)) {
        setResults(null);
        currentQuery.current = null;
        try {
          const eligible = (await loadStudents(controller.signal)).filter(
            (row) => row.canTrack,
          );
          if (!controller.signal.aborted) {
            setStudents(eligible);
            if (!eligible.some((row) => row.id === query.studentId))
              setFilters((previous) => ({ ...previous, studentId: '' }));
          }
        } catch {
          if (!controller.signal.aborted) setReady(false);
        }
      }
      if (!controller.signal.aborted) setError(tripResultMessage(error));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }, []);

  const refresh = useCallback(async () => {
    eligibility.current?.abort();
    request.current?.abort();
    const controller = new AbortController();
    eligibility.current = controller;
    setReady(false);
    setBusy(true);
    setError('');
    setResults(null);
    try {
      const eligible = (await loadStudents(controller.signal)).filter(
        (row) => row.canTrack,
      );
      if (controller.signal.aborted) return;
      const submitted = currentQuery.current;
      setStudents(eligible);
      setFilters((previous) =>
        eligible.some((row) => row.id === previous.studentId)
          ? previous
          : {
              ...previous,
              studentId: eligible.length === 1 ? eligible[0].id : '',
            },
      );
      setReady(true);
      if (submitted && eligible.some((row) => row.id === submitted.studentId)) {
        void load(submitted);
        return;
      }
      if (submitted) {
        currentQuery.current = null;
        setError('Bạn không còn quyền xem kết quả của học sinh đã chọn.');
      }
    } catch (error) {
      if (!controller.signal.aborted) setError(tripResultMessage(error));
    }
    if (!controller.signal.aborted) setBusy(false);
  }, [load]);

  useFocusEffect(
    useCallback(() => {
      void refresh();
      return () => {
        eligibility.current?.abort();
        request.current?.abort();
      };
    }, [refresh]),
  );

  function edit(next: Query) {
    request.current?.abort();
    currentQuery.current = null;
    setFilters(next);
    setResults(null);
    setError('');
    setBusy(false);
  }
  function chooseDate(date: string) {
    const next =
      picker === 'from'
        ? {
            ...filters,
            dateFrom: date,
            dateTo:
              !filters.dateTo || filters.dateTo < date ? date : filters.dateTo,
          }
        : { ...filters, dateTo: date };
    edit(next);
    setPicker(undefined);
  }
  const selected = students.find((row) => row.id === filters.studentId);
  const rangeValid = rangeIsValid(filters.dateFrom, filters.dateTo);
  const title = selected?.name ?? 'Chọn học sinh';
  const textDate = (date: string, placeholder: string) =>
    date ? formatCivilDate(date) : placeholder;
  const submitted = results ? filters : null;

  function row({ item }: { item: Trip }) {
    const zone = results?.metadata.schoolTimezone;
    if (!zone || !submitted) return null;
    return (
      <Link
        href={{
          pathname: '/trip-results/[tripId]',
          params: {
            tripId: item.id,
            studentId: submitted.studentId,
            date: item.serviceDate,
          },
        }}
        asChild
      >
        <Pressable accessibilityRole="link">
          {({ pressed }) => (
            <View
              style={[
                styles.row,
                {
                  borderBottomColor: theme.colors.border,
                  backgroundColor: pressed
                    ? theme.colors.surfaceMuted
                    : theme.colors.background,
                },
              ]}
            >
              <Stack gap="xs" style={styles.flex}>
                <AppText variant="componentTitle">
                  Chuyến {directionLabel[item.direction].toLowerCase()} ngày{' '}
                  {formatCivilDate(item.serviceDate)}
                </AppText>
                <AppText tone="muted">
                  Giờ {time(item.plannedStartAt, zone)}
                </AppText>
                {item.plannedVehicleCode && (
                  <AppText tone="muted">Xe {item.plannedVehicleCode}</AppText>
                )}
                <AppText variant="label">{tripStatus[item.status]}</AppText>
              </Stack>
              <MaterialIcon
                name="chevron_right"
                color={theme.colors.textMuted}
                size={22}
              />
            </View>
          )}
        </Pressable>
      </Link>
    );
  }

  return (
    <View style={styles.flex}>
      <AppHeader
        title="Lịch sử chuyến"
        onBack={() =>
          router.canGoBack() ? router.back() : router.replace('/')
        }
      />
      <Screen
        edges={['left', 'right', 'bottom']}
        contentContainerStyle={styles.screen}
      >
        <FlatList
          data={results?.data ?? []}
          keyExtractor={(item) => item.id}
          renderItem={row}
          contentContainerStyle={{
            padding: theme.spacing.lg,
            paddingBottom: theme.spacing.xl,
          }}
          refreshControl={
            <RefreshControl
              refreshing={busy && !ready}
              onRefresh={() => void refresh()}
            />
          }
          ListHeaderComponent={
            <Stack gap="lg" style={{ paddingBottom: theme.spacing.md }}>
              {ready && students.length ? (
                <Stack gap="sm">
                  <AppText variant="label">Học sinh</AppText>
                  <Button
                    variant="secondary"
                    fullWidth
                    accessibilityLabel={'Học sinh: ' + title}
                    onPress={() => setPicker('student')}
                  >
                    {title}
                  </Button>
                  <Stack direction="row" gap="sm" style={styles.wrap}>
                    <Stack gap="xs" style={styles.date}>
                      <AppText variant="label">Từ ngày</AppText>
                      <Button
                        variant="secondary"
                        fullWidth
                        accessibilityLabel={
                          'Từ ngày: ' + textDate(filters.dateFrom, 'Chọn ngày')
                        }
                        onPress={() => setPicker('from')}
                      >
                        {textDate(filters.dateFrom, 'Chọn ngày')}
                      </Button>
                    </Stack>
                    <Stack gap="xs" style={styles.date}>
                      <AppText variant="label">Đến ngày</AppText>
                      <Button
                        variant="secondary"
                        fullWidth
                        accessibilityLabel={
                          'Đến ngày: ' + textDate(filters.dateTo, 'Chọn ngày')
                        }
                        disabled={!filters.dateFrom}
                        onPress={() => setPicker('to')}
                      >
                        {textDate(filters.dateTo, 'Chọn ngày')}
                      </Button>
                    </Stack>
                  </Stack>
                  <Button
                    variant="secondary"
                    fullWidth
                    accessibilityLabel="Chiều chuyến"
                    onPress={() => setPicker('direction')}
                  >
                    {filters.direction
                      ? directionLabel[filters.direction]
                      : 'Cả hai chiều'}
                  </Button>
                  {filters.dateFrom && filters.dateTo && !rangeValid && (
                    <AppText accessibilityRole="alert">
                      Khoảng ngày phải từ 1 đến 31 ngày.
                    </AppText>
                  )}
                  <Button
                    fullWidth
                    disabled={!selected || !rangeValid}
                    loading={busy && !results}
                    onPress={() => {
                      currentQuery.current = filters;
                      void load(filters);
                    }}
                  >
                    Tra cứu
                  </Button>
                </Stack>
              ) : ready ? (
                <AppText>
                  Bạn chưa có học sinh được cấp quyền xem lịch sử chuyến.
                </AppText>
              ) : (
                !error && (
                  <AppText accessibilityLiveRegion="polite">
                    Đang kiểm tra quyền xem…
                  </AppText>
                )
              )}
              {error && (
                <Alert
                  severity="warning"
                  title="Chưa tải được kết quả"
                  action={
                    <Button
                      variant="secondary"
                      size="compact"
                      onPress={() => void refresh()}
                    >
                      Tải lại
                    </Button>
                  }
                >
                  {error}
                </Alert>
              )}
              {results?.data.length === 0 ? (
                <AppText tone="muted" accessibilityLiveRegion="polite">
                  Không có chuyến phù hợp với bộ lọc.
                </AppText>
              ) : null}
              {results?.data.length ? (
                <AppText variant="sectionTitle" accessibilityRole="header">
                  Các chuyến tìm thấy
                </AppText>
              ) : null}
            </Stack>
          }
          ListFooterComponent={
            results?.metadata.nextPage && submitted ? (
              <Button
                style={{ marginTop: theme.spacing.md }}
                variant="secondary"
                loading={busy}
                onPress={() =>
                  void load(submitted, results.metadata.nextPage ?? 1)
                }
              >
                Xem thêm
              </Button>
            ) : null
          }
        />
      </Screen>
      {picker === 'student' && (
        <OptionSheet
          title="Chọn học sinh"
          options={students.map((student) => ({
            id: student.id,
            title: student.name,
            description: student.classLabel ?? undefined,
          }))}
          selectedId={filters.studentId}
          onClose={() => setPicker(undefined)}
          onSelect={(studentId) => {
            edit({ ...filters, studentId });
            setPicker(undefined);
          }}
        />
      )}
      {(picker === 'from' || picker === 'to') && (
        <SingleDateSheet
          title={picker === 'from' ? 'Chọn ngày bắt đầu' : 'Chọn ngày kết thúc'}
          value={picker === 'from' ? filters.dateFrom : filters.dateTo}
          onClose={() => setPicker(undefined)}
          onSelect={chooseDate}
        />
      )}
      {picker === 'direction' && (
        <OptionSheet
          title="Chiều chuyến"
          options={[
            { id: 'all', title: 'Cả hai chiều' },
            { id: 'PICKUP', title: 'Đón' },
            { id: 'DROPOFF', title: 'Trả' },
          ]}
          selectedId={filters.direction ?? 'all'}
          onClose={() => setPicker(undefined)}
          onSelect={(direction) => {
            edit({
              ...filters,
              direction:
                direction === 'PICKUP' || direction === 'DROPOFF'
                  ? direction
                  : undefined,
            });
            setPicker(undefined);
          }}
        />
      )}
    </View>
  );
}
const styles = StyleSheet.create({
  flex: { flex: 1 },
  screen: { flex: 1, padding: 0 },
  wrap: { flexWrap: 'wrap' },
  date: { flex: 1, minWidth: 125 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 14,
    paddingHorizontal: 4,
    minHeight: 48,
  },
});
