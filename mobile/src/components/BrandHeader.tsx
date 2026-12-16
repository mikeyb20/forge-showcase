import { Image, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BRAND } from '@forge/sdk';
import { useTheme } from '../theme/useTheme.ts';
import { useThemePreference } from '../theme/useThemePreference.ts';
import { hatFor } from '../brand/hat.ts';

/**
 * Top of the login and signup screens (AC-62): a 4 px accent line across the top and the
 * 72 pt hat mark, no name band and no brand words. The screens use SafeAreaView without the
 * top edge, so this pads for the status bar itself. Colours come from the theme.
 */
export function BrandHeader() {
  const insets = useSafeAreaInsets();
  const t = useTheme();
  const { mode } = useThemePreference();
  return (
    <View>
      <View style={[styles.rule, { backgroundColor: t.accent }]} />
      <View style={[styles.mark, { paddingTop: insets.top + 24 }]}>
        <Image
          source={hatFor(mode)}
          style={styles.hat}
          accessibilityRole="image"
          accessibilityLabel={BRAND.product}
          accessibilityIgnoresInvertColors
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  rule: { height: 4 },
  mark: { alignItems: 'center' },
  hat: { width: 72, height: 72 },
});
