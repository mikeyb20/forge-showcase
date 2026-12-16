import type {
  Channel,
  RawChannel,
  Message,
  RawMessage,
  ChannelMember,
  RawChannelMember,
  MessageListResponse,
  ChannelListResponse,
  MemberListResponse,
} from '../types/chat.ts';
import { getApiClient } from '../configure.ts';

function mapChannel(raw: RawChannel): Channel {
  return {
    id: raw.id,
    name: raw.name,
    type: raw.type,
    createdBy: raw.created_by,
    createdAt: raw.created_at,
    isPublic: raw.is_public,
    unreadCount: raw.unread_count,
    lastMessageAt: raw.last_message_at,
    memberCount: raw.member_count,
    isMember: raw.is_member,
  };
}

function mapMessage(raw: RawMessage): Message {
  return {
    id: raw.id,
    channelId: raw.channel_id,
    senderId: raw.sender_id,
    senderName: raw.sender_name,
    senderDisplayName: raw.sender_display_name ?? null,
    senderAvatarPath: raw.sender_avatar ?? null,
    content: raw.content,
    createdAt: raw.created_at,
    editedAt: raw.edited_at,
    attachment: raw.attachment
      ? {
          fileId: raw.attachment.file_id,
          filename: raw.attachment.filename,
          mimeType: raw.attachment.mime_type,
          sizeBytes: raw.attachment.size_bytes,
        }
      : null,
  };
}

function mapMember(raw: RawChannelMember): ChannelMember {
  return {
    userId: raw.user_id,
    username: raw.username,
    displayName: raw.display_name,
    avatarPath: raw.avatar_path,
    joinedAt: raw.joined_at,
  };
}

export const chatApi = {
  async listChannels(): Promise<Channel[]> {
    const data = await getApiClient().get<ChannelListResponse>('/api/v1/chat/channels');
    return data.channels.map(mapChannel);
  },

  async getChannel(channelId: number): Promise<Channel> {
    const raw = await getApiClient().get<RawChannel>(`/api/v1/chat/channels/${channelId}`);
    return mapChannel(raw);
  },

  async createChannel(name: string, isPublic = false): Promise<Channel> {
    const raw = await getApiClient().post<RawChannel>('/api/v1/chat/channels', {
      name,
      is_public: isPublic,
    });
    return mapChannel(raw);
  },

  async discoverChannels(): Promise<Channel[]> {
    const data = await getApiClient().get<ChannelListResponse>(
      '/api/v1/chat/channels/discover',
    );
    return data.channels.map(mapChannel);
  },

  async listMessages(
    channelId: number,
    cursor?: number,
    limit = 50,
  ): Promise<{ messages: Message[]; hasMore: boolean; nextCursor?: number | undefined }> {
    const params = new URLSearchParams();
    if (cursor !== undefined) params.set('before', String(cursor));
    params.set('limit', String(limit));
    const qs = params.toString();

    const data = await getApiClient().get<MessageListResponse>(
      `/api/v1/chat/channels/${channelId}/messages${qs ? '?' + qs : ''}`,
    );
    return {
      messages: data.messages.map(mapMessage),
      hasMore: data.has_more,
      nextCursor: data.next_cursor,
    };
  },

  async sendMessage(
    channelId: number,
    content: string,
    attachmentFileId?: number,
  ): Promise<Message> {
    const body: Record<string, unknown> = { content };
    if (attachmentFileId !== undefined) body.attachment_file_id = attachmentFileId;
    const raw = await getApiClient().post<RawMessage>(
      `/api/v1/chat/channels/${channelId}/messages`,
      body,
    );
    return mapMessage(raw);
  },

  async editMessage(channelId: number, messageId: number, content: string): Promise<void> {
    await getApiClient().put(`/api/v1/chat/channels/${channelId}/messages/${messageId}`, { content });
  },

  async deleteMessage(channelId: number, messageId: number): Promise<void> {
    await getApiClient().del(`/api/v1/chat/channels/${channelId}/messages/${messageId}`);
  },

  async markRead(channelId: number, messageId: number): Promise<void> {
    await getApiClient().post(`/api/v1/chat/channels/${channelId}/read`, {
      messageId,
    });
  },

  async joinChannel(channelId: number): Promise<void> {
    await getApiClient().post(`/api/v1/chat/channels/${channelId}/join`);
  },

  async leaveChannel(channelId: number): Promise<void> {
    await getApiClient().post(`/api/v1/chat/channels/${channelId}/leave`);
  },

  async listMembers(channelId: number): Promise<ChannelMember[]> {
    const data = await getApiClient().get<MemberListResponse>(
      `/api/v1/chat/channels/${channelId}/members`,
    );
    return data.members.map(mapMember);
  },

  async addMember(channelId: number, userId: number): Promise<void> {
    await getApiClient().post(`/api/v1/chat/channels/${channelId}/members`, {
      user_id: userId,
    });
  },

  async removeMember(channelId: number, userId: number): Promise<void> {
    await getApiClient().del(
      `/api/v1/chat/channels/${channelId}/members/${userId}`,
    );
  },

  async deleteChannel(channelId: number): Promise<void> {
    await getApiClient().del(`/api/v1/chat/channels/${channelId}`);
  },
};
