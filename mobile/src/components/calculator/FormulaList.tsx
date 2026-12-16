import { ScrollView, Pressable, Text, View } from 'react-native';
import { makeStyles } from '../../theme/makeStyles.ts';
import { Button } from '../ui/Button.tsx';
import type { FormulaRow } from '../../state/graphLandscape.ts';

interface FormulaListProps {
  rows: FormulaRow[];
  colors: string[];
  width: number;
  onToggle: (index: number) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onReset: () => void;
}

/**
 * The landscape graph's side list (E15, D-132): each formula in its curve colour, a tap on the
 * dot shows or hides it, and zoom buttons below. Editing stays in portrait, where the keyboard fits.
 */
export function FormulaList({ rows, colors, width, onToggle, onZoomIn, onZoomOut, onReset }: FormulaListProps) {
  const styles = useStyles();
  return (
    <View style={[styles.side, { width }]} accessibilityLabel="Formulas">
      <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
        {rows.length === 0 && <Text style={styles.hint}>No formulas yet. Turn the phone upright to add one.</Text>}
        {rows.map((r) => (
          <View key={r.index} style={styles.row}>
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: r.visible }}
              accessibilityLabel={`Show curve ${r.index + 1}`}
              onPress={() => onToggle(r.index)}
              hitSlop={8}
              style={[styles.dot, { backgroundColor: r.visible ? colors[r.index] : 'transparent', borderColor: colors[r.index] }]}
            />
            <Text style={[styles.formula, !r.visible && styles.off]} numberOfLines={3}>
              <Text style={styles.label}>{r.label} </Text>
              {r.text}
            </Text>
          </View>
        ))}
        {rows.length > 0 && <Text style={styles.hint}>Turn the phone upright to edit.</Text>}
      </ScrollView>
      <View style={styles.zoom}>
        <View style={styles.cell}>
          <Button dense variant="secondary" label="+" onPress={onZoomIn} fullWidth />
        </View>
        <View style={styles.cell}>
          <Button dense variant="secondary" label="−" onPress={onZoomOut} fullWidth />
        </View>
        <View style={styles.cell}>
          <Button dense variant="secondary" label="Reset" onPress={onReset} fullWidth />
        </View>
      </View>
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  side: { gap: 8 },
  list: { flex: 1, backgroundColor: t.surfaceSecondary, borderRadius: t.radMd },
  listContent: { padding: t.spaceSm, gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dot: { width: 18, height: 18, borderRadius: 9, borderWidth: 2 },
  formula: { flex: 1, color: t.textPrimary, fontFamily: 'monospace', fontSize: t.fontSizeSm },
  label: { color: t.textSecondary },
  off: { color: t.textMuted },
  hint: { color: t.textMuted, fontSize: t.fontSizeXs },
  zoom: { flexDirection: 'row', gap: 8 },
  cell: { flex: 1 },
}));
