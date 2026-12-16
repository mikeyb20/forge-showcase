import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { senderLabel, usersApi, type ChatRow } from '@forge/sdk';
import { Avatar } from './ui/Avatar.tsx';
import { MessageItem } from './MessageItem.tsx';
import { makeStyles } from '../theme/makeStyles.ts';

type GroupRow = Extract<ChatRow, { kind: 'group' }>;

interface MessageGroupProps {
  row: GroupRow;
  onEditSubmit: (id: number, text: string) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
}

const AVATAR = 32;

/**
 * One run of messages from one sender (AC-72): others on the left with their avatar once,
 * beside the first bubble; mine on the right with no avatar (AC-74). No name line; tapping
 * the avatar shows the sender's name (AC-73).
 */
export function MessageGroup({ row, onEditSubmit, onDelete }: MessageGroupProps) {
  const styles = useStyles();
  const [showName, setShowName] = useState(false);
  const first = row.messages[0]!;
  const name = senderLabel(first);
  const bubbles = row.messages.map((m) => (
    <MessageItem
      key={m.tempId ?? String(m.id)}
      message={m}
      isOwn={row.isOwn}
      onEditSubmit={onEditSubmit}
      onDelete={onDelete}
    />
  ));
  if (row.isOwn) return <View style={[styles.group, styles.own]}>{bubbles}</View>;
  return (
    <View style={styles.group}>
      <Pressable
        onPress={() => setShowName((v) => !v)}
        accessibilityRole="button"
        accessibilityLabel={name}
        accessibilityHint="Shows who sent these messages"
        hitSlop={8}
        style={styles.avatar}
      >
        <Avatar
          uri={usersApi.avatarUrl({ avatarPath: first.senderAvatarPath ?? null })}
          name={name}
          size={AVATAR}
          userId={first.senderId}
        />
      </Pressable>
      <View style={styles.bubbles}>
        {showName && (
          <Text style={styles.name} numberOfLines={1}>
            {name}
          </Text>
        )}
        {bubbles}
      </View>
    </View>
  );
}

/** A centred day or time line between groups (AC-75, AC-76). */
export function ChatLine({ label }: { label: string }) {
  const styles = useStyles();
  return (
    <Text style={styles.line} accessibilityRole="header">
      {label}
    </Text>
  );
}

const useStyles = makeStyles((t) => ({
  group: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: t.spaceSm,
    paddingHorizontal: t.spaceMd,
    paddingVertical: 4,
  },
  own: { flexDirection: 'column', alignItems: 'stretch' },
  avatar: { width: AVATAR, marginTop: 2 },
  bubbles: { flex: 1 },
  name: { color: t.textSecondary, fontSize: 12, fontWeight: '600', marginBottom: 2, paddingHorizontal: 4 },
  line: {
    color: t.textMuted,
    fontSize: 12,
    textAlign: 'center',
    paddingVertical: t.spaceSm,
  },
}));
