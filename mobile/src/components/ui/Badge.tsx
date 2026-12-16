import { Text, View, type TextStyle } from 'react-native';
import { useTheme } from '../../theme/useTheme.ts';
import { makeStyles } from '../../theme/makeStyles.ts';

type BadgeTone = 'accent' | 'success' | 'warning' | 'error' | 'neutral';

interface BadgeProps {
  tone?: BadgeTone;
  label: string;
}

export function Badge({ tone = 'neutral', label }: BadgeProps) {
  const t = useTheme();
  const styles = useStyles();
  // RN has no `/15` alpha utility, so semantic tones use solid backgrounds (flagged in plan).
  const backgroundColor =
    tone === 'accent'
      ? t.accent
      : tone === 'success'
        ? t.success
        : tone === 'warning'
          ? t.warning
          : tone === 'error'
            ? t.error
            : t.surfaceTertiary;
  return (
    <View style={[styles.badge, { backgroundColor }]}>
      <Text style={styles.label}>{label}</Text>
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  badge: {
    minWidth: 22,
    paddingHorizontal: t.spaceSm,
    paddingVertical: 2,
    borderRadius: t.radLg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: {
    color: t.textPrimary,
    fontSize: t.fontSizeXs,
    fontWeight: t.fontWeightSemibold as TextStyle['fontWeight'],
  },
}));
