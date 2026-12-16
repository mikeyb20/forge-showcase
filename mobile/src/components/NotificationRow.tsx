import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { Notification } from '@forge/sdk';
import { useTheme } from '../theme/useTheme.ts';
import { makeStyles } from '../theme/makeStyles.ts';

export function relativeTime(iso: string): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return '';
  const deltaSec = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (deltaSec < 60) return 'just now';
  if (deltaSec < 3600) return `${Math.floor(deltaSec / 60)}m ago`;
  if (deltaSec < 86400) return `${Math.floor(deltaSec / 3600)}h ago`;
  return `${Math.floor(deltaSec / 86400)}d ago`;
}

export function NotificationRow({

  item,
  onPress,
}: {
  item: Notification;
  onPress: (n: Notification) => void;
}) {
  const styles = useStyles();
  const dotStyle = item.is_read ? styles.dotRead : styles.dotUnread;
  const textStyle = item.is_read ? styles.faded : null;
  return (
    <Pressable onPress={() => onPress(item)} style={styles.row}>
      <View style={[styles.dot, dotStyle]} />
      <View style={styles.rowBody}>
        <Text style={[styles.title, textStyle]} numberOfLines={1}>
          {item.title}
        </Text>
        <Text style={[styles.body, textStyle]} numberOfLines={2}>
          {item.body}
        </Text>
        <Text style={styles.time}>{relativeTime(item.created_at)}</Text>
      </View>
    </Pressable>
  );
}

const useStyles = makeStyles((t) => ({
  row: { flexDirection: 'row', paddingHorizontal: t.spaceLg, paddingVertical: t.spaceMd, gap: 10 },
  dot: { width: 8, height: 8, borderRadius: t.radSm, marginTop: 6 },
  dotUnread: { backgroundColor: t.accent },
  dotRead: { backgroundColor: t.borderDefault },
  rowBody: { flex: 1 },
  title: { color: t.textPrimary, fontWeight: '600', fontSize: 15 },
  body: { color: t.textSecondary, fontSize: 13, marginTop: 2 },
  time: { color: t.textMuted, fontSize: 11, marginTop: 4 },
  faded: { opacity: 0.55 },
}));
