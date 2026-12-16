import { useEffect, useRef, useState } from 'react';
import { Search, UserMinus, UserPlus, X } from 'lucide-react';
import type { ChannelMember } from '@forge/sdk';
import type { UserSearchResult } from '@forge/sdk';
import { chatApi } from '@forge/sdk';
import { filesApi } from '@forge/sdk';
import { useAuth } from '../../hooks/useAuth.ts';
import { useChat } from '../../hooks/useChat.ts';
import { Spinner } from '../common/Spinner.tsx';
import { PresenceIndicator } from './PresenceIndicator.tsx';
import { logger } from '../../utils/logger.ts';

interface MemberSearchProps {
  channelId: number;
  members: ChannelMember[];
  onMemberAdded: () => void;
}

function MemberSearch({ channelId, members, onMemberAdded }: MemberSearchProps) {
  const { refreshChannels } = useChat();
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<UserSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [addingId, setAddingId] = useState<number | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (searchQuery.length < 2) {
      setSearchResults([]);
      return;
    }
    debounceRef.current = setTimeout(async () => {
      setSearching(true);
      try {
        const results = await filesApi.searchUsers(searchQuery);
        const memberIds = new Set(members.map((m) => m.userId));
        setSearchResults(results.filter((u) => !memberIds.has(u.id)));
      } catch (e) {
        logger.warn('chat', 'User search failed', e);
      } finally {
        setSearching(false);
      }
    }, 300);
  }, [searchQuery, members]);

  async function handleAddMember(targetUser: UserSearchResult) {
    setAddingId(targetUser.id);
    try {
      await chatApi.addMember(channelId, targetUser.id);
      setSearchQuery('');
      setSearchResults([]);
      onMemberAdded();
      refreshChannels();
    } catch (e) {
      logger.warn('chat', 'Failed to add member', e);
    } finally {
      setAddingId(null);
    }
  }

  return (
    <div className="px-4 py-3 border-b border-border-default">
      <div className="relative">
        <Search className="absolute left-2.5 top-2 w-4 h-4 text-text-muted" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Add member..."
          className="w-full bg-surface-tertiary rounded pl-8 pr-3 py-1.5 text-sm
                     text-text-primary placeholder:text-text-muted outline-none
                     focus:ring-1 focus:ring-accent"
        />
      </div>
      {searching && (
        <div className="flex justify-center py-2">
          <Spinner size="sm" />
        </div>
      )}
      {searchResults.length > 0 && (
        <div className="mt-2 border border-border-default rounded-md max-h-32 overflow-y-auto">
          {searchResults.map((u) => (
            <button
              key={u.id}
              onClick={() => handleAddMember(u)}
              disabled={addingId === u.id}
              className="flex items-center gap-2 w-full px-3 py-2 text-sm text-left
                         hover:bg-surface-secondary disabled:opacity-50"
            >
              <UserPlus className="w-4 h-4 text-accent flex-shrink-0" />
              <span className="font-medium text-text-primary">{u.username}</span>
              {u.display_name && (
                <span className="text-text-muted">({u.display_name})</span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

interface MemberListItemProps {
  member: ChannelMember;
  isCreator: boolean;
  canManage: boolean;
  onRemove: (userId: number) => void;
  removing: boolean;
}

function MemberListItem({ member, isCreator, canManage, onRemove, removing }: MemberListItemProps) {
  return (
    <div className="flex items-center gap-3 px-4 py-2">
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <PresenceIndicator userId={member.userId} />
          <span className="text-sm font-medium text-text-primary truncate">
            {member.username}
          </span>
          {isCreator && (
            <span className="text-[10px] uppercase tracking-wide font-semibold text-accent">
              Owner
            </span>
          )}
        </div>
        {member.displayName && (
          <span className="text-xs text-text-muted">{member.displayName}</span>
        )}
      </div>
      {canManage && !isCreator && (
        <button
          onClick={() => onRemove(member.userId)}
          disabled={removing}
          className="p-1 rounded text-text-muted hover:text-error
                     hover:bg-error/10 disabled:opacity-50"
          aria-label={`Remove ${member.username}`}
        >
          <UserMinus className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}

interface MemberManagePanelProps {
  channelId: number;
  channelCreatedBy: number | null;
  onClose: () => void;
}

export function MemberManagePanel({
  channelId,
  channelCreatedBy,
  onClose,
}: MemberManagePanelProps) {
  const { user } = useAuth();
  const { refreshChannels } = useChat();
  const [members, setMembers] = useState<ChannelMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [removingId, setRemovingId] = useState<number | null>(null);

  const canManage =
    user?.role === 'admin' || user?.id === channelCreatedBy;

  async function loadMembers() {
    try {
      const list = await chatApi.listMembers(channelId);
      setMembers(list);
    } catch (e) {
      logger.warn('chat', 'Failed to load members', e);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadMembers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channelId]);

  async function handleRemoveMember(targetUserId: number) {
    setRemovingId(targetUserId);
    try {
      await chatApi.removeMember(channelId, targetUserId);
      setMembers((prev) => prev.filter((m) => m.userId !== targetUserId));
      refreshChannels();
    } catch (e) {
      logger.warn('chat', 'Failed to remove member', e);
    } finally {
      setRemovingId(null);
    }
  }

  return (
    <div className="absolute inset-0 bg-surface-primary z-10 flex flex-col">
      <div className="flex items-center justify-between px-4 py-3 border-b border-border-default flex-shrink-0">
        <h3 className="text-sm font-semibold text-text-primary">Members</h3>
        <button
          onClick={onClose}
          className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-surface-tertiary"
          aria-label="Close"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto">
        {canManage && (
          <MemberSearch
            channelId={channelId}
            members={members}
            onMemberAdded={loadMembers}
          />
        )}

        {loading ? (
          <div className="flex justify-center py-8">
            <Spinner size="sm" />
          </div>
        ) : (
          <div className="py-2">
            {members.map((member) => (
              <MemberListItem
                key={member.userId}
                member={member}
                isCreator={member.userId === channelCreatedBy}
                canManage={canManage}
                onRemove={handleRemoveMember}
                removing={removingId === member.userId}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
