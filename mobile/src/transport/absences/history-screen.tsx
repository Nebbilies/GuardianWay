import { Link, router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { AppHeader } from '@/components/app-header';
import { AppText } from '@/components/app-text';
import { Screen } from '@/components/screen';
import { Stack } from '@/components/stack';
import { Alert, Button, Card } from '@/components/ui';
import { colors } from '@/constants/theme';
import { absenceErrorMessage } from './api';
import { absenceApi } from './client';
import type { AbsenceHistoryRow, AbsencePage } from './contracts';
import { AbsenceOutcome } from './outcome';

export function AbsenceHistoryScreen() {
  const [history, setHistory] = useState<AbsencePage | null>(null);
  const [busy, setBusy] = useState(true);
  const [failure, setFailure] = useState<{
    page: number;
    message: string;
  } | null>(null);
  const pending = useRef<AbortController | null>(null);

  const load = useCallback(async (page = 1) => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    if (page === 1) setHistory(null);
    setBusy(true);
    setFailure(null);
    try {
      const result = await absenceApi.list(page, controller.signal);
      if (controller.signal.aborted) return;
      setHistory((previous) => {
        const data = new Map<string, AbsenceHistoryRow>();
        if (page > 1)
          for (const row of previous?.data ?? []) data.set(row.id, row);
        for (const row of result.data) data.set(row.id, row);
        return { data: [...data.values()], nextPage: result.nextPage };
      });
    } catch (error) {
      if (!controller.signal.aborted)
        setFailure({ page, message: absenceErrorMessage(error) });
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
      return () => pending.current?.abort();
    }, [load]),
  );

  return (
    <View style={styles.page}>
      <AppHeader
        title="Báo nghỉ xe"
        onBack={() =>
          router.canGoBack() ? router.back() : router.replace('/')
        }
      />
      <Screen scroll edges={['left', 'right', 'bottom']}>
        <Stack gap="xl">
          <Link href="/absences/new" asChild>
            <Button fullWidth>Tạo báo nghỉ</Button>
          </Link>
          <Stack gap="md">
            <Stack
              direction="row"
              align="center"
              justify="space-between"
              gap="sm"
              style={styles.heading}
            >
              <AppText
                variant="sectionTitle"
                accessibilityRole="header"
                style={styles.title}
              >
                Lịch sử báo nghỉ
              </AppText>
              {history && !failure && (
                <Button
                  variant="secondary"
                  size="compact"
                  onPress={() => void load()}
                  disabled={busy}
                >
                  Tải lại
                </Button>
              )}
            </Stack>
            {busy && !history && (
              <ActivityIndicator
                accessibilityLabel="Đang tải lịch sử báo nghỉ"
                color={colors.primary}
              />
            )}
            {failure && (
              <Alert
                severity="warning"
                title="Chưa tải được lịch sử"
                action={
                  <Button
                    variant="secondary"
                    size="compact"
                    onPress={() => void load(failure.page)}
                  >
                    Thử tải lại
                  </Button>
                }
              >
                {failure.message}
              </Alert>
            )}
            {history?.data.length === 0 && (
              <AppText tone="muted">Bạn chưa gửi báo nghỉ nào.</AppText>
            )}
            {history?.data.map((row) => (
              <Card key={row.id}>
                <AbsenceOutcome
                  result={row}
                  detail={row}
                  studentName={row.studentName}
                />
              </Card>
            ))}
            {!failure && history?.nextPage != null && (
              <Button
                variant="secondary"
                onPress={() => void load(history.nextPage!)}
                loading={busy}
              >
                Xem thêm
              </Button>
            )}
          </Stack>
        </Stack>
      </Screen>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  heading: { flexWrap: 'wrap' },
  title: { flexShrink: 1 },
});
