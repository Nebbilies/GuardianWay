import { Link, router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { FlatList, Pressable, View } from 'react-native';

import { AppText } from '@/components/app-text';
import { Stack } from '@/components/stack';
import { Button } from '@/components/ui';
import { MaterialIcon } from '@/components/ui/material-icon';
import { useTheme } from '@/hooks/use-theme';
import { RegistrationPage } from '../registrations/registration-ui';
import { stopChangeErrorMessage, type StopChange } from './api';
import { stopChangeApi } from './client';
import { backToRequests, LoadState, RequestSummary } from './presentation';

export function StopChangeHistory() {
  const { colors, spacing } = useTheme();
  const [history, setHistory] =
    useState<Awaited<ReturnType<typeof stopChangeApi.list>>>();
  const [busy, setBusy] = useState(true);
  const [failure, setFailure] = useState<{ page: number; message: string }>();
  const pending = useRef<AbortController | null>(null);

  const load = useCallback(async (page = 1) => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setFailure(undefined);
    try {
      const result = await stopChangeApi.list(page, controller.signal);
      if (!controller.signal.aborted)
        setHistory((previous) => {
          const existing = page === 1 ? [] : (previous?.data ?? []);
          const data = [
            ...new Map(
              [...existing, ...result.data].map((item) => [item.id, item]),
            ).values(),
          ];
          return { ...result, data };
        });
    } catch (cause) {
      if (!controller.signal.aborted)
        setFailure({ page, message: stopChangeErrorMessage(cause) });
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
    <RegistrationPage
      title="Đổi điểm đón/trả"
      onBack={() => (router.canGoBack() ? router.back() : router.replace('/'))}
      renderList={(contentContainerStyle) => (
        <FlatList
          data={history?.data ?? []}
          keyExtractor={(row) => row.id}
          onRefresh={() => void load()}
          refreshing={busy && !!history}
          contentContainerStyle={contentContainerStyle}
          ListHeaderComponent={
            <Stack gap="lg">
              <Link href="/stop-changes/new" asChild>
                <Button fullWidth>Tạo yêu cầu đổi điểm</Button>
              </Link>
              <Stack
                direction="row"
                align="center"
                justify="space-between"
                gap="sm"
                style={{ flexWrap: 'wrap' }}
              >
                <AppText variant="componentTitle" accessibilityRole="header">
                  Lịch sử đổi điểm
                </AppText>
                {history && (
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
              {!history && busy && <LoadState onRetry={() => void load()} />}
              {failure && (
                <LoadState
                  error={failure.message}
                  onRetry={() => void load(failure.page)}
                />
              )}
            </Stack>
          }
          ListEmptyComponent={
            history && !busy && !failure ? (
              <AppText style={{ marginTop: spacing.lg }} tone="muted">
                Bạn chưa có yêu cầu đổi điểm.
              </AppText>
            ) : null
          }
          ItemSeparatorComponent={() => (
            <View style={{ height: 1, backgroundColor: colors.border }} />
          )}
          renderItem={({ item }) => (
            <Link
              href={{ pathname: '/stop-changes/[id]', params: { id: item.id } }}
              asChild
            >
              <Pressable
                accessibilityRole="link"
                style={({ pressed }) => ({
                  backgroundColor: pressed
                    ? colors.surfaceSelected
                    : 'transparent',
                })}
              >
                <Stack
                  direction="row"
                  align="center"
                  justify="space-between"
                  gap="md"
                  style={{
                    paddingVertical: spacing.md,
                    paddingHorizontal: spacing.xs,
                  }}
                >
                  <Stack style={{ flex: 1 }}>
                    <RequestSummary request={item} />
                  </Stack>
                  <MaterialIcon name="chevron_right" />
                </Stack>
              </Pressable>
            </Link>
          )}
          ListFooterComponent={
            history?.nextPage && !failure ? (
              <Button
                variant="secondary"
                style={{ marginTop: spacing.lg }}
                loading={busy}
                onPress={() => void load(history.nextPage!)}
              >
                Xem thêm
              </Button>
            ) : null
          }
        />
      )}
    />
  );
}

export function StopChangeResult({ id }: { id: string }) {
  const [result, setResult] = useState<StopChange>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setError('');
    setAttempt((value) => value + 1);
  }, []);
  useFocusEffect(
    useCallback(() => {
      const controller = new AbortController();
      if (attempt > 0) setError('');
      void stopChangeApi
        .get(id, controller.signal)
        .then((request) => {
          if (!controller.signal.aborted) setResult(request);
        })
        .catch((cause) => {
          if (!controller.signal.aborted) {
            setResult(undefined);
            setError(stopChangeErrorMessage(cause));
          }
        });
      return () => controller.abort();
    }, [id, attempt]),
  );
  return (
    <RegistrationPage title="Chi tiết đổi điểm" onBack={backToRequests}>
      {result ? (
        <RequestSummary request={result} full />
      ) : (
        <LoadState error={error} onRetry={retry} />
      )}
    </RegistrationPage>
  );
}
