import { Pressable, Text, View, type TextStyle } from 'react-native';
import { makeStyles } from '../../theme/makeStyles.ts';
import { useTheme } from '../../theme/useTheme.ts';

interface ReminderControlProps {
  offsets: number[]; // minutes-before the occurrence start
  onChange: (offsets: number[]) => void;
}

const PRESETS: { minutes: number; label: string }[] = [
  { minutes: 0, label: 'At time' },
  { minutes: 10, label: '10 min' },
  { minutes: 30, label: '30 min' },
  { minutes: 60, label: '1 hour' },
  { minutes: 1440, label: '1 day' },
  { minutes: 10080, label: '1 week' },
];

// Server caps reminders at 5 (ReminderService::MAX_REMINDERS).
const MAX_REMINDERS = 5;

// Toggle preset chips; emits a sorted, deduped offsets array (minutes-before).
export function ReminderControl({ offsets, onChange }: ReminderControlProps) {
  const styles = useStyles();
  const t = useTheme();
  const set = new Set(offsets);
  const atCap = set.size >= MAX_REMINDERS;

  const toggle = (minutes: number) => {
    const next = new Set(set);
    if (next.has(minutes)) next.delete(minutes);
    else {
      if (next.size >= MAX_REMINDERS) return;
      next.add(minutes);
    }
    onChange([...next].sort((a, b) => a - b));
  };

  return (
    <View style={styles.section}>
      <Text style={styles.label}>Reminders</Text>
      <View style={styles.row}>
        {PRESETS.map((p) => {
          const active = set.has(p.minutes);
          const disabled = !active && atCap;
          return (
            <Pressable
              key={p.minutes}
              onPress={() => toggle(p.minutes)}
              disabled={disabled}
              style={[
                styles.chip,
                { backgroundColor: active ? t.accent : t.surfaceTertiary },
                disabled && styles.disabled,
              ]}
            >
              <Text
                style={[styles.chipLabel, { color: active ? t.textPrimary : t.textSecondary }]}
              >
                {p.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {atCap && <Text style={styles.note}>Maximum of {MAX_REMINDERS} reminders.</Text>}
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  section: { gap: 8 },
  label: {
    color: t.textSecondary,
    fontSize: t.fontSizeSm,
    fontWeight: t.fontWeightMedium as TextStyle['fontWeight'],
  },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingHorizontal: t.spaceMd, paddingVertical: t.spaceSm, borderRadius: 16 },
  chipLabel: { fontSize: t.fontSizeSm, fontWeight: t.fontWeightMedium as TextStyle['fontWeight'] },
  disabled: { opacity: 0.4 },
  note: { color: t.textMuted, fontSize: t.fontSizeXs },
}));
