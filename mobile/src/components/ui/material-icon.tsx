import { StyleSheet, Text } from 'react-native';

import { colors } from '@/constants/theme';

// Material Symbols Rounded subset from Google Fonts. The license is next to the font.
export const materialIconFont = 'GuardianWayMaterialSymbols';

const glyphs = {
  chevron_left: '\ue5cb',
  chevron_right: '\ue5cc',
  directions_bus: '\ue530',
  location_on: '\ue0c8',
  play_arrow: '\ue037',
  schedule: '\ue8b5',
  smartphone: '\ue32c',
} as const;

type MaterialIconName = keyof typeof glyphs;

export function MaterialIcon({
  name,
  color = colors.textMuted,
  size = 20,
}: {
  name: MaterialIconName;
  color?: string;
  size?: number;
}) {
  return (
    <Text
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no"
      aria-hidden
      allowFontScaling={false}
      style={[
        styles.icon,
        { color, fontSize: size, lineHeight: size, width: size, height: size },
      ]}
    >
      {glyphs[name]}
    </Text>
  );
}

const styles = StyleSheet.create({
  icon: {
    fontFamily: materialIconFont,
    includeFontPadding: false,
    flexShrink: 0,
    textAlign: 'center',
  },
});
