import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { colors, spacing, theme } from '@/constants/theme';

export function BottomActionBar({
  children,
  testID,
}: {
  children: ReactNode;
  testID?: string;
}) {
  return (
    <SafeAreaView
      edges={['bottom', 'left', 'right']}
      style={styles.surface}
      testID={testID}
    >
      <View style={styles.content}>{children}</View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  surface: {
    backgroundColor: colors.surface,
    borderTopColor: colors.border,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  content: {
    width: '100%',
    maxWidth: theme.maxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
});
