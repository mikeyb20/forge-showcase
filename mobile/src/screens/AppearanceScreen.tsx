import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { FONT_NAMES, FONTS, THEME_NAMES, THEMES, nativeFontFamily, type FontName, type ThemeName } from '@forge/sdk';
import { useTheme } from '../theme/useTheme.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useThemePreference } from '../theme/useThemePreference.ts';
import type { ThemePreference } from '../state/themeMode.ts';
import { paletteSwatches } from '../state/themePalette.ts';
import { Card } from '../components/ui/Card.tsx';
import { ListRow } from '../components/ui/ListRow.tsx';
import { Ionicons } from '@expo/vector-icons';

const OPTIONS: { key: ThemePreference; label: string; subtitle: string }[] = [
  { key: 'system', label: 'System', subtitle: 'Match your device setting' },
  { key: 'light', label: 'Light', subtitle: 'Always use the light theme' },
  { key: 'dark', label: 'Dark', subtitle: 'Always use the dark theme' },
];

interface PaletteCardProps {
  name: ThemeName;
  selected: boolean;
  onPress: () => void;
}

function PaletteCard({ name, selected, onPress }: PaletteCardProps) {
  const t = useTheme();
  const styles = useStyles();
  const { mode } = useThemePreference();
  const def = THEMES[name];
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ selected, checked: selected }}
      accessibilityLabel={`${def.label}. ${def.description}`}
      style={({ pressed }) => [
        styles.palette,
        selected && styles.paletteSelected,
        pressed && styles.palettePressed,
      ]}
    >
      <View style={styles.swatches}>
        {paletteSwatches(name, mode).map((s) => (
          <View key={s.key} style={[styles.swatch, { backgroundColor: s.color }]} />
        ))}
      </View>
      <View style={styles.paletteText}>
        <Text style={styles.paletteLabel}>{def.label}</Text>
        <Text style={styles.paletteDesc}>{def.description}</Text>
      </View>
      <Ionicons
        name={selected ? 'checkmark-circle' : 'ellipse-outline'}
        size={24}
        color={selected ? t.accent : t.textMuted}
      />
    </Pressable>
  );
}

interface FontCardProps {
  name: FontName;
  selected: boolean;
  onPress: () => void;
}

/** One font option, drawn in its own font (AC-142). */
function FontCard({ name, selected, onPress }: FontCardProps) {
  const t = useTheme();
  const styles = useStyles();
  const def = FONTS[name];
  // Inline families win over the picked font that makeStyles adds; undefined = device font.
  const label = { fontFamily: nativeFontFamily(name, '600') };
  const sample = { fontFamily: nativeFontFamily(name) };
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ selected, checked: selected }}
      accessibilityLabel={def.label}
      style={({ pressed }) => [styles.font, selected && styles.paletteSelected, pressed && styles.palettePressed]}
    >
      <View style={styles.paletteText}>
        <Text style={[styles.paletteLabel, label]}>{def.label}</Text>
        <Text style={[styles.paletteDesc, sample]} numberOfLines={1}>
          The quick brown fox, 0123456789
        </Text>
      </View>
      <Ionicons
        name={selected ? 'checkmark-circle' : 'ellipse-outline'}
        size={24}
        color={selected ? t.accent : t.textMuted}
      />
    </Pressable>
  );
}

export function AppearanceScreen() {
  const t = useTheme();
  const styles = useStyles();
  const { preference, setPreference, themeName, setThemeName, fontName, setFontName } =
    useThemePreference();
  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Text style={styles.sectionTitle}>Mode</Text>
      <Card style={styles.card}>
        {OPTIONS.map((opt) => (
          <ListRow
            key={opt.key}
            title={opt.label}
            subtitle={opt.subtitle}
            trailing={
              preference === opt.key ? (
                <Ionicons name="checkmark" size={20} color={t.accent} />
              ) : null
            }
            onPress={() => setPreference(opt.key)}
          />
        ))}
      </Card>
      <Text style={styles.hint}>Your choice syncs to your account when you're signed in.</Text>

      <Text style={[styles.sectionTitle, styles.sectionGap]}>Colour theme</Text>
      <View accessibilityRole="radiogroup" style={styles.paletteList}>
        {THEME_NAMES.map((name) => (
          <PaletteCard
            key={name}
            name={name}
            selected={themeName === name}
            onPress={() => setThemeName(name)}
          />
        ))}
      </View>
      <Text style={styles.hint}>Saved on this device only.</Text>

      <Text style={[styles.sectionTitle, styles.sectionGap]}>Font</Text>
      <View accessibilityRole="radiogroup" style={styles.paletteList}>
        {FONT_NAMES.map((name) => (
          <FontCard
            key={name}
            name={name}
            selected={fontName === name}
            onPress={() => setFontName(name)}
          />
        ))}
      </View>
      <Text style={styles.hint}>It applies on this device only.</Text>
    </ScrollView>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  content: { padding: 16 },
  card: { padding: 0, overflow: 'hidden' },
  sectionTitle: {
    color: t.textSecondary,
    fontSize: t.fontSizeSm,
    fontWeight: '600',
    marginBottom: t.spaceSm,
    paddingHorizontal: t.spaceXs,
  },
  sectionGap: { marginTop: t.spaceXl },
  hint: {
    color: t.textMuted,
    fontSize: t.fontSizeSm,
    marginTop: t.spaceLg,
    paddingHorizontal: t.spaceXs,
  },
  paletteList: { gap: t.spaceMd },
  palette: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 64,
    padding: t.spaceLg,
    gap: t.spaceMd,
    backgroundColor: t.surfaceSecondary,
    borderRadius: t.radLg,
    borderWidth: 2,
    borderColor: t.borderSubtle,
  },
  font: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 56,
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceMd,
    gap: t.spaceMd,
    backgroundColor: t.surfaceSecondary,
    borderRadius: t.radLg,
    borderWidth: 2,
    borderColor: t.borderSubtle,
  },
  paletteSelected: { borderColor: t.accent, backgroundColor: t.accentMuted },
  palettePressed: { opacity: 0.8 },
  swatches: { flexDirection: 'row' },
  swatch: {
    width: 20,
    height: 36,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.borderDefault,
  },
  paletteText: { flex: 1 },
  paletteLabel: { color: t.textPrimary, fontSize: t.fontSizeMd, fontWeight: '600' },
  paletteDesc: { color: t.textMuted, fontSize: t.fontSizeSm, marginTop: 2 },
}));
