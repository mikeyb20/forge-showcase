import { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { notificationsApi } from '@forge/sdk';
import { useForegroundNotification } from '../hooks/usePushNotifications.ts';
import { resolveNotificationDeeplink } from '../state/deeplink.ts';
import { navigateToTarget } from '../navigation/navigationRef.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';

const AUTO_DISMISS_MS = 5000;

export function NotificationBanner() {
  const t = useTheme();
  const styles = useStyles();
  const { current, dismiss } = useForegroundNotification();

  useEffect(() => {
    if (!current) return;
    const t = setTimeout(dismiss, AUTO_DISMISS_MS);
    return () => clearTimeout(t);
  }, [current, dismiss]);

  if (!current) return null;

  const onPress = () => {
    if (current.notificationId !== undefined) {
      notificationsApi.markRead(current.notificationId).catch(() => {});
    }
    const target = resolveNotificationDeeplink(current.targetUrl);
    if (target) navigateToTarget(target);
    dismiss();
  };

  return (
    <Pressable onPress={onPress} style={styles.banner}>
      <Text style={styles.title} numberOfLines={1}>
        {current.title}
      </Text>
      {current.body ? (
        <Text style={styles.body} numberOfLines={2}>
          {current.body}
        </Text>
      ) : null}
    </Pressable>
  );
}

const useStyles = makeStyles((t) => ({
  banner: {
    backgroundColor: t.surfaceElevated,
    paddingVertical: t.spaceSm,
    paddingHorizontal: t.spaceLg,
  },
  title: { color: t.textPrimary, fontWeight: '700', fontSize: 14 },
  body: { color: t.textSecondary, fontSize: 13, marginTop: 2 },
}));
