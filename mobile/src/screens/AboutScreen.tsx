import { Image, ScrollView, Text, View } from 'react-native';
import { BRAND, BRAND_ABOUT_POINTS } from '@forge/sdk';
import { hatFor } from '../brand/hat.ts';
import { APP_VERSION } from '../version.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useThemePreference } from '../theme/useThemePreference.ts';

/**
 * More > About (AC-67): the hat mark, "Forge", the version and what the demo shows. No name,
 * byline or tagline. Mirrors the web Settings > About tab.
 */
export function AboutScreen() {
  const styles = useStyles();
  const { mode } = useThemePreference();
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Image
        source={hatFor(mode)}
        style={styles.hat}
        accessibilityRole="image"
        accessibilityLabel={BRAND.product}
        accessibilityIgnoresInvertColors
      />
      <Text style={styles.product}>{BRAND.product}</Text>
      <Text style={styles.version}>Version {APP_VERSION}</Text>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>What this demo shows</Text>
        {BRAND_ABOUT_POINTS.map((point) => (
          <Text key={point} style={styles.point}>
            {'• '}
            {point}
          </Text>
        ))}
      </View>
    </ScrollView>
  );
}

const useStyles = makeStyles((t) => ({
  content: { padding: t.spaceXl, alignItems: 'center', gap: t.spaceSm },
  hat: { width: 96, height: 96, marginBottom: t.spaceMd },
  product: { color: t.textPrimary, fontSize: 28, fontWeight: '700' },
  version: { color: t.textSecondary, fontSize: 13 },
  card: {
    alignSelf: 'stretch',
    marginTop: t.spaceLg,
    padding: t.spaceLg,
    gap: t.spaceSm,
    borderRadius: t.radLg,
    backgroundColor: t.surfaceSecondary,
    borderWidth: 1,
    borderColor: t.borderDefault,
  },
  cardTitle: { color: t.textPrimary, fontSize: 15, fontWeight: '600' },
  point: { color: t.textSecondary, fontSize: 14, lineHeight: 20 },
}));
