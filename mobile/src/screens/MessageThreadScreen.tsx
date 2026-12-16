import { useEffect, useLayoutEffect, useMemo } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  Text,
  View,
} from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { KeyboardAvoidingScreen } from '../components/ui/KeyboardAvoidingScreen.tsx';
import type { Message } from '@forge/sdk';
import { useAuth, useChat } from '@forge/sdk-react';
import { ComposeInput } from '../components/ComposeInput.tsx';
import { ChatLine, MessageGroup } from '../components/MessageGroup.tsx';
import { threadRows } from '../state/threadRows.ts';
import { TypingBar } from '../components/TypingBar.tsx';
import { useMarkReadOnForeground } from '../hooks/useMarkReadOnForeground.ts';
import { useTheme } from '../theme/useTheme.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import type { MessageThreadScreenProps } from '../navigation/types.ts';

export function MessageThreadScreen({ route, navigation }: MessageThreadScreenProps) {
  const styles = useStyles();
  const { channelId, channelName, fromShare } = route.params;
  const { user } = useAuth();
  const {
    setActiveChannelId,
    activeChannelId,
    messages,
    messagesLoading,
    hasMoreMessages,
    loadMoreMessages,
    markChannelRead,
    editMessage,
    deleteMessage,
    channels,
  } = useChat();
  const resolvedChannelName =
    channelName ?? channels.find((c) => c.id === channelId)?.name ?? 'Channel';
  const isFocused = useIsFocused();
  const isActive = activeChannelId === channelId;
  const messageCount = messages.length;

  useLayoutEffect(() => {
    navigation.setOptions({
      title: resolvedChannelName,
      headerRight: () => (
        <ThreadHeaderInfo onPress={() => navigation.navigate('ChannelInfo', { channelId })} />
      ),
    });
  }, [navigation, resolvedChannelName, channelId]);

  useEffect(() => {
    setActiveChannelId(channelId);
    return () => setActiveChannelId(null);
  }, [channelId, setActiveChannelId]);

  useEffect(() => {
    if (isActive && messageCount > 0) markChannelRead();
  }, [isActive, messageCount, markChannelRead]);

  useMarkReadOnForeground(isFocused, markChannelRead);

  // react-native-keyboard-controller (fix 43, 73, E17): the composer rises by what the keyboard
  // covers beyond the tab bar (KeyboardAvoidingScreen, state/keyboardPad.ts).
  return (
    <KeyboardAvoidingScreen style={styles.container}>
      <ThreadList
        messages={messages}
        userId={user?.id}
        onEdit={editMessage}
        onDelete={deleteMessage}
        hasMore={hasMoreMessages}
        isLoading={messagesLoading}
        onLoadMore={loadMoreMessages}
      />
      <TypingBar />
      <ComposeInput initialShareFromHolder={fromShare} />
    </KeyboardAvoidingScreen>
  );
}

interface ThreadHeaderInfoProps {
  onPress: () => void;
}

function ThreadHeaderInfo({ onPress }: ThreadHeaderInfoProps) {
  const styles = useStyles();
  return (
    <Pressable onPress={onPress} style={styles.headerBtn} hitSlop={12}>
      <Text style={styles.headerBtnTxt}>ⓘ</Text>
    </Pressable>
  );
}

interface ThreadListProps {
  messages: Message[];
  userId: number | undefined;
  onEdit: (id: number, text: string) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
  hasMore: boolean;
  isLoading: boolean;
  onLoadMore: () => Promise<void>;
}

function ThreadList({
  messages,
  userId,
  onEdit,
  onDelete,
  hasMore,
  isLoading,
  onLoadMore,
}: ThreadListProps) {
  const theme = useTheme();
  const styles = useStyles();
  // F-20 (M-18): day lines, time lines and sender groups from the SDK, newest first.
  const rows = useMemo(() => threadRows(messages, userId), [messages, userId]);
  return (
    <FlatList
      inverted
      data={rows}
      keyExtractor={(r) => r.key}
      renderItem={({ item }) =>
        item.kind === 'group' ? (
          <MessageGroup row={item} onEditSubmit={onEdit} onDelete={onDelete} />
        ) : (
          <ChatLine label={item.label} />
        )
      }
      contentContainerStyle={styles.listContent}
      onEndReached={() => {
        if (hasMore && !isLoading) onLoadMore();
      }}
      onEndReachedThreshold={0.4}
      ListFooterComponent={
        isLoading ? <ActivityIndicator color={theme.textPrimary} style={styles.loadMore} /> : null
      }
    />
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  listContent: { paddingVertical: 8 },
  loadMore: { paddingVertical: 12 },
  headerBtn: { paddingHorizontal: 8 },
  headerBtnTxt: { color: t.textPrimary, fontSize: 20 },
}));
