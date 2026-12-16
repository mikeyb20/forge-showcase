import { Pressable, Text, type TextStyle } from 'react-native';
import { useTheme } from '../../theme/useTheme.ts';
import { makeStyles } from '../../theme/makeStyles.ts';

/** A selectable pill (repeat options, note kind and project pickers). */
export function Chip({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  const t = useTheme();
  const styles = useStyles();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      style={[styles.chip, { backgroundColor: active ? t.accent : t.surfaceTertiary }]}
    >
      <Text style={[styles.chipLabel, { color: active ? t.onAccent : t.textSecondary }]}>{label}</Text>
    </Pressable>
  );
}

const useStyles = makeStyles((t) => ({
  chip: { paddingHorizontal: t.spaceMd, paddingVertical: t.spaceSm, borderRadius: 16 },
  chipLabel: { fontSize: t.fontSizeSm, fontWeight: t.fontWeightMedium as TextStyle['fontWeight'] },
}));
