import { StyleSheet, Text, View } from 'react-native';
import { useChat } from '@forge/sdk-react';
import { formatTypingUsers } from '../state/typingDisplay.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';

export function TypingBar() {
  const t = useTheme();
  const styles = useStyles();
  const { typingUsers } = useChat();
  const text = formatTypingUsers(typingUsers);
  if (text === null) return null;
  return (
    <View style={styles.bar}>
      <Text style={styles.txt}>{text}</Text>
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  bar: { paddingHorizontal: t.spaceMd, paddingVertical: t.spaceXs, backgroundColor: t.surfaceSecondary },
  txt: { color: t.textMuted, fontSize: 12, fontStyle: 'italic' },
}));
