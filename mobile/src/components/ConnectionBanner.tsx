import { Text, View } from 'react-native';
import { useConnectionStatus } from '../hooks/useConnectionStatus.ts';
import { useTheme } from '../theme/useTheme.ts';
import { makeStyles } from '../theme/makeStyles.ts';

export function ConnectionBanner() {
  const status = useConnectionStatus();
  const theme = useTheme();
  const styles = useStyles();
  if (status === 'online') return null;

  const isReconnecting = status === 'reconnecting';
  const backgroundColor = isReconnecting ? theme.warning : theme.error;
  const label = isReconnecting ? 'Reconnecting…' : 'No connection';

  return (
    <View style={[styles.banner, { backgroundColor }]}>
      <Text style={styles.text}>{label}</Text>
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  banner: { paddingVertical: t.spaceSm, alignItems: 'center' },
  text: { color: t.textPrimary, fontWeight: '600', fontSize: 13 },
}));
