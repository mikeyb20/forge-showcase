import { useEffect, useState } from 'react';
import { chatApi, type ChannelMember } from '@forge/sdk';

export interface UseChannelMembersResult {
  members: ChannelMember[] | null;
  error: string | null;
  setError: (msg: string | null) => void;
}

export function useChannelMembers(channelId: number): UseChannelMembersResult {
  const [members, setMembers] = useState<ChannelMember[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    chatApi
      .listMembers(channelId)
      .then((m) => {
        if (!cancelled) setMembers(m);
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : 'Failed to load members');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [channelId]);

  return { members, error, setError };
}
