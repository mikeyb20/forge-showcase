import { ActivityIndicator, Pressable, Text, type TextStyle } from 'react-native';
import { useTheme } from '../../theme/useTheme.ts';
import { makeStyles } from '../../theme/makeStyles.ts';
import { padForClip } from '../../state/textPad.ts';
import { buttonColors, pressedBackground, type ButtonVariant } from './buttonColors.ts';

interface ButtonProps {
  /**
   * One `primary` (filled) button per screen for its main action; the rest `tonal`
   * (fix list 52/70: quiet tint in light themes, same as primary in dark ones).
   */
  variant?: ButtonVariant;
  label: string;
  onPress: () => void;
  loading?: boolean;
  disabled?: boolean;
  fullWidth?: boolean;
  /**
   * Tight rows of short labels (calculator, fix items 44/45): smaller padding, one line that
   * shrinks to fit instead of wrapping mid-word, and real side padding on the text instead
   * of padForClip's trailing no-break spaces (which made labels wrap onto a blank 2nd line).
   */
  dense?: boolean;
}

export function Button({
  variant = 'primary',
  label,
  onPress,
  loading,
  disabled,
  fullWidth,
  dense,
}: ButtonProps) {
  const t = useTheme();
  const styles = useStyles();
  const isDisabled = disabled || loading;
  // Accent fills use the palette's onAccent (light accents need a dark label); see buttonColors.
  const { backgroundColor, labelColor, borderColor } = buttonColors(variant, t);
  const pressedFill = pressedBackground(variant, t);
  return (
    <Pressable
      onPress={onPress}
      disabled={isDisabled}
      style={({ pressed }) => [
        styles.btn,
        dense && styles.dense,
        { backgroundColor, borderColor },
        fullWidth && styles.fullWidth,
        pressed && (pressedFill ? { backgroundColor: pressedFill } : styles.pressed),
        isDisabled && styles.disabled,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={labelColor} />
      ) : dense ? (
        <Text
          style={[styles.label, styles.denseLabel, { color: labelColor }]}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.7}
          maxFontSizeMultiplier={1.2}
        >
          {label.trim()}
        </Text>
      ) : (
        <Text style={[styles.label, { color: labelColor }]} maxFontSizeMultiplier={1.3}>
          {padForClip(label)}
        </Text>
      )}
    </Pressable>
  );
}

const useStyles = makeStyles((t) => ({
  btn: {
    // Every variant has a 1 px edge (transparent unless tonal) taken out of the padding, so
    // tonal and primary match and every button keeps the size it had before the edge.
    paddingVertical: t.spaceLg - 1,
    paddingHorizontal: t.spaceLg - 1,
    borderWidth: 1,
    borderRadius: t.radMd,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fullWidth: { alignSelf: 'stretch' },
  dense: { paddingVertical: t.spaceMd - 1, paddingHorizontal: t.spaceXs - 1, minHeight: 44 },
  denseLabel: { fontSize: t.fontSizeSm, paddingHorizontal: 2, textAlign: 'center' },
  pressed: { opacity: 0.85 },
  disabled: { opacity: 0.6 },
  label: {
    fontSize: t.fontSizeMd,
    fontWeight: t.fontWeightMedium as TextStyle['fontWeight'],
  },
}));
