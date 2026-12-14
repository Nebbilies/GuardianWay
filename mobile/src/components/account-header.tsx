import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useAuthStore } from '@/auth/auth-store';
import { AppHeader } from '@/components/app-header';
import { AppText } from '@/components/app-text';
import { Stack } from '@/components/stack';
import { Button, Card } from '@/components/ui';
import { colors, spacing, theme } from '@/constants/theme';

export function AccountHeader({
  title,
  testID,
}: {
  title: string;
  testID?: string;
}) {
  const name = useAuthStore((state) => state.user?.name) ?? '';
  const signOut = useAuthStore((state) => state.signOut);
  const [expanded, setExpanded] = useState(false);
  const [focused, setFocused] = useState(false);
  const words = name.trim().split(/\s+/).filter(Boolean);
  const first = Array.from(words[0] ?? '')[0] ?? '';
  const last =
    words.length > 1 ? (Array.from(words.at(-1) ?? '')[0] ?? '') : '';
  const initials = (first + last).toLocaleUpperCase('vi') || 'TK';

  useFocusEffect(useCallback(() => () => setExpanded(false), []));

  return (
    <>
      <AppHeader
        title={title}
        testID={testID}
        action={
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Tài khoản"
            aria-expanded={expanded}
            onPress={() => setExpanded((current) => !current)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            style={({ pressed }) => [
              styles.account,
              (pressed || expanded) && styles.selected,
              focused && styles.focused,
            ]}
          >
            <AppText
              variant="compact"
              accessible={false}
              aria-hidden
              allowFontScaling={false}
            >
              {initials}
            </AppText>
          </Pressable>
        }
      />
      {expanded ? (
        <SafeAreaView edges={['left', 'right']}>
          <View style={styles.inset}>
            <Card style={styles.panel}>
              <Stack gap="xs" style={styles.name}>
                <AppText variant="label" tone="muted">
                  Tài khoản
                </AppText>
                <AppText>{name}</AppText>
              </Stack>
              <Button
                variant="secondary"
                size="compact"
                onPress={() => void signOut()}
              >
                Đăng xuất
              </Button>
            </Card>
          </View>
        </SafeAreaView>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  account: {
    width: theme.compactControlHeight,
    height: theme.compactControlHeight,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: theme.compactControlHeight / 2,
  },
  selected: {
    backgroundColor: colors.surfaceSelected,
    borderColor: colors.accent,
  },
  focused: { borderColor: colors.focus },
  inset: {
    width: '100%',
    maxWidth: theme.maxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
  },
  panel: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
  },
  name: { flexGrow: 1, flexBasis: 110 },
});
