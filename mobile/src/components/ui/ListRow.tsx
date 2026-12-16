import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { ReactNode } from 'react';
import { useTheme } from '../../theme/useTheme.ts';
import { makeStyles } from '../../theme/makeStyles.ts';
import { Ionicons } from '@expo/vector-icons';
import { padForClip } from '../../state/textPad.ts';

interface ListRowProps {
  leading?: ReactNode;
  title: string;
  subtitle?: string;
  trailing?: ReactNode;
  onPress?: () => void;
}

export function ListRow({ leading, title, subtitle, trailing, onPress }: ListRowProps) {
  const t = useTheme();
  const styles = useStyles();
  const content = (
    <>
      {leading}
      <View style={styles.text}>
        <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={1.3}>
          {padForClip(title)}
        </Text>
        {subtitle && (
          <Text style={styles.subtitle} numberOfLines={1} maxFontSizeMultiplier={1.3}>
            {padForClip(subtitle)}
          </Text>
        )}
      </View>
      {trailing ??
        (onPress ? <Ionicons name="chevron-forward" size={18} color={t.textMuted} /> : null)}
    </>
  );

  if (onPress) {
    return (
      <Pressable onPress={onPress} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
        {content}
      </Pressable>
    );
  }
  return <View style={styles.row}>{content}</View>;
}

const useStyles = makeStyles((t) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceLg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.borderSubtle,
  },
  pressed: { backgroundColor: t.surfaceSecondary },
  text: { flex: 1, marginHorizontal: 12 },
  title: { color: t.textPrimary, fontSize: t.fontSizeMd },
  subtitle: { color: t.textMuted, fontSize: t.fontSizeSm, marginTop: 2 },
  chevron: { color: t.textMuted, fontSize: 22 },
}));
