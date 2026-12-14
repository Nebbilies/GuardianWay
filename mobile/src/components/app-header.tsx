import { useIsFocused } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '@/components/app-text';
import { Stack } from '@/components/stack';
import { MaterialIcon } from '@/components/ui/material-icon';
import { colors, radius, spacing, theme } from '@/constants/theme';

type AppHeaderProps = {
  title: string;
  subtitle?: string | null;
  onBack?: () => void;
  backLabel?: string;
  action?: ReactNode;
  testID?: string;
};

export function AppHeader({
  title,
  subtitle,
  onBack,
  backLabel = 'Quay lại',
  action,
  testID,
}: AppHeaderProps) {
  const { width } = useWindowDimensions();
  const isFocused = useIsFocused();
  const [backFocused, setBackFocused] = useState(false);

  return (
    <SafeAreaView
      edges={['top', 'left', 'right']}
      style={styles.surface}
      testID={testID}
    >
      {isFocused ? <StatusBar style="light" /> : null}
      <View style={styles.content}>
        {onBack ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={backLabel}
            onPress={onBack}
            onFocus={() => setBackFocused(true)}
            onBlur={() => setBackFocused(false)}
            style={({ pressed }) => [
              styles.back,
              pressed && styles.pressed,
              backFocused && styles.focused,
            ]}
          >
            <MaterialIcon
              name="chevron_left"
              color={colors.onPrimary}
              size={24}
            />
          </Pressable>
        ) : null}
        <Stack gap="xs" style={styles.heading}>
          {subtitle ? (
            <AppText variant="label" tone="inverse">
              {subtitle}
            </AppText>
          ) : null}
          <AppText
            accessibilityRole="header"
            tone="inverse"
            variant={onBack ? 'componentTitle' : 'pageTitle'}
            style={!onBack && width < 360 ? styles.compactTitle : undefined}
          >
            {title}
          </AppText>
        </Stack>
        {action}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  surface: {
    backgroundColor: colors.brandBanner,
    borderBottomColor: colors.border,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  content: {
    width: '100%',
    maxWidth: theme.maxContentWidth,
    alignSelf: 'center',
    minHeight: theme.compactControlHeight + spacing.sm * 2,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  heading: { flex: 1, minWidth: 0 },
  compactTitle: { fontSize: 27, lineHeight: 34 },
  back: {
    width: theme.compactControlHeight,
    height: theme.compactControlHeight,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'transparent',
    borderRadius: radius.md,
    borderCurve: 'continuous',
  },
  pressed: { backgroundColor: colors.accent },
  focused: { borderColor: colors.onPrimary, outlineColor: colors.onPrimary },
});
