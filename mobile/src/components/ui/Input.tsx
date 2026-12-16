import { StyleSheet, Text, TextInput, View } from 'react-native';
import { useTheme } from '../../theme/useTheme.ts';
import { makeStyles } from '../../theme/makeStyles.ts';

interface InputProps {
  label?: string;
  value: string;
  onChangeText: (v: string) => void;
  placeholder?: string;
  error?: string;
  secureTextEntry?: boolean;
  autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters';
  multiline?: boolean;
  /** Multiline only: starts this many lines tall and still grows with the text (E13). */
  minLines?: number;
}

export function Input({
  label,
  value,
  onChangeText,
  placeholder,
  error,
  secureTextEntry,
  autoCapitalize,
  multiline,
  minLines,
}: InputProps) {
  const t = useTheme();
  const styles = useStyles();
  return (
    <View>
      {label && <Text style={styles.label}>{label}</Text>}
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={t.textMuted}
        secureTextEntry={secureTextEntry}
        autoCapitalize={autoCapitalize}
        multiline={multiline}
        style={[
          styles.input,
          multiline && minLines
            ? { minHeight: minLines * t.lineHeightMd + 2 * t.spaceMd, textAlignVertical: 'top' as const }
            : null,
          error ? styles.inputError : null,
        ]}
      />
      {error && <Text style={styles.error}>{error}</Text>}
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  label: { color: t.textSecondary, fontSize: t.fontSizeSm, marginBottom: 6 },
  input: {
    backgroundColor: t.surfaceTertiary,
    color: t.textPrimary,
    fontSize: t.fontSizeMd,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.borderDefault,
    borderRadius: t.radMd,
    paddingHorizontal: t.spaceMd,
    paddingVertical: t.spaceMd,
  },
  inputError: { borderColor: t.error },
  error: { color: t.error, fontSize: t.fontSizeSm, marginTop: 4 },
}));
