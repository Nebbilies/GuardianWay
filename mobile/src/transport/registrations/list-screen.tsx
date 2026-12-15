import {
  Link,
  router,
  useFocusEffect,
  useLocalSearchParams,
} from 'expo-router';
import { memo, useCallback, useState, useSyncExternalStore } from 'react';
import {
  FlatList,
  Pressable,
  StyleSheet,
  type ListRenderItemInfo,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { AppText } from '@/components/app-text';
import { Stack } from '@/components/stack';
import { Alert, Button, Card, EmptyState } from '@/components/ui';
import { MaterialIcon } from '@/components/ui/material-icon';
import { colors, spacing } from '@/constants/theme';

import type { Registration } from './contracts';
import { useRegistrationSession } from './registration-provider';
import {
  RegistrationLoadState,
  RegistrationPage,
  RegistrationStatus,
  registrationStatuses,
  summarizeRegistration,
} from './registration-ui';
import type { RegistrationSession } from './session';

export function RegistrationListScreen() {
  const state = useRegistrationSession();
  const session = state?.ready;
  return session ? (
    <RegistrationPage
      title="Đăng ký xe"
      schoolName={session.schoolName}
      tabbed
      renderList={(contentStyle) => (
        <RegistrationList session={session} contentStyle={contentStyle} />
      )}
    />
  ) : (
    <RegistrationPage title="Đăng ký xe" tabbed>
      <RegistrationLoadState error={state?.error} onRetry={state?.retry} />
    </RegistrationPage>
  );
}

function RegistrationList({
  session,
  contentStyle,
}: {
  session: RegistrationSession;
  contentStyle: StyleProp<ViewStyle>;
}) {
  const { registrations, refreshing, error } = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot,
  );
  useFocusEffect(
    useCallback(() => {
      void session.refresh();
    }, [session]),
  );
  const { submitted } = useLocalSearchParams<{ submitted?: string }>();
  const justSubmitted =
    typeof submitted === 'string' && session.find(submitted);

  return (
    <FlatList
      data={registrations}
      keyExtractor={registrationKey}
      renderItem={renderRegistration}
      contentContainerStyle={[contentStyle, styles.list]}
      keyboardShouldPersistTaps="handled"
      ListHeaderComponent={
        <Stack gap="md">
          {justSubmitted ? (
            <Alert severity="success" title="Đã gửi đăng ký">
              Bạn có thể theo dõi kết quả trong danh sách.
            </Alert>
          ) : null}
          {error ? (
            <Alert severity="danger" title="Chưa cập nhật được đăng ký">
              {error}
            </Alert>
          ) : null}
          <Stack direction="row" wrap gap="sm" align="center">
            <Button
              disabled={!session.students.length || !!error}
              onPress={() => router.push('/registrations/new')}
            >
              Tạo đăng ký
            </Button>
            <Button
              variant="secondary"
              loading={refreshing}
              onPress={() => void session.refresh()}
            >
              Tải lại
            </Button>
          </Stack>
          {registrations.length ? (
            <AppText variant="sectionTitle" accessibilityRole="header">
              Yêu cầu đã gửi
            </AppText>
          ) : null}
        </Stack>
      }
      ListEmptyComponent={
        <EmptyState
          title="Chưa có đăng ký"
          description="Đơn đã gửi sẽ xuất hiện ở đây để bạn theo dõi trạng thái."
        />
      }
    />
  );
}

function registrationKey(row: Registration) {
  return row.id;
}

function renderRegistration({ item }: ListRenderItemInfo<Registration>) {
  return <RegistrationRow row={item} />;
}

const RegistrationRow = memo(function RegistrationRow({
  row,
}: {
  row: Registration;
}) {
  const { period, direction } = summarizeRegistration(row);
  const [focused, setFocused] = useState(false);
  return (
    <Link
      href={{ pathname: '/registrations/detail', params: { id: row.id } }}
      asChild
    >
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={[
          'Chi tiết đăng ký của ' + row.student.name,
          registrationStatuses[row.status].label,
          period,
          direction,
        ]
          .filter(Boolean)
          .join(', ')}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      >
        {({ pressed }) => (
          <Card
            style={[
              styles.row,
              pressed && styles.pressed,
              focused && styles.focused,
            ]}
          >
            <Stack gap="xs" style={styles.description}>
              <Stack
                direction="row"
                wrap
                gap="sm"
                align="center"
                justify="space-between"
              >
                <AppText variant="componentTitle">{row.student.name}</AppText>
                <RegistrationStatus status={row.status} />
              </Stack>
              {period ? (
                <AppText variant="compact" tone="muted">
                  {period}
                </AppText>
              ) : null}
              {direction ? (
                <AppText variant="compact" tone="muted">
                  {direction}
                </AppText>
              ) : null}
            </Stack>
            <MaterialIcon name="chevron_right" />
          </Card>
        )}
      </Pressable>
    </Link>
  );
});

const styles = StyleSheet.create({
  list: { gap: spacing.md },
  description: { flex: 1, minWidth: 0 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: spacing.md,
    gap: spacing.md,
  },
  pressed: { backgroundColor: colors.surfaceSelected },
  focused: { borderColor: colors.focus },
});
