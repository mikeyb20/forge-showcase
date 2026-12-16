import { useLayoutEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { Channel } from '@forge/sdk';
import { useChat } from '@forge/sdk-react';
import { CreateChannelSheet } from '../components/CreateChannelSheet.tsx';
import { formatUnreadBadge } from '../state/unreadBadge.ts';
import { useTheme } from '../theme/useTheme.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import type { ChannelListScreenProps } from '../navigation/types.ts';
import { HeaderIconButton } from '../components/ui/HeaderIconButton.tsx';
import { Avatar } from '../components/ui/Avatar.tsx';
import { EmptyState } from '../components/ui/EmptyState.tsx';
import { Skeleton } from '../components/ui/Skeleton.tsx';
import { relativeTime } from '../components/NotificationRow.tsx';

export function ChannelListScreen({ navigation, route }: ChannelListScreenProps) {
  const theme = useTheme();
  const styles = useStyles();
  const { channels, channelsLoading, refreshChannels } = useChat();
  const [refreshing, setRefreshing] = useState(false);
  const [creating, setCreating] = useState(false);
  const shareMode = route.params?.mode === 'sharePick';

  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <HeaderIconButton
          icon="add"
          accessibilityLabel="New channel"
          onPress={() => setCreating(true)}
        />
      ),
    });
  }, [navigation]);

  async function onRefresh() {
    setRefreshing(true);
    try {
      await refreshChannels();
    } finally {
      setRefreshing(false);
    }
  }

  function openChannel(c: Channel) {
    const display = c.name && c.name.length > 0 ? c.name : '(unnamed)';
    navigation.navigate('MessageThread', {
      channelId: c.id,
      channelName: display,
      ...(shareMode ? { fromShare: true } : {}),
    });
  }

  return (
    <View style={styles.container}>
      {shareMode && <Text style={styles.shareBanner}>Pick a channel to share to</Text>}
      {channelsLoading && channels.length === 0 ? (
        <View style={styles.skeletonWrap}>
          <Skeleton lines={6} height={48} />
        </View>
      ) : (
        <FlatList
          data={channels}
          keyExtractor={(c) => String(c.id)}
          renderItem={({ item }) => <ChannelRow channel={item} onPress={openChannel} />}
          refreshing={refreshing}
          onRefresh={onRefresh}
          ItemSeparatorComponent={() => <View style={styles.sep} />}
          ListEmptyComponent={
            !channelsLoading ? (
              <EmptyState title="No channels yet" description="Tap + to create one." />
            ) : null
          }
        />
      )}
      <CreateChannelSheet visible={creating} onClose={() => setCreating(false)} />
    </View>
  );
}

interface ChannelRowProps {
  channel: Channel;
  onPress: (c: Channel) => void;
}

function ChannelRow({ channel, onPress }: ChannelRowProps) {
  const styles = useStyles();
  const display = channel.name && channel.name.length > 0 ? channel.name : '(unnamed)';
  const badge = formatUnreadBadge(channel.unreadCount);
  return (
    <Pressable
      onPress={() => onPress(channel)}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
    >
      <View style={styles.avatar}>
        <Avatar name={display} size={36} />
      </View>
      <Text style={styles.name} numberOfLines={1}>
        {display}
      </Text>
      {channel.lastMessageAt && (
        <Text style={styles.time}>{relativeTime(channel.lastMessageAt)}</Text>
      )}
      {badge !== null && (
        <View style={styles.badge}>
          <Text style={styles.badgeTxt}>{badge}</Text>
        </View>
      )}
    </Pressable>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  skeletonWrap: { padding: 16 },
  avatar: { marginRight: 12 },
  time: { color: t.textMuted, fontSize: 12, marginLeft: 8 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceLg,
    backgroundColor: t.surfacePrimary,
  },
  rowPressed: { backgroundColor: t.surfaceSecondary },
  name: { color: t.textPrimary, fontSize: 16, flex: 1 },
  badge: {
    minWidth: 22,
    paddingHorizontal: t.spaceSm,
    paddingVertical: 2,
    backgroundColor: t.accent,
    borderRadius: t.radLg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeTxt: { color: t.onAccent, fontSize: 12, fontWeight: '600' },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: t.borderSubtle },
  empty: { color: t.textMuted, textAlign: 'center', marginTop: 48, paddingHorizontal: 24 },
  add: { paddingHorizontal: 8 },
  addTxt: { color: t.textPrimary, fontSize: 28, fontWeight: '300', lineHeight: 30 },
  shareBanner: {
    color: t.textSecondary,
    fontSize: 13,
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceMd,
    backgroundColor: t.surfaceSecondary,
  },
}));
