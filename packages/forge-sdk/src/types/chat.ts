export interface Channel {
  id: number;
  name: string | null;
  type: 'direct' | 'group' | 'general';
  createdBy: number | null;
  createdAt: string;
  isPublic: boolean;
  unreadCount: number;
  lastMessageAt: string | null;
  memberCount?: number | undefined;
  isMember?: boolean | undefined;
}

export interface RawChannel {
  id: number;
  name: string | null;
  type: 'direct' | 'group' | 'general';
  created_by: number | null;
  created_at: string;
  is_public: boolean;
  unread_count: number;
  last_message_at: string | null;
  member_count?: number;
  is_member?: boolean;
}

export interface MessageAttachment {
  fileId: number;
  filename: string;
  mimeType: string;
  sizeBytes: number;
}

export interface RawMessageAttachment {
  file_id: number;
  filename: string;
  mime_type: string;
  size_bytes: number;
}

export interface Message {
  id: number;
  channelId: number;
  senderId: number;
  senderName: string;
  /** Sender's display name, when set (AC-77). */
  senderDisplayName?: string | null;
  /** Sender's avatar path, when set (AC-77). Load via usersApi.avatarUrl. */
  senderAvatarPath?: string | null;
  content: string;
  createdAt: string;
  editedAt: string | null;
  attachment?: MessageAttachment | null;
  isPending?: boolean;
  tempId?: string;
}

export interface RawMessage {
  id: number;
  channel_id: number;
  sender_id: number;
  sender_name: string;
  sender_display_name?: string | null;
  sender_avatar?: string | null;
  content: string;
  created_at: string;
  edited_at: string | null;
  attachment?: RawMessageAttachment | null;
}

export interface ChannelMember {
  userId: number;
  username: string;
  displayName: string | null;
  avatarPath: string | null;
  joinedAt: string;
}

export interface RawChannelMember {
  user_id: number;
  username: string;
  display_name: string | null;
  avatar_path: string | null;
  joined_at: string;
}

export interface MessageListResponse {
  messages: RawMessage[];
  has_more: boolean;
  next_cursor?: number;
}

export interface ChannelListResponse {
  channels: RawChannel[];
}

export interface MemberListResponse {
  members: RawChannelMember[];
}
