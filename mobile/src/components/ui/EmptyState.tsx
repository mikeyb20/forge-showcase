import { Text, View, type TextStyle } from 'react-native';
import type { ReactNode } from 'react';
import { makeStyles } from '../../theme/makeStyles.ts';
import { padForClip } from '../../state/textPad.ts';

interface EmptyStateProps {
  title: string;
  description?: string;
  action?: ReactNode;
}

export function EmptyState({ title, description, action }: EmptyStateProps) {
  const styles = useStyles();
  return (
    <View style={styles.container}>
      <Text style={styles.title} maxFontSizeMultiplier={1.3}>
        {padForClip(title)}
      </Text>
      {description && (
        <Text style={styles.description} maxFontSizeMultiplier={1.3}>
          {padForClip(description)}
        </Text>
      )}
      {action && <View style={styles.action}>{action}</View>}
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  container: { alignItems: 'center', paddingVertical: 48, paddingHorizontal: 24 },
  title: {
    color: t.textPrimary,
    fontSize: t.fontSizeLg,
    fontWeight: t.fontWeightSemibold as TextStyle['fontWeight'],
  },
  description: {
    color: t.textMuted,
    fontSize: t.fontSizeSm,
    textAlign: 'center',
    marginTop: t.spaceSm,
  },
  action: { marginTop: 16 },
}));
