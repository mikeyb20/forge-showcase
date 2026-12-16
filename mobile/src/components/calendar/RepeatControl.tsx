import { Text, View, type TextStyle } from 'react-native';
import type { RRuleParts, Weekday } from '@forge/sdk';
import { Input } from '../ui/Input.tsx';
import { makeStyles } from '../../theme/makeStyles.ts';
import { Chip } from '../ui/Chip.tsx';
import { padForClip } from '../../state/textPad.ts';

interface RepeatControlProps {
  value: RRuleParts;
  onChange: (parts: RRuleParts) => void;
}

const FREQS: { value: RRuleParts['freq']; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'yearly', label: 'Yearly' },
];

const WEEKDAYS: { value: Weekday; label: string }[] = [
  { value: 'SU', label: 'S' },
  { value: 'MO', label: 'M' },
  { value: 'TU', label: 'T' },
  { value: 'WE', label: 'W' },
  { value: 'TH', label: 'T' },
  { value: 'FR', label: 'F' },
  { value: 'SA', label: 'S' },
];

const ENDS: { value: RRuleParts['ends']; label: string }[] = [
  { value: 'never', label: 'Never' },
  { value: 'count', label: 'After' },
  { value: 'until', label: 'On date' },
];

// Controlled RN UI over RRuleParts — parity with the web RepeatPicker. No RRULE string handling
// here; buildRRule/parseRRuleParts live in the SDK and run at save/load.
export function RepeatControl({ value, onChange }: RepeatControlProps) {
  const styles = useStyles();
  const patch = (p: Partial<RRuleParts>) => onChange({ ...value, ...p });

  const toggleDay = (day: Weekday) => {
    const has = value.byDay.includes(day);
    patch({ byDay: has ? value.byDay.filter((d) => d !== day) : [...value.byDay, day] });
  };

  return (
    <View style={styles.section}>
      <Text style={styles.label}>Repeat</Text>
      <View style={styles.row}>
        {FREQS.map((f) => (
          <Chip
            key={f.value}
            label={f.label}
            active={value.freq === f.value}
            onPress={() => patch({ freq: f.value })}
          />
        ))}
      </View>

      {value.freq !== 'none' && (
        <>
          <View style={styles.intervalRow}>
            <Text style={styles.inline}>{padForClip('Every')}</Text>
            <View style={styles.intervalInput}>
              <Input
                value={String(value.interval)}
                onChangeText={(v) => patch({ interval: Math.max(1, parseInt(v, 10) || 1) })}
              />
            </View>
          </View>

          {value.freq === 'weekly' && (
            <View style={styles.row}>
              {WEEKDAYS.map((d, i) => (
                <Chip
                  key={`${d.value}-${i}`}
                  label={d.label}
                  active={value.byDay.includes(d.value)}
                  onPress={() => toggleDay(d.value)}
                />
              ))}
            </View>
          )}

          <Text style={styles.label}>Ends</Text>
          <View style={styles.row}>
            {ENDS.map((e) => (
              <Chip
                key={e.value}
                label={e.label}
                active={value.ends === e.value}
                onPress={() => patch({ ends: e.value })}
              />
            ))}
          </View>
          {value.ends === 'count' && (
            <View style={styles.intervalRow}>
              <View style={styles.intervalInput}>
                <Input
                  value={String(value.count ?? 1)}
                  onChangeText={(v) => patch({ count: Math.max(1, parseInt(v, 10) || 1) })}
                />
              </View>
              <Text style={styles.inline}>occurrences</Text>
            </View>
          )}
          {value.ends === 'until' && (
            <Input
              label="Until (YYYY-MM-DD)"
              value={value.until ?? ''}
              onChangeText={(v) => patch({ until: v || null })}
              placeholder="2026-12-31"
            />
          )}
        </>
      )}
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
  intervalRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  intervalInput: { width: 80 },
  inline: { color: t.textSecondary, fontSize: t.fontSizeSm },
}));
