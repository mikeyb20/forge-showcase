import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { graphEntryLabel, type Graph3DEntry } from '@forge/sdk';
import { makeStyles } from '../../theme/makeStyles.ts';
import { useTheme } from '../../theme/useTheme.ts';

interface Graph3DEntriesProps {
  entries: readonly Graph3DEntry[];
  /** Per entry: why it isn't drawn, or null. */
  errors: readonly (string | null)[];
  colors: readonly string[];
  onChange: (index: number, patch: Partial<Graph3DEntry>) => void;
}

/** The 3D entries on the phone (E16): z = f(x, y), a dot to show or hide each, its error below. */
export function Graph3DEntries({ entries, errors, colors, onChange }: Graph3DEntriesProps) {
  const t = useTheme();
  const styles = useStyles();
  return (
    <>
      {entries.map((e, i) => (
        <View key={i} style={styles.entry}>
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: e.visible }}
            accessibilityLabel={`Show surface ${i + 1}`}
            onPress={() => onChange(i, { visible: !e.visible })}
            style={[styles.dot, { backgroundColor: e.visible ? colors[i] : 'transparent', borderColor: colors[i] }]}
          />
          <View style={styles.fields}>
            <View style={styles.row}>
              <Text style={styles.label}>{graphEntryLabel('3d', i)}</Text>
              <TextInput
                value={e.text}
                onChangeText={(v) => onChange(i, { text: v })}
                accessibilityLabel={graphEntryLabel('3d', i)}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder={i === 0 ? 'sin(x)*cos(y)' : ''}
                placeholderTextColor={t.textMuted}
                style={styles.input}
              />
            </View>
            {errors[i] && <Text style={styles.error}>{errors[i]}</Text>}
          </View>
        </View>
      ))}
    </>
  );
}

const useStyles = makeStyles((t) => ({
  entry: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dot: { width: 18, height: 18, borderRadius: 9, borderWidth: 2 },
  fields: { flex: 1, gap: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  label: { color: t.textSecondary, fontFamily: 'monospace', fontSize: t.fontSizeSm, minWidth: 48 },
  input: {
    flex: 1,
    backgroundColor: t.surfaceTertiary,
    color: t.textPrimary,
    fontFamily: 'monospace',
    fontSize: t.fontSizeSm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.borderDefault,
    borderRadius: t.radMd,
    paddingHorizontal: t.spaceSm,
    paddingVertical: 4,
  },
  error: { color: t.error, fontSize: t.fontSizeSm },
}));
