import { StyleSheet, Text } from 'react-native';

import { colors } from '@/constants/theme';

// Material Symbols Rounded subset from Google Fonts. The license is next to the font.
export const materialIconFont = 'GuardianWayMaterialSymbols';

const glyphs = {
  check: '\ue5ca',
  chevron_left: '\ue5cb',
  chevron_right: '\ue5cc',
  close: '\ue5cd',
  directions_bus: '\ue530',
  location_on: '\ue0c8',
  login: '\uea77',
  logout: '\ue9ba',
  play_arrow: '\ue037',
  refresh: '\ue5d5',
  schedule: '\ue8b5',
  search: '\ue8b6',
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
