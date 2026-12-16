import { useCallback, useLayoutEffect } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { type Notification } from '@forge/sdk';
import { resolveNotificationDeeplink } from '../state/deeplink.ts';
import { navigateToTarget } from '../navigation/navigationRef.ts';
import { useNotificationsList } from '../hooks/useNotificationsList.ts';
import { NotificationRow } from '../components/NotificationRow.tsx';
import type { NotificationsScreenProps } from '../navigation/types.ts';
import { useTheme } from '../theme/useTheme.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { padForClip } from '../state/textPad.ts';
import { EmptyState } from '../components/ui/EmptyState.tsx';
import { Skeleton } from '../components/ui/Skeleton.tsx';

function MarkAllReadButton({ onPress }: { onPress: () => void }) {
  const styles = useStyles();
  return (
    <Pressable onPress={onPress} hitSlop={8} style={styles.headerRight}>
      <Text style={styles.headerRightText}>{padForClip('Mark all read')}</Text>
    </Pressable>
  );
}

export function NotificationsScreen({ navigation }: NotificationsScreenProps) {
  const t = useTheme();
  const styles = useStyles();

  const { page, isLoading, loadInitial, loadMore, markAllRead, markOneRead } =
    useNotificationsList();

  const onItemPress = useCallback(
    (n: Notification) => {
      if (!n.is_read) markOneRead(n.id);
      const target = resolveNotificationDeeplink(n.target_url);
      if (target) navigateToTarget(target);
    },
    [markOneRead],
  );

  useFocusEffect(
    useCallback(() => {
      loadInitial();
    }, [loadInitial]),
  );

  useLayoutEffect(() => {
    navigation.setOptions({
      title: 'Notifications',
      headerRight: () => <MarkAllReadButton onPress={markAllRead} />,
    });
  }, [navigation, markAllRead]);

  if (isLoading && page.items.length === 0) {
    return (
      <View style={styles.skeletonWrap}>
        <Skeleton lines={6} height={48} />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <FlatList
        data={page.items}
        keyExtractor={(n) => String(n.id)}
        renderItem={({ item }) => <NotificationRow item={item} onPress={onItemPress} />}
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
        ItemSeparatorComponent={() => <View style={styles.sep} />}
        ListEmptyComponent={
          <EmptyState title="No notifications yet" description="You're all caught up." />
        }
      />
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  skeletonWrap: { flex: 1, padding: t.spaceLg, backgroundColor: t.surfacePrimary },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: t.surfaceTertiary, marginLeft: 32 },
  empty: { padding: t.space2xl, alignItems: 'center' },
  emptyText: { color: t.textMuted },
  headerRight: { paddingHorizontal: 12 },
  headerRightText: { color: t.accent, fontSize: 14, fontWeight: '600' },
}));
