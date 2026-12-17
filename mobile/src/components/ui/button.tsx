import { useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { AppText } from '@/components/app-text';
import { Stack } from '@/components/stack';
import { useTheme } from '@/hooks/use-theme';

type ButtonVariant = 'primary' | 'secondary' | 'destructive';
type ButtonSize = 'default' | 'compact';
type ButtonTone = 'info' | 'success' | 'warning';

export type ButtonProps = Omit<PressableProps, 'children' | 'style'> & {
  children: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  tone?: ButtonTone;
  loading?: boolean;
  leftIcon?: ReactNode;
  fullWidth?: boolean;
  style?: StyleProp<ViewStyle>;
};

export function Button({
  children,
  variant = 'primary',
  size = 'default',
  tone,
  loading = false,
  leftIcon,
  fullWidth = false,
  disabled = false,
  style,
  onFocus,
  onBlur,
  ...props
}: ButtonProps) {
  const { colors, compactControlHeight, controlHeight, radius, spacing } =
    useTheme();
  const [focused, setFocused] = useState(false);
  const inactive = disabled || loading;
  const accent = variant === 'secondary' ? tone : undefined;
  const palette = {
    primary: {
      background: colors.primary,
      pressed: colors.primaryPressed,
      border: colors.primary,
      text: colors.onPrimary,
    },
    secondary: {
      background: accent ? colors[`${accent}Surface`] : colors.surface,
      pressed: colors.surfaceMuted,
      border: colors[accent ?? 'primary'],
      text: colors[accent ?? 'primary'],
    },
    destructive: {
      background: colors.danger,
      pressed: colors.dangerPressed,
      border: colors.danger,
      text: colors.onPrimary,
    },
  }[variant];
  const foreground = inactive ? colors.textDisabled : palette.text;
  const mutedBorder =
    inactive && (variant !== 'secondary' || accent !== undefined);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ busy: loading, disabled: inactive }}
      disabled={inactive}
      onBlur={(event) => {
        setFocused(false);
        onBlur?.(event);
      }}
      onFocus={(event) => {
        setFocused(true);
        onFocus?.(event);
      }}
      style={({ pressed }) => [
        styles.base,
        {
          minHeight: size === 'compact' ? compactControlHeight : controlHeight,
          borderRadius: radius.sm,
          paddingHorizontal: size === 'compact' ? spacing.md : spacing.lg,
          backgroundColor: inactive
            ? colors.disabled
            : pressed
              ? palette.pressed
              : palette.background,
          borderColor: focused
            ? colors.focus
            : mutedBorder
              ? colors.disabled
              : palette.border,
          alignSelf: fullWidth ? 'stretch' : 'flex-start',
        },
        style,
      ]}
      {...props}
    >
      <Stack direction="row" gap="sm" align="center" justify="center">
        {loading ? (
          <ActivityIndicator color={foreground} size="small" />
        ) : (
          leftIcon
        )}
        <AppText variant="compact" style={{ color: foreground }}>
          {children}
        </AppText>
      </Stack>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    borderWidth: 2,
    justifyContent: 'center',
  },
});
