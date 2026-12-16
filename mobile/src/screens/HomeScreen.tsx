import { useCallback, useState } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import type { Notification } from '@forge/sdk';
import { useChatUnread } from '@forge/sdk-react';
import { useUnreadCount } from '../hooks/useUnreadCount.ts';
import { useNotificationsList } from '../hooks/useNotificationsList.ts';
import { useInboxCount } from '../hooks/useInboxCount.ts';
import { NotificationRow } from '../components/NotificationRow.tsx';
import { HomeHeader } from '../components/HomeHeader.tsx';
import { resolveNotificationDeeplink } from '../state/deeplink.ts';
import { navigateToTarget } from '../navigation/navigationRef.ts';
import { useTheme } from '../theme/useTheme.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { EmptyState } from '../components/ui/EmptyState.tsx';
import { Skeleton } from '../components/ui/Skeleton.tsx';

export function HomeScreen() {
  const t = useTheme();
  const styles = useStyles();

  const unreadNotifications = useUnreadCount();
  const { page, isLoading, loadInitial, loadMore, markOneRead } = useNotificationsList();
  // Same counts as the Chat tab badge.
  const { unreadCounts, totalUnread, refresh: refreshMessages } = useChatUnread();
  const { count: inboxCount, refresh: refreshInbox } = useInboxCount();
  const [refreshing, setRefreshing] = useState(false);

  const reload = useCallback(async () => {
    await Promise.all([loadInitial(), refreshMessages(), refreshInbox()]);
  }, [loadInitial, refreshMessages, refreshInbox]);

  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload]),
  );

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await reload();
    setRefreshing(false);
  }, [reload]);

  const onNotificationPress = useCallback(
    (n: Notification) => {
      if (!n.is_read) markOneRead(n.id);
      const target = resolveNotificationDeeplink(n.target_url);
      if (target) navigateToTarget(target);
    },
    [markOneRead],
  );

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
        renderItem={({ item }) => <NotificationRow item={item} onPress={onNotificationPress} />}
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={t.textPrimary} />
        }
        ItemSeparatorComponent={() => <View style={styles.sep} />}
        ListHeaderComponent={
          <HomeHeader
            messagesUnread={totalUnread}
            messagesChannels={unreadCounts.size}
            notificationsUnread={unreadNotifications}
            inboxCount={inboxCount}
          />
        }
        ListEmptyComponent={
          <EmptyState title="Nothing new yet" description="Recent activity shows up here." />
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
}));
