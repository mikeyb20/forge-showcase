import { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { ChannelMember } from '@forge/sdk';
import { chatApi } from '@forge/sdk';
import { useChat } from '@forge/sdk-react';
import { useChannelMembers } from '../hooks/useChannelMembers.ts';
import type { ChannelInfoScreenProps } from '../navigation/types.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';

export function ChannelInfoScreen({ route, navigation }: ChannelInfoScreenProps) {
  const t = useTheme();
  const styles = useStyles();
  const { channelId } = route.params;
  const { channels, refreshChannels } = useChat();
  const channel = channels.find((c) => c.id === channelId);
  const channelLabel = channel?.name && channel.name.length > 0 ? channel.name : 'this channel';

  const { members, error, setError } = useChannelMembers(channelId);
  const [leaving, setLeaving] = useState(false);

  function onLeave() {
    Alert.alert('Leave channel?', `You will no longer receive messages in ${channelLabel}.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Leave', style: 'destructive', onPress: () => void leaveChannel() },
    ]);
  }

  async function leaveChannel() {
    setLeaving(true);
    try {
      await chatApi.leaveChannel(channelId);
      await refreshChannels();
      navigation.popToTop();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to leave');
    } finally {
      setLeaving(false);
    }
  }

  return (
    <View style={styles.container}>
      <Text style={styles.title}>{channelLabel}</Text>
      {error && <Text style={styles.err}>{error}</Text>}
      {members === null && !error ? (
        <ActivityIndicator color={t.accent} style={styles.loading} />
      ) : (
        <FlatList
          data={members ?? []}
          keyExtractor={(m) => String(m.userId)}
          renderItem={({ item }) => <MemberRow member={item} />}
          ItemSeparatorComponent={() => <View style={styles.sep} />}
          ListEmptyComponent={!error ? <Text style={styles.empty}>No members.</Text> : null}
        />
      )}
      <Pressable
        onPress={onLeave}
        disabled={leaving}
        style={[styles.leaveBtn, leaving && styles.dim]}
      >
        <Text style={styles.leaveTxt}>{leaving ? 'Leaving…' : 'Leave channel'}</Text>
      </Pressable>
    </View>
  );
}

interface MemberRowProps {
  member: ChannelMember;
}

function MemberRow({ member }: MemberRowProps) {
  const t = useTheme();
  const styles = useStyles();
  const hasDisplay = member.displayName && member.displayName.length > 0;
  const showHandle = hasDisplay && member.displayName !== member.username;
  return (
    <View style={styles.memberRow}>
      <Text style={styles.memberName}>{hasDisplay ? member.displayName : member.username}</Text>
      {showHandle && <Text style={styles.memberHandle}>@{member.username}</Text>}
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  title: { color: t.textPrimary, fontSize: 20, fontWeight: '600', padding: 16 },
  loading: { marginTop: 32 },
  err: { color: t.error, paddingHorizontal: t.spaceLg, paddingBottom: 8 },
  memberRow: { paddingHorizontal: t.spaceLg, paddingVertical: 12 },
  memberName: { color: t.textPrimary, fontSize: 15 },
  memberHandle: { color: t.textMuted, fontSize: 12, marginTop: 2 },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: t.surfaceTertiary },
  empty: { color: t.textMuted, textAlign: 'center', marginTop: 24 },
  leaveBtn: {
    margin: t.spaceLg,
    paddingVertical: t.spaceLg,
    backgroundColor: `${t.error}20`,
    borderRadius: t.radLg,
    alignItems: 'center',
  },
  dim: { opacity: 0.5 },
  leaveTxt: { color: t.error, fontSize: 15, fontWeight: '600' },
}));
